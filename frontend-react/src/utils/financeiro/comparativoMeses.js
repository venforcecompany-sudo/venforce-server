// frontend-react/src/utils/financeiro/comparativoMeses.js
//
// Regras puras do "Comparar meses": formatação dos indicadores/variações,
// texto para copiar, análise editável e o retrato que vai para a entrega
// (CONTRATOS.md §2.3, §2.4, §5 e §6.1).

import { AUSENTE } from "../numbers.js";
import { formatarMoeda, formatarVariacaoMoeda } from "../currency.js";
import {
  formatarPercentual,
  formatarPontosPercentuais,
  formatarVariacaoPercentual,
  pontosParaFracao,
} from "../percentage.js";
import { rotularCompetencia } from "../dates.js";

export const MESES_VALIDOS = [3, 6, 12];
export const MESES_PADRAO = 6;
export const PRIORIDADES = ["alta", "media", "baixa"];

// Campos que o retrato do comparativo leva ao cliente (§6.1): sem cobertura.
export const INDICADORES_RETRATO = [
  { id: "receitaBruta", rotulo: "Receita bruta", tipo: "moeda", melhor: "maior" },
  { id: "receitaLiquida", rotulo: "Receita líquida", tipo: "moeda", melhor: "maior" },
  { id: "lc", rotulo: "LC", tipo: "moeda", melhor: "maior" },
  { id: "mc", rotulo: "MC", tipo: "percentual", melhor: "maior" },
  { id: "ads", rotulo: "ADS", tipo: "moeda", melhor: null },
  { id: "tacos", rotulo: "TACoS", tipo: "percentual", melhor: "menor" },
  { id: "tacox", rotulo: "TACoX", tipo: "percentual", melhor: "menor" },
  { id: "resultadoFinal", rotulo: "Resultado final", tipo: "moeda", melhor: "maior" },
];

const IDS_RETRATO = INDICADORES_RETRATO.map((i) => i.id);

// Null, undefined, "", boolean e não finito viram null — nunca 0.
export function numeroOuNull(valor) {
  if (valor === null || valor === undefined || valor === "" || typeof valor === "boolean") return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

const txt = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));

export function formatarValorIndicador(indicador, valor) {
  const n = numeroOuNull(valor);
  if (n === null) return AUSENTE;
  if (indicador?.tipo === "percentual") return formatarPercentual(pontosParaFracao(n));
  return formatarMoeda(n);
}

export function tomDaVariacao(melhor, absoluta) {
  const n = numeroOuNull(absoluta);
  if (n === null || n === 0 || !melhor) return "neutro";
  if (melhor === "maior") return n > 0 ? "bom" : "ruim";
  if (melhor === "menor") return n < 0 ? "bom" : "ruim";
  return "neutro";
}

// Devolve { seta, texto, tom } ou null quando não há variação.
export function formatarVariacao(indicador, variacao) {
  const n = numeroOuNull(variacao?.absoluta);
  if (n === null) return null;
  const tom = tomDaVariacao(indicador?.melhor, n);
  if (n === 0) return { seta: "→", texto: "sem variação", tom };
  const seta = n > 0 ? "▲" : "▼";
  if (indicador?.tipo === "percentual") {
    return { seta, texto: formatarPontosPercentuais(n), tom };
  }
  let texto = formatarVariacaoMoeda(n);
  const pct = numeroOuNull(variacao?.percentual);
  if (pct !== null) texto += ` (${formatarVariacaoPercentual(pct / 100)})`;
  return { seta, texto, tom };
}

export function textoParaAnalise(texto, foco) {
  const base = typeof texto === "string" ? texto : "";
  const f = typeof foco === "string" ? foco.trim() : "";
  return f ? `${base}\n\nFoco pedido: ${f}` : base;
}

export function mensagemDoErroApi(err, padrao = "Não foi possível concluir a operação.") {
  if (err?.mensagemServidor) return err.mensagemServidor;
  return err?.message || padrao;
}

export function analiseVazia() {
  return { resumo: "", melhorou: [], piorou: [], causas: [], acoes: [] };
}

