// server/services/meliAnuncios/meliRascunhosService.js
// -----------------------------------------------------------------------------
// Rascunhos de anúncio ML — a base da tela de upagem.
//
// Um rascunho guarda o estado do formulário (`dados_json`, no MESMO formato do
// POST /anuncios-meli/criacao/publicar) até ser publicado. Salva sozinho a
// cada edição; `versao` evita que duas abas sobrescrevam uma à outra
// (PUT com a versão lida → 409 se alguém salvou antes).
//
// Status: "rascunho" (editável) → "publicado" (virou item no ML, só leitura)
//         ou "arquivado" (descartado pela operação). Falha ao publicar NÃO muda
//         o status: o rascunho segue editável, com o erro em ultimo_erro_json.
//
// Também monta um rascunho a partir de um anúncio existente ("Clonar"), lendo
// o item e a descrição ao vivo no ML.
// -----------------------------------------------------------------------------

const { mlFetch } = require("../../utils/mlClient");

const _dbModule = require("../../config/database");
const db =
  _dbModule && typeof _dbModule.query === "function"
    ? _dbModule
    : _dbModule.pool || _dbModule.default || _dbModule;

const STATUS = Object.freeze({
  RASCUNHO: "rascunho",
  PUBLICADO: "publicado",
  ARQUIVADO: "arquivado",
});
const ORIGENS = new Set(["zero", "clone"]);
const LIMITE_LISTA = 100;

// Atributos que NÃO se copiam ao clonar: identificam o anúncio de origem, não
// o produto (o SKU é de cada conta/anúncio).
const ATRIBUTOS_NAO_CLONAVEIS = new Set(["SELLER_SKU"]);

let _schemaPronto = false;

