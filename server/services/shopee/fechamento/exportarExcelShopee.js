// Excel do fechamento Shopee via API. Mesma biblioteca (xlsx) e mesmo padrão
// de abas do fechamento por planilha (Painel / Detalhamento / Auditoria),
// mais Pedidos (componentes do escrow), Pendências e Contrato.
const XLSX = require("xlsx");

const ROTULOS_PAINEL = [
  ["competencia", "Período (chave)"],
  ["extraidoEm", "Extraído em"],
  ["app", "App Shopee usado"],
  ["versaoCalculo", "Versão do cálculo"],
  ["versaoSnapshot", "Versão do snapshot"],
  ["statusResultado", "Status do resultado"],
  ["conciliacaoRendaOficial", "Conciliação com a Renda oficial"],
  ["repasseLiquidadoTotal", "Repasse LIQUIDADO (payout liberado)"],
  ["repassePrevistoTotal", "Repasse PREVISTO (escrow não liberado)"],
  ["adsStatus", "ADS"],
  ["grossRevenueTotal", "Receita bruta"],
  ["paidRevenueTotal", "Receita líquida (escrow/repasse)"],
  ["netRevenueConfidence", "Confiança do líquido"],
  ["cmvTotal", "CMV"],
  ["taxValueTotal", "Imposto"],
  ["contributionProfitTotal", "LC"],
  ["contributionMarginCalculated", "MC"],
  ["revenueWithCost", "Receita com custo"],
  ["revenueWithoutCost", "Receita sem custo/líquido"],
  ["calculatedCoveragePercent", "Cobertura (%)"],
  ["financialConfidence", "Confiança do custo"],
  ["adsTotal", "ADS"],
  ["venforceTotal", "Venforce"],
  ["affiliatesTotal", "Afiliados (manual, abatido)"],
  ["fullCostTotal", "FULL"],
  ["finalResult", "Resultado final"],
  ["finalMarginCalculated", "Margem final"],
  ["marketplaceFeesTotal", "Taxas Shopee (evidência, já no escrow)"],
  ["shippingActualTotal", "Frete real (evidência, já no escrow)"],
  ["amsCommissionTotal", "Afiliados AMS (evidência, já no escrow)"],
  ["ordersTotalCount", "Pedidos no período"],
  ["cancelledCount", "Cancelados"],
  ["returnRefundCount", "Devolvidos"],
  ["unpaidCount", "Não pagos"],
  ["pendenciasBloqueantes", "Pendências bloqueantes"],
  ["pendenciasTotal", "Pendências (total)"],
];

const CONTRATO = [
  "Receita bruta = soma de order_income.items[].discounted_price (subtotal após desconto do vendedor).",
  "Líquido = payout_amount do get_escrow_list quando liberado (LIQUIDADO); senão escrow_amount_after_adjustment (PREVISTO).",
  "Taxas, cupons, rebates, frete e afiliados AMS já estão no escrow: só evidência, nunca deduzidos de novo.",
  "CMV = custo da base vinculada × quantity_purchased (model_id autoritativo, mesmo resolvedor do fechamento por planilha).",
  "Imposto = % da base × receita bruta da linha. LC = líquido − CMV − imposto. MC = LC ÷ receita bruta.",
  "Valor ausente não vira zero: sem escrow/custo a linha fica fora do LC e aparece em Pendências.",
  "Valores da API são preservados como vieram (aba Pedidos: escrow, escrow após ajustes e payout_amount cru).",
  "ADS não informado = resultado final NÃO calculado (não é gasto zero).",
  "Resultado CALCULADO ≠ CONCILIADO: conciliado só após conferência pedido a pedido com a Renda oficial da Shopee.",
  "Competência = pedidos criados no mês (America/Sao_Paulo). Cancelados, não pagos e devolvidos ficam fora da receita (aba Auditoria).",
];

function montarWorkbook(resultado, { conta = null } = {}) {
  const wb = XLSX.utils.book_new();
  const s = resultado.summary || {};
  const painel = [["Indicador", "Valor"]];
  if (conta) painel.push(["Conta", `${conta.cliente || ""} — ${conta.nome || ""} (#${conta.id})`]);
  if (s.periodo) painel.push(["Período", `${s.periodo.de} a ${s.periodo.ate} (${s.periodo.fuso}, por data de criação do pedido)${s.periodo.parcial ? " — mês em curso, até ontem" : ""}`]);
  for (const [k, rot] of ROTULOS_PAINEL) painel.push([rot, s[k] === undefined ? null : s[k]]);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(painel), "Resumo");
  const cob = s.cobertura || {};
  const cobertura = [["Item", "Valor"],
    ["Pedidos listados na Shopee", cob.pedidosListados ?? null],
    ["Pedidos no snapshot", cob.pedidosNoSnapshot ?? null],
    ["Com detalhe do pedido", cob.comDetalhe ?? null],
    ["Com financeiro (escrow)", cob.comEscrow ?? null],
    ["Reaproveitados de extração anterior", cob.reaproveitados ?? null],
    ["Pedidos com erro de extração", (cob.pedidosComErro || []).join(", ") || "nenhum"],
    ["Liberações (get_escrow_list) disponíveis", cob.liberacoesDisponiveis === undefined ? null : cob.liberacoesDisponiveis ? "sim" : "NÃO — todo líquido é previsto"],
    ["Liberações consultadas até", cob.liberacoesConsultadasAte ?? null],
    ["Chamadas à API / falhas", cob.chamadasApi == null ? null : `${cob.chamadasApi} / ${cob.falhasApi}`],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(cobertura), "Cobertura");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resultado.productRows && resultado.productRows.length ? resultado.productRows : [{ Mensagem: "Sem linhas." }]), "Produtos");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resultado.detailedRows || []), "Detalhamento");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resultado.orderRows || []), "Pedidos");
  const pend = (resultado.pendencias || []).map((p) => ({
    Severidade: p.severidade,
    Código: p.codigo,
    Pedido: p.pedido || "",
    Valor: p.valor === undefined ? null : p.valor,
    Mensagem: p.mensagem,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pend.length ? pend : [{ Mensagem: "Sem pendências." }]), "Pendências");
  if (resultado.unmatchedCosts && resultado.unmatchedCosts.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resultado.unmatchedCosts), "Sem_custo");
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resultado.auditRows && resultado.auditRows.length ? resultado.auditRows : [{ Mensagem: "Nenhum pedido fora da receita." }]), "Auditoria");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Contrato financeiro"], ...CONTRATO.map((l) => [l])]), "Contrato");
  return wb;
}

function gerarExcelBuffer(resultado, opts = {}) {
  return XLSX.write(montarWorkbook(resultado, opts), { type: "buffer", bookType: "xlsx" });
}

module.exports = { montarWorkbook, gerarExcelBuffer };
