// server/services/meliAnuncios/meliPromocoesEnvioService.js
// -----------------------------------------------------------------------------
// Módulo: Anúncios Meli — "Enviar para promoção" (cópia do fluxo do Lucratto 360,
// apps/api/src/envio-promocao/servico.ts, adaptada ao VenForce).
//
// O operador escolhe uma promoção em que O VENDEDOR define o preço (DEAL ou
// SELLER_CAMPAIGN, rodando ou agendada), uma margem alvo e os anúncios; o
// VenForce calcula o preço de cada um que dá essa margem e, só depois da
// confirmação, envia todos para a promoção, um por vez.
//
//   1. Prévia (síncrona, só leitura): os anúncios da promoção lidos ao vivo
//      (faixa de preço que o ML aceita por anúncio) + os números do Motor de
//      Margem (custo/alíquota/taxa fixa da Base, preço, comissão e frete de
//      hoje). O preço da prévia é UM passo do core.proximoPrecoAlvo com a
//      comissão% e o frete de HOJE — uma estimativa, dita como tal na tela.
//      A base da prévia fica em cache curto: mudar a margem não relê o ML.
//   2. Preparo (job, só leitura): para cada anúncio, o preço alvo com comissão
//      e frete COTADOS no próprio preço (margemCotacaoEmP), refeito até o preço
//      parar de mudar; terminado em ,90 e dentro da faixa do ML. Cotação que
//      falha deixa o anúncio de fora — nunca estima.
//   3. Envio (job, ESCRITA REAL): só os confirmados pelo operador, um por vez,
//      por meliPromocoesEscritaService.aplicarPromocao (que relê a promoção ao
//      vivo e decide POST x PUT). Cada escrita vai para o log de atividade.
//
// Peças reaproveitadas (nenhuma fórmula nova):
//   preço alvo ............ core.proximoPrecoAlvo (conta do computeTargetPrice)
//   margem num preço ...... meliPromocoesRebateService.margemNoPreco
//                           (core.calcularComposicao → computeMargin)
//   custo/alíquota/taxa ... Motor de Margem (prepareWorkspaceContext + enrichBatch)
//   leitura paginada ML ... meliPromocoesRebateService.paginarSellerPromotions
//   escrita ............... meliPromocoesEscritaService.aplicarPromocao
//
// Jobs em MEMÓRIA do processo (disparados só por clique, duram minutos): um
// reinício perde o job — a tela mostra "o envio foi interrompido" e nada é
// escrito pela metade sem registro, porque cada escrita já foi para o log de
// atividade no momento em que aconteceu. Um envio por cliente por vez.
// -----------------------------------------------------------------------------

const crypto = require("crypto");
const core = require("../motorMargem/core");
const { mapComLimite, criarCotadorEmP, LOGISTICA_SEM_FRETE_PREVISTO } = require("../motorMargem/margemCotacaoEmP");
const { TIPOS_ESCRITA_PRECO } = require("./promocaoTiposSuportados");

// ─── Configuração ────────────────────────────────────────────────────────────
const MAX_ITENS = 1000;
const CONCORRENCIA_ITENS = 3;
const LOTE_MOTOR = 20; // teto do multiget do Motor (PAGE_LIMIT_MAX)
/** Voltas da conta preço → cotação → preço alvo. Converge em 1–2; a fronteira do frete grátis pode pedir mais. */
const MAX_VOLTAS = 6;
/** Meio centavo, como o resto do módulo compara preços. */
const TOLERANCIA = 0.005;
/** Margem em fração: meio centésimo de ponto percentual. */
const TOLERANCIA_MARGEM = 0.00005;
/** Abaixo deste preço o frete grátis deixa de ser obrigatório no ML (o comprador paga o frete). */
const LIMITE_FRETE_GRATIS = 79;
const MAX_TENTATIVAS_429 = 3;
const COTACAO_TIMEOUT_MS = 8000;
const META_MAX_PCT = 80;
const META_PADRAO_PCT = Math.round(core.DEFAULT_TARGET_MARGIN * 10000) / 100;
const JOB_ORFAO_MS = 10 * 60 * 1000;
const JOB_EXPIRA_MS = 6 * 60 * 60 * 1000;
const PREVIA_TTL_MS = 5 * 60 * 1000;
const PREVIA_CACHE_MAX = 50;

const TIPOS = TIPOS_ESCRITA_PRECO;
const STATUS_PROMOCAO = new Set(["started", "active", "pending"]);
const STATUS_PARTICIPA = new Set(["started", "active", "pending"]);

const MOTIVOS = Object.freeze({
  SEM_CUSTO: "SEM_CUSTO",
  NAO_CHEGA: "NAO_CHEGA",
  DESCONTO_PEQUENO: "DESCONTO_PEQUENO",
  COTACAO_INDISPONIVEL: "COTACAO_INDISPONIVEL",
  FORA_DA_PROMOCAO: "FORA_DA_PROMOCAO",
  ANUNCIO_NAO_SINCRONIZADO: "ANUNCIO_NAO_SINCRONIZADO",
  ANUNCIO_DE_OUTRA_CONTA: "ANUNCIO_DE_OUTRA_CONTA",
  ERRO_ML: "ERRO_ML",
});

const MOTIVO_TEXTO = Object.freeze({
  SEM_CUSTO: "Sem custo ou imposto na Base de Custos: não dá para calcular a margem.",
  NAO_CHEGA: "Não chega na margem: o preço precisaria ficar igual ou acima do de hoje.",
  DESCONTO_PEQUENO: "O desconto para essa margem é menor que o mínimo que a promoção pede.",
  COTACAO_INDISPONIVEL: "O Mercado Livre não devolveu comissão e frete para esse preço agora. Tente de novo mais tarde.",
  FORA_DA_PROMOCAO: "O anúncio não pode entrar nesta promoção.",
  ANUNCIO_NAO_SINCRONIZADO: "O anúncio ainda não foi sincronizado com o VenForce.",
  ANUNCIO_DE_OUTRA_CONTA: "O anúncio é de outra conta do Mercado Livre.",
  ERRO_ML: "O Mercado Livre não respondeu para este anúncio.",
});

