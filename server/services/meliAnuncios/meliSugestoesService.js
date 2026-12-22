// server/services/meliAnuncios/meliSugestoesService.js
// -----------------------------------------------------------------------------
// Sugestões por histórico de campos (só leitura, sem rede ao ML).
//
// Lê os rascunhos do MESMO cliente na MESMA categoria (todos os status, menos o
// rascunho aberto que o front pediu para excluir) e agrega os valores já usados
// nos campos repetitivos do anúncio. Lista branca: nada fora dela sai daqui.
// -----------------------------------------------------------------------------

// Só leitura: esta rota não executa DDL nem chama ensureSchema.
const _dbModule = require("../../config/database");
const db =
  _dbModule && typeof _dbModule.query === "function"
    ? _dbModule
    : _dbModule.pool || _dbModule.default || _dbModule;

const MAX_RASCUNHOS = 300;
const LIMITE_DEFAULT = 5;
const LIMITE_MAX = 10;
const MAX_ATRIBUTOS_IDS = 100;
const MAX_INT32 = 2147483647;

const PACKAGE_IDS = [
  "SELLER_PACKAGE_HEIGHT",
  "SELLER_PACKAGE_WIDTH",
  "SELLER_PACKAGE_LENGTH",
  "SELLER_PACKAGE_WEIGHT",
];

const CAMPOS_PROIBIDOS = Object.freeze([
  "GTIN",
  "EMPTY_GTIN_REASON",
  "SELLER_SKU",
  ...PACKAGE_IDS,
]);
const PROIBIDOS_SET = new Set(CAMPOS_PROIBIDOS);

const RE_LISTING_TYPE = /^[a-z_]{1,40}$/;
const RE_ATRIBUTO_ID = /^[A-Z0-9_]{1,60}$/;

const SQL_SUGESTOES = `SELECT id, dados_json, updated_at
  FROM meli_anuncio_rascunhos
 WHERE cliente_id = $1
   AND dados_json->>'category_id' = $2
   AND ($3::int IS NULL OR id <> $3)
 ORDER BY updated_at DESC, id DESC
 LIMIT $4 -- SUGESTOES_RASCUNHOS`;

function normalizarLimite(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n) || n <= 0) return LIMITE_DEFAULT;
  return Math.min(Math.floor(n), LIMITE_MAX);
}

function normalizarMaxRascunhos(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n) || n <= 0) return MAX_RASCUNHOS;
  return Math.min(Math.floor(n), MAX_RASCUNHOS);
}

function normalizarExcluir(valor) {
  if (valor == null || valor === "") return null;
  const n = Number(valor);
  return Number.isInteger(n) && n > 0 && n <= MAX_INT32 ? n : null;
}

function textoTermo(valor) {
  if (valor == null) return null;
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  const s = String(valor).trim();
  return s ? s : null;
}

function textoAtributo(valor, max) {
  if (typeof valor !== "string") return null;
  const s = valor.trim();
  if (!s || s.length > max) return null;
  return s;
}

function lerCondition(dados) {
  if (typeof dados.condition !== "string") return null;
  const v = dados.condition.trim();
  return v === "new" || v === "used" || v === "not_specified" ? v : null;
}

function lerListingTypeId(dados) {
  return typeof dados.listing_type_id === "string" && RE_LISTING_TYPE.test(dados.listing_type_id)
    ? dados.listing_type_id
    : null;
}

function lerFrete(dados) {
  if (dados.frete === "gratis" || dados.frete === "comprador") return dados.frete;
  if (dados.frete == null || dados.frete === "") {
    const envio = dados.shipping && typeof dados.shipping === "object" ? dados.shipping : null;
    const livre = envio ? envio.free_shipping : null;
    if (typeof livre === "boolean") return livre ? "gratis" : "comprador";
  }
  return null;
}

function lerGarantia(dados) {
  const termos = Array.isArray(dados.sale_terms) ? dados.sale_terms : [];
  let tipo = null;
  let tempo = null;
  for (const t of termos) {
    if (!t || typeof t !== "object" || Array.isArray(t)) continue;
    const id = typeof t.id === "string" ? t.id.trim().toUpperCase() : "";
    if (id !== "WARRANTY_TYPE" && id !== "WARRANTY_TIME") continue;
    const value_id = textoTermo(t.value_id);
    const value_name = textoTermo(t.value_name);
    if (value_id == null && value_name == null) continue;
    if (id === "WARRANTY_TYPE" && !tipo) tipo = { value_id, value_name };
    if (id === "WARRANTY_TIME" && !tempo) tempo = { value_id, value_name };
  }
  if (!tipo && !tempo) return null;
  return { tipo, tempo };
}

