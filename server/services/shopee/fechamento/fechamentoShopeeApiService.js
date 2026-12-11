// Orquestrador do fechamento Shopee via API:
//   contexto (cliente + Conta Shopee ativa + competência)
//   → base de custos vinculada (MESMO caminho do fechamento Shopee por planilha)
//   → extração (somente leitura na Shopee, via gateway)
//   → cálculo puro → Excel.
// Na Shopee nada é gravado (o grant só é LIDO). No banco: a extração crua
// (shopee_fechamento_extracoes) e, ao salvar, o cálculo
// (shopee_fechamento_calculos) + a entrega de sempre (entregas_cliente).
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
const repo = require("./fechamentoShopeeApiRepository");
const { criarEntrega } = require("../../entregasClienteService");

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

// Piloto: SHOPEE_FECHAMENTO_API_CONTAS = "147,236" lista as Contas liberadas.
// Ausente = nenhuma (fail-closed). NÃO existe curinga: "*" libera nada — cada
// Conta entra na lista de propósito.
function contaLiberada(contaId, env = process.env) {
  const raw = String(env.SHOPEE_FECHAMENTO_API_CONTAS || "").trim();
  return raw
    .split(",")
    .map((x) => x.trim())
    .filter((x) => /^[1-9]\d*$/.test(x))
    .map(Number)
    .includes(Number(contaId));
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
    return { base, costRows, costMap: buildShopeeCostMap(costRows), erro: null };
  } catch (err) {
    return { base: null, costRows: null, costMap: null, erro: { code: err.code || "BASE_NAO_RESOLVIDA", message: err.message } };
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
    repo,
    criarEntrega,
    now: Date.now,
  };
}

// Base CONGELADA (linhas cruas gravadas no cálculo) → mesmo formato de
// resolverCustos. Reabrir um fechamento salvo usa ESTA base, não a atual.
function custosCongelados(calculo) {
  if (!calculo.costRows) return { base: calculo.base, costRows: null, costMap: null, erro: { code: "BASE_NAO_RESOLVIDA", message: "o cálculo salvo não tinha base de custos" } };
  return { base: calculo.base, costRows: calculo.costRows, costMap: buildShopeeCostMap(calculo.costRows), erro: null };
}

// Motor puro + a pendência de base ausente. Única porta de cálculo: processar,
// salvar e reabrir passam por aqui (o Portal e o Excel nunca recalculam).
function calcular(snap, custos, ajustes) {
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
  return resultado;
}

function nomeExcel(ctx) {
  return `fechamento-shopee-api-${ctx.conta.id}-${ctx.competencia}.xlsx`;
}

function excelBase64(resultado, ctx, snap) {
  return Buffer.from(gerarExcelBuffer(resultado, { conta: ctx.conta, snapshot: snap })).toString("base64");
}

function idPositivo(raw, campo, code) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw criarErro(400, `${campo} inválido.`, code);
  return n;
}

// Extração gravada desta Conta/competência: a pedida (id) ou a mais recente.
async function carregarExtracaoSalva(ctx, extracaoIdRaw, deps) {
  let id = null;
  if (extracaoIdRaw !== undefined && extracaoIdRaw !== null && String(extracaoIdRaw).trim() !== "") {
    id = idPositivo(extracaoIdRaw, "extracaoId", "EXTRACAO_ID_INVALIDO");
  } else {
    const ultima = await deps.repo.ultimaExtracao(deps.db, { clienteContaId: ctx.conta.id, competencia: ctx.competencia });
    id = ultima ? ultima.id : null;
  }
  const lida = id ? await deps.repo.lerExtracao(deps.db, { id, clienteContaId: ctx.conta.id, competencia: ctx.competencia }) : null;
  if (!lida) {
    throw criarErro(404, `Nenhuma extração Shopee gravada para ${ctx.competencia} nesta conta. Use "Nova extração da Shopee".`, "SEM_EXTRACAO_SALVA");
  }
  return lida;
}

