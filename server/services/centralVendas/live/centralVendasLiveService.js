// server/services/centralVendas/live/centralVendasLiveService.js
//
// Aquisição incremental da camada LIVE, por conta:
//   1. webhooks orders_v2 → fila persistente (deduplicada) → GET /orders/{id};
//   2. varredura incremental por order.date_last_updated (marca d'água),
//      que recupera avisos perdidos — nunca uma varredura dos últimos dias;
//   3. fila grande ⇒ vira varredura (1 chamada a cada 50 pedidos, não 1 por pedido).
// Proteções: orçamento de chamadas por ciclo, intervalo entre chamadas, pausa
// global própria em 429 (sentinel_conciliacao_controle, chave live_orders_429),
// lease por conta, nada durante a janela do noturno nem com sync da conta
// rodando, pedido inalterado (mesmo last_updated) não gera chamada nem escrita.

const repo = require("./centralVendasLiveRepository");
const config = require("./centralVendasLiveConfig");
const { calcularLinhas, mlAtualizadoEm, competenciaDoPedido } = require("./centralVendasLiveCalculo");

const CHAVE_PAUSA = "live_orders_429";
const PAGE = 50;
const SOBREPOSICAO_MS = 2 * 60 * 1000;
const CUSTOS_TTL_MS = 10 * 60 * 1000;
const FRETE_TTL_MS = 3 * 60 * 60 * 1000;
const FRETE_CACHE_MAX = 20000;
const INCOMPLETO_RELEITURA_MS = 30 * 60 * 1000;
const RELEITURA_MAX_POR_CICLO = 20;

