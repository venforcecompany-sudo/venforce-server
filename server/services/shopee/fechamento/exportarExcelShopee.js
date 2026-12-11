// Excel do fechamento Shopee via API — metodologia shopee-api-calculo/2.0.
// Mesmas abas das planilhas de homologação da Tenda Medieval: fechamento,
// composição, todos os pedidos (com classe e critério), itens, produtos,
// componentes originais da API, regras de cobrança, cancelamentos,
// devoluções, repasses, custos, pendências, cobertura e metodologia.
// Valores da API são preservados com o sinal original.
const XLSX = require("xlsx");

const FMT_MOEDA = '"R$" #,##0.00;[Red]-"R$" #,##0.00';
// Nunca leva dado pessoal do comprador para o Excel.
const CHAVE_PESSOAL = /name|user|address|phone|email|cpf|document/i;

const METODOLOGIA = [
  ["Competência", "Data de criação do pedido (America/Sao_Paulo), independente da liberação do repasse."],
  ["Faturamento bruto comercial", "Soma de items[].discounted_price de TODOS os pedidos do mês (inclusive cancelados, devolvidos e não pagos). Preço com desconto do vendedor, sem frete."],
  ["Após cupons", "Menos items[].discount_from_voucher_seller (cupom do vendedor na linha; voucher_from_seller é zerado em cancelados e devolvidos)."],
  ["Faturamento pago", "O mesmo, só pedidos com pay_time (inclusive pagos e depois cancelados ou devolvidos)."],
  ["Concluída", "COMPLETED com preço > 0 e sem devolução efetiva. Única classe no LC e na MC."],
  ["Em andamento", "Pedidos ainda não concluídos (enviados, aguardando confirmação etc.): resultado previsto à parte, fora do LC principal."],
  ["Devolução integral", "COMPLETED com preço zerado pela Shopee ou escrow zerado por devolução."],
  ["Devolução em andamento", "TO_RETURN: fora até a Shopee concluir."],
  ["Canceladas", "Separadas em pagas e não pagas (pay_time)."],
  ["Repasse", "payout_amount quando liberado (LIQUIDADO); senão escrow_amount_after_adjustment ou escrow_amount (PREVISTO). Nunca os dois somados."],
  ["Taxas no repasse", "Comissão, serviço, transação, cupom do vendedor, frete, frete reverso, afiliados (AMS), proteção de frete, moedas e recarga de Ads já estão descontados no escrow: aparecem como evidência e NÃO são deduzidos de novo."],
  ["Rateio", "Em pedidos com mais de um item, o repasse é dividido na proporção de discounted_price."],
  ["CMV", "Custo unitário da base de custos vinculada à conta × quantity_purchased. Custo ausente nunca vira zero: a linha fica fora do LC."],
  ["Imposto", "Alíquota da base × discounted_price da linha (antes do cupom), arredondado por linha."],
  ["LC", "Repasse da linha − CMV − imposto, só linhas com custo e repasse."],
  ["MC", "LC ÷ receita após cupons das mesmas linhas com custo."],
  ["Cobertura de custos", "Receita com custo ÷ receita concluída (após cupons): ≥95% utilizável; 80–95% parcial; <80% NÃO representativa."],
  ["Cobertura da extração", "Pedidos listados × pedidos com detalhe e escrow. É diferente da cobertura de custos."],
  ["Resultado final", "LC das concluídas − Ads − taxa Venforce − FULL (− afiliados manuais quando não há AMS no repasse). Só aparece com Ads, Venforce e FULL informados; despesa não informada fica pendente."],
  ["Status", "\"calculado\" pelo motor; \"provisorio\" enquanto houver pendência bloqueante. Conciliação com a Renda oficial: pendente."],
];