// GET status: o que falta para rodar, sem chamar a Shopee.
async function obterStatusFechamentoShopeeApi(params, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto(params, deps);
  const cfg = deps.readLiveConfig(APP);
  const grant = await deps.lerGrantLive(ctx.conta.id, { app: APP, db: deps.db });
  const custos = await resolverCustos(ctx, deps);
  const ultimaExtracao = await deps.repo.ultimaExtracao(deps.db, { clienteContaId: ctx.conta.id, competencia: ctx.competencia });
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
    // Extração já gravada: processar com ela NÃO consulta a Shopee.
    ultimaExtracao,
    pronto: !!cfg.configured && !!grant && grant.status === "active" && !!custos.base,
  };
}

// POST processar. `origem`:
//   "shopee" (padrão, compatível com a CLI) → extrai da Shopee e GRAVA a extração;
//   "salva"  → usa a extração gravada (extracaoId ou a mais recente), sem Shopee.
// Calcula sempre com a base ATUAL. `snapshot` (só CLI/teste) recalcula sem gravar.
async function gerarFechamentoShopeeApi(
  { clienteSlugRaw, clienteContaIdRaw, periodoRaw, deRaw, ateRaw, ajustesRaw = {}, origem = "shopee", extracaoIdRaw = null, userId = null, snapshot = null, snapshotAnterior = null, incluirExcel = true, incluirSnapshot = false, limitePedidos = null },
  depsOverride = {}
) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, deRaw, ateRaw }, deps);
  const ajustes = parseAjustes(ajustesRaw);
  const origemNorm = String(origem || "shopee").toLowerCase();
  if (!["shopee", "salva"].includes(origemNorm)) throw criarErro(400, "origem: shopee ou salva.", "ORIGEM_INVALIDA");
  const custos = await resolverCustos(ctx, deps);

  let snap = snapshot;
  let extracao = null;
  let avisoPersistencia = null;
  if (snap) {
    if (snap.competencia !== ctx.competencia || (snap.conta && Number(snap.conta.id) !== ctx.conta.id) || (snap.app && snap.app !== APP)) {
      throw criarErro(400, "O snapshot enviado é de outra conta ou competência.", "SNAPSHOT_INCOMPATIVEL");
    }
  } else if (origemNorm === "salva") {
    const lida = await carregarExtracaoSalva(ctx, extracaoIdRaw, deps);
    snap = lida.snapshot;
    extracao = lida.meta;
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
    // Amostra (CLI) nunca vira extração gravada: não é fechamento.
    if (!limitePedidos) {
      try {
        extracao = await deps.repo.gravarExtracao(deps.db, {
          clienteContaId: ctx.conta.id, competencia: ctx.competencia, app: APP,
          shopId: ctx.conta.shopId, snapshot: snap, criadoPor: userId,
        });
      } catch (err) {
        // A extração deu certo; só não ficou gravada. O resultado aparece, mas
        // salvar exige extração gravada — a tela diz isso, não esconde.
        console.error("[shopee-fechamento-api] falha ao gravar extração:", err && err.code, err && err.message);
        avisoPersistencia = { code: "EXTRACAO_NAO_GRAVADA", mensagem: "A extração não foi gravada; o fechamento não pode ser salvo. Tente de novo." };
      }
    }
  }

  const resultado = calcular(snap, custos, ajustes);
  const out = {
    ok: true,
    fonteVendas: "api",
    marketplace: "shopee",
    periodo: ctx.periodo,
    appUsado: APP,
    conta: ctx.conta,
    origem: snapshot ? "snapshot" : origemNorm,
    extracao,
    avisoPersistencia,
    costsSource: custos.costMap ? "base" : null,
    costsBase: custos.base,
    ...resultado,
    resultadoSha256: repo.impressaoResultado(resultado),
    excelFileName: nomeExcel(ctx),
    excelBase64: incluirExcel ? excelBase64(resultado, ctx, snap) : null,
  };
  if (incluirSnapshot) out.snapshot = snap;
  return out;
}

