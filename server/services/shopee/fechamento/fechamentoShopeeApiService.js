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
const { calcularFechamentoShopeeApi, VISAO_VALIDAS } = require("./calculoFinanceiroShopee");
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

function validarVisao(visao) {
  if (visao != null && !["concluidas", VISAO_VALIDAS].includes(visao)) {
    throw criarErro(400, "Visão financeira inválida.", "VISAO_FINANCEIRA_INVALIDA");
  }
  return visao;
}

function parseAjustes(body) {
  const out = {};
  // Taxa Venforce retirada dos fechamentos: não é lida nem gravada.
  for (const [campo, label] of [["ads", "ADS"], ["affiliates", "Afiliados"], ["fullCost", "FULL"]]) {
    const raw = body ? body[campo] : undefined;
    // Vazio = NÃO informado (null): não desconta e não deixa o resultado
    // final pendente; a tela mostra "não informado", nunca zero confirmado.
    if (raw === undefined || raw === null || String(raw).trim() === "") {
      out[campo] = null;
      continue;
    }
    const parsed = parseMoneyValue(raw);
    if (!parsed.valid) throw criarErro(400, `${label}: formato monetário inválido ou ambíguo.`, "AJUSTE_INVALIDO");
    out[campo] = parsed.value;
  }
  if (validarVisao(body?.visaoFinanceira) === VISAO_VALIDAS) out.visaoFinanceira = VISAO_VALIDAS;
  return out;
}