const ROTULO_COMPOSICAO = [
  ["precoDescontadoPedido", "(+) Preço considerado no escrow"],
  ["cupomVendedor", "(−) Cupom do vendedor"],
  ["comissaoBruta", "(−) Comissão bruta"],
  ["comissao", "    Comissão líquida (após rebate)"],
  ["servicoBruto", "(−) Taxa de serviço bruta"],
  ["servico", "    Taxa de serviço líquida (após rebate)"],
  ["transacao", "(−) Taxa de transação"],
  ["processamento", "(−) Taxa de processamento"],
  ["freteComprador", "(+) Frete pago pelo comprador"],
  ["freteRebateShopee", "(+) Subsídio de frete da Shopee"],
  ["freteReal", "(−) Frete real cobrado"],
  ["freteReverso", "(−) Frete reverso"],
  ["protecaoFrete", "(−) Proteção de frete"],
  ["afiliados", "(−) Comissão de afiliados (AMS)"],
  ["recargaAds", "(−) Recarga de Ads descontada no repasse"],
  ["cashbackMoedasVendedor", "(−) Moedas pagas pelo vendedor"],
  ["cupomShopee", "    Cupom Shopee (subsídio, evidência)"],
  ["moedas", "    Moedas (evidência)"],
  ["pix", "    Desconto PIX (evidência)"],
  ["promocaoCartao", "    Promoção de cartão (evidência)"],
  ["devolucaoVendedor", "    Reembolso ao comprador (sinal da API)"],
  ["compensacaoExtravio", "    Compensação por extravio"],
  ["ajustes", "    Ajustes do pedido"],
  ["escrow", "(=) Escrow"],
  ["escrowAposAjustes", "(=) Escrow após ajustes"],
];

function aplicarFormatoMoeda(ws) {
  if (!ws || !ws["!ref"]) return ws;
  const range = XLSX.utils.decode_range(ws["!ref"]);
  for (let R = range.s.r; R <= range.e.r; R += 1) {
    for (let C = range.s.c; C <= range.e.c; C += 1) {
      const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })];
      if (cell && cell.t === "n" && !Number.isInteger(cell.v)) cell.z = FMT_MOEDA;
    }
  }
  return ws;
}

function aba(wb, nome, linhas, vazio) {
  const dados = linhas && linhas.length ? linhas : [{ Mensagem: vazio }];
  const ws = XLSX.utils.json_to_sheet(dados);
  if (linhas && linhas.length) ws["!autofilter"] = { ref: ws["!ref"] };
  XLSX.utils.book_append_sheet(wb, ws, nome);
}

function abaAoa(wb, nome, aoa) {
  XLSX.utils.book_append_sheet(wb, aplicarFormatoMoeda(XLSX.utils.aoa_to_sheet(aoa)), nome);
}

function pct(v) {
  return v === null || v === undefined ? null : Math.round(v * 10000) / 100;
}

const informado = (v) => v !== null && v !== undefined;

