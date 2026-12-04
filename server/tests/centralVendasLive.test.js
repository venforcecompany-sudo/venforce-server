// server/tests/centralVendasLive.test.js
// Camada LIVE sem banco: flags (nada liga por engano), janela do noturno,
// webhook (orders_v2 vai para a LIVE; items segue o caminho de sempre),
// cálculo pelo motor atual e varredura com janela dividida.
process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/teste-sem-banco";
const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../services/centralVendas/live/centralVendasLiveConfig");
const { calcularLinhas } = require("../services/centralVendas/live/centralVendasLiveCalculo");
const { varrerJanela } = require("../services/centralVendas/live/centralVendasLiveService");
const { processarNotificacao } = require("../controllers/mlWebhookController");
const { buildCostMap } = require("../services/centralVendas/centralVendasSyncService");

test("flags: tudo desligado por padrão; lista vazia nunca é 'todas'", () => {
  assert.equal(config.isColetaLiveLigada({}), false);
  assert.equal(config.isColetaLiveHabilitada({ clienteContaId: 41 }, {}), false);
  assert.equal(config.isColetaLiveHabilitada({ clienteContaId: 41 }, { CENTRAL_VENDAS_LIVE: "true" }), false);
  assert.equal(config.isColetaLiveLigada({ CENTRAL_VENDAS_LIVE: "true", CENTRAL_VENDAS_LIVE_CONTAS: "" }), false);
  assert.equal(config.isColetaLiveHabilitada({ clienteContaId: 41 }, { CENTRAL_VENDAS_LIVE: "true", CENTRAL_VENDAS_LIVE_CONTAS: "41,248" }), true);
  assert.equal(config.isColetaLiveHabilitada({ clienteContaId: 21 }, { CENTRAL_VENDAS_LIVE: "true", CENTRAL_VENDAS_LIVE_CONTAS: "41,248" }), false);
  assert.equal(config.isColetaLiveHabilitada({ clienteContaId: 21 }, { CENTRAL_VENDAS_LIVE: "true", CENTRAL_VENDAS_LIVE_CONTAS: "*" }), true);
  // leitura exige a própria flag E a conta na coleta
  assert.equal(config.isLeituraLiveHabilitada({ clienteContaId: 41 }, { CENTRAL_VENDAS_LIVE_CONTAS: "41" }), false);
  assert.equal(config.isLeituraLiveHabilitada({ clienteContaId: 41 }, { CENTRAL_VENDAS_LIVE_LEITURA: "true", CENTRAL_VENDAS_LIVE_CONTAS: "41" }), true);
});

test("janela do noturno (02:30–05:30 local) bloqueia a LIVE", () => {
  const p = config.parametros({}).pausaNoturno;
  assert.equal(config.dentroDaPausaNoturna(new Date("2026-12-04T06:00:00Z"), p), true); // 03:00 BRT
  assert.equal(config.dentroDaPausaNoturna(new Date("2026-12-04T09:00:00Z"), p), false); // 06:00 BRT
  assert.equal(config.dentroDaPausaNoturna(new Date("2026-12-04T05:29:00Z"), p), false); // 02:29 BRT
});

test("webhook: orders_v2 vai só para a LIVE; items não passa por ela", async () => {
  const avisos = [];
  const itens = [];
  await processarNotificacao({ topic: "orders_v2", resource: "/orders/123", userId: 1 }, { avisarLive: async (n) => avisos.push(n), atualizarItem: async (x) => itens.push(x), esperar: async () => {} });
  assert.equal(avisos.length, 1);
  assert.equal(itens.length, 0);
  await processarNotificacao({ topic: "items", resource: "/items/MLB1", userId: 1 }, { avisarLive: async (n) => avisos.push(n), atualizarItem: async (x) => itens.push(x), esperar: async () => {}, atrasoMs: 0 });
  assert.equal(avisos.length, 1);
  assert.equal(itens.length, 1);
});

test("webhook: falha da LIVE nunca propaga", async () => {
  await processarNotificacao({ topic: "orders_v2", resource: "/orders/9", userId: 1 }, { avisarLive: async () => { throw new Error("banco fora"); } });
});

