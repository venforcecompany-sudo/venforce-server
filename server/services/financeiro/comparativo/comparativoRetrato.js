// server/services/financeiro/comparativo/comparativoRetrato.js
//
// Retrato do comparativo como ENTREGÁVEL ao cliente (contrato 6.1/6.2).
// Puro: monta o retrato a partir do comparativo interno e sanitiza por lista
// branca estrita o que vai ser gravado em payload_json.entrega.comparativo.
// Nunca pode conter foco, avisos/códigos, ids, chave de produto, fonte,
// metodologia, versões, legado, cobertura, trechosRetirados nem o texto do
// copiar.

const { normalizarCompetencia } = require("../../../utils/competenciaCanonica");
const { normalizarMarketplace } = require("../../../utils/vinculoFechamento");
const { limparTexto, rotuloDaCompetencia } = require("./comparativoTexto");

const IDS_RETRATO = Object.freeze([
  "receitaBruta",
  "receitaLiquida",
  "lc",
  "mc",
  "ads",
  "tacos",
  "tacox",
  "resultadoFinal",
]);

const SITUACOES = new Set(["ambos", "novo", "saiu"]);
const PRIORIDADES = new Set(["alta", "media", "baixa"]);

function numeroOuNull(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function competenciaCanonica(v) {
  if (typeof v !== "string") return null;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) return null;
  return normalizarCompetencia(v) === v ? v : null;
}

function falhaRetrato(mensagem = "Comparativo inválido.") {
  const err = new Error(mensagem);
  err.statusCode = 422;
  err.code = "COMPARATIVO_INVALIDO";
  return err;
}

function textoDoBanco(v) {
  return v === null || v === undefined ? "" : String(v);
}

function valoresDoMes(fechado, origem) {
  const src = origem && typeof origem === "object" && !Array.isArray(origem) ? origem : {};
  const valores = {};
  for (const id of IDS_RETRATO) {
    valores[id] = fechado ? numeroOuNull(src[id]) : null;
  }
  return valores;
}

