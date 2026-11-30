// server/tests/centralVendasComposicaoColeta.test.js
//
// E8 — coleta de Discounts e Billing no sync da Central, com ML e banco FALSOS.
// Fixtures sintéticas no formato dos testes da composição (ids fictícios).
// Foco: orçamento nunca ultrapassado, parada no 1º limite (inclusive 429
// embrulhado em 400), pausa global respeitada, carry-over sem nova chamada,
// reaproveitamento dos descontos do Sentinel, ausente ≠ "sem desconto", e o
// REBATE já incorporado à tarifa líquida NUNCA somado de novo.
process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/teste-sem-banco";
const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../services/centralVendas/centralVendasComposicaoColeta");
const { comporPedido } = require("../services/centralVendas/centralVendasComposicaoPromocional");
const coletorSentinel = require("../services/sentinel/sentinelConciliacaoColetor");

const SELLER = 9001;
const AGORA = Date.parse("2026-11-30T12:00:00Z");
const ENV = { CENTRAL_VENDAS_COMPOSICAO_COLETA_INTERVALO_MS: "0" };

const pedido = (id, o = {}) => ({
  id, status: "paid", seller: { id: SELLER }, date_closed: "2026-11-20T10:00:00Z", date_created: "2026-11-20T10:00:00Z",
  buyer: { id: 1, nickname: "COMPRADOR" },
  order_items: [{ item: { id: "MLB100", variation_id: null }, quantity: 1, unit_price: 57.54, sale_fee: 5.47, gross_price: 78 }],
  payments: [{ id: Number(`7${id}`), status: "approved", transaction_amount: 57.54 }],
  ...o,
});
const cobranca = (id, sub, valor, doc = "PROCESSED") => ({
  charge_info: { detail_id: Number(`9${id}${sub.length}`), detail_amount: valor, detail_type: "CHARGE", detail_sub_type: sub, status: null, charge_bonified_id: null, legal_document_status: doc },
  sales_info: [{ order_id: id }], items_info: [{ item_id: "MLB100", order_id: id }], marketplace_info: { marketplace: "CORE" },
  payer_info: { payer_nickname: "COMPRADOR", state_name: "SP" },
});
const registroBilling = (id, { gross = 6.62, net = 5.47, rebate = 1.15, doc = "PROCESSED" } = {}) => ({
  order_id: id, payment_info: [{ payment_id: Number(`7${id}`), status: "approved" }],
  sale_fee: { gross, net, rebate, discount: 0 }, details: [cobranca(id, "CVVML", net - 0.05, doc), cobranca(id, "CVVPRC", 0.05, doc)],
});
const descontosResp = { details: [{ type: "discount", supplier: { funding_mode: "sale_fee" }, items: [{ id: "MLB100", quantity: 1, amounts: { total: 20.46, seller: 19.31 } }] }] };

// ML falso: rotas por prefixo; registra os paths chamados.
function mlFalso(rotas, chamadas) {
  return async (_clienteId, path) => {
    chamadas.push(path);
    for (const [prefixo, resp] of rotas) if (path.startsWith(prefixo)) return typeof resp === "function" ? resp(path) : resp;
    return { ok: false, status: 404, data: {} };
  };
}
const billingDe = (...ids) => (path) => {
  const pedidos = decodeURIComponent(path.split("order_ids=")[1] || "").split(",");
  return { ok: true, status: 200, data: { results: pedidos.filter((p) => ids.includes(p)).map((p) => registroBilling(p)), errors: [] } };
};

