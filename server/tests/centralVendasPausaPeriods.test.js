// server/tests/centralVendasPausaPeriods.test.js
// O 429 do /monthly/periods (Full noturno) registra SÓ a pausa do periods: a coleta
// de Discounts/Billing e o Sentinel (Billing por pedido, outro endpoint) seguem.
// O Full respeita as duas pausas.
process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/teste-sem-banco";
const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../services/centralVendas/centralVendasComposicaoColeta");
const { defaultDeps } = require("../services/centralVendas/centralVendasNoturnoService");

function bancoFalso(inicial = {}) {
  const linhas = { ...inicial };
  return {
    linhas,
    async query(sql, params) {
      if (/^SELECT pausado_ate/.test(sql)) return { rows: linhas[params[0]] ? [{ pausado_ate: linhas[params[0]] }] : [] };
      if (/^\s*INSERT INTO sentinel_conciliacao_controle/.test(sql)) { linhas[params[0]] = params[1]; linhas[`${params[0]}:motivo`] = params[2]; return { rows: [] }; }
      throw new Error(`sql inesperado: ${sql.slice(0, 40)}`);
    },
  };
}

const AGORA = Date.parse("2026-12-02T06:00:00Z");

test("429 do Full grava billing_periods_429, nunca billing_429", async () => {
  const db = bancoFalso();
  await defaultDeps().registrarPausaBilling(db, { ateMs: AGORA + 1800000, agoraMs: AGORA });
  assert.ok(db.linhas.billing_periods_429);
  assert.equal(db.linhas.billing_429, undefined);
  assert.match(db.linhas["billing_periods_429:motivo"], /full_noturno/);
  assert.equal(await c.lerPausa(db), null, "a coleta (billing_429) não vê pausa");
});

test("Full respeita as duas pausas (a maior vence)", async () => {
  const a = new Date(AGORA + 600000).toISOString();
  const b = new Date(AGORA + 1200000).toISOString();
  assert.equal(await defaultDeps().lerPausaBilling(bancoFalso({ billing_429: a })), Date.parse(a));
  assert.equal(await defaultDeps().lerPausaBilling(bancoFalso({ billing_periods_429: b })), Date.parse(b));
  assert.equal(await defaultDeps().lerPausaBilling(bancoFalso({ billing_429: a, billing_periods_429: b })), Date.parse(b));
  assert.equal(await defaultDeps().lerPausaBilling(bancoFalso()), null);
});

test("coleta segue registrando billing_429 (padrão inalterado)", async () => {
  const db = bancoFalso();
  await c.registrarPausa(db, { ateMs: AGORA + 1800000, agoraMs: AGORA });
  assert.ok(db.linhas.billing_429);
  assert.equal(db.linhas.billing_periods_429, undefined);
});