// Motivos crus da cotação/composição → texto curto para o operador.
const DETALHE_TEXTO = Object.freeze({
  ml_rate_limit: "o Mercado Livre limitou as consultas",
  ml_timeout: "o Mercado Livre demorou para responder",
  ml_indisponivel: "o Mercado Livre não respondeu",
  ml_sem_permissao: "sem permissão na conta do Mercado Livre",
  ml_sem_tarifa: "sem comissão para esse preço",
  ml_sem_frete: "sem frete para esse preço",
  frete_confianca_baixa: "frete com confiança baixa",
  frete_cotacao_nao_confiavel: "frete não confiável",
  limite_de_cotacoes_excedido: "limite de consultas atingido",
  anuncio_sem_tipo_ou_categoria: "anúncio sem tipo ou categoria sincronizados",
});

// ─── Utilitários puros ───────────────────────────────────────────────────────

function falha(codigo, motivo, extra = {}) {
  return { ok: false, codigo, motivo, ...extra };
}

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round2(v) {
  return v === null || v === undefined ? null : Math.round((v + Number.EPSILON) * 100) / 100;
}

function positivo(v) {
  const n = num(v);
  return n !== null && n > 0 ? round2(n) : null;
}

function valorEvidencia(e) {
  return e && e.value !== null && e.value !== undefined ? num(e.value) : null;
}

/**
 * Preço de vitrine: o valor terminado em ,90 imediatamente acima (ou igual) ao
 * necessário — nunca abaixo, porque o necessário é um mínimo para a meta.
 * Contas em centavos inteiros. Ex.: 53,04 → 53,90 · 52,90 → 52,90 · 29,98 → 30,90.
 */
function precoComFinal90(preco) {
  const centavos = Math.ceil(Math.round(preco * 1e6) / 1e4);
  let alvo = centavos - (centavos % 100) + 90;
  if (alvo < centavos) alvo += 100;
  return alvo / 100;
}

function detalheTexto(motivo) {
  if (!motivo) return null;
  return DETALHE_TEXTO[motivo] || String(motivo);
}

function fora(base, motivo, detalhe) {
  const d = detalheTexto(detalhe);
  return { ...base, status: "fora", motivo, motivoTexto: d ? `${MOTIVO_TEXTO[motivo]} (${d})` : MOTIVO_TEXTO[motivo] };
}

// ─── Validação do corpo ──────────────────────────────────────────────────────

function lerPromocao(bruto) {
  const b = bruto && typeof bruto === "object" ? bruto : {};
  const id = b.id != null ? String(b.id).trim() : "";
  const tipo = b.tipo != null ? String(b.tipo).trim().toUpperCase() : "";
  if (!id || !tipo) return falha("PROMOCAO_INVALIDA", "Informe a promoção (id e tipo).");
  if (!TIPOS.has(tipo)) return falha("TIPO_SEM_PRECO", "Só dá para enviar para promoções em que você define o preço (campanha própria ou oferta do dia).");
  return { ok: true, promocao: { id, tipo } };
}

function lerMeta(bruto) {
  const n = typeof bruto === "string" ? Number(bruto.replace(",", ".")) : Number(bruto);
  if (bruto === null || bruto === undefined || bruto === "" || !Number.isFinite(n) || n < 0 || n > META_MAX_PCT) {
    return falha("META_INVALIDA", `A margem alvo precisa ser um número entre 0 e ${META_MAX_PCT}%.`);
  }
  return { ok: true, metaPct: round2(n) };
}

function lerItemIds(bruto) {
  if (!Array.isArray(bruto)) return falha("ITEM_IDS_INVALIDOS", "Informe a lista de anúncios (itemIds).");
  const ids = Array.from(new Set(bruto.map((x) => String(x || "").trim().toUpperCase()).filter(Boolean)));
  if (!ids.length) return falha("ITEM_IDS_INVALIDOS", "Escolha pelo menos um anúncio.");
  if (ids.some((id) => !/^MLB\d+$/.test(id))) return falha("ITEM_IDS_INVALIDOS", "itemIds aceita só anúncios no formato MLB123.");
  if (ids.length > MAX_ITENS) return falha("ITEM_IDS_INVALIDOS", `No máximo ${MAX_ITENS} anúncios por envio.`);
  return { ok: true, itemIds: ids };
}

// ─── Insumos do Motor ────────────────────────────────────────────────────────

/** Números do Motor de Margem (origem projetada) que a prévia e o preparo usam. */
function insumosDoMotor(item) {
  if (!item) return null;
  const projected = item.margin && item.margin.projected;
  return {
    precoHoje: valorEvidencia(item.pricing && item.pricing.current),
    custo: valorEvidencia(item.costs && item.costs.cost && item.costs.cost.projected),
    aliquota: valorEvidencia(item.costs && item.costs.taxRate && item.costs.taxRate.projected),
    taxaFixa: valorEvidencia(item.costs && item.costs.fixedFee && item.costs.fixedFee.projected),
    comissao: valorEvidencia(item.marketplaceCosts && item.marketplaceCosts.commissionProjected),
    frete: valorEvidencia(item.marketplaceCosts && item.marketplaceCosts.freightProjected),
    margemHojePct: projected && projected.computable !== false && num(projected.marginPercent) !== null ? num(projected.marginPercent) : null,
  };
}

function freteAplicavelDoAnuncio(anuncio) {
  return !LOGISTICA_SEM_FRETE_PREVISTO.has(String((anuncio && anuncio.logistic_type) || ""));
}

function semCusto(ins) {
  return !ins || !(num(ins.custo) > 0) || num(ins.aliquota) === null;
}

