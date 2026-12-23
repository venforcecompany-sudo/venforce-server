// frontend-react/src/services/comparativoMesesApi.js
//
// Contrato 2.6 (GET do comparativo) e 3 (POST da análise). Só o contrato:
// nenhum número é calculado ou enviado pelo front na análise.

import { requisitar } from "./apiClient.js";

export function obterComparativoMeses(clienteSlug, { clienteContaId, periodo, meses, signal } = {}) {
  return requisitar(`/financeiro/${encodeURIComponent(clienteSlug)}/comparativo`, {
    params: { conta: clienteContaId, periodo, meses },
    signal,
  });
}

export function gerarAnaliseComparativo(clienteSlug, { clienteContaId, periodo, meses, foco, signal } = {}) {
  return requisitar(`/financeiro/${encodeURIComponent(clienteSlug)}/comparativo/analise`, {
    metodo: "POST",
    body: {
      clienteContaId,
      periodo,
      meses,
      foco: typeof foco === "string" ? foco : "",
    },
    signal,
  });
}
