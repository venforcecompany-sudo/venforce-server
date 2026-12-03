// server/services/centralVendas/live/centralVendasLiveCalculo.js
//
// Cálculo da LIVE = o MESMO motor do sync (buildMotorFromOrders), aplicado a
// um lote pequeno de pedidos recentes. Nenhuma fórmula nova:
//   - comissão = sale_fee do pedido (já líquida do rebate: nunca somado de novo);
//   - frete = shipments/costs (rateio de envio compartilhado/pack do motor);
//   - custo e imposto = base de custos vigente da conta;
//   - ausente continua null (nunca 0) e o pedido sai "incompleto".
// Sem Billing/Discounts (composição promocional desligada): a venda entra já.
// Sem Claims: o pós-venda fica "não verificado na LIVE" até o noturno.

const crypto = require("crypto");

// Carregado sob demanda: o sync puxa o pool e muitos módulos.
function motor() {
  return require("../centralVendasSyncService");
}

function competenciaDoPedido(order) {
  const c = String(order?.date_created || "").slice(0, 7);
  return /^\d{4}-\d{2}$/.test(c) ? c : null;
}

function mlAtualizadoEm(order) {
  const v = order?.last_updated || order?.date_last_updated || null;
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function digestDe(obj) {
  return crypto.createHash("sha1").update(JSON.stringify(obj)).digest("hex");
}

// Uma entrada por pedido: só o que o motor produziu (pedido/itens/componentes).
function calcularLinhas({
  orders, costMap, freteMap, ordersContexto = orders, packsIncompletos = new Set(),
  cliente, clienteContaId, clienteSlug, baseCustos = null, origem, agoraMs = Date.now(),
}) {
  const grupos = new Map();
  for (const o of orders) {
    const comp = competenciaDoPedido(o);
    if (!comp) continue; // sem data legível: o noturno também descarta
    if (!grupos.has(comp)) grupos.set(comp, []);
    grupos.get(comp).push(o);
  }
  const porId = new Map(orders.map((o) => [String(o.id), o]));
  const linhas = [];
  for (const [comp, lote] of grupos) {
    const r = motor().buildMotorFromOrders({
      orders: lote, costMap, freteMap, clienteSlug, competencia: comp, ordersContexto, packsIncompletos,
    });
    const itensDe = new Map();
    for (const it of r.itens) {
      if (!itensDe.has(it.pedidoId)) itensDe.set(it.pedidoId, []);
      itensDe.get(it.pedidoId).push(it);
    }
    const compDe = new Map();
    for (const c of r.componentes) {
      if (!compDe.has(c.pedidoId)) compDe.set(c.pedidoId, []);
      compDe.get(c.pedidoId).push(c);
    }
    for (const p of r.pedidos) {
      const { _temResultado, ...pedido } = p;
      const conteudo = { pedido, itens: itensDe.get(p.pedidoId) || [], componentes: compDe.get(p.pedidoId) || [] };
      const order = porId.get(p.pedidoId);
      // incompleto = faltou componente essencial: o motor não chegou a um resultado
      // (bloqueado) ou chegou a um parcial (ex.: frete ainda sem custo). A confiança
      // é a do próprio motor — a mesma que o oficial mostraria.
      const qualidade = pedido.resultado === null || pedido.resultado === undefined || pedido.confianca !== "confiavel"
        ? "incompleto"
        : "provisorio";
      linhas.push({
        cliente_id: Number(cliente.id),
        cliente_conta_id: Number(clienteContaId),
        pedido_id: p.pedidoId,
        pack_id: p.packId || null,
        shipment_id: p.shipmentId || null,
        data_pedido: p.dataPedido ? String(p.dataPedido).slice(0, 10) : null,
        competencia: comp,
        ml_atualizado_em: mlAtualizadoEm(order),
        atualizado_em: new Date(agoraMs).toISOString(),
        status: pedido.status || null,
        faturamento: pedido.faturamento ?? null,
        quantidade: pedido.quantidadeItens ?? null,
        resultado: pedido.resultado ?? null,
        qualidade,
        motor: conteudo,
        base_custos: baseCustos,
        // A assinatura da base entra no digest: base trocada ⇒ versão nova.
        digest: digestDe({ conteudo, base: baseCustos ? baseCustos.hash || null : null }),
        origem,
      });
    }
  }
  return linhas;
}

module.exports = { calcularLinhas, competenciaDoPedido, mlAtualizadoEm, digestDe };
