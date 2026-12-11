// Orquestrador do fechamento Shopee via API:
//   contexto (cliente + Conta Shopee ativa + competência)
//   → base de custos vinculada (MESMO caminho do fechamento Shopee por planilha)
//   → extração (somente leitura na Shopee, via gateway)
//   → cálculo puro → Excel.
// Nada é gravado: nem no banco, nem na Shopee. O grant só é LIDO.
const pool = require("../../../config/database");
const { resolverClientePorIdOuSlug, obterConta } = require("../../clienteContas/clienteContaService");
const { buildCostRowsFromBase } = require("../../bases/baseCustosService");
const { buildShopeeCostMap } = require("../../fechamentoFinanceiro/shopeePerformanceService");
const { resolverPeriodo } = require("./periodoShopee");
const { parseMoneyValue } = require("../../../utils/numberUtils");
const { CODIGOS_CANONICOS } = require("../../../utils/erroContextoCanonico");
const { readLiveConfig } = require("../shopeeLiveConfig");
const { createShopeeShopApi, ShopeeApiError, CODES } = require("./shopeeShopApi");
const { criarTokenProvider, lerGrantLive } = require("./shopeeShopToken");
const { extrairFechamentoShopee } = require("./extracaoFinanceiraShopee");
const { calcularFechamentoShopeeApi } = require("./calculoFinanceiroShopee");
const { gerarExcelBuffer } = require("./exportarExcelShopee");

// O fechamento financeiro usa EXPLICITAMENTE o app ERP (pedidos + pagamentos).
// O grant Marketing responde error_api_permission nesses endpoints (provado
// em 07/12/2026 na conta 236) e nunca é usado aqui.
const APP = "erp";
// Uma extração por Conta por vez neste processo (evita dobrar a carga na Shopee).
const emAndamento = new Set();

function criarErro(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

const STATUS_POR_CODIGO_API = Object.freeze({
  [CODES.NAO_CONFIGURADO]: 503,
  [CODES.TOKEN_INVALIDO]: 409,
  [CODES.SEM_PERMISSAO]: 403,
  [CODES.GATEWAY_PATH]: 503,
  [CODES.GATEWAY]: 502,
  [CODES.LIMITE]: 429,
  [CODES.TIMEOUT]: 504,
  [CODES.UPSTREAM_5XX]: 502,
});

function parseAjustes(body) {
  const out = {};
  for (const [campo, label] of [["ads", "ADS"], ["venforce", "Venforce"], ["affiliates", "Afiliados"], ["fullCost", "FULL"]]) {
    const raw = body ? body[campo] : undefined;
    // Vazio = NÃO informado (null), nunca despesa zero confirmada: o
    // resultado final fica pendente até Ads, Venforce e FULL serem informados.
    if (raw === undefined || raw === null || String(raw).trim() === "") {
      out[campo] = null;
      continue;
    }
    const parsed = parseMoneyValue(raw);
    if (!parsed.valid) throw criarErro(400, `${label}: formato monetário inválido ou ambíguo.`, "AJUSTE_INVALIDO");
    out[campo] = parsed.value;
  }
  return out;
}

// Homologação: SHOPEE_FECHAMENTO_API_CONTAS = "236,240" restringe às Contas
// piloto; "*" libera todas. Ausente = nenhuma (fail-closed). As rotas HTTP
// são admin-only; a CLI roda no Shell do Render.
function contaLiberada(contaId, env = process.env) {
  const raw = String(env.SHOPEE_FECHAMENTO_API_CONTAS || "").trim();
  if (raw === "*") return true;
  return raw.split(",").map((x) => Number(x.trim())).filter(Boolean).includes(Number(contaId));
}

async function resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, deRaw, ateRaw }, deps) {
  const periodo = resolverPeriodo({ periodo: periodoRaw, de: deRaw, ate: ateRaw }, deps.now());
  const competencia = periodo.chave;
  const cliente = await deps.resolverClientePorIdOuSlug({ clienteSlug: clienteSlugRaw });
  const contaId = Number(clienteContaIdRaw);
  if (!Number.isInteger(contaId) || contaId <= 0) throw criarErro(400, "conta é obrigatória (clienteContaId da Conta Shopee).", "CONTA_OBRIGATORIA");
  const conta = await deps.obterConta(contaId);
  if (Number(conta.cliente_id) !== Number(cliente.id)) {
    throw criarErro(403, "Esta conta não pertence ao cliente informado.", CODIGOS_CANONICOS.CONTA_NAO_PERTENCE_AO_CLIENTE);
  }
  if (conta.ativo === false) throw criarErro(409, `A conta "${conta.nome}" foi desativada.`, CODIGOS_CANONICOS.CONTA_INATIVA);
  if (String(conta.marketplace || "").toLowerCase() !== "shopee") {
    throw criarErro(400, "Este fechamento pela API é só para Contas Shopee.", "FECHAMENTO_API_SO_SHOPEE");
  }
  if (!deps.contaLiberada(conta.id)) {
    throw criarErro(403, `Conta #${conta.id} fora do piloto do fechamento Shopee via API (SHOPEE_FECHAMENTO_API_CONTAS).`, "FECHAMENTO_API_FORA_DO_PILOTO");
  }
  return {
    cliente,
    conta: { id: Number(conta.id), nome: conta.nome, cliente: cliente.nome, shopId: conta.external_account_id || null },
    competencia,
    periodo,
  };
}

