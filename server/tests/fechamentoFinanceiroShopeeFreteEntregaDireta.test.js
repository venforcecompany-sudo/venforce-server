// server/tests/fechamentoFinanceiroShopeeFreteEntregaDireta.test.js
// Frete pago pelo comprador na "Entrega Direta" (Order.all sem Repasse).
//
// Evidência (Renda oficial de nov/2026, valores reais fora do repositório
// público): numa Entrega Direta o comprador pagou o frete, a Shopee cobrou 0
// de frete do vendedor e a Renda ficou exatamente esse valor ACIMA do líquido
// reconstruído. Na logística da Shopee (Shopee Xpress) o frete do comprador
// vai para a transportadora: neutro (Rendas oficiais conferidas no centavo).
//
// Regras provadas aqui, com VALORES SINTÉTICOS:
//   1. Entrega Direta + frete pago pelo comprador => o valor entra no líquido,
//      uma vez por pedido (mesmo com várias linhas), em todos os caminhos sem
//      Repasse (Total global conferido, divergente e ausente);
//   2. Shopee Xpress, Retirada pelo Comprador e modalidade vazia/mista => regra
//      anterior (frete neutro);
//   3. frete grátis (comprador pagou 0) => nenhum crédito: o "Valor estimado
//      do frete" nunca vira receita;
//   4. com Repasse, nada é somado (o repasse já é o líquido);
//   5. cancelados/devolvidos continuam fora da receita.

const assert = require("assert");
const Module = require("module");

