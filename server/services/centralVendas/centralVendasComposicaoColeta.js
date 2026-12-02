// server/services/centralVendas/centralVendasComposicaoColeta.js
//
// E8 (doc 13 §5.1): coleta de Discounts e Billing no sync da Central, para a
// composição promocional sair de "não verificado" para "comprovado".
//
// Não é um segundo coletor do Sentinel: REAPROVEITA, sem cópia e sem alterar,
//   · criarMlFetchSentinel/criarEscopoMl — grant da própria conta, SEMPRE
//     noRefresh, prazo por chamada, orçamento por conta;
//   · classificar — 429 (inclusive embrulhado em 400), 401, 403, 404, 206…;
//   · compactarDescontos — só o que o conciliador lê de /orders/{id}/discounts;
//   · pedidosDosErros — errors[] do Billing isolam o pedido, nunca o lote todo
//     sem prova;
//   · a pausa GLOBAL de 429 do Billing (sentinel_conciliacao_controle): o IP é
//     o mesmo; a Central respeita e registra a pausa;
//   · os descontos que o Sentinel JÁ guardou (descontos_min, mesma forma
//     compacta) — leitura, otimização, nunca dependência.
//
// Garantias:
//   · a publicação nunca espera: orçamento/prazo/limite ⇒ o pedido fica sem
//     evidência (= NAO_VERIFICADO), nunca "sem desconto" e nunca zero;
//   · nada muda o resultado oficial: só alimenta comporPedido (informativos);
//     o rebate já incorporado à tarifa líquida nunca é somado (garantia do
//     conciliador, coberta por teste aqui também);
//   · carry-over: a evidência mínima do pedido fica no próprio payload do
//     pedido (`composicaoEvidencia`, ~1 KB medido com 2 cobranças) e é reaproveitada na noite
//     seguinte se o pedido não mudou (hash) — sem nova chamada;
//   · flag desligada por padrão (CENTRAL_VENDAS_COMPOSICAO_COLETA + _CONTAS) e
//     só age quando a composição promocional também está ligada para a conta.

const crypto = require("crypto");
const { criarMlFetchSentinel, criarEscopoMl } = require("../sentinel/sentinelMlClient");
// O coletor do Sentinel importa o polling worker, que importa o sync da Central: require tardio evita o ciclo.
const coletorSentinel = () => require("../sentinel/sentinelConciliacaoColetor");
const LOTE_MAX_ML = 60; // = sentinelConciliacaoColetor.LOTE_MAX_ML (conferido em teste)
const { DESCONTOS_INDISPONIVEL_CHAVE } = require("../sentinel/sentinelConciliacaoComissao");
const pedidosCompartilhados = require("./centralVendasPedidosCompartilhados");

const ENV_NAME = "CENTRAL_VENDAS_COMPOSICAO_COLETA";
const ENV_CONTAS = "CENTRAL_VENDAS_COMPOSICAO_COLETA_CONTAS";
const LIGADO = new Set(["1", "true", "on", "yes", "sim"]);
const CHAVE_PAUSA_429 = "billing_429";
const REGISTRO_VERSAO = 1;
const HORA_MS = 3600 * 1000;
const PARA_TUDO = new Set(["limite", "token", "proibido", "orcamento"]);
const BIGINT_CAMPOS = ["order_id", "operation_id", "payment_id", "detail_id", "document_id", "pack_id", "shipping_id", "charge_bonified_id", "id"];

function inteiro(v, padrao, min, max) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : padrao;
}

function isColetaHabilitada({ clienteContaId }, env = process.env) {
  if (!LIGADO.has(String(env[ENV_NAME] ?? "").trim().toLowerCase())) return false;
  const lista = String(env[ENV_CONTAS] || "").split(",").map((v) => v.trim()).filter(Boolean);
  if (lista.includes("*")) return true;
  return clienteContaId != null && lista.includes(String(clienteContaId));
}

