// server/services/chatIa/tools/ads.js
//
// Tool de ADS (Mercado Ads / Product Ads) do Chat de IA, por CONTA ML.
//
// Cascata, da fonte mais barata para a mais cara:
//   1. `financeiro_ads_cache` (1 SELECT, sem ML) — só quando o cache da
//      competência ainda é válido segundo `cacheValido` e o pedido NÃO quer
//      campanhas. É a mesma linha que o Fechamento usa; a leitura é feita aqui
//      com SELECT puro porque `obterAdsDoFechamento` faz UPSERT no read path.
//   2. Ao vivo com `buscarPerformanceML(..., { strictIdentity: true })`, dentro
//      de `comPrazo` e de um cache em memória (`createFullCache`) com
//      single-flight e fallback stale.
//
// Nunca devolve `anuncios[]`: a lista é cortada em `campanhas` (top N por pior
// ACOS). ACOS com GMV zero é `null`, nunca `Infinity`.

const { buscarPerformanceML } = require("../../ads/mlAdsService");
const { cacheValido } = require("../../financeiroAdsService");
const { createFullCache } = require("../../full/fullCache");
const { comPrazo } = require("../../../utils/comPrazo");
const { numeroOuNull, inteiroOuNull, textoCurto } = require("../saida");
const { contaParaModelo } = require("../autorizacaoChat");

const PRAZO_ADS_MS = 25000;
const LIMITE_PADRAO = 5;
const LIMITE_MAX = 10;
const TETO_API = 3000;

function criarCacheAds() {
  return createFullCache({ successTtlMs: 10 * 60 * 1000, errorTtlMs: 30 * 1000 });
}

let cacheAds = criarCacheAds();

function round2(valor) {
  if (valor === null || valor === undefined) return null;
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : null;
}

function acosDe(investimento, gmv) {
  const i = numeroOuNull(investimento);
  const g = numeroOuNull(gmv);
  if (i === null || g === null || g <= 0) return null;
  return round2((i / g) * 100);
}

function agoraDe(deps) {
  const bruto = deps && typeof deps.agora === "function" ? deps.agora() : deps && deps.agora;
  if (bruto === undefined || bruto === null) return new Date();
  const valor = bruto instanceof Date ? bruto : new Date(bruto);
  return Number.isNaN(valor.getTime()) ? new Date() : valor;
}

function mesAtual(agora) {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(agora);
  const parte = (tipo) => partes.find((p) => p.type === tipo).value;
  return `${parte("year")}-${parte("month")}`;
}

function avisosDeContexto(mes, agora) {
  const avisos = [];
  if (mes === mesAtual(agora)) {
    avisos.push("O mês corrente ainda está em aberto: o investimento e o GMV de Ads são parciais.");
  }
  return avisos;
}

async function lerCacheFinanceiro(db, contaId, mes, clienteSlug) {
  const { rows } = await db.query(
    `/* chatIa:ADS_CACHE_FINANCEIRO */
     SELECT investimento_ads, gmv_ads, roas, campanhas, consultado_em
       FROM financeiro_ads_cache
      WHERE cliente_conta_id = $1 AND mes_ref = $2 AND cliente_slug = $3`,
    [Number(contaId), String(mes), String(clienteSlug)]
  );
  return rows && rows.length ? rows[0] : null;
}

function respostaDoCacheFinanceiro(row, { mes, conta, agora }) {
  const consultadoEm = row.consultado_em ? new Date(row.consultado_em).toISOString() : null;
  const investimento = numeroOuNull(row.investimento_ads, 2);
  const gmvAds = numeroOuNull(row.gmv_ads, 2);
  const avisos = ["Valores vindos do cache do Fechamento (sem detalhamento de campanhas).", ...avisosDeContexto(mes, agora)];
  return {
    mes,
    conta: contaParaModelo(conta),
    fonte: "cache_financeiro",
    consultadoEm,
    investimento,
    gmvAds,
    acos: acosDe(investimento, gmvAds),
    roas: numeroOuNull(row.roas, 2),
    campanhasAtivas: null,
    avisos,
    frescor: { consultadoEm, fonte: "cache_financeiro", mes, cache: true, stale: false },
  };
}

function normalizarCampanhas(campanhas, limite) {
  const lista = (Array.isArray(campanhas) ? campanhas : [])
    .map((c) => {
      const investimento = numeroOuNull(c.investimentoAds, 2);
      const gmv = numeroOuNull(c.gmvAds, 2);
      const roas = c.roas === null || c.roas === undefined
        ? (investimento !== null && investimento > 0 && gmv !== null ? round2(gmv / investimento) : null)
        : numeroOuNull(c.roas, 2);
      return {
        nome: textoCurto(c.nome, 60),
        status: textoCurto(c.status, 30),
        investimento,
        gmv,
        acos: acosDe(investimento, gmv),
        roas,
        cliques: inteiroOuNull(c.cliques),
      };
    })
    .filter((c) => c.investimento !== null && c.investimento > 0);

  lista.sort((a, b) => {
    const acosA = a.acos === null ? Infinity : a.acos;
    const acosB = b.acos === null ? Infinity : b.acos;
    return (acosB - acosA) || ((b.investimento || 0) - (a.investimento || 0));
  });
  return lista.slice(0, limite);
}