// SHOPEE_FECHAMENTO_API_CONTAS:
//   ausente/vazio → nenhuma Conta (fail-closed);
//   "147,236"     → só as Contas listadas (piloto);
//   "*"           → todas as Contas Shopee. Só o valor exato "*" — misturado
//                   com números ("147,*") não vale como curinga.
// A allowlist é só o portão do recurso: pertença da Conta ao cliente, Conta
// ativa, marketplace Shopee, carteira do gestor e grant ERP continuam sendo
// exigidos a cada chamada.
function contaLiberada(contaId, env = process.env) {
  const raw = String(env.SHOPEE_FECHAMENTO_API_CONTAS || "").trim();
  if (raw === "*") return Number.isInteger(Number(contaId)) && Number(contaId) > 0;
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
// `metodologia`: só para reabrir/restaurar uma versão salva — reproduz a
// metodologia em que ela foi calculada. Sem ela, a vigente (fechamento novo).
function calcular(snap, custos, ajustes, metodologia) {
  let resultado;
  try {
    resultado = calcularFechamentoShopeeApi({ snapshot: snap, costMap: custos.costMap, ajustes, ...(metodologia ? { metodologia } : {}) });
  } catch (err) {
    if (err && err.code === "METODOLOGIA_NAO_SUPORTADA") throw criarErro(409, `Esta versão foi calculada com uma metodologia que o motor não reproduz (${metodologia}).`, err.code);
    throw err;
  }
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

function nomeExcel(ctx, resultado) {
  const sufixo = resultado.summary.visaoFinanceira === VISAO_VALIDAS ? "-vendas-validas" : "";
  return `fechamento-shopee-api-${ctx.conta.id}-${ctx.competencia}${sufixo}.xlsx`;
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
  { clienteSlugRaw, clienteContaIdRaw, periodoRaw, deRaw, ateRaw, ajustesRaw = {}, origem = "shopee", extracaoIdRaw = null, userId = null, snapshot = null, snapshotAnterior = null, incluirExcel = true, incluirSnapshot = false, limitePedidos = null, resultadoSha256EsperadoRaw = null },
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
  const sha = repo.impressaoResultado(resultado);
  // Download sob demanda: a planilha tem de ser a do resultado em tela. Se a
  // base de custos (ou o motor) mudou desde o processamento, recusa.
  const esperado = String(resultadoSha256EsperadoRaw || "").trim();
  if (esperado && esperado !== sha) {
    throw criarErro(409, "Os números mudaram desde o processamento (base de custos atualizada?). Processe de novo para baixar a planilha.", "RESULTADO_DIVERGENTE");
  }
  // Sem extração gravada não há como pedir o Excel depois: vai junto.
  const comExcel = incluirExcel || (!snapshot && origemNorm === "shopee" && !extracao && !limitePedidos);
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
    resultadoSha256: sha,
    excelFileName: nomeExcel(ctx, resultado),
    excelBase64: comExcel ? excelBase64(resultado, ctx, snap) : null,
  };
  if (incluirSnapshot) out.snapshot = snap;
  return out;
}

// Cards de leitura rápida gravados na entrega (preview interno/legado). Campo
// ausente = disponivel:false, nunca R$ 0.
function cardsShopee(summary) {
  const s = summary || {};
  const sh = s.shopee || {};
  const projetado = s.visaoFinanceira === VISAO_VALIDAS;
  const card = (titulo, valor, subtitulo) => ({
    titulo, subtitulo,
    valor: valor === null || valor === undefined || !Number.isFinite(Number(valor)) ? null : Number(valor),
    disponivel: !(valor === null || valor === undefined || !Number.isFinite(Number(valor))),
  });
  return [
    card(projetado ? "Resultado projetado" : "Resultado Final", s.finalResult, projetado ? "LC menos Ads, afiliados complementares e FULL." : "LC menos Ads, Venforce, afiliados e FULL (pendente se algum não foi informado)."),
    card("Faturamento bruto comercial", sh.faturamentoBrutoComercial && sh.faturamentoBrutoComercial.aposCupons, "Todos os pedidos do mês, após cupons do vendedor."),
    card("Faturamento pago", sh.faturamentoPago && sh.faturamentoPago.aposCupons, "Pedidos pagos, após cupons do vendedor."),
    card(projetado ? "Receita das vendas válidas" : "Receita concluída", s.grossRevenueTotal, projetado ? "Vendas válidas após cupons." : "Vendas concluídas, após cupons — base do LC/MC."),
    card("LC Total", s.contributionProfitTotal, projetado ? "Vendas válidas com custo, alíquota e repasse." : "Só vendas concluídas."),
    card("MC Calculada (%)", s.contributionMarginCalculated === null || s.contributionMarginCalculated === undefined ? null : Number(s.contributionMarginCalculated) * 100, "LC sobre a receita com custo."),
    card("Cobertura da base (%)", s.calculatedCoveragePercent, projetado ? "Receita apurada com custo, alíquota e repasse." : "Receita concluída com custo identificado."),
  ];
}

function resumoDoCalculo(s) {
  return {
      faturamentoBrutoComercial: s.shopee.faturamentoBrutoComercial,
      faturamentoPago: s.shopee.faturamentoPago,
      ...(s.visaoFinanceira
        ? { visaoFinanceira: s.visaoFinanceira, receitaVendasValidas: s.grossRevenueTotal, receitaConcluida: s.shopee.concluidas.receitaAposCupons }
        : { receitaConcluida: s.grossRevenueTotal }),
      lc: s.contributionProfitTotal,
      mc: s.contributionMarginCalculated,
      resultadoFinal: s.finalResult,
      cobertura: s.calculatedCoveragePercent,
      statusResultado: s.statusResultado,
      pedidos: s.ordersTotalCount,
    };
}

// Payload da entrega. `extraApi`/`extraMetadados`: só o que muda entre salvar,
// restaurar e gerar a partir de uma versão ajustada. É lido pelo link público:
// nunca leva autor, justificativa ou comentário.
function montarPayloadEntrega({ ctx, resultado, sha, calculoId, extracao, custos, ajustes, atual = null, extraApi = {}, extraMetadados = {}, agora }) {
  const s = resultado.summary;
  return {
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
      geradoEm: new Date(agora).toISOString(),
      origem: "financeiro-v3-api-shopee",
      fonteVendas: "api-shopee",
      marketplace: "shopee",
      versaoCalculo: s.versaoCalculo,
      ajustes,
      base: custos.base ? { id: custos.base.id ?? null, slug: custos.base.slug ?? null, nome: custos.base.nome ?? null } : null,
      ...extraMetadados,
      shopeeApi: {
        calculoId,
        extracaoId: extracao.id,
        extracaoSha256: extracao.sha256,
        extraidoEm: extracao.extraidoEm,
        extracaoIntegral: extracao.integral,
        resultadoSha256: sha,
        ...(s.visaoFinanceira ? { visaoFinanceira: s.visaoFinanceira } : {}),
        ...extraApi,
        // O que estava salvo antes desta gravação (rastro da substituição).
        ...(atual
          ? { substituiu: { entregaId: atual.id, calculoId: atual.calculoId, legado: atual.legado, salvoEm: atual.atualizadoEm || atual.criadoEm } }
          : {}),
      },
    },
  };
}

