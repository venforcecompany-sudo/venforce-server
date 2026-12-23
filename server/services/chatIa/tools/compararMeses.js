// server/services/chatIa/tools/compararMeses.js
//
// Tool `comparar_meses` do Chat de IA (escopo conta_obrigatoria, só contas do
// Mercado Livre). Reusa `obterComparativo` (fechamentos mensais SALVOS do
// Financeiro) e devolve uma saída COMPACTA (cabe em 8000 bytes com 12 meses
// cheios), sem ids internos de cliente/conta/entrega.
//
// Formato compacto de valores/variações: listas de 9 posições na ordem fixa
// [receitaBruta, receitaLiquida, lc, mc, ads, tacos, tacox, resultadoFinal,
// cobertura]. `variacoes` (e `periodoCompleto.variacoes`) usa a mesma ordem,
// com null (sem variação) ou [absoluta, percentual]. null é lacuna, nunca 0.

const { contaParaModelo } = require("../autorizacaoChat");
const { numeroOuNull, textoCurto } = require("../saida");

const ORDEM_INDICADORES = Object.freeze([
  "receitaBruta", "receitaLiquida", "lc", "mc", "ads", "tacos", "tacox", "resultadoFinal", "cobertura",
]);
const FONTE = "fechamentos salvos do Financeiro";
const MOTIVO_SEM_FECHAMENTO = "Não há fechamento salvo para esta conta no período.";
const OBSERVACAO_PADRAO = "Valores e variações já calculados a partir dos fechamentos salvos; null é lacuna (dado indisponível), nunca zero.";
const MAX_TITULO_PRODUTO = 60;
const MAX_AVISO = 120;

function servicoComparativo() {
  return require("../../financeiro/comparativo/comparativoMesesService");
}

function valoresParaLista(valores) {
  const v = valores && typeof valores === "object" ? valores : {};
  return ORDEM_INDICADORES.map((id) => numeroOuNull(v[id]));
}

function variacoesParaLista(variacoes) {
  const v = variacoes && typeof variacoes === "object" ? variacoes : {};
  return ORDEM_INDICADORES.map((id) => {
    const item = v[id];
    if (!item || typeof item !== "object") return null;
    return [numeroOuNull(item.absoluta), numeroOuNull(item.percentual)];
  });
}

function produtosParaLista(lista) {
  const arr = Array.isArray(lista) ? lista : [];
  return arr.map((item) => {
    if (!item || typeof item !== "object") return null;
    return {
      titulo: textoCurto(item.titulo, MAX_TITULO_PRODUTO),
      lcDe: numeroOuNull(item.lcDe),
      lcAte: numeroOuNull(item.lcAte),
      delta: numeroOuNull(item.delta),
      situacao: typeof item.situacao === "string" ? item.situacao : null,
      parcial: item.parcial === true,
    };
  }).filter(Boolean);
}

function avisosParaLista(avisos) {
  const arr = Array.isArray(avisos) ? avisos : [];
  const saida = [];
  for (const aviso of arr) {
    const bruto = typeof aviso === "string"
      ? aviso
      : aviso && typeof aviso === "object"
        ? (aviso.mensagem || aviso.codigo)
        : null;
    const curto = textoCurto(bruto, MAX_AVISO);
    if (curto) saida.push(curto);
  }
  return saida;
}

function montarSaida(comparativo, conta) {
  const c = comparativo && typeof comparativo === "object" ? comparativo : {};
  const ctx = c.contexto && typeof c.contexto === "object" ? c.contexto : {};
  const meses = (Array.isArray(c.meses) ? c.meses : []).map((m) => {
    const mes = m && typeof m === "object" ? m : {};
    return {
      mes: typeof mes.periodo === "string" ? mes.periodo : null,
      fechado: mes.situacao === "fechado",
      valores: valoresParaLista(mes.valores),
      variacoes: variacoesParaLista(mes.variacoes),
    };
  });
  const fechados = Number.isInteger(c.mesesFechados)
    ? c.mesesFechados
    : meses.filter((m) => m.fechado).length;
  if (!meses.length || fechados < 1) {
    return { disponivel: false, motivo: MOTIVO_SEM_FECHAMENTO };
  }

  const p = c.produtos && typeof c.produtos === "object" ? c.produtos : null;
  const produtos = {
    de: p && typeof p.de === "string" ? p.de : null,
    ate: p && typeof p.ate === "string" ? p.ate : null,
    subiram: produtosParaLista(p && p.subiram),
    cairam: produtosParaLista(p && p.cairam),
  };

  const pc = c.periodoCompleto;
  const periodoCompleto = pc && typeof pc === "object"
    ? {
      de: typeof pc.de === "string" ? pc.de : null,
      ate: typeof pc.ate === "string" ? pc.ate : null,
      variacoes: variacoesParaLista(pc.variacoes),
    }
    : null;

  const de = typeof ctx.de === "string" ? ctx.de : (meses[0] && meses[0].mes) || null;
  const ate = typeof ctx.ate === "string" ? ctx.ate : (meses[meses.length - 1] && meses[meses.length - 1].mes) || null;

  let observacao = OBSERVACAO_PADRAO;
  if (p && p.disponivel === false) {
    const motivo = textoCurto(p.motivo || "indisponível para estes meses.", 120);
    observacao += ` Produtos: ${motivo}`;
  }

  return {
    periodo: { de, ate },
    conta: contaParaModelo(conta),
    fonte: FONTE,
    meses,
    periodoCompleto,
    produtos,
    avisos: avisosParaLista(c.avisos),
    observacao,
  };
}

