// frontend-react/src/services/fechamentoShopeeApi.js
//
// Modo "API Shopee" do Financeiro V3. O servidor é a única fonte dos números
// (a tela nunca recalcula):
//   GET  .../shopee/fechamento-api/status            autorização, base, última extração gravada
//   POST .../shopee/fechamento-api                   processa: origem "salva" (sem Shopee) ou "shopee" (nova extração)
//   POST .../shopee/fechamento-api/salvar            grava cálculo + entrega (confere a impressão)
//   GET  .../shopee/fechamento-api/calculos/:id      reabre um fechamento salvo (mesmos números, Excel)
// Rotas: admin (ou gestor com flag) + carteira + conta piloto.

import { chamar } from "./fechamentoViaApiApi.js";

const base = (clienteSlug) => `/financeiro/${encodeURIComponent(clienteSlug)}/shopee/fechamento-api`;
const campo = (v) => (v === null || v === undefined ? "" : String(v));

// Ajustes vão como digitados: vazio = NÃO informado (o backend mantém o
// resultado final pendente), nunca "0" inventado pela tela.
function corpoAjustes(ajustes = {}) {
  return {
    ads: campo(ajustes.ads),
    venforce: campo(ajustes.venforce),
    affiliates: campo(ajustes.affiliates),
    fullCost: campo(ajustes.fullCost),
  };
}

// → { ok, marketplace, periodo, conta, app: { configurado, faltando },
//     grant: { status, shopId, accessTokenExpiraEm, vencido } | null,
//     base: { vinculada, ... }, ultimaExtracao: {...} | null, pronto }
export function obterStatusFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo) });
  return chamar(`${base(clienteSlug)}/status?${query}`, { signal });
}

// origem "salva" = extração já gravada (não consulta a Shopee);
// origem "shopee" = nova extração (consulta a Shopee e grava).
export function processarFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo, ajustes = {}, origem = "shopee", extracaoId = null }, { signal } = {}) {
  return chamar(base(clienteSlug), {
    metodo: "POST",
    signal,
    corpo: {
      clienteContaId,
      periodo,
      origem,
      ...(extracaoId ? { extracaoId } : {}),
      ...corpoAjustes(ajustes),
    },
  });
}

// O servidor recalcula e só grava se a impressão bater com o que está na
// tela. 409 ENTREGA_JA_EXISTE → FechamentoApiError com entregaId/publicado.
export function salvarFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo, ajustes = {}, extracaoId, resultadoSha256, substituir = false }, { signal } = {}) {
  return chamar(`${base(clienteSlug)}/salvar`, {
    metodo: "POST",
    signal,
    corpo: {
      clienteContaId,
      periodo,
      extracaoId,
      resultadoSha256,
      ...corpoAjustes(ajustes),
      ...(substituir ? { substituir: true } : {}),
    },
  });
}

// Fechamento salvo: mesmo resultado (base congelada), com o Excel junto.
export function obterCalculoShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId }, { signal } = {}) {
  const query = new URLSearchParams({ conta: String(clienteContaId), periodo: String(periodo), excel: "1" });
  return chamar(`${base(clienteSlug)}/calculos/${encodeURIComponent(calculoId)}?${query}`, { signal });
}
