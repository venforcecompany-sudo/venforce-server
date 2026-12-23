// frontend-react/src/utils/financeiro/entregaConteudo.js
//
// Conteúdo MANUAL da entrega ao cliente (destaques, pontos de atenção e plano
// de prioridades) e, opcionalmente, a seção "Comparativo de meses"
// (payload_json.entrega.comparativo — CONTRATOS.md §6.1/§6.6), no MESMO
// formato que o relatório público lê (Portal/relatorio-publico.js extractData
// → payload_json.entrega):
//
//   entrega.destaques   string[]
//   entrega.atencoes    string[]
//   entrega.prioridades { alta|media|baixa: [{ titulo, desc, data }] }
//   entrega.comparativo objeto | null (ausente quando nunca existiu)

import { normalizarComparativoEntrega } from "./comparativoMeses.js";

export const NIVEIS_PRIORIDADE = [
  { id: "alta", label: "Alta prioridade" },
  { id: "media", label: "Média prioridade" },
  { id: "baixa", label: "Baixa prioridade" },
];

const txt = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const chaveComparacao = (v) => txt(v).trim().toLowerCase();
const listaValores = (v) => (Array.isArray(v) ? v.map(txt) : []);

export function conteudoVazio() {
  return { destaques: [], atencoes: [], prioridades: { alta: [], media: [], baixa: [] }, comparativo: null };
}

export function conteudoDoPayload(entregaSalva) {
  const e = entregaSalva && typeof entregaSalva === "object" ? entregaSalva : {};
  const lista = (v) => (Array.isArray(v) ? v.map(txt).filter((s) => s.trim()) : []);
  const prio = e.prioridades && typeof e.prioridades === "object" ? e.prioridades : {};
  const acoes = (v) =>
    (Array.isArray(v) ? v : [])
      .map((a) => ({ titulo: txt(a?.titulo), desc: txt(a?.desc), data: txt(a?.data) }))
      .filter((a) => a.titulo.trim() || a.desc.trim() || a.data.trim());
  return {
    destaques: lista(e.destaques),
    atencoes: lista(e.atencoes),
    prioridades: { alta: acoes(prio.alta), media: acoes(prio.media), baixa: acoes(prio.baixa) },
    comparativo: normalizarComparativoEntrega(e.comparativo),
  };
}

// O que vai para payload_json.entrega. Identidade (cliente/competência) é
// a do contexto, só para leitura do relatório — não é editável na tela.
// `comparativoRemovido` só é true quando a equipe removeu uma seção que
// existia: aí vai `comparativo: null` para o servidor saber que saiu. Entrega
// que nunca teve comparativo não ganha a chave.
export function conteudoParaPayload(conteudo, { cliente = null, periodo = null, comparativoRemovido = false } = {}) {
  const limpa = (lista) => (lista || []).map((s) => txt(s).trim()).filter(Boolean);
  const acoes = (lista) =>
    (lista || [])
      .map((a) => ({ titulo: txt(a.titulo).trim(), desc: txt(a.desc).trim(), data: txt(a.data).trim() }))
      .filter((a) => a.titulo);
  const payload = {
    ...(cliente ? { cliente } : {}),
    ...(periodo ? { periodo } : {}),
    destaques: limpa(conteudo?.destaques),
    atencoes: limpa(conteudo?.atencoes),
    prioridades: {
      alta: acoes(conteudo?.prioridades?.alta),
      media: acoes(conteudo?.prioridades?.media),
      baixa: acoes(conteudo?.prioridades?.baixa),
    },
  };
  const comparativo = conteudo?.comparativo;
  if (comparativo && typeof comparativo === "object") {
    payload.comparativo = normalizarComparativoEntrega(comparativo);
  } else if (comparativoRemovido) {
    payload.comparativo = null;
  }
  return payload;
}

export function mesmoConteudo(a, b) {
  const norm = (c) => JSON.stringify(conteudoParaPayload(c, { comparativoRemovido: true }));
  return norm(a) === norm(b);
}

function acrescentarLista(atual, novos) {
  const base = listaValores(atual).filter((s) => s.trim() !== "");
  const vistos = new Set(base.map(chaveComparacao));
  const saida = [...base];
  for (const item of listaValores(novos)) {
    const valor = item.trim();
    if (!valor) continue;
    const chave = chaveComparacao(valor);
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push(valor);
  }
  return saida;
}

function acrescentarAcoes(atual, novos) {
  const base = (Array.isArray(atual) ? atual : [])
    .filter((a) => a && typeof a === "object")
    .map((a) => ({ ...a, titulo: txt(a.titulo), desc: txt(a.desc), data: txt(a.data) }))
    .filter((a) => a.titulo.trim() !== "" || a.desc.trim() !== "" || a.data.trim() !== "");
  const vistos = new Set(base.filter((a) => a.titulo.trim() !== "").map((a) => chaveComparacao(a.titulo)));
  const saida = [...base];
  for (const item of Array.isArray(novos) ? novos : []) {
    if (!item || typeof item !== "object") continue;
    const acao = { titulo: txt(item.titulo).trim(), desc: txt(item.desc).trim(), data: txt(item.data).trim() };
    if (!acao.titulo) continue;
    const chave = chaveComparacao(acao.titulo);
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push(acao);
  }
  return saida;
}

// Conteúdo novo com os itens atuais INTACTOS, na mesma ordem, e os novos no
// fim. Duplicados (trim, sem diferenciar maiúsculas; ações pelo título no
// mesmo nível) não entram. Linhas vazias atuais somem só se vazias.
// Aceita o rascunho inteiro ({ conteudo, comparativo }) ou só o conteúdo.
export function acrescentarRascunho(conteudo, rascunho) {
  const base = conteudo && typeof conteudo === "object" ? conteudo : conteudoVazio();
  const adicao =
    rascunho && typeof rascunho === "object" && Object.prototype.hasOwnProperty.call(rascunho, "conteudo")
      ? rascunho.conteudo || {}
      : rascunho && typeof rascunho === "object"
        ? rascunho
        : {};
  const prioAtual = base.prioridades && typeof base.prioridades === "object" ? base.prioridades : {};
  const prioNova = adicao.prioridades && typeof adicao.prioridades === "object" ? adicao.prioridades : {};
  const prioridades = {};
  for (const nivel of ["alta", "media", "baixa"]) {
    prioridades[nivel] = acrescentarAcoes(prioAtual[nivel], prioNova[nivel]);
  }
  return {
    ...base,
    destaques: acrescentarLista(base.destaques, adicao.destaques),
    atencoes: acrescentarLista(base.atencoes, adicao.atencoes),
    prioridades,
  };
}