async function executarCompararMeses({ args, cliente, conta }, deps = {}) {
  const d = deps && typeof deps === "object" ? deps : {};
  const meses = args && Number.isInteger(args.meses) ? args.meses : 6;
  const ates = args && typeof args.ate === "string" && args.ate ? args.ate : null;

  let periodoRaw = ates;
  if (!periodoRaw) {
    const ultima = typeof d.ultimaCompetenciaFechada === "function"
      ? d.ultimaCompetenciaFechada
      : servicoComparativo().ultimaCompetenciaFechada;
    periodoRaw = await ultima(
      { clienteId: cliente.id, clienteContaId: conta.id, marketplace: "meli" },
      { ...d, db: d.db }
    );
    if (!periodoRaw) return { disponivel: false, motivo: MOTIVO_SEM_FECHAMENTO };
  }

  const obter = typeof d.obterComparativo === "function"
    ? d.obterComparativo
    : servicoComparativo().obterComparativo;
  const comparativo = await obter({
    clienteSlugRaw: cliente.slug,
    clienteContaIdRaw: conta.id,
    periodoRaw,
    mesesRaw: meses,
  }, { ...d, db: d.db });
  if (!comparativo || typeof comparativo !== "object") {
    return { disponivel: false, motivo: MOTIVO_SEM_FECHAMENTO };
  }
  return montarSaida(comparativo, conta);
}

const definicoes = [
  {
    nome: "comparar_meses",
    descricao:
      "Compara os últimos meses (3, 6 ou 12) de uma conta do Mercado Livre usando os fechamentos mensais SALVOS do Financeiro (não é a Central de Vendas ao vivo) na competência final `ate` (opcional; sem ele usa a última competência com fechamento salvo da conta). "
      + "Devolve valores e variações JÁ CALCULADOS pelo servidor; não recalcule nem invente números. null é lacuna (dado indisponível), nunca zero. "
      + "Em cada mês, `valores` é a lista na ordem [receitaBruta, receitaLiquida, lc, mc, ads, tacos, tacox, resultadoFinal, cobertura] (moeda em R$; mc, tacos, tacox e cobertura em %); "
      + "`variacoes` e `periodoCompleto.variacoes` usam a mesma ordem, com null (sem variação) ou [absoluta, percentual] (moeda: R$ e %; percentual: pontos percentuais e null). "
      + "`produtos` traz de/ate e os produtos que mais subiram/caíram em lucro de contribuição (LC). Repasse os avisos quando existirem.",
    escopo: "conta_obrigatoria",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        cliente: { type: "string", minLength: 1, maxLength: 80, description: "slug do cliente" },
        contaId: { type: "integer", minimum: 1, description: "índice ESTÁVEL da conta MELI (posição por id; pode ter buracos); enviar junto com contaNome" },
        contaNome: { type: "string", minLength: 1, maxLength: 120, description: "nome exibido da conta; enviar sempre junto do contaId (o servidor confere)" },
        meses: { type: "integer", enum: [3, 6, 12], description: "quantidade de meses da janela (padrão 6)" },
        ate: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$", description: "competência final no formato YYYY-MM (opcional; padrão: última competência com fechamento salvo da conta)" },
      },
      required: ["cliente"],
    },
    executar: executarCompararMeses,
  },
];

module.exports = definicoes;
Object.defineProperty(definicoes, "_montarSaida", { enumerable: false, value: montarSaida });
Object.defineProperty(definicoes, "_ORDEM_INDICADORES", { enumerable: false, value: ORDEM_INDICADORES });
