// server/services/chatIa/saida.js
//
// Helpers para a saída das tools do chat. Toda saída que volta ao modelo:
//   - tem whitelist de campos (`escolher`), top N (`topN`) e textos curtos;
//   - passa por `limitar` (teto em bytes de JSON, padrão 8000) e ganha
//     `truncado: true` quando algo foi cortado;
//   - NUNCA converte ausência em zero: `numeroOuNull(null)` é null.

const MAX_BYTES_PADRAO = 8000;

function bytesJson(valor) {
  return Buffer.byteLength(JSON.stringify(valor === undefined ? null : valor), "utf8");
}

// Número finito ou null. null/undefined/""/NaN/Infinity → null (nunca 0).
function numeroOuNull(valor, casas = null) {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = typeof valor === "number" ? valor : Number(valor);
  if (!Number.isFinite(n)) return null;
  if (Number.isInteger(casas) && casas >= 0) {
    const f = 10 ** casas;
    return Math.round(n * f) / f;
  }
  return n;
}

// Inteiro ou null (arredonda).
function inteiroOuNull(valor) {
  const n = numeroOuNull(valor);
  return n === null ? null : Math.round(n);
}

// Texto aparado e cortado em `max` caracteres (com "…"). null fica null.
function textoCurto(valor, max = 120) {
  if (valor === null || valor === undefined) return null;
  const s = String(valor).replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s;
}

// Data (Date ou string) em ISO; inválida → null.
function dataIsoOuNull(valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Whitelist: só as chaves listadas. Aceita mapa { destino: "origem" } ou
// { destino: (obj) => valor }. Chave ausente na origem vira null (explícito).
function escolher(obj, campos) {
  const fonte = obj && typeof obj === "object" ? obj : {};
  const saida = {};
  if (Array.isArray(campos)) {
    for (const c of campos) saida[c] = fonte[c] === undefined ? null : fonte[c];
    return saida;
  }
  for (const [destino, origem] of Object.entries(campos || {})) {
    const v = typeof origem === "function" ? origem(fonte) : fonte[origem];
    saida[destino] = v === undefined ? null : v;
  }
  return saida;
}

// Primeiros N itens (N limitado a [0, teto]); devolve { itens, total, truncado }.
function topN(lista, n, teto = 50) {
  const arr = Array.isArray(lista) ? lista : [];
  const lim = Math.max(0, Math.min(Number.isInteger(n) ? n : teto, teto));
  return { itens: arr.slice(0, lim), total: arr.length, truncado: arr.length > lim };
}

// Maior array dentro do objeto (busca em profundidade), para cortar primeiro.
function maiorArray(raiz) {
  let melhor = null;
  const visitar = (no, profundidade) => {
    if (!no || typeof no !== "object" || profundidade > 8) return;
    if (Array.isArray(no)) {
      if (no.length > 0 && (!melhor || bytesJson(no) > bytesJson(melhor))) melhor = no;
      for (const item of no) visitar(item, profundidade + 1);
      return;
    }
    for (const v of Object.values(no)) visitar(v, profundidade + 1);
  };
  visitar(raiz, 0);
  return melhor;
}

function cortarStrings(no, max) {
  if (typeof no === "string") return no.length > max ? `${no.slice(0, max - 1)}…` : no;
  if (Array.isArray(no)) return no.map((v) => cortarStrings(v, max));
  if (no && typeof no === "object") {
    const r = {};
    for (const [k, v] of Object.entries(no)) r[k] = cortarStrings(v, max);
    return r;
  }
  return no;
}

/**
 * Garante que o JSON do objeto cabe em `maxBytes`. Corta itens do fim do maior
 * array até caber; se não bastar, encurta strings; em último caso devolve um
 * erro pequeno. Marca `truncado: true` na raiz (objetos) quando cortou.
 */
function limitar(obj, { maxBytes = MAX_BYTES_PADRAO } = {}) {
  if (bytesJson(obj) <= maxBytes) return obj;
  const ehObjeto = obj && typeof obj === "object" && !Array.isArray(obj);
  let copia = JSON.parse(JSON.stringify(ehObjeto ? { ...obj, truncado: true } : { itens: obj, truncado: true }));

  let guarda = 0;
  while (bytesJson(copia) > maxBytes && guarda < 10000) {
    guarda += 1;
    const arr = maiorArray(copia);
    if (!arr) break;
    const excesso = bytesJson(copia) - maxBytes;
    const medio = Math.max(1, Math.floor(bytesJson(arr) / arr.length));
    const remover = Math.min(arr.length, Math.max(1, Math.ceil(excesso / medio)));
    arr.splice(arr.length - remover, remover);
  }
  for (const max of [200, 80, 40]) {
    if (bytesJson(copia) <= maxBytes) break;
    copia = cortarStrings(copia, max);
  }
  if (bytesJson(copia) > maxBytes) {
    return { erro: "SAIDA_GRANDE_DEMAIS", mensagem: "A resposta da ferramenta passou do limite de tamanho.", truncado: true };
  }
  return copia;
}

module.exports = {
  MAX_BYTES_PADRAO,
  bytesJson,
  numeroOuNull,
  inteiroOuNull,
  textoCurto,
  dataIsoOuNull,
  escolher,
  topN,
  limitar,
};