function fechamentoAoa(resultado, conta) {
  const s = resultado.summary || {};
  const x = s.shopee || {};
  const c = x.concluidas || {};
  const a = x.emAndamento || {};
  const bc = x.faturamentoBrutoComercial || {};
  const bp = x.faturamentoPago || {};
  const rot = x.rotulosClasse || {};
  const ev = x.evidenciasNoRepasse || {};
  const linhas = [["Fechamento Shopee via API"]];
  if (conta) linhas.push(["Conta", `${conta.cliente || ""} — ${conta.nome || ""} (#${conta.id})`]);
  if (s.periodo) linhas.push(["Competência comercial", `${s.periodo.de} a ${s.periodo.ate} (por data de criação do pedido)${s.periodo.parcial ? " — mês em curso, até ontem" : ""}`]);
  linhas.push(["Extraído em", s.extraidoEm || null]);
  linhas.push(["Versão do cálculo", s.versaoCalculo || null]);
  linhas.push(["Status do resultado", s.statusResultado === "provisorio" ? "PROVISÓRIO (há pendência bloqueante)" : "Calculado (conciliação com a Renda oficial pendente)"]);
  linhas.push([]);
  linhas.push(["1. Faturamento", "Pedidos", "Antes dos cupons", "Após cupons"]);
  linhas.push(["Faturamento bruto comercial (todos os pedidos)", bc.pedidos ?? null, bc.antesCupons ?? null, bc.aposCupons ?? null]);
  linhas.push(["Faturamento pago", bp.pedidos ?? null, bp.antesCupons ?? null, bp.aposCupons ?? null]);
  for (const [k, v] of Object.entries(x.porClasse || {})) linhas.push([`   ${rot[k] || k}`, v.pedidos, v.antesCupons, v.aposCupons]);
  linhas.push([]);
  linhas.push(["2. Resultado das vendas concluídas", "Valor", "Observação"]);
  linhas.push(["Receita concluída (após cupons)", c.receitaAposCupons ?? null, `${c.pedidos ?? 0} pedidos`]);
  linhas.push(["Repasse total das concluídas", c.repasse ?? null, "liquidado + previsto, nunca somados no mesmo pedido"]);
  linhas.push(["   Repasse LIQUIDADO (payout liberado)", c.repasseLiquidado ?? null, `${c.pedidosLiquidados ?? 0} pedidos`]);
  linhas.push(["   Repasse PREVISTO (escrow não liberado)", c.repassePrevisto ?? null, `${c.pedidosPrevistos ?? 0} pedidos`]);
  linhas.push(["Receita com custo (após cupons)", c.receitaComCusto ?? null, "Denominador da MC"]);
  linhas.push(["Receita sem custo (fora do LC)", c.receitaSemCusto ?? null, "Custo ausente nunca vira zero"]);
  linhas.push(["Repasse das linhas com custo", c.repasseComCusto ?? null]);
  linhas.push(["(−) CMV", c.cmv ?? null, "Base de custos vinculada"]);
  linhas.push(["(−) Impostos", c.imposto ?? null, "Alíquota da base × preço antes do cupom"]);
  linhas.push(["LUCRO DE CONTRIBUIÇÃO (LC)", c.lc ?? null, "Repasse com custo − CMV − impostos"]);
  linhas.push(["MARGEM DE CONTRIBUIÇÃO (MC %)", pct(c.mc), "LC ÷ receita com custo"]);
  linhas.push(["Cobertura de custos (%)", c.coberturaCustosPercent ?? null, c.coberturaCustos || null]);
  linhas.push([]);
  linhas.push(["3. Vendas em andamento (previsto, fora do LC)", "Valor"]);
  linhas.push(["Pedidos", a.pedidos ?? 0]);
  linhas.push(["Receita prevista (após cupons)", a.receitaAposCupons ?? null]);
  linhas.push(["Repasse previsto", a.repasse ?? null]);
  linhas.push(["LC previsto", a.lc ?? null]);
  linhas.push(["MC prevista (%)", pct(a.mc)]);
  linhas.push([]);
  linhas.push(["4. Despesas e resultado final", "Valor", "Situação"]);
  linhas.push(["Ads", s.adsTotal ?? null, informado(s.adsTotal) ? "informado" : "PENDENTE (não informado)"]);
  linhas.push(["Taxa Venforce", s.venforceTotal ?? null, informado(s.venforceTotal) ? "informado" : "PENDENTE (não informado)"]);
  linhas.push(["FULL", s.fullCostTotal ?? null, informado(s.fullCostTotal) ? "informado" : "PENDENTE (não informado)"]);
  linhas.push(["Afiliados manuais abatidos", s.affiliatesTotal ?? 0, s.affiliatesInformado > 0 && !s.affiliatesTotal ? "não abatido: AMS já no repasse" : null]);
  linhas.push(["RESULTADO FINAL", s.finalResult ?? null, informado(s.finalResult) ? "LC − despesas" : `PENDENTE: falta ${(x.despesasPendentes || []).join(", ") || "—"}`]);
  linhas.push(["Margem final (%)", pct(s.finalMarginCalculated)]);
  linhas.push([]);
  linhas.push(["5. Já descontado no repasse (evidência; não deduzir de novo)", "Valor"]);
  for (const [k, r] of [["comissao", "Comissão (líquida)"], ["servico", "Serviço (líquido)"], ["transacao", "Transação"], ["frete", "Frete real"], ["afiliados", "Afiliados (AMS)"], ["recargaAds", "Recarga de Ads"]]) {
    linhas.push([r, ev[k] ?? 0]);
  }
  linhas.push([]);
  linhas.push(["6. Pendências", "Quantidade"]);
  linhas.push(["Bloqueantes", s.pendenciasBloqueantes ?? 0]);
  linhas.push(["Total", s.pendenciasTotal ?? 0, "Ver aba 12"]);
  return linhas;
}