/** Limite de preço: quem já está pode subir o preço da promoção até o cheio; quem entra precisa ficar abaixo do de hoje. */
function limiteDe(naPromocao, precoHoje) {
  return naPromocao.situacao === "participa" ? (naPromocao.precoCheio ?? precoHoje) : precoHoje;
}

/**
 * PRÉVIA (pura): preço para a meta com a comissão% e o frete de HOJE — um passo
 * do core.proximoPrecoAlvo —, terminado em ,90 e dentro da faixa do ML. A margem
 * no preço estimado usa a mesma comissão% de hoje (estimativa declarada; o
 * preparo cota o preço exato).
 */
function estimarPrevia({ ins, naPromocao, metaPct, freteAplicavel = true, semLimites = false }) {
  if (semCusto(ins)) return { ok: false, motivo: MOTIVOS.SEM_CUSTO };
  const precoHoje = num(ins.precoHoje);
  const comissao = num(ins.comissao);
  let frete = num(ins.frete);
  if (!freteAplicavel && frete === null) frete = 0;
  if (!(precoHoje > 0) || comissao === null || frete === null) return { ok: false, motivo: MOTIVOS.COTACAO_INDISPONIVEL };

  const insumos = { custo: ins.custo, taxa_fixa: ins.taxaFixa, aliquota: ins.aliquota, margem_alvo: metaPct / 100 };
  const passo = core.proximoPrecoAlvo({ ...insumos, preco: precoHoje, comissao, frete });
  if (!passo.ok) return { ok: false, motivo: passo.motivo === "dados_ausentes" ? MOTIVOS.COTACAO_INDISPONIVEL : MOTIVOS.NAO_CHEGA };
  let preco = precoComFinal90(passo.preco);
  if (naPromocao.minimo !== null && preco < naPromocao.minimo) preco = naPromocao.minimo;
  if (!semLimites && preco >= limiteDe(naPromocao, precoHoje) - TOLERANCIA) return { ok: false, motivo: MOTIVOS.NAO_CHEGA };
  if (!semLimites && naPromocao.maximo !== null && preco > naPromocao.maximo + TOLERANCIA) return { ok: false, motivo: MOTIVOS.DESCONTO_PEQUENO };

  const comp = core.calcularComposicao({
    preco, custo: ins.custo, aliquota: ins.aliquota, taxa_fixa: ins.taxaFixa, frete,
    comissao: (comissao / precoHoje) * preco,
  });
  if (!comp.computavel || comp.margem_ratio === null) return { ok: false, motivo: MOTIVOS.COTACAO_INDISPONIVEL };
  return { ok: true, preco, margemPct: round2(comp.margem_ratio * 100), lucro: comp.lc };
}

// ─── Preço para a meta com comissão e frete COTADOS no próprio preço ─────────

class SemCotacao extends Error {}

/**
 * Refaz a conta preço → cotação → preço alvo até o preço parar de mudar. Fica o
 * MENOR preço testado em que a margem, com a comissão e o frete daquele preço,
 * chega na meta. O passo é o core.proximoPrecoAlvo; a margem, a de
 * margemNoPreco (mesma composição do Simular). Terminado em ,90 e nunca abaixo
 * do mínimo do ML. Logo abaixo do limite do frete grátis o frete pode sumir:
 * uma cotação ali diz se vale descer.
 *
 * @returns {Promise<{ok:true, preco, margemPct, lucro} | {ok:false, motivo, detalhe?}>}
 */
async function precoParaMeta({ cotar, margemNoPreco, ins, metaPct, minimo, inicial }) {
  const meta = metaPct / 100;
  const ajustar = (p) => {
    const v = precoComFinal90(p);
    return minimo !== null && minimo !== undefined && v < minimo ? minimo : v;
  };
  const testados = new Set();
  let melhor = null;

  async function testar(preco) {
    testados.add(preco.toFixed(2));
    const cot = await cotar(preco);
    const m = margemNoPreco({ preco, custo: ins.custo, aliquota: ins.aliquota, taxaFixa: ins.taxaFixa, cotacao: cot });
    if (!m.ok) throw new SemCotacao(m.motivo);
    const fecha = m.margemRatio >= meta - TOLERANCIA_MARGEM;
    if (fecha && (!melhor || preco < melhor.preco)) melhor = { preco, margemRatio: m.margemRatio, lucro: m.lucro };
    const passo = core.proximoPrecoAlvo({
      preco, custo: ins.custo, taxa_fixa: ins.taxaFixa, aliquota: ins.aliquota, margem_alvo: meta, comissao: m.comissao, frete: m.frete,
    });
    if (!passo.ok) return null;
    const proximo = ajustar(passo.preco);
    // Não fechou por centavos e a conta devolve o mesmo preço: o próximo ,90.
    return !fecha && proximo <= preco ? ajustar(preco + 0.01) : proximo;
  }
  async function buscar(de) {
    let preco = de;
    for (let volta = 0; volta < MAX_VOLTAS && preco !== null && !testados.has(preco.toFixed(2)); volta += 1) preco = await testar(preco);
  }

  try {
    await buscar(ajustar(inicial));
    const abaixo = precoComFinal90(LIMITE_FRETE_GRATIS - 1);
    const fechouAcima = melhor ? melhor.preco : null;
    if (fechouAcima !== null && fechouAcima >= LIMITE_FRETE_GRATIS && (minimo === null || minimo === undefined || minimo <= abaixo) && !testados.has(abaixo.toFixed(2))) {
      const proximo = await testar(abaixo);
      if (proximo !== null && proximo < LIMITE_FRETE_GRATIS) await buscar(proximo);
    }
  } catch (err) {
    if (!(err instanceof SemCotacao)) throw err;
    if (!melhor) return { ok: false, motivo: MOTIVOS.COTACAO_INDISPONIVEL, detalhe: err.message };
  }
  if (!melhor) return { ok: false, motivo: MOTIVOS.NAO_CHEGA };
  return { ok: true, preco: melhor.preco, margemPct: round2(melhor.margemRatio * 100), lucro: round2(melhor.lucro) };
}

