// server/tests/centralVendasP7Aplicar.postgres.test.js
//
// P7 contra PostgreSQL REAL e LOCAL: o SQL de conferência do reuso e da
// paridade C1 roda sobre imports gravados pelo repositório (enxuta + reuso de
// verdade), a migration só é aplicada com tudo satisfeito, é idempotente e
// nunca toca dado existente.
//
//   CENTRAL_VENDAS_PG_TEST_DATABASE_URL=postgres://vf@127.0.0.1:57661/postgres \
//     node tests/centralVendasP7Aplicar.postgres.test.js
const assert = require("assert");
const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");
const { Client } = require("pg");

const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function orders(ate) {
  return Array.from({ length: ate }, (_, k) => {
    const i = k + 1;
    return {
      id: `7100${i}`, date_created: `2026-11-0${i}T10:00:00.000-03:00`, status: "paid", tags: [],
      payments: [{ id: `P${i}`, transaction_amount_refunded: 0 }], shipping: { id: `S${i}`, logistic_type: "cross_docking" },
      order_items: [{ item: { id: "MLB101", seller_sku: "SKU", title: "Produto" }, quantity: 1, unit_price: 100 + i, sale_fee: 12 }],
    };
  });
}

async function filho(url) {
  process.env.DATABASE_URL = url;
  process.env.CENTRAL_VENDAS_SYNC_PERSISTENCIA_ENXUTA = "true";
  process.env.CENTRAL_VENDAS_SYNC_REUSO_PEDIDOS = "true";
  process.env.CENTRAL_VENDAS_SYNC_REUSO_CONTAS = "5,6";
  const pool = require("../config/database");
  const repo = require("../services/centralVendas/centralVendasRepository");
  const { buildMotorFromOrders, buildCostMap, coverageParaCompetencia } = require("../services/centralVendas/centralVendasSyncService");
  const { buildResumoCentralVendas } = require("../services/centralVendas/centralVendasImportService");
  const p7 = require("../scripts/central-vendas-p7-aplicar");
  const helper = fs.readFileSync(path.join(__dirname, "helpers", "centralVendasRetencaoPostgres.js"), "utf8");
  await pool.query(helper.split("const FIXTURES = `")[1].split("`;")[0]);
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "sql", "central_vendas_schema.sql"), "utf8"));
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", "20261111_central_vendas_import_pedidos.sql"), "utf8"));

  const cliente = { id: 1, slug: "loja", nome: "Loja" };
  const costMap = buildCostMap([{ produto_id: "MLB101", custo_produto: 10, imposto_percentual: 6 }]);
  async function noite(contaId, ate) {
    const os = orders(ate);
    const motor = buildMotorFromOrders({ orders: os, costMap, freteMap: new Map(os.map((o) => [o.shipping.id, { valor: 9.9, status: "real", receitaComprador: 0 }])), clienteSlug: "loja", competencia: "2026-11" });
    const dateTo = `2026-11-0${ate}`;
    const { rows: [run] } = await pool.query(`INSERT INTO central_vendas_sync_runs (cliente_id, cliente_slug, cliente_conta_id, marketplace, date_from, date_to, status)
       VALUES (1, 'loja', $1, 'meli', '2026-11-01', $2, 'completed') RETURNING id`, [contaId, dateTo]);
    const resumo = { ...buildResumoCentralVendas(motor), syncRunId: Number(run.id) };
    const { coverageFrom, coverageTo } = coverageParaCompetencia("2026-11", "2026-11-01", dateTo);
    await repo.persistCentralVendasImport({ cliente, marketplace: "meli", competencia: "2026-11", fonte: "orders_api", motorPayload: { ...motor, resumo }, resumo,
      clienteContaId: contaId, syncRunId: Number(run.id), publicationStatus: "candidate", coverageDateFrom: coverageFrom, coverageDateTo: coverageTo });
    await repo.promoverCandidatesDoRun(Number(run.id));
  }
  const out = {};
  // conta 5: duas noites (reuso); conta 6: uma noite só (sem vínculos ainda)
  await noite(5, 3); await noite(5, 4); await noite(6, 3);
  out.reuso = await p7.conferirReuso(pool, [5, 6]);
  out.antes = await p7.estadoTabelas(pool);
  await pool.end();
  // main usa o próprio pool: rodar em processos com módulos limpos não é preciso — reabre via require cache limpo
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}config${path.sep}database`)) delete require.cache[k];
  const silencio = console.log; const logs = []; console.log = (m) => logs.push(m);
  out.semReusoNa6 = await require("../scripts/central-vendas-p7-aplicar").main([], { BACKUP_CONFIRMADO: "sim" }, { contas: [5, 6] });
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}config${path.sep}database`)) delete require.cache[k];
  out.semBackup = await require("../scripts/central-vendas-p7-aplicar").main([], {}, { contas: [5] });
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}config${path.sep}database`)) delete require.cache[k];
  out.aplica = await require("../scripts/central-vendas-p7-aplicar").main([], { BACKUP_CONFIRMADO: "sim" }, { contas: [5] });
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}config${path.sep}database`)) delete require.cache[k];
  out.reaplica = await require("../scripts/central-vendas-p7-aplicar").main([], { BACKUP_CONFIRMADO: "sim" }, { contas: [5] });
  console.log = silencio;
  out.ultimo = JSON.parse(logs[logs.length - 1]);
  process.stdout.write(`@@R@@${JSON.stringify(out)}\n`);
}