function componentesApi(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.pedidos)) return [];
  const chaves = new Set();
  const chavesBp = new Set();
  const escalar = (v) => v === null || typeof v !== "object" || Array.isArray(v);
  for (const p of snapshot.pedidos) {
    const oi = (p.escrow && p.escrow.order_income) || {};
    for (const [k, v] of Object.entries(oi)) if (k !== "items" && !CHAVE_PESSOAL.test(k) && escalar(v)) chaves.add(k);
    const bp = (p.escrow && p.escrow.buyer_payment_info) || {};
    for (const [k, v] of Object.entries(bp)) if (!CHAVE_PESSOAL.test(k) && escalar(v)) chavesBp.add(k);
  }
  const ordem = [...chaves].sort();
  const ordemBp = [...chavesBp].sort();
  return snapshot.pedidos.map((p) => {
    const oi = (p.escrow && p.escrow.order_income) || {};
    const bp = (p.escrow && p.escrow.buyer_payment_info) || {};
    const row = { "ID do pedido": p.orderSn, "Status Shopee": (p.detalhe && p.detalhe.order_status) || p.statusLista || null };
    for (const k of ordem) {
      const v = oi[k];
      row[`order_income.${k}`] = Array.isArray(v) ? JSON.stringify(v) : v === undefined ? null : v;
    }
    for (const k of ordemBp) {
      const v = bp[k];
      row[`buyer_payment_info.${k}`] = Array.isArray(v) ? JSON.stringify(v) : v === undefined ? null : v;
    }
    return row;
  });
}

