// Contrato do schema da recorrência Shopee por inspeção do SQL versionado
// (não há Postgres real nesta suíte). Trava as guardas de unicidade e a
// ausência de dados sensíveis.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const { MIGRATIONS_INVENTARIO, MIGRATIONS_AUTO, migrationsDir } = require("../services/schema/schemaEnsure");
const {
  ensureShopeeFlashSaleRecorrenciaSchema,
  SHOPEE_FLASH_SALE_RECORRENCIA_MIGRATION,
} = require("../services/schema/schemaEnsure");

const ARQUIVO = "20261208_shopee_flash_sale_recorrencia.sql";

test("migration da recorrência existe, está no inventário auto e tem runner exportado", () => {
  assert.equal(SHOPEE_FLASH_SALE_RECORRENCIA_MIGRATION, ARQUIVO);
  assert.ok(fs.existsSync(path.join(migrationsDir, ARQUIVO)));
  const item = MIGRATIONS_INVENTARIO.find((m) => m.arquivo === ARQUIVO);
  assert.ok(item);
  assert.equal(item.auto, true);
  assert.match(item.runner, /ensureShopeeFlashSaleRecorrenciaSchema/);
  assert.ok(MIGRATIONS_AUTO.includes(ARQUIVO));
  assert.equal(typeof ensureShopeeFlashSaleRecorrenciaSchema, "function");
});

test("migration cria as quatro tabelas e não altera tabela existente", () => {
  const sql = fs.readFileSync(path.join(migrationsDir, ARQUIVO), "utf8");
  for (const tabela of [
    "shopee_flash_sale_recorrencias",
    "shopee_flash_sale_recorrencia_snapshots",
    "shopee_flash_sale_recorrencia_execucoes",
    "shopee_flash_sale_recorrencia_eventos",
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${tabela}`));
  }
  assert.ok(!/ALTER TABLE (?!shopee_flash_sale_recorrencias)/.test(sql));
  assert.ok(!/^\s*DROP\s+TABLE/im.test(sql));
});

test("guardas de unicidade: conta, loja, recorrencia+dia de execução e loja+dia com oferta", () => {
  const sql = fs.readFileSync(path.join(migrationsDir, ARQUIVO), "utf8");
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_conta\s+ON shopee_flash_sale_recorrencias \(cliente_conta_id\)/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_shop\s+ON shopee_flash_sale_recorrencias \(shop_id\)/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_exec_run_day\s+ON shopee_flash_sale_recorrencia_execucoes \(recorrencia_id, dia_execucao\)/);
  const parcial = sql.slice(sql.indexOf("CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_exec_shop_day"));
  assert.ok(parcial.includes("(shop_id, dia)"));
  assert.ok(parcial.includes("WHERE dia IS NOT NULL"));
  for (const status of ["pendente", "criando", "criada", "parcial", "sem_itens", "itens_pendentes", "incerta", "reconciliada"]) {
    assert.ok(parcial.includes(`'${status}'`), `status ${status} na guarda de loja/dia`);
  }
  assert.ok(!parcial.includes("'pulada'"));
  assert.ok(!parcial.includes("'falhou'"));
});

test("server/index.js monta as rotas e o boot garante schema + worker (flag decide)", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.match(src, /const shopeeFlashSaleRecorrenciaRoutes = require\("\.\/routes\/shopeeFlashSaleRecorrenciaRoutes"\)/);
  assert.match(src, /app\.use\("\/shopee\/live\/flash-sale", shopeeFlashSaleRecorrenciaRoutes\)/);
  assert.match(src, /ensureShopeeFlashSaleRecorrenciaSchema/);
  assert.match(src, /shopeeFlashSaleRecorrenciaWorker"\)\.shopeeFlashSaleRecorrenciaWorker\.iniciar\(\)/);
  assert.match(src, /shopeeFlashSaleRecorrenciaWorker"\)\.shopeeFlashSaleRecorrenciaWorker\.parar\(\)/);
});

test("execuções cobrem todos os estados usados pelo service e nenhum token é gravado", () => {
  const sql = fs.readFileSync(path.join(migrationsDir, ARQUIVO), "utf8");
  for (const status of ["pendente", "criando", "criada", "parcial", "sem_itens", "itens_pendentes", "incerta", "reconciliada", "falhou", "pulada"]) {
    assert.ok(sql.includes(`'${status}'`), `status ${status}`);
  }
  for (const proibido of ["access_token", "refresh_token", "partner_key", "sign"]) {
    assert.ok(!new RegExp(proibido, "i").test(sql), `não pode conter ${proibido}`);
  }
  assert.match(sql, /ofertas_antes_json/);
  assert.match(sql, /dia_execucao/);
  assert.match(sql, /tentativas_itens/);
  assert.match(sql, /reconciliando_desde/);
});
