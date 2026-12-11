// server/services/meliAnuncios/meliVariacoesFamilia.js
// -----------------------------------------------------------------------------
// Variações de um rascunho no MODELO NOVO do ML (User Products).
//
// Nesse modelo o POST /items não aceita o array `variations`: cada variação
// (cor, tamanho…) é um anúncio próprio (um MLB, que gera o seu MLBU). O que
// junta os anúncios numa família é o MESMO `family_name` + os mesmos
// atributos compartilhados, com os atributos de variação (os "child PK" da
// categoria, ex.: COLOR, SIZE) preenchidos em cada um.
// Ver documentacao_api_meli/preco-variacao.md ("Lógica de atributos para
// Família/User Products" e "Publicar um item").
//
// Puro: sem banco, sem ML. `dadosDaVariacao` devolve os dados de UM anúncio
// (mesmo formato do POST /criacao/publicar, sem `variations`).
// -----------------------------------------------------------------------------

// Máximo de anúncios por família que a tela publica de uma vez.
const MAX_VARIACOES = 30;

function texto(v) {
  return v == null ? "" : String(v).trim();
}

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function combinacaoPreenchida(c) {
  return !!(c && c.id && (texto(c.value_id) || texto(c.value_name)));
}

function variacoesDe(dados) {
  return (Array.isArray(dados && dados.variations) ? dados.variations : []).filter((v) => v && typeof v === "object");
}

/** Chave estável da variação: o id gerado pela tela, ou a posição. */
function chaveDaVariacao(v, indice) {
  const id = texto(v && v.id);
  return id || `idx:${indice}`;
}

function rotuloDaVariacao(v) {
  const partes = (Array.isArray(v && v.attribute_combinations) ? v.attribute_combinations : [])
    .filter(combinacaoPreenchida)
    .map((c) => texto(c.value_name) || texto(c.value_id));
  return partes.join(" · ") || null;
}

function assinatura(v) {
  return (Array.isArray(v.attribute_combinations) ? v.attribute_combinations : [])
    .filter(combinacaoPreenchida)
    .map((c) => `${String(c.id).toUpperCase()}=${(texto(c.value_id) || texto(c.value_name)).toLowerCase()}`)
    .sort()
    .join("|");
}

/**
 * Regras locais das variações (as duas contas). Devolve erros no formato de
 * validarDadosPublicacao: { campo, mensagem, sugestao }.
 */
function validarVariacoes(dados) {
  const lista = variacoesDe(dados);
  const erros = [];
  if (!lista.length) return erros;
  if (lista.length > MAX_VARIACOES) {
    erros.push({
      campo: "variations",
      mensagem: `No máximo ${MAX_VARIACOES} variações por produto.`,
      sugestao: "Divida em mais de um produto.",
    });
  }
  const vistas = new Map();
  let idsReferencia = null;
  lista.forEach((v, i) => {
    const n = i + 1;
    const combos = (Array.isArray(v.attribute_combinations) ? v.attribute_combinations : []).filter(combinacaoPreenchida);
    if (!combos.length) {
      erros.push({
        campo: "variations",
        mensagem: `Variação ${n}: escolha o que muda (ex.: cor, tamanho).`,
        sugestao: "Preencha pelo menos um atributo de variação.",
      });
      return;
    }
    const ids = combos.map((c) => String(c.id).toUpperCase()).sort().join(",");
    if (idsReferencia === null) idsReferencia = ids;
    else if (ids !== idsReferencia) {
      erros.push({
        campo: "variations",
        mensagem: `Variação ${n}: preencha os mesmos atributos de variação das outras.`,
        sugestao: "Todas as variações precisam informar os mesmos campos (ex.: todas com cor e tamanho), senão o Mercado Livre não agrupa.",
      });
    }
    const sig = assinatura(v);
    if (vistas.has(sig)) {
      erros.push({
        campo: "variations",
        mensagem: `Variação ${n} repete a variação ${vistas.get(sig)} (${rotuloDaVariacao(v)}).`,
        sugestao: "Cada variação precisa ter uma combinação diferente.",
      });
    } else {
      vistas.set(sig, n);
    }
    const preco = num(v.price);
    if (v.price != null && v.price !== "" && !(preco > 0)) {
      erros.push({ campo: "variations", mensagem: `Variação ${n}: preço deve ser maior que zero.`, sugestao: "Deixe vazio para usar o preço principal." });
    }
    const qtd = num(v.available_quantity);
    if (v.available_quantity != null && v.available_quantity !== "" && !(Number.isInteger(qtd) && qtd >= 0)) {
      erros.push({ campo: "variations", mensagem: `Variação ${n}: estoque deve ser um número inteiro.`, sugestao: "Deixe vazio para usar o estoque principal." });
    }
  });
  return erros;
}