const originalLoad = Module._load;
Module._load = function loadWithXlsxStub(request, parent, isMain) {
  if (request === "xlsx") {
    return { utils: { aoa_to_sheet: () => ({}), json_to_sheet: () => ({}) } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const {
  processShopeeFinancialOrders,
  isShopeeSellerDeliveryOption,
  isShopeeSellerDeliveryOrder,
} = require("../services/fechamentoFinanceiro/shopeeOrderAllService");
const { buildShopeeCostMap } = require("../services/fechamentoFinanceiro/shopeePerformanceService");
Module._load = originalLoad;

let checks = 0;
function eq(label, actual, expected) {
  assert.strictEqual(actual, expected, `${label}: ${actual} !== ${expected}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

function linha(id, campos) {
  return {
    "ID do pedido": id,
    "Status do pedido": "Concluído",
    "Status da Devolução / Reembolso": "",
    "Nome do Produto": "Produto " + id,
    "Número de referência SKU": "SKU-" + id,
    "Taxa de transação": 0,
    CMV: 10,
    Imposto: 1,
    ...campos,
  };
}

function run(rows) {
  return processShopeeFinancialOrders({
    salesRowsRaw: rows,
    costMap: buildShopeeCostMap([{ sku: "OUTRO-SKU", custo: 1 }]),
  });
}

// Pedido sintético com frete, PIX, cupom, moedas e incentivo ao mesmo tempo.
//   Total global = 300 − 1 − 50 − 15 − 3,00 (moedas) + 12 (frete) = 243,00
//   Ajuste de ação comercial = (40 − 5) + (45 − 20) = 60 = Cupom + PIX − incentivo
//   Líquido neutro = 243 − 12 + 3 (moedas) + 5 (incentivo) − 25 (taxas) = 214,00
//   Entrega Direta = 214 + 12 (frete do comprador) = 226,00
const BASE = {
  Quantidade: 1, "Preço acordado": 300.00, "Subtotal do produto": 300.00,
  "Cupom do vendedor": 1.00, Cupom: 50.00, "Ajuste por pagamento via PIX": 15.00,
  "Incentivo de cupom": 5.00, "Compensar Moedas Shopee": 300,
  "Ajuste por participação em ação comercial": 60.00,
  "Taxa de comissão bruta": 40.00, "Taxa de comissão líquida": 5.00,
  "Taxa de serviço bruta": 45.00, "Taxa de serviço líquida": 20.00,
  "Taxa de envio pagas pelo comprador": 12.00,
  "Total global": 243.00, "Valor estimado do frete": 12.00,
};
const NEUTRO = 214.00;
const COM_FRETE = 226.00;

const credito = (r) => r.summary.shopeeDirectCompensation.sellerDeliveryShipping;

console.log("\n▸ Modalidade logística");
{
  eq("Entrega Direta é entrega do vendedor", isShopeeSellerDeliveryOption("Entrega Direta"), true);
  eq("grafia em caixa alta/acentuação indiferente", isShopeeSellerDeliveryOption("  ENTREGA DIRETA "), true);
  eq("Shopee Xpress não é", isShopeeSellerDeliveryOption("Shopee Xpress"), false);
  eq("Retirada pelo Comprador não é (sem Renda que comprove)", isShopeeSellerDeliveryOption("Retirada pelo Comprador"), false);
  eq("vazio não é", isShopeeSellerDeliveryOption(""), false);
  eq("pedido misto não é", isShopeeSellerDeliveryOrder([{ shippingOption: "Entrega Direta" }, { shippingOption: "Shopee Xpress" }]), false);
  eq("pedido sem coluna não é", isShopeeSellerDeliveryOrder([{ shippingOption: "" }]), false);
}

console.log("\n▸ Entrega Direta × logística Shopee (Total global conferido)");
{
  const ed = run([linha("ED-1", { ...BASE, "Opção de envio": "Entrega Direta" })]);
  eq("Entrega Direta: frete do comprador entra (214 + 12 = 226,00)", ed.summary.paidRevenueTotal, COM_FRETE);
  eq("Entrega Direta: 1 pedido com crédito de frete", credito(ed).orders, 1);
  eq("Entrega Direta: crédito de 12,00", credito(ed).total, 12.00);
  eq("Entrega Direta: evidência reconstruída", ed.detailedRows[0]["Evidência do líquido"], "reconstruido");
  eq("Entrega Direta: faturamento inalterado", ed.summary.grossRevenueTotal, 300.00);
  eq("Entrega Direta: taxas inalteradas", ed.summary.marketplaceFeesTotal, -25.00);
  eq("Entrega Direta: moedas e incentivo seguem contados", ed.summary.shopeeDirectCompensation.coins.total + ed.summary.shopeeDirectCompensation.couponIncentive.total, 8.00);

  const xp = run([linha("XP-1", { ...BASE, "Opção de envio": "Shopee Xpress" })]);
  eq("Shopee Xpress: frete neutro (214,00)", xp.summary.paidRevenueTotal, NEUTRO);
  eq("Shopee Xpress: nenhum crédito", credito(xp).orders, 0);

  const rc = run([linha("RC-1", { ...BASE, "Opção de envio": "Retirada pelo Comprador" })]);
  eq("Retirada pelo Comprador: regra anterior (214,00)", rc.summary.paidRevenueTotal, NEUTRO);

  const semColuna = run([linha("SC-1", BASE)]);
  eq("sem coluna Opção de envio: regra anterior (214,00)", semColuna.summary.paidRevenueTotal, NEUTRO);
}

console.log("\n▸ Entrega Direta com frete grátis (cupom de frete)");
{
  const gratis = run([linha("ED-FSV", {
    ...BASE, "Opção de envio": "Entrega Direta",
    "Taxa de envio pagas pelo comprador": 0, "Total global": 231.00,
    "Código do Cupom": "FSV-SINTETICO", "Valor estimado do frete": 12.00,
  })]);
  eq("frete grátis: frete estimado não vira receita (214,00)", gratis.summary.paidRevenueTotal, NEUTRO);
  eq("frete grátis: nenhum crédito", credito(gratis).orders, 0);
}

console.log("\n▸ Vários produtos no mesmo pedido");
{
  const multi = run([180, 120].map((subtotal) => linha("ED-MULTI", {
    ...BASE, "Opção de envio": "Entrega Direta",
    "Preço acordado": subtotal, "Subtotal do produto": subtotal,
  })));
  eq("2 linhas: frete contado uma vez (226,00)", multi.summary.paidRevenueTotal, COM_FRETE);
  eq("2 linhas: 1 pedido com crédito", credito(multi).orders, 1);
  eq("2 linhas: crédito 12,00 (não 24,00)", credito(multi).total, 12.00);
  eq("2 linhas: rateio 60/40 → 135,60 + 90,40",
    multi.detailedRows.map((x) => x["Receita líquida"]).join("|"), "135.6|90.4");
}

console.log("\n▸ Total global ausente ou divergente");
{
  const semTg = run([linha("ED-SEMTG", (() => {
    const { "Total global": _tg, ...resto } = BASE;
    return { ...resto, "Opção de envio": "Entrega Direta" };
  })())]);
  eq("sem Total global: mesmo líquido (226,00)", semTg.summary.paidRevenueTotal, COM_FRETE);
  eq("sem Total global: crédito 12,00", credito(semTg).total, 12.00);

  const amp = run([linha("ED-AMP", { ...BASE, "Opção de envio": "Entrega Direta", "Total global": 263.00 })]);
  eq("Total global divergente (AMP +20): mesmo líquido (226,00)", amp.summary.paidRevenueTotal, COM_FRETE);
  eq("Total global divergente: evidência estimada", amp.detailedRows[0]["Evidência do líquido"], "estimado");
  eq("Total global divergente: crédito 12,00", credito(amp).total, 12.00);

  const ampXp = run([linha("XP-AMP", { ...BASE, "Opção de envio": "Shopee Xpress", "Total global": 263.00 })]);
  eq("Shopee Xpress divergente: regra anterior (214,00)", ampXp.summary.paidRevenueTotal, NEUTRO);
}

console.log("\n▸ Repasse informado");
{
  const comRepasse = run([linha("ED-REP", { ...BASE, "Opção de envio": "Entrega Direta", Repasse: 220.00 })]);
  eq("com Repasse: líquido = repasse (220,00), sem crédito somado", comRepasse.summary.paidRevenueTotal, 220.00);
  eq("com Repasse: nenhum crédito declarado", credito(comRepasse).orders, 0);
  eq("com Repasse: evidência comprovada", comRepasse.detailedRows[0]["Evidência do líquido"], "comprovado");
}

console.log("\n▸ Cancelamentos e devoluções");
{
  const cancelado = run([linha("ED-CANC", { ...BASE, "Opção de envio": "Entrega Direta", "Status do pedido": "Cancelado" })]);
  eq("cancelado: fora da receita", cancelado.summary.paidRevenueTotal, 0);
  eq("cancelado: nenhum crédito", credito(cancelado).orders, 0);

  const devolvido = run([linha("ED-DEV", {
    ...BASE, "Opção de envio": "Entrega Direta", "Status da Devolução / Reembolso": "Devolução Concluída",
  })]);
  eq("devolução: fora da receita", devolvido.summary.paidRevenueTotal, 0);
  eq("devolução: contada como devolução", devolvido.summary.orderAllReturnRefundCount, 1);
  eq("devolução: nenhum crédito", credito(devolvido).orders, 0);
}

console.log(`\n✓ ${checks} verificações`);