// Banco falso: imports/pedidos anteriores, descontos do Sentinel, pausa e gravações da pausa.
function dbFalso({ anteriores = {}, sentinel = {}, pausaAte = null, falha = false } = {}) {
  const escritas = [];
  return {
    escritas,
    async query(sql, params) {
      if (falha) throw new Error("conexão caiu");
      if (sql.includes("to_regclass")) return { rows: [{ ok: false }] };
      if (sql.includes("FROM central_vendas_imports")) return { rows: Object.keys(anteriores).length ? [{ id: 10 }] : [] };
      if (sql.includes("composicaoEvidencia")) return { rows: Object.entries(anteriores).map(([pedido_id, ev]) => ({ pedido_id, ev })) };
      if (sql.includes("FROM sentinel_conciliacao_comissao")) return { rows: Object.entries(sentinel).map(([pedido_id, d]) => ({ pedido_id, descontos_min: d, descontos_consultado_em: "2026-11-25T00:00:00Z" })) };
      if (sql.includes("SELECT pausado_ate")) return { rows: pausaAte ? [{ pausado_ate: pausaAte }] : [] };
      escritas.push({ sql, params });
      return { rows: [], rowCount: 1 };
    },
  };
}
const coletar = (o) => c.coletarEvidencias({ clienteId: 1, clienteContaId: 41, sellerId: SELLER, competencias: ["2026-11"], agora: () => AGORA, dormir: async () => {}, env: ENV, ...o });
const compor = (order, ev) => comporPedido({ pedido: order, conta: { clienteContaId: 41, sellerId: SELLER }, descontos: ev?.descontos ?? null, billing: ev?.billing ?? null, origemBilling: ev?.billing ? { contaId: 41 } : null });

test("reaproveita as funções do Sentinel (lote 60 igual)", () => {
  assert.equal(coletorSentinel.LOTE_MAX_ML, 60);
});

test("pedidos novos: 1 Billing em lote + 1 /discounts por pedido; rebate incorporado ⇒ crédito 0 (nunca somado)", async () => {
  const ch = [];
  const orders = ["101", "102"].map((id) => pedido(id));
  const r = await coletar({ db: dbFalso(), orders, mlFetchBase: mlFalso([["/billing", billingDe("101", "102")], ["/orders/", { ok: true, status: 200, data: descontosResp }]], ch) });
  assert.deepEqual(r.estat.chamadas, { billing: 1, discounts: 2, total: 3, maximo: 20 }, "orçamento = piso (demanda 3 < 20)");
  assert.equal(r.evidenciasPorPedido.size, 2);
  for (const o of orders) {
    const comp = compor(o, r.evidenciasPorPedido.get(o.id));
    assert.equal(comp.comissao.naturezaNoMotor, "liquida_comprovada");
    assert.equal(comp.rebate.incorporadoNaComissao, "comprovado");
    assert.equal(comp.creditoAdicionalComprovado.centavos, 0, "rebate já está na tarifa líquida: nada a somar");
    assert.equal(comp.efeitoNoResultadoOficial, "nenhum");
  }
  const texto = JSON.stringify([...r.evidenciasPorPedido.values()].map((e) => e.registro));
  assert.ok(!/COMPRADOR|payer|state_name/.test(texto), "registro sem dado de comprador");
});

test("tarifa do pedido = bruta (gross ≠ net) ⇒ crédito comprovado = gross − net, nunca o rebate somado ao líquido", async () => {
  const ch = [];
  const o = pedido("201", { order_items: [{ item: { id: "MLB100", variation_id: null }, quantity: 1, unit_price: 57.54, sale_fee: 6.62, gross_price: 78 }] });
  const r = await coletar({ db: dbFalso(), orders: [o], mlFetchBase: mlFalso([["/billing", billingDe("201")], ["/orders/", { ok: true, status: 200, data: descontosResp }]], ch) });
  const comp = compor(o, r.evidenciasPorPedido.get("201"));
  assert.equal(comp.comissao.naturezaNoMotor, "bruta_comprovada");
  assert.equal(comp.creditoAdicionalComprovado.centavos, 115);
});