// POST salvar. O servidor RECALCULA (extração gravada + base atual + ajustes) e
// só grava se a impressão bater com a que o gestor viu (`resultadoSha256`):
// nenhum número vem do navegador. Grava o cálculo (base congelada) e cria a
// entrega de sempre — mesmas regras de duplicidade/substituir do Mercado Livre.
async function salvarFechamentoShopeeApi(
  {
    clienteSlugRaw, clienteContaIdRaw, periodoRaw, extracaoIdRaw, ajustesRaw = {}, resultadoSha256Raw,
    substituir = false, confirmarSubstituicaoLegado = false, restaurarCalculoIdRaw = null, calculoOrigemIdRaw = null, userId = null,
  },
  depsOverride = {}
) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  if (ctx.periodo.tipo !== "mes") throw criarErro(400, "Só uma competência mensal (YYYY-MM) pode ser salva.", "COMPETENCIA_OBRIGATORIA");
  const shaVisto = String(resultadoSha256Raw || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(shaVisto)) throw criarErro(400, "resultadoSha256 é obrigatório (o resultado processado que você está salvando).", "RESULTADO_OBRIGATORIO");

  // Restaurar = tornar vigente uma versão JÁ gravada: mesma extração, base
  // CONGELADA e ajustes daquela versão — nenhum cálculo novo é gravado.
  const restaurando = restaurarCalculoIdRaw !== null && restaurarCalculoIdRaw !== undefined && String(restaurarCalculoIdRaw).trim() !== "";
  let ajustes, extracao, snap, custos, metodologia, calculoRestaurado = null;
  if (restaurando) {
    const calculoId = idPositivo(restaurarCalculoIdRaw, "calculoId", "CALCULO_ID_INVALIDO");
    calculoRestaurado = await deps.repo.lerCalculo(deps.db, { id: calculoId, clienteContaId: ctx.conta.id });
    if (!calculoRestaurado || calculoRestaurado.competencia !== ctx.competencia) {
      throw criarErro(404, "Versão salva não encontrada para esta conta e competência.", "CALCULO_NAO_ENCONTRADO");
    }
    const lida = await deps.repo.lerExtracao(deps.db, { id: calculoRestaurado.extracaoId, clienteContaId: ctx.conta.id, competencia: ctx.competencia });
    if (!lida) throw criarErro(404, "A extração desta versão não está mais gravada.", "SEM_EXTRACAO_SALVA");
    ({ meta: extracao, snapshot: snap } = lida);
    ajustes = calculoRestaurado.ajustes || {};
    custos = custosCongelados(calculoRestaurado);
    metodologia = calculoRestaurado.versaoCalculo;
  } else if (calculoOrigemIdRaw != null) {
    const origem = await carregarCalculoComExtracao(ctx, calculoOrigemIdRaw, deps);
    const dados = selecionarVisao(origem.calculo, origem.lida.snapshot, validarVisao(ajustesRaw.visaoFinanceira));
    ({ custos, ajustes, metodologia } = dados);
    ({ meta: extracao, snapshot: snap } = origem.lida);
  } else {
    idPositivo(extracaoIdRaw, "extracaoId", "EXTRACAO_ID_INVALIDO");
    ajustes = parseAjustes(ajustesRaw);
    ({ meta: extracao, snapshot: snap } = await carregarExtracaoSalva(ctx, extracaoIdRaw, deps));
    custos = await resolverCustos(ctx, deps);
  }
  const resultado = calcular(snap, custos, ajustes, metodologia);
  const sha = repo.impressaoResultado(resultado);
  if (sha !== shaVisto || (calculoRestaurado && sha !== calculoRestaurado.resultadoSha256)) {
    throw criarErro(409, "O resultado mudou desde o processamento (base de custos ou ajustes diferentes). Processe de novo antes de salvar.", "RESULTADO_DIVERGENTE");
  }

  // Quem ocupa a competência hoje (rastro da substituição). Rascunho LEGADO
  // (planilha) não precisa mais de confirmação: desde a E6 o serviço de
  // entregas copia o conteúdo anterior para entregas_cliente_revisoes no
  // mesmo comando que o substitui. `confirmarSubstituicaoLegado` é aceito e
  // ignorado (telas antigas em cache).
  void confirmarSubstituicaoLegado;
  const atual = await deps.repo.entregaDaCompetencia(deps.db, { clienteId: ctx.cliente.id, clienteContaId: ctx.conta.id, periodo: ctx.competencia });

  const s = resultado.summary;
  const calculo = calculoRestaurado
    ? { id: calculoRestaurado.id, criadoEm: calculoRestaurado.criadoEm, reaproveitado: true }
    : await deps.repo.gravarCalculo(deps.db, {
    extracaoId: extracao.id,
    clienteContaId: ctx.conta.id,
    competencia: ctx.competencia,
    versaoCalculo: s.versaoCalculo,
    base: custos.base,
    costRows: custos.costRows,
    ajustes,
    resumo: resumoDoCalculo(s),
    resultadoSha256: sha,
    criadoPor: userId,
  });

  const payload = montarPayloadEntrega({
    ctx, resultado, sha, calculoId: calculo.id, extracao, custos, ajustes, atual, agora: deps.now(),
    extraApi: calculoRestaurado ? { restauradoDoCalculo: calculoRestaurado.id } : {},
  });

  let salvo;
  try {
    salvo = await deps.criarEntrega({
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
  } catch (err) {
    // Duplicidade: a mesa precisa saber SE o que está salvo é legado.
    if (err && err.code === "ENTREGA_JA_EXISTE" && err.payload && atual) {
      err.payload = { ...err.payload, legado: atual.legado, entregaAtual: atual };
    }
    throw err;
  }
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

// Um cálculo salvo recalculado da extração gravada, com a base CONGELADA, os
// ajustes gravados e a metodologia em que foi calculado. Usado ao reabrir e
// pela verificação de produção (scripts/shopeeVerificarVersoesSalvas.js).
function reproduzirCalculoSalvo(calculo, snapshot) {
  const custos = custosCongelados(calculo);
  const resultado = calcular(snapshot, custos, calculo.ajustes, calculo.versaoCalculo);
  return { custos, resultado, sha: repo.impressaoResultado(resultado) };
}

// GET de um cálculo salvo: recalcula da extração gravada com a base CONGELADA
// e os ajustes gravados, e confere a impressão. Paridade garantida: o que a
// tela mostra e o Excel baixado são o MESMO resultado que foi salvo.
async function carregarCalculoComExtracao(ctx, idRaw, deps) {
  const id = idPositivo(idRaw, "calculoId", "CALCULO_ID_INVALIDO");
  const calculo = await deps.repo.lerCalculo(deps.db, { id, clienteContaId: ctx.conta.id });
  if (!calculo || calculo.competencia !== ctx.competencia) {
    throw criarErro(404, "Cálculo salvo não encontrado para esta conta e competência.", "CALCULO_NAO_ENCONTRADO");
  }
  const lida = await deps.repo.lerExtracao(deps.db, { id: calculo.extracaoId, clienteContaId: ctx.conta.id, competencia: ctx.competencia });
  if (!lida) throw criarErro(404, "A extração deste cálculo não está mais gravada.", "SEM_EXTRACAO_SALVA");
  return { calculo, lida };
}

function selecionarVisao(calculo, snapshot, visao) {
  let ajustes = calculo.ajustes || {};
  const outraVisao = visao != null && visao !== (ajustes.visaoFinanceira || "concluidas");
  let metodologia = calculo.versaoCalculo;
  let { custos, resultado, sha } = reproduzirCalculoSalvo(calculo, snapshot);
  if (sha !== calculo.resultadoSha256) {
    throw criarErro(
      409,
      `O motor atual (${resultado.summary.versaoCalculo}) não reproduz este fechamento salvo (${calculo.versaoCalculo}). Os números gravados na entrega continuam valendo; reprocesse para um cálculo novo.`,
      "CALCULO_NAO_REPRODUZIDO"
    );
  }
  if (outraVisao) {
    ajustes = { ...ajustes };
    delete ajustes.visaoFinanceira;
    delete ajustes.venforce;
    if (visao === VISAO_VALIDAS) ajustes.visaoFinanceira = VISAO_VALIDAS;
    resultado = calcular(snapshot, custos, ajustes);
    metodologia = resultado.summary.versaoCalculo;
    sha = repo.impressaoResultado(resultado);
  }
  return { custos, resultado, sha, ajustes, metodologia, outraVisao };
}

async function obterCalculoShopeeApi({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, calculoIdRaw, visaoFinanceiraRaw, incluirExcel = false, resultadoSha256EsperadoRaw }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const { calculo, lida } = await carregarCalculoComExtracao(ctx, calculoIdRaw, deps);
  const { custos, resultado, sha, outraVisao } = selecionarVisao(calculo, lida.snapshot, validarVisao(visaoFinanceiraRaw));
  if (resultadoSha256EsperadoRaw && sha !== resultadoSha256EsperadoRaw) {
    throw criarErro(409, "O resultado mudou desde o processamento.", "RESULTADO_DIVERGENTE");
  }
  return {
    ok: true,
    fonteVendas: "api",
    marketplace: "shopee",
    periodo: ctx.periodo,
    appUsado: APP,
    conta: ctx.conta,
    origem: "calculo_salvo",
    ...(outraVisao
      ? { calculoOrigemId: calculo.id }
      : { calculo: { id: calculo.id, criadoEm: calculo.criadoEm, versaoCalculo: calculo.versaoCalculo, ajustes: calculo.ajustes } }),
    extracao: lida.meta,
    costsSource: custos.costMap ? "base" : null,
    costsBase: calculo.base,
    ...resultado,
    resultadoSha256: sha,
    excelFileName: nomeExcel(ctx, resultado),
    excelBase64: incluirExcel ? excelBase64(resultado, ctx, lida.snapshot) : null,
  };
}

// ── Versões (E2) ─────────────────────────────────────────────────────────
// Versão = cálculo salvo (imutável). Nada aqui chama a Shopee nem recalcula:
// lê o que está gravado no PostgreSQL.

const CHAVES_AJUSTE = ["ads", "venforce", "affiliates", "fullCost"];
const LIMITE_ITENS_COMPARACAO = 300;

function mesmoValor(a, b) {
  return repo.stableStringify(a === undefined ? null : a) === repo.stableStringify(b === undefined ? null : b);
}

function mudancasEntre(anterior, atual) {
  if (!anterior) return null;
  return {
    vendas: anterior.extracaoId !== atual.extracaoId,
    custos: anterior.custosSha256 !== atual.custosSha256 || !mesmoValor(anterior.base && anterior.base.id, atual.base && atual.base.id),
    ajustes: !mesmoValor(anterior.ajustes, atual.ajustes),
    motor: anterior.versaoCalculo !== atual.versaoCalculo,
  };
}

// GET versões: histórico da Conta/competência + o que está salvo hoje.
async function listarVersoesShopeeApi(params, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto(params, deps);
  if (ctx.periodo.tipo !== "mes") throw criarErro(400, "Versões existem só por competência mensal (YYYY-MM).", "COMPETENCIA_OBRIGATORIA");
  const calculos = await deps.repo.listarCalculos(deps.db, { clienteContaId: ctx.conta.id, competencia: ctx.competencia });
  const entrega = await deps.repo.entregaDaCompetencia(deps.db, { clienteId: ctx.cliente.id, clienteContaId: ctx.conta.id, periodo: ctx.competencia });
  const versoes = calculos.map((c, i) => ({
    numero: i + 1,
    ...c,
    vigente: !!(entrega && entrega.calculoId === c.id),
    mudancas: mudancasEntre(calculos[i - 1], c),
  }));
  return { ok: true, periodo: ctx.periodo, conta: ctx.conta, versoes: versoes.reverse(), entregaAtual: entrega };
}

function chaveCusto(r) {
  return [r["id do item"] || "", r["id model"] || "", r.sku || ""].map((v) => String(v).trim()).join("|");
}

function numeroOuNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function compararCustos(a, b) {
  const mapa = (rows) => {
    const m = new Map();
    for (const r of Array.isArray(rows) ? rows : []) m.set(chaveCusto(r), r);
    return m;
  };
  const ma = mapa(a);
  const mb = mapa(b);
  const itens = [];
  let incluidos = 0, removidos = 0, alterados = 0;
  for (const [k, rb] of mb) {
    const ra = ma.get(k);
    const [item, model, sku] = k.split("|");
    if (!ra) {
      incluidos += 1;
      itens.push({ tipo: "incluido", item, model, sku, custoAntes: null, custoDepois: numeroOuNull(rb.custo), impostoAntes: null, impostoDepois: numeroOuNull(rb.imposto) });
    } else if (numeroOuNull(ra.custo) !== numeroOuNull(rb.custo) || numeroOuNull(ra.imposto) !== numeroOuNull(rb.imposto)) {
      alterados += 1;
      itens.push({ tipo: "alterado", item, model, sku, custoAntes: numeroOuNull(ra.custo), custoDepois: numeroOuNull(rb.custo), impostoAntes: numeroOuNull(ra.imposto), impostoDepois: numeroOuNull(rb.imposto) });
    }
  }
  for (const [k, ra] of ma) {
    if (mb.has(k)) continue;
    removidos += 1;
    const [item, model, sku] = k.split("|");
    itens.push({ tipo: "removido", item, model, sku, custoAntes: numeroOuNull(ra.custo), custoDepois: null, impostoAntes: numeroOuNull(ra.imposto), impostoDepois: null });
  }
  return { incluidos, removidos, alterados, itens: itens.slice(0, LIMITE_ITENS_COMPARACAO), truncado: itens.length > LIMITE_ITENS_COMPARACAO };
}

function estadoDoPedidoNoSnapshot(p) {
  const det = p.detalhe || null;
  const oi = p.escrow && p.escrow.order_income ? p.escrow.order_income : null;
  return {
    status: (det && det.order_status) || p.statusLista || null,
    repasse: oi && oi.escrow_amount !== undefined && oi.escrow_amount !== null ? Number(oi.escrow_amount) : null,
  };
}

function compararVendas(snapA, snapB) {
  const mapa = (snap) => {
    const m = new Map();
    for (const p of Array.isArray(snap && snap.pedidos) ? snap.pedidos : []) if (p && p.orderSn) m.set(p.orderSn, estadoDoPedidoNoSnapshot(p));
    return m;
  };
  const ma = mapa(snapA);
  const mb = mapa(snapB);
  const itens = [];
  let novos = 0, removidos = 0, alterados = 0;
  for (const [sn, eb] of mb) {
    const ea = ma.get(sn);
    if (!ea) {
      novos += 1;
      itens.push({ tipo: "novo", pedido: sn, statusAntes: null, statusDepois: eb.status, repasseAntes: null, repasseDepois: eb.repasse });
    } else if (ea.status !== eb.status || ea.repasse !== eb.repasse) {
      alterados += 1;
      itens.push({ tipo: "alterado", pedido: sn, statusAntes: ea.status, statusDepois: eb.status, repasseAntes: ea.repasse, repasseDepois: eb.repasse });
    }
  }
  for (const [sn, ea] of ma) {
    if (mb.has(sn)) continue;
    removidos += 1;
    itens.push({ tipo: "removido", pedido: sn, statusAntes: ea.status, statusDepois: null, repasseAntes: ea.repasse, repasseDepois: null });
  }
  return { novos, removidos, alterados, itens: itens.slice(0, LIMITE_ITENS_COMPARACAO), truncado: itens.length > LIMITE_ITENS_COMPARACAO };
}

// Faturamentos são gravados como { pedidos, antesCupons, aposCupons }: compara
// o valor após cupons (o mesmo número dos cards).
function valorResumo(v) {
  if (v && typeof v === "object" && typeof v.aposCupons === "number") return v.aposCupons;
  return v;
}

function compararResumo(a, b) {
  const chaves = [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])];
  const out = {};
  for (const k of chaves) {
    const va = valorResumo(a ? a[k] : undefined);
    const vb = valorResumo(b ? b[k] : undefined);
    const na = typeof va === "number" ? va : null;
    const nb = typeof vb === "number" ? vb : null;
    out[k] = { antes: va === undefined ? null : va, depois: vb === undefined ? null : vb, diferenca: na !== null && nb !== null ? Math.round((nb - na) * 100) / 100 : null };
  }
  return out;
}

