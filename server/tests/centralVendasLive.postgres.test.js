// server/tests/centralVendasLive.postgres.test.js
//
// Camada LIVE contra PostgreSQL REAL e LOCAL (banco descartável por execução),
// com um Mercado Livre falso determinístico. Cobre: webhook, duplicata, fora de
// ordem, alteração, cancelamento pós-consolidação, reembolso parcial, pack,
// múltiplas unidades, rebate, componente ausente, virada de dia/mês,
// incorporação pelo noturno (linha própria e vínculo do reuso), nenhuma dupla
// contagem, busca/paginação combinadas, falha da API e 429, reinício no meio,
// isolamento entre contas, compatibilidade com o oficial e LIVE desligada.
//
//   CENTRAL_VENDAS_PG_TEST_DATABASE_URL=postgres://vf@127.0.0.1:57661/postgres \
//     node tests/centralVendasLive.postgres.test.js
const assert = require("assert");
const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");
const { Client } = require("pg");

const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const SELLER5 = "9005";
const SELLER6 = "9006";

// ── ML falso ────────────────────────────────────────────────────────────────────────────────
function criarMl() {
  const ml = { pedidos: new Map(), fretes: new Map(), packs: new Map(), falhas: new Map(), chamadas: [], seller: new Map() };
  ml.fetch = async (clienteId, p, opts = {}) => {
    ml.chamadas.push(p);
    for (const [prefixo, status] of ml.falhas) if (p.startsWith(prefixo)) return { ok: false, status, data: null, retryAfter: status === 429 ? 60 : null };
    const u = new URL(`https://x${p}`);
    if (u.pathname === "/orders/search") {
      const seller = u.searchParams.get("seller");
      const de = Date.parse(u.searchParams.get("order.date_last_updated.from"));
      const ate = Date.parse(u.searchParams.get("order.date_last_updated.to"));
      const todos = [...ml.pedidos.values()].filter((o) => ml.seller.get(String(o.id)) === seller)
        .filter((o) => { const t = Date.parse(o.last_updated); return t >= de && t <= ate; })
        .sort((a, b) => (a.date_created < b.date_created ? 1 : -1));
      const offset = Number(u.searchParams.get("offset") || 0);
      const limit = Number(u.searchParams.get("limit") || 50);
      return { ok: true, status: 200, data: { results: todos.slice(offset, offset + limit).map((o) => JSON.parse(JSON.stringify(o))), paging: { total: todos.length, offset, limit } } };
    }
    let m = /^\/orders\/(\d+)$/.exec(u.pathname);
    if (m) {
      const o = ml.pedidos.get(m[1]);
      if (!o || ml.seller.get(m[1]) !== String(opts.mlUserId)) return { ok: false, status: 404, data: null };
      return { ok: true, status: 200, data: JSON.parse(JSON.stringify(o)) };
    }
    m = /^\/shipments\/([^/]+)\/costs$/.exec(u.pathname);
    if (m) {
      const v = ml.fretes.get(m[1]);
      return { ok: true, status: 200, data: { senders: v == null ? [] : [{ user_id: opts.mlUserId, cost: v }], receiver: { cost: 0 } } };
    }
    m = /^\/packs\/([^/]+)$/.exec(u.pathname);
    if (m) {
      const pk = ml.packs.get(m[1]);
      return pk ? { ok: true, status: 200, data: pk } : { ok: false, status: 404, data: null };
    }
    return { ok: false, status: 404, data: null };
  };
  ml.por = (prefixo) => ml.chamadas.filter((c) => c.startsWith(prefixo)).length;
  return ml;
}

function order({ id, seller = SELLER5, created = "2026-12-03T10:00:00.000-03:00", updated = "2026-12-03T10:05:00.000-03:00", status = "paid",
  qty = 1, price = 100, fee = 12, mlb = "MLB101", ship = null, pack = null, refunded = 0 }) {
  return {
    id, date_created: created, last_updated: updated, status, tags: [], pack_id: pack,
    seller: { id: seller },
    payments: [{ id: `P${id}`, transaction_amount_refunded: refunded }],
    shipping: { id: ship || `S${id}`, logistic_type: "cross_docking" },
    order_items: [{ item: { id: mlb, seller_sku: "SKU", title: "Produto" }, quantity: qty, unit_price: price, sale_fee: fee }],
  };
}