test("carry-over: mesmo pedido, documento definitivo ⇒ nenhuma chamada e a mesma composição", async () => {
  const ch = [];
  const o = pedido("301");
  const r1 = await coletar({ db: dbFalso(), orders: [o], mlFetchBase: mlFalso([["/billing", billingDe("301")], ["/orders/", { ok: true, status: 200, data: descontosResp }]], ch) });
  const reg = r1.evidenciasPorPedido.get("301").registro;
  const ch2 = [];
  const r2 = await coletar({ db: dbFalso({ anteriores: { 301: reg } }), orders: [o], mlFetchBase: mlFalso([], ch2) });
  assert.equal(ch2.length, 0);
  assert.equal(r2.estat.reaproveitados, 1);
  assert.deepEqual(compor(o, r2.evidenciasPorPedido.get("301")), compor(o, r1.evidenciasPorPedido.get("301")));
});

test("carry-over invalidado: o pedido mudou (reembolso) ⇒ coleta de novo", async () => {
  const o = pedido("401");
  const reg = c.registro({ hash: c.hashDoPedido(o), billing: c.compactarBilling(registroBilling("401")), billingEm: "2026-11-29T00:00:00Z", descontos: descontosResp, descontosEm: "2026-11-29T00:00:00Z", origemDescontos: "discounts_api" });
  const mudou = pedido("401", { payments: [{ id: 7401, status: "approved", transaction_amount: 57.54, transaction_amount_refunded: 10 }] });
  const ch = [];
  await coletar({ db: dbFalso({ anteriores: { 401: reg } }), orders: [mudou], mlFetchBase: mlFalso([["/billing", billingDe("401")], ["/orders/", { ok: true, status: 200, data: descontosResp }]], ch) });
  assert.equal(ch.length, 2);
});

test("documento PROCESSING antigo ⇒ só o Billing é reconsultado (descontos reaproveitados)", async () => {
  const o = pedido("501");
  const reg = c.registro({ hash: c.hashDoPedido(o), billing: c.compactarBilling(registroBilling("501", { doc: "PROCESSING" })), billingEm: "2026-11-28T00:00:00Z", descontos: descontosResp, descontosEm: "2026-11-28T00:00:00Z", origemDescontos: "discounts_api" });
  const ch = [];
  await coletar({ db: dbFalso({ anteriores: { 501: reg } }), orders: [o], mlFetchBase: mlFalso([["/billing", billingDe("501")]], ch) });
  assert.deepEqual(ch.map((p) => p.split("?")[0]), ["/billing/integration/group/ML/order/details"]);
});

test("descontos que o Sentinel já guardou ⇒ sem /discounts; só o Billing", async () => {
  const ch = [];
  const r = await coletar({ db: dbFalso({ sentinel: { 601: coletorSentinel.compactarDescontos(descontosResp) } }), orders: [pedido("601")], mlFetchBase: mlFalso([["/billing", billingDe("601")]], ch) });
  assert.equal(ch.length, 1);
  assert.equal(r.estat.descontosDoSentinel, 1);
  assert.equal(compor(pedido("601"), r.evidenciasPorPedido.get("601")).comissao.naturezaNoMotor, "liquida_comprovada");
});

test("429 embrulhado em 400 no Billing ⇒ para tudo, registra a pausa global, nenhum pedido ganha evidência", async () => {
  const ch = [];
  const db = dbFalso();
  const r = await coletar({ db, orders: [pedido("701"), pedido("702")], mlFetchBase: mlFalso([["/billing", { ok: false, status: 400, data: { status: 400, message: "Http status error with code 429" } }]], ch) });
  assert.equal(ch.length, 1);
  assert.equal(r.estat.parada, "limite");
  assert.equal(r.evidenciasPorPedido.size, 0);
  assert.ok(db.escritas.some((e) => e.sql.includes("INSERT INTO sentinel_conciliacao_controle")));
});

test("pausa de 429 vigente (do Sentinel ou de outra conta) ⇒ zero chamadas", async () => {
  const ch = [];
  const r = await coletar({ db: dbFalso({ pausaAte: "2026-11-30T13:00:00Z" }), orders: [pedido("801")], mlFetchBase: mlFalso([], ch) });
  assert.equal(ch.length, 0);
  assert.equal(r.estat.parada, "pausa_429_vigente");
});