function configuracao(env = process.env) {
  return {
    // TETO por conta e sync (piso 2: 1 Billing + 1 /discounts conclui um pedido novo). O gasto real é o
    // orçamento da conta (orcamentoDaConta): demanda prioritária + uma fração do acumulado, nunca acima do teto.
    maxChamadas: inteiro(env.CENTRAL_VENDAS_COMPOSICAO_COLETA_MAX_CHAMADAS, 250, 2, 1000),
    // piso do orçamento (conta pequena também drena o acumulado) e em quantos dias o acumulado é drenado
    pisoChamadas: inteiro(env.CENTRAL_VENDAS_COMPOSICAO_COLETA_PISO_CHAMADAS, 20, 1, 1000),
    diasAcumulado: inteiro(env.CENTRAL_VENDAS_COMPOSICAO_COLETA_DIAS_ACUMULADO, 7, 1, 60),
    prazoMs: inteiro(env.CENTRAL_VENDAS_COMPOSICAO_COLETA_PRAZO_MS, 180000, 1000, 600000),
    intervaloMs: inteiro(env.CENTRAL_VENDAS_COMPOSICAO_COLETA_INTERVALO_MS, 300, 0, 10000),
    // cobranças aparecem ~1 h depois da venda; antes disso o Billing não tem o pedido
    maturidadeHoras: inteiro(env.CENTRAL_VENDAS_COMPOSICAO_COLETA_MATURIDADE_HORAS, 6, 0, 24 * 7),
    // documento PROCESSING é observação, não definitivo: Billing reconsultado depois disto
    reconsultaHoras: inteiro(env.CENTRAL_VENDAS_COMPOSICAO_COLETA_RECONSULTA_HORAS, 24, 1, 24 * 30),
  };
}

// ── projeções mínimas (whitelist do que o conciliador lê; nada de comprador) ─────────────────
const idOuNull = (v) => (v === null || v === undefined || v === "" ? null : String(v));
const textoOuNull = (v, n = 40) => (typeof v === "string" ? v.slice(0, n) : null);
const numOuNull = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// Sem nulos: para o conciliador, ausente e null são o mesmo (idTexto/ehObjeto/`!== null && !== undefined`).
function semNulos(v) {
  if (Array.isArray(v)) return v.map(semNulos);
  if (!v || typeof v !== "object") return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) out[k] = semNulos(x);
  return out;
}

function compactarBilling(reg) {
  const b = compactarBillingComNulos(reg);
  return b ? semNulos(b) : null;
}

function compactarBillingComNulos(reg) {
  if (!reg || typeof reg !== "object") return null;
  const sf = reg.sale_fee && typeof reg.sale_fee === "object" ? reg.sale_fee : {};
  return {
    order_id: idOuNull(reg.order_id),
    sale_fee: { gross: sf.gross ?? null, net: sf.net ?? null, rebate: sf.rebate ?? null, discount: sf.discount ?? null },
    payment_info: (Array.isArray(reg.payment_info) ? reg.payment_info : []).slice(0, 10).filter(Boolean)
      .map((p) => ({ payment_id: idOuNull(p.payment_id), status: textoOuNull(p.status) })),
    details: (Array.isArray(reg.details) ? reg.details : []).slice(0, 30).filter(Boolean).map((d) => {
      const ci = d.charge_info && typeof d.charge_info === "object" ? d.charge_info : {};
      return {
        charge_info: {
          detail_id: idOuNull(ci.detail_id), detail_type: textoOuNull(ci.detail_type), detail_sub_type: textoOuNull(ci.detail_sub_type),
          detail_amount: numOuNull(ci.detail_amount), legal_document_status: textoOuNull(ci.legal_document_status),
          status: ci.status ?? null, charge_bonified_id: idOuNull(ci.charge_bonified_id),
        },
        marketplace_info: { marketplace: textoOuNull(d.marketplace_info?.marketplace) },
        sales_info: (Array.isArray(d.sales_info) ? d.sales_info : []).slice(0, 5).filter(Boolean).map((s) => ({ order_id: idOuNull(s.order_id) })),
        items_info: (Array.isArray(d.items_info) ? d.items_info : []).slice(0, 10).filter(Boolean)
          .map((i) => ({ order_id: idOuNull(i.order_id), item_id: idOuNull(i.item_id) })),
      };
    }),
  };
}

// Documento definitivo = todas as cobranças da tarifa PROCESSED/NOT_APPLICABLE.
function billingDefinitivo(b) {
  const docs = (b?.details || []).map((d) => d.charge_info?.legal_document_status).filter(Boolean);
  return docs.length > 0 && docs.every((s) => s === "PROCESSED" || s === "NOT_APPLICABLE");
}

