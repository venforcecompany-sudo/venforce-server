// server/services/meliAnuncios/meliRascunhoPendencias.js
// -----------------------------------------------------------------------------
// "O que falta" de um rascunho de anúncio — e QUEM resolve cada item.
//
// Função pura (sem banco, sem ML): recebe os dados do rascunho e os atributos
// da categoria (o formato de meliCriacaoService.obterAtributosCategoria) e
// devolve a lista de pendências. A tela agrupa por `quem`:
//
//   "operacao" — a equipe decide ou preenche (título, categoria, fotos, preço…)
//   "seller"   — só o vendedor sabe (custo, estoque, código de barras,
//                medidas da caixa). Essas vão para o formulário do seller.
//
// `bloqueia: true` = o Mercado Livre recusa a publicação sem isso. As demais
// são recomendações (o anúncio sai, mas pior: sem margem, sem garantia…).
// -----------------------------------------------------------------------------

// Atributos que só o vendedor tem em mãos. O resto da ficha técnica a equipe
// consegue (catálogo, site do fabricante).
const ATRIBUTOS_DO_SELLER = new Set([
  "GTIN",
  "SELLER_PACKAGE_HEIGHT",
  "SELLER_PACKAGE_WIDTH",
  "SELLER_PACKAGE_LENGTH",
  "SELLER_PACKAGE_WEIGHT",
]);

// Medidas da caixa que o vendedor despacha (altura, largura, comprimento, peso).
const ATRIBUTOS_EMBALAGEM = new Set([
  "SELLER_PACKAGE_HEIGHT",
  "SELLER_PACKAGE_WIDTH",
  "SELLER_PACKAGE_LENGTH",
  "SELLER_PACKAGE_WEIGHT",
]);

// Atributos que o ML marca como obrigatórios mas que o vendedor não preenche
// (o ML calcula, ou são só leitura).
const TAGS_IGNORADAS = ["read_only", "hidden", "fixed", "others"];

// Atributos que nunca viram campo da ficha (os de embalagem são campos atuais
// do seller; os demais são internos do ML).
const ATRIBUTOS_FORA_DA_FICHA = new Set(["EMPTY_GTIN_REASON", "SELLER_SKU"]);

const FOTOS_RECOMENDADAS = 3;

function texto(v) {
  return v == null ? "" : String(v).trim();
}

function numeroPositivo(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0;
}

function atributoPreenchido(attr) {
  if (!attr) return false;
  return texto(attr.value_id) !== "" || texto(attr.value_name) !== "";
}

function mapaDeAtributos(lista) {
  const mapa = new Map();
  for (const a of Array.isArray(lista) ? lista : []) {
    if (a && a.id && atributoPreenchido(a)) mapa.set(String(a.id), a);
  }
  return mapa;
}

function temSaleTerm(dados, id) {
  const termos = Array.isArray(dados && dados.sale_terms) ? dados.sale_terms : [];
  return termos.some((t) => t && String(t.id) === id && (texto(t.value_id) || texto(t.value_name)));
}

function ignorarAtributo(attr) {
  const tags = (attr && attr.tags) || {};
  return TAGS_IGNORADAS.some((t) => tags[t]);
}

function idsEmCombinacoesDeVariacoes(dados) {
  const ids = new Set();
  const variacoes = Array.isArray(dados && dados.variations) ? dados.variations : [];
  for (const v of variacoes) {
    if (!v) continue;
    const combos = Array.isArray(v.attribute_combinations) ? v.attribute_combinations : [];
    for (const c of combos) if (c && c.id != null) ids.add(String(c.id));
  }
  return ids;
}

/**
 * Atributos da categoria que entram como campo da ficha (contrato §1):
 * vazios, fora do filtro `ignorarAtributo`, sem embalagem/EMPTY_GTIN_REASON/
 * SELLER_SKU e que não sejam eixo de variação. O GTIN opcional elegível também
 * sai daqui (vira o campo atual `atributo:GTIN` na montagem do pedido).
 *
 * @param {object} dados
 * @param {Array} atributosCategoria
 * @returns {Array}
 */
