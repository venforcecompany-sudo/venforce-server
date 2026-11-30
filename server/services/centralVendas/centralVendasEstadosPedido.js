// server/services/centralVendas/centralVendasEstadosPedido.js
//
// Estados do pedido em quatro eixos, na linguagem do Mercado Livre, derivados
// SÓ do que o motor já grava (status da Orders API, payments[].
// transaction_amount_refunded, claims/returns classificados, confiança e
// pendências). Função pura, calculada na LEITURA:
//   · nenhum campo novo no payload ⇒ o digest do reuso não muda e nenhum
//     pedido é regravado por causa disto;
//   · a evolução é automática: cada sync relê o pedido na Orders API/claims,
//     o reuso regrava só quem mudou (digest) e o estado é recalculado. Um
//     pedido "conciliado" (ou "cálculo completo") que recebe reembolso ou
//     reclamação volta a "provisório" na sincronização seguinte, sem regra extra.
//
// Eixos:
//   comercial  — o status do pedido no ML (Pago, Cancelado, Cancelamento pendente…);
//   pagamento  — o que aconteceu com o dinheiro do comprador (Pago, Reembolso parcial/integral…);
//   devolucao  — devolução/reclamação (Devolução em andamento/concluída, Em mediação…);
//   financeiro — se o resultado do pedido ainda pode mudar:
//       conciliado             cálculo completo E comissão conferida no Billing do ML (fonte financeira);
//       calculo_completo       todos os componentes com valor real, nenhum evento, ainda sem confirmação financeira;
//       calculo_incompleto     algum componente sem valor (ex.: custo do produto);
//       provisorio             evento que ainda pode mudar o resultado (reembolso parcial,
//                              devolução parcial, mediação/devolução em andamento,
//                              cancelamento pendente) — nunca apresentado como definitivo;
//       aguardando_confirmacao pagamento ainda não aprovado;
//       fora_do_resultado      cancelado/devolvido: a receita não entra no resultado.
// Quem financiou um reembolso NÃO é presumido: o valor devolvido é mostrado e o
// resultado fica provisório até haver evidência.

const COMERCIAL = {
  paid: ["pago", "Pago"],
  confirmed: ["confirmado", "Confirmado"],
  payment_required: ["aguardando_pagamento", "Aguardando pagamento"],
  payment_in_process: ["pagamento_em_processamento", "Pagamento em processamento"],
  partially_paid: ["pago_parcialmente", "Pago parcialmente"],
  partially_refunded: ["pago", "Pago"],
  pending_cancel: ["cancelamento_pendente", "Cancelamento pendente"],
  cancelled: ["cancelado", "Cancelado"],
  invalid: ["invalido", "Inválido"],
};
const COMERCIAL_NORMALIZADO = {
  pago: ["pago", "Pago"],
  cancelado: ["cancelado", "Cancelado"],
  com_problema: ["pago", "Pago"],
  pendente: ["aguardando_pagamento", "Aguardando pagamento"],
};

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (v) => Math.round(v * 100) / 100;

function estadoComercial(p) {
  const bruto = String(p?.statusOriginal || "").trim().toLowerCase();
  const [codigo, rotulo] = COMERCIAL[bruto] || COMERCIAL_NORMALIZADO[String(p?.status || "").toLowerCase()] || ["desconhecido", bruto || "—"];
  return { codigo, rotulo };
}

function estadoPagamento(p) {
  const bruto = String(p?.statusOriginal || "").trim().toLowerCase();
  const reembolso = num(p?.reembolso);
  if (reembolso !== null && reembolso > 0) {
    const total = (num(p?.valor) ?? 0) + (num(p?.receitaEnvio) ?? 0);
    const cancelado = bruto === "cancelled" || String(p?.status || "").toLowerCase() === "cancelado";
    const integral = cancelado || (total > 0 && reembolso >= total - 0.01);
    return integral
      ? { codigo: "reembolso_integral", rotulo: "Reembolso integral", valorReembolsado: r2(reembolso) }
      : { codigo: "reembolso_parcial", rotulo: "Reembolso parcial", valorReembolsado: r2(reembolso) };
  }
  if (bruto === "payment_required") return { codigo: "pendente", rotulo: "Aguardando pagamento", valorReembolsado: null };
  if (bruto === "payment_in_process") return { codigo: "em_processamento", rotulo: "Pagamento em processamento", valorReembolsado: null };
  if (bruto === "partially_paid") return { codigo: "parcial", rotulo: "Pago parcialmente", valorReembolsado: null };
  if (bruto === "cancelled" || bruto === "invalid") return { codigo: "nao_aprovado", rotulo: "Pagamento cancelado", valorReembolsado: null };
  return { codigo: "aprovado", rotulo: "Pago", valorReembolsado: null };
}