test("orçamento: nunca passa do máximo; o que não coube fica sem evidência (NAO_VERIFICADO)", async () => {
  const ch = [];
  const ids = Array.from({ length: 10 }, (_, i) => String(900 + i));
  const r = await coletar({ db: dbFalso(), env: { ...ENV, CENTRAL_VENDAS_COMPOSICAO_COLETA_MAX_CHAMADAS: "4" }, orders: ids.map((id) => pedido(id)),
    mlFetchBase: mlFalso([["/billing", billingDe(...ids)], ["/orders/", { ok: true, status: 200, data: descontosResp }]], ch) });
  assert.ok(ch.length <= 4);
  assert.equal(r.estat.parada, "orcamento");
  assert.equal(r.evidenciasPorPedido.size, 3);
  const semEv = ids.find((id) => !r.evidenciasPorPedido.has(id));
  assert.equal(compor(pedido(semEv), null).estado, "NAO_VERIFICADO");
});

test("/discounts 404 ⇒ marcador (nunca 'sem desconto'): não comprova a tarifa", async () => {
  const ch = [];
  const r = await coletar({ db: dbFalso(), orders: [pedido("1001")], mlFetchBase: mlFalso([["/billing", billingDe("1001")], ["/orders/", { ok: false, status: 404, data: {} }]], ch) });
  const ev = r.evidenciasPorPedido.get("1001");
  assert.deepEqual(ev.descontos, { indisponivel_http: 404 });
  assert.notEqual(compor(pedido("1001"), ev).comissao.naturezaNoMotor, "liquida_comprovada");
});

test("errors[] apontando um pedido do lote ⇒ só ele fica sem Billing", async () => {
  const ch = [];
  const fetch = mlFalso([["/billing", { ok: true, status: 200, data: { results: [registroBilling("1101")], errors: [{ order_id: "1102", message: "x" }] } }], ["/orders/", { ok: true, status: 200, data: descontosResp }]], ch);
  const r = await coletar({ db: dbFalso(), orders: [pedido("1101"), pedido("1102")], mlFetchBase: fetch });
  assert.ok(r.evidenciasPorPedido.get("1101").billing);
  assert.equal(r.evidenciasPorPedido.has("1102"), false);
});

test("pedido sem registro no Billing ⇒ sem /discounts (não concluiria) e billing lido-vazio", async () => {
  const ch = [];
  const r = await coletar({ db: dbFalso(), orders: [pedido("1201")], mlFetchBase: mlFalso([["/billing", billingDe()]], ch) });
  assert.equal(ch.length, 1);
  assert.deepEqual(r.evidenciasPorPedido.get("1201").billing, { results: [], errors: [] });
});

test("pedido recente (< maturidade) não é consultado", async () => {
  const ch = [];
  const recente = pedido("1301", { date_closed: "2026-11-30T10:00:00Z" });
  await coletar({ db: dbFalso(), orders: [recente], mlFetchBase: mlFalso([], ch) });
  assert.equal(ch.length, 0);
});

test("token expirado (401) ⇒ para sem refresh; banco caído ⇒ nunca lança", async () => {
  const ch = [];
  const r = await coletar({ db: dbFalso(), orders: [pedido("1401")], mlFetchBase: mlFalso([["/billing", { ok: false, status: 401, data: {} }]], ch) });
  assert.equal(r.estat.parada, "token");
  assert.equal(ch.length, 1);
  const r2 = await coletar({ db: dbFalso({ falha: true }), orders: [pedido("1402")], mlFetchBase: mlFalso([], []) });
  assert.equal(r2.evidenciasPorPedido.size, 0);
  assert.match(r2.estat.erro, /conexão caiu/);
});

test("noRefresh sempre: o cliente do Sentinel força noRefresh em toda chamada", async () => {
  const opcoes = [];
  await coletar({ db: dbFalso(), orders: [pedido("1501")], mlFetchBase: async (_c, path, opt) => { opcoes.push(opt); return path.startsWith("/billing") ? billingDe("1501")(path) : { ok: true, status: 200, data: descontosResp }; } });
  assert.ok(opcoes.length && opcoes.every((o) => o.noRefresh === true));
});

