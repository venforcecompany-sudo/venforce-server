// server/tests/helpers/porMlbRealizadoFixture.js
//
// `porMlb` REAL (cv.agregarPorMlb da Central de Vendas) para testar o lucro
// do período sem banco: cada venda vira pedido + item + tarifa/frete, e o
// agregado passa pelo mesmo caminho do Motor (realizadoDoAgregado).
//
// vendas: [{ mlb, qtd, unit, custo?, imposto?, tarifa?, frete? }]
//   custo ausente → anúncio vendeu mas o lucro não é calculável.

const cv = require("../../services/motorMargem/adapters/centralVendasEvidenceAdapter");

function porMlbDeVendas(vendas) {
  const pedidos = [];
  const itens = [];
  const componentes = [];
  vendas.forEach((v, i) => {
    const pedidoId = 100 + i;
    const itemId = 9000 + i;
    const qtd = v.qtd != null ? v.qtd : 1;
    const unit = v.unit != null ? v.unit : 100;
    pedidos.push({ id: pedidoId, status: "paid", data_pedido: "2026-09-10" });
    itens.push({
      id: itemId, pedido_row_id: pedidoId, mlb: v.mlb, titulo: v.mlb, quantidade: qtd,
      valor_unitario: unit, receita_produto: unit * qtd,
      custo_produto: v.custo === undefined ? null : v.custo,
      imposto_interno: v.imposto === undefined ? 0 : v.imposto,
      resultado: null,
    });
    componentes.push({ item_row_id: itemId, pedido_row_id: pedidoId, tipo: "tarifa_venda", valor: -(v.tarifa || 0) });
    componentes.push({ item_row_id: itemId, pedido_row_id: pedidoId, tipo: "frete_seller", valor: -(v.frete || 0) });
  });
  return cv.agregarPorMlb({ pedidosTodos: pedidos, pedidosResultado: pedidos, itens, componentes }).porMlb;
}

// Cenário padrão (mesmos números de marginRealizadoPeriodoKpis.test.js):
//   MLB1: 1 un × R$ 1000, custo 500, tarifa 100 → lucro 400 (40,0%)
//   MLB2: 10 un × R$ 10, custo 80, tarifa 10    → lucro 10  (10,0%)
//   MLB3: 2 un × R$ 50, sem custo               → vendeu, lucro não calculável
function cenarioLucroPadrao() {
  return porMlbDeVendas([
    { mlb: "MLB1", qtd: 1, unit: 1000, custo: 500, tarifa: 100 },
    { mlb: "MLB2", qtd: 10, unit: 10, custo: 80, tarifa: 10 },
    { mlb: "MLB3", qtd: 2, unit: 50, tarifa: 10, frete: 5 },
  ]);
}

module.exports = { porMlbDeVendas, cenarioLucroPadrao };