// ─── Jobs em memória ─────────────────────────────────────────────────────────

const MOTIVO_ORFAO = `Interrompido: o servidor reiniciou ou o envio ficou mais de ${JOB_ORFAO_MS / 60000} minutos sem progresso.`;

function criarStoreMemoria() {
  const jobs = new Map();
  function varrer(agoraMs) {
    for (const [id, j] of jobs) {
      if (j.status === "processando" && agoraMs - j.atualizadoEm > JOB_ORFAO_MS) {
        j.status = "erro";
        j.erro = MOTIVO_ORFAO;
      }
      if (j.status !== "processando" && agoraMs - j.atualizadoEm > JOB_EXPIRA_MS) jobs.delete(id);
    }
  }
  return {
    varrer,
    criar(job) { jobs.set(job.id, job); return job; },
    obter(id) { return jobs.get(String(id)) || null; },
    emAndamento(clienteId) {
      for (const j of jobs.values()) if (j.status === "processando" && Number(j.clienteId) === Number(clienteId)) return j.id;
      return null;
    },
    tamanho() { return jobs.size; },
  };
}

const storePadrao = criarStoreMemoria();
const cachePreviaPadrao = new Map();

// ─── Dependências (injetáveis para teste) ────────────────────────────────────

async function carregarAnunciosPadrao(clienteId, itemIds) {
  if (!itemIds.length) return new Map();
  const pool = require("../../config/database");
  const { rows } = await pool.query(
    `SELECT item_id, titulo, thumbnail, status, listing_type_id, category_id, logistic_type, ml_user_id
       FROM meli_anuncios
      WHERE cliente_id = $1 AND item_id = ANY($2::text[])`,
    [clienteId, itemIds]
  );
  return new Map(rows.map((r) => [String(r.item_id).toUpperCase(), r]));
}

// Contexto do Motor preparado UMA vez por chamada; enriquecimento em lotes de 20.
function criarCarregadorMotorPadrao({ clienteSlug, clienteContaId }) {
  let preparado = null;
  return async function carregar(itemIds) {
    const mapa = new Map();
    if (!itemIds.length) return mapa;
    const motor = require("../motorMargem/motorMargemService");
    if (!preparado) {
      preparado = motor.prepareWorkspaceContext({ clienteSlug, clienteContaId: clienteContaId || null }, {});
      preparado.catch(() => {});
    }
    const prepared = await preparado;
    for (let i = 0; i < itemIds.length; i += LOTE_MOTOR) {
      const { itens } = await motor.enrichBatch(prepared, { itemIds: itemIds.slice(i, i + LOTE_MOTOR) }, {});
      for (const it of itens || []) mapa.set(String(it.identity.itemId).toUpperCase(), insumosDoMotor(it));
    }
    return mapa;
  };
}

function defaults(deps = {}) {
  const rebate = () => require("./meliPromocoesRebateService");
  const d = {
    now: deps.now || (() => new Date()),
    sleep: deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
    logger: deps.logger || console,
    mlFetch: deps.mlFetch || ((...a) => require("../../utils/mlClient").mlFetch(...a)),
    paginarSellerPromotions: deps.paginarSellerPromotions || ((...a) => rebate().paginarSellerPromotions(...a)),
    margemNoPreco: deps.margemNoPreco || ((...a) => rebate().margemNoPreco(...a)),
    buscarComissaoEFrete:
      deps.buscarComissaoEFrete || ((...a) => require("../shared/marketplaceCurrentQuoteService").buscarComissaoEFrete(...a)),
    aplicarPromocao: deps.aplicarPromocao || ((...a) => require("./meliPromocoesEscritaService").aplicarPromocao(...a)),
    registrarLog: deps.registrarLog || ((...a) => require("../activityLogService").registrarLog(...a)),
    carregarAnuncios: deps.carregarAnuncios || carregarAnunciosPadrao,
    criarCarregadorMotor: deps.criarCarregadorMotor || criarCarregadorMotorPadrao,
    // Background no mesmo processo, disparado pela requisição.
    agendar: deps.agendar || ((fn) => setImmediate(fn)),
    store: deps.store || storePadrao,
    cachePrevia: deps.cachePrevia || cachePreviaPadrao,
    novoId: deps.novoId || (() => crypto.randomUUID()),
  };
  return d;
}

// ─── Leituras do ML ──────────────────────────────────────────────────────────

const erroLeitura = (oQue, status) =>
  falha("ERRO_ML", `Não foi possível ler ${oQue} no Mercado Livre${status ? ` (HTTP ${status})` : ""}.`);

function promocaoPublica(p) {
  return {
    id: String(p.id),
    tipo: String(p.type || "").toUpperCase(),
    nome: p.name || null,
    status: String(p.status || "").toLowerCase() || null,
    inicio: p.start_date || null,
    fim: p.finish_date || null,
  };
}

/** A promoção precisa estar entre as da conta, de preço do vendedor, rodando ou agendada. */
async function promocaoDaConta(d, { clienteId, mlUserId, promocao }) {
  const lido = await d.paginarSellerPromotions(d, {
    clienteId, mlUserId, caminho: `/seller-promotions/users/${encodeURIComponent(mlUserId)}?app_version=v2`,
  });
  if (!lido.ok) return erroLeitura("as promoções da conta", lido.status);
  const achada = lido.resultados.map(promocaoPublica).find((p) => p.id === promocao.id && p.tipo === promocao.tipo);
  if (!achada || !STATUS_PROMOCAO.has(achada.status)) {
    return falha("PROMOCAO_NAO_ENCONTRADA", "A promoção não está entre as promoções ativas ou agendadas desta conta em que você define o preço.");
  }
  return { ok: true, promocao: achada };
}