const FATORES = {
  comprimento: { cm: 1, mm: 0.1, m: 100 },
  peso: { g: 0.001, kg: 1 },
};

function arredondar(valor, casas) {
  const f = 10 ** casas;
  return Math.round((valor + Number.EPSILON) * f) / f;
}

function lerNumero(valor) {
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : NaN;
  if (typeof valor === "string") {
    const s = valor.trim().replace(",", ".");
    return s ? Number(s) : NaN;
  }
  return NaN;
}

function lerMedida(attr, tipo) {
  if (!attr || typeof attr !== "object" || Array.isArray(attr)) return null;
  let numero = NaN;
  let unidade = "";
  const vs = attr.value_struct;
  if (vs && typeof vs === "object" && !Array.isArray(vs) && (vs.number !== undefined || vs.unit !== undefined)) {
    numero = lerNumero(vs.number);
    unidade = typeof vs.unit === "string" ? vs.unit.trim().toLowerCase() : "";
    if (!Number.isFinite(numero) || numero <= 0 || !unidade) return null;
  } else {
    if (typeof attr.value_name !== "string") return null;
    const m = attr.value_name.trim().match(/^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))\s*([A-Za-z]+)$/);
    if (!m) return null;
    numero = lerNumero(m[1]);
    unidade = m[2].toLowerCase();
    if (!Number.isFinite(numero) || numero <= 0) return null;
  }
  const fator = FATORES[tipo] && FATORES[tipo][unidade];
  if (!fator) return null;
  const convertido = numero * fator;
  if (!Number.isFinite(convertido) || convertido <= 0) return null;
  return arredondar(convertido, tipo === "peso" ? 3 : 2);
}

function lerEmbalagem(dados) {
  const attrs = Array.isArray(dados.attributes) ? dados.attributes : [];
  const medidas = {};
  for (const a of attrs) {
    if (!a || typeof a !== "object" || Array.isArray(a)) continue;
    const id = typeof a.id === "string" ? a.id.trim().toUpperCase() : "";
    if (PACKAGE_IDS.indexOf(id) < 0) continue;
    if (Object.prototype.hasOwnProperty.call(medidas, id)) continue;
    medidas[id] = lerMedida(a, id === "SELLER_PACKAGE_WEIGHT" ? "peso" : "comprimento");
  }
  if (!PACKAGE_IDS.every((id) => medidas[id] != null)) return null;
  return {
    altura: medidas.SELLER_PACKAGE_HEIGHT,
    largura: medidas.SELLER_PACKAGE_WIDTH,
    comprimento: medidas.SELLER_PACKAGE_LENGTH,
    peso: medidas.SELLER_PACKAGE_WEIGHT,
  };
}

function lerAtributos(dados) {
  const attrs = Array.isArray(dados.attributes) ? dados.attributes : [];
  const out = [];
  for (const a of attrs) {
    if (!a || typeof a !== "object" || Array.isArray(a)) continue;
    if (typeof a.id !== "string") continue;
    const id = a.id.trim();
    if (!RE_ATRIBUTO_ID.test(id)) continue;
    if (PROIBIDOS_SET.has(id)) continue;
    const value_id = textoAtributo(a.value_id, 60);
    const value_name = textoAtributo(a.value_name, 255);
    if (value_id == null && value_name == null) continue;
    out.push({ id, value_id, value_name });
  }
  return out;
}

function acumular(mapa, chave, criarItem, ordem) {
  let reg = mapa.get(chave);
  if (!reg) {
    reg = { item: criarItem(), n: 0, ordem };
    mapa.set(chave, reg);
  }
  reg.n += 1;
}

function listaOrdenada(mapa, limite) {
  return Array.from(mapa.values())
    .sort((a, b) => b.n - a.n || a.ordem - b.ordem)
    .slice(0, limite)
    .map((r) => ({ ...r.item, n: r.n }));
}

