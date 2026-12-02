// server/tests/centralVendasOrdersFatiamento.test.js
// Contas com mais de 5.000 pedidos no mês (teto de 100 páginas × 50): o
// período é dividido por dia até cada fatia caber; completo só se todas as
// fatias leram o próprio paging.total. ML FALSO que respeita a janela de datas.
process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/teste-sem-banco";
const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchAllOrders } = require("../services/centralVendas/centralVendasSyncService");

// n pedidos por dia em nov/2026, às 12:00 -03:00
function universo(porDia, dias = 30) {
  const out = [];
  for (let d = 1; d <= dias; d++) {
    for (let k = 0; k < porDia; k++) out.push({ id: d * 100000 + k, date_created: `2026-11-${String(d).padStart(2, "0")}T12:00:00.000-03:00`, order_items: [] });
  }
  return out;
}

function mlFalso(pedidos, { falharFatiaDoDia = null } = {}) {
  const chamadas = [];
  const fn = async (_cliente, path) => {
    const q = new URLSearchParams(path.split("?")[1]);
    const from = Date.parse(q.get("order.date_created.from"));
    const to = Date.parse(q.get("order.date_created.to"));
    const offset = Number(q.get("offset"));
    const limit = Number(q.get("limit"));
    chamadas.push({ from: q.get("order.date_created.from"), offset });
    const dentro = pedidos.filter((p) => { const t = Date.parse(p.date_created); return t >= from && t <= to; });
    let results = dentro.slice(offset, offset + limit);
    if (falharFatiaDoDia && q.get("order.date_created.from").startsWith(falharFatiaDoDia) && offset > 0) results = [];
    return { ok: true, status: 200, data: { results, paging: { total: dentro.length } } };
  };
  return { fn, chamadas };
}

const opts = (fn) => ({ mlFetchFn: fn, sleepFn: async () => {} });

test("6.541 pedidos no mês ⇒ divide, lê tudo, completo e sem duplicatas", async () => {
  const pedidos = universo(218); // 6.540
  const ml = mlFalso(pedidos);
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(ml.fn));
  assert.equal(r.completeness.complete, true);
  assert.equal(r.data.length, pedidos.length);
  assert.equal(new Set(r.data.map((o) => o.id)).size, pedidos.length);
  assert.equal(r.completeness.expectedCount, pedidos.length);
  assert.equal(r.completeness.reason, null);
  assert.equal(r.completeness.metadata.dividido, true);
});

test("18 mil no mês ⇒ várias fatias, completo", async () => {
  const pedidos = universo(600); // 18.000
  const ml = mlFalso(pedidos);
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(ml.fn));
  assert.equal(r.completeness.complete, true);
  assert.equal(r.data.length, 18000);
  assert.ok(r.completeness.metadata.fatias >= 4);
});

test("até 5.000 ⇒ sem divisão (comportamento anterior)", async () => {
  const pedidos = universo(160); // 4.800
  const ml = mlFalso(pedidos);
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(ml.fn));
  assert.equal(r.completeness.complete, true);
  assert.equal(r.data.length, 4800);
  assert.equal(r.completeness.metadata.dividido, undefined);
  assert.equal(ml.chamadas.length, 96);
});

test("uma fatia incompleta ⇒ intervalo inteiro incompleto, esperado = total informado", async () => {
  const pedidos = universo(218);
  const ml = mlFalso(pedidos, { falharFatiaDoDia: "2026-10-31" }); // a 1ª fatia começa na folga de 31/10
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(ml.fn));
  assert.equal(r.completeness.complete, false);
  assert.equal(r.completeness.expectedCount, 6540);
  assert.ok(r.completeness.reason);
});

test("acima do teto global ⇒ não busca, incompleto (memória protegida)", async () => {
  const pedidos = universo(1100); // 33.000 > 30.000
  const ml = mlFalso(pedidos);
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(ml.fn));
  assert.equal(r.completeness.complete, false);
  assert.equal(r.completeness.reason, "ORDERS_TRUNCATED_BY_SAFETY_LIMIT");
  assert.equal(r.data.length, 0);
  assert.equal(ml.chamadas.length, 1);
});

// ML que, na 1ª leitura de cada janela, pula 1 pedido e repete outro (deslocamento de offset).
function mlComDeslocamento(pedidos) {
  const lidas = new Map();
  const fn = async (_c, path) => {
    const q = new URLSearchParams(path.split("?")[1]);
    const chave = q.get("order.date_created.from") + q.get("order.date_created.to");
    const offset = Number(q.get("offset"));
    const limit = Number(q.get("limit"));
    const from = Date.parse(q.get("order.date_created.from"));
    const to = Date.parse(q.get("order.date_created.to"));
    const dentro = pedidos.filter((p) => { const t = Date.parse(p.date_created); return t >= from && t <= to; });
    if (offset === 0) lidas.set(chave, (lidas.get(chave) || 0) + 1);
    let lista = dentro;
    if (lidas.get(chave) === 1 && dentro.length > 60) lista = [...dentro.slice(0, 50), dentro[49], ...dentro.slice(51)]; // pula o 51º, repete o 50º
    return { ok: true, status: 200, data: { results: lista.slice(offset, offset + limit), paging: { total: dentro.length } } };
  };
  return { fn };
}

test("faltou 1 por deslocamento ⇒ relê uma vez, une e fica completo", async () => {
  const pedidos = universo(80); // 2.400, sem divisão
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(mlComDeslocamento(pedidos).fn));
  assert.equal(r.completeness.complete, true);
  assert.equal(r.data.length, 2400);
  assert.equal(r.completeness.metadata.relida, true);
});

test("deslocamento em fatias de conta grande ⇒ completo após releitura", async () => {
  const pedidos = universo(218); // 6.540, com divisão
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(mlComDeslocamento(pedidos).fn));
  assert.equal(r.completeness.complete, true);
  assert.equal(r.data.length, 6540);
});

test("faltou muito ⇒ não relê, segue incompleto", async () => {
  const pedidos = universo(80);
  const fn = async (_c, path) => {
    const q = new URLSearchParams(path.split("?")[1]);
    const offset = Number(q.get("offset"));
    const lista = pedidos.slice(0, 2000);
    return { ok: true, status: 200, data: { results: offset < 2000 ? lista.slice(offset, offset + 50) : [], paging: { total: 2400 } } };
  };
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(fn));
  assert.equal(r.completeness.complete, false);
  assert.equal(r.completeness.metadata.relida, undefined);
});

// Pulo DETERMINÍSTICO na ordem crescente (empate de date_created na fronteira):
// toda leitura date_asc pula o mesmo pedido; date_desc devolve todos.
test("pulo persistente na ordem crescente ⇒ releitura em date_desc completa", async () => {
  const pedidos = universo(80);
  const sorts = [];
  const fn = async (_c, path) => {
    const q = new URLSearchParams(path.split("?")[1]);
    const offset = Number(q.get("offset"));
    const sort = q.get("sort") || "date_asc";
    if (offset === 0) sorts.push(sort);
    const lista = sort === "date_desc" ? [...pedidos].reverse() : [...pedidos.slice(0, 50), pedidos[49], ...pedidos.slice(51)];
    return { ok: true, status: 200, data: { results: lista.slice(offset, offset + 50), paging: { total: pedidos.length } } };
  };
  const r = await fetchAllOrders(1, 9, "2026-11-01", "2026-11-30", opts(fn));
  assert.equal(r.completeness.complete, true);
  assert.equal(r.data.length, 2400);
  assert.deepEqual(sorts, ["date_asc", "date_desc"]);
});