/** Os anúncios da promoção (candidatos e os que já estão), com a faixa de preço que o ML aceita. */
async function itensDaPromocao(d, { clienteId, mlUserId, promocao }) {
  const lido = await d.paginarSellerPromotions(d, {
    clienteId, mlUserId,
    caminho: `/seller-promotions/promotions/${encodeURIComponent(promocao.id)}/items?promotion_type=${encodeURIComponent(promocao.tipo)}&app_version=v2`,
  });
  if (!lido.ok) return erroLeitura("os anúncios da promoção", lido.status);
  const itens = new Map();
  for (const it of lido.resultados) {
    const id = it.id != null ? String(it.id).toUpperCase() : null;
    const status = String(it.status || "").toLowerCase();
    if (!id || (status !== "candidate" && !STATUS_PARTICIPA.has(status))) continue;
    const participa = status !== "candidate";
    // Já participando vence a candidatura repetida (o ML pode listar as duas).
    if (itens.has(id) && !participa) continue;
    itens.set(id, {
      situacao: participa ? "participa" : "candidato",
      precoCheio: positivo(it.original_price),
      precoNaPromocao: participa ? positivo(it.price) : null,
      minimo: positivo(it.min_discounted_price),
      maximo: positivo(it.max_discounted_price),
    });
  }
  return { ok: true, itens };
}

function anuncioUsavel(anuncio, mlUserId) {
  if (!anuncio) return MOTIVOS.ANUNCIO_NAO_SINCRONIZADO;
  if (anuncio.ml_user_id && mlUserId && String(anuncio.ml_user_id) !== String(mlUserId)) return MOTIVOS.ANUNCIO_DE_OUTRA_CONTA;
  return null;
}

// ─── POST /promocoes-envio/previa ────────────────────────────────────────────

function chaveCache({ clienteId, contaId, mlUserId, promocao, itemIds }) {
  return [clienteId, contaId ?? "", mlUserId, promocao.id, promocao.tipo, itemIds.slice().sort().join(",")].join("|");
}

async function montarBasePrevia(d, { cliente, contexto, promocao, itemIds }) {
  const mlUserId = contexto.mlUserId;
  const promo = await promocaoDaConta(d, { clienteId: cliente.id, mlUserId, promocao });
  if (!promo.ok) return promo;
  const naPromo = await itensDaPromocao(d, { clienteId: cliente.id, mlUserId, promocao });
  if (!naPromo.ok) return naPromo;
  const anuncios = await d.carregarAnuncios(cliente.id, itemIds);
  const entram = itemIds.filter((id) => naPromo.itens.has(id) && !anuncioUsavel(anuncios.get(id), mlUserId) && anuncios.get(id).status === "active");
  let motor;
  try {
    motor = await d.criarCarregadorMotor({ clienteSlug: cliente.slug, clienteContaId: contexto.contaId ?? null })(entram);
  } catch (err) {
    return falha("MOTOR_INDISPONIVEL", (err && err.payload && err.payload.erro) || "Não foi possível ler a margem dos anúncios no Motor de Margem.");
  }
  return { ok: true, promocao: promo.promocao, naPromocao: naPromo.itens, anuncios, entram, motor };
}

/**
 * @param {{ cliente:{id,slug}, contexto:{mlUserId, contaId}, body:object }} p
 */
async function previa({ cliente, contexto, body } = {}, deps = {}) {
  const d = defaults(deps);
  const b = body || {};
  const p = lerPromocao(b.promocao);
  if (!p.ok) return { ...p, httpStatus: 400 };
  const m = lerMeta(b.metaPct === undefined ? META_PADRAO_PCT : b.metaPct);
  if (!m.ok) return { ...m, httpStatus: 400 };
  const ids = lerItemIds(b.itemIds);
  if (!ids.ok) return { ...ids, httpStatus: 400 };
  if (!contexto || !contexto.mlUserId) return falha("CONTA_SEM_GRANT_ML", "A conta não tem conexão do Mercado Livre vinculada.");

  const chave = chaveCache({ clienteId: cliente.id, contaId: contexto.contaId, mlUserId: contexto.mlUserId, promocao: p.promocao, itemIds: ids.itemIds });
  const agora = d.now().getTime();
  let base = d.cachePrevia.get(chave);
  if (!base || agora - base.em > PREVIA_TTL_MS || b.recarregar === true) {
    const montada = await montarBasePrevia(d, { cliente, contexto, promocao: p.promocao, itemIds: ids.itemIds });
    if (!montada.ok) return montada;
    base = { em: agora, dados: montada };
    d.cachePrevia.set(chave, base);
    // Cache pequeno: descarta os mais antigos.
    while (d.cachePrevia.size > PREVIA_CACHE_MAX) d.cachePrevia.delete(d.cachePrevia.keys().next().value);
  }
  const { promocao, naPromocao, anuncios, entram, motor } = base.dados;

  const linhas = entram.map((itemId) => {
    const a = anuncios.get(itemId);
    const np = naPromocao.get(itemId);
    const ins = motor.get(itemId) || null;
    const est = estimarPrevia({ ins, naPromocao: np, metaPct: m.metaPct, freteAplicavel: freteAplicavelDoAnuncio(a) });
    return {
      itemId,
      titulo: a.titulo || null,
      thumbnail: a.thumbnail || null,
      situacao: np.situacao,
      precoHoje: ins ? round2(ins.precoHoje) : null,
      margemHojePct: ins ? ins.margemHojePct : null,
      precoCheio: np.precoCheio,
      precoNaPromocao: np.precoNaPromocao,
      minimo: np.minimo,
      maximo: np.maximo,
      previa: est.ok ? est : { ok: false, motivo: est.motivo, motivoTexto: MOTIVO_TEXTO[est.motivo] },
    };
  });
  linhas.sort((x, y) => String(x.titulo || x.itemId).localeCompare(String(y.titulo || y.itemId), "pt-BR"));
  return {
    ok: true,
    promocao,
    metaPct: m.metaPct,
    metaPadraoPct: META_PADRAO_PCT,
    anuncios: linhas,
    // Pedidos que não podem entrar (fora da promoção, pausados, não sincronizados ou de outra conta).
    foraDaPromocao: ids.itemIds.length - entram.length,
  };
}