function estadoDevolucao(p) {
  const tipo = p?.posVendaTipo || null;
  const status = String(p?.status || "").toLowerCase();
  if (tipo === "mediacao") return { codigo: "em_mediacao", rotulo: "Em mediação" };
  if (tipo === "devolucao") {
    return status === "cancelado"
      ? { codigo: "devolucao_concluida", rotulo: "Devolução concluída" }
      : { codigo: "devolucao_em_andamento", rotulo: "Devolução em andamento" };
  }
  if (tipo === "devolucao_parcial") {
    const dev = num(p?.posVendaQuantidadeDevolvida);
    const comp = num(p?.posVendaQuantidadeComprada);
    return { codigo: "devolucao_parcial", rotulo: dev !== null && comp !== null ? `Devolução parcial (${dev} de ${comp} un.)` : "Devolução parcial" };
  }
  if (status === "com_problema") return { codigo: "em_mediacao", rotulo: "Em mediação" };
  if (Array.isArray(p?.claimIds) && p.claimIds.length) return { codigo: "reclamacao_sem_impacto", rotulo: "Reclamação sem impacto identificado" };
  return { codigo: "sem_devolucao", rotulo: "Sem devolução" };
}

function estadoFinanceiro(p, { pagamento, devolucao, conciliacaoComissao = null }) {
  const status = String(p?.status || "").toLowerCase();
  const bruto = String(p?.statusOriginal || "").trim().toLowerCase();
  const motivos = [];
  if (status === "cancelado" && bruto === "pending_cancel") {
    return { codigo: "provisorio", rotulo: "Resultado provisório", provisorio: true, motivos: ["cancelamento pendente no Mercado Livre: fora do resultado até confirmar"] };
  }
  if (status === "cancelado") {
    return { codigo: "fora_do_resultado", rotulo: "Fora do resultado", provisorio: false, motivos: [devolucao.codigo === "devolucao_concluida" ? "devolução concluída: a receita não entra no resultado" : "pedido cancelado: a receita não entra no resultado"] };
  }
  if (status === "com_problema") {
    return { codigo: "provisorio", rotulo: "Resultado provisório", provisorio: true, motivos: [`${devolucao.rotulo.toLowerCase()}: fora do resultado até a resolução`] };
  }
  if (pagamento.codigo === "reembolso_parcial") motivos.push("reembolso parcial: quem bancou ainda não foi comprovado, nada foi abatido");
  if (devolucao.codigo === "devolucao_parcial") motivos.push("devolução parcial registrada");
  if (bruto === "pending_cancel") motivos.push("cancelamento pendente no Mercado Livre");
  if (motivos.length) return { codigo: "provisorio", rotulo: "Resultado provisório", provisorio: true, motivos };
  if (["pendente", "em_processamento", "parcial"].includes(pagamento.codigo) || status === "pendente") {
    return { codigo: "aguardando_confirmacao", rotulo: "Aguardando confirmação financeira", provisorio: true, motivos: ["pagamento ainda não aprovado"] };
  }
  const confianca = String(p?.confianca || "").toLowerCase();
  if (confianca && confianca !== "confiavel") {
    return { codigo: "calculo_incompleto", rotulo: "Cálculo incompleto", provisorio: true, motivos: [confianca === "bloqueado" ? "sem dados suficientes para o resultado (ex.: custo do produto)" : "há componente sem valor comprovado"] };
  }
  // Cálculo completo ≠ conciliado: "conciliado" exige confirmação financeira por fonte adequada — a
  // comissão conferida no Billing do Mercado Livre (composição CONCILIADO). Sem ela, o resultado está
  // completo, mas ainda não foi confirmado.
  const conciliacao = String(conciliacaoComissao || "").toUpperCase();
  if (conciliacao === "CONCILIADO") {
    return { codigo: "conciliado", rotulo: "Resultado conciliado", provisorio: false, motivos: ["comissão conferida no Billing do Mercado Livre"] };
  }
  return {
    codigo: "calculo_completo", rotulo: "Cálculo completo", provisorio: false,
    motivos: [conciliacao === "DIVERGENTE" ? "divergência entre o pedido e o Billing do Mercado Livre: ainda não conciliado"
      : "todos os componentes com valor real; aguardando conferência no Billing do Mercado Livre"],
  };
}

/**
 * @param {object} p linha do pedido (contrato da Central: status, statusOriginal, posVendaTipo,
 *   posVendaQuantidade*, claimIds, valor, receitaEnvio, reembolso, confianca)
 */
function estadosDoPedido(p, { conciliacaoComissao = null } = {}) {
  const comercial = estadoComercial(p);
  const pagamento = estadoPagamento(p);
  const devolucao = estadoDevolucao(p);
  const financeiro = estadoFinanceiro(p, { pagamento, devolucao, conciliacaoComissao });
  return { comercial, pagamento, devolucao, financeiro };
}

function contarEstadosFinanceiros(linhas) {
  const out = { conciliado: 0, calculo_completo: 0, calculo_incompleto: 0, provisorio: 0, aguardando_confirmacao: 0, fora_do_resultado: 0 };
  for (const l of linhas || []) {
    const c = l?.estados?.financeiro?.codigo;
    if (c && Object.prototype.hasOwnProperty.call(out, c)) out[c] += 1;
  }
  return out;
}

module.exports = { estadosDoPedido, contarEstadosFinanceiros };
