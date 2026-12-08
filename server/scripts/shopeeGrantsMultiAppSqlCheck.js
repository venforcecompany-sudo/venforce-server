#!/usr/bin/env node
// server/scripts/shopeeGrantsMultiAppSqlCheck.js
// Prova, em PostgreSQL real em memória (PGlite), a coexistência dos grants
// Shopee por app (marketing × erp) na MESMA loja/Conta:
//   - autorizar/reautorizar/renovar o ERP nunca toca a linha Marketing;
//   - cada app tem tokens próprios (AAD com o app: um não decifra o outro);
//   - isolamento entre Contas continua valendo por app;
//   - seleção do refresh e leitura do token do coletor são por app.
// Nunca lê DATABASE_URL nem server/.env. Tokens e chaves são FALSOS.
//
//   NODE_PATH=<pasta com @electric-sql/pglite>/node_modules node scripts/shopeeGrantsMultiAppSqlCheck.js
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

let PGlite;
try {
  ({ PGlite } = require("@electric-sql/pglite"));
} catch {
  console.error("Instale antes (sem salvar no package.json): npm install --no-save @electric-sql/pglite");
  process.exit(2);
}
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://127.0.0.1:1/nunca-usado";
const grantsSvc = require("../services/shopee/shopeeGrantService");
const { decifrar } = require("../services/shopee/shopeeTokenCrypto");
const { criarTokenProvider } = require("../services/shopee/fechamento/shopeeShopToken");