// ─── POST /promocoes-envio/envios (preparo) ──────────────────────────────────

async function iniciarPreparo({ cliente, contexto, body, user } = {}, deps = {}) {
  const d = defaults(deps);
  const b = body || {};
  const p = lerPromocao(b.promocao);
  if (!p.ok) return { ...p, httpStatus: 400 };
  const m = lerMeta(b.metaPct);
  if (!m.ok) return { ...m, httpStatus: 400 };
  const ids = lerItemIds(b.itemIds);
  if (!ids.ok) return { ...ids, httpStatus: 400 };
  if (!contexto || !contexto.mlUserId) return falha("CONTA_SEM_GRANT_ML", "A conta não tem conexão do Mercado Livre vinculada.");

  const agora = d.now().getTime();
  d.store.varrer(agora);
  const ativo = d.store.emAndamento(cliente.id);
  if (ativo) return falha("ENVIO_EM_ANDAMENTO", "Já há um envio para promoção em andamento para este cliente.", { envioId: ativo });

  const promo = await promocaoDaConta(d, { clienteId: cliente.id, mlUserId: contexto.mlUserId, promocao: p.promocao });
  if (!promo.ok) return promo;
  // Corrida: outro clique pode ter começado enquanto a promoção era lida.
  const outro = d.store.emAndamento(cliente.id);
  if (outro) return falha("ENVIO_EM_ANDAMENTO", "Já há um envio para promoção em andamento para este cliente.", { envioId: outro });

  const job = d.store.criar({
    id: String(d.novoId()),
    clienteId: Number(cliente.id),
    clienteSlug: cliente.slug || null,
    clienteContaId: contexto.contaId ?? null,
    mlUserId: String(contexto.mlUserId),
    userId: user && user.id != null ? user.id : null,
    promocao: promo.promocao,
    metaPct: m.metaPct,
    itemIds: ids.itemIds,
    fase: "preparo",
    status: "processando",
    erro: null,
    progresso: { total: ids.itemIds.length, processados: 0 },
    itens: null,
    execucao: null,
    criadoEm: agora,
    atualizadoEm: agora,
  });
  d.agendar(() =>
    executarPreparo(job.id, deps).catch((err) => d.logger.error(`[promo-envio ${job.id}] preparo:`, err && err.message)));
  return { ok: true, envioId: job.id };
}

function foiRateLimit(cot) {
  return Boolean(cot && cot.motivos && (cot.motivos.comissao === "ml_rate_limit" || cot.motivos.frete === "ml_rate_limit"));
}

// Cotação por preço de UM anúncio, com cache e nova tentativa em 429 (um
// cotador novo por tentativa: o do margemCotacaoEmP guarda a promessa do preço).
function criarCotacaoDoItem(d, { clienteId, itemId, anuncio, mlUserId }) {
  const cache = new Map();
  return function cotar(preco) {
    const chave = Number(preco).toFixed(2);
    if (cache.has(chave)) return cache.get(chave);
    const promessa = (async () => {
      let cot = null;
      for (let t = 1; t <= MAX_TENTATIVAS_429; t += 1) {
        const cotador = criarCotadorEmP({
          clienteId, itemId, anuncio, sellerId: mlUserId, mlUserId,
          buscarComissaoEFrete: d.buscarComissaoEFrete, mlFetch: d.mlFetch, now: d.now,
          maxCotacoes: 1, timeoutMs: COTACAO_TIMEOUT_MS,
        });
        cot = await cotador.cotar(Number(chave));
        if (!foiRateLimit(cot) || t === MAX_TENTATIVAS_429) return cot;
        await d.sleep(Math.min(1500 * 2 ** (t - 1), 10000));
      }
      return cot;
    })();
    cache.set(chave, promessa);
    return promessa;
  };
}

/** UM anúncio: preço para a meta cotado no ML, dentro da faixa da promoção. Só leitura. */
async function prepararItem(d, ctx, { itemId, anuncio, naPromocao, ins }) {
  const base = {
    itemId,
    titulo: (anuncio && anuncio.titulo) || null,
    thumbnail: (anuncio && anuncio.thumbnail) || null,
    situacao: naPromocao ? naPromocao.situacao : null,
    status: "fora",
    motivo: null,
    motivoTexto: null,
    precoHoje: ins ? round2(ins.precoHoje) : null,
    margemHojePct: ins ? ins.margemHojePct : null,
    preco: null,
    margemPct: null,
    lucro: null,
  };
  const inusavel = anuncioUsavel(anuncio, ctx.mlUserId);
  if (inusavel) return fora(base, inusavel);
  if (!naPromocao || anuncio.status !== "active") return fora(base, MOTIVOS.FORA_DA_PROMOCAO);
  if (semCusto(ins)) return fora(base, MOTIVOS.SEM_CUSTO);
  const precoHoje = num(ins.precoHoje);
  if (!(precoHoje > 0)) return fora(base, MOTIVOS.ERRO_ML, "sem o preço de hoje");

  const limite = limiteDe(naPromocao, precoHoje);
  // Ponto de partida da busca: a prévia sem os limites (o limite é conferido no preço cotado).
  const previaEst = estimarPrevia({ ins, naPromocao, metaPct: ctx.metaPct, freteAplicavel: freteAplicavelDoAnuncio(anuncio), semLimites: true });
  const r = await precoParaMeta({
    cotar: criarCotacaoDoItem(d, { clienteId: ctx.clienteId, itemId, anuncio, mlUserId: ctx.mlUserId }),
    margemNoPreco: d.margemNoPreco,
    ins,
    metaPct: ctx.metaPct,
    minimo: naPromocao.minimo,
    inicial: previaEst.ok ? previaEst.preco : limite * 0.9,
  });
  if (!r.ok && r.motivo === MOTIVOS.COTACAO_INDISPONIVEL) return fora(base, r.motivo, r.detalhe);
  if (!r.ok || r.preco >= limite - TOLERANCIA) return fora(base, MOTIVOS.NAO_CHEGA);
  if (naPromocao.maximo !== null && r.preco > naPromocao.maximo + TOLERANCIA) return fora(base, MOTIVOS.DESCONTO_PEQUENO);
  return { ...base, status: "pronto", preco: r.preco, margemPct: r.margemPct, lucro: r.lucro };
}