function montarRetrato(comparativo, opcoes = {}) {
  const c = comparativo && typeof comparativo === "object" ? comparativo : {};
  const ctx = c.contexto && typeof c.contexto === "object" ? c.contexto : {};
  let agora;
  if (typeof opcoes.agora === "function") agora = opcoes.agora();
  else if (opcoes.agora instanceof Date) agora = opcoes.agora;
  else agora = new Date();
  const incluidoEm = agora instanceof Date && !Number.isNaN(agora.getTime()) ? agora.toISOString() : new Date().toISOString();

  const mesesOrigem = Array.isArray(c.meses) ? c.meses : [];
  const meses = mesesOrigem.map((m) => {
    const fechado = m && m.situacao === "fechado";
    const periodo = competenciaCanonica(m?.periodo) || textoDoBanco(m?.periodo);
    return {
      periodo,
      rotulo: limparTexto(m?.rotulo, 120) || rotuloDaCompetencia(periodo),
      fechado,
      valores: valoresDoMes(fechado, m?.valores),
    };
  });

  const pc = c.periodoCompleto && typeof c.periodoCompleto === "object" ? c.periodoCompleto : null;
  let variacaoPeriodo = null;
  if (pc) {
    const variacoes = pc.variacoes && typeof pc.variacoes === "object" ? pc.variacoes : {};
    const valores = {};
    for (const id of IDS_RETRATO) {
      const v = variacoes[id];
      valores[id] = v && typeof v === "object" && !Array.isArray(v)
        ? { absoluta: numeroOuNull(v.absoluta), percentual: numeroOuNull(v.percentual) }
        : null;
    }
    variacaoPeriodo = {
      de: competenciaCanonica(pc.de) || textoDoBanco(pc.de),
      ate: competenciaCanonica(pc.ate) || textoDoBanco(pc.ate),
      valores,
    };
  }

  const pr = c.produtos && typeof c.produtos === "object" ? c.produtos : null;
  let produtos = null;
  if (pr && pr.disponivel === true) {
    const item = (x) => ({
      titulo: limparTexto(x?.titulo, 120),
      delta: numeroOuNull(x?.delta),
      situacao: SITUACOES.has(x?.situacao) ? x.situacao : "ambos",
    });
    const lista = (arr) =>
      (Array.isArray(arr) ? arr : [])
        .map(item)
        .filter((x) => x.delta !== null)
        .slice(0, 5);
    produtos = {
      de: competenciaCanonica(pr.de) || textoDoBanco(pr.de),
      ate: competenciaCanonica(pr.ate) || textoDoBanco(pr.ate),
      subiram: lista(pr.subiram),
      cairam: lista(pr.cairam),
    };
  }

  const avisos = Array.isArray(c.avisos) ? c.avisos : [];
  const temAviso = (codigo) => avisos.some((a) => a && a.codigo === codigo);
  const notas = [];
  if (mesesOrigem.some((m) => !m || m.situacao !== "fechado")) {
    notas.push("Alguns meses não têm fechamento e aparecem sem valores.");
  }
  const coberturaBaixa = mesesOrigem.some((m) => {
    if (!m || m.situacao !== "fechado") return false;
    const cob = m.valores && m.valores.cobertura;
    return typeof cob === "number" && Number.isFinite(cob) && cob < 95;
  });
  if (coberturaBaixa || temAviso("SEM_CUSTO_CALCULAVEL")) {
    notas.push("Em parte dos meses, alguns produtos estavam sem custo informado. Nesses meses, lucro e margem consideram só as vendas com custo.");
  }
  if (temAviso("FONTE_DIFERENTE") || temAviso("METODOLOGIA_DIFERENTE")) {
    notas.push("Os meses foram apurados de formas diferentes. Compare os valores com cautela.");
  }
  if (temAviso("ADS_NAO_INFORMADO")) {
    notas.push("O investimento em anúncios não foi informado em todos os meses.");
  }
  if (temAviso("MES_EM_ANDAMENTO")) {
    notas.push("O último mês ainda está em andamento.");
  }
  if (temAviso("FINANCEIRO_PENDENTE") || temAviso("RESULTADO_PROVISORIO")) {
    notas.push("Parte dos valores ainda pode mudar.");
  }

  return {
    versao: 1,
    marketplace: normalizarMarketplace(ctx.marketplace) || textoDoBanco(ctx.marketplace) || null,
    de: competenciaCanonica(ctx.de) || textoDoBanco(ctx.de),
    ate: competenciaCanonica(ctx.ate) || textoDoBanco(ctx.ate),
    incluidoEm,
    meses,
    variacaoPeriodo,
    produtos,
    notas,
    textos: { resumo: "", melhorou: [], piorou: [], causas: [], acoes: [] },
  };
}

function listaDeTextos(v, maxItens = 12, maxChars = 300) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const item of v) {
    if (typeof item !== "string") continue;
    const limpo = limparTexto(item, maxChars);
    if (limpo) out.push(limpo);
    if (out.length >= maxItens) break;
  }
  return out;
}

function sanitizarValores(origem, fechado) {
  const src = origem && typeof origem === "object" && !Array.isArray(origem) ? origem : {};
  const valores = {};
  for (const id of IDS_RETRATO) {
    valores[id] = fechado ? numeroOuNull(src[id]) : null;
  }
  return valores;
}

function sanitizarProduto(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const delta = numeroOuNull(item.delta);
  if (delta === null) return null;
  return {
    titulo: limparTexto(item.titulo, 120),
    delta,
    situacao: SITUACOES.has(item.situacao) ? item.situacao : "ambos",
  };
}