// Base vinculada → costMap. Sem base: o fechamento ainda mostra receita e
// líquido, mas TODO o LC fica pendente (nunca custo zero).
async function resolverCustos(ctx, deps) {
  try {
    const { base, costRows } = await deps.buildCostRowsFromBase({
      baseId: null,
      clienteSlug: ctx.cliente.slug,
      marketplace: "shopee",
      clienteContaId: ctx.conta.id,
    });
    return { base, costMap: buildShopeeCostMap(costRows), erro: null };
  } catch (err) {
    return { base: null, costMap: null, erro: { code: err.code || "BASE_NAO_RESOLVIDA", message: err.message } };
  }
}

function defaultDeps() {
  return {
    db: pool,
    resolverClientePorIdOuSlug,
    obterConta,
    buildCostRowsFromBase,
    readLiveConfig,
    criarTokenProvider,
    createShopeeShopApi,
    extrair: extrairFechamentoShopee,
    lerGrantLive,
    contaLiberada,
    now: Date.now,
  };
}

// GET status: o que falta para rodar, sem chamar a Shopee.
async function obterStatusFechamentoShopeeApi(params, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto(params, deps);
  const cfg = deps.readLiveConfig(APP);
  const grant = await deps.lerGrantLive(ctx.conta.id, { app: APP, db: deps.db });
  const custos = await resolverCustos(ctx, deps);
  const expira = grant ? new Date(grant.access_token_expires_at).getTime() : null;
  return {
    marketplace: "shopee",
    periodo: ctx.periodo,
    conta: ctx.conta,
    appUsado: APP,
    app: { configurado: !!cfg.configured, faltando: cfg.faltando || [] },
    grant: grant
      ? { status: grant.status, shopId: String(grant.shop_id), accessTokenExpiraEm: grant.access_token_expires_at, vencido: !(expira > deps.now()) }
      : null,
    base: custos.base ? { vinculada: true, ...custos.base } : { vinculada: false, erro: custos.erro },
    pronto: !!cfg.configured && !!grant && grant.status === "active" && !!custos.base,
  };
}

// POST: extrai, calcula e (opcional) gera o Excel. `snapshot` opcional permite
// recalcular sem chamar a Shopee de novo (mesma extração, outra base/ajuste).
async function gerarFechamentoShopeeApi(
  { clienteSlugRaw, clienteContaIdRaw, periodoRaw, deRaw, ateRaw, ajustesRaw = {}, snapshot = null, snapshotAnterior = null, incluirExcel = true, incluirSnapshot = false, limitePedidos = null },
  depsOverride = {}
) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, deRaw, ateRaw }, deps);
  const ajustes = parseAjustes(ajustesRaw);
  const custos = await resolverCustos(ctx, deps);

  let snap = snapshot;
  if (snap) {
    if (snap.competencia !== ctx.competencia || (snap.conta && Number(snap.conta.id) !== ctx.conta.id) || (snap.app && snap.app !== APP)) {
      throw criarErro(400, "O snapshot enviado é de outra conta ou competência.", "SNAPSHOT_INCOMPATIVEL");
    }
  } else {
    if (emAndamento.has(ctx.conta.id)) {
      throw criarErro(409, "Já existe uma extração Shopee em andamento para esta conta.", "EXTRACAO_EM_ANDAMENTO");
    }
    emAndamento.add(ctx.conta.id);
    const cfg = deps.readLiveConfig(APP);
    try {
      const api = deps.createShopeeShopApi({
        config: cfg,
        tokenProvider: deps.criarTokenProvider(ctx.conta.id, { app: APP, chaveCifra: cfg.chaveCifra, db: deps.db, now: deps.now }),
      });
      snap = await deps.extrair({ api, periodo: ctx.periodo, conta: { id: ctx.conta.id, nome: ctx.conta.nome }, app: APP, now: deps.now, limitePedidos, snapshotAnterior });
    } catch (err) {
      if (err instanceof ShopeeApiError) {
        const e = criarErro(STATUS_POR_CODIGO_API[err.code] || 502, err.message, err.code);
        e.detalhe = err.toJSON();
        throw e;
      }
      throw err;
    } finally {
      emAndamento.delete(ctx.conta.id);
    }
  }

  const resultado = calcularFechamentoShopeeApi({ snapshot: snap, costMap: custos.costMap, ajustes });
  if (!custos.costMap) {
    resultado.pendencias.unshift({
      codigo: "BASE_NAO_RESOLVIDA",
      severidade: "bloqueante",
      mensagem: `Sem base de custos Shopee utilizável para a conta: ${custos.erro ? custos.erro.message : "—"}. Nenhum LC foi calculado.`,
    });
    resultado.summary.pendenciasBloqueantes += 1;
    resultado.summary.pendenciasTotal += 1;
    resultado.summary.statusResultado = "provisorio";
  }

  const out = {
    ok: true,
    fonteVendas: "api",
    marketplace: "shopee",
    periodo: ctx.periodo,
    appUsado: APP,
    conta: ctx.conta,
    costsSource: custos.costMap ? "base" : null,
    costsBase: custos.base,
    ...resultado,
    excelFileName: `fechamento-shopee-api-${ctx.conta.id}-${ctx.competencia}.xlsx`,
    excelBase64: incluirExcel ? Buffer.from(gerarExcelBuffer(resultado, { conta: ctx.conta, snapshot: snap })).toString("base64") : null,
  };
  if (incluirSnapshot) out.snapshot = snap;
  return out;
}

module.exports = { obterStatusFechamentoShopeeApi, gerarFechamentoShopeeApi, parseAjustes, resolverContexto, contaLiberada, APP };