function atributosVaziosDaFicha(dados, atributosCategoria) {
  const d = dados || {};
  if (!Array.isArray(atributosCategoria)) return [];
  const preenchidos = mapaDeAtributos(d.attributes);
  const variacoes = (Array.isArray(d.variations) ? d.variations : []).filter(Boolean);
  const eixos = idsEmCombinacoesDeVariacoes(d);
  const out = [];
  for (const attr of atributosCategoria) {
    if (!attr || !attr.id) continue;
    const id = String(attr.id);
    if (ATRIBUTOS_EMBALAGEM.has(id) || ATRIBUTOS_FORA_DA_FICHA.has(id)) continue;
    if (ignorarAtributo(attr)) continue;
    if (preenchidos.has(id)) continue;
    if (eixos.has(id)) continue;
    if (id === "GTIN") {
      // GTIN nunca é campo da ficha: o opcional (sem justificativa e sem
      // variações) entra como o campo atual `atributo:GTIN`.
      if (attr.required) continue;
      if (variacoes.length) continue;
      if (preenchidos.has("EMPTY_GTIN_REASON")) continue;
      out.push(attr);
      continue;
    }
    out.push(attr);
  }
  return out;
}

/**
 * @param {object} dados        dados do rascunho (mesmo formato do POST /criacao/publicar)
 * @param {object} [contexto]
 * @param {Array}  [contexto.atributosCategoria]  atributos da categoria (obterAtributosCategoria().atributos)
 * @param {boolean}[contexto.modeloUserProducts]  conta no modelo novo do ML
 * @param {boolean}[contexto.lojaOficialObrigatoria]  conta de marca (exige official_store_id)
 * @returns {{ itens: Array, total: number, bloqueantes: number, porQuem: object, opcionaisVazios: number, progresso: number }}
 */