async function pai() {
  const baseUrl = process.env.CENTRAL_VENDAS_PG_TEST_DATABASE_URL;
  if (!baseUrl) { console.log("centralVendasP7Aplicar.postgres.test.js: PULADO (defina CENTRAL_VENDAS_PG_TEST_DATABASE_URL)"); return; }
  if (!LOCAL.has(new URL(baseUrl).hostname)) throw new Error("LOCAL_DATABASE_REQUIRED");
  const adm = new Client({ connectionString: baseUrl });
  await adm.connect();
  const nome = `cv_p7_${process.pid}`;
  let checks = 0;
  const ok = (l, c) => { assert.ok(c, `FALHOU: ${l}`); checks += 1; console.log(`  ✓ ${l}`); };
  try {
    await adm.query(`DROP DATABASE IF EXISTS ${nome}`);
    await adm.query(`CREATE DATABASE ${nome}`);
    const url = new URL(baseUrl); url.pathname = `/${nome}`; url.searchParams.set("sslmode", "disable");
    const r = spawnSync(process.execPath, [__filename, "--filho", url.toString()], { encoding: "utf8", env: { ...process.env } });
    const linha = (r.stdout || "").split("\n").find((l) => l.startsWith("@@R@@"));
    if (!linha) { console.error(r.stdout, r.stderr); throw new Error("filho falhou"); }
    const o = JSON.parse(linha.slice(5));
    ok("conta com 2 noites: reuso (vínculos > 0) e C1 exato", o.reuso[5].reuso === true && o.reuso[5].c1 === true && o.reuso[5].vinculos === 3 && o.reuso[5].lidos === 4);
    ok("conta com 1 noite: reuso NÃO comprovado", o.reuso[6].reuso === false);
    ok("tabelas novas ausentes antes", Object.values(o.antes).every((e) => e.existe === false));
    ok("uma conta sem reuso ⇒ não aplica (código 2)", o.semReusoNa6 === 2);
    ok("sem backup confirmado ⇒ não aplica (código 2)", o.semBackup === 2);
    ok("tudo satisfeito ⇒ aplica (código 0), tabelas existem e vazias", o.aplica === 0);
    ok("reexecução: já existe e vazia ⇒ código 0 sem reaplicar", o.reaplica === 0 && o.ultimo.jaExistia === true && o.ultimo.aplicada === true);
  } finally {
    await adm.query(`DROP DATABASE IF EXISTS ${nome}`).catch(() => {});
    await adm.end();
  }
  console.log(`centralVendasP7Aplicar.postgres.test.js: ${checks} verificacoes OK`);
}

if (process.argv[2] === "--filho") filho(process.argv[3]).catch((e) => { console.error(e); process.exit(1); });
else pai().catch((e) => { console.error(e); process.exit(1); });