// O que, se mudar, invalida a evidência (preço, tarifa, quantidade, status, devolução).
function hashDoPedido(order) {
  const itens = (Array.isArray(order?.order_items) ? order.order_items : []).map((oi) => [
    idOuNull(oi?.item?.id), idOuNull(oi?.item?.variation_id), oi?.quantity ?? null, oi?.unit_price ?? null,
    oi?.full_unit_price ?? null, oi?.gross_price ?? null, oi?.sale_fee ?? null,
  ]);
  const pags = (Array.isArray(order?.payments) ? order.payments : []).map((p) => [
    idOuNull(p?.id), p?.status ?? null, p?.transaction_amount ?? null, p?.transaction_amount_refunded ?? null,
  ]);
  return crypto.createHash("sha1").update(JSON.stringify([idOuNull(order?.id), order?.status ?? null, itens, pags])).digest("hex").slice(0, 16);
}

// Registro gravado no payload do pedido. b: billing compactado | null (sem registro) ; d: descontos compactos | marcador 404 | null
function registro({ hash, billing, billingEm, descontos, descontosEm, origemDescontos }) {
  return { v: REGISTRO_VERSAO, h: hash, b: billing ?? null, be: billingEm ?? null, d: descontos ?? null, de: descontosEm ?? null, od: origemDescontos ?? null };
}

function registroValido(r) {
  return r && typeof r === "object" && r.v === REGISTRO_VERSAO && typeof r.h === "string";
}

// Evidência para comporPedido a partir do registro (b === null ⇒ Billing lido, sem registro do pedido).
function evidenciaDoRegistro(r) {
  if (!registroValido(r)) return null;
  const temBilling = r.be != null;
  return {
    billing: temBilling ? { results: r.b ? [r.b] : [], errors: [] } : null,
    descontos: r.d ?? null,
    meta: null,
    registro: r,
  };
}

// ── leitura do que já existe (só banco) ──────────────────────────────────────────────────────
// Evidência gravada nos imports publicados mais recentes da conta (uma por competência), com vínculos.
async function lerEvidenciasAnteriores(db, { clienteContaId, competencias, pedidoIds }) {
  const ids = [...new Set((pedidoIds || []).map(String))];
  const comps = [...new Set((competencias || []).filter((c) => /^\d{4}-\d{2}$/.test(String(c))))];
  if (clienteContaId == null || !ids.length || !comps.length) return new Map();
  const imp = await db.query(
    `SELECT DISTINCT ON (competencia) id FROM central_vendas_imports
      WHERE cliente_conta_id = $1 AND competencia = ANY($2::text[]) AND fonte = 'orders_api' AND publication_status = 'published'
      ORDER BY competencia, published_at DESC NULLS LAST, id DESC`,
    [clienteContaId, comps]
  );
  const importIds = imp.rows.map((r) => String(r.id));
  if (!importIds.length) return new Map();
  const fonte = await pedidosCompartilhados.fontePedidos(db, "$1");
  const r = await db.query(
    `SELECT p.pedido_id, p.payload_json->'composicaoEvidencia' AS ev
       FROM ${fonte} JOIN central_vendas_pedidos p ON p.id = fp.pedido_row_id
      WHERE p.pedido_id = ANY($2::text[]) AND p.payload_json ? 'composicaoEvidencia'`,
    [importIds, ids]
  );
  const out = new Map();
  for (const row of r.rows) {
    const ev = typeof row.ev === "string" ? JSON.parse(row.ev) : row.ev;
    if (registroValido(ev)) out.set(String(row.pedido_id), ev);
  }
  return out;
}

// Descontos que o Sentinel já guardou para os mesmos pedidos da MESMA conta.
async function lerDescontosDoSentinel(db, { clienteContaId, pedidoIds }) {
  const ids = [...new Set((pedidoIds || []).map(String))];
  if (clienteContaId == null || !ids.length) return new Map();
  const r = await db.query(
    `SELECT pedido_id::text AS pedido_id, descontos_min, descontos_consultado_em
       FROM sentinel_conciliacao_comissao
      WHERE cliente_conta_id = $1 AND pedido_id::text = ANY($2::text[]) AND descontos_min IS NOT NULL`,
    [clienteContaId, ids]
  ).catch((err) => (err && err.code === "42P01" ? { rows: [] } : Promise.reject(err)));
  const out = new Map();
  for (const row of r.rows) {
    const d = typeof row.descontos_min === "string" ? JSON.parse(row.descontos_min) : row.descontos_min;
    if (d && typeof d === "object") out.set(String(row.pedido_id), { descontos: d, em: row.descontos_consultado_em ? new Date(row.descontos_consultado_em).toISOString() : null });
  }
  return out;
}

