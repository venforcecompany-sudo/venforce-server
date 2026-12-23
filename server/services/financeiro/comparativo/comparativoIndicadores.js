// server/services/financeiro/comparativo/comparativoIndicadores.js
//
// Módulo PURO: transforma (summary + metadados) de um fechamento salvo nos 9
// indicadores do comparativo, com fonte, metodologia e marcas de aviso.
// Nenhuma lacuna vira zero: null/""/booleano/não finito são null.

const { round2 } = require("../../../utils/numberUtils");

const INDICADORES = Object.freeze([
  { id: "receitaBruta", rotulo: "Receita bruta", tipo: "moeda", melhor: "maior" },
  { id: "receitaLiquida", rotulo: "Receita líquida", tipo: "moeda", melhor: "maior" },
  { id: "lc", rotulo: "LC", tipo: "moeda", melhor: "maior" },
  { id: "mc", rotulo: "MC", tipo: "percentual", melhor: "maior" },
  { id: "ads", rotulo: "ADS", tipo: "moeda", melhor: null },
  { id: "tacos", rotulo: "TACoS", tipo: "percentual", melhor: "menor" },
  { id: "tacox", rotulo: "TACoX", tipo: "percentual", melhor: "menor" },
  { id: "resultadoFinal", rotulo: "Resultado final", tipo: "moeda", melhor: "maior" },
  { id: "cobertura", rotulo: "Cobertura de custo", tipo: "percentual", melhor: "maior" },
]);

const IDS = INDICADORES.map((i) => i.id);
const POR_ID = new Map(INDICADORES.map((i) => [i.id, i]));

function num(v) {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function valoresVazios() {
  const out = {};
  for (const id of IDS) out[id] = null;
  return out;
}

// Número INFORMADO em metadados.ads: número finito ou texto não vazio que dá
// número. Vazio/ausente/booleano = não informado.
function numeroInformado(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function textoNaoVazio(v) {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function marcadorPresente(v) {
  if (v === null || v === undefined || v === false) return false;
  return String(v).trim() !== "";
}

function extrairIndicadores(summary, metadados) {
  const s = summary && typeof summary === "object" && !Array.isArray(summary) ? summary : {};
  const m = metadados && typeof metadados === "object" && !Array.isArray(metadados) ? metadados : {};

  const receitaBruta = num(s.grossRevenueTotal);
  // Performance: paidRevenueTotal é cópia da bruta; não é receita líquida real.
  const receitaLiquida = s.calculationMode === "estimated_performance" ? null : num(s.paidRevenueTotal);

  let lc = num(s.contributionProfitTotal);
  let resultadoFinal = num(s.finalResult);
  const base = num(s.revenueCalculable) ?? num(s.revenueWithCost);
  const cobertura = num(s.calculatedCoveragePercent);

  // Zeros falsos do legacyRatio: base sem custo calculável com receita > 0.
  const semCustoCalculavel =
    receitaBruta !== null &&
    receitaBruta > 0 &&
    ((base !== null && base <= 0) || (base === null && cobertura === 0));
  if (semCustoCalculavel) {
    lc = null;
    resultadoFinal = null;
  }

  // ADS: motores de planilha/API ML gravam adsTotal 0 quando em branco.
  const adsBruto = num(s.adsTotal);
  const adsInformado =
    numeroInformado(m.ads) !== null || String(s.adsStatus ?? "").trim().toLowerCase() === "informado";
  let ads;
  let adsNaoInformado = false;
  if (adsBruto === null) {
    ads = null;
    adsNaoInformado = true;
  } else if (adsBruto === 0 && !adsInformado) {
    ads = null;
    adsNaoInformado = true;
  } else {
    ads = adsBruto;
  }

  let mc = null;
  if (lc !== null && receitaBruta !== 0) {
    const margem = num(s.contributionMarginCalculated) ?? num(s.averageContributionMargin);
    mc = margem === null ? null : round2(margem * 100);
  }

  let tacos = num(s.tacos);
  let tacox = num(s.tacox);
  if (ads === null || receitaBruta === null || receitaBruta === 0) {
    tacos = null;
    tacox = null;
  } else {
    tacos = tacos === null ? null : round2(tacos * 100);
    tacox = tacox === null ? null : round2(tacox * 100);
  }

  const fonteMeta = String(m.fonteVendas ?? "").trim().toLowerCase();
  let fonteVendas = null;
  if (fonteMeta === "api" || fonteMeta === "api-shopee") fonteVendas = "api";
  else if (fonteMeta === "planilha") fonteVendas = "planilha";
  else if (String(s.fonteVendas ?? "").trim().toLowerCase() === "api") fonteVendas = "api";

  const calcMode = textoNaoVazio(s.calculationMode);
  const visao = textoNaoVazio(s.visaoFinanceira);
  const metodologia = calcMode ? `${calcMode}${visao ? `:${visao}` : ""}` : null;

  return {
    valores: {
      receitaBruta,
      receitaLiquida,
      lc,
      mc,
      ads,
      tacos,
      tacox,
      resultadoFinal,
      cobertura,
    },
    fonteVendas,
    metodologia,
    marcas: {
      semCustoCalculavel,
      adsNaoInformado,
      resultadoProvisorio: String(s.statusResultado ?? "").trim().toLowerCase() === "provisorio",
      financeiroPendente: marcadorPresente(s.pendingFinancialWarning),
    },
  };
}

// Variação entre dois meses CALENDÁRIO consecutivos da janela.
//   moeda       → absoluta = b-a; percentual = (b-a)/|a|*100 (base 0 → null)
//   percentual  → absoluta em PONTOS percentuais; percentual sempre null
// Lado ausente → variação inteira null (nunca pula o buraco).
function calcularVariacao(tipo, anterior, atual) {
  if (
    typeof anterior !== "number" ||
    !Number.isFinite(anterior) ||
    typeof atual !== "number" ||
    !Number.isFinite(atual)
  ) {
    return null;
  }
  const absoluta = round2(atual - anterior);
  if (tipo === "percentual") return { absoluta, percentual: null };
  const percentual = anterior === 0 ? null : round2(((atual - anterior) / Math.abs(anterior)) * 100);
  return { absoluta, percentual };
}

function variacaoDoIndicador(id, anterior, atual) {
  const ind = POR_ID.get(id);
  if (!ind) return null;
  return calcularVariacao(ind.tipo, anterior, atual);
}

function todasVariacoes(anteriores, atuais) {
  const out = {};
  for (const id of IDS) {
    const a = anteriores ? anteriores[id] : null;
    const b = atuais ? atuais[id] : null;
    out[id] = variacaoDoIndicador(id, a, b);
  }
  return out;
}

function variacoesVazias() {
  const out = {};
  for (const id of IDS) out[id] = null;
  return out;
}

module.exports = {
  INDICADORES,
  IDS,
  num,
  valoresVazios,
  variacoesVazias,
  extrairIndicadores,
  calcularVariacao,
  variacaoDoIndicador,
  todasVariacoes,
};