/**
 * Dados de UM anúncio da família: os do rascunho, com o que é da variação por
 * cima (atributos de variação, preço, estoque, SKU, código de barras, fotos).
 */
function dadosDaVariacao(dados, v) {
  const d = { ...(dados || {}) };
  delete d.variations;
  delete d.promocao;
  const combos = (Array.isArray(v.attribute_combinations) ? v.attribute_combinations : []).filter(combinacaoPreenchida);
  const proprios = (Array.isArray(v.attributes) ? v.attributes : []).filter(combinacaoPreenchida);
  const gtin = texto(v.gtin);
  const sobrepor = new Set([...combos, ...proprios].map((a) => String(a.id).toUpperCase()));
  if (gtin) {
    sobrepor.add("GTIN");
    sobrepor.add("EMPTY_GTIN_REASON");
  }
  const base = (Array.isArray(d.attributes) ? d.attributes : []).filter((a) => a && a.id && !sobrepor.has(String(a.id).toUpperCase()));
  const daVariacao = [...combos, ...proprios].map((c) => {
    const out = { id: c.id };
    if (texto(c.value_id)) out.value_id = texto(c.value_id);
    if (texto(c.value_name)) out.value_name = texto(c.value_name);
    return out;
  });
  if (gtin) daVariacao.push({ id: "GTIN", value_name: gtin });
  d.attributes = [...base, ...daVariacao];

  const preco = num(v.price);
  if (preco !== null && preco > 0) d.price = preco;
  const qtd = num(v.available_quantity);
  if (qtd !== null) d.available_quantity = qtd;
  const sku = texto(v.seller_custom_field);
  if (sku) d.seller_custom_field = sku;
  const fotos = (Array.isArray(v.pictures) ? v.pictures : []).filter((p) => p && texto(p.source));
  if (fotos.length) d.pictures = fotos.map((p) => ({ source: texto(p.source) }));
  return d;
}

/**
 * Variações no modelo CLÁSSICO (um anúncio com `variations`): fotos da
 * variação entram nas fotos do anúncio e a variação as referencia por URL.
 */
function dadosClassicosComVariacoes(dados) {
  const d = { ...(dados || {}) };
  const fotos = (Array.isArray(d.pictures) ? d.pictures : []).filter((p) => p && texto(p.source)).map((p) => ({ source: texto(p.source) }));
  const urls = new Set(fotos.map((p) => p.source));
  d.variations = variacoesDe(dados).map((v) => {
    const out = {
      attribute_combinations: (v.attribute_combinations || []).filter(combinacaoPreenchida),
      price: num(v.price) > 0 ? num(v.price) : num(d.price),
      available_quantity: num(v.available_quantity) !== null ? num(v.available_quantity) : num(d.available_quantity),
    };
    const sku = texto(v.seller_custom_field);
    if (sku) out.seller_custom_field = sku;
    const attrs = [];
    if (sku) attrs.push({ id: "SELLER_SKU", value_name: sku });
    if (texto(v.gtin)) attrs.push({ id: "GTIN", value_name: texto(v.gtin) });
    if (attrs.length) out.attributes = attrs;
    const proprias = (Array.isArray(v.pictures) ? v.pictures : []).map((p) => texto(p && p.source)).filter(Boolean);
    if (proprias.length) {
      proprias.forEach((u) => {
        if (!urls.has(u)) {
          urls.add(u);
          fotos.push({ source: u });
        }
      });
      out.picture_ids = proprias;
    } else if (Array.isArray(v.picture_ids) && v.picture_ids.length) {
      out.picture_ids = v.picture_ids.map(String);
    }
    return out;
  });
  d.pictures = fotos;
  return d;
}

module.exports = {
  MAX_VARIACOES,
  variacoesDe,
  chaveDaVariacao,
  rotuloDaVariacao,
  validarVariacoes,
  dadosDaVariacao,
  dadosClassicosComVariacoes,
};