export function normalizarAnalise(bruta) {
  const a = bruta && typeof bruta === "object" ? bruta : {};
  const lista = (v) => (Array.isArray(v) ? v.map(txt) : []);
  const acoes = (Array.isArray(a.acoes) ? a.acoes : [])
    .filter((x) => x && typeof x === "object")
    .map((x) => ({
      titulo: txt(x.titulo),
      desc: txt(x.desc),
      prioridade: PRIORIDADES.includes(x.prioridade) ? x.prioridade : "media",
    }));
  return {
    resumo: txt(a.resumo),
    melhorou: lista(a.melhorou),
    piorou: lista(a.piorou),
    causas: lista(a.causas),
    acoes,
  };
}

export function clonarAnalise(analise) {
  return normalizarAnalise(analise);
}

export function analiseTemConteudo(analise) {
  const a = normalizarAnalise(analise);
  return (
    a.resumo.trim() !== "" ||
    a.melhorou.some((s) => s.trim() !== "") ||
    a.piorou.some((s) => s.trim() !== "") ||
    a.causas.some((s) => s.trim() !== "") ||
    a.acoes.some((x) => x.titulo.trim() !== "" || x.desc.trim() !== "")
  );
}

export function mesmasAnalises(a, b) {
  return JSON.stringify(normalizarAnalise(a)) === JSON.stringify(normalizarAnalise(b));
}

export function textoDaAnalise(analise) {
  const a = normalizarAnalise(analise);
  const blocos = [];
  if (a.resumo.trim()) blocos.push(a.resumo.trim());
  const lista = (titulo, itens) => {
    const validos = itens.map((s) => s.trim()).filter(Boolean);
    if (validos.length) blocos.push(`${titulo}\n${validos.map((s) => `- ${s}`).join("\n")}`);
  };
  lista("O que melhorou", a.melhorou);
  lista("O que piorou", a.piorou);
  lista("Causas prováveis", a.causas);
  const acoes = a.acoes
    .filter((x) => x.titulo.trim() || x.desc.trim())
    .map((x) => {
      const prioridade = x.prioridade === "alta" ? "Alta" : x.prioridade === "baixa" ? "Baixa" : "Média";
      return `- [${prioridade}] ${x.titulo.trim()}${x.desc.trim() ? ` — ${x.desc.trim()}` : ""}`;
    });
  if (acoes.length) blocos.push(`Próximas ações\n${acoes.join("\n")}`);
  return blocos.join("\n\n");
}

// §5 — Mapa do "Usar na entrega" (destaques/atenções/prioridades).
export function mapearAnaliseParaEntrega(analise) {
  const a = normalizarAnalise(analise);
  const prioridades = { alta: [], media: [], baixa: [] };
  for (const acao of a.acoes) {
    const titulo = acao.titulo.trim();
    if (!titulo) continue;
    const nivel = PRIORIDADES.includes(acao.prioridade) ? acao.prioridade : "media";
    prioridades[nivel].push({ titulo, desc: acao.desc.trim(), data: "" });
  }
  return {
    destaques: a.melhorou.map((s) => s.trim()).filter(Boolean),
    atencoes: a.piorou.map((s) => s.trim()).filter(Boolean),
    prioridades,
  };
}

function normalizarValores(valores) {
  const out = {};
  const fonte = valores && typeof valores === "object" ? valores : {};
  for (const id of IDS_RETRATO) out[id] = numeroOuNull(fonte[id]);
  return out;
}

function normalizarVariacoes(valores) {
  const out = {};
  const fonte = valores && typeof valores === "object" ? valores : {};
  for (const id of IDS_RETRATO) {
    const v = fonte[id];
    if (!v || typeof v !== "object") continue;
    out[id] = { absoluta: numeroOuNull(v.absoluta), percentual: numeroOuNull(v.percentual) };
  }
  return out;
}

function situacaoValida(s) {
  return s === "novo" || s === "saiu" || s === "ambos" ? s : "ambos";
}

