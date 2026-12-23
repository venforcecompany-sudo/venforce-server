// server/services/financeiro/comparativo/comparativoProdutos.js
//
// Módulo PURO: linhas de DOIS meses → ranking de variação de LC por produto.
// Cada motor tem um formato de linha diferente; a detecção segue a MESMA ordem
// de frontend-react/src/utils/financeiro/produtos.js (API Shopee primeiro,
// porque a linha dela também tem "ID do pedido"/"Match de custo").
// LC null nunca vira zero.

const { round2 } = require("../../../utils/numberUtils");
const { num } = require("./comparativoIndicadores");

const MAX_RANKING = 5;

function normalizarTitulo(v) {
  return String(v ?? "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizarClasse(v) {
  return String(v ?? "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function formatoDaLinha(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return "desconhecido";
  if ("ID do model" in row && "ID do item" in row) return "shopee_api";
  if ("ID do pedido" in row || "Match de custo" in row) return "shopee_orderall";
  if ("Vendas (Pedido pago) (BRL)" in row || "ID Model" in row) return "shopee_performance";
  if ("# de anúncio" in row || "Venda Total" in row) return "meli";
  return "desconhecido";
}

function familiaDoFormato(formato) {
  if (formato === "shopee_api" || formato === "shopee_performance") return "item";
  if (formato === "shopee_orderall") return "sku";
  if (formato === "meli") return "mlb";
  return null;
}

function texto(v) {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function lerLinha(row, { visaoFinanceira = false } = {}) {
  const formato = formatoDaLinha(row);
  if (formato === "desconhecido") return null;
  if (formato === "shopee_api") {
    // Sem visaoFinanceira, o LC do resumo cobre só as linhas Concluídas.
    if (!visaoFinanceira && normalizarClasse(row["Classificação"]) !== "concluida") return null;
    const chave = texto(row["ID do item"]);
    if (!chave) return null;
    return { familia: "item", chave, titulo: texto(row.Produto) || null, lc: num(row.LC) };
  }
  if (formato === "shopee_orderall") {
    let chave = texto(row.SKU);
    if (!chave) {
      const tituloNorm = normalizarTitulo(row.Produto);
      if (!tituloNorm) return null;
      chave = `titulo:${tituloNorm}`;
    }
    return { familia: "sku", chave, titulo: texto(row.Produto) || null, lc: num(row.LC) };
  }
  if (formato === "shopee_performance") {
    const chave = texto(row.ID);
    if (!chave) return null;
    // Na Performance a coluna "LC" é UNITÁRIA; o total do anúncio é "LC POR ANÚNCIO".
    return {
      familia: "item",
      chave,
      titulo: texto(row.Produto) || null,
      lc: num(row["LC POR ANÚNCIO"]),
    };
  }
  // meli
  const chave = texto(row["# de anúncio"]);
  if (!chave || chave.toUpperCase() === "SEM_ID") return null;
  return {
    familia: "mlb",
    chave,
    titulo: texto(row["Título do anúncio"]) || null,
    lc: num(row.LC),
  };
}

function familiasPresentes(linhas) {
  const familias = new Set();
  for (const row of Array.isArray(linhas) ? linhas : []) {
    const familia = familiaDoFormato(formatoDaLinha(row));
    if (familia) familias.add(familia);
  }
  return familias;
}

function agregarMes(linhas, { visaoFinanceira = false } = {}) {
  const porChave = new Map();
  for (const row of Array.isArray(linhas) ? linhas : []) {
    const lida = lerLinha(row, { visaoFinanceira });
    if (!lida) continue;
    let acc = porChave.get(lida.chave);
    if (!acc) {
      acc = { chave: lida.chave, titulo: lida.titulo, soma: 0, comLc: 0, linhas: 0 };
      porChave.set(lida.chave, acc);
    }
    if (!acc.titulo && lida.titulo) acc.titulo = lida.titulo;
    acc.linhas += 1;
    if (lida.lc !== null) {
      acc.comLc += 1;
      acc.soma += lida.lc;
    }
  }
  const out = new Map();
  for (const [chave, acc] of porChave) {
    const lc = acc.comLc === 0 ? null : round2(acc.soma);
    out.set(chave, {
      chave,
      titulo: acc.titulo,
      lc,
      parcial: acc.comLc > 0 && acc.comLc < acc.linhas,
    });
  }
  return out;
}

function compararChaves(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indisponivel(motivo, { de, ate, mesesFora }) {
  return {
    disponivel: false,
    motivo,
    de: de ?? null,
    ate: ate ?? null,
    subiram: [],
    cairam: [],
    semLcCalculado: 0,
    mesesFora: Array.isArray(mesesFora) ? mesesFora : [],
  };
}

function compararProdutos({
  de = null,
  ate = null,
  linhasDe = null,
  linhasAte = null,
  visaoFinanceiraDe = false,
  visaoFinanceiraAte = false,
  mesesFora = [],
} = {}) {
  if (!Array.isArray(linhasDe) || !Array.isArray(linhasAte)) {
    return indisponivel("É preciso ter pelo menos dois meses com detalhe completo para comparar produtos.", { de, ate, mesesFora });
  }

  const familias = new Set([...familiasPresentes(linhasDe), ...familiasPresentes(linhasAte)]);
  if (familias.size > 1) {
    return indisponivel("Os meses comparados têm formatos de detalhe diferentes.", { de, ate, mesesFora });
  }
  if (familias.size === 0 && (linhasDe.length > 0 || linhasAte.length > 0)) {
    return indisponivel("Os detalhes salvos não estão em um formato reconhecido.", { de, ate, mesesFora });
  }

  const mapDe = agregarMes(linhasDe, { visaoFinanceira: visaoFinanceiraDe });
  const mapAte = agregarMes(linhasAte, { visaoFinanceira: visaoFinanceiraAte });

  const chaves = new Set([...mapDe.keys(), ...mapAte.keys()]);
  const itens = [];
  let semLcCalculado = 0;
  for (const chave of chaves) {
    const a = mapDe.get(chave) || null;
    const b = mapAte.get(chave) || null;
    if ((a && a.lc === null) || (b && b.lc === null)) {
      semLcCalculado += 1;
      continue;
    }
    let item;
    if (a && b) {
      item = {
        chave,
        titulo: b.titulo || a.titulo || null,
        lcDe: a.lc,
        lcAte: b.lc,
        delta: round2(b.lc - a.lc),
        situacao: "ambos",
        parcial: a.parcial || b.parcial,
      };
    } else if (b) {
      item = {
        chave,
        titulo: b.titulo || null,
        lcDe: null,
        lcAte: b.lc,
        delta: round2(b.lc),
        situacao: "novo",
        parcial: b.parcial,
      };
    } else {
      item = {
        chave,
        titulo: a.titulo || null,
        lcDe: a.lc,
        lcAte: null,
        delta: round2(-a.lc),
        situacao: "saiu",
        parcial: a.parcial,
      };
    }
    itens.push(item);
  }

  const subiram = itens
    .filter((i) => i.delta > 0)
    .sort((x, y) => y.delta - x.delta || compararChaves(x.chave, y.chave))
    .slice(0, MAX_RANKING);
  const cairam = itens
    .filter((i) => i.delta < 0)
    .sort((x, y) => x.delta - y.delta || compararChaves(x.chave, y.chave))
    .slice(0, MAX_RANKING);

  return {
    disponivel: true,
    motivo: null,
    de,
    ate,
    subiram,
    cairam,
    semLcCalculado,
    mesesFora: Array.isArray(mesesFora) ? mesesFora : [],
  };
}

module.exports = {
  compararProdutos,
  formatoDaLinha,
  familiaDoFormato,
  normalizarTitulo,
};
