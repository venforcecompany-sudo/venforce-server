/* Portal/fechamentos-api-detalhe-financeiro.test.js
 *
 * Modal "Extrato financeiro do pedido" com o detalhamento financeiro
 * (composicaoFinanceira de GET /read/orders/:rowId). Roda o arquivo REAL da
 * página num vm.Context (mesmo padrão de fechamentos-api.test.js) e alimenta
 * o drawer com a composição gerada pelo BACKEND REAL (motor → contrato →
 * detalharPedido), sem fixture escrita à mão:
 *   · sem composicaoFinanceira: o drawer é exatamente o de antes;
 *   · conciliado: preço cheio, quem financiou, comissão bruta/líquida, rebate
 *     incorporado, cálculo do resultado e origem dos valores aparecem;
 *   · composição não coletada: "Não coletado", nunca "R$ 0,00" de desconto;
 *   · divergência e base alterada aparecem; texto do backend é escapado.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const server = path.join(__dirname, "..", "server");
const { buildMotorFromOrders, buildCostMap } = require(path.join(server, "services/centralVendas/centralVendasSyncService"));
const { buildPedidoContrato } = require(path.join(server, "services/centralVendas/centralVendasService"));
const { detalharPedido } = require(path.join(server, "services/centralVendas/centralVendasDetalheFinanceiro"));
const { compararAssinatura } = require(path.join(server, "services/centralVendas/centralVendasBaseCustosAssinatura"));

const src = fs.readFileSync(path.join(__dirname, "fechamentos-api.js"), "utf8");
const fakeEl = (id) => ({ id, hidden: true, innerHTML: "", value: "", disabled: false, dataset: {},
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  setAttribute() {}, removeAttribute() {}, addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; },
  closest() { return null; }, focus() {}, append() {} });
const sandbox = {
  window: { location: { replace() {}, hash: "" }, initLayout: undefined },
  document: { getElementById: fakeEl, querySelectorAll() { return []; }, querySelector() { return null; }, addEventListener() {}, createElement() { return fakeEl("tmp"); },
    body: { classList: { add() {}, remove() {} }, appendChild() {}, removeChild() {} } },
  localStorage: { _s: { "vf-token": "T" }, getItem(k) { return this._s[k] ?? null; }, setItem(k, v) { this._s[k] = v; } },
  fetch: async () => { throw new Error("fetch nao deveria ser chamado"); },
  history: { replaceState() {} }, navigator: {}, CSS: { escape: (s) => s },
  AbortController: function () { this.signal = {}; this.abort = () => {}; }, requestAnimationFrame: (fn) => fn(),
  console, setTimeout, clearTimeout,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(`${src}\n;globalThis.__T__ = { buildOrderDrawerBody, buildOrderModalHead, money };`, sandbox, { filename: "fechamentos-api.js" });
const { buildOrderDrawerBody, buildOrderModalHead, money } = sandbox.__T__;

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ✓ ${label}`); }

// ── pedidos pelo backend real ──
const SELLER = 9001;
const costMap = buildCostMap([{ produto_id: "MLB100", custo_produto: 20, imposto_percentual: 6 }]);
const cob = (sub, v) => ({ charge_info: { detail_id: Number(`8${sub.length}${Math.round(v * 100)}`), detail_amount: v, detail_type: "CHARGE", detail_sub_type: sub, status: null, charge_bonified_id: null, legal_document_status: "PROCESSED" }, sales_info: [{ order_id: 5000001 }], items_info: [{ item_id: "MLB100", order_id: 5000001 }], marketplace_info: { marketplace: "CORE" } });
const order = { id: 5000001, status: "paid", seller: { id: SELLER }, currency_id: "BRL", date_created: "2026-11-10T10:00:00.000-03:00", shipping: { id: "S1", logistic_type: "cross_docking" },
  payments: [{ id: 7001, status: "approved" }], order_items: [{ item: { id: "MLB100", seller_sku: "SKU-<b>1</b>", title: "Fone", variation_id: 555 }, quantity: 1, unit_price: 57.54, sale_fee: 5.47, gross_price: 78 }] };
const evid = new Map([["5000001", {
  descontos: { details: [{ type: "discount", supplier: { funding_mode: "sale_fee" }, items: [{ id: "MLB100", quantity: 1, amounts: { total: 20.46, seller: 19.31 } }] }] },
  billing: { results: [{ order_id: 5000001, payment_info: [{ payment_id: 7001, status: "approved" }], sale_fee: { gross: 6.62, net: 5.47, rebate: 1.15, discount: 0 }, details: [cob("CVVML", 5.42), cob("CVVPRC", 0.05)] }], errors: [] },
}]]);
const freteMap = new Map([["S1", { status: "real", valor: 10, receitaComprador: 0 }]]);
function montar(composicao) {
  const m = buildMotorFromOrders({ orders: [order], costMap, freteMap, clienteSlug: "loja", competencia: "2026-11", composicao });
  const p = buildPedidoContrato(m.pedidos[0], m.itens, m.componentes);
  return { m, p };
}

{
  const { p } = montar(null);
  const html = buildOrderDrawerBody(p, null);
  ok("sem composição: indicadores, composição e auditoria; promoções dizem 'não coletado' sem inventar rebate",
    html.includes("Receita da venda") && html.includes("Lucro de contribuição") && html.includes("Margem de contribuição")
    && html.includes("Composição financeira") && html.includes("Evidências e auditoria") && html.includes("ainda não foram coletados") && !html.includes("Comissão bruta"));
  ok("um sinal só: nunca '− R$ -'", !/− R\$ -/.test(html) && html.includes("− R$ 5,47"));
}

{
  const { m, p } = montar({ clienteContaId: 41, sellerId: SELLER, evidenciasPorPedido: evid });
  const cf = detalharPedido(p, { variacoes: new Map([[m.itens[0].itemId, "555"]]), composicaoColetada: true, composicaoDoPedido: m.pedidos[0].composicaoPromocional,
    baseCustos: compararAssinatura({ baseId: "1", n: 1, hash: "a" }, { baseId: "1", n: 1, hash: "a" }) });
  const cfj = JSON.parse(JSON.stringify(cf));
  const html = buildOrderDrawerBody(p, null, cfj);
  const head = buildOrderModalHead(p, cfj, { MLB100: "http://http2.mlstatic.com/foto.jpg" });
  ok("cabeçalho: pedido, MLB, SKU escapado, variação, quantidade, logística, promoção e foto", head.includes("5000001") && head.includes("MLB100")
    && head.includes("SKU-&lt;b&gt;1&lt;/b&gt;") && !head.includes("<b>1</b>") && head.includes("var. <span class=\"vf-mono\">555</span>") && head.includes("Promoção") && head.includes("foto.jpg"));
  ok("sem foto ⇒ sigla (nunca imagem quebrada)", !buildOrderModalHead(p, cfj, {}).includes("<img"));
  ok("composição: preço cheio, desconto (explicativo) e preço efetivo", html.includes("Preço cheio") && html.includes("R$ 78,00") && html.includes("Preço efetivo (receita da venda)") && html.includes("R$ 57,54"));
  ok("comissão cobrada = líquida (5,47); rebate só explica, nunca soma ao lucro",
    html.includes("Comissão cobrada") && html.includes("− R$ 5,47") && html.includes("Comissão bruta R$ 6,62 − rebate R$ 1,15 = líquida R$ 5,47") && html.includes("nunca é somado ao lucro"));
  ok("promoções: desconto do vendedor e do ML", html.includes("R$ 19,31") && html.includes("R$ 1,15"));
  ok("confiança do cálculo separada da conciliação comprovada", html.includes("Cálculo completo") && html.includes("Comissão conciliada no Billing"));
  ok("base de custos só na auditoria, sem o rótulo 'fora diag'", html.includes("Base de custos igual à usada no cálculo") && !html.includes("fora diag"));
  ok("ledger técnico dentro da auditoria expansível", html.indexOf("<details") < html.indexOf("Ledger financeiro") && html.includes("Preço cheio (informativo)"));
  ok("composição aparece uma vez (sem tabela repetida)", (html.match(/Composição financeira</g) || []).length === 1 && !html.includes("Como o resultado foi calculado"));
  ok("um sinal só no ledger", !/− R\$ -|\+ R\$ -/.test(html));
  ok("informativos sem sinal no ledger (rebate nunca aparece como '+')", !html.includes("+ R$ 1,15") && !html.includes("+ R$ 6,62") && html.includes("− R$ 5,47"));
  ok("nenhum undefined/NaN no HTML", !/undefined|NaN/.test(html + head));
}

{
  const { m, p } = montar({ clienteContaId: 41, sellerId: SELLER, evidenciasPorPedido: null });
  const cf = detalharPedido({ ...p, resultado: 1 }, { composicaoColetada: true, composicaoDoPedido: { estado: "DIVERGENTE", divergencias: ["sale_fee_pedido_difere_do_net"] },
    baseCustos: compararAssinatura({ baseId: "1", n: 1, hash: "a" }, { baseId: "1", n: 1, hash: "b" }) });
  const html = buildOrderDrawerBody(p, null, JSON.parse(JSON.stringify(cf)));
  ok("divergências contadas no resumo da auditoria e listadas", html.includes("divergência(s)") && html.includes("Comissão do pedido diferente da tarifa líquida do Billing") && html.includes("Resultado gravado difere"));
  ok("base alterada vira pendência explicada", html.includes("Base de custos alterada desde o cálculo") && html.includes("nada é recalculado automaticamente"));
  ok("divergência na conciliação aparece como selo", html.includes("Divergência Orders × Billing"));
  ok("m existe (motor rodou)", m.pedidos.length === 1);
}

{
  const { p } = montar(null);
  const semResultado = { ...p, resultado: null, margem: null, confianca: "bloqueado" };
  const html = buildOrderDrawerBody(semResultado, null);
  ok("resultado ausente: LC e MC '—', nunca R$ 0,00", html.includes("sem dados suficientes") && !/Lucro de contribuição<\/span>\s*<span class="vf-kpi__value">R\$ 0,00/.test(html));
}

{
  // Estados do pedido: conciliado × reembolso parcial (provisório, valor devolvido visível, nada presumido).
  const { p } = montar(null);
  const head = buildOrderModalHead(p, null, {});
  const html = buildOrderDrawerBody(p, null);
  ok("pedido pago completo sem conferência financeira: 'Cálculo completo', nunca 'Resultado conciliado'",
    html.includes("Situação do pedido") && html.includes("Devolução / reclamação: Sem devolução") && html.includes("Cálculo completo") && !html.includes("Resultado conciliado"));
  ok("situação financeira só uma vez (não repetida no cabeçalho) e auditoria recolhida",
    !head.includes("Cálculo completo") && (html.match(/— todos os componentes com valor real; aguardando conferência no Billing/g) || []).length === 1 && /<details class="vf-fapi-modal__auditoria">/.test(html) && !/<details[^>]*\bopen\b/.test(html));
  const partial = { ...order, status: "partially_refunded", payments: [{ id: 7001, status: "approved", transaction_amount: 57.54, transaction_amount_refunded: 20 }] };
  const m2 = buildMotorFromOrders({ orders: [partial], costMap, freteMap, clienteSlug: "loja", competencia: "2026-11" });
  const p2 = buildPedidoContrato({ ...m2.pedidos[0], payload_json: { statusOriginal: "partially_refunded" } }, m2.itens, m2.componentes);
  const cf2 = JSON.parse(JSON.stringify(detalharPedido(p2, {})));
  const html2 = buildOrderDrawerBody(p2, null, cf2);
  const head2 = buildOrderModalHead(p2, cf2, {});
  ok("reembolso parcial: selo 'Reembolso parcial', 'Resultado provisório' e o valor devolvido",
    head2.includes("Reembolso parcial") && html2.includes("Resultado provisório") && html2.includes("R$ 20,00 devolvidos ao comprador"));
  ok("reembolso parcial: diz que quem bancou não foi comprovado e que nada foi abatido",
    html2.includes("quem bancou ainda não foi comprovado") && p2.resultado === p.resultado);
  ok("estados sem undefined/NaN", !/undefined|NaN/.test(html2 + head2));
  const { m: m3 } = montar({ clienteContaId: 41, sellerId: SELLER, evidenciasPorPedido: evid });
  const p3 = buildPedidoContrato({ ...m3.pedidos[0], payload_json: { statusOriginal: "paid", composicaoPromocional: m3.pedidos[0].composicaoPromocional } }, m3.itens, m3.componentes);
  ok("comissão conferida no Billing (CONCILIADO) ⇒ 'Resultado conciliado'",
    m3.pedidos[0].composicaoPromocional?.estado === "CONCILIADO" && buildOrderDrawerBody(p3, null).includes("Resultado conciliado"));
  // Pedido em mediação: LC/MC calculados para o pedido, explicitamente fora do consolidado.
  const med = { ...p, status: "com_problema", entraNoResultado: false, posVendaTipo: "mediacao" };
  med.estados = { ...p.estados, devolucao: { codigo: "em_mediacao", rotulo: "Em mediação" }, financeiro: { codigo: "provisorio", rotulo: "Resultado provisório", provisorio: true, motivos: ["em mediação: fora do resultado até a resolução"] } };
  const htmlMed = buildOrderDrawerBody(med, null);
  ok("mediação: LC e MC do pedido marcados 'fora do consolidado' (sem mudar o valor)",
    htmlMed.includes("calculado para o pedido · fora do consolidado") && htmlMed.includes("não entra na margem do período") && htmlMed.includes(money(p.resultado)));
}

console.log(`\nfechamentos-api-detalhe-financeiro.test.js: ${checks} verificações OK`);
