// server/tests/centralVendasComposicaoColeta.postgres.test.js
//
// Leituras de banco da coleta de Discounts/Billing (E8) contra PostgreSQL REAL e
// LOCAL (nenhuma chamada ao ML):
//
//   CENTRAL_VENDAS_PG_TEST_DATABASE_URL=postgres://vf@127.0.0.1:57661/postgres \
//     node tests/centralVendasComposicaoColeta.postgres.test.js
//
// Modos: sem a tabela de vínculos / com vínculos (migration 20261111) e com as
// tabelas do Sentinel (migrations 20261023 + 20261119):
//   · carry-over só do import PUBLICADO mais recente da MESMA conta (nunca de
//     outra conta com o mesmo pedido_id, nunca de candidate);
//   · descontos do Sentinel só da mesma conta; tabela ausente ⇒ vazio (sem erro);
//   · pausa de 429 lida e registrada na tabela de controle compartilhada.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { Client } = require("pg");

const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const MIG = (n) => fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", n), "utf8");

async function filho(url, modo) {
  process.env.DATABASE_URL = url;
  const pool = require("../config/database");
  const repo = require("../services/centralVendas/centralVendasRepository");
  const c = require("../services/centralVendas/centralVendasComposicaoColeta");
  const helper = fs.readFileSync(path.join(__dirname, "helpers", "centralVendasRetencaoPostgres.js"), "utf8");
  await pool.query(helper.split("const FIXTURES = `")[1].split("`;")[0]);
  await pool.query("ALTER TABLE cliente_contas ADD COLUMN marketplace text, ADD COLUMN external_account_id text");
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "sql", "central_vendas_schema.sql"), "utf8"));
  if (modo !== "sem_vinculos") await pool.query(MIG("20261111_central_vendas_import_pedidos.sql"));
  const out = {};
  out.sentinelAusente = Object.fromEntries(await c.lerDescontosDoSentinel(pool, { clienteContaId: 5, pedidoIds: ["500001"] }));
  out.pausaAusente = await c.coletarEvidencias({ db: pool, clienteId: 1, clienteContaId: 5, sellerId: "9001", orders: [], competencias: [] }).then((r) => r.estat.erro || null);

  const cliente = { id: 1, slug: "loja", nome: "Loja" };
  const hoje = new Date().toISOString().slice(0, 10);
  const comp = hoje.slice(0, 7);
  const reg = (h) => ({ v: 1, h, b: { order_id: "500001", sale_fee: { gross: 6.62, net: 5.47, rebate: 1.15, discount: 0 } }, be: "2026-11-30T00:00:00Z", d: { details: [] }, de: "2026-11-30T00:00:00Z", od: "discounts_api" });
  async function gravar(conta, h, publicar = true) {
    const motor = {
      pedidos: [
        { pedidoId: "500001", dataPedido: hoje, status: "paid", confianca: "confiavel", quantidadeItens: 1, faturamento: 50, lucroContribuicao: 10, resultado: 10, pendencias: [], composicaoEvidencia: reg(h) },
        { pedidoId: "500002", dataPedido: hoje, status: "paid", confianca: "confiavel", quantidadeItens: 1, faturamento: 30, lucroContribuicao: 3, resultado: 3, pendencias: [] },
      ],
      itens: [], componentes: [],
    };
    const { rows: [run] } = await pool.query(`INSERT INTO central_vendas_sync_runs (cliente_id, cliente_slug, cliente_conta_id, marketplace, date_from, date_to, status)
      VALUES (1, 'loja', $1, 'meli', $2, $2, 'completed') RETURNING id`, [conta, hoje]);
    await repo.persistCentralVendasImport({ cliente, marketplace: "meli", competencia: comp, fonte: "orders_api", motorPayload: { ...motor, resumo: {} }, resumo: {},
      clienteContaId: conta, syncRunId: Number(run.id), publicationStatus: "candidate", coverageDateFrom: hoje, coverageDateTo: hoje });
    if (publicar) await repo.promoverCandidatesDoRun(Number(run.id));
  }
  await gravar(5, "antigo");
  await gravar(5, "vigente");
  await gravar(6, "outra_conta");
  await gravar(5, "candidate", false);
  out.anteriores = Object.fromEntries(await c.lerEvidenciasAnteriores(pool, { clienteContaId: 5, competencias: [comp], pedidoIds: ["500001", "500002", "999"] }));
  out.anterioresOutraComp = (await c.lerEvidenciasAnteriores(pool, { clienteContaId: 5, competencias: ["2001-01"], pedidoIds: ["500001"] })).size;

  if (modo === "com_sentinel") {
    await pool.query(MIG("20261023_sentinel_pedidos.sql"));
    await pool.query(MIG("20261119_sentinel_conciliacao_comissao.sql"));
    for (const [conta, pid] of [[5, 500001], [6, 500001]]) {
      await pool.query(`INSERT INTO sentinel_pedidos (cliente_id, cliente_conta_id, pedido_id, competencia, estado_margem)
        SELECT cliente_id, id, $2, '2026-11', 'confirmada' FROM cliente_contas WHERE id = $1`, [conta, String(pid)]);
      await pool.query(`INSERT INTO sentinel_conciliacao_comissao (cliente_conta_id, pedido_id, estado, contrato_versao, evidencia_versao, status_coleta, observado_em, descontos_min, descontos_consultado_em)
        VALUES ($1, $2, 'NAO_CONCILIADO', 1, 1, 'concluida', now(), $3::jsonb, now())`, [conta, pid, JSON.stringify({ details: [{ type: "discount", conta }] })]);
    }
    out.sentinel = Object.fromEntries([...(await c.lerDescontosDoSentinel(pool, { clienteContaId: 5, pedidoIds: ["500001", "500002"] }))].map(([k, v]) => [k, v.descontos]));
    // 429: registra a pausa (nunca encurta); coleta seguinte respeita sem chamar o ML.
    let chamadas = 0;
    const order = { id: 500009, status: "paid", date_closed: "2026-01-01T00:00:00Z", order_items: [{ item: { id: "MLB1" }, quantity: 1, unit_price: 10, sale_fee: 1 }] };
    const ml429 = async () => { chamadas += 1; return { ok: false, status: 400, data: { message: "Http status error with code 429" } }; };
    const r1 = await c.coletarEvidencias({ db: pool, clienteId: 1, clienteContaId: 5, sellerId: "9001", orders: [order], competencias: [comp], mlFetchBase: ml429, env: { CENTRAL_VENDAS_COMPOSICAO_COLETA_INTERVALO_MS: "0" } });
    const r2 = await c.coletarEvidencias({ db: pool, clienteId: 1, clienteContaId: 5, sellerId: "9001", orders: [order], competencias: [comp], mlFetchBase: ml429, env: { CENTRAL_VENDAS_COMPOSICAO_COLETA_INTERVALO_MS: "0" } });
    const { rows: [pausa] } = await pool.query("SELECT pausado_ate > now() AS vigente, ocorrencias FROM sentinel_conciliacao_controle WHERE chave = 'billing_429'");
    out.pausa = { r1: r1.estat.parada, r2: r2.estat.parada, chamadas, vigente: pausa?.vigente, ocorrencias: pausa?.ocorrencias };
  }
  await pool.end();
  process.stdout.write(`@@R@@${JSON.stringify(out)}\n`);
}