function sanitizarRetrato(bruto, { periodo } = {}) {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) throw falhaRetrato();
  if (bruto.versao !== 1) throw falhaRetrato();

  const periodoNorm = competenciaCanonica(typeof periodo === "string" ? periodo : "");
  if (!periodoNorm) throw falhaRetrato();

  const marketplace = normalizarMarketplace(bruto.marketplace);
  if (marketplace !== "meli" && marketplace !== "shopee") throw falhaRetrato();

  const de = competenciaCanonica(bruto.de);
  const ate = competenciaCanonica(bruto.ate);
  if (!de || !ate || ate !== periodoNorm || de > ate) throw falhaRetrato();

  const incluidoEm = typeof bruto.incluidoEm === "string" && bruto.incluidoEm.trim() !== "" && !Number.isNaN(Date.parse(bruto.incluidoEm))
    ? bruto.incluidoEm
    : null;
  if (!incluidoEm) throw falhaRetrato();

  if (!Array.isArray(bruto.meses) || bruto.meses.length < 2 || bruto.meses.length > 12) throw falhaRetrato();
  const meses = [];
  let anterior = null;
  for (const item of bruto.meses) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw falhaRetrato();
    const p = competenciaCanonica(item.periodo);
    if (!p) throw falhaRetrato();
    if (anterior !== null && p <= anterior) throw falhaRetrato();
    if (typeof item.fechado !== "boolean") throw falhaRetrato();
    if (item.valores !== undefined && (item.valores === null || typeof item.valores !== "object" || Array.isArray(item.valores))) {
      throw falhaRetrato();
    }
    const rotulo = limparTexto(typeof item.rotulo === "string" ? item.rotulo : "", 120);
    meses.push({
      periodo: p,
      rotulo: rotulo || rotuloDaCompetencia(p),
      fechado: item.fechado,
      valores: sanitizarValores(item.valores, item.fechado),
    });
    anterior = p;
  }
  if (meses[0].periodo !== de || meses[meses.length - 1].periodo !== ate) throw falhaRetrato();

  let variacaoPeriodo = null;
  if (bruto.variacaoPeriodo !== null && bruto.variacaoPeriodo !== undefined) {
    const vp = bruto.variacaoPeriodo;
    if (typeof vp !== "object" || Array.isArray(vp)) throw falhaRetrato();
    const vde = competenciaCanonica(vp.de);
    const vate = competenciaCanonica(vp.ate);
    if (!vde || !vate || vde > vate || vde < de || vate > ate) throw falhaRetrato();
    const fonte = vp.valores && typeof vp.valores === "object" && !Array.isArray(vp.valores) ? vp.valores : {};
    const valores = {};
    for (const id of IDS_RETRATO) {
      const v = fonte[id];
      valores[id] = v && typeof v === "object" && !Array.isArray(v)
        ? { absoluta: numeroOuNull(v.absoluta), percentual: numeroOuNull(v.percentual) }
        : null;
    }
    variacaoPeriodo = { de: vde, ate: vate, valores };
  }

  let produtos = null;
  if (bruto.produtos !== null && bruto.produtos !== undefined) {
    const pr = bruto.produtos;
    if (typeof pr !== "object" || Array.isArray(pr)) throw falhaRetrato();
    const pde = competenciaCanonica(pr.de);
    const pate = competenciaCanonica(pr.ate);
    if (!pde || !pate || pde > pate || pde < de || pate > ate) throw falhaRetrato();
    const listaLimpa = (arr) =>
      (Array.isArray(arr) ? arr : []).map(sanitizarProduto).filter(Boolean).slice(0, 5);
    produtos = {
      de: pde,
      ate: pate,
      subiram: listaLimpa(pr.subiram),
      cairam: listaLimpa(pr.cairam),
    };
  }

  const notas = listaDeTextos(bruto.notas, 6, 300);

  const t = bruto.textos && typeof bruto.textos === "object" && !Array.isArray(bruto.textos) ? bruto.textos : {};
  const acoes = [];
  if (Array.isArray(t.acoes)) {
    for (const a of t.acoes) {
      if (!a || typeof a !== "object" || Array.isArray(a)) continue;
      const titulo = limparTexto(typeof a.titulo === "string" ? a.titulo : "", 120);
      const desc = limparTexto(typeof a.desc === "string" ? a.desc : "", 400);
      if (!titulo && !desc) continue;
      acoes.push({
        titulo,
        desc,
        prioridade: PRIORIDADES.has(a.prioridade) ? a.prioridade : "media",
      });
      if (acoes.length >= 12) break;
    }
  }
  const textos = {
    resumo: limparTexto(typeof t.resumo === "string" ? t.resumo : "", 1200),
    melhorou: listaDeTextos(t.melhorou, 12, 300),
    piorou: listaDeTextos(t.piorou, 12, 300),
    causas: listaDeTextos(t.causas, 12, 300),
    acoes,
  };

  return {
    versao: 1,
    marketplace,
    de,
    ate,
    incluidoEm,
    meses,
    variacaoPeriodo,
    produtos,
    notas,
    textos,
  };
}

module.exports = {
  montarRetrato,
  sanitizarRetrato,
  IDS_RETRATO,
};