function normalizarProdutosRetrato(produtos) {
  if (!produtos || typeof produtos !== "object") return null;
  const lista = (v) =>
    (Array.isArray(v) ? v : [])
      .filter((p) => p && typeof p === "object")
      .map((p) => ({
        titulo: txt(p.titulo),
        delta: numeroOuNull(p.delta),
        situacao: situacaoValida(p.situacao),
      }));
  return {
    de: produtos.de ?? null,
    ate: produtos.ate ?? null,
    subiram: lista(produtos.subiram),
    cairam: lista(produtos.cairam),
  };
}

// Retrato salvo em payload_json.entrega.comparativo (§6.1). null se ausente.
export function normalizarComparativoEntrega(bruto) {
  if (!bruto || typeof bruto !== "object") return null;
  const meses = (Array.isArray(bruto.meses) ? bruto.meses : [])
    .filter((m) => m && typeof m === "object")
    .map((m) => {
      const fechado = m.fechado === true;
      const valores = fechado ? normalizarValores(m.valores) : normalizarValores({});
      return {
        periodo: txt(m.periodo),
        rotulo: txt(m.rotulo),
        fechado,
        valores,
      };
    });
  const vp = bruto.variacaoPeriodo && typeof bruto.variacaoPeriodo === "object" ? bruto.variacaoPeriodo : null;
  const notas = (Array.isArray(bruto.notas) ? bruto.notas : []).map(txt);
  return {
    versao: 1,
    marketplace: txt(bruto.marketplace),
    de: bruto.de ?? null,
    ate: bruto.ate ?? null,
    incluidoEm: bruto.incluidoEm ?? null,
    meses,
    variacaoPeriodo: vp ? { de: vp.de ?? null, ate: vp.ate ?? null, valores: normalizarVariacoes(vp.valores) } : null,
    produtos: normalizarProdutosRetrato(bruto.produtos),
    notas,
    textos: normalizarAnalise(bruto.textos),
  };
}

// §6.6 — Seção = retrato do GET + textos EDITADOS + incluidoEm.
export function montarComparativoEntrega({ retrato, textos, agora } = {}) {
  const r = retrato && typeof retrato === "object" ? retrato : {};
  const t = normalizarAnalise(textos);
  const incluidoEm =
    agora instanceof Date ? agora.toISOString() : typeof agora === "string" ? agora : new Date().toISOString();
  return normalizarComparativoEntrega({
    versao: 1,
    marketplace: r.marketplace,
    de: r.de,
    ate: r.ate,
    incluidoEm,
    meses: r.meses,
    variacaoPeriodo: r.variacaoPeriodo,
    produtos: r.produtos,
    notas: r.notas,
    textos: {
      resumo: t.resumo,
      melhorou: t.melhorou,
      piorou: t.piorou,
      causas: t.causas,
      acoes: t.acoes.map((a) => ({ titulo: a.titulo, desc: a.desc, prioridade: a.prioridade })),
    },
  });
}

export function rotuloPeriodo(de, ate) {
  const a = rotularCompetencia(de);
  const b = rotularCompetencia(ate);
  if (a !== AUSENTE && b !== AUSENTE) return a === b ? a : `${a} a ${b}`;
  if (a !== AUSENTE) return a;
  if (b !== AUSENTE) return b;
  return "";
}

// Converte o retrato salvo na entrega para o formato da TabelaComparativo.
export function dadosDoRetrato(comparativo) {
  const meses = (Array.isArray(comparativo?.meses) ? comparativo.meses : []).map((m) => ({
    periodo: m.periodo,
    rotulo: m.rotulo || rotularCompetencia(m.periodo),
    situacao: m.fechado ? "fechado" : "sem_fechamento",
    valores: m.valores || {},
    variacoes: {},
  }));
  const indicadores = INDICADORES_RETRATO.map((ind) => {
    const algum = meses.some((m) => m.situacao === "fechado" && numeroOuNull(m.valores?.[ind.id]) !== null);
    return {
      ...ind,
      disponivel: algum,
      motivo: algum ? null : "Não disponível nos meses comparados.",
    };
  });
  const vp = comparativo?.variacaoPeriodo;
  const periodoCompleto = vp
    ? { de: vp.de ?? comparativo.de ?? null, ate: vp.ate ?? comparativo.ate ?? null, variacoes: vp.valores || {} }
    : null;
  return { indicadores, meses, periodoCompleto };
}