async function pai() {
  const baseUrl = process.env.CENTRAL_VENDAS_PG_TEST_DATABASE_URL;
  if (!baseUrl) { console.log("centralVendasComposicaoColeta.postgres.test.js: PULADO (defina CENTRAL_VENDAS_PG_TEST_DATABASE_URL)"); return; }
  if (!LOCAL.has(new URL(baseUrl).hostname)) throw new Error("LOCAL_DATABASE_REQUIRED");
  const adm = new Client({ connectionString: baseUrl });
  await adm.connect();
  let checks = 0;
  const ok = (l, cond) => { assert.ok(cond, `FALHOU: ${l}`); checks += 1; console.log(`  ✓ ${l}`); };
  try {
    for (const modo of ["sem_vinculos", "com_vinculos", "com_sentinel"]) {
      const nome = `cv_coleta_${modo}_${process.pid}`;
      await adm.query(`DROP DATABASE IF EXISTS ${nome}`);
      await adm.query(`CREATE DATABASE ${nome}`);
      const url = new URL(baseUrl); url.pathname = `/${nome}`; url.searchParams.set("sslmode", "disable");
      const r = spawnSync(process.execPath, [__filename, "--filho", url.toString(), modo], { encoding: "utf8", env: { ...process.env } });
      await adm.query(`DROP DATABASE IF EXISTS ${nome}`);
      const linha = (r.stdout || "").split("\n").find((l) => l.startsWith("@@R@@"));
      if (!linha) { console.error(r.stdout, r.stderr); throw new Error(`filho ${modo} falhou`); }
      const o = JSON.parse(linha.slice(5));
      ok(`[${modo}] tabelas do Sentinel ausentes ⇒ descontos vazios e coleta sem erro`, JSON.stringify(o.sentinelAusente) === "{}" && o.pausaAusente === null);
      ok(`[${modo}] carry-over: só o import publicado mais recente da conta (nunca outra conta nem candidate)`,
        Object.keys(o.anteriores).join() === "500001" && o.anteriores["500001"].h === "vigente");
      ok(`[${modo}] competência sem import ⇒ nada`, o.anterioresOutraComp === 0);
      if (modo === "com_sentinel") {
        ok("[com_sentinel] descontos do Sentinel só da mesma conta", JSON.stringify(o.sentinel) === JSON.stringify({ 500001: { details: [{ type: "discount", conta: 5 }] } }));
        ok("[com_sentinel] 429 ⇒ 1 chamada, pausa global registrada; a coleta seguinte respeita a pausa sem chamar o ML",
          o.pausa.r1 === "limite" && o.pausa.r2 === "pausa_429_vigente" && o.pausa.chamadas === 1 && o.pausa.vigente === true && o.pausa.ocorrencias === 1);
      }
    }
  } finally {
    await adm.end();
  }
  console.log(`centralVendasComposicaoColeta.postgres.test.js: ${checks} verificacoes OK`);
}

if (process.argv[2] === "--filho") filho(process.argv[3], process.argv[4]).catch((e) => { console.error(e); process.exit(1); });
else pai().catch((e) => { console.error(e); process.exit(1); });
