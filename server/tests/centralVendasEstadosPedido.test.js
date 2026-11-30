// server/tests/centralVendasEstadosPedido.test.js
// Estados do pedido (comercial × pagamento × devolução × financeiro), derivados
// só do que o motor já grava. Inclui a evolução: o mesmo pedido relido com
// novos fatos muda de estado (conciliado → provisório) sem regra extra.
const test = require("node:test");
const assert = require("node:assert/strict");
const { estadosDoPedido, contarEstadosFinanceiros } = require("../services/centralVendas/centralVendasEstadosPedido");
const { buildMotorFromOrders, buildCostMap } = require("../services/centralVendas/centralVendasSyncService");
const { buildPedidoContrato } = require("../services/centralVendas/centralVendasService");

const base = { status: "pago", statusOriginal: "paid", valor: 100, receitaEnvio: null, reembolso: null, confianca: "confiavel", posVendaTipo: null, claimIds: [] };

test("pago e completo, sem confirmação financeira ⇒ Cálculo completo (nunca 'conciliado')", () => {
  const e = estadosDoPedido(base);
  assert.deepEqual([e.comercial.rotulo, e.pagamento.rotulo, e.devolucao.rotulo, e.financeiro.codigo], ["Pago", "Pago", "Sem devolução", "calculo_completo"]);
  assert.equal(e.financeiro.rotulo, "Cálculo completo");
  assert.match(e.financeiro.motivos[0], /aguardando conferência no Billing/);
  assert.equal(estadosDoPedido(base, { conciliacaoComissao: "NAO_VERIFICADO" }).financeiro.codigo, "calculo_completo");
  assert.match(estadosDoPedido(base, { conciliacaoComissao: "DIVERGENTE" }).financeiro.motivos[0], /divergência/);
});

test("conciliado só com a comissão conferida no Billing (fonte financeira)", () => {
  const e = estadosDoPedido(base, { conciliacaoComissao: "CONCILIADO" });
  assert.equal(e.financeiro.codigo, "conciliado");
  assert.equal(e.financeiro.rotulo, "Resultado conciliado");
  // evento e cálculo incompleto vencem a conferência
  assert.equal(estadosDoPedido({ ...base, reembolso: 10 }, { conciliacaoComissao: "CONCILIADO" }).financeiro.codigo, "provisorio");
  assert.equal(estadosDoPedido({ ...base, confianca: "bloqueado" }, { conciliacaoComissao: "CONCILIADO" }).financeiro.codigo, "calculo_incompleto");
});

test("reembolso parcial ⇒ valor devolvido exposto e resultado provisório (nunca definitivo, nada presumido)", () => {
  const e = estadosDoPedido({ ...base, statusOriginal: "partially_refunded", reembolso: 30, confianca: "parcial" });
  assert.equal(e.comercial.rotulo, "Pago");
  assert.equal(e.pagamento.codigo, "reembolso_parcial");
  assert.equal(e.pagamento.valorReembolsado, 30);
  assert.equal(e.financeiro.codigo, "provisorio");
  assert.equal(e.financeiro.provisorio, true);
  assert.match(e.financeiro.motivos.join(), /quem bancou ainda não foi comprovado/);
});

test("reembolso do valor todo (ou pedido cancelado) ⇒ Reembolso integral", () => {
  assert.equal(estadosDoPedido({ ...base, reembolso: 100 }).pagamento.codigo, "reembolso_integral");
  assert.equal(estadosDoPedido({ ...base, valor: 90, receitaEnvio: 10, reembolso: 100 }).pagamento.codigo, "reembolso_integral");
  const c = estadosDoPedido({ ...base, status: "cancelado", statusOriginal: "cancelled", reembolso: 40 });
  assert.equal(c.pagamento.codigo, "reembolso_integral");
  assert.equal(c.financeiro.codigo, "fora_do_resultado");
});

test("devolução em andamento e mediação ⇒ fora do resultado até resolver, mas provisório", () => {
  const d = estadosDoPedido({ ...base, status: "com_problema", posVendaTipo: "devolucao" });
  assert.equal(d.devolucao.rotulo, "Devolução em andamento");
  assert.equal(d.financeiro.codigo, "provisorio");
  const m = estadosDoPedido({ ...base, status: "com_problema", posVendaTipo: "mediacao" });
  assert.equal(m.devolucao.rotulo, "Em mediação");
  assert.equal(m.financeiro.codigo, "provisorio");
});