// Mês anterior ao de hoje (local): o noturno reimporta no máximo o mês anterior.
function competenciaMinima(agoraMs) {
  const [a, m] = config.hojeLocal(new Date(agoraMs)).split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

class LimiteLive extends Error {
  constructor(motivo, retryAfterS = null) {
    super(`LIVE_LIMITE:${motivo}`);
    this.code = "LIVE_LIMITE";
    this.motivo = motivo; // "429" | "orcamento"
    this.retryAfterS = retryAfterS;
  }
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function defaultDeps() {
  const sync = require("../centralVendasSyncService");
  return {
    db: require("../../../config/database"),
    mlFetchFn: require("../../../utils/mlClient").mlFetch,
    sleepFn: dormir,
    agora: () => Date.now(),
    logger: console,
    buscarCustosPorBaseId: sync.buscarCustosPorBaseId,
    buildCostMap: sync.buildCostMap,
    assinaturaBaseCustos: require("../centralVendasBaseCustosAssinatura").assinaturaBaseCustos,
    resolverContexto: (args) => require("../../clienteContas/clienteContaService").resolveMarketplaceAccountContext(args),
    criarFreteService: (opts) => require("../centralVendasFreteService").createCentralVendasFreteService(opts),
    resolverPacks: (args) => require("../centralVendasPackResolver").resolverPacksDoRun(args),
    coleta: require("../centralVendasComposicaoColeta"),
  };
}

// ── caches em memória (por processo; perder no restart só custa chamadas) ─────────────────
const cacheCustos = new Map(); // contaId → { baseId, hash, costMap, assinatura, em }
const cacheFrete = new Map(); // shipmentId → { entry, em }

function freteDoCache(id, agoraMs) {
  const c = cacheFrete.get(id);
  if (!c) return null;
  if (agoraMs - c.em > FRETE_TTL_MS) { cacheFrete.delete(id); return null; }
  return c.entry;
}
function guardarFrete(id, entry, agoraMs) {
  if (cacheFrete.size >= FRETE_CACHE_MAX) cacheFrete.delete(cacheFrete.keys().next().value);
  cacheFrete.set(id, { entry, em: agoraMs });
}

// Chamada ao ML contada, espaçada e com 429 virando pausa (nunca retry em rajada).
function criarFetchContado(deps, orcamento, estat) {
  let ultima = 0;
  return async function fetchContado(clienteId, path, options = {}) {
    if (estat.limite) throw estat.limite; // limite é "pegajoso": quem engolir o erro não insiste
    if (estat.chamadas >= orcamento) { estat.limite = new LimiteLive("orcamento"); throw estat.limite; }
    const p = config.parametros();
    const espera = ultima + p.intervaloChamadaMs - deps.agora();
    if (espera > 0) await deps.sleepFn(espera);
    estat.chamadas += 1;
    ultima = deps.agora();
    const resp = await deps.mlFetchFn(clienteId, path, options);
    if (resp && resp.status === 429) { estat.limite = new LimiteLive("429", resp.retryAfter ?? null); throw estat.limite; }
    return resp;
  };
}

async function custosDaConta(deps, { clienteContaId, base }) {
  const agoraMs = deps.agora();
  const baseId = base?.base_id ?? null;
  const c = cacheCustos.get(clienteContaId);
  if (c && c.baseId === baseId && agoraMs - c.em < CUSTOS_TTL_MS) return c;
  let assinatura = null;
  try { assinatura = await deps.assinaturaBaseCustos(deps.db, baseId); } catch (_) { assinatura = null; }
  if (c && c.baseId === baseId && assinatura && c.hash === assinatura.hash) {
    c.em = agoraMs;
    return c;
  }
  const custos = await deps.buscarCustosPorBaseId(baseId, deps.db);
  const novo = { baseId, hash: assinatura?.hash ?? null, assinatura, costMap: deps.buildCostMap(custos), em: agoraMs };
  cacheCustos.set(clienteContaId, novo);
  return novo;
}

async function carregarConta(db, clienteContaId) {
  const { rows } = await db.query(
    `SELECT cc.id, cc.cliente_id, cc.external_account_id, cc.ativo, c.slug, c.nome, c.ativo AS cliente_ativo
       FROM cliente_contas cc JOIN clientes c ON c.id = cc.cliente_id
      WHERE cc.id = $1 AND lower(cc.marketplace) = 'meli'`,
    [Number(clienteContaId)]
  );
  return rows[0] || null;
}

async function syncDaContaRodando(db, clienteContaId) {
  const { rows } = await db.query(
    `SELECT 1 FROM central_vendas_sync_runs WHERE cliente_conta_id = $1 AND status IN ('running', 'queued') LIMIT 1`,
    [Number(clienteContaId)]
  ).catch(() => ({ rows: [] }));
  return rows.length > 0;
}

function inicioDoDiaLocalMs(agoraMs) {
  const hoje = config.hojeLocal(new Date(agoraMs));
  // America/Sao_Paulo sem horário de verão: UTC−3.
  return Date.parse(`${hoje}T00:00:00-03:00`);
}

// Varredura de UMA janela de last_updated. Janela grande demais ⇒ só a metade
// mais antiga nesta passada (a marca d'água avança só até onde foi coberto).
async function varrerJanela(fetchContado, { clienteId, sellerId, deMs, ateMs, maxPedidos }) {
  let ate = ateMs;
  for (let divisoes = 0; divisoes < 12; divisoes += 1) {
    const base = `/orders/search?seller=${encodeURIComponent(sellerId)}`
      + `&order.date_last_updated.from=${encodeURIComponent(new Date(deMs).toISOString())}`
      + `&order.date_last_updated.to=${encodeURIComponent(new Date(ate).toISOString())}`
      + `&sort=date_desc&limit=${PAGE}`;
    const r0 = await fetchContado(clienteId, `${base}&offset=0`, { mlUserId: sellerId });
    if (!r0 || !r0.ok) throw Object.assign(new Error(`ORDERS_SEARCH_HTTP_${r0?.status ?? "?"}`), { code: "LIVE_HTTP", status: r0?.status });
    const total = Number(r0.data?.paging?.total ?? (r0.data?.results || []).length);
    if (total > maxPedidos && ate - deMs > 60 * 1000) {
      ate = deMs + Math.floor((ate - deMs) / 2);
      continue;
    }
    const orders = [...(r0.data?.results || [])];
    for (let offset = PAGE; offset < Math.min(total, maxPedidos); offset += PAGE) {
      const r = await fetchContado(clienteId, `${base}&offset=${offset}`, { mlUserId: sellerId });
      if (!r || !r.ok) throw Object.assign(new Error(`ORDERS_SEARCH_HTTP_${r?.status ?? "?"}`), { code: "LIVE_HTTP", status: r?.status });
      orders.push(...(r.data?.results || []));
    }
    // Dataset vivo: a paginação pode pular um pedido; quem faltar é recuperado
    // pelo webhook ou pela próxima janela (sobreposição). Nunca declara o
    // intervalo "coberto" se recebeu menos que o total informado.
    const unicos = new Set(orders.map((o) => String(o.id)));
    return { orders, coberto: unicos.size >= Math.min(total, maxPedidos) && total <= maxPedidos, ateMs: ate, total };
  }
  return { orders: [], coberto: false, ateMs: deMs, total: null };
}

async function processarConta(clienteContaId, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const { db, logger } = deps;
  const p = { ...config.parametros(), ...(depsOverride.parametros || {}) };
  const agoraMs = deps.agora();
  const estat = { limite: null, chamadas: 0, lidos: 0, inalterados: 0, gravados: 0, ignorados: 0, fila: 0, varredura: false, incorporados: 0 };

  const lease = await repo.adquirirLease(db, { clienteContaId, agoraMs });
  if (!lease) return { status: "ocupada" };

  const fim = async (extra) => {
    const { limite: _l, ...estatJson } = estat;
    await repo.concluirConta(db, { clienteContaId, estat: estatJson, agoraMs: deps.agora(), ...extra });
    return { status: extra.status || "ok", estat: estatJson, ...extra };
  };

  try {
    const pausaAte = await deps.coleta.lerPausa(db, CHAVE_PAUSA);
    if (pausaAte && pausaAte > agoraMs) {
      return await fim({ status: "pausa_429", proximaMs: pausaAte, falhasSeguidas: lease.falhasSeguidas });
    }
    if (await syncDaContaRodando(db, clienteContaId)) {
      return await fim({ status: "sync_oficial_rodando", proximaMs: agoraMs + 5 * 60 * 1000, falhasSeguidas: lease.falhasSeguidas });
    }

    const conta = await carregarConta(db, clienteContaId);
    if (!conta || conta.ativo === false || conta.cliente_ativo === false || !conta.external_account_id) {
      return await fim({ status: "conta_inelegivel", proximaMs: agoraMs + p.intervaloMaxS * 1000, erro: "conta inativa ou sem ML conectado" });
    }
    const context = await deps.resolverContexto({
      clienteId: conta.cliente_id, marketplace: "meli", clienteContaId, requireUsableGrant: true, queryable: db,
    });
    const sellerId = context.mlUserId;
    const cliente = { id: conta.cliente_id, slug: conta.slug };
    const fetchContado = criarFetchContado(deps, p.orcamentoChamadas, estat);

    // 1) O que ler: fila (webhook) e/ou varredura incremental.
    const fila = await repo.contarFila(db, { clienteContaId, agoraMs });
    estat.fila = fila.n;
    const varrer = fila.n > p.filaParaIncremental || lease.marcaDagua == null
      || (lease.proximaVarreduraMs != null && lease.proximaVarreduraMs <= agoraMs);
    const pedidos = new Map(); // id → order (a versão mais nova)
    const guardar = (o) => {
      if (!o || o.id == null) return;
      const id = String(o.id);
      const ant = pedidos.get(id);
      if (!ant || (Date.parse(mlAtualizadoEm(o) || 0) >= Date.parse(mlAtualizadoEm(ant) || 0))) pedidos.set(id, o);
    };

    let novaMarca = null;
    let coberturaIncompleta = false;
    let limite = null;
    if (varrer) {
      estat.varredura = true;
      const deMs = (lease.marcaDagua ?? inicioDoDiaLocalMs(agoraMs)) - SOBREPOSICAO_MS;
      try {
        const r = await varrerJanela(fetchContado, { clienteId: conta.cliente_id, sellerId, deMs, ateMs: agoraMs, maxPedidos: p.maxPedidosPorJanela });
        r.orders.forEach(guardar);
        if (r.coberto) novaMarca = r.ateMs; else coberturaIncompleta = true;
        if (r.ateMs < agoraMs) coberturaIncompleta = true;
        estat.varridos = r.orders.length;
      } catch (err) {
        if (err instanceof LimiteLive) limite = err; else throw err;
      }
    }

    // 1b) Incompletos recentes por falta de frete: voltam para a fila com o
    //     orçamento que sobrou (cada um custa ~2 chamadas: pedido + frete).
    if (!limite) {
      const sobra = Math.floor((p.orcamentoChamadas - estat.chamadas) / 2);
      const reler = await repo.incompletosSemFrete(db, {
        clienteContaId, antesDeMs: agoraMs - INCOMPLETO_RELEITURA_MS, desdeData: config.ontemLocal(new Date(agoraMs)),
        limite: Math.min(RELEITURA_MAX_POR_CICLO, sobra),
      });
      for (const pedidoId of reler) await repo.enfileirar(db, { clienteContaId, pedidoId, agoraMs, atrasoMs: 0 });
      estat.relidosIncompletos = reler.length;
    }

    // 2) Fila: o que a varredura já trouxe sai sem chamada; o resto, 1 GET por pedido.
    const entradas = limite ? [] : await repo.pegarFila(db, { clienteContaId, limite: Math.max(1, p.orcamentoChamadas), agoraMs });
    const concluidas = [];
    const falhas = [];
    for (const e of entradas) {
      if (pedidos.has(e.pedidoId)) { concluidas.push(e); continue; }
      if (limite) break;
      try {
        const r = await fetchContado(conta.cliente_id, `/orders/${encodeURIComponent(e.pedidoId)}`, { mlUserId: sellerId });
        if (r && r.ok && r.data) { guardar(r.data); concluidas.push(e); }
        else if (r && (r.status === 404 || r.status === 403)) concluidas.push(e); // não é desta conta / não existe
        else falhas.push(e.pedidoId);
      } catch (err) {
        if (err instanceof LimiteLive) { limite = err; break; }
        falhas.push(e.pedidoId);
      }
    }

    // 3) Só pedidos novos ou alterados seguem (mesmo last_updated ⇒ nada a fazer).
    const todos = [...pedidos.values()];
    estat.lidos = todos.length;
    const gravados = await repo.digestsGravados(db, { clienteContaId, pedidoIds: todos.map((o) => String(o.id)) });
    // Fora do horizonte do noturno (antes do mês anterior): nunca seria
    // incorporado nem limpo, então não entra na LIVE.
    const horizonte = competenciaMinima(agoraMs);
    const noHorizonte = todos.filter((o) => {
      const c = competenciaDoPedido(o);
      if (c && c < horizonte) { estat.foraDoHorizonte = (estat.foraDoHorizonte || 0) + 1; return false; }
      return true;
    });
    const alterados = noHorizonte.filter((o) => {
      const g = gravados.get(String(o.id));
      const ml = mlAtualizadoEm(o);
      if (!g || !g.ml_atualizado_em || !ml || Date.parse(ml) > new Date(g.ml_atualizado_em).getTime()) return true;
      // Incompleto (ex.: frete ainda sem custo) é relido no máximo a cada 30 min, mesmo sem alteração no ML.
      return g.qualidade === "incompleto" && agoraMs - new Date(g.atualizado_em).getTime() > INCOMPLETO_RELEITURA_MS;
    });
    estat.inalterados = todos.length - alterados.length;

    if (alterados.length) {
      const { costMap, assinatura } = await custosDaConta(deps, { clienteContaId, base: context.base });
      // Frete: cache por envio; só o que falta vai à API (pelo mesmo serviço do sync).
      const freteMap = new Map();
      const faltam = [];
      for (const o of alterados) {
        const sid = o.shipping?.id != null ? String(o.shipping.id) : null;
        if (!sid) continue;
        const c = freteDoCache(sid, agoraMs);
        if (c) freteMap.set(sid, c); else faltam.push(sid);
      }
      let packLote = { ordersContexto: alterados, packsIncompletos: new Set() };
      if (!limite && faltam.length) {
        try {
          const freteSvc = deps.criarFreteService({ mlFetchFn: fetchContado, sleepFn: deps.sleepFn });
          const lote = await freteSvc.buscarFretesEmLote({ clienteId: conta.cliente_id, sellerId, shipmentIds: faltam, concorrencia: 1, maxRetries: 1 });
          for (const [sid, entry] of lote.freteMap) {
            freteMap.set(sid, entry);
            if (entry && entry.status === "real") guardarFrete(sid, entry, agoraMs);
          }
        } catch (err) {
          if (err instanceof LimiteLive) limite = err; else logger.warn(`[central-live] frete conta=${clienteContaId}: ${err?.message}`);
        }
      }
      const comPack = alterados.filter((o) => o.pack_id != null && o.shipping?.id != null);
      if (comPack.length) {
        if (limite) {
          packLote.packsIncompletos = new Set(comPack.map((o) => String(o.pack_id)));
        } else {
          try {
            packLote = await deps.resolverPacks({ orders: alterados, clienteId: conta.cliente_id, sellerId, mlFetchFn: fetchContado, concorrencia: 1, maxAttempts: 1 });
          } catch (err) {
            if (err instanceof LimiteLive) limite = err;
            packLote = { ordersContexto: alterados, packsIncompletos: new Set(comPack.map((o) => String(o.pack_id))) };
          }
        }
      }
      const origemDe = new Set(entradas.map((e) => e.pedidoId));
      const linhas = calcularLinhas({
        orders: alterados, costMap, freteMap, ordersContexto: packLote.ordersContexto, packsIncompletos: packLote.packsIncompletos,
        cliente, clienteContaId, clienteSlug: conta.slug, baseCustos: assinatura, origem: "incremental", agoraMs: deps.agora(),
      }).map((l) => (origemDe.has(l.pedido_id) ? { ...l, origem: "webhook" } : l));
      const r = await repo.upsertPedidos(db, linhas);
      estat.gravados = r.inseridos + r.atualizados;
      estat.ignorados = r.ignorados;
      await repo.tocarIncompletos(db, { clienteContaId, pedidoIds: linhas.filter((l) => l.qualidade === "incompleto").map((l) => l.pedido_id), agoraMs: deps.agora() });
    }

    if (!limite && estat.limite) limite = estat.limite;
    await repo.concluirFila(db, { clienteContaId, entradas: concluidas });
    if (falhas.length) await repo.adiarFila(db, { clienteContaId, pedidoIds: falhas, erro: "leitura do pedido falhou", agoraMs });
    estat.incorporados = await repo.marcarIncorporados(db, { clienteContaId });

    if (limite) {
      if (limite.motivo === "429") {
        const ateMs = deps.agora() + Math.max(p.pausa429Ms, (Number(limite.retryAfterS) || 0) * 1000);
        await deps.coleta.registrarPausa(db, { ateMs, agoraMs: deps.agora(), chave: CHAVE_PAUSA, motivo: "central_vendas_live: 429" });
        logger.warn(`[central-live] 429 na conta ${clienteContaId}: LIVE pausada até ${new Date(ateMs).toISOString()} (noturno, Sentinel e coleta seguem)`);
        return await fim({ status: "limite_429", marcaDaguaMs: novaMarca, proximaMs: ateMs, falhasSeguidas: lease.falhasSeguidas + 1, erro: "429", coberturaIncompleta: true });
      }
      // Orçamento: volta logo (ritmo mínimo) para terminar o que sobrou.
      return await fim({ status: "orcamento", marcaDaguaMs: novaMarca, proximaMs: deps.agora() + p.intervaloMinS * 1000, falhasSeguidas: 0, coberturaIncompleta: true });
    }

    // Ritmo adaptativo: varredura que achou alteração que o webhook não avisou ⇒
    // mais frequente; nada mudou ⇒ mais espaçada. Webhook continua sendo o caminho rápido.
    let intervaloS = lease.intervaloS || p.intervaloMinS;
    if (estat.varredura) {
      const avisados = new Set(entradas.map((e) => e.pedidoId));
      const perdidos = alterados.filter((o) => !avisados.has(String(o.id))).length;
      estat.perdidosPeloWebhook = perdidos;
      if (perdidos > 0) intervaloS = Math.max(p.intervaloMinS, Math.round(intervaloS / 2));
      else intervaloS = Math.min(p.intervaloMaxS, Math.round(intervaloS * 1.5));
    }
    const proximaMs = estat.varredura ? deps.agora() + intervaloS * 1000 : null;
    return await fim({
      status: "ok", marcaDaguaMs: novaMarca, proximaMs: coberturaIncompleta ? deps.agora() + p.intervaloMinS * 1000 : proximaMs,
      intervaloS, falhasSeguidas: 0, coberturaIncompleta, varreu: estat.varredura,
    });
  } catch (err) {
    const falhasSeguidas = lease.falhasSeguidas + 1;
    // Backoff por conta: 2, 4, 8… min (teto = ritmo máximo).
    const backoffS = Math.min(p.intervaloMaxS, 120 * 2 ** Math.min(falhasSeguidas - 1, 6));
    logger.warn(`[central-live] conta ${clienteContaId}: ${err?.code || ""} ${err?.message || err}`);
    return await fim({ status: "erro", proximaMs: deps.agora() + backoffS * 1000, falhasSeguidas, erro: err?.code || err?.message || "erro" });
  }
}

// ── webhook ───────────────────────────────────────────────────────────────────────────────
// Leve: nada de chamada ao ML aqui. Mapeia o seller → contas LIVE (cache) e enfileira.
let mapaSellers = { em: 0, mapa: new Map() };
const MAPA_TTL_MS = 5 * 60 * 1000;

async function contasDoSeller(db, sellerId, agoraMs = Date.now()) {
  if (agoraMs - mapaSellers.em > MAPA_TTL_MS) {
    const { rows } = await db.query(
      `SELECT cc.id, cc.external_account_id FROM cliente_contas cc JOIN clientes c ON c.id = cc.cliente_id
        WHERE lower(cc.marketplace) = 'meli' AND cc.ativo = true AND c.ativo IS NOT FALSE AND cc.external_account_id IS NOT NULL`
    );
    const mapa = new Map();
    for (const r of rows) {
      if (!config.isColetaLiveHabilitada({ clienteContaId: r.id })) continue;
      const k = String(r.external_account_id).trim();
      if (!mapa.has(k)) mapa.set(k, []);
      mapa.get(k).push(Number(r.id));
    }
    mapaSellers = { em: agoraMs, mapa };
  }
  return mapaSellers.mapa.get(String(sellerId)) || [];
}

async function receberAvisoOrders(notificacao, depsOverride = {}) {
  if (!config.isColetaLiveLigada()) return { enfileirado: 0, motivo: "live_desligada" };
  if (!notificacao || notificacao.topic !== "orders_v2" || notificacao.userId == null) return { enfileirado: 0, motivo: "topico" };
  const m = /^\/orders\/(\d+)$/.exec(String(notificacao.resource || ""));
  if (!m) return { enfileirado: 0, motivo: "recurso" };
  const db = depsOverride.db || require("../../../config/database");
  const agoraMs = (depsOverride.agora || Date.now)();
  if (!(await repo.tabelasDisponiveis(db))) return { enfileirado: 0, motivo: "tabelas_ausentes" };
  const contas = await contasDoSeller(db, notificacao.userId, agoraMs);
  const { atrasoAvisoMs } = config.parametros();
  for (const clienteContaId of contas) {
    await repo.enfileirar(db, { clienteContaId, pedidoId: m[1], agoraMs, atrasoMs: atrasoAvisoMs });
  }
  return { enfileirado: contas.length };
}

function _resetCaches() {
  cacheCustos.clear();
  cacheFrete.clear();
  mapaSellers = { em: 0, mapa: new Map() };
}

module.exports = {
  processarConta,
  receberAvisoOrders,
  varrerJanela,
  LimiteLive,
  CHAVE_PAUSA,
  _resetCaches,
};
