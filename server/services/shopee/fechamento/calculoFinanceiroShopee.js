// CÁLCULO do fechamento Shopee via API. Função PURA sobre o snapshot da
// extração: sem rede, sem banco. Mesmo snapshot + mesma base = mesmo resultado.
//
// Contrato completo: docs/shopee/CONTRATO_FINANCEIRO_API.md. Em resumo:
//   • Receita bruta da linha = order_income.items[].discounted_price
//     (subtotal da linha após desconto do vendedor = "Subtotal do produto"
//     do Order.all). Conferida contra order_income.order_discounted_price.
//   • Líquido do pedido = o que a Shopee calcula para o vendedor:
//       liquidado → payout_amount do get_escrow_list (repasse efetivo)
//       previsto  → escrow_amount_after_adjustment (ou escrow_amount)
//     O escrow JÁ desconta comissão/serviço líquidos de rebate, transação,
//     cupom do vendedor, frete, frete reverso, afiliados (AMS) e ajustes.
//     Nenhuma taxa é deduzida de novo: os componentes saem só como evidência.
//   • CMV = custo da base × quantity_purchased, pelo MESMO resolvedor do
//     motor por planilha (resolveShopeeLineCost; model_id é autoritativo).
//   • Imposto = % da base × receita bruta da linha (regra do motor planilha).
//   • LC = líquido rateado − CMV − imposto; MC = LC / receita bruta.
//   • Valor ausente NUNCA vira zero: sem escrow → LC null + pendência.
const { round2 } = require("../../../utils/numberUtils");
const {
  allocateByRevenue,
  buildCoverage,
  computeTacos,
  computeTacox,
  legacyRatio,
  safeRatio,
} = require("../../../utils/fechamento/financeiroShared");
const { resolveShopeeLineCost, describeShopeeCostGap } = require("../../fechamentoFinanceiro/shopeeOrderAllService");

const TOLERANCIA = 0.011;
const VERSAO_CALCULO = "shopee-api-calculo/1.1";

// Ajuste manual: "não informado" (null/vazio) é diferente de zero confirmado.
function ajusteInformado(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? round2(n) : null;
}