async function ensureSchema() {
  if (_schemaPronto) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS meli_anuncio_rascunhos (
      id                SERIAL PRIMARY KEY,
      cliente_id        INTEGER NOT NULL,
      cliente_slug      TEXT NOT NULL,
      cliente_conta_id  INTEGER,
      origem            TEXT NOT NULL DEFAULT 'zero',
      origem_ref        TEXT,
      titulo            TEXT,
      dados_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
      status            TEXT NOT NULL DEFAULT 'rascunho',
      versao            INTEGER NOT NULL DEFAULT 1,
      item_id           TEXT,
      permalink         TEXT,
      publicacao_id     INTEGER,
      ultimo_erro_json  JSONB,
      created_by        INTEGER,
      updated_by        INTEGER,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      publicado_em      TIMESTAMPTZ
    );
  `);
  // Variações no modelo novo: um anúncio por variação (itens_json) e o que
  // veio depois de publicar — promoção e custo na Base (pos_json).
  await db.query(`ALTER TABLE meli_anuncio_rascunhos ADD COLUMN IF NOT EXISTS itens_json JSONB;`);
  await db.query(`ALTER TABLE meli_anuncio_rascunhos ADD COLUMN IF NOT EXISTS pos_json JSONB;`);
  await db.query(
    `CREATE INDEX IF NOT EXISTS idx_meli_rascunhos_cliente
       ON meli_anuncio_rascunhos (cliente_id, status, updated_at DESC);`
  );
  _schemaPronto = true;
}

function erroHttp(status, codigo, motivo) {
  const err = new Error(motivo);
  err.statusCode = status;
  err.codigo = codigo;
  return err;
}

function texto(v) {
  return v == null ? "" : String(v).trim();
}

function normalizarDados(dados) {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return {};
  // O cliente e a conta vivem nas colunas, não no JSON do formulário.
  const { clienteSlug, clienteContaId, ...resto } = dados;
  return resto;
}

function tituloDe(dados) {
  const t = texto(dados && (dados.family_name || dados.title));
  return t ? t.slice(0, 200) : null;
}

function capaDe(dados) {
  const fotos = Array.isArray(dados && dados.pictures) ? dados.pictures : [];
  const primeira = fotos.find((p) => p && texto(p.source));
  return primeira ? texto(primeira.source) : null;
}

function paraApi(row, { comDados = true } = {}) {
  if (!row) return null;
  const dados = row.dados_json || {};
  const out = {
    id: row.id,
    clienteSlug: row.cliente_slug,
    clienteContaId: row.cliente_conta_id,
    origem: row.origem,
    origemRef: row.origem_ref,
    titulo: row.titulo,
    status: row.status,
    versao: row.versao,
    itemId: row.item_id,
    permalink: row.permalink,
    itens: Array.isArray(row.itens_json) ? row.itens_json : [],
    pos: row.pos_json || null,
    capa: capaDe(dados),
    temErro: !!row.ultimo_erro_json,
    ultimoErro: row.ultimo_erro_json || null,
    criadoEm: row.created_at,
    atualizadoEm: row.updated_at,
    publicadoEm: row.publicado_em,
  };
  if (comDados) out.dados = dados;
  return out;
}

async function criarRascunho({ clienteId, clienteSlug, clienteContaId = null, origem = "zero", origemRef = null, dados, userId = null }) {
  await ensureSchema();
  const o = ORIGENS.has(origem) ? origem : "zero";
  const d = normalizarDados(dados);
  const { rows } = await db.query(
    `INSERT INTO meli_anuncio_rascunhos
       (cliente_id, cliente_slug, cliente_conta_id, origem, origem_ref, titulo, dados_json, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $8)
     RETURNING *`,
    [clienteId, clienteSlug, clienteContaId, o, origemRef, tituloDe(d), JSON.stringify(d), userId]
  );
  return paraApi(rows[0]);
}

async function listarRascunhos({ clienteId, clienteContaId = null, status = STATUS.RASCUNHO, limit = 50 }) {
  await ensureSchema();
  const lim = Math.min(Math.max(Number(limit) || 50, 1), LIMITE_LISTA);
  const params = [clienteId];
  let filtro = "";
  if (status && status !== "todos") {
    params.push(status);
    filtro += ` AND status = $${params.length}`;
  } else {
    filtro += ` AND status <> 'arquivado'`;
  }
  if (clienteContaId) {
    params.push(clienteContaId);
    filtro += ` AND cliente_conta_id = $${params.length}`;
  }
  params.push(lim);
  const { rows } = await db.query(
    `SELECT * FROM meli_anuncio_rascunhos
      WHERE cliente_id = $1${filtro}
      ORDER BY updated_at DESC
      LIMIT $${params.length}`,
    params
  );
  return rows.map((r) => paraApi(r, { comDados: false }));
}

async function lerLinha(id, clienteId) {
  await ensureSchema();
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw erroHttp(400, "ID_INVALIDO", "Rascunho inválido.");
  const { rows } = await db.query(
    `SELECT * FROM meli_anuncio_rascunhos WHERE id = $1 AND cliente_id = $2`,
    [n, clienteId]
  );
  if (!rows.length) throw erroHttp(404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
  return rows[0];
}

async function lerRascunho({ id, clienteId }) {
  return paraApi(await lerLinha(id, clienteId));
}

// Salva o formulário. `versao` é a que o front leu: se outra aba salvou
// depois, devolve 409 com a versão atual em vez de sobrescrever.
async function atualizarRascunho({ id, clienteId, dados, versao, clienteContaId, userId = null }) {
  const atual = await lerLinha(id, clienteId);
  if (atual.status !== STATUS.RASCUNHO) {
    throw erroHttp(409, "RASCUNHO_FECHADO", "Este rascunho já foi publicado ou arquivado.");
  }
  const v = Number(versao);
  if (!Number.isInteger(v)) throw erroHttp(400, "VERSAO_OBRIGATORIA", "Informe a versão do rascunho.");
  const d = normalizarDados(dados);
  const conta = clienteContaId === undefined ? atual.cliente_conta_id : clienteContaId || null;
  const { rows } = await db.query(
    `UPDATE meli_anuncio_rascunhos
        SET dados_json = $1::jsonb, titulo = $2, cliente_conta_id = $3,
            versao = versao + 1, updated_by = $4, updated_at = NOW()
      WHERE id = $5 AND cliente_id = $6 AND status = 'rascunho' AND versao = $7
      RETURNING *`,
    [JSON.stringify(d), tituloDe(d), conta, userId, atual.id, clienteId, v]
  );
  if (!rows.length) {
    const err = erroHttp(409, "CONFLITO_VERSAO", "Este rascunho foi alterado em outra aba. Recarregue para ver a versão mais nova.");
    err.versaoAtual = atual.versao;
    throw err;
  }
  return paraApi(rows[0]);
}

async function arquivarRascunho({ id, clienteId, userId = null }) {
  const atual = await lerLinha(id, clienteId);
  if (atual.status === STATUS.PUBLICADO) {
    throw erroHttp(409, "RASCUNHO_PUBLICADO", "Rascunho já publicado não pode ser descartado.");
  }
  const { rows } = await db.query(
    `UPDATE meli_anuncio_rascunhos
        SET status = 'arquivado', updated_by = $1, updated_at = NOW()
      WHERE id = $2 AND cliente_id = $3
      RETURNING *`,
    [userId, atual.id, clienteId]
  );
  return paraApi(rows[0], { comDados: false });
}

// Trava a publicação: só um pedido por vez sai do status "rascunho". Devolve a
// linha (com dados) se conseguiu, ou lança 409 se já está publicando/publicado.
// Um "publicando" parado há mais de 10 min (servidor caiu no meio) pode ser
// retomado; antes disso, um segundo clique recebe 409.
async function reservarParaPublicar({ id, clienteId }) {
  const atual = await lerLinha(id, clienteId);
  if (atual.status === STATUS.PUBLICADO || atual.status === STATUS.ARQUIVADO) {
    throw erroHttp(409, "RASCUNHO_FECHADO", "Este rascunho já foi publicado ou arquivado.");
  }
  const { rows } = await db.query(
    `UPDATE meli_anuncio_rascunhos
        SET status = 'publicando', updated_at = NOW()
      WHERE id = $1 AND cliente_id = $2
        AND (status = 'rascunho'
             OR (status = 'publicando' AND updated_at < NOW() - INTERVAL '10 minutes'))
      RETURNING *`,
    [atual.id, clienteId]
  );
  if (!rows.length) throw erroHttp(409, "PUBLICACAO_EM_ANDAMENTO", "Este rascunho já está sendo publicado.");
  return rows[0];
}

async function concluirPublicacao({ id, clienteId, itemId, permalink, publicacaoId = null, userId = null, itens = null }) {
  await ensureSchema();
  const { rows } = await db.query(
    `UPDATE meli_anuncio_rascunhos
        SET status = 'publicado', item_id = $1, permalink = $2, publicacao_id = $3,
            ultimo_erro_json = NULL, publicado_em = NOW(), updated_by = $4, updated_at = NOW(),
            itens_json = COALESCE($7::jsonb, itens_json)
      WHERE id = $5 AND cliente_id = $6
      RETURNING *`,
    [itemId, permalink, publicacaoId, userId, id, clienteId, itens ? JSON.stringify(itens) : null]
  );
  return paraApi(rows[0]);
}

// Publicação falhou: volta a ser rascunho editável, guardando o erro. `itens`
// = anúncios da família que JÁ foram criados (não são recriados depois).
async function registrarFalhaPublicacao({ id, clienteId, erro, userId = null, itens = null }) {
  await ensureSchema();
  const { rows } = await db.query(
    `UPDATE meli_anuncio_rascunhos
        SET status = 'rascunho', ultimo_erro_json = $1::jsonb, updated_by = $2, updated_at = NOW(),
            itens_json = COALESCE($5::jsonb, itens_json)
      WHERE id = $3 AND cliente_id = $4
      RETURNING *`,
    [JSON.stringify(erro || {}), userId, id, clienteId, itens && itens.length ? JSON.stringify(itens) : null]
  );
  return paraApi(rows[0]);
}

// Resultado do que roda depois de publicar (promoção, custo na Base).
async function registrarPosPublicacao({ id, clienteId, pos }) {
  await ensureSchema();
  const { rows } = await db.query(
    `UPDATE meli_anuncio_rascunhos
        SET pos_json = $1::jsonb, updated_at = NOW()
      WHERE id = $2 AND cliente_id = $3
      RETURNING *`,
    [JSON.stringify(pos || {}), id, clienteId]
  );
  return paraApi(rows[0]);
}

// -----------------------------------------------------------------------------
// Clonar: item do ML → dados de rascunho
// -----------------------------------------------------------------------------

function normalizarItemId(valor) {
  const bruto = texto(valor).toUpperCase();
  // Aceita "MLB123", "MLB-123" e links do anúncio (…/MLB-123-titulo…).
  const m = bruto.match(/MLB-?(\d{6,})/);
  return m ? `MLB${m[1]}` : null;
}

function urlDaFoto(p) {
  return texto(p && (p.secure_url || p.url || p.source));
}

// Puro: transforma a resposta de GET /items/{id} (+ descrição) nos dados do
// formulário. Não copia SKU, estoque nem preço de promoção.
function itemParaDados(item, descricao) {
  const it = item || {};
  const fotos = (Array.isArray(it.pictures) ? it.pictures : [])
    .map((p) => ({ id: p && p.id, source: urlDaFoto(p) }))
    .filter((p) => p.source);
  const urlPorId = new Map(fotos.map((p) => [String(p.id), p.source]));

  const copiarAtributo = (a) => {
    if (!a || !a.id || ATRIBUTOS_NAO_CLONAVEIS.has(String(a.id))) return null;
    const out = { id: String(a.id) };
    if (a.value_id != null && texto(a.value_id)) out.value_id = String(a.value_id);
    if (a.value_name != null && texto(a.value_name)) out.value_name = texto(a.value_name);
    return out.value_id || out.value_name ? out : null;
  };

  const dados = {
    title: texto(it.title) || undefined,
    family_name: texto(it.family_name) || undefined,
    category_id: texto(it.category_id) || undefined,
    condition: texto(it.condition) || "new",
    listing_type_id: texto(it.listing_type_id) || undefined,
    currency_id: texto(it.currency_id) || "BRL",
    buying_mode: texto(it.buying_mode) || "buy_it_now",
    price: Number(it.price) > 0 ? Number(it.price) : undefined,
    pictures: fotos.map((p) => ({ source: p.source })),
    attributes: (Array.isArray(it.attributes) ? it.attributes : []).map(copiarAtributo).filter(Boolean),
    sale_terms: (Array.isArray(it.sale_terms) ? it.sale_terms : [])
      .map((t) => {
        if (!t || !t.id) return null;
        const out = { id: String(t.id) };
        if (t.value_id != null && texto(t.value_id)) out.value_id = String(t.value_id);
        if (t.value_name != null && texto(t.value_name)) out.value_name = texto(t.value_name);
        return out.value_id || out.value_name ? out : null;
      })
      .filter(Boolean),
    description: texto(descricao) || undefined,
  };

  // Loja oficial: conta de marca é recusada sem official_store_id.
  if (it.official_store_id != null && texto(it.official_store_id)) {
    dados.official_store_id = Number(it.official_store_id) || texto(it.official_store_id);
  }
  // Frete: só o que o vendedor escolhe (modo, frete grátis, retirada). Medidas,
  // logística (Full) e tags o ML define sozinho.
  const envio = it.shipping || {};
  if (texto(envio.mode)) {
    dados.shipping = { mode: texto(envio.mode) };
    if (typeof envio.free_shipping === "boolean") dados.shipping.free_shipping = envio.free_shipping;
    if (typeof envio.local_pick_up === "boolean") dados.shipping.local_pick_up = envio.local_pick_up;
  }

  const variacoes = (Array.isArray(it.variations) ? it.variations : [])
    .map((v) => {
      if (!v) return null;
      const out = {
        attribute_combinations: (Array.isArray(v.attribute_combinations) ? v.attribute_combinations : [])
          .map(copiarAtributo)
          .filter(Boolean),
      };
      if (Number(v.price) > 0) out.price = Number(v.price);
      const fotosVar = (Array.isArray(v.picture_ids) ? v.picture_ids : [])
        .map((pid) => urlPorId.get(String(pid)))
        .filter(Boolean);
      if (fotosVar.length) out.picture_ids = fotosVar;
      return out.attribute_combinations.length ? out : null;
    })
    .filter(Boolean);
  if (variacoes.length) dados.variations = variacoes;

  for (const k of Object.keys(dados)) if (dados[k] === undefined) delete dados[k];
  return dados;
}

async function lerItemParaClonar({ clienteId, mlUserId, itemId }) {
  const id = normalizarItemId(itemId);
  if (!id) throw erroHttp(400, "MLB_INVALIDO", "Informe um código MLB ou o link do anúncio.");

  const resp = await mlFetch(clienteId, `/items/${encodeURIComponent(id)}?include_attributes=all`, { mlUserId });
  if (!resp.ok || !resp.data || !resp.data.id) {
    if (resp.status === 404) throw erroHttp(404, "ANUNCIO_NAO_ENCONTRADO", `Anúncio ${id} não encontrado no Mercado Livre.`);
    throw erroHttp(502, "ML_INDISPONIVEL", "Não foi possível ler o anúncio no Mercado Livre.");
  }

  let descricao = "";
  try {
    const desc = await mlFetch(clienteId, `/items/${encodeURIComponent(id)}/description`, { mlUserId });
    if (desc.ok && desc.data) descricao = desc.data.plain_text || "";
  } catch (_) {
    // Sem descrição o clone continua: é só um campo a mais para preencher.
  }

  const dados = itemParaDados(resp.data, descricao);

  // O item só traz category_id; o nome é o que a tela mostra ("Meias (MLB108791)").
  if (dados.category_id) {
    try {
      const cat = await mlFetch(clienteId, `/categories/${encodeURIComponent(dados.category_id)}`, { mlUserId });
      if (cat.ok && cat.data && cat.data.name) dados.category_name = String(cat.data.name);
    } catch (_) {
      // Sem o nome a tela mostra só o código; o clone continua.
    }
  }

  return { itemId: id, dados };
}

module.exports = {
  ensureSchema,
  STATUS,
  criarRascunho,
  listarRascunhos,
  lerRascunho,
  atualizarRascunho,
  arquivarRascunho,
  reservarParaPublicar,
  concluirPublicacao,
  registrarFalhaPublicacao,
  registrarPosPublicacao,
  lerItemParaClonar,
  itemParaDados,
  normalizarItemId,
  tituloDe,
};
