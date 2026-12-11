// frontend-react/src/services/fechamentoShopeeApi.js
//
// Modo "API Shopee" do Financeiro V3: o fechamento sai da extração direta
// na Shopee (app ERP, somente leitura). Rotas existentes:
//   GET  /financeiro/:cliente/shopee/fechamento-api/status   conta autorizada? base vinculada? pronto?
//   POST /financeiro/:cliente/shopee/fechamento-api          extrai + calcula + devolve excelBase64
// O Excel vem na MESMA resposta do processamento: baixar não consulta a
// Shopee de novo. Hoje as rotas são admin + carteira + conta piloto.

import { chamar } from "./fechamentoViaApiApi.js";

// → { ok, marketplace, periodo, conta, app: { configurado, faltando },
//     grant: { status, shopId, accessTokenExpiraEm, vencido } | null,
//     base: { vinculada, ... }, pronto }
export function obterStatusFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  return chamar(`/financeiro/${encodeURIComponent(clienteSlug)}/shopee/fechamento-api/status?${query}`, { signal });
}

// Ajustes vão como digitados: vazio = NÃO informado (o backend mantém o
// resultado final pendente), nunca "0" inventado pela tela.
export function processarFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo, ajustes = {} }, { signal } = {}) {
  const campo = (v) => (v === null || v === undefined ? "" : String(v));
  return chamar(`/financeiro/${encodeURIComponent(clienteSlug)}/shopee/fechamento-api`, {
    metodo: "POST",
    signal,
    corpo: {
      clienteContaId,
      periodo,
      ads: campo(ajustes.ads),
      venforce: campo(ajustes.venforce),
      affiliates: campo(ajustes.affiliates),
      fullCost: campo(ajustes.fullCost),
    },
  });
}