function agregarSugestoes(listaDeDados, opcoes = {}) {
  const lista = Array.isArray(listaDeDados) ? listaDeDados : [];
  const limite = normalizarLimite(opcoes && opcoes.limite);
  const condition = new Map();
  const listing = new Map();
  const frete = new Map();
  const garantia = new Map();
  const embalagem = new Map();
  const atributosPorId = new Map();
  let seq = 0;

  for (const dados of lista) {
    if (!dados || typeof dados !== "object" || Array.isArray(dados)) continue;

    const c = lerCondition(dados);
    if (c != null) acumular(condition, c, () => ({ valor: c }), seq++);

    const lt = lerListingTypeId(dados);
    if (lt != null) acumular(listing, lt, () => ({ valor: lt }), seq++);

    const fr = lerFrete(dados);
    if (fr != null) acumular(frete, fr, () => ({ valor: fr }), seq++);

    const gar = lerGarantia(dados);
    if (gar) {
      const chave = JSON.stringify([
        gar.tipo ? gar.tipo.value_id : null,
        gar.tipo ? gar.tipo.value_name : null,
        gar.tempo ? gar.tempo.value_id : null,
        gar.tempo ? gar.tempo.value_name : null,
      ]);
      acumular(garantia, chave, () => ({ tipo: gar.tipo, tempo: gar.tempo }), seq++);
    }

    const emb = lerEmbalagem(dados);
    if (emb) {
      const chave = `${emb.altura}|${emb.largura}|${emb.comprimento}|${emb.peso}`;
      acumular(embalagem, chave, () => ({ ...emb }), seq++);
    }

    const attrs = lerAtributos(dados);
    const vistos = new Set();
    for (const a of attrs) {
      const chaveValor = JSON.stringify([a.id, a.value_id, a.value_name]);
      if (vistos.has(chaveValor)) continue;
      vistos.add(chaveValor);
      let porId = atributosPorId.get(a.id);
      if (!porId) {
        if (atributosPorId.size >= MAX_ATRIBUTOS_IDS) continue;
        porId = new Map();
        atributosPorId.set(a.id, porId);
      }
      acumular(porId, JSON.stringify([a.value_id, a.value_name]), () => ({ value_id: a.value_id, value_name: a.value_name }), seq++);
    }
  }

  const campos = {};
  const condLista = listaOrdenada(condition, limite);
  if (condLista.length) campos.condition = condLista;
  const ltLista = listaOrdenada(listing, limite);
  if (ltLista.length) campos.listing_type_id = ltLista;
  const frLista = listaOrdenada(frete, limite);
  if (frLista.length) campos.frete = frLista;
  const garLista = listaOrdenada(garantia, limite);
  if (garLista.length) campos.garantia = garLista;
  const embLista = listaOrdenada(embalagem, limite);
  if (embLista.length) campos.embalagem = embLista;
  const atributos = {};
  for (const [id, porId] of atributosPorId.entries()) {
    const listaId = listaOrdenada(porId, limite);
    if (listaId.length) atributos[id] = listaId;
  }
  if (Object.keys(atributos).length) campos.atributos = atributos;
  return campos;
}

function dadosDaLinha(row) {
  let d = row ? row.dados_json : null;
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch (_) {
      return null;
    }
  }
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  return d;
}

async function sugerirParaCategoria({
  clienteId,
  categoryId,
  excluirRascunhoId = null,
  limite = 5,
  maxRascunhos = 300,
} = {}) {
  const params = [
    clienteId,
    categoryId,
    normalizarExcluir(excluirRascunhoId),
    normalizarMaxRascunhos(maxRascunhos),
  ];
  let rows;
  try {
    const resultado = await db.query(SQL_SUGESTOES, params);
    rows = (resultado && resultado.rows) || [];
  } catch (err) {
    if (err && err.code === "42P01") {
      return { categoria: categoryId, base: 0, campos: {} };
    }
    throw err;
  }
  const lista = [];
  for (const row of rows) {
    const d = dadosDaLinha(row);
    if (d) lista.push(d);
  }
  const campos = agregarSugestoes(lista, { limite });
  return { categoria: categoryId, base: lista.length, campos };
}

module.exports = {
  sugerirParaCategoria,
  agregarSugestoes,
  CAMPOS_PROIBIDOS,
};