function respostaAoVivo(performance, { mes, conta, incluirCampanhas, limite, agora }) {
  const investimento = numeroOuNull(performance.investimentoAds, 2);
  const gmvAds = numeroOuNull(performance.gmvAds, 2);
  const campanhas = Array.isArray(performance.campanhas) ? performance.campanhas : [];
  const consultadoEm = agora.toISOString();

  const avisos = (Array.isArray(performance.avisos) ? performance.avisos : [])
    .filter((a) => typeof a === "string" && a.trim())
    .map((a) => textoCurto(a, 240));
  if (Number(performance.totalApi) > TETO_API) {
    avisos.push(`A API do Mercado Ads limita a ${TETO_API} anúncios por consulta; os totais podem estar truncados.`);
  }
  for (const aviso of avisosDeContexto(mes, agora)) {
    if (!avisos.includes(aviso)) avisos.push(aviso);
  }

  const saida = {
    mes,
    conta: contaParaModelo(conta),
    fonte: "ao_vivo",
    consultadoEm,
    investimento,
    gmvAds,
    acos: acosDe(investimento, gmvAds),
    roas: numeroOuNull(performance.roas, 2),
    campanhasAtivas: campanhas.filter((c) => String(c && c.status || "").toLowerCase() === "active").length,
    avisos,
    frescor: {
      consultadoEm,
      fonte: "ao_vivo",
      mes,
      cache: false,
      stale: false,
    },
  };
  if (incluirCampanhas) saida.campanhas = normalizarCampanhas(campanhas, limite);
  return saida;
}

function aplicarOrigemMemoria(saida, resultado) {
  const consultadoEm = resultado.generatedAt ? new Date(resultado.generatedAt).toISOString() : saida.consultadoEm;
  const daMemoria = resultado.isError || (resultado.source !== "load" && resultado.source !== "reload");
  saida.consultadoEm = consultadoEm;
  saida.fonte = daMemoria ? "cache_memoria" : "ao_vivo";
  saida.frescor = {
    ...saida.frescor,
    consultadoEm,
    fonte: saida.fonte,
    cache: daMemoria,
    stale: !!resultado.isError,
  };
  if (resultado.isError) {
    saida.avisos = [...(saida.avisos || []), "Não foi possível atualizar agora; exibindo a última consulta em cache."];
  }
  return saida;
}

async function executarAdsResumo({ args, cliente, conta }, deps) {
  const mes = String(args.mes);
  const incluirCampanhas = args.incluirCampanhas === true;
  const limite = Number.isInteger(args.limite) ? Math.min(Math.max(args.limite, 1), LIMITE_MAX) : LIMITE_PADRAO;
  const agora = agoraDe(deps);

  const row = await lerCacheFinanceiro(deps.db, conta.id, mes, cliente.slug);
  if (row && !incluirCampanhas && cacheValido(row.consultado_em, mes, agora)) {
    return respostaDoCacheFinanceiro(row, { mes, conta, agora });
  }

  const buscar = deps.buscarPerformanceML || buscarPerformanceML;
  const prazoMs = Number.isFinite(deps.prazoAdsMs) ? deps.prazoAdsMs : PRAZO_ADS_MS;
  const chave = `ads:${conta.id}:${mes}`;

  let resultado;
  try {
    resultado = await cacheAds.getOrLoad(chave, async () => {
      const performance = await comPrazo(
        Promise.resolve().then(() => buscar(cliente.slug, mes, null, conta.id, { strictIdentity: true })),
        prazoMs,
        { code: "ADS_PRAZO_EXCEDIDO" }
      );
      if (!performance || performance.semDados) {
        const erro = new Error(performance?.motivo || "Mercado Ads sem dados para a conta.");
        erro.codigoAds = performance?.codigo || "ML_ADS_API_ERROR";
        erro.motivoAds = performance?.motivo || "Mercado Ads sem dados para a conta.";
        throw erro;
      }
      return { value: performance };
    });
  } catch (err) {
    const consultadoEm = new Date().toISOString();
    return {
      disponivel: false,
      mes,
      conta: contaParaModelo(conta),
      codigo: err?.codigoAds || "ML_ADS_API_ERROR",
      motivo: err?.motivoAds || "Não foi possível obter os dados de Ads agora.",
      avisos: avisosDeContexto(mes, agora),
      frescor: { consultadoEm, fonte: "indisponivel", mes, cache: false, stale: false },
    };
  }

  const saida = respostaAoVivo(resultado.value, { mes, conta, incluirCampanhas, limite, agora });
  return aplicarOrigemMemoria(saida, resultado);
}

const definicoes = [
  {
    nome: "ads_resumo",
    descricao:
      "Investimento, GMV atribuído, ACOS, ROAS e campanhas de Mercado Ads (Product Ads) de UMA conta do Mercado Livre numa competência (YYYY-MM). "
      + "Primeiro usa o cache do Fechamento (`financeiro_ads_cache`) quando válido; sem ele, consulta o ML ao vivo com prazo e cache em memória de 10 min. "
      + "Campanhas (opcional) vêm ordenadas pelo pior ACOS, no máximo 10. Nunca devolve anúncios. ACOS com GMV zero é null, nunca Infinity.",
    escopo: "conta_obrigatoria",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        cliente: { type: "string", minLength: 1, maxLength: 80, description: "slug do cliente" },
        contaId: { type: "integer", minimum: 1, description: "índice ESTÁVEL da conta MELI (posição por id; pode ter buracos); enviar junto com contaNome" },
        contaNome: { type: "string", minLength: 1, maxLength: 120, description: "nome exibido da conta; enviar sempre junto do contaId (o servidor confere)" },
        mes: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$", description: "competência no formato YYYY-MM" },
        incluirCampanhas: { type: "boolean", description: "incluir a lista de campanhas (padrão false)" },
        limite: { type: "integer", minimum: 1, maximum: 10, description: "quantas campanhas devolver (padrão 5, máximo 10)" },
      },
      required: ["cliente", "mes"],
    },
    executar: executarAdsResumo,
  },
];

Object.defineProperty(definicoes, "_resetarCaches", {
  enumerable: false,
  value: () => { cacheAds = criarCacheAds(); },
});

module.exports = definicoes;