// ── processo filho (DATABASE_URL próprio) ───────────────────────────────────────────────────
async function filho(url) {
  process.env.DATABASE_URL = url;
  Object.assign(process.env, {
    CENTRAL_VENDAS_LIVE: "true", CENTRAL_VENDAS_LIVE_CONTAS: "5,6", CENTRAL_VENDAS_LIVE_LEITURA: "true",
    CENTRAL_VENDAS_LIVE_INTERVALO_CHAMADA_MS: "0", CENTRAL_VENDAS_LIVE_ATRASO_AVISO_MS: "0",
    CENTRAL_VENDAS_LIVE_FILA_PARA_INCREMENTAL: "5",
    CENTRAL_VENDAS_SYNC_PERSISTENCIA_ENXUTA: "true", CENTRAL_VENDAS_SYNC_REUSO_PEDIDOS: "true", CENTRAL_VENDAS_SYNC_REUSO_CONTAS: "5,6",
  });
  const pool = require("../config/database");
  const helper = fs.readFileSync(path.join(__dirname, "helpers", "centralVendasRetencaoPostgres.js"), "utf8");
  await pool.query(helper.split("const FIXTURES = `")[1].split("`;")[0]);
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "sql", "central_vendas_schema.sql"), "utf8"));
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", "20261111_central_vendas_import_pedidos.sql"), "utf8"));
  await pool.query(`CREATE TABLE IF NOT EXISTS sentinel_conciliacao_controle (chave TEXT PRIMARY KEY, pausado_ate TIMESTAMPTZ,
    ocorrencias INTEGER NOT NULL DEFAULT 0, motivo TEXT, atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query(`ALTER TABLE cliente_contas ADD COLUMN marketplace text DEFAULT 'meli', ADD COLUMN external_account_id text,
    ADD COLUMN ativo boolean DEFAULT true, ADD COLUMN nome text`);
  await pool.query(`UPDATE cliente_contas SET external_account_id = CASE id WHEN 5 THEN '${SELLER5}' WHEN 6 THEN '${SELLER6}' END WHERE id IN (5, 6)`);

  const live = require("../services/centralVendas/live/centralVendasLiveService");
  const repoLive = require("../services/centralVendas/live/centralVendasLiveRepository");
  const leitura = require("../services/centralVendas/live/centralVendasLiveLeitura");
  const worker = require("../services/centralVendas/live/centralVendasLiveWorker");
  const repo = require("../services/centralVendas/centralVendasRepository");
  const { buildMotorFromOrders, buildCostMap, coverageParaCompetencia } = require("../services/centralVendas/centralVendasSyncService");
  const { buildResumoCentralVendas } = require("../services/centralVendas/centralVendasImportService");
  const { buildPayloadFromRange } = require("../services/centralVendas/centralVendasService");
  const { deriveListaEResumo } = require("../services/centralVendas/centralVendasReadService");

  let checks = 0;
  const ok = (rotulo, cond, extra) => { assert.ok(cond, `FALHOU: ${rotulo}${extra !== undefined ? ` → ${JSON.stringify(extra)}` : ""}`); checks += 1; console.log(`  ✓ ${rotulo}`); };

  // Sem tabelas: inerte.
  ok("sem migration: tabelas ausentes ⇒ webhook não enfileira", (await live.receberAvisoOrders({ topic: "orders_v2", resource: "/orders/1", userId: SELLER5 }, { db: pool })).motivo === "tabelas_ausentes");
  ok("sem migration: leitura devolve snapshot intacto", (await leitura.sobreporSnapshot(pool, { snapshot: null, clienteContaId: 5, dateFrom: "2026-12-01", dateTo: "2026-12-31" })).live.disponivel === false);
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", "20261203_central_vendas_live.sql"), "utf8"));
  await repoLive.garantirContas(pool, [5, 6]);

  const ml = criarMl();
  const custos = [{ produto_id: "MLB101", custo_produto: 10, imposto_percentual: 6 }, { produto_id: "MLB202", custo_produto: 20, imposto_percentual: 6 }];
  let agora = Date.parse("2026-12-03T15:00:00.000-03:00");
  const deps = {
    db: pool, mlFetchFn: ml.fetch, sleepFn: async () => {}, agora: () => agora, logger: { log() {}, warn() {} },
    buscarCustosPorBaseId: async () => custos,
    assinaturaBaseCustos: async () => ({ baseId: "77", n: custos.length, hash: "h1" }),
    resolverContexto: async ({ clienteContaId }) => ({ mlUserId: clienteContaId === 6 ? SELLER6 : SELLER5, base: { base_id: 77 }, conta: { id: clienteContaId } }),
  };
  const add = (o, frete = 9.9) => { ml.pedidos.set(String(o.id), o); ml.seller.set(String(o.id), String(o.seller.id)); if (frete != null) ml.fretes.set(String(o.shipping.id), frete); return o; };
  const linha = async (conta, id) => (await pool.query("SELECT * FROM central_vendas_live_pedidos WHERE cliente_conta_id = $1 AND pedido_id = $2", [conta, String(id)])).rows[0];
  const comp = (l, tipo) => l.motor.componentes.filter((c) => c.tipo === tipo).reduce((s, c) => (c.valor === null ? null : (s ?? 0) + c.valor), undefined);
  const aviso = (id, seller = SELLER5) => live.receberAvisoOrders({ topic: "orders_v2", resource: `/orders/${id}`, userId: seller }, { db: pool, agora: () => agora });
  // primeira passada da conta = varredura do dia (marca nula); deixa a conta "em dia"
  ok("1ª passada da conta varre o dia (sem pedidos)", (await live.processarConta(5, deps)).estat.varredura === true);
  ok("1ª passada da conta 6", (await live.processarConta(6, deps)).status === "ok");

  // 1. Pedido novo por webhook
  add(order({ id: "1001" }));
  await aviso("1001");
  let r = await live.processarConta(5, deps);
  let l = await linha(5, "1001");
  ok("webhook: pedido novo gravado, origem webhook, provisório", l && l.origem === "webhook" && l.qualidade === "provisorio", l && { origem: l.origem, q: l.qualidade });
  // 100 − 12 (tarifa) − 9,90 (frete) − 10 (custo) − 6 (6% imposto) = 62,10
  ok("webhook: resultado do MESMO motor (62,10)", Number(l.resultado) === 62.1, l.resultado);
  ok("webhook: 1 GET do pedido + 1 frete", ml.por("/orders/1001") === 1 && ml.por("/shipments/S1001") === 1, ml.chamadas);

  // 2. Notificação duplicada
  ml.chamadas.length = 0;
  const p2 = add(order({ id: "1002" }));
  await aviso("1002"); await aviso("1002"); await aviso("1002");
  const f = (await pool.query("SELECT versao FROM central_vendas_live_fila WHERE cliente_conta_id = 5 AND pedido_id = '1002'")).rows;
  ok("duplicata: uma entrada na fila (versão 3)", f.length === 1 && f[0].versao === 3, f);
  await live.processarConta(5, deps);
  ok("duplicata: uma leitura só", ml.por("/orders/1002") === 1, ml.chamadas);
  ok("duplicata: fila vazia depois", (await pool.query("SELECT count(*)::int n FROM central_vendas_live_fila")).rows[0].n === 0);

  // 3. Mesmo pedido relido sem mudança: nenhuma escrita, nenhum frete
  ml.chamadas.length = 0;
  const antes = (await linha(5, "1002")).atualizado_em;
  await aviso("1002");
  r = await live.processarConta(5, deps);
  ok("inalterado (mesmo last_updated): sem frete e sem escrita", ml.por("/shipments") === 0 && r.estat.inalterados === 1 && String((await linha(5, "1002")).atualizado_em) === String(antes), r.estat);

  // 4. Eventos fora de ordem: versão velha nunca sobrescreve a nova
  const { calcularLinhas } = require("../services/centralVendas/live/centralVendasLiveCalculo");
  const costMap = buildCostMap(custos);
  const base = { orders: [], costMap, freteMap: new Map([["S1002", { valor: 9.9, status: "real", receitaComprador: 0 }]]), cliente: { id: 1 }, clienteContaId: 5, clienteSlug: "loja", origem: "webhook" };
  const novo = calcularLinhas({ ...base, orders: [{ ...p2, status: "cancelled", last_updated: "2026-12-03T12:00:00.000-03:00" }] });
  const velho = calcularLinhas({ ...base, orders: [{ ...p2, status: "paid", qty: 1, last_updated: "2026-12-03T11:00:00.000-03:00", order_items: [{ ...p2.order_items[0], unit_price: 999 }] }] });
  await repoLive.upsertPedidos(pool, novo);
  const rv = await repoLive.upsertPedidos(pool, velho);
  ok("fora de ordem: evento atrasado ignorado", rv.ignorados === 1 && (await linha(5, "1002")).status === "cancelled", rv);

  // 5. Pedido alterado (status + last_updated novos) ⇒ atualiza
  add({ ...order({ id: "1001" }), status: "cancelled", last_updated: "2026-12-03T14:00:00.000-03:00" });
  await aviso("1001");
  await live.processarConta(5, deps);
  ok("alterado: status novo gravado", (await linha(5, "1001")).status === "cancelled");

  // 6. Reembolso parcial: componente informativo, resultado pela regra atual
  add(order({ id: "1003", price: 125.45, fee: 15.05, refunded: 62.73 }));
  await aviso("1003"); await live.processarConta(5, deps);
  l = await linha(5, "1003");
  ok("reembolso parcial: cancelamento_reembolso −62,73 informativo", comp(l, "cancelamento_reembolso") === -62.73, l.motor.componentes);
  ok("reembolso parcial: receita cheia mantida (nada abatido)", Number(l.faturamento) === 125.45);

  // 7. Pack (2 pedidos, 1 envio): frete rateado, soma exata
  add(order({ id: "1004", pack: "PK1", ship: "SPK", price: 60 }), 20);
  add(order({ id: "1005", pack: "PK1", ship: "SPK", price: 40 }), 20);
  ml.packs.set("PK1", { orders: [{ id: "1004" }, { id: "1005" }], shipment: { id: "SPK" } });
  await aviso("1004"); await aviso("1005"); await live.processarConta(5, deps);
  const a = await linha(5, "1004"); const b = await linha(5, "1005");
  ok("pack: frete rateado entre os pedidos, soma = 20,00", Math.round((comp(a, "frete_seller") + comp(b, "frete_seller")) * 100) === -2000 && comp(a, "frete_seller") !== comp(b, "frete_seller"), [comp(a, "frete_seller"), comp(b, "frete_seller")]);
  ok("pack: 1 GET /packs", ml.por("/packs/PK1") === 1);

  // 8. Múltiplas unidades
  add(order({ id: "1006", qty: 3, price: 50, fee: 7 }));
  await aviso("1006"); await live.processarConta(5, deps);
  l = await linha(5, "1006");
  ok("múltiplas unidades: faturamento 150, tarifa −21, quantidade 3", Number(l.faturamento) === 150 && comp(l, "tarifa_venda") === -21 && l.quantidade === 3, { f: l.faturamento, t: comp(l, "tarifa_venda"), q: l.quantidade });

  // 9. Rebate incorporado: sale_fee já líquida (34,11 − 19,82 = 14,29) — nunca somado de novo
  add(order({ id: "1007", price: 324.85, fee: 14.29, mlb: "MLB202" }), 25.55);
  await aviso("1007"); await live.processarConta(5, deps);
  l = await linha(5, "1007");
  ok("rebate: tarifa = líquida (−14,29), sem rebate/comissão bruta somados", comp(l, "tarifa_venda") === -14.29 && !l.motor.componentes.some((c) => c.tipo === "rebate_marketplace" || c.tipo === "comissao_bruta"));

  // 10. Componente ausente: sem custo ⇒ incompleto, resultado null (nunca 0)
  add(order({ id: "1008", mlb: "MLB999" }));
  await aviso("1008"); await live.processarConta(5, deps);
  l = await linha(5, "1008");
  ok("sem custo: incompleto e resultado NULL", l.qualidade === "incompleto" && l.resultado === null, { q: l.qualidade, r: l.resultado });
  add(order({ id: "1009" }), null);
  await aviso("1009"); await live.processarConta(5, deps);
  l = await linha(5, "1009");
  ok("sem frete: frete NULL (não 0), incompleto", comp(l, "frete_seller") === null && l.qualidade === "incompleto", { fr: comp(l, "frete_seller"), q: l.qualidade });

  // 11. Virada do dia e do mês (data local do ML)
  add(order({ id: "1010", created: "2026-11-30T23:50:00.000-03:00", updated: "2026-12-03T10:00:00.000-03:00" }));
  add(order({ id: "1011", created: "2026-12-01T00:10:00.000-03:00", updated: "2026-12-03T10:00:00.000-03:00" }));
  await aviso("1010"); await aviso("1011"); await live.processarConta(5, deps);
  const v1 = await linha(5, "1010"); const v2 = await linha(5, "1011");
  ok("virada: 30/11 23:50 ⇒ competência 2026-11, dia 30/11", v1.competencia === "2026-11" && (await pool.query("SELECT data_pedido::text d FROM central_vendas_live_pedidos WHERE pedido_id='1010'")).rows[0].d === "2026-11-30");
  ok("virada: 01/12 00:10 ⇒ competência 2026-12, dia 01/12", v2.competencia === "2026-12" && (await pool.query("SELECT data_pedido::text d FROM central_vendas_live_pedidos WHERE pedido_id='1011'")).rows[0].d === "2026-12-01");

  // 12. Incremental recupera aviso perdido + fila grande vira varredura
  ml.chamadas.length = 0;
  add(order({ id: "1012", updated: "2026-12-03T14:30:00.000-03:00" })); // nenhum webhook
  await pool.query("UPDATE central_vendas_live_contas SET proxima_varredura_em = $2, marca_dagua = $1 WHERE cliente_conta_id = 5", [new Date(Date.parse("2026-12-03T14:00:00.000-03:00")).toISOString(), new Date(agora - 60000).toISOString()]);
  r = await live.processarConta(5, deps);
  ok("incremental: pedido sem webhook recuperado pela marca d'água", !!(await linha(5, "1012")) && r.estat.perdidosPeloWebhook >= 1, r.estat);
  ok("incremental: só a janela da marca (1 página), nada de varrer dias", ml.por("/orders/search") === 1, ml.chamadas);
  const ct = (await pool.query("SELECT marca_dagua, intervalo_s FROM central_vendas_live_contas WHERE cliente_conta_id = 5")).rows[0];
  ok("incremental: marca d'água avançou até agora; ritmo encurtou (aviso perdido)", new Date(ct.marca_dagua).getTime() === agora && ct.intervalo_s <= 900, ct);
  ml.chamadas.length = 0;
  for (let i = 0; i < 8; i += 1) { add(order({ id: `20${i}`, updated: "2026-12-03T14:59:00.000-03:00" })); await aviso(`20${i}`); }
  r = await live.processarConta(5, deps);
  ok("fila grande (8 > 5): uma varredura em vez de 8 GETs", ml.por("/orders/search") === 1 && ml.por("/orders/20") === 0 && r.estat.gravados === 8, { c: ml.chamadas, e: r.estat });

  // 13. Isolamento entre contas (mesmo id de pedido em outra conta não se mistura)
  add(order({ id: "6001", seller: SELLER6 }));
  await aviso("6001", SELLER6);
  ok("isolamento: aviso do seller 6 só na fila da conta 6", (await pool.query("SELECT cliente_conta_id FROM central_vendas_live_fila")).rows.every((x) => x.cliente_conta_id === 6));
  await live.processarConta(6, deps);
  ok("isolamento: pedido do seller 6 só na conta 6", !!(await linha(6, "6001")) && !(await linha(5, "6001")));
  ok("isolamento: GET de pedido de outro seller ⇒ 404, nada gravado", (await ml.fetch(1, "/orders/6001", { mlUserId: SELLER5 })).status === 404);

  // 14. Falha da API: backoff na fila; 429: pausa própria, sem nova chamada
  add(order({ id: "1013" })); await aviso("1013");
  ml.falhas.set("/orders/1013", 500);
  await live.processarConta(5, deps);
  const fx = (await pool.query("SELECT tentativas, proxima_em FROM central_vendas_live_fila WHERE pedido_id = '1013'")).rows[0];
  ok("falha 500: entrada mantida com backoff", fx && fx.tentativas === 1 && new Date(fx.proxima_em).getTime() > agora, fx);
  ml.falhas.clear();
  ml.falhas.set("/orders/", 429);
  await pool.query("UPDATE central_vendas_live_fila SET proxima_em = $1", [new Date(agora - 60000).toISOString()]);
  r = await live.processarConta(5, deps);
  const pausa = (await pool.query("SELECT pausado_ate FROM sentinel_conciliacao_controle WHERE chave = 'live_orders_429'")).rows[0];
  ok("429: pausa registrada na chave própria (live_orders_429)", r.status === "limite_429" && pausa && new Date(pausa.pausado_ate).getTime() > agora, r.status);
  ok("429: billing_429 do Sentinel/coleta intocada", (await pool.query("SELECT count(*)::int n FROM sentinel_conciliacao_controle WHERE chave = 'billing_429'")).rows[0].n === 0);
  ml.chamadas.length = 0;
  await pool.query("UPDATE central_vendas_live_contas SET lease_ate = NULL");
  r = await live.processarConta(5, deps);
  ok("429: em pausa, nenhuma chamada", r.status === "pausa_429" && ml.chamadas.length === 0, r.status);
  ml.falhas.clear();
  await pool.query("DELETE FROM sentinel_conciliacao_controle");

  // 15. Reinício durante o processamento: lease órfão segura a conta até expirar; fila sobrevive
  await pool.query("UPDATE central_vendas_live_contas SET lease_ate = $1 WHERE cliente_conta_id = 5", [new Date(agora + 5 * 60000).toISOString()]);
  ok("reinício: conta com lease de processo morto não é processada em dobro", (await live.processarConta(5, deps)).status === "ocupada");
  agora += 6 * 60000;
  await pool.query("UPDATE central_vendas_live_fila SET proxima_em = $1", [new Date(agora - 60000).toISOString()]);
  r = await live.processarConta(5, deps);
  ok("reinício: lease expirado ⇒ retoma e drena a fila persistida", r.status === "ok" && !!(await linha(5, "1013")), r);

  // 16. Incorporação pelo noturno + leitura combinada sem dupla contagem
  const cliente = { id: 1, slug: "loja", nome: "Loja" };
  async function importOficial(contaId, os, runCriadoEm, ate = "2026-12-02") {
    const motor = buildMotorFromOrders({ orders: os, costMap, freteMap: new Map(os.map((o) => [o.shipping.id, { valor: 9.9, status: "real", receitaComprador: 0 }])), clienteSlug: "loja", competencia: "2026-12" });
    const { rows: [run] } = await pool.query(`INSERT INTO central_vendas_sync_runs (cliente_id, cliente_slug, cliente_conta_id, marketplace, date_from, date_to, status, created_at)
      VALUES (1, 'loja', $1, 'meli', '2026-12-01', $3, 'completed', $2) RETURNING id`, [contaId, runCriadoEm, ate]);
    const resumo = { ...buildResumoCentralVendas(motor), syncRunId: Number(run.id) };
    const { coverageFrom, coverageTo } = coverageParaCompetencia("2026-12", "2026-12-01", ate);
    await repo.persistCentralVendasImport({ cliente, marketplace: "meli", competencia: "2026-12", fonte: "orders_api", motorPayload: { ...motor, resumo }, resumo,
      clienteContaId: contaId, syncRunId: Number(run.id), publicationStatus: "candidate", coverageDateFrom: coverageFrom, coverageDateTo: coverageTo });
    await repo.promoverCandidatesDoRun(Number(run.id));
  }
  // Oficial de ontem (run 03:00 de 03/12) leu 1011 PAGO; hoje 1011 foi cancelado (14:40) ⇒ alteração recente
  const o1011 = ml.pedidos.get("1011");
  await importOficial(5, [{ ...o1011, status: "paid" }], "2026-12-03T06:00:00Z");
  add({ ...o1011, status: "cancelled", last_updated: "2026-12-03T14:40:00.000-03:00" });
  await aviso("1011"); agora += 60000; await live.processarConta(5, deps);
  ok("cancelamento pós-consolidação: LIVE nova não incorporada (run anterior à alteração)", (await linha(5, "1011")).incorporado_import_id === null);

  const ctx = { dateFrom: "2026-12-01", dateTo: "2026-12-31" };
  // Oficial lido até ontem (cobertura do noturno); LIVE completa o mês (como o readService faz).
  const ofc = { dateFrom: "2026-12-01", dateTo: "2026-12-02" };
  const snapOficial = await repo.getCentralVendasByRange({ clienteSlug: "loja", ...ofc, marketplace: "meli", clienteContaId: 5, includeLegacy: false });
  ok("oficial selecionado até ontem", snapOficial && snapOficial.pedidos.length === 1);
  const sobre = await leitura.sobreporSnapshot(pool, { snapshot: snapOficial, clienteContaId: 5, ...ctx });
  const payload = leitura.anotarPayload(buildPayloadFromRange(cliente, ctx, sobre.snapshot), sobre);
  const ids = payload.pedidos.map((p) => p.pedidoId);
  ok("sem dupla contagem: cada pedido aparece uma vez", ids.length === new Set(ids).size, ids);
  const p1011 = payload.pedidos.find((p) => p.pedidoId === "1011");
  ok("cancelado depois do oficial: valor OFICIAL mantido + alteracaoRecente visível", p1011.camada === "oficial" && p1011.status !== "cancelado" && p1011.alteracaoRecente && p1011.alteracaoRecente.status === "cancelled", p1011 && { s: p1011.status, a: p1011.alteracaoRecente });
  const p1012 = payload.pedidos.find((p) => p.pedidoId === "1012");
  ok("venda de hoje entra como LIVE provisória (rowId negativo)", p1012 && p1012.camada === "live" && p1012.provisorio === true && Number(p1012.rowId) < 0);
  const oficialSo = buildPayloadFromRange(cliente, ctx, snapOficial);
  const somaLive = payload.pedidos.filter((p) => p.camada === "live" && p.entraNoResultado).reduce((s, p) => s + Number(p.valor || 0), 0);
  ok("totais = oficial + LIVE (exato)", Math.round(payload.resumo.faturamento * 100) === Math.round((oficialSo.resumo.faturamento + somaLive) * 100), { c: payload.resumo.faturamento, o: oficialSo.resumo.faturamento, l: somaLive });

  // Noturno de amanhã (run 04/12 03:00) lê 1011 cancelado e 1012 ⇒ ambos incorporados ⇒ LIVE some dos totais
  await importOficial(5, [ml.pedidos.get("1011"), ml.pedidos.get("1012")], "2026-12-04T06:00:00Z", "2026-12-03");
  const n = await repoLive.marcarIncorporados(pool, { clienteContaId: 5 });
  ok("incorporação: run posterior à alteração marca os pedidos", n >= 2 && (await linha(5, "1011")).incorporado_import_id !== null && (await linha(5, "1012")).incorporado_import_id !== null, n);
  const ofc2 = { dateFrom: "2026-12-01", dateTo: "2026-12-03" };
  const snap2 = await repo.getCentralVendasByRange({ clienteSlug: "loja", ...ofc2, marketplace: "meli", clienteContaId: 5, includeLegacy: false });
  const sobre2 = await leitura.sobreporSnapshot(pool, { snapshot: snap2, clienteContaId: 5, ...ctx });
  const pay2 = leitura.anotarPayload(buildPayloadFromRange(cliente, ctx, sobre2.snapshot), sobre2);
  const ids2 = pay2.pedidos.map((p) => p.pedidoId);
  ok("pós-incorporação: 1011/1012 só no oficial, sem alteração pendente", ids2.filter((x) => x === "1012").length === 1 && pay2.pedidos.find((p) => p.pedidoId === "1012").camada === "oficial" && !pay2.pedidos.find((p) => p.pedidoId === "1011").alteracaoRecente);
  ok("pós-incorporação: nenhum id duplicado", ids2.length === new Set(ids2).size);
  // Registro LIVE NÃO é removido só porque a data está coberta: 1001 (data 03/12) segue não incorporado
  ok("não remove LIVE só pela data coberta", (await linha(5, "1001")).incorporado_import_id === null);

  // Vínculo do reuso também prova incorporação
  await pool.query("UPDATE central_vendas_live_pedidos SET incorporado_import_id = NULL WHERE pedido_id = '1012' AND cliente_conta_id = 5");
  const imp = (await pool.query("SELECT max(id) id FROM central_vendas_imports WHERE cliente_conta_id = 5")).rows[0].id;
  const rowP = (await pool.query("SELECT id FROM central_vendas_pedidos WHERE import_id = $1 AND pedido_id = '1012'", [imp])).rows[0].id;
  const { rows: [run3] } = await pool.query(`INSERT INTO central_vendas_sync_runs (cliente_id, cliente_slug, cliente_conta_id, marketplace, date_from, date_to, status, created_at)
    VALUES (1, 'loja', 5, 'meli', '2026-12-01', '2026-12-03', 'completed', '2026-12-05T06:00:00Z') RETURNING id`);
  const { rows: [imp3] } = await pool.query(`INSERT INTO central_vendas_imports (cliente_id, cliente_slug, marketplace, competencia, fonte, status, confianca, resumo_json, payload_json, cliente_conta_id, sync_run_id, publication_status)
    VALUES (1, 'loja', 'meli', '2026-12', 'orders_api', 'ok', 'confiavel', '{}', '{}', 5, $1, 'published') RETURNING id`, [run3.id]);
  await pool.query("DELETE FROM central_vendas_live_pedidos WHERE false");
  await pool.query("INSERT INTO central_vendas_import_pedidos (import_id, pedido_row_id) VALUES ($1, $2)", [imp3.id, rowP]).catch(async () => {
    await pool.query("INSERT INTO central_vendas_import_pedidos (import_id, pedido_row_id, cliente_conta_id) VALUES ($1, $2, 5)", [imp3.id, rowP]);
  });
  await repoLive.marcarIncorporados(pool, { clienteContaId: 5 });
  ok("incorporação via vínculo do reuso (import_pedidos)", !!(await linha(5, "1012")).incorporado_import_id);

  // 17. Busca e paginação combinadas
  const lista = deriveListaEResumo(payload, { page: 1, limit: 5, search: "1012" });
  ok("busca encontra pedido LIVE", lista.rows.length === 1 && lista.rows[0].pedidoId === "1012" && lista.rows[0].camada === "live");
  const pag = deriveListaEResumo(payload, { page: 2, limit: 5 });
  ok("paginação sobre oficial + LIVE", pag.pagination.total === payload.pedidos.length && pag.rows.length === Math.min(5, payload.pedidos.length - 5), pag.pagination);

  // 18. Compatibilidade: flag de leitura desligada ⇒ payload idêntico ao oficial
  const semLive = await leitura.sobreporSnapshot(pool, { snapshot: snap2, clienteContaId: 7, ...ctx });
  ok("compatibilidade: conta sem LIVE ⇒ o MESMO snapshot (identidade) e payload byte a byte igual", semLive.snapshot === snap2
    && JSON.stringify(leitura.anotarPayload(buildPayloadFromRange(cliente, ctx, semLive.snapshot), { live: null })) === JSON.stringify(buildPayloadFromRange(cliente, ctx, snap2)));

  // 18b. Releitura de incompleto sem frete (o last_updated não muda quando só o envio muda)
  add(order({ id: "1098", updated: new Date(agora - 60000).toISOString() }), null);
  await aviso("1098"); agora += 60000; await live.processarConta(5, deps);
  ok("releitura: começa incompleto sem frete", (await linha(5, "1098")).qualidade === "incompleto");
  ml.fretes.set("S1098", 9.9);
  ml.chamadas.length = 0;
  await live.processarConta(5, deps);
  ok("releitura: antes de 30 min a linha incompleta não é relida", ml.por("/shipments/S1098") === 0 && (await linha(5, "1098")).qualidade === "incompleto", ml.chamadas);
  agora += 31 * 60000;
  ml.chamadas.length = 0;
  r = await live.processarConta(5, deps);
  l = await linha(5, "1098");
  ok("releitura: incompleto sem frete relido e corrigido sem mudança no ML", l.qualidade === "provisorio" && comp(l, "frete_seller") === -9.9 && Number(l.resultado) === 62.1, { q: l.qualidade, r: l.resultado, e: r.estat });
  ok("releitura: incompleto só por custo (frete ok) não é relido", ml.por("/orders/1008") === 0, ml.chamadas);
  ml.chamadas.length = 0;
  await live.processarConta(5, deps);
  ok("releitura: corrigido não é relido de novo", ml.por("/orders/1098") === 0, ml.chamadas);
  // 18c. Fora do horizonte do noturno (antes do mês anterior): ignorado
  add(order({ id: "1099", created: "2026-10-15T10:00:00.000-03:00", updated: new Date(agora - 30000).toISOString() }));
  await aviso("1099"); agora += 60000; r = await live.processarConta(5, deps);
  ok("horizonte: pedido de out/2026 alterado hoje não entra na LIVE", !(await linha(5, "1099")) && r.estat.foraDoHorizonte === 1, r.estat);

  // 18d. Prioridade: conta com aviso vencido na fila não espera atrás das varreduras vencidas
  {
    const repoL = require("../services/centralVendas/live/centralVendasLiveRepository");
    await pool.query("UPDATE central_vendas_live_contas SET lease_ate = NULL");
    await pool.query("UPDATE central_vendas_live_contas SET proxima_varredura_em = $2 WHERE cliente_conta_id = $1", [5, new Date(agora - 10 * 60000).toISOString()]);
    await pool.query("UPDATE central_vendas_live_contas SET proxima_varredura_em = $2 WHERE cliente_conta_id = $1", [6, new Date(agora + 20 * 60000).toISOString()]);
    await pool.query("DELETE FROM central_vendas_live_fila");
    await repoL.enfileirar(pool, { clienteContaId: 6, pedidoId: "6999", agoraMs: agora - 20 * 60000, atrasoMs: 0 });
    const d = await repoL.contasDevidas(pool, { ids: [5, 6], agoraMs: agora, limite: 1 });
    ok("prioridade: aviso vencido há 20 min passa à frente de varredura vencida há 10 min", d.length === 1 && d[0].clienteContaId === 6 && d[0].fila === true, d);
    await pool.query("DELETE FROM central_vendas_live_fila");
  }

  // 19. Desativação
  process.env.CENTRAL_VENDAS_LIVE = "false";
  ok("desligada: webhook não enfileira", (await aviso("1001")).motivo === "live_desligada");
  ok("desligada: worker não roda", (await worker.tick({ db: pool, forcar: true })).status === "desligada");
  const cfg = require("../services/centralVendas/live/centralVendasLiveConfig");
  process.env.CENTRAL_VENDAS_LIVE_LEITURA = "false";
  ok("desligada: leitura combinada fora", cfg.isLeituraLiveHabilitada({ clienteContaId: 5 }) === false);
  process.env.CENTRAL_VENDAS_LIVE = "true"; process.env.CENTRAL_VENDAS_LIVE_CONTAS = "";
  ok("lista vazia nunca vira 'todas'", cfg.isColetaLiveLigada() === false && cfg.isColetaLiveHabilitada({ clienteContaId: 5 }) === false);

  // 20. Limpeza: só incorporados antigos; não incorporados ficam
  await pool.query("UPDATE central_vendas_live_pedidos SET incorporado_em = now() - interval '10 days' WHERE incorporado_import_id IS NOT NULL");
  const antesN = (await pool.query("SELECT count(*)::int n FROM central_vendas_live_pedidos WHERE incorporado_import_id IS NULL")).rows[0].n;
  const removidos = await repoLive.limparIncorporados(pool, { dias: 3, lote: 1000 });
  const depoisN = (await pool.query("SELECT count(*)::int n FROM central_vendas_live_pedidos WHERE incorporado_import_id IS NULL")).rows[0].n;
  ok("limpeza: remove só incorporados antigos", removidos >= 2 && antesN === depoisN, { removidos, antesN, depoisN });
  ok("limpeza: imports oficiais intactos", (await pool.query("SELECT count(*)::int n FROM central_vendas_imports")).rows[0].n === 3);

  // Medição: bytes por pedido LIVE
  const tam = (await pool.query("SELECT avg(pg_column_size(t.*))::int m, max(pg_column_size(t.*))::int x FROM central_vendas_live_pedidos t")).rows[0];
  console.log(`  · bytes por linha LIVE: média ${tam.m}, máx ${tam.x}`);
  await pool.end();
  process.stdout.write(`@@R@@${JSON.stringify({ checks, bytes: tam })}\n`);
}

async function pai() {
  const baseUrl = process.env.CENTRAL_VENDAS_PG_TEST_DATABASE_URL;
  if (!baseUrl) { console.log("centralVendasLive.postgres.test.js: PULADO (defina CENTRAL_VENDAS_PG_TEST_DATABASE_URL)"); return; }
  if (!LOCAL.has(new URL(baseUrl).hostname)) throw new Error("LOCAL_DATABASE_REQUIRED");
  const adm = new Client({ connectionString: baseUrl });
  await adm.connect();
  const nome = `cv_live_${process.pid}`;
  try {
    await adm.query(`DROP DATABASE IF EXISTS ${nome}`);
    await adm.query(`CREATE DATABASE ${nome}`);
    const url = new URL(baseUrl); url.pathname = `/${nome}`; url.searchParams.set("sslmode", "disable");
    const r = spawnSync(process.execPath, [__filename, "--filho", url.toString()], { encoding: "utf8", env: { ...process.env, TZ: "America/Sao_Paulo" } });
    process.stdout.write(r.stdout.split("\n").filter((x) => !x.startsWith("@@R@@")).join("\n"));
    const linha = (r.stdout || "").split("\n").find((l) => l.startsWith("@@R@@"));
    if (!linha || r.status !== 0) { console.error(r.stderr); throw new Error("filho falhou"); }
    const o = JSON.parse(linha.slice(5));
    console.log(`centralVendasLive.postgres.test.js: ${o.checks} verificacoes OK`);
  } finally {
    await adm.query(`DROP DATABASE IF EXISTS ${nome}`).catch(() => {});
    await adm.end();
  }
}

if (process.argv[2] === "--filho") filho(process.argv[3]).catch((e) => { console.error(e); process.exit(1); });
else pai().catch((e) => { console.error(e?.message || e); process.exit(1); });