function montarWorkbook(resultado, { conta = null, snapshot = null } = {}) {
  const wb = XLSX.utils.book_new();
  const s = resultado.summary || {};
  const x = s.shopee || {};
  const pedidos = resultado.orderRows || [];
  const rot = x.rotulosClasse || {};

  abaAoa(wb, "01 Fechamento", fechamentoAoa(resultado, conta));

  const comp = x.composicaoConcluidas || {};
  abaAoa(wb, "02 Composição", [
    ["Composição financeira das vendas concluídas (soma do escrow, sinal original da API)", "Valor", "Tratamento"],
    ...ROTULO_COMPOSICAO.map(([k, r]) => [r, comp[k] ?? null, k === "escrow" || k === "escrowAposAjustes" ? "Base do repasse previsto" : "Já dentro do escrow: não deduzir de novo"]),
    [],
    ["Repasse usado no LC (liquidado + previsto)", x.concluidas ? x.concluidas.repasse : null, "payout liberado quando existe; senão escrow"],
  ]);

  aba(wb, "03 Todos os pedidos", pedidos, "Sem pedidos.");
  aba(wb, "04 Itens", resultado.detailedRows || [], "Sem itens no resultado.");
  aba(wb, "05 Produtos", resultado.productRows || [], "Sem produtos concluídos.");
  aba(wb, "06 Componentes da API", componentesApi(snapshot), "Snapshot não disponível neste Excel.");
  aba(wb, "07 Regras de cobrança", resultado.ruleRows || [], "Nenhuma regra de cobrança informada pela API.");

  const canc = new Set([rot.canceladaPaga, rot.canceladaNaoPaga, rot.naoPaga].filter(Boolean));
  aba(wb, "08 Cancelamentos", pedidos.filter((p) => canc.has(p.Classificação)).map((p) => ({
    "ID do pedido": p["ID do pedido"], Classificação: p.Classificação, "Status Shopee": p["Status Shopee"], "Criado em": p["Criado em"], Pago: p.Pago,
    "Cancelado por": p["Cancelado por"], "Motivo do cancelamento": p["Motivo do cancelamento"], "Faturamento bruto": p["Faturamento bruto"],
    "Faturamento após cupons": p["Faturamento após cupons"], Escrow: p.Escrow, "Frete real": p["Frete real"],
  })), "Sem cancelamentos.");

  const dev = new Set([rot.devolucaoIntegral, rot.devolucaoEmAndamento].filter(Boolean));
  aba(wb, "09 Devoluções", pedidos.filter((p) => dev.has(p.Classificação) || p.Devoluções).map((p) => ({
    "ID do pedido": p["ID do pedido"], Classificação: p.Classificação, Critério: p.Critério, "Status Shopee": p["Status Shopee"], Devoluções: p.Devoluções,
    "Faturamento bruto": p["Faturamento bruto"], "Reembolso ao comprador": p["Reembolso ao comprador"], Escrow: p.Escrow, "Payout liberado": p["Payout liberado"],
    "Frete reverso": p["Frete reverso"], Situação: dev.has(p.Classificação) ? "Fora do LC" : "Devolução parcial: segue como venda com o repasse da Shopee",
  })), "Sem devoluções.");

  aba(wb, "10 Repasses", pedidos.filter((p) => p["Situação do repasse"]).map((p) => ({
    "ID do pedido": p["ID do pedido"], Classificação: p.Classificação, "Status Shopee": p["Status Shopee"], "Situação do repasse": p["Situação do repasse"],
    "Criado em": p["Criado em"], "Liberado em": p["Liberado em"], "Faturamento após cupons": p["Faturamento após cupons"], Escrow: p.Escrow,
    "Escrow após ajustes": p["Escrow após ajustes"], "Payout liberado": p["Payout liberado"], "Repasse usado": p["Repasse usado"],
  })), "Sem repasses.");

  aba(wb, "11 Custos ausentes", (resultado.unmatchedCosts || []).map((g) => {
    const { receita, linhas, ...resto } = g;
    return { ...resto, "Receita após cupons sem custo": receita ?? null, Linhas: linhas ?? null };
  }), "Todas as linhas do resultado têm custo.");

  aba(wb, "12 Pendências", (resultado.pendencias || []).map((p) => ({
    Severidade: p.severidade, Código: p.codigo, Pedido: p.pedido || "", Valor: p.valor === undefined ? null : p.valor, Mensagem: p.mensagem,
  })), "Sem pendências.");

  const cob = s.cobertura || {};
  abaAoa(wb, "13 Cobertura", [
    ["Cobertura da extração (diferente da cobertura de custos)", "Valor"],
    ["Pedidos listados na Shopee", cob.pedidosListados ?? null],
    ["Pedidos no snapshot", cob.pedidosNoSnapshot ?? null],
    ["Com detalhe do pedido", cob.comDetalhe ?? null],
    ["Com financeiro (escrow)", cob.comEscrow ?? null],
    ["Reaproveitados de extração anterior", cob.reaproveitados ?? null],
    ["Pedidos com erro de extração", (cob.pedidosComErro || []).join(", ") || "nenhum"],
    ["Liberações (get_escrow_list) disponíveis", cob.liberacoesDisponiveis === undefined ? null : cob.liberacoesDisponiveis ? "sim" : "NÃO — todo repasse é previsto"],
    ["Liberações consultadas até", cob.liberacoesConsultadasAte ?? null],
    ["Chamadas à API / falhas", cob.chamadasApi == null ? null : `${cob.chamadasApi} / ${cob.falhasApi}`],
    [],
    ["Cobertura de custos das concluídas (%)", s.calculatedCoveragePercent ?? null],
    ["Faixa", s.coberturaCustos || null],
  ]);

  abaAoa(wb, "14 Metodologia", [["Item", "Regra"], ...METODOLOGIA, ...Object.entries(rot).map(([k, r]) => [`Classe: ${r}`, k])]);
  return wb;
}

function gerarExcelBuffer(resultado, opts = {}) {
  return XLSX.write(montarWorkbook(resultado, opts), { type: "buffer", bookType: "xlsx" });
}

module.exports = { montarWorkbook, gerarExcelBuffer, METODOLOGIA };