function calcularPendencias(dados, contexto = {}) {
  const d = dados || {};
  const atributosCategoria = Array.isArray(contexto.atributosCategoria) ? contexto.atributosCategoria : null;
  const modeloUP = !!contexto.modeloUserProducts;
  const itens = [];
  const add = (item) => itens.push({ bloqueia: false, ...item });

  // --- Produto ---------------------------------------------------------------
  const nome = texto(modeloUP ? d.family_name || d.title : d.title);
  if (!nome) {
    add({ id: "titulo", secao: "produto", campo: modeloUP ? "family_name" : "title", rotulo: modeloUP ? "Nome do produto" : "Título", quem: "operacao", bloqueia: true });
  }
  if (!texto(d.category_id)) {
    add({ id: "categoria", secao: "produto", campo: "category_id", rotulo: "Categoria", quem: "operacao", bloqueia: true });
  }
  if (!texto(d.condition)) {
    add({ id: "condicao", secao: "produto", campo: "condition", rotulo: "Condição (novo/usado)", quem: "operacao", bloqueia: true });
  }
  // Conta de marca: sem loja oficial o ML recusa.
  if (contexto.lojaOficialObrigatoria && !texto(d.official_store_id)) {
    add({ id: "loja_oficial", secao: "produto", campo: "official_store_id", rotulo: "Loja oficial", quem: "operacao", bloqueia: true });
  }

  // --- Ficha técnica ---------------------------------------------------------
  const preenchidos = mapaDeAtributos(d.attributes);
  // Atributo de variação (cor, tamanho…) preenchido em todas as variações
  // conta como preenchido na ficha.
  const variacoes = (Array.isArray(d.variations) ? d.variations : []).filter(Boolean);
  if (variacoes.length) {
    const porId = new Map();
    for (const v of variacoes) {
      for (const c of Array.isArray(v.attribute_combinations) ? v.attribute_combinations : []) {
        if (c && c.id && atributoPreenchido(c)) porId.set(String(c.id), (porId.get(String(c.id)) || 0) + 1);
      }
    }
    for (const [id, n] of porId) if (n === variacoes.length && !preenchidos.has(id)) preenchidos.set(id, { id });
  }
  let opcionaisVazios = 0;
  let obrigatorios = 0;
  let obrigatoriosOk = 0;
  if (atributosCategoria) {
    for (const attr of atributosCategoria) {
      if (!attr || !attr.id) continue;
      const id = String(attr.id);
      // Medidas da embalagem: a categoria as traz "hidden" e sem required, mas
      // o /items recusa sem elas ("seller_package_* are all required").
      const embalagem = ATRIBUTOS_EMBALAGEM.has(id) && !((attr.tags || {}).read_only);
      if (!embalagem && ignorarAtributo(attr)) continue;
      if (!attr.required && !embalagem) {
        if (!preenchidos.has(id)) opcionaisVazios += 1;
        continue;
      }
      obrigatorios += 1;
      // GTIN obrigatório aceita a justificativa "produto sem código".
      const ok = preenchidos.has(id) || (id === "GTIN" && preenchidos.has("EMPTY_GTIN_REASON"));
      if (ok) {
        obrigatoriosOk += 1;
        continue;
      }
      add({
        id: `atributo:${id}`,
        secao: "ficha",
        campo: "attributes",
        atributoId: id,
        rotulo: attr.name || id,
        quem: ATRIBUTOS_DO_SELLER.has(id) ? "seller" : "operacao",
        bloqueia: true,
      });
    }
  }

  // --- Fotos -----------------------------------------------------------------
  const fotos = (Array.isArray(d.pictures) ? d.pictures : []).filter((p) => p && texto(p.source || p.id));
  if (!fotos.length) {
    add({ id: "fotos", secao: "fotos", campo: "pictures", rotulo: "Pelo menos uma foto", quem: "operacao", bloqueia: true });
  } else if (fotos.length < FOTOS_RECOMENDADAS) {
    add({ id: "fotos_poucas", secao: "fotos", campo: "pictures", rotulo: `Mais fotos (tem ${fotos.length}, o ideal é ${FOTOS_RECOMENDADAS} ou mais)`, quem: "operacao" });
  }

  // --- Preço, estoque e custo ------------------------------------------------
  if (!numeroPositivo(d.custo)) {
    add({ id: "custo", secao: "preco", campo: "custo", rotulo: "Custo do produto", quem: "seller", detalhe: "Sem custo não há preço pela margem nem margem na lista." });
  }
  if (!numeroPositivo(d.price)) {
    add({ id: "preco", secao: "preco", campo: "price", rotulo: "Preço de venda", quem: "operacao", bloqueia: true });
  }
  const qtd = Number(d.available_quantity);
  const estoqueNasVariacoes = variacoes.length > 0 && variacoes.every((v) => {
    const q = Number(v.available_quantity);
    return v.available_quantity != null && v.available_quantity !== "" && Number.isInteger(q) && q > 0;
  });
  if (!estoqueNasVariacoes && (!Number.isInteger(qtd) || qtd <= 0)) {
    add({ id: "estoque", secao: "preco", campo: "available_quantity", rotulo: "Estoque disponível", quem: "seller", bloqueia: true });
  }
  // Imposto: sem ele não dá margem (a Base costuma trazer o padrão).
  if (texto(d.imposto_pct) === "") {
    add({ id: "imposto", secao: "preco", campo: "imposto_pct", rotulo: "Imposto (%)", quem: "operacao", detalhe: "Sem imposto não há margem." });
  }
  if (!texto(d.listing_type_id)) {
    add({ id: "tipo", secao: "preco", campo: "listing_type_id", rotulo: "Tipo de anúncio (Clássico/Premium)", quem: "operacao", bloqueia: true });
  }

  // --- Garantia, descrição, variações ---------------------------------------
  if (!temSaleTerm(d, "WARRANTY_TYPE")) {
    add({ id: "garantia", secao: "frete", campo: "sale_terms", rotulo: "Garantia", quem: "operacao" });
  }
  if (!texto(d.description)) {
    add({ id: "descricao", secao: "descricao", campo: "description", rotulo: "Descrição", quem: "operacao" });
  }
  variacoes.forEach((v, i) => {
    const combos = (Array.isArray(v.attribute_combinations) ? v.attribute_combinations : []).filter(atributoPreenchido);
    if (!combos.length) {
      add({ id: `variacao:${i}`, secao: "variacoes", campo: "variations", rotulo: `Variação ${i + 1}: escolha o que muda (cor, tamanho…)`, quem: "operacao", bloqueia: true });
    }
  });

  const porQuem = { operacao: 0, seller: 0 };
  for (const i of itens) porQuem[i.quem] = (porQuem[i.quem] || 0) + 1;
  const bloqueantes = itens.filter((i) => i.bloqueia).length;

  // Progresso: obrigatórios do ML (campos fixos + ficha) atendidos.
  const camposFixos = ["titulo", "categoria", "condicao", "fotos", "preco", "estoque", "tipo"];
  const fixosFaltando = itens.filter((i) => camposFixos.includes(i.id)).length;
  const totalReq = camposFixos.length + obrigatorios;
  const okReq = camposFixos.length - fixosFaltando + obrigatoriosOk;
  const progresso = totalReq ? Math.round((okReq / totalReq) * 100) : 0;

  return {
    itens,
    total: itens.length,
    bloqueantes,
    porQuem,
    opcionaisVazios,
    fichaCarregada: !!atributosCategoria,
    progresso,
  };
}

module.exports = {
  calcularPendencias,
  atributosVaziosDaFicha,
  ATRIBUTOS_DO_SELLER,
  FOTOS_RECOMENDADAS,
};
