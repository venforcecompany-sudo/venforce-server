// server/services/clienteImagens/mlFotoService.js
//
// Foto de perfil da conta Mercado Livre — usada como avatar PADRÃO do
// cliente quando ninguém subiu uma imagem própria em Clientes e Contas
// (a imagem manual de `cliente_imagens` sempre vence).
//
// Fonte: `GET /users/me` → `thumbnail.picture_url` (CDN mlstatic). Vendedor
// sem foto no ML vem sem o campo — aí fica a sigla. O campo `logo` vem null
// em todas as contas conectadas (conferido em 30/11/2026), então não é usado.
//
// Guardamos só a URL, por conta ML (`ml_usuario_fotos`, tabela aditiva,
// criada sob demanda). Ninguém chama o ML ao abrir uma tela: a foto é gravada
// no OAuth e no "testar conexão", e revalidada em segundo plano quando a
// leitura encontra uma conta sem registro ou com registro velho (7 dias).

const pool = require("../../config/database");
const { currentGrantSql } = require("../mlGrantIdentity");

const VALIDADE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_POR_RODADA = 15;

let ensurePromise = null;
const DDL = `
  CREATE TABLE IF NOT EXISTS ml_usuario_fotos (
    ml_user_id TEXT PRIMARY KEY,
    cliente_id INTEGER REFERENCES clientes(id) ON DELETE CASCADE,
    picture_url TEXT,
    nickname TEXT,
    verificado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;

function ensureTabela(db = pool) {
  if (db !== pool) return db.query(DDL);
  if (!ensurePromise) {
    ensurePromise = pool.query(DDL).catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

// Só aceita a CDN do ML, sempre em https (a API às vezes devolve http).
function extrairFotoUsuario(me) {
  const bruto = me && me.thumbnail && typeof me.thumbnail === "object" ? me.thumbnail.picture_url : null;
  if (!bruto || typeof bruto !== "string") return null;
  let url;
  try {
    url = new URL(bruto.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!/(^|\.)mlstatic\.com$/i.test(url.hostname)) return null;
  url.protocol = "https:";
  return url.toString();
}

// Grava a partir de um payload de /users/me já obtido (OAuth, testar conexão).
// Grava também "sem foto" (picture_url NULL) — é o que evita reconsultar o ML
// toda hora para quem não tem foto.
async function registrarFotoUsuario(clienteId, me, db = pool) {
  const mlUserId = me && me.id != null ? String(me.id) : null;
  if (!mlUserId) return null;
  await ensureTabela(db);
  const url = extrairFotoUsuario(me);
  const { rows } = await db.query(
    `INSERT INTO ml_usuario_fotos (ml_user_id, cliente_id, picture_url, nickname, verificado_em)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (ml_user_id) DO UPDATE SET
       cliente_id = EXCLUDED.cliente_id,
       picture_url = EXCLUDED.picture_url,
       nickname = EXCLUDED.nickname,
       verificado_em = NOW()
     RETURNING ml_user_id, cliente_id, picture_url`,
    [mlUserId, Number(clienteId) || null, url, me.nickname || null]
  );
  return rows[0];
}

// Uma foto por cliente: entre os grants vigentes do cliente, o primário
// primeiro, depois o mais recente — e só os que têm foto.
async function fotosMlPorCliente(clienteIds, db = pool) {
  const ids = (clienteIds || []).map(Number).filter(Number.isInteger);
  if (!ids.length) return new Map();
  await ensureTabela(db);
  const { rows } = await db.query(
    `SELECT DISTINCT ON (t.cliente_id) t.cliente_id, f.picture_url, f.verificado_em
       FROM ml_tokens t
       JOIN ml_usuario_fotos f ON f.ml_user_id = t.ml_user_id::text
      WHERE t.cliente_id = ANY($1::int[])
        AND ${currentGrantSql("t")}
        AND f.picture_url IS NOT NULL
      ORDER BY t.cliente_id, COALESCE(t.is_primary, false) DESC, t.updated_at DESC NULLS LAST, t.id DESC`,
    [ids]
  );
  return new Map(rows.map((r) => [Number(r.cliente_id), { url: r.picture_url, verificadoEm: r.verificado_em }]));
}

// Grants vigentes desses clientes sem foto registrada ou com registro velho.
async function grantsParaRevalidar(clienteIds, db = pool, agora = Date.now()) {
  const ids = (clienteIds || []).map(Number).filter(Number.isInteger);
  if (!ids.length) return [];
  await ensureTabela(db);
  const { rows } = await db.query(
    `SELECT t.cliente_id, t.ml_user_id::text AS ml_user_id
       FROM ml_tokens t
       LEFT JOIN ml_usuario_fotos f ON f.ml_user_id = t.ml_user_id::text
      WHERE t.cliente_id = ANY($1::int[])
        AND ${currentGrantSql("t")}
        AND COALESCE(t.token_status, 'valid') <> 'invalid'
        AND (f.ml_user_id IS NULL OR f.verificado_em < $2)
      ORDER BY f.verificado_em ASC NULLS FIRST
      LIMIT $3`,
    [ids, new Date(agora - VALIDADE_MS), MAX_POR_RODADA]
  );
  return rows;
}

// Revalida em segundo plano, uma rodada por vez no processo. Nunca lança:
// é só avatar — falha de token ou do ML fica no log e a sigla segue.
let rodadaAtual = null;
function revalidarEmSegundoPlano(clienteIds, deps = {}) {
  if (rodadaAtual) return rodadaAtual;
  const db = deps.db || pool;
  const mlFetch = deps.mlFetch || require("../../utils/mlClient").mlFetch;
  rodadaAtual = (async () => {
    const pendentes = await grantsParaRevalidar(clienteIds, db);
    for (const g of pendentes) {
      try {
        const r = await mlFetch(g.cliente_id, "/users/me", { mlUserId: g.ml_user_id });
        if (r && r.ok && r.data && String(r.data.id) === String(g.ml_user_id)) {
          await registrarFotoUsuario(g.cliente_id, r.data, db);
        }
      } catch (err) {
        console.error(JSON.stringify({ event: "ml_foto_revalidar_falhou", cliente_id: g.cliente_id, ml_user_id: g.ml_user_id, error: err.message }));
      }
    }
  })()
    .catch((err) => console.error(JSON.stringify({ event: "ml_foto_revalidar_falhou", error: err.message })))
    .finally(() => {
      rodadaAtual = null;
    });
  return rodadaAtual;
}

module.exports = {
  VALIDADE_MS,
  ensureTabela,
  extrairFotoUsuario,
  registrarFotoUsuario,
  fotosMlPorCliente,
  grantsParaRevalidar,
  revalidarEmSegundoPlano,
};
