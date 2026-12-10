// server/tests/meliAnunciosDataCriacao.test.js
//
// Coluna "Criado em" da lista de Anúncios ML: `ml_date_created` (date_created
// do /items) persistido em meli_anuncios.
//
// Cobre:
//  1. ensureSchema adiciona a coluna (ADD COLUMN IF NOT EXISTS, nullable);
//  2. mapearItem() lê date_created como ISO; ausente/inválido vira null;
//  3. upsertAnuncios() grava a coluna e, no conflito, nunca apaga uma data já
//     gravada com null (COALESCE).

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";

const assert = require("assert");

const pool = require("../config/database");
const meliSyncService = require("../services/meliAnuncios/meliSyncService");
const meliAnunciosService = require("../services/meliAnuncios/meliAnunciosService");

function itemBase(overrides = {}) {
  return { id: "MLB123", title: "Produto", status: "active", price: 100, attributes: [], pictures: [], ...overrides };
}

async function run() {
  const sqls = [];
  const inserts = [];
  const originalQuery = pool.query;
  pool.query = async (sql, params = []) => {
    const q = String(sql).replace(/\s+/g, " ").trim();
    sqls.push(q);
    if (q.startsWith("INSERT INTO meli_anuncios")) inserts.push({ q, params });
    return { rows: [] };
  };

  try {
    // 1 + 3. schema e upsert
    const registro = meliSyncService.mapearItem(
      itemBase({ date_created: "2024-03-15T10:20:30.000-04:00" }), 1, "cliente-a"
    );
    // 2. ISO normalizado (UTC).
    assert.strictEqual(registro.ml_date_created, "2024-03-15T14:20:30.000Z");
    assert.strictEqual(meliSyncService.mapearItem(itemBase(), 1, "c").ml_date_created, null);
    assert.strictEqual(meliSyncService.mapearItem(itemBase({ date_created: "xpto" }), 1, "c").ml_date_created, null);
    console.log("  ✓ mapearItem() lê date_created como ISO; ausente/inválido = null");

    await meliAnunciosService.upsertAnuncios([registro]);
    assert.ok(
      sqls.some((q) => q.includes("ALTER TABLE meli_anuncios ADD COLUMN IF NOT EXISTS ml_date_created TIMESTAMPTZ")),
      "ensureSchema precisa criar ml_date_created"
    );
    console.log("  ✓ ensureSchema: ADD COLUMN IF NOT EXISTS ml_date_created TIMESTAMPTZ");

    assert.strictEqual(inserts.length, 1);
    const { q, params } = inserts[0];
    const colunas = q.match(/INSERT INTO meli_anuncios \(([^)]+)\)/)[1].split(",").map((c) => c.trim());
    const idx = colunas.indexOf("ml_date_created");
    assert.ok(idx >= 0, "coluna no INSERT");
    assert.strictEqual(params[idx], "2024-03-15T14:20:30.000Z", "param na posição da coluna");
    assert.strictEqual(params.length, 34);
    assert.ok(
      q.includes("ml_date_created = COALESCE(EXCLUDED.ml_date_created, meli_anuncios.ml_date_created)"),
      "conflito nunca apaga a data com null"
    );
    console.log("  ✓ upsertAnuncios(): grava ml_date_created; COALESCE no conflito");
  } finally {
    pool.query = originalQuery;
  }

  console.log("meliAnunciosDataCriacao.test.js passed");
}

run().catch((err) => { console.error(err); process.exitCode = 1; });