// Número só se a API mandou um número (ou string numérica). Ausente = null.
function money(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

const STATUS_KIND = Object.freeze({
  UNPAID: "unpaid",
  PENDING: "unpaid",
  CANCELLED: "cancelledConfirmed",
  IN_CANCEL: "cancelledConfirmed",
  TO_RETURN: "returnOrRefund",
  COMPLETED: "completed",
  TO_CONFIRM_RECEIVE: "delivered",
  SHIPPED: "shipped",
  READY_TO_SHIP: "intermediate",
  PROCESSED: "intermediate",
  RETRY_SHIP: "intermediate",
  INVOICE_PENDING: "intermediate",
});
const FORA_DA_RECEITA = new Set(["unpaid", "cancelledConfirmed", "returnOrRefund"]);

function classificarStatus(status) {
  return STATUS_KIND[String(status || "").toUpperCase()] || "other";
}

// Componentes do escrow exibidos como evidência (NÃO deduzidos de novo).
// net_* existem só no BR e já vêm líquidos do rebate de ação comercial.
function componentesDoEscrow(oi) {
  const commissionGross = money(oi.commission_fee);
  const serviceGross = money(oi.service_fee);
  const commissionNet = money(oi.net_commission_fee);
  const serviceNet = money(oi.net_service_fee);
  return {
    comissao: commissionNet ?? commissionGross,
    comissaoBruta: commissionGross,
    servico: serviceNet ?? serviceGross,
    servicoBruto: serviceGross,
    transacao: money(oi.seller_transaction_fee),
    cupomVendedor: money(oi.voucher_from_seller),
    cupomShopee: money(oi.voucher_from_shopee),
    moedas: money(oi.coins),
    cashbackMoedasVendedor: money(oi.seller_coin_cash_back),
    pix: money(oi.pix_discount),
    freteComprador: money(oi.buyer_paid_shipping_fee),
    freteReal: money(oi.actual_shipping_fee),
    freteFinal: money(oi.final_shipping_fee),
    freteRebateShopee: money(oi.shopee_shipping_rebate),
    freteReverso: money(oi.reverse_shipping_fee),
    afiliados: money(oi.order_ams_commission_fee),
    devolucaoVendedor: money(oi.seller_return_refund ?? oi.refund_amount_to_buyer),
    impostoEscrow: money(oi.escrow_tax),
    ajustes: money(oi.total_adjustment_amount),
    escrow: money(oi.escrow_amount),
    escrowAposAjustes: money(oi.escrow_amount_after_adjustment),
    custoProdutosComprador: money(oi.cost_of_goods_sold),
    precoDescontadoPedido: money(oi.order_discounted_price),
  };
}

function linhasDoEscrow(orderSn, oi) {
  const itens = Array.isArray(oi.items) ? oi.items : [];
  return itens.map((it) => {
    const modelId = it.model_id !== undefined && it.model_id !== null && Number(it.model_id) > 0 ? String(it.model_id) : "";
    const quantidade = Number(it.quantity_purchased);
    return {
      // Formato que resolveShopeeLineCost entende (mesmas chaves do Order.all).
      id: orderSn,
      itemId: it.item_id !== undefined && it.item_id !== null ? String(it.item_id) : "",
      modelId,
      variationId: "",
      productId: "",
      skuVariation: String(it.model_sku || "").trim(),
      skuPrinciple: String(it.item_sku || "").trim(),
      skuPrincipleRaw: String(it.item_sku || "").trim(),
      skuMainRef: "",
      skuMainRefRaw: "",
      skuRefNumber: "",
      sku: String(it.model_sku || it.item_sku || "").trim(),
      product: String(it.item_name || "—"),
      variationName: String(it.model_name || ""),
      quantity: Number.isFinite(quantidade) && quantidade > 0 ? quantidade : null,
      grossRevenue: money(it.discounted_price),
      precoOriginal: money(it.original_price),
      afiliadosItem: money(it.ams_commission_fee),
    };
  });
}

function pendencia(lista, codigo, severidade, mensagem, extra = {}) {
  lista.push({ codigo, severidade, mensagem, ...extra });
}

function calcularFechamentoShopeeApi({ snapshot, costMap, ajustes = {} }) {
  if (!snapshot || !Array.isArray(snapshot.pedidos)) throw new TypeError("snapshot inválido");
  const adsInformado = ajusteInformado(ajustes.ads);
  const ads = adsInformado ?? 0;
  const venforce = round2(Number(ajustes.venforce) || 0);
  const affiliatesInformado = round2(Number(ajustes.affiliates) || 0);
  const fullCost = round2(Number(ajustes.fullCost) || 0);

  const pendencias = [];
  const executiveNotes = [];
  const detailedRows = [];
  const orderRows = [];
  const auditRows = [];
  const unmatchedCostsMap = new Map();
  const unmatchedIds = new Set();

  const statusTotals = {};
  for (const k of ["completed", "delivered", "shipped", "intermediate", "cancelledConfirmed", "returnOrRefund", "unpaid", "other"]) {
    statusTotals[k] = { count: 0, revenue: 0 };
  }
  const evid = {
    liquidado: { count: 0, revenue: 0 },
    previsto: { count: 0, revenue: 0 },
    ausente: { count: 0, revenue: 0 },
  };
  const tot = {
    gross: 0, net: 0, repassePrevisto: 0, repasseLiquidado: 0, netConhecido: 0, revenueWithCost: 0, revenueWithoutCost: 0, lc: 0, cmv: 0, tax: 0,
    comissao: 0, servico: 0, transacao: 0, frete: 0, afiliados: 0, ignoredRevenue: 0,
  };

  const liberacoesInfo = snapshot.liberacoes || { disponivel: false, liberacoes: {} };
  const liberacoes = liberacoesInfo.liberacoes || {};
  if (!liberacoesInfo.disponivel) {
    pendencia(pendencias, "LIBERACOES_INDISPONIVEIS", "atencao",
      "get_escrow_list não respondeu: nenhum pedido pode ser marcado como liquidado; todo líquido é PREVISTO (escrow).",
      { erro: liberacoesInfo.erro || null });
  }
  if (snapshot.amostra) {
    pendencia(pendencias, "SNAPSHOT_AMOSTRA", "bloqueante",
      `Snapshot de AMOSTRA (${snapshot.amostra.usados} de ${snapshot.amostra.listados} pedidos): serve só para validar contrato, não como fechamento.`);
  }
  for (const a of snapshot.avisos || []) {
    pendencia(pendencias, `AVISO_${String(a.etapa || "").toUpperCase()}`, "info", `${a.etapa}: ${a.code || ""} — ${a.acao || ""}`.trim());
  }
  for (const e of snapshot.erros || []) {
    pendencia(pendencias, `EXTRACAO_${String(e.etapa || "").toUpperCase()}`, "bloqueante",
      `Falha na extração (${e.etapa}) do pedido ${e.orderSn || "—"}: ${e.code || ""}.`, { pedido: e.orderSn || null, code: e.code || null });
  }

  for (const p of snapshot.pedidos) {
    const orderSn = p.orderSn;
    const det = p.detalhe || null;
    const statusRaw = (det && det.order_status) || p.statusLista || null;
    let kind = classificarStatus(statusRaw);
    const esc = p.escrow || null;
    const oi = esc && esc.order_income ? esc.order_income : null;
    const devolucoes = esc && Array.isArray(esc.return_order_sn_list) ? esc.return_order_sn_list.filter(Boolean) : [];

    if (det && det.currency && det.currency !== "BRL") {
      pendencia(pendencias, "MOEDA_NAO_BRL", "bloqueante", `Pedido ${orderSn} em ${det.currency}; o fechamento só soma BRL.`, { pedido: orderSn });
      continue;
    }

    const linhas = oi ? linhasDoEscrow(orderSn, oi) : [];
    const grossConhecido = linhas.length > 0 && linhas.every((l) => l.grossRevenue !== null);
    const orderGross = grossConhecido ? round2(linhas.reduce((s, l) => s + l.grossRevenue, 0)) : null;
    const comp = oi ? componentesDoEscrow(oi) : null;
    const escrowLiquido = comp ? (comp.escrowAposAjustes ?? comp.escrow) : null;

    // Devolução total: pedido concluído com devolução e escrow zerado.
    if (devolucoes.length > 0 && escrowLiquido !== null && Math.abs(escrowLiquido) <= TOLERANCIA && kind !== "cancelledConfirmed") {
      kind = "returnOrRefund";
    }

    statusTotals[kind].count += 1;
    statusTotals[kind].revenue = round2(statusTotals[kind].revenue + (orderGross || 0));

    if (FORA_DA_RECEITA.has(kind)) {
      auditRows.push({
        "ID do pedido": orderSn,
        "Status Shopee": statusRaw,
        Classificação: kind,
        "Receita bruta": orderGross,
        "Escrow (após ajustes)": escrowLiquido,
        Devoluções: devolucoes.join(", "),
      });
      if (kind === "returnOrRefund" && escrowLiquido !== null && Math.abs(escrowLiquido) > TOLERANCIA) {
        pendencia(pendencias, "DEVOLUCAO_COM_ESCROW", "atencao",
          `Pedido ${orderSn} em devolução (${statusRaw}) ainda com escrow ${escrowLiquido.toFixed(2)}: fora da receita até a Shopee concluir.`, { pedido: orderSn, valor: escrowLiquido });
      }
      continue;
    }

    // Pedido reconhecido na receita.
    if (!oi) {
      evid.ausente.count += 1;
      pendencia(pendencias, "ESCROW_AUSENTE", "bloqueante",
        `Pedido ${orderSn} (${statusRaw}) sem escrow detail: receita, líquido, CMV e LC não calculados (não viram zero).`, { pedido: orderSn });
      // Itens do order_detail só para identificar o que ficou de fora.
      const itens = det && Array.isArray(det.item_list) ? det.item_list : [];
      orderRows.push({ "ID do pedido": orderSn, "Status Shopee": statusRaw, "Evidência do líquido": "ausente", Itens: itens.length });
      continue;
    }
    if (orderGross === null) {
      pendencia(pendencias, "RECEITA_BRUTA_AUSENTE", "bloqueante",
        `Pedido ${orderSn}: escrow sem discounted_price em algum item; receita bruta não determinada.`, { pedido: orderSn });
      evid.ausente.count += 1;
      continue;
    }
    if (comp.precoDescontadoPedido !== null && Math.abs(comp.precoDescontadoPedido - orderGross) > TOLERANCIA) {
      pendencia(pendencias, "RECEITA_BRUTA_DIVERGENTE", "atencao",
        `Pedido ${orderSn}: soma dos itens (${orderGross.toFixed(2)}) ≠ order_discounted_price (${comp.precoDescontadoPedido.toFixed(2)}).`,
        { pedido: orderSn, valor: round2(comp.precoDescontadoPedido - orderGross) });
    }
    if (comp.escrow !== null && comp.escrowAposAjustes !== null && comp.ajustes !== null &&
        Math.abs(round2(comp.escrow + comp.ajustes) - comp.escrowAposAjustes) > TOLERANCIA) {
      pendencia(pendencias, "AJUSTES_INCONSISTENTES", "atencao",
        `Pedido ${orderSn}: escrow + ajustes ≠ escrow_amount_after_adjustment.`, { pedido: orderSn });
    }
    if (devolucoes.length > 0) {
      pendencia(pendencias, "DEVOLUCAO_PARCIAL", "atencao",
        `Pedido ${orderSn} tem devolução (${devolucoes.join(", ")}) com escrow positivo: o líquido já desconta o reembolso; o CMV considera todas as unidades (conferir retorno ao estoque).`,
        { pedido: orderSn });
    }

    // Líquido: repasse efetivo × escrow previsto.
    const lib = liberacoes[orderSn] || null;
    let orderNet = null;
    let netEvidence;
    if (lib && money(lib.payoutAmount) !== null) {
      const payout = money(lib.payoutAmount);
      if (escrowLiquido !== null && Math.abs(payout - escrowLiquido) > TOLERANCIA) {
        const unidadeSuspeita = Math.abs(payout / 100 - escrowLiquido) <= TOLERANCIA;
        pendencia(pendencias, unidadeSuspeita ? "REPASSE_UNIDADE_SUSPEITA" : "REPASSE_DIVERGENTE", "atencao",
          unidadeSuspeita
            ? `Pedido ${orderSn}: payout_amount (${payout}) parece estar em centavos; usado o escrow (${escrowLiquido.toFixed(2)}) como PREVISTO.`
            : `Pedido ${orderSn}: repasse liberado (${payout.toFixed(2)}) ≠ escrow (${escrowLiquido.toFixed(2)}); usado o repasse.`,
          { pedido: orderSn, valor: round2(payout - escrowLiquido) });
        if (unidadeSuspeita) {
          orderNet = escrowLiquido;
          netEvidence = "previsto";
        } else {
          orderNet = round2(payout);
          netEvidence = "liquidado";
        }
      } else {
        orderNet = round2(payout);
        netEvidence = "liquidado";
      }
    } else if (escrowLiquido !== null) {
      orderNet = round2(escrowLiquido);
      netEvidence = "previsto";
    } else {
      netEvidence = "ausente";
      pendencia(pendencias, "ESCROW_SEM_VALOR", "bloqueante", `Pedido ${orderSn}: escrow sem escrow_amount.`, { pedido: orderSn });
    }
    if (netEvidence === "previsto") tot.repassePrevisto = round2(tot.repassePrevisto + orderNet);
    if (netEvidence === "liquidado") tot.repasseLiquidado = round2(tot.repasseLiquidado + orderNet);
    evid[netEvidence].count += 1;
    evid[netEvidence].revenue = round2(evid[netEvidence].revenue + orderGross);

    tot.gross = round2(tot.gross + orderGross);
    if (orderNet !== null) tot.net = round2(tot.net + orderNet);
    for (const [k, campo] of [["comissao", "comissao"], ["servico", "servico"], ["transacao", "transacao"], ["afiliados", "afiliados"]]) {
      if (comp[campo] !== null) tot[k] = round2(tot[k] + Math.abs(comp[campo]));
    }
    if (comp.freteReal !== null) tot.frete = round2(tot.frete + comp.freteReal);

    orderRows.push({
      "ID do pedido": orderSn,
      "Status Shopee": statusRaw,
      "Evidência do líquido": netEvidence,
      "Receita bruta": orderGross,
      "Líquido usado": orderNet,
      "Escrow": comp.escrow,
      "Escrow após ajustes": comp.escrowAposAjustes,
      "Repasse liberado": lib ? money(lib.payoutAmount) : null,
      "Liberado em": lib && lib.escrowReleaseTime ? new Date(Number(lib.escrowReleaseTime) * 1000).toISOString() : null,
      "Comissão (líquida)": comp.comissao,
      "Comissão bruta": comp.comissaoBruta,
      "Serviço (líquido)": comp.servico,
      "Serviço bruto": comp.servicoBruto,
      "Taxa de transação": comp.transacao,
      "Cupom do vendedor": comp.cupomVendedor,
      "Cupom Shopee": comp.cupomShopee,
      "Moedas": comp.moedas,
      "PIX": comp.pix,
      "Frete pago pelo comprador": comp.freteComprador,
      "Frete real": comp.freteReal,
      "Rebate de frete Shopee": comp.freteRebateShopee,
      "Frete reverso": comp.freteReverso,
      "Afiliados (AMS)": comp.afiliados,
      "Reembolso de devolução": comp.devolucaoVendedor,
      "Ajustes do pedido": comp.ajustes,
      "Origem do escrow": p.escrowOrigem,
    });

    const netByLine = orderNet === null ? linhas.map(() => null) : allocateByRevenue(orderNet, linhas.map((l) => ({ units: l.quantity || 0, productRevenue: l.grossRevenue })));

    linhas.forEach((line, i) => {
      const lineGross = round2(line.grossRevenue);
      const lineNet = netByLine[i];
      const costMatch = resolveShopeeLineCost(costMap, line, null, null);
      const costRow = costMatch.costRow;
      let cmv = null;
      if (costRow && costRow.cost > 0 && line.quantity) cmv = round2(costRow.cost * line.quantity);
      if (costRow && costRow.cost > 0 && !line.quantity) {
        pendencia(pendencias, "QUANTIDADE_AUSENTE", "bloqueante", `Pedido ${orderSn}, item ${line.itemId}: sem quantity_purchased; CMV não calculado.`, { pedido: orderSn });
      }
      const tax = costRow && costRow.taxPercent > 0 ? round2(lineGross * (costRow.taxPercent / 100)) : 0;
      const calculavel = cmv !== null && lineNet !== null;
      const lc = calculavel ? round2(lineNet - cmv - tax) : null;
      const mc = lc === null ? null : safeRatio(lc, lineGross);

      if (calculavel) {
        tot.revenueWithCost = round2(tot.revenueWithCost + lineGross);
        tot.lc = round2(tot.lc + lc);
        tot.cmv = round2(tot.cmv + cmv);
        tot.tax = round2(tot.tax + tax);
        tot.netConhecido = round2(tot.netConhecido + lineNet);
      } else {
        tot.revenueWithoutCost = round2(tot.revenueWithoutCost + lineGross);
        tot.ignoredRevenue = round2(tot.ignoredRevenue + lineGross);
        if (cmv === null) {
          unmatchedIds.add(line.modelId || line.itemId || line.sku || orderSn);
          const gap = describeShopeeCostGap(line, costMatch, orderSn);
          const key = `${gap.type}|${gap.value}|${gap.sku || ""}|${gap.reason}`;
          if (!unmatchedCostsMap.has(key)) unmatchedCostsMap.set(key, gap);
        }
      }

      detailedRows.push({
        Marketplace: "Shopee",
        "ID do pedido": orderSn,
        Produto: line.product,
        Variação: line.variationName,
        "ID do item": line.itemId,
        "ID do model": line.modelId,
        SKU: line.sku,
        Quantidade: line.quantity,
        "Receita bruta": lineGross,
        "Receita líquida": lineNet,
        "Evidência do líquido": netEvidence,
        CMV: cmv,
        Imposto: tax,
        "Match de custo": costMatch.source,
        LC: lc,
        MC: mc === null ? null : round2(mc * 100),
        "Cobertura de custo": cmv !== null ? "com custo" : "sem custo",
        "Status Shopee": statusRaw,
      });
    });
  }

  // Afiliados: a comissão AMS já está no escrow. Somar o campo manual seria
  // contagem dupla quando há AMS no período.
  let affiliates = affiliatesInformado;
  if (affiliatesInformado > 0 && tot.afiliados > 0) {
    affiliates = 0;
    pendencia(pendencias, "AFILIADOS_JA_NO_ESCROW", "atencao",
      `Afiliados informados (${affiliatesInformado.toFixed(2)}) NÃO foram abatidos: o escrow já desconta ${tot.afiliados.toFixed(2)} de comissão AMS.`);
  }

  if (unmatchedCostsMap.size > 0) {
    pendencia(pendencias, "CUSTO_AUSENTE", "atencao",
      `${unmatchedIds.size} produto(s) sem custo na base: receita preservada, LC/MC cobrem só a receita com custo.`,
      { itens: Array.from(unmatchedCostsMap.values()).slice(0, 200) });
  }

  const coverage = buildCoverage({ revenueWithCost: tot.revenueWithCost, revenueWithoutCost: tot.revenueWithoutCost });
  let netRevenueConfidence = null;
  if (evid.ausente.count > 0) netRevenueConfidence = "nao_conciliada";
  else if (evid.previsto.count > 0) netRevenueConfidence = "prevista";
  else if (evid.liquidado.count > 0) netRevenueConfidence = "comprovada";

  if (evid.previsto.count > 0) {
    executiveNotes.push(
      `ESCROW_PREVISTO: ${evid.previsto.count} pedido(s) (R$ ${evid.previsto.revenue.toFixed(2)} de receita) ainda não liberados: ` +
      "o líquido é o escrow calculado pela Shopee, que muda até a conclusão do pedido. Não é repasse definitivo."
    );
  }
  if (evid.liquidado.count > 0) {
    executiveNotes.push(`REPASSE_LIQUIDADO: ${evid.liquidado.count} pedido(s) com repasse liberado (get_escrow_list).`);
  }
  executiveNotes.push(
    "Taxas, cupons, rebates, frete e afiliados (AMS) já estão dentro do escrow da Shopee; aparecem só como evidência e não são deduzidos de novo."
  );
  if (coverage.financialConfidence !== "confiavel") {
    executiveNotes.push("Fechamento parcial: existem vendas sem custo ou sem líquido. LC e MC cobrem apenas a receita calculável.");
  }

  if (adsInformado === null) {
    pendencia(pendencias, "ADS_NAO_INFORMADO", "atencao",
      "ADS não informado: o resultado final não foi calculado (ausência de ADS não é gasto zero confirmado). LC e MC não dependem de ADS.");
  }
  const finalResult = adsInformado === null ? null : round2(tot.lc - ads - venforce - affiliates - fullCost);

  // Produtos e variações (agregado das linhas; LC só das calculáveis).
  const produtosMap = new Map();
  for (const r of detailedRows) {
    const k = `${r["ID do item"]}|${r["ID do model"]}`;
    const a = produtosMap.get(k) || { "ID do item": r["ID do item"], "ID do model": r["ID do model"], Produto: r.Produto, Variação: r.Variação, SKU: r.SKU, Quantidade: 0, "Receita bruta": 0, "Receita líquida": 0, CMV: 0, Imposto: 0, LC: 0, "Linhas sem LC": 0 };
    a.Quantidade += r.Quantidade || 0;
    a["Receita bruta"] = round2(a["Receita bruta"] + r["Receita bruta"]);
    if (r["Receita líquida"] !== null) a["Receita líquida"] = round2(a["Receita líquida"] + r["Receita líquida"]);
    if (r.LC === null) a["Linhas sem LC"] += 1;
    else {
      a.CMV = round2(a.CMV + r.CMV);
      a.Imposto = round2(a.Imposto + r.Imposto);
      a.LC = round2(a.LC + r.LC);
    }
    produtosMap.set(k, a);
  }
  const productRows = [...produtosMap.values()].map((a) => ({
    ...a,
    "MC (%)": a["Linhas sem LC"] === 0 && a["Receita bruta"] > 0 ? round2((a.LC / a["Receita bruta"]) * 100) : null,
  }));
  const bloqueantes = pendencias.filter((x) => x.severidade === "bloqueante").length;

  return {
    summary: {
      calculationMode: "real_financial_api",
      versaoCalculo: VERSAO_CALCULO,
      versaoSnapshot: snapshot.versao || null,
      app: snapshot.app || null,
      periodo: snapshot.periodo || null,
      cobertura: snapshot.cobertura || null,
      repassePrevistoTotal: tot.repassePrevisto,
      repasseLiquidadoTotal: tot.repasseLiquidado,
      // "calculado" = motor; "conciliado" só depois da conferência com a Renda oficial.
      statusResultado: "calculado",
      conciliacaoRendaOficial: "pendente",
      adsStatus: adsInformado === null ? "nao_informado" : "informado",
      engine: "shopee_api_escrow",
      fonteVendas: "api",
      competencia: snapshot.competencia,
      extraidoEm: snapshot.extraidoEm,
      grossRevenueTotal: tot.gross,
      paidRevenueTotal: tot.net,
      revenueWithCost: coverage.revenueWithCost,
      revenueWithoutCost: coverage.revenueWithoutCost,
      calculatedCoveragePercent: coverage.calculatedCoveragePercent,
      financialConfidence: coverage.financialConfidence,
      costConfidence: coverage.financialConfidence,
      netRevenueConfidence,
      netRevenueEvidence: evid,
      contributionProfitTotal: tot.lc,
      averageContributionMargin: legacyRatio(tot.lc, tot.revenueWithCost),
      contributionMarginCalculated: safeRatio(tot.lc, tot.revenueWithCost),
      finalResult,
      finalMarginCalculated: finalResult === null ? null : safeRatio(finalResult, tot.revenueWithCost),
      tacos: adsInformado === null ? null : computeTacos(ads, tot.gross),
      tacox: adsInformado === null ? null : computeTacox(ads, venforce, affiliates, tot.gross),
      cmvTotal: round2(-tot.cmv),
      taxValueTotal: round2(-tot.tax),
      // Evidência (já dentro do escrow; NÃO entram de novo no LC).
      marketplaceFeesTotal: round2(-(tot.comissao + tot.servico + tot.transacao)),
      shippingActualTotal: round2(-tot.frete),
      amsCommissionTotal: round2(-tot.afiliados),
      adsTotal: adsInformado,
      venforceTotal: venforce,
      affiliatesTotal: affiliates,
      affiliatesInformado,
      fullCostTotal: fullCost,
      ordersTotalCount: snapshot.pedidos.length,
      cancelledCount: statusTotals.cancelledConfirmed.count,
      cancelledLostRevenue: statusTotals.cancelledConfirmed.revenue,
      returnRefundCount: statusTotals.returnOrRefund.count,
      returnRefundRevenue: statusTotals.returnOrRefund.revenue,
      unpaidCount: statusTotals.unpaid.count,
      statusTotals,
      pendenciasBloqueantes: bloqueantes,
      pendenciasTotal: pendencias.length,
      executiveNotes,
    },
    detailedRows,
    orderRows,
    productRows,
    auditRows,
    pendencias,
    unmatchedIds: Array.from(unmatchedIds),
    unmatchedCosts: Array.from(unmatchedCostsMap.values()),
    ignoredRevenue: tot.ignoredRevenue,
  };
}

module.exports = { VERSAO_CALCULO, calcularFechamentoShopeeApi, classificarStatus, componentesDoEscrow, linhasDoEscrow, money };
