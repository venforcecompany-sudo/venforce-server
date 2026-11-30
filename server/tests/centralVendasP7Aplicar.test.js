// server/tests/centralVendasP7Aplicar.test.js
// Condições do P7 (migration aditiva dos componentes compactos): nada é
// aplicado sem reuso comprovado nas 3 contas, paridade C1, tabelas vazias e
// backup confirmado.
process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/teste-sem-banco";
const test = require("node:test");
const assert = require("node:assert/strict");
const { avaliar } = require("../scripts/central-vendas-p7-aplicar");

const ok = (id) => ({ importId: id, vinculos: 255, lidos: 257, distintos: 257, motor: 257, reuso: true, c1: true });
const vazias = { central_vendas_componente_textos: { existe: false, linhas: null }, central_vendas_pedido_componentes: { existe: false, linhas: null } };

test("tudo satisfeito ⇒ ok", () => {
  assert.equal(avaliar({ reuso: { 21: ok(1), 41: ok(2), 248: ok(3) }, tabelas: vazias, backupConfirmado: true }).ok, true);
});

test("sem backup confirmado ⇒ não aplica", () => {
  const r = avaliar({ reuso: { 21: ok(1), 41: ok(2), 248: ok(3) }, tabelas: vazias, backupConfirmado: false });
  assert.equal(r.ok, false);
  assert.match(r.motivos.join(), /backup recuperável não confirmado/);
});

test("reuso ainda não comprovado numa conta ⇒ não aplica", () => {
  const r = avaliar({ reuso: { 21: { ...ok(1), vinculos: 0, reuso: false }, 41: ok(2), 248: ok(3) }, tabelas: vazias, backupConfirmado: true });
  assert.equal(r.ok, false);
  assert.match(r.motivos.join(), /conta 21: reuso ainda não comprovado/);
});

test("paridade C1 falhou ⇒ não aplica", () => {
  const r = avaliar({ reuso: { 21: ok(1), 41: { ...ok(2), lidos: 258, c1: false }, 248: ok(3) }, tabelas: vazias, backupConfirmado: true });
  assert.equal(r.ok, false);
  assert.match(r.motivos.join(), /conta 41: paridade C1 falhou/);
});

test("tabela já com dados ⇒ não reaplica (nunca toca dado existente)", () => {
  const r = avaliar({ reuso: { 21: ok(1), 41: ok(2), 248: ok(3) }, tabelas: { ...vazias, central_vendas_pedido_componentes: { existe: true, linhas: 10 } }, backupConfirmado: true });
  assert.equal(r.ok, false);
  assert.match(r.motivos.join(), /já existe com 10 linhas/);
});