test("flag: desligada por padrão; ligada só para as contas listadas", () => {
  assert.equal(c.isColetaHabilitada({ clienteContaId: 41 }, {}), false);
  assert.equal(c.isColetaHabilitada({ clienteContaId: 41 }, { CENTRAL_VENDAS_COMPOSICAO_COLETA: "true", CENTRAL_VENDAS_COMPOSICAO_COLETA_CONTAS: "21,41" }), true);
  assert.equal(c.isColetaHabilitada({ clienteContaId: 248 }, { CENTRAL_VENDAS_COMPOSICAO_COLETA: "true", CENTRAL_VENDAS_COMPOSICAO_COLETA_CONTAS: "21,41" }), false);
});

test("registro compacto: ~1 KB por pedido com 2 cobranças (teto do teste 1,1 KB)", () => {
  const o = pedido("1601");
  const reg = c.registro({ hash: c.hashDoPedido(o), billing: c.compactarBilling(registroBilling("1601")), billingEm: "2026-11-30T00:00:00Z", descontos: coletorSentinel.compactarDescontos(descontosResp), descontosEm: "2026-11-30T00:00:00Z", origemDescontos: "discounts_api" });
  assert.ok(JSON.stringify(reg).length < 1100, `tamanho ${JSON.stringify(reg).length}`);
});

test("compactar o Billing não muda a conclusão: cru × compacto ⇒ composição idêntica (vários cenários)", () => {
  const casos = [
    [pedido("1701"), registroBilling("1701")],
    [pedido("1702"), registroBilling("1702", { doc: "PROCESSING" })],
    [pedido("1703", { order_items: [{ item: { id: "MLB100", variation_id: null }, quantity: 1, unit_price: 57.54, sale_fee: 6.62, gross_price: 78 }] }), registroBilling("1703")],
    [pedido("1704"), { ...registroBilling("1704"), details: [cobranca("1704", "CVVML", 5.42), { ...cobranca("1704", "XYZ", 1), marketplace_info: {} }] }],
    [pedido("1705"), { ...registroBilling("1705"), sale_fee: { gross: 6.62, net: null, rebate: 1.15, discount: 0 } }],
  ];
  for (const [o, cru] of casos) {
    const a = compor(o, { billing: { results: [cru], errors: [] }, descontos: descontosResp });
    const b = compor(o, { billing: { results: [c.compactarBilling(cru)], errors: [] }, descontos: descontosResp });
    assert.deepEqual(b, a, `pedido ${o.id}`);
  }
});

test("fila: mais recente primeiro — com orçamento curto, o pedido novo é coletado e o antigo fica para depois", async () => {
  const ch = [];
  const antigo = pedido("1801", { date_closed: "2026-11-02T10:00:00Z" });
  const novo = pedido("1802", { date_closed: "2026-11-29T10:00:00Z" });
  const r = await coletar({ db: dbFalso(), env: { ...ENV, CENTRAL_VENDAS_COMPOSICAO_COLETA_MAX_CHAMADAS: "2" }, orders: [antigo, novo],
    mlFetchBase: mlFalso([["/billing", billingDe("1801", "1802")], ["/orders/", { ok: true, status: 200, data: descontosResp }]], ch) });
  assert.ok(r.evidenciasPorPedido.has("1802"));
  assert.equal(r.evidenciasPorPedido.has("1801"), false);
});