function tocar(d, job) {
  job.atualizadoEm = d.now().getTime();
}

/** Job do preparo: lê a promoção ao vivo, depois os anúncios em lotes de 20 (3 por vez). */
async function executarPreparo(envioId, deps = {}) {
  const d = defaults(deps);
  const job = d.store.obter(envioId);
  if (!job || job.status !== "processando" || job.fase !== "preparo") return;
  try {
    const naPromo = await itensDaPromocao(d, { clienteId: job.clienteId, mlUserId: job.mlUserId, promocao: job.promocao });
    if (!naPromo.ok) throw new Error(naPromo.motivo);
    const anuncios = await d.carregarAnuncios(job.clienteId, job.itemIds);
    const carregarMotor = d.criarCarregadorMotor({ clienteSlug: job.clienteSlug, clienteContaId: job.clienteContaId });
    const ctx = { clienteId: job.clienteId, mlUserId: job.mlUserId, metaPct: job.metaPct };

    const itens = [];
    let processados = 0;
    for (let i = 0; i < job.itemIds.length; i += LOTE_MOTOR) {
      const lote = job.itemIds.slice(i, i + LOTE_MOTOR);
      const precisam = lote.filter((id) => naPromo.itens.has(id) && !anuncioUsavel(anuncios.get(id), job.mlUserId));
      let motor = new Map();
      let erroMotor = null;
      try {
        motor = await carregarMotor(precisam);
      } catch (err) {
        erroMotor = (err && err.payload && err.payload.erro) || (err && err.message) || "Motor de Margem indisponível";
      }
      const resultados = await mapComLimite(lote, CONCORRENCIA_ITENS, async (itemId) => {
        let r;
        try {
          if (erroMotor && precisam.includes(itemId)) throw new Error(erroMotor);
          r = await prepararItem(d, ctx, { itemId, anuncio: anuncios.get(itemId) || null, naPromocao: naPromo.itens.get(itemId) || null, ins: motor.get(itemId) || null });
        } catch (err) {
          const a = anuncios.get(itemId) || {};
          r = {
            itemId, titulo: a.titulo || null, thumbnail: a.thumbnail || null, situacao: null, status: "fora", motivo: MOTIVOS.ERRO_ML,
            motivoTexto: `${MOTIVO_TEXTO.ERRO_ML} (${(err && err.message) || "erro"})`,
            precoHoje: null, margemHojePct: null, preco: null, margemPct: null, lucro: null,
          };
        }
        processados += 1;
        job.progresso.processados = Math.max(job.progresso.processados, processados);
        tocar(d, job);
        return r;
      });
      itens.push(...resultados);
    }
    // Prontos primeiro; dentro de cada grupo, a ordem do título.
    itens.sort((a, b) => (a.status === b.status
      ? String(a.titulo || a.itemId).localeCompare(String(b.titulo || b.itemId), "pt-BR")
      : a.status === "pronto" ? -1 : 1));
    if (job.status !== "processando") return; // virou órfão enquanto rodava
    job.itens = itens;
    job.progresso.processados = job.itemIds.length;
    job.status = "concluido";
    tocar(d, job);
  } catch (err) {
    d.logger.error(`[promo-envio ${envioId}] erro no preparo:`, err && err.message);
    job.status = "erro";
    job.erro = String((err && err.message) || "Erro inesperado ao conferir os preços.").slice(0, 800);
    tocar(d, job);
  }
}

// ─── GET /promocoes-envio/envios/:envioId ────────────────────────────────────

function serializarExecucao(execucao, status) {
  if (!execucao) return null;
  const interrompida = status === "erro";
  const itens = execucao.itens.map((it) => (interrompida && it.status === "pendente"
    ? { ...it, status: "falha", codigo: "INTERROMPIDO", motivo: "O envio foi interrompido antes deste anúncio. Nada foi enviado para ele." }
    : { ...it }));
  return { total: itens.length, processados: itens.filter((it) => it.status !== "pendente").length, itens };
}

function serializar(job) {
  return {
    id: job.id,
    fase: job.fase,
    status: job.status,
    erro: job.erro,
    promocao: { id: job.promocao.id, tipo: job.promocao.tipo, nome: job.promocao.nome, fim: job.promocao.fim },
    metaPct: job.metaPct,
    progresso: { total: job.progresso.total, processados: Math.min(job.progresso.processados, job.progresso.total) },
    itens: job.itens ? job.itens.map((it) => ({ ...it })) : null,
    execucao: serializarExecucao(job.execucao, job.status),
  };
}

// Só o MESMO cliente, com a MESMA conta ML, lê ou executa o envio.
function envioDoCliente(d, { envioId, cliente, mlUserId }) {
  d.store.varrer(d.now().getTime());
  const job = d.store.obter(envioId);
  const naoAchou = { ...falha("ENVIO_NAO_ENCONTRADO", "Envio não encontrado. Se o servidor reiniciou, comece de novo."), httpStatus: 404 };
  if (!job || Number(job.clienteId) !== Number(cliente.id)) return naoAchou;
  if (mlUserId && String(job.mlUserId) !== String(mlUserId)) return naoAchou;
  return { ok: true, job };
}

async function lerEnvio({ envioId, cliente, mlUserId } = {}, deps = {}) {
  const d = defaults(deps);
  const r = envioDoCliente(d, { envioId, cliente, mlUserId });
  if (!r.ok) return r;
  return { ok: true, envio: serializar(r.job) };
}

