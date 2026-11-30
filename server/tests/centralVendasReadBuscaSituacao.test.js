// server/tests/centralVendasReadBuscaSituacao.test.js
// Busca e filtros de situação da lista de pedidos (Read API), sobre o contrato
// REAL do pedido (motor → buildPedidoContrato), incluindo um pedido vinculado
// (reuso: a linha pertence a outro import) e um pedido em pack.
process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/teste-sem-banco";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildMotorFromOrders, buildCostMap } = require("../services/centralVendas/centralVendasSyncService");
const { buildPedidoContrato } = require("../services/centralVendas/centralVendasService");
const { deriveListaEResumo, pedidoMatchesSearch } = require("../services/centralVendas/centralVendasReadService");

const costMap = buildCostMap([{ produto_id: "MLB100", custo_produto: 20, imposto_percentual: 6 }]);
const freteMap = new Map([1, 2, 3, 4, 5].map((i) => [`S${i}`, { status: "real", valor: 10, receitaComprador: 0 }]));
const order = (id, o = {}) => ({
  id, status: "paid", seller: { id: 9001 }, pack_id: null, date_created: "2026-11-10T10:00:00.000-03:00",
  shipping: { id: `S${String(id).slice(-1)}`, logistic_type: "cross_docking" },
  order_items: [{ item: { id: "MLB100", seller_sku: "SKU-A", title: "Calça Jeans" }, quantity: 1, unit_price: 100, sale_fee: 10 }],
  payments: [{ id: 1, status: "approved", transaction_amount: 100 }], ...o,
});
const orders = [
  order(2000019000000001),
  order(2000019000000002, { pack_id: 2000015637133359 }),
  order(2000019000000003, { status: "partially_refunded", payments: [{ id: 3, status: "approved", transaction_amount: 100, transaction_amount_refunded: 30 }] }),
  order(2000019000000004, { status: "cancelled", payments: [{ id: 4, status: "refunded", transaction_amount: 100, transaction_amount_refunded: 100 }] }),
  order(2000019000000005),
];
const claimsMap = new Map([["2000019000000005", [{ id: 77, status: "opened", type: "mediations", stage: "dispute", resource: "order", resource_id: "2000019000000005" }]]]);

function payload() {
  const m = buildMotorFromOrders({ orders, costMap, freteMap, claimsMap, clienteSlug: "loja", competencia: "2026-11" });
  // linha como vem do banco: payload_json = o pedido do motor; o 1º pedido é VINCULADO (linha de outro import)
  const pedidos = m.pedidos.map((p, i) => buildPedidoContrato({ ...p, id: 100 + i, import_lido: i === 0 ? 5130 : 5131, payload_json: { ...p } }, m.itens, m.componentes));
  return { pedidos };
}
const ids = (r) => r.rows.map((o) => o.id);

test("busca pelo ID do pedido, com '#', 'Venda', espaços e pontos; inclui o pedido vinculado (reuso)", () => {
  const pl = payload();
  for (const termo of ["2000019000000001", "#2000019000000001", "Venda #2000019000000001", " 2000.0190.0000.0001 "]) {
    assert.deepEqual(ids(deriveListaEResumo(pl, { search: termo.toLowerCase() })), ["2000019000000001"], termo);
  }
});

test("busca pelo número do pack (o 'número da venda' do ML para carrinho) e pelo envio", () => {
  const pl = payload();
  assert.deepEqual(ids(deriveListaEResumo(pl, { search: "2000015637133359" })), ["2000019000000002"]);
  assert.deepEqual(ids(deriveListaEResumo(pl, { search: "#2000015637133359" })), ["2000019000000002"]);
  assert.equal(pl.pedidos[1].packId, "2000015637133359");
  assert.equal(pedidoMatchesSearch(pl.pedidos[1], "sku-a"), true, "SKU e texto continuam");
  assert.equal(pedidoMatchesSearch({ ...pl.pedidos[1], shipmentId: "48314213797" }, "48314213797"), true, "envio (número) também");
});

test("busca por situação em texto, sem acento nem caixa", () => {
  const pl = payload();
  assert.deepEqual(ids(deriveListaEResumo(pl, { search: "reembolso parcial" })), ["2000019000000003"]);
  assert.deepEqual(ids(deriveListaEResumo(pl, { search: "mediacao" })), ["2000019000000005"]);
  assert.ok(ids(deriveListaEResumo(pl, { search: "calça" })).length === 5);
});

test("filtros de situação: mediação, reembolso parcial/integral, provisório; paginação sobre o total filtrado", () => {
  const pl = payload();
  assert.deepEqual(ids(deriveListaEResumo(pl, { status: "em_mediacao" })), ["2000019000000005"]);
  assert.deepEqual(ids(deriveListaEResumo(pl, { status: "reembolso_parcial" })), ["2000019000000003"]);
  assert.deepEqual(ids(deriveListaEResumo(pl, { status: "reembolso_integral" })), ["2000019000000004"]);
  assert.deepEqual(ids(deriveListaEResumo(pl, { status: "provisorio" })).sort(), ["2000019000000003", "2000019000000005"]);
  assert.deepEqual(ids(deriveListaEResumo(pl, { status: "devolucao_em_andamento" })), []);
  assert.deepEqual(ids(deriveListaEResumo(pl, { status: "aguardando_confirmacao" })), []);
  const pag = deriveListaEResumo(pl, { limit: 2, page: 3 });
  assert.equal(pag.pagination.total, 5);
  assert.equal(pag.rows.length, 1);
});