const MIGRATION = ["20261029_shopee_grants.sql", "20261106_shopee_grants_refresh.sql"]
  .map((f) => fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", f), "utf8"))
  .join("\n");
const CHAVE = crypto.randomBytes(32);
const noop = async () => {};
const cfg = (app) => ({ app, chaveCifra: CHAVE, ambiente: "live", transport: "gateway" });

let n = 0;
function ok(label) {
  n += 1;
  console.log(`  ✓ ${label}`);
}
async function rejeita(promise, code, label) {
  try {
    await promise;
  } catch (e) {
    assert.strictEqual(e.code, code, `${label}: esperado ${code}, veio ${e.code} (${e.message})`);
    ok(label);
    return;
  }
  assert.fail(`${label}: deveria rejeitar`);
}

(async () => {
  const pg = new PGlite();
  const db = { query: (sql, params) => pg.query(sql, params) };
  const opts = { db, ensureSchema: noop };

  await pg.exec(`
    CREATE TABLE clientes (id SERIAL PRIMARY KEY, nome TEXT, ativo BOOLEAN NOT NULL DEFAULT true);
    CREATE TABLE cliente_contas (
      id SERIAL PRIMARY KEY,
      cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
      marketplace TEXT NOT NULL, nome TEXT NOT NULL,
      external_account_id TEXT, ativo BOOLEAN NOT NULL DEFAULT true,
      updated_at TIMESTAMP DEFAULT NOW()
    );
    INSERT INTO clientes (id, nome, ativo) VALUES (1, 'A', true), (2, 'B', true);
    INSERT INTO cliente_contas (id, cliente_id, marketplace, nome, ativo) VALUES
      (10, 1, 'shopee', 'loja-a', true),
      (11, 2, 'shopee', 'loja-b', true);
  `);
  await pg.exec(MIGRATION);

  const linha = async (conta, app) =>
    (await pg.query("SELECT * FROM shopee_grants WHERE cliente_conta_id = $1 AND app = $2", [conta, app])).rows[0];
  const salvar = (conta, app, shopId, sufixo) =>
    grantsSvc.salvarGrantLive({ clienteContaId: conta, app, shopId, accessToken: `ACC-${app}-${sufixo}`, refreshToken: `REF-${app}-${sufixo}`, expireIn: 14400, chaveCifra: CHAVE }, opts);

  // 1. Marketing existente
  await salvar(10, "marketing", 555, "1");
  const mkt0 = await linha(10, "marketing");
  ok("grant Marketing gravado (pré-existente)");

  // 2. ERP da mesma loja, na mesma Conta: linha nova, Marketing intocado
  const erp = await salvar(10, "erp", 555, "1");
  assert.strictEqual(erp.reautorizacao, false);
  const mkt1 = await linha(10, "marketing");
  assert.deepStrictEqual(mkt1, mkt0, "linha Marketing idêntica após autorizar o ERP");
  ok("ERP autorizado na mesma loja sem tocar a linha Marketing");
  const total = (await pg.query("SELECT app FROM shopee_grants WHERE cliente_conta_id = 10 ORDER BY app")).rows.map((r) => r.app);
  assert.deepStrictEqual(total, ["erp", "marketing"]);
  ok("um grant por app na Conta (erp + marketing)");

  // 3. Tokens não se misturam: AAD inclui o app
  const e = await linha(10, "erp");
  assert.strictEqual(decifrar(e.access_token_enc, { ambiente: "live", app: "erp", shopId: 555, tipo: "access" }, CHAVE), "ACC-erp-1");
  assert.throws(() => decifrar(e.access_token_enc, { ambiente: "live", app: "marketing", shopId: 555, tipo: "access" }, CHAVE));
  assert.throws(() => decifrar(mkt0.refresh_token_enc, { ambiente: "live", app: "erp", shopId: 555, tipo: "refresh" }, CHAVE));
  ok("token ERP não decifra como Marketing (e vice-versa)");

  // 4. Isolamento entre Contas, por app
  await rejeita(salvar(10, "erp", 777, "x"), "SHOPEE_ACCOUNT_MISMATCH", "ERP de OUTRA loja na Conta 10 recusado");
  await rejeita(salvar(11, "erp", 555, "x"), "SHOP_EM_OUTRA_CONTA", "loja 555 no ERP de outra Conta recusada");
  assert.deepStrictEqual(await linha(10, "marketing"), mkt0);
  ok("recusas do ERP não alteram o Marketing");

  // 5. Reautorizar o ERP atualiza só o ERP
  const re = await salvar(10, "erp", 555, "2");
  assert.strictEqual(re.reautorizacao, true);
  assert.strictEqual(decifrar((await linha(10, "erp")).access_token_enc, { ambiente: "live", app: "erp", shopId: 555, tipo: "access" }, CHAVE), "ACC-erp-2");
  assert.deepStrictEqual(await linha(10, "marketing"), mkt0);
  ok("reautorização ERP atualiza só o ERP");

  // 6. Refresh por app
  await rejeita(
    grantsSvc.refreshGrantLive({ clienteContaId: 10, app: "erp" }, { config: cfg("marketing"), refresh: async () => assert.fail("não chama"), db, ensureSchema: noop }),
    "APP_DIVERGENTE",
    "config Marketing não renova grant ERP"
  );
  let refreshRecebido = null;
  const r = await grantsSvc.refreshGrantLive(
    { clienteContaId: 10, app: "erp" },
    {
      config: cfg("erp"),
      refresh: async (config, { refreshToken, shopId }) => {
        refreshRecebido = { app: config.app, refreshToken, shopId };
        const out = { expireIn: 14400, shopeeRequestId: "rq" };
        Object.defineProperty(out, "accessToken", { value: "ACC-erp-3", enumerable: false });
        Object.defineProperty(out, "refreshToken", { value: "REF-erp-3", enumerable: false });
        return out;
      },
      db,
      ensureSchema: noop,
    }
  );
  assert.deepStrictEqual(refreshRecebido, { app: "erp", refreshToken: "REF-erp-2", shopId: 555 });
  assert.strictEqual(r.clienteContaId, 10);
  assert.deepStrictEqual(await linha(10, "marketing"), mkt0);
  ok("refresh ERP usa o refresh_token ERP e não toca o Marketing");

  // 7. Seleção do worker por app
  await pg.query("UPDATE shopee_grants SET access_token_expires_at = NOW() + INTERVAL '5 minutes' WHERE cliente_conta_id = 10");
  const paraErp = await grantsSvc.listarGrantsParaRefresh({ app: "erp" }, opts);
  const paraMkt = await grantsSvc.listarGrantsParaRefresh({ app: "marketing" }, opts);
  assert.strictEqual(paraErp.length, 1);
  assert.strictEqual(paraMkt.length, 1);
  assert.notStrictEqual(paraErp[0].grantId, paraMkt[0].grantId);
  ok("worker seleciona grants por app (um ERP, um Marketing, linhas distintas)");

  // 8. Lista da tela: estado de cada app
  const contas = await grantsSvc.listarContasShopee({ app: "erp" }, opts);
  const c10 = contas.find((c) => c.clienteContaId === 10);
  assert.deepStrictEqual(Object.keys(c10.grants).sort(), ["erp", "marketing"]);
  assert.strictEqual(c10.grant, c10.grants.erp);
  const c11 = contas.find((c) => c.clienteContaId === 11);
  assert.deepStrictEqual([c11.grant, c11.grants], [null, {}]);
  const contasMkt = await grantsSvc.listarContasShopee({}, opts);
  assert.strictEqual(contasMkt.find((c) => c.clienteContaId === 10).grant.status, "active");
  ok("lista de contas traz Marketing e ERP separados; `grant` = app pedido (padrão marketing)");

  // 9. Coletor financeiro: lê só o grant do app pedido
  await pg.query("UPDATE shopee_grants SET access_token_expires_at = NOW() + INTERVAL '2 hours'");
  const tErp = await criarTokenProvider(10, { app: "erp", chaveCifra: CHAVE, db })();
  const tMkt = await criarTokenProvider(10, { app: "marketing", chaveCifra: CHAVE, db })();
  assert.deepStrictEqual([tErp.accessToken, tErp.app, tErp.shopId], ["ACC-erp-3", "erp", 555]);
  assert.deepStrictEqual([tMkt.accessToken, tMkt.app], ["ACC-marketing-1", "marketing"]);
  await rejeita(criarTokenProvider(11, { app: "erp", chaveCifra: CHAVE, db })(), "SHOPEE_API_TOKEN_INVALIDO", "Conta sem grant ERP não cai no Marketing");
  ok("token provider do coletor devolve o token do app pedido");

  console.log(`\n✓ shopeeGrantsMultiAppSqlCheck: ${n} verificações`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