// Chaves no controle compartilhado com o Sentinel:
//   billing_429         — Billing por pedido (/billing/integration/.../order/details e /discounts): Sentinel + coleta;
//   billing_periods_429 — só o /monthly/periods do Full (limite próprio, frequente de dia também). Um 429
//                         dele NÃO pausa a coleta nem o Sentinel, que usam outro endpoint.
const CHAVE_PAUSA_PERIODS_429 = "billing_periods_429";

async function lerPausa(db, chave = CHAVE_PAUSA_429) {
  const r = await db.query("SELECT pausado_ate FROM sentinel_conciliacao_controle WHERE chave = $1", [chave])
    .catch((err) => (err && err.code === "42P01" ? { rows: [] } : Promise.reject(err)));
  const ate = r.rows[0]?.pausado_ate;
  return ate ? new Date(ate).getTime() : null;
}

async function registrarPausa(db, { ateMs, agoraMs, chave = CHAVE_PAUSA_429, motivo = "central_vendas_composicao_coleta: 429" }) {
  await db.query(
    `INSERT INTO sentinel_conciliacao_controle (chave, pausado_ate, ocorrencias, motivo, atualizado_em)
     VALUES ($1, $2::timestamptz, 1, $3, $4::timestamptz)
     ON CONFLICT (chave) DO UPDATE SET
       pausado_ate = GREATEST(COALESCE(sentinel_conciliacao_controle.pausado_ate, EXCLUDED.pausado_ate), EXCLUDED.pausado_ate),
       ocorrencias = sentinel_conciliacao_controle.ocorrencias + 1, motivo = EXCLUDED.motivo, atualizado_em = EXCLUDED.atualizado_em`,
    [chave, new Date(ateMs).toISOString(), motivo, new Date(agoraMs).toISOString()]
  ).catch((err) => (err && err.code === "42P01" ? null : Promise.reject(err)));
}

// ── planejamento (puro) ──────────────────────────────────────────────────────────────────────
const dataDoPedido = (o) => Date.parse(o?.date_closed || o?.date_created || "") || null;

// Para cada pedido: o que reaproveitar e o que falta. Retorna a fila (mais recente primeiro) e as evidências prontas.
function planejar({ orders, anteriores, sentinel, agoraMs, cfg }) {
  const prontas = new Map();
  const fila = [];
  for (const order of orders) {
    const id = String(order.id);
    const hash = hashDoPedido(order);
    const ant = anteriores.get(id);
    const mesmo = registroValido(ant) && ant.h === hash;
    const sen = sentinel.get(id);
    let descontos = mesmo && ant.d ? ant.d : null;
    let descontosEm = mesmo && ant.d ? ant.de : null;
    let origemDescontos = mesmo && ant.d ? ant.od : null;
    if (!descontos && sen) { descontos = sen.descontos; descontosEm = sen.em; origemDescontos = "sentinel"; }
    const billingVisto = mesmo && ant.be != null;
    const billingVelho = billingVisto && (!ant.b || !billingDefinitivo(ant.b)) && (agoraMs - Date.parse(ant.be) >= cfg.reconsultaHoras * HORA_MS);
    const precisaBilling = !billingVisto || billingVelho;
    const reg = registro({ hash, billing: billingVisto ? ant.b : null, billingEm: billingVisto ? ant.be : null, descontos, descontosEm, origemDescontos });
    const dt = dataDoPedido(order);
    const maduro = dt !== null && agoraMs - dt >= cfg.maturidadeHoras * HORA_MS;
    if (!precisaBilling && descontos) { prontas.set(id, reg); continue; }
    if (billingVisto || descontos) prontas.set(id, reg); // parcial: melhor que nada (o conciliador diz o que falta)
    if (maduro) {
      const prioridade = prioridadeDoPedido(order, { alterado: registroValido(ant) && ant.h !== hash, reconsulta: billingVelho, dt, agoraMs });
      fila.push({ id, order, reg, precisaBilling, precisaDescontos: !descontos, dt, prioridade });
    }
  }
  // Por PRIORIDADE (PRIORIDADES), e dentro dela o MAIS RECENTE primeiro (lição do Sentinel S1.5: mais antigo
  // primeiro esgota o orçamento no acumulado e o pedido novo nunca é conciliado). Na mesma data, quem só
  // precisa do Billing (descontos em mãos, custo ~1/60) vem antes.
  fila.sort((a, b) => a.prioridade - b.prioridade || b.dt - a.dt
    || (a.precisaDescontos === b.precisaDescontos ? 0 : a.precisaDescontos ? 1 : -1) || (a.id < b.id ? -1 : 1));
  return { prontas, fila };
}

