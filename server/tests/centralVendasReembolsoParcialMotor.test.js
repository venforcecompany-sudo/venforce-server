// server/tests/centralVendasReembolsoParcialMotor.test.js
//
// Devolução PARCIAL no motor da Central (doc 12 §7.5): o pedido continua no
// resultado com a receita cheia e parte do valor voltou ao comprador. Quem
// bancou (vendedor × Mercado Livre) NÃO vem na Orders API, então nada é
// presumido:
//   · o resultado e a margem do pedido NÃO mudam (nem abatido, nem "ML pagou");
//   · o pedido deixa de ser "confiável" (parcial) e ganha a pendência
//     reembolso_parcial_nao_atribuido;
//   · o componente cancelamento_reembolso continua fora do resultado, com o texto
//     certo (o anterior dizia "a receita já é excluída", falso aqui);
//   · pedido cancelado com reembolso: comportamento idêntico ao de antes.
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildMotorFromOrders, buildCostMap } = require("../services/centralVendas/centralVendasSyncService");

const costMap = buildCostMap([{ produto_id: "MLB100", custo_produto: 20, imposto_percentual: 6 }]);
const pedido = (id, o = {}) => ({
  id, status: "paid", seller: { id: 9001 }, pack_id: null, date_created: "2026-11-10T10:00:00.000-03:00",
  shipping: { id: `S${id}`, logistic_type: "cross_docking" },
  order_items: [{ item: { id: "MLB100", seller_sku: "SKU", title: "x" }, quantity: 2, unit_price: 50, sale_fee: 6 }],
  payments: [{ id: 1, status: "approved", transaction_amount: 100 }],
  ...o,
});
const freteMap = new Map([["S1", { status: "real", valor: 10, receitaComprador: 0 }], ["S2", { status: "real", valor: 10, receitaComprador: 0 }], ["S3", { status: "real", valor: 10, receitaComprador: 0 }]]);
const motor = (orders) => buildMotorFromOrders({ orders, costMap, freteMap, clienteSlug: "loja", competencia: "2026-11" });

test("devolução parcial: resultado igual ao do pedido sem devolução; confiança parcial; pendência explícita", () => {
  const sem = motor([pedido(1)]).pedidos[0];
  const m = motor([pedido(1, { status: "partially_refunded", payments: [{ id: 1, status: "approved", transaction_amount: 100, transaction_amount_refunded: 50 }] })]);
  const p = m.pedidos[0];
  assert.equal(p.resultado, sem.resultado, "nada abatido nem acrescentado: quem bancou não é comprovado");
  assert.equal(p.margemContribuicaoPercentual, sem.margemContribuicaoPercentual);
  assert.equal(p.faturamento, sem.faturamento);
  assert.equal(sem.confianca, "confiavel");
  assert.equal(p.confianca, "parcial");
  assert.ok(p.pendencias.includes("reembolso_parcial_nao_atribuido"));
  assert.equal(p.reembolso, 50);
  const comp = m.componentes.find((c) => c.tipo === "cancelamento_reembolso");
  assert.equal(comp.valor, -50);
  assert.match(comp.obs, /segue no Resultado Parcial com a receita cheia/);
  assert.match(comp.obs, /nada foi abatido nem presumido/);
});

test("pedido pago com reembolso informado (status ainda paid) ⇒ mesma regra (o valor é fato, o financiador não)", () => {
  const p = motor([pedido(2, { payments: [{ id: 2, status: "approved", transaction_amount: 100, transaction_amount_refunded: 10 }] })]).pedidos[0];
  assert.equal(p.confianca, "parcial");
  assert.ok(p.pendencias.includes("reembolso_parcial_nao_atribuido"));
});

test("pedido bloqueado (sem custo) com devolução parcial continua bloqueado — a regra nunca melhora a confiança", () => {
  const m = buildMotorFromOrders({ orders: [pedido(1, { status: "partially_refunded", payments: [{ id: 1, status: "approved", transaction_amount: 100, transaction_amount_refunded: 50 }] })], costMap: buildCostMap([]), freteMap, clienteSlug: "loja", competencia: "2026-11" });
  assert.equal(m.pedidos[0].confianca, "bloqueado");
  assert.ok(m.pedidos[0].pendencias.includes("reembolso_parcial_nao_atribuido"));
});

test("cancelado com reembolso: igual a antes (fora do resultado, sem a pendência nova, texto antigo)", () => {
  const m = motor([pedido(3, { status: "cancelled", payments: [{ id: 3, status: "refunded", transaction_amount: 100, transaction_amount_refunded: 100 }] })]);
  const p = m.pedidos[0];
  assert.ok(!p.pendencias.includes("reembolso_parcial_nao_atribuido"));
  assert.match(m.componentes.find((c) => c.tipo === "cancelamento_reembolso").obs, /a receita do pedido ja e excluida/);
});

test("sem reembolso: nada muda (nenhum componente, nenhuma pendência)", () => {
  const m = motor([pedido(1)]);
  assert.equal(m.componentes.filter((c) => c.tipo === "cancelamento_reembolso").length, 0);
  assert.deepEqual(m.pedidos[0].pendencias, []);
});

test("totais do resumo: faturamento e resultado iguais; só a cobertura confiável muda", () => {
  const sem = motor([pedido(1), pedido(2)]);
  const com = motor([pedido(1), pedido(2, { status: "partially_refunded", payments: [{ id: 2, status: "approved", transaction_amount: 100, transaction_amount_refunded: 30 }] })]);
  assert.equal(com.resumo.faturamento, sem.resumo.faturamento);
  assert.equal(com.resumo.lucroContribuicao, sem.resumo.lucroContribuicao);
  assert.ok(com.resumo.receitaConfiavel < sem.resumo.receitaConfiavel);
});