// ─── POST /promocoes-envio/envios/:envioId/enviar (ESCRITA REAL) ─────────────

/**
 * Valida antes de qualquer escrita; o job envia um anúncio por vez. `execucao`
 * traz só os deste pedido: "Tentar de novo as falhas" é um novo pedido com os
 * que falharam.
 */
async function iniciarExecucao({ envioId, cliente, mlUserId, body, user, ip = null } = {}, deps = {}) {
  const d = defaults(deps);
  const r = envioDoCliente(d, { envioId, cliente, mlUserId });
  if (!r.ok) return r;
  const job = r.job;
  if (job.status === "processando") return falha("ENVIO_EM_ANDAMENTO", "Este envio ainda está em andamento.", { envioId: job.id });
  if (!job.itens) return falha("PREPARO_NAO_CONCLUIDO", "Os preços ainda não foram conferidos (ou a conferência falhou): não há o que enviar.");
  const ids = lerItemIds(body && body.itemIds);
  if (!ids.ok) return { ...ids, httpStatus: 400 };
  const prontos = new Map(job.itens.filter((it) => it.status === "pronto").map((it) => [it.itemId, it]));
  const invalido = ids.itemIds.find((id) => !prontos.has(id));
  if (invalido) return { ...falha("ITEM_NAO_PRONTO", `O anúncio ${invalido} não está entre os prontos para enviar.`), httpStatus: 400 };
  const ativo = d.store.emAndamento(cliente.id);
  if (ativo) return falha("ENVIO_EM_ANDAMENTO", "Já há um envio para promoção em andamento para este cliente.", { envioId: ativo });

  job.fase = "envio";
  job.status = "processando";
  job.erro = null;
  job.execucao = {
    itens: ids.itemIds.map((itemId) => ({ itemId, status: "pendente", codigo: null, motivo: null, precoConfirmado: null })),
  };
  tocar(d, job);
  const ctx = { user: user || null, ip };
  d.agendar(() =>
    executarEnvio(job.id, ids.itemIds, ctx, deps).catch((err) => d.logger.error(`[promo-envio ${job.id}] envio:`, err && err.message)));
  return { ok: true };
}

async function executarEnvio(envioId, itemIds, ctx = {}, deps = {}) {
  const d = defaults(deps);
  const job = d.store.obter(envioId);
  if (!job || job.status !== "processando" || job.fase !== "envio") return;
  const prontos = new Map((job.itens || []).map((it) => [it.itemId, it]));
  try {
    for (const itemId of itemIds) {
      const it = prontos.get(itemId);
      let r;
      if (!it || it.status !== "pronto" || it.preco === null) {
        r = falha("NAO_PRONTO", "O anúncio não estava pronto para enviar.");
      } else {
        try {
          r = await d.aplicarPromocao({
            clienteId: job.clienteId,
            itemId,
            mlUserId: job.mlUserId,
            promotionId: job.promocao.id,
            precoNovo: it.preco,
            // Já participa: o PUT altera o preço mesmo quando a participação não forma o preço agora.
            alterarParticipacao: it.situacao === "participa",
          });
        } catch (err) {
          r = falha("ERRO_INTERNO", `Erro ao enviar para a promoção: ${(err && err.message) || "erro desconhecido"}`);
        }
      }
      const alvo = job.execucao.itens.find((x) => x.itemId === itemId);
      if (alvo) {
        const okItem = Boolean(r && r.ok);
        alvo.status = okItem ? "ok" : "falha";
        alvo.codigo = okItem ? null : (r && r.codigo) || "FALHA";
        alvo.motivo = okItem ? null : (r && r.motivo) || null;
        alvo.precoConfirmado = okItem && num(r.precoConfirmado) !== null ? round2(num(r.precoConfirmado)) : null;
      }
      tocar(d, job);
      try {
        await d.registrarLog({
          userId: ctx.user ? ctx.user.id ?? null : null,
          userEmail: ctx.user ? ctx.user.email ?? null : null,
          userNome: ctx.user ? ctx.user.nome ?? null : null,
          acao: "anuncios_meli.promocoes_envio.aplicar",
          detalhes: {
            envio_id: job.id,
            cliente_slug: job.clienteSlug,
            cliente_conta_id: job.clienteContaId,
            item_id: itemId,
            promotion_id: job.promocao.id,
            tipo: job.promocao.tipo,
            meta_pct: job.metaPct,
            preco_enviado: it ? it.preco : null,
            metodo: r && r.ok ? r.metodo || null : null,
            preco_confirmado: r && r.ok ? (r.precoConfirmado ?? null) : null,
            codigo: r && r.ok ? null : (r && r.codigo) || null,
            motivo: r && r.ok ? null : (r && r.motivo) || null,
          },
          ip: ctx.ip || null,
          status: r && r.ok ? "sucesso" : "erro",
        });
      } catch (_) {
        // falha de log não derruba o lote
      }
    }
    job.status = "concluido";
    tocar(d, job);
  } catch (err) {
    d.logger.error(`[promo-envio ${envioId}] erro no envio:`, err && err.message);
    job.status = "erro";
    job.erro = "Erro inesperado no envio.";
    tocar(d, job);
  }
}

module.exports = {
  // API usada pelo controller
  previa,
  iniciarPreparo,
  lerEnvio,
  iniciarExecucao,
  // workers e peças (exportados para teste)
  executarPreparo,
  executarEnvio,
  prepararItem,
  precoParaMeta,
  estimarPrevia,
  insumosDoMotor,
  itensDaPromocao,
  precoComFinal90,
  lerMeta,
  lerItemIds,
  lerPromocao,
  criarStoreMemoria,
  MOTIVOS,
  MOTIVO_TEXTO,
  META_PADRAO_PCT,
  MAX_ITENS,
  JOB_ORFAO_MS,
};