test("prioridade: alterado/evento > promoção > recente > acumulado > cancelado (mesma data no acumulado)", () => {
  const cfg = c.configuracao(ENV);
  const semPromo = (id, o = {}) => pedido(id, { order_items: [{ item: { id: "MLB100" }, quantity: 1, unit_price: 50, sale_fee: 5 }], ...o });
  const orders = [
    semPromo("1", { date_closed: "2026-11-05T10:00:00Z" }), // acumulado
    semPromo("2", { date_closed: "2026-11-05T10:00:00Z", status: "cancelled" }),
    semPromo("3", { date_closed: "2026-11-29T10:00:00Z" }), // recente (< 72 h)
    pedido("4", { date_closed: "2026-11-04T10:00:00Z" }), // promoção (gross_price > unit_price)
    semPromo("5", { date_closed: "2026-11-03T10:00:00Z", payments: [{ id: 5, status: "approved", transaction_amount: 50, transaction_amount_refunded: 10 }] }), // evento
    semPromo("6", { date_closed: "2026-11-02T10:00:00Z" }), // alterado (hash do registro anterior difere)
  ];
  const anteriores = new Map([["6", { v: 1, h: "outro", b: null, be: "2026-11-03T00:00:00Z", d: null, de: null, od: null }]]);
  const { fila } = c.planejar({ orders, anteriores, sentinel: new Map(), agoraMs: AGORA, cfg });
  assert.deepEqual(fila.map((f) => [f.id, c.PRIORIDADES[f.prioridade]]), [
    ["5", "alterado_ou_evento"], ["6", "alterado_ou_evento"], ["4", "promocao"], ["3", "recente_ou_reconsulta"], ["1", "acumulado"], ["2", "cancelado"],
  ]);
});

test("orçamento proporcional ao volume: conta pequena drena tudo; conta grande mantém os novos e drena o acumulado em ~7 noites", () => {
  const cfg = c.configuracao(ENV);
  const item = (prioridade) => ({ prioridade, precisaBilling: true, precisaDescontos: true });
  // pequena: 12 pedidos acumulados ⇒ custo 13 < piso 20 ⇒ 20 (drena tudo)
  assert.equal(c.orcamentoDaConta(Array.from({ length: 12 }, () => item(3)), cfg), 20);
  // grande: 46 novos (custo 47) + 1.200 acumulados (custo 1.220 ⇒ /7 = 175) ⇒ 222, abaixo do teto 250
  const grande = [...Array.from({ length: 46 }, () => item(2)), ...Array.from({ length: 1200 }, () => item(3))];
  assert.equal(c.orcamentoDaConta(grande, cfg), 47 + Math.ceil(1220 / 7));
  // teto vale sempre
  assert.equal(c.orcamentoDaConta(grande, c.configuracao({ CENTRAL_VENDAS_COMPOSICAO_COLETA_MAX_CHAMADAS: "100" })), 100);
});

test("retomada e idempotência: a 2ª coleta do mesmo conjunto só busca o que ficou de fora (nada repetido)", async () => {
  const ids = Array.from({ length: 30 }, (_, i) => String(3000 + i));
  const orders = ids.map((id) => pedido(id));
  const rotas = (ch) => mlFalso([["/billing", billingDe(...ids)], ["/orders/", { ok: true, status: 200, data: descontosResp }]], ch);
  const ch1 = [];
  const env = { ...ENV, CENTRAL_VENDAS_COMPOSICAO_COLETA_MAX_CHAMADAS: "12" };
  const r1 = await coletar({ db: dbFalso(), env, orders, mlFetchBase: rotas(ch1) });
  assert.equal(r1.estat.parada, "orcamento");
  const feitos = [...r1.evidenciasPorPedido.entries()].filter(([, ev]) => ev.descontos);
  const anteriores = Object.fromEntries(feitos.map(([id, ev]) => [id, ev.registro]));
  const ch2 = [];
  const r2 = await coletar({ db: dbFalso({ anteriores }), env, orders, mlFetchBase: rotas(ch2) });
  const discounts2 = ch2.filter((p) => p.includes("/discounts")).map((p) => p.split("/")[2]);
  assert.ok(discounts2.length > 0);
  assert.ok(discounts2.every((id) => !anteriores[id]), "nenhum pedido já concluído é consultado de novo");
  assert.ok(r2.evidenciasPorPedido.size > r1.evidenciasPorPedido.size);
});