test("devolução concluída ⇒ fora do resultado", () => {
  const e = estadosDoPedido({ ...base, status: "cancelado", statusOriginal: "paid", posVendaTipo: "devolucao" });
  assert.equal(e.devolucao.codigo, "devolucao_concluida");
  assert.equal(e.financeiro.codigo, "fora_do_resultado");
});

test("devolução parcial com quantidades e cancelamento pendente ⇒ provisório", () => {
  const e = estadosDoPedido({ ...base, posVendaTipo: "devolucao_parcial", posVendaQuantidadeComprada: 3, posVendaQuantidadeDevolvida: 1 });
  assert.equal(e.devolucao.rotulo, "Devolução parcial (1 de 3 un.)");
  assert.equal(e.financeiro.codigo, "provisorio");
  // a leitura normaliza "pending_cancel" para "cancelado" (fora do resultado); o estado diz que ainda pode mudar
  const pc = estadosDoPedido({ ...base, status: "cancelado", statusOriginal: "pending_cancel" });
  assert.equal(pc.comercial.rotulo, "Cancelamento pendente");
  assert.equal(pc.financeiro.codigo, "provisorio");
  assert.match(pc.financeiro.motivos[0], /fora do resultado até confirmar/);
});

test("pagamento não aprovado ⇒ Aguardando confirmação financeira; componente sem valor ⇒ Cálculo incompleto", () => {
  assert.equal(estadosDoPedido({ ...base, statusOriginal: "payment_in_process", status: "pendente" }).financeiro.codigo, "aguardando_confirmacao");
  assert.equal(estadosDoPedido({ ...base, confianca: "parcial" }).financeiro.codigo, "calculo_incompleto");
  assert.equal(estadosDoPedido({ ...base, confianca: "bloqueado" }).financeiro.rotulo, "Cálculo incompleto");
});

test("reclamação sem impacto não escala o estado financeiro", () => {
  const e = estadosDoPedido({ ...base, claimIds: ["1"] });
  assert.equal(e.devolucao.codigo, "reclamacao_sem_impacto");
  assert.equal(e.financeiro.codigo, "calculo_completo");
});

test("contagem por estado financeiro", () => {
  const linhas = [base, { ...base, reembolso: 10 }, { ...base, status: "cancelado" }].map((p) => ({ estados: estadosDoPedido(p) }));
  assert.deepEqual(contarEstadosFinanceiros(linhas), { conciliado: 0, calculo_completo: 1, calculo_incompleto: 0, provisorio: 1, aguardando_confirmacao: 0, fora_do_resultado: 1 });
});

// Ponta a ponta: motor → contrato da Central (o que o Portal recebe). O mesmo
// pedido em duas sincronizações: conciliado e, depois do reembolso parcial, provisório.
test("evolução: pedido com cálculo completo volta a provisório quando o ML registra um reembolso parcial", () => {
  const costMap = buildCostMap([{ produto_id: "MLB100", custo_produto: 20, imposto_percentual: 6 }]);
  const freteMap = new Map([["S1", { status: "real", valor: 10, receitaComprador: 0 }]]);
  const order = (o = {}) => ({
    id: 1, status: "paid", seller: { id: 9001 }, pack_id: null, date_created: "2026-11-10T10:00:00.000-03:00",
    shipping: { id: "S1", logistic_type: "cross_docking" },
    order_items: [{ item: { id: "MLB100", seller_sku: "SKU", title: "x" }, quantity: 2, unit_price: 50, sale_fee: 6 }],
    payments: [{ id: 1, status: "approved", transaction_amount: 100 }], ...o,
  });
  const contrato = (o) => {
    const m = buildMotorFromOrders({ orders: [o], costMap, freteMap, clienteSlug: "loja", competencia: "2026-11" });
    const p = m.pedidos[0];
    const linha = { ...p, payload_json: { statusOriginal: p.statusOriginal, posVendaTipo: p.posVendaTipo, claimIds: p.claimIds } };
    return buildPedidoContrato(linha, m.itens, m.componentes);
  };
  const noite1 = contrato(order());
  assert.equal(noite1.estados.financeiro.codigo, "calculo_completo");
  const noite2 = contrato(order({ status: "partially_refunded", payments: [{ id: 1, status: "approved", transaction_amount: 100, transaction_amount_refunded: 25 }] }));
  assert.equal(noite2.estados.financeiro.codigo, "provisorio");
  assert.equal(noite2.estados.pagamento.valorReembolsado, 25);
  assert.equal(noite2.resultado, noite1.resultado, "o resultado não muda: nada é presumido");
});