// Cards de leitura rápida gravados na entrega (preview interno/legado). Campo
// ausente = disponivel:false, nunca R$ 0.
function cardsShopee(summary) {
  const s = summary || {};
  const sh = s.shopee || {};
  const card = (titulo, valor, subtitulo) => ({
    titulo, subtitulo,
    valor: valor === null || valor === undefined || !Number.isFinite(Number(valor)) ? null : Number(valor),
    disponivel: !(valor === null || valor === undefined || !Number.isFinite(Number(valor))),
  });
  return [
    card("Resultado Final", s.finalResult, "LC menos Ads, Venforce, afiliados e FULL (pendente se algum não foi informado)."),
    card("Faturamento bruto comercial", sh.faturamentoBrutoComercial && sh.faturamentoBrutoComercial.aposCupons, "Todos os pedidos do mês, após cupons do vendedor."),
    card("Faturamento pago", sh.faturamentoPago && sh.faturamentoPago.aposCupons, "Pedidos pagos, após cupons do vendedor."),
    card("Receita concluída", s.grossRevenueTotal, "Vendas concluídas, após cupons — base do LC/MC."),
    card("LC Total", s.contributionProfitTotal, "Só vendas concluídas."),
    card("MC Calculada (%)", s.contributionMarginCalculated === null || s.contributionMarginCalculated === undefined ? null : Number(s.contributionMarginCalculated) * 100, "LC sobre a receita com custo."),
    card("Cobertura da base (%)", s.calculatedCoveragePercent, "Receita concluída com custo identificado."),
  ];
}

// POST salvar. O servidor RECALCULA (extração gravada + base atual + ajustes) e
// só grava se a impressão bater com a que o gestor viu (`resultadoSha256`):
// nenhum número vem do navegador. Grava o cálculo (base congelada) e cria a
// entrega de sempre — mesmas regras de duplicidade/substituir do Mercado Livre.
async function salvarFechamentoShopeeApi(
  { clienteSlugRaw, clienteContaIdRaw, periodoRaw, extracaoIdRaw, ajustesRaw = {}, resultadoSha256Raw, substituir = false, userId = null },
  depsOverride = {}
) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  if (ctx.periodo.tipo !== "mes") throw criarErro(400, "Só uma competência mensal (YYYY-MM) pode ser salva.", "COMPETENCIA_OBRIGATORIA");
  const shaVisto = String(resultadoSha256Raw || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(shaVisto)) throw criarErro(400, "resultadoSha256 é obrigatório (o resultado processado que você está salvando).", "RESULTADO_OBRIGATORIO");
  idPositivo(extracaoIdRaw, "extracaoId", "EXTRACAO_ID_INVALIDO");
  const ajustes = parseAjustes(ajustesRaw);
  const { meta: extracao, snapshot: snap } = await carregarExtracaoSalva(ctx, extracaoIdRaw, deps);
  const custos = await resolverCustos(ctx, deps);
  const resultado = calcular(snap, custos, ajustes);
  const sha = repo.impressaoResultado(resultado);
  if (sha !== shaVisto) {
    throw criarErro(409, "O resultado mudou desde o processamento (base de custos ou ajustes diferentes). Processe de novo antes de salvar.", "RESULTADO_DIVERGENTE");
  }

  const s = resultado.summary;
  const calculo = await deps.repo.gravarCalculo(deps.db, {
    extracaoId: extracao.id,
    clienteContaId: ctx.conta.id,
    competencia: ctx.competencia,
    versaoCalculo: s.versaoCalculo,
    base: custos.base,
    costRows: custos.costRows,
    ajustes,
    resumo: {
      faturamentoBrutoComercial: s.shopee.faturamentoBrutoComercial,
      faturamentoPago: s.shopee.faturamentoPago,
      receitaConcluida: s.grossRevenueTotal,
      lc: s.contributionProfitTotal,
      mc: s.contributionMarginCalculated,
      resultadoFinal: s.finalResult,
      cobertura: s.calculatedCoveragePercent,
      statusResultado: s.statusResultado,
      pedidos: s.ordersTotalCount,
    },
    resultadoSha256: sha,
    criadoPor: userId,
  });

  const payload = {
    versao: 1,
    tipo: "fechamento_mensal",
    titulo: "Fechamento Financeiro",
    periodo: ctx.competencia,
    marketplace: "shopee",
    cliente: { slug: ctx.cliente.slug, nome: ctx.cliente.nome || null },
    summary: s,
    summaryNormalized: s,
    detailedRows: resultado.detailedRows,
    detailedRowsCompletas: true,
    unmatchedIds: [],
    cards: cardsShopee(s),
    competencia: { periodoDetectado: ctx.competencia, divergente: false },
    metadados: {
      geradoEm: new Date(deps.now()).toISOString(),
      origem: "financeiro-v3-api-shopee",
      fonteVendas: "api-shopee",
      marketplace: "shopee",
      versaoCalculo: s.versaoCalculo,
      ajustes,
      base: custos.base ? { id: custos.base.id ?? null, slug: custos.base.slug ?? null, nome: custos.base.nome ?? null } : null,
      shopeeApi: {
        calculoId: calculo.id,
        extracaoId: extracao.id,
        extracaoSha256: extracao.sha256,
        extraidoEm: extracao.extraidoEm,
        extracaoIntegral: extracao.integral,
        resultadoSha256: sha,
      },
    },
  };

  const salvo = await deps.criarEntrega({
    userId,
    body: {
      tipo: "fechamento_mensal",
      titulo: "Fechamento Financeiro",
      periodo: ctx.competencia,
      cliente_slug: ctx.cliente.slug,
      cliente_conta_id: ctx.conta.id,
      status: "rascunho",
      payload_json: payload,
      origem_tipo: "fechamento_financeiro",
      ...(substituir === true ? { substituir: true } : {}),
    },
  });
  const entrega = salvo && salvo.entrega ? salvo.entrega : null;
  return {
    ok: true,
    calculo: { id: calculo.id, criadoEm: calculo.criadoEm, resultadoSha256: sha },
    extracao,
    entrega: entrega
      ? { id: entrega.id, status: entrega.status, periodo: entrega.periodo, publicado: !!entrega.publicado, created_at: entrega.created_at, cliente_conta_id: entrega.cliente_conta_id }
      : null,
  };
}

