// frontend-react/src/utils/financeiro/pendenciasShopeeApi.js
//
// Pendências do fechamento Shopee via API agrupadas pelo que a pessoa precisa
// fazer: custo (corrigir a base), extração (dados da Shopee incompletos),
// despesas (informar Ads/Venforce/FULL) e financeiras (eventos do mês que
// pedem conferência, ex.: devoluções). Só classifica os códigos do motor —
// não muda severidade nem conta nada de novo.

export const GRUPOS_PENDENCIA_SHOPEE = [
  { id: "custo", rotulo: "Custo", acao: "corrigir a base de custos e recalcular" },
  { id: "extracao", rotulo: "Extração", acao: "fazer uma nova extração da Shopee" },
  { id: "despesas", rotulo: "Despesas complementares", acao: "informar em Ajustes do período" },
  { id: "financeira", rotulo: "Financeiras", acao: "conferir no Excel (não bloqueiam o LC)" },
];

const GRUPO_POR_CODIGO = {
  BASE_NAO_RESOLVIDA: "custo",
  CUSTO_AUSENTE: "custo",
  COBERTURA_NAO_REPRESENTATIVA: "custo",
  COBERTURA_PARCIAL: "custo",
  EXTRACAO_INCOMPLETA: "extracao",
  ESCROW_SEM_VALOR: "extracao",
  LIBERACOES_INDISPONIVEIS: "extracao",
  SNAPSHOT_AMOSTRA: "extracao",
  QUANTIDADE_AUSENTE: "extracao",
  MOEDA_NAO_BRL: "extracao",
  DESPESAS_NAO_INFORMADAS: "despesas",
  ADS_NAO_INFORMADO: "despesas",
  AJUSTES_INCONSISTENTES: "despesas",
  ADS_RECARGA_NO_REPASSE: "despesas",
  AFILIADOS_JA_NO_ESCROW: "despesas",
};

export function grupoDaPendenciaShopee(codigo) {
  return GRUPO_POR_CODIGO[codigo] || "financeira";
}

export function classificarPendenciasShopee(pendencias) {
  const grupos = { custo: [], extracao: [], despesas: [], financeira: [] };
  for (const p of pendencias || []) grupos[grupoDaPendenciaShopee(p.codigo)].push(p);
  const bloqueantes = (pendencias || []).filter((p) => p.severidade === "bloqueante").length;
  return { grupos, total: (pendencias || []).length, bloqueantes };
}

// "Custo 0 · Financeiras 7 · Despesas 2" — só os grupos com algo, na ordem.
export function resumoPendenciasShopee(pendencias) {
  const { grupos, total } = classificarPendenciasShopee(pendencias);
  if (!total) return "Nenhuma pendência";
  return GRUPOS_PENDENCIA_SHOPEE.filter((g) => grupos[g.id].length)
    .map((g) => `${g.rotulo} ${grupos[g.id].length}`)
    .join(" · ");
}