// Prioridade da coleta (menor = antes). Só sinais da própria Orders API e do registro anterior:
//   0 alterado/evento — o pedido mudou desde a última evidência (hash), ou tem reembolso, mediação,
//                       cancelamento pendente: o resultado pode mudar, a evidência precisa acompanhar;
//   1 promoção        — preço cheio > preço pago (full_unit_price/gross_price) ou cupom: é onde há rebate
//                       e subsídio a comprovar;
//   2 recente/reconsulta — pedido das últimas 72 h, ou documento do Billing ainda PROCESSING;
//   3 acumulado       — pedido antigo ainda sem evidência (drenado aos poucos: orcamentoDaConta);
//   4 cancelado       — fora do resultado: só para a conciliação, por último.
const PRIORIDADES = ["alterado_ou_evento", "promocao", "recente_ou_reconsulta", "acumulado", "cancelado"];
const RECENTE_MS = 72 * HORA_MS;
function prioridadeDoPedido(order, { alterado, reconsulta, dt, agoraMs }) {
  const status = String(order?.status || "").toLowerCase();
  if (status === "cancelled" || status === "invalid") return 4;
  const pags = Array.isArray(order?.payments) ? order.payments : [];
  const reembolso = pags.some((p) => Number(p?.transaction_amount_refunded) > 0);
  const mediacao = Array.isArray(order?.mediations) && order.mediations.length > 0;
  if (alterado || reembolso || mediacao || status === "partially_refunded" || status === "pending_cancel") return 0;
  const itens = Array.isArray(order?.order_items) ? order.order_items : [];
  const promo = itens.some((oi) => {
    const pago = Number(oi?.unit_price);
    const cheio = Math.max(Number(oi?.full_unit_price) || 0, Number(oi?.gross_price) || 0);
    return Number.isFinite(pago) && cheio > pago + 0.009;
  }) || Number(order?.coupon?.amount) > 0;
  if (promo) return 1;
  if (reconsulta || (dt !== null && agoraMs - dt <= RECENTE_MS)) return 2;
  return 3;
}

// Custo em chamadas de uma lista da fila: Billing em lotes de 60 + 1 /discounts por pedido sem descontos.
function custoDaFila(itens) {
  let billing = 0;
  let discounts = 0;
  for (const it of itens) { if (it.precisaBilling) billing += 1; if (it.precisaDescontos) discounts += 1; }
  return Math.ceil(billing / LOTE_MAX_ML) + discounts;
}

// Orçamento da conta NESTE sync, proporcional ao volume real: toda a demanda prioritária (alterados,
// eventos, promoções, recentes) + 1/diasAcumulado do acumulado, com piso e teto. Conta pequena drena
// tudo em uma noite; conta grande mantém os novos em dia e esgota o acumulado em ~diasAcumulado noites.
function orcamentoDaConta(fila, cfg) {
  const prioritaria = custoDaFila(fila.filter((f) => f.prioridade <= 2));
  const acumulado = custoDaFila(fila.filter((f) => f.prioridade > 2));
  const piso = Math.min(cfg.pisoChamadas, cfg.maxChamadas);
  return Math.min(cfg.maxChamadas, Math.max(piso, prioritaria + Math.ceil(acumulado / cfg.diasAcumulado)));
}

