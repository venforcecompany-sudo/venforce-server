// Metodologia shopee-api-calculo/2.0 do fechamento Shopee via API
// (classes pelo status real, cupons, cobertura, despesas pendentes).
// Valores SINTÉTICOS; nenhuma rede, nenhum banco.
const assert = require("assert");
const { calcularFechamentoShopeeApi, classificarPedido, faixaCobertura } = require("../services/shopee/fechamento/calculoFinanceiroShopee");
const { buildShopeeCostMap } = require("../services/fechamentoFinanceiro/shopeePerformanceService");

let checks = 0;
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

const costMap = buildShopeeCostMap([
  { "id do item": "1", "id model": "", sku: "", custo: 40, imposto: 10 },
  { "id do item": "2", "id model": "", sku: "", custo: 10, imposto: 10 },
]);
function oi(escrow, itens, extra = {}) {
  const preco = itens.reduce((s, i) => s + i.discounted_price, 0);
  return { escrow_amount: escrow, escrow_amount_after_adjustment: escrow, order_discounted_price: preco, commission_fee: 1, service_fee: 1, items: itens, ...extra };
}
function it(itemId, preco, qtd, cupom = 0) {
  return { item_id: itemId, model_id: 0, item_sku: "", model_sku: "", item_name: `P${itemId}`, discounted_price: preco, quantity_purchased: qtd, discount_from_voucher_seller: cupom };
}
function ped(sn, status, payTime, escrow, extraDet = {}) {
  return { orderSn: sn, statusLista: status, detalhe: { order_sn: sn, order_status: status, currency: "BRL", create_time: 1793600000, pay_time: payTime, ...extraDet }, escrow, escrowOrigem: "batch" };
}

// ─── classes pelo status real ───────────────────────────────────────────────
eq("COMPLETED com preço → concluída", classificarPedido({ status: "COMPLETED", pago: true, precoPedido: 100, escrowLiquido: 80, devolucoes: 0 }), "concluida");
eq("COMPLETED com preço zerado → devolução integral", classificarPedido({ status: "COMPLETED", pago: true, precoPedido: 0, escrowLiquido: -12, devolucoes: 1 }), "devolucaoIntegral");
eq("COMPLETED, devolução e escrow 0 → devolução integral", classificarPedido({ status: "COMPLETED", pago: true, precoPedido: 50, escrowLiquido: 0, devolucoes: 1 }), "devolucaoIntegral");
eq("TO_RETURN → devolução em andamento", classificarPedido({ status: "TO_RETURN", pago: true, precoPedido: 50, escrowLiquido: 40, devolucoes: 1 }), "devolucaoEmAndamento");
eq("CANCELLED pago → cancelada paga", classificarPedido({ status: "CANCELLED", pago: true }), "canceladaPaga");
eq("CANCELLED sem pagamento → cancelada não paga", classificarPedido({ status: "CANCELLED", pago: false }), "canceladaNaoPaga");
eq("UNPAID → não paga", classificarPedido({ status: "UNPAID", pago: false }), "naoPaga");
eq("TO_CONFIRM_RECEIVE → em andamento (repasse liberado não muda a classe)", classificarPedido({ status: "TO_CONFIRM_RECEIVE", pago: true, precoPedido: 10, escrowLiquido: 8, devolucoes: 0 }), "emAndamento");
eq("faixas de cobertura", [faixaCobertura(100), faixaCobertura(95), faixaCobertura(94.99), faixaCobertura(80), faixaCobertura(79.9), faixaCobertura(null)], ["utilizavel", "utilizavel", "parcial", "parcial", "nao_representativa", "sem_receita"]);