test("cálculo: mesmo motor; ausente continua null; digest estável", () => {
  const costMap = buildCostMap([{ produto_id: "MLB1", custo_produto: 10, imposto_percentual: 6 }]);
  const o = { id: 1, date_created: "2026-12-03T10:00:00.000-03:00", last_updated: "2026-12-03T10:01:00.000-03:00", status: "paid", tags: [],
    payments: [], shipping: { id: "S1" }, order_items: [{ item: { id: "MLB1" }, quantity: 2, unit_price: 50, sale_fee: 6 }] };
  const args = { orders: [o], costMap, freteMap: new Map([["S1", { valor: 8, status: "real", receitaComprador: 0 }]]), cliente: { id: 1 }, clienteContaId: 41, clienteSlug: "x", origem: "webhook", agoraMs: 0 };
  const [l] = calcularLinhas(args);
  // 100 − 12 − 8 − 20 − 6 = 54
  assert.equal(l.resultado, 54);
  assert.equal(l.qualidade, "provisorio");
  assert.equal(l.competencia, "2026-12");
  assert.equal(l.data_pedido, "2026-12-03");
  assert.equal(calcularLinhas({ ...args, agoraMs: 999 })[0].digest, l.digest);
  const [semFrete] = calcularLinhas({ ...args, freteMap: new Map() });
  assert.equal(semFrete.qualidade, "incompleto");
  assert.equal(semFrete.motor.componentes.find((c) => c.tipo === "frete_seller").valor, null);
});

test("varredura: janela acima do teto é dividida (marca só até onde cobriu)", async () => {
  const total = (de, ate) => Math.round((ate - de) / 60000); // 1 pedido por minuto
  const fetch = async (_c, p) => {
    const u = new URL(`https://x${p}`);
    const de = Date.parse(u.searchParams.get("order.date_last_updated.from"));
    const ate = Date.parse(u.searchParams.get("order.date_last_updated.to"));
    const n = total(de, ate);
    const off = Number(u.searchParams.get("offset"));
    return { ok: true, status: 200, data: { paging: { total: n }, results: Array.from({ length: Math.max(0, Math.min(50, n - off)) }, (_, i) => ({ id: `${de}-${off + i}` })) } };
  };
  const de = Date.parse("2026-12-03T00:00:00Z");
  const r = await varrerJanela(fetch, { clienteId: 1, sellerId: 2, deMs: de, ateMs: de + 1000 * 60000, maxPedidos: 300 });
  assert.ok(r.ateMs < de + 1000 * 60000);
  assert.ok(r.orders.length <= 300 && r.orders.length > 0);
  assert.equal(r.coberto, true);
});

test("leitura: recorte até hoje usa o oficial até ontem, não um import 'mês inteiro' antigo", async () => {
  const { escolherOficialParaLive } = require("../services/centralVendas/centralVendasReadService");
  const antigo = { id: "manual-02-12" };
  const noturno = { id: "noturno-03-12" };
  const pedidos = [];
  const resolver = async (ate) => { pedidos.push(ate); return ate === "2026-12-03" ? noturno : null; };
  let r = await escolherOficialParaLive({ r: { dateFrom: "2026-12-01", dateTo: "2026-12-04", snapshot: antigo }, ontem: "2026-12-03", resolver });
  assert.equal(r.snapshot, noturno);
  assert.equal(r.oficialAte, "2026-12-03");
  // noturno de hoje ainda não publicou: volta até 3 dias
  pedidos.length = 0;
  r = await escolherOficialParaLive({ r: { dateFrom: "2026-12-01", dateTo: "2026-12-05", snapshot: null }, ontem: "2026-12-04", resolver });
  assert.deepEqual(pedidos, ["2026-12-04", "2026-12-03"]);
  assert.equal(r.oficialAte, "2026-12-03");
  // nenhum até ontem: cai no import que cobre o período (melhor que nada)
  r = await escolherOficialParaLive({ r: { dateFrom: "2026-12-01", dateTo: "2026-12-04", snapshot: antigo }, ontem: "2026-12-03", resolver: async () => null });
  assert.equal(r.snapshot, antigo);
  // recorte só no passado: oficial do jeito que veio, sem nova consulta
  pedidos.length = 0;
  r = await escolherOficialParaLive({ r: { dateFrom: "2026-11-01", dateTo: "2026-11-30", snapshot: antigo }, ontem: "2026-12-03", resolver });
  assert.equal(r.snapshot, antigo);
  assert.equal(pedidos.length, 0);
});