// GET de um cálculo salvo: recalcula da extração gravada com a base CONGELADA
// e os ajustes gravados, e confere a impressão. Paridade garantida: o que a
// tela mostra e o Excel baixado são o MESMO resultado que foi salvo.
async function obterCalculoShopeeApi({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, calculoIdRaw, incluirExcel = false }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const calculoId = idPositivo(calculoIdRaw, "calculoId", "CALCULO_ID_INVALIDO");
  const calculo = await deps.repo.lerCalculo(deps.db, { id: calculoId, clienteContaId: ctx.conta.id });
  if (!calculo || calculo.competencia !== ctx.competencia) {
    throw criarErro(404, "Cálculo salvo não encontrado para esta conta e competência.", "CALCULO_NAO_ENCONTRADO");
  }
  const lida = await deps.repo.lerExtracao(deps.db, { id: calculo.extracaoId, clienteContaId: ctx.conta.id, competencia: ctx.competencia });
  if (!lida) throw criarErro(404, "A extração deste cálculo não está mais gravada.", "SEM_EXTRACAO_SALVA");
  const custos = custosCongelados(calculo);
  const resultado = calcular(lida.snapshot, custos, calculo.ajustes);
  const sha = repo.impressaoResultado(resultado);
  if (sha !== calculo.resultadoSha256) {
    throw criarErro(
      409,
      `O motor atual (${resultado.summary.versaoCalculo}) não reproduz este fechamento salvo (${calculo.versaoCalculo}). Os números gravados na entrega continuam valendo; reprocesse para um cálculo novo.`,
      "CALCULO_NAO_REPRODUZIDO"
    );
  }
  return {
    ok: true,
    fonteVendas: "api",
    marketplace: "shopee",
    periodo: ctx.periodo,
    appUsado: APP,
    conta: ctx.conta,
    origem: "calculo_salvo",
    calculo: { id: calculo.id, criadoEm: calculo.criadoEm, versaoCalculo: calculo.versaoCalculo, ajustes: calculo.ajustes },
    extracao: lida.meta,
    costsSource: custos.costMap ? "base" : null,
    costsBase: calculo.base,
    ...resultado,
    resultadoSha256: sha,
    excelFileName: nomeExcel(ctx),
    excelBase64: incluirExcel ? excelBase64(resultado, ctx, lida.snapshot) : null,
  };
}

module.exports = {
  obterStatusFechamentoShopeeApi,
  gerarFechamentoShopeeApi,
  salvarFechamentoShopeeApi,
  obterCalculoShopeeApi,
  parseAjustes,
  resolverContexto,
  contaLiberada,
  cardsShopee,
  APP,
};