// ─── cupons, MC sobre receita após cupons, faturamento comercial × pago ─────
{
  const snapshot = {
    competencia: "2026-11",
    liberacoes: { disponivel: true, liberacoes: { A: { payoutAmount: 80 } } },
    erros: [], avisos: [],
    pedidos: [
      ped("A", "COMPLETED", 1793600100, { order_income: oi(80, [it(1, 100, 1, 10)]) }), // concluída, liquidada, cupom 10
      ped("B", "SHIPPED", 1793600100, { order_income: oi(16, [it(2, 20, 1)]) }), // em andamento
      ped("C", "CANCELLED", 1793600100, { order_income: oi(0, [it(1, 100, 1)]) }), // cancelada paga
      ped("D", "CANCELLED", 0, { order_income: oi(0, [it(1, 70, 1, 5)]) }), // cancelada não paga
    ],
  };
  const r = calcularFechamentoShopeeApi({ snapshot, costMap, ajustes: { ads: "" } });
  const s = r.summary;
  const x = s.shopee;
  eq("bruto comercial: todos os pedidos, antes/após cupons", [x.faturamentoBrutoComercial.pedidos, x.faturamentoBrutoComercial.antesCupons, x.faturamentoBrutoComercial.aposCupons], [4, 290, 275]);
  eq("faturamento pago: só com pay_time", [x.faturamentoPago.pedidos, x.faturamentoPago.antesCupons, x.faturamentoPago.aposCupons], [3, 220, 210]);
  eq("receita concluída após cupons", s.grossRevenueTotal, 90);
  // LC = 80 − 40 − 10 (imposto sobre o preço ANTES do cupom) = 30; MC = 30 / 90
  eq("LC = repasse − CMV − imposto (antes do cupom)", s.contributionProfitTotal, 30);
  eq("MC sobre a receita após cupons", Math.round(s.contributionMarginCalculated * 10000) / 10000, 0.3333);
  eq("em andamento à parte: 16 − 10 − 2", x.emAndamento.lc, 4);
  eq("repasse liquidado × previsto (concluídas)", [s.repasseLiquidadoTotal, s.repassePrevistoTotal], [80, 0]);
  eq("despesas não informadas ⇒ resultado final pendente", [s.finalResult, x.despesasPendentes], [null, ["Ads", "taxa Venforce", "FULL"]]);
  eq("cobertura 100% ⇒ utilizável, status calculado", [s.calculatedCoveragePercent, s.coberturaCustos, s.statusResultado], [100, "utilizavel", "calculado"]);

  const comDespesas = calcularFechamentoShopeeApi({ snapshot, costMap, ajustes: { ads: 5, venforce: 3, fullCost: 0 } }).summary;
  eq("resultado final com as 3 despesas informadas (FULL 0 explícito)", comDespesas.finalResult, 22);
}

// ─── mês histórico com custo ausente: nunca representativo ──────────────────
{
  const snapshot = {
    competencia: "2025-12",
    liberacoes: { disponivel: true, liberacoes: {} },
    erros: [], avisos: [],
    pedidos: [
      ped("E", "COMPLETED", 1, { order_income: oi(80, [it(1, 100, 1)]) }),
      ped("F", "COMPLETED", 1, { order_income: oi(400, [it(9, 500, 1)]) }), // item 9 sem custo
    ],
  };
  const r = calcularFechamentoShopeeApi({ snapshot, costMap });
  const s = r.summary;
  eq("custo ausente não vira zero: receita sem custo preservada", [s.revenueWithCost, s.revenueWithoutCost], [100, 500]);
  eq("LC só da receita com custo", s.contributionProfitTotal, 30);
  eq("cobertura 16,67% ⇒ não representativa", [s.calculatedCoveragePercent, s.coberturaCustos], [16.67, "nao_representativa"]);
  eq("não representativa é pendência bloqueante ⇒ provisório", [r.pendencias.some((p) => p.codigo === "COBERTURA_NAO_REPRESENTATIVA" && p.severidade === "bloqueante"), s.statusResultado], [true, "provisorio"]);
  eq("custo ausente listado com a receita", r.unmatchedCosts[0].receita, 500);
}

// ─── extração incompleta nunca é definitiva ─────────────────────────────────
{
  const r = calcularFechamentoShopeeApi({
    snapshot: { competencia: "2026-11", cobertura: { pedidosListados: 3, pedidosNoSnapshot: 2 }, liberacoes: { disponivel: true, liberacoes: {} }, erros: [], avisos: [], pedidos: [] },
    costMap,
  });
  eq("extração incompleta ⇒ bloqueante + provisório", [r.pendencias.some((p) => p.codigo === "EXTRACAO_INCOMPLETA"), r.summary.statusResultado], [true, "provisorio"]);
}

console.log(`\n${checks} verificações ok`);