// Quantos pedidos da fila cabem no orçamento: Billing em lotes de 60 + 1 /discounts por pedido sem descontos
// (teto: o /discounts só é chamado se o Billing tiver o pedido, então o gasto real é ≤ ao planejado).
function caberNoOrcamento(fila, maxChamadas) {
  let n = 0;
  let billing = 0;
  let discounts = 0;
  for (const it of fila) {
    const b = billing + (it.precisaBilling ? 1 : 0);
    const custo = Math.ceil(b / LOTE_MAX_ML) + discounts + (it.precisaDescontos ? 1 : 0);
    if (custo > maxChamadas) break;
    billing = b;
    if (it.precisaDescontos) discounts += 1;
    n += 1;
  }
  return fila.slice(0, n);
}

// ── coleta ───────────────────────────────────────────────────────────────────────────────────
/**
 * deps: { db, clienteId, clienteContaId, sellerId, orders, competencias, mlFetchBase?, agora?, dormir?, env? }
 * Nunca lança: falha ⇒ { evidenciasPorPedido: (o que já havia), estat: { erro } }.
 */
async function coletarEvidencias(deps) {
  const {
    db, clienteId, clienteContaId, sellerId, orders = [], competencias = [],
    mlFetchBase, agora = () => Date.now(), dormir = (ms) => new Promise((r) => setTimeout(r, ms)), env = process.env,
  } = deps;
  const cfg = configuracao(env);
  const inicio = agora();
  const estat = { pedidos: orders.length, reaproveitados: 0, descontosDoSentinel: 0, consultados: 0, semEvidencia: 0, chamadas: { billing: 0, discounts: 0, total: 0, maximo: cfg.maxChamadas }, parada: null };
  const evidenciasPorPedido = new Map();
  const fechar = (prontas) => {
    for (const [id, reg] of prontas) { const ev = evidenciaDoRegistro(reg); if (ev) evidenciasPorPedido.set(id, ev); }
    estat.semEvidencia = orders.length - evidenciasPorPedido.size;
    estat.duracaoMs = agora() - inicio;
    return { evidenciasPorPedido, estat };
  };
  let prontas = new Map();
  try {
    const ids = orders.map((o) => String(o.id));
    const [anteriores, sentinel] = await Promise.all([
      lerEvidenciasAnteriores(db, { clienteContaId, competencias, pedidoIds: ids }),
      lerDescontosDoSentinel(db, { clienteContaId, pedidoIds: ids }),
    ]);
    const plano = planejar({ orders, anteriores, sentinel, agoraMs: inicio, cfg });
    prontas = plano.prontas;
    estat.reaproveitados = [...prontas.values()].filter((r) => r.be != null && r.d != null).length;
    const regPorPedido = new Map(prontas);
    for (const f of plano.fila) regPorPedido.set(f.id, f.reg);
    estat.descontosDoSentinel = [...regPorPedido.values()].filter((r) => r.od === "sentinel").length;
    if (!plano.fila.length) return fechar(prontas);

    const pausaAte = await lerPausa(db);
    if (pausaAte && pausaAte > inicio) { estat.parada = "pausa_429_vigente"; return fechar(prontas); }

    const { classificar, compactarDescontos, pedidosDosErros } = coletorSentinel();
    const orcamento = orcamentoDaConta(plano.fila, cfg);
    estat.chamadas.maximo = orcamento;
    estat.fila = Object.fromEntries(PRIORIDADES.map((nome, i) => [nome, plano.fila.filter((f) => f.prioridade === i).length]));
    const escopo = criarEscopoMl({ maxChamadas: orcamento });
    const fetchSentinel = criarMlFetchSentinel({ ...(mlFetchBase ? { base: mlFetchBase } : {}), escopo });
    let parada = null;
    let primeira = true;
    const chamar = async (path, tipo) => {
      if (parada) return { classe: "nao_chamado" };
      if (agora() - inicio >= cfg.prazoMs) { parada = "prazo"; return { classe: "nao_chamado" }; }
      if (!primeira && cfg.intervaloMs) await dormir(cfg.intervaloMs);
      primeira = false;
      let resp = null;
      let err = null;
      try { resp = await fetchSentinel(clienteId, path, { mlUserId: sellerId, bigIntFields: BIGINT_CAMPOS }); } catch (e) { err = e; }
      const classe = classificar(resp, err);
      if (classe !== "orcamento") { estat.chamadas[tipo] += 1; estat.chamadas.total += 1; }
      if (PARA_TUDO.has(classe)) parada = classe;
      return { classe, resp };
    };

    const selecionados = caberNoOrcamento(plano.fila, orcamento);
    const agoraIso = () => new Date(agora()).toISOString();

    // 1) Billing em lotes de até 60 (só quem precisa)
    const paraBilling = selecionados.filter((s) => s.precisaBilling);
    for (let i = 0; i < paraBilling.length && !parada; i += LOTE_MAX_ML) {
      const lote = paraBilling.slice(i, i + LOTE_MAX_ML);
      const loteIds = lote.map((s) => s.id);
      const r = await chamar(`/billing/integration/group/ML/order/details?order_ids=${loteIds.join(",")}`, "billing");
      if (r.classe !== "ok") continue; // lote sem evidência nova (o anterior, se houver, continua)
      const erros = Array.isArray(r.resp.data.errors) ? r.resp.data.errors : [];
      const isolados = pedidosDosErros(erros, loteIds);
      if (isolados === null) continue; // errors[] sem pedido identificável ⇒ lote todo sem evidência
      const porPedido = new Map();
      for (const reg of Array.isArray(r.resp.data.results) ? r.resp.data.results : []) {
        const k = idOuNull(reg?.order_id);
        if (!k) continue;
        if (!porPedido.has(k)) porPedido.set(k, []);
        porPedido.get(k).push(reg);
      }
      const em = agoraIso();
      for (const s of lote) {
        if (isolados.has(s.id)) continue;
        const regs = porPedido.get(s.id) || [];
        if (regs.length > 1) continue; // duplicado: o conciliador bloquearia; não guardar evidência ambígua
        s.reg = { ...s.reg, b: regs.length ? compactarBilling(regs[0]) : null, be: em };
        s.billingNovo = true;
      }
    }
    if (estat.chamadas.billing > 0 && !parada) {
      // Billing respondeu normalmente: zera a sequência de 429 do controle compartilhado (a pausa passada fica).
      await db.query("UPDATE sentinel_conciliacao_controle SET ocorrencias = 0 WHERE chave = $1 AND ocorrencias > 0", [CHAVE_PAUSA_429]).catch(() => {});
    }

    // 2) /discounts só de quem tem Billing (lido agora ou antes) — sem Billing o pedido não conclui nesta noite
    for (const s of selecionados) {
      if (parada) break;
      if (!s.precisaDescontos || !s.reg.b) continue;
      const r = await chamar(`/orders/${s.id}/discounts`, "discounts");
      if (r.classe === "ok") {
        const d = compactarDescontos(r.resp.data);
        if (d) s.reg = { ...s.reg, d, de: agoraIso(), od: "discounts_api" };
      } else if (r.classe === "nao_encontrado") {
        s.reg = { ...s.reg, d: { [DESCONTOS_INDISPONIVEL_CHAVE]: 404 }, de: agoraIso(), od: "discounts_api" };
      }
    }

    if (parada === "limite") {
      const ate = agora() + 30 * 60 * 1000;
      await registrarPausa(db, { ateMs: ate, agoraMs: agora() }).catch(() => {});
    }
    estat.parada = parada || (selecionados.length < plano.fila.length ? "orcamento" : null);
    for (const s of selecionados) {
      if (s.reg.be != null || s.reg.d != null) prontas.set(s.id, s.reg);
      if (s.billingNovo) estat.consultados += 1;
    }
    return fechar(prontas);
  } catch (err) {
    estat.erro = String(err?.message || err).slice(0, 200);
    return fechar(prontas);
  }
}

module.exports = {
  ENV_NAME,
  ENV_CONTAS,
  REGISTRO_VERSAO,
  isColetaHabilitada,
  configuracao,
  compactarBilling,
  billingDefinitivo,
  hashDoPedido,
  registro,
  evidenciaDoRegistro,
  lerEvidenciasAnteriores,
  lerDescontosDoSentinel,
  lerPausa,
  registrarPausa,
  CHAVE_PAUSA_429,
  CHAVE_PAUSA_PERIODS_429,
  planejar,
  prioridadeDoPedido,
  orcamentoDaConta,
  PRIORIDADES,
  caberNoOrcamento,
  coletarEvidencias,
};