// GET comparar ?de=<calculoId>&para=<calculoId>: o que mudou entre duas
// versões gravadas — vendas (extrações), custos (bases congeladas), ajustes e
// totais. Lê só o PostgreSQL; não recalcula nem chama a Shopee.
async function compararVersoesShopeeApi({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, deRaw, paraRaw }, depsOverride = {}) {
  const deps = { ...defaultDeps(), ...depsOverride };
  const ctx = await resolverContexto({ clienteSlugRaw, clienteContaIdRaw, periodoRaw }, deps);
  const idDe = idPositivo(deRaw, "de", "CALCULO_ID_INVALIDO");
  const idPara = idPositivo(paraRaw, "para", "CALCULO_ID_INVALIDO");
  const ler = async (id) => {
    const c = await deps.repo.lerCalculo(deps.db, { id, clienteContaId: ctx.conta.id });
    if (!c || c.competencia !== ctx.competencia) throw criarErro(404, "Versão salva não encontrada para esta conta e competência.", "CALCULO_NAO_ENCONTRADO");
    return c;
  };
  const a = await ler(idDe);
  const b = await ler(idPara);
  let vendas = { mesmaExtracao: true, novos: 0, removidos: 0, alterados: 0, itens: [], truncado: false };
  if (a.extracaoId !== b.extracaoId) {
    const ea = await deps.repo.lerExtracao(deps.db, { id: a.extracaoId, clienteContaId: ctx.conta.id, competencia: ctx.competencia });
    const eb = await deps.repo.lerExtracao(deps.db, { id: b.extracaoId, clienteContaId: ctx.conta.id, competencia: ctx.competencia });
    if (!ea || !eb) throw criarErro(404, "A extração de uma das versões não está mais gravada.", "SEM_EXTRACAO_SALVA");
    vendas = { mesmaExtracao: false, extracaoDe: ea.meta, extracaoPara: eb.meta, ...compararVendas(ea.snapshot, eb.snapshot) };
  }
  const custos = {
    baseDe: a.base,
    basePara: b.base,
    mesmaBase: (a.costRows ? repo.stableStringify(a.costRows) : null) === (b.costRows ? repo.stableStringify(b.costRows) : null),
    ...compararCustos(a.costRows, b.costRows),
  };
  const ajustes = {};
  for (const k of CHAVES_AJUSTE) {
    const va = a.ajustes ? a.ajustes[k] : undefined;
    const vb = b.ajustes ? b.ajustes[k] : undefined;
    if (!mesmoValor(va, vb)) ajustes[k] = { antes: va === undefined ? null : va, depois: vb === undefined ? null : vb };
  }
  return {
    ok: true,
    de: { id: a.id, criadoEm: a.criadoEm, extracaoId: a.extracaoId, versaoCalculo: a.versaoCalculo },
    para: { id: b.id, criadoEm: b.criadoEm, extracaoId: b.extracaoId, versaoCalculo: b.versaoCalculo },
    totais: compararResumo(a.resumo, b.resumo),
    vendas,
    custos,
    ajustes,
  };
}

module.exports = {
  obterStatusFechamentoShopeeApi,
  gerarFechamentoShopeeApi,
  salvarFechamentoShopeeApi,
  obterCalculoShopeeApi,
  listarVersoesShopeeApi,
  compararVersoesShopeeApi,
  parseAjustes,
  resolverContexto,
  contaLiberada,
  cardsShopee,
  reproduzirCalculoSalvo,
  APP,
  // Reutilizados pela composição/ajustes (services/shopee/composicao).
  defaultDeps,
  resolverCustos,
  carregarExtracaoSalva,
  carregarCalculoComExtracao,
  selecionarVisao,
  validarVisao,
  calcular,
  resumoDoCalculo,
  montarPayloadEntrega,
};
