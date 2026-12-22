// Filtro, contagem, ordenação e agrupamento da tabela. Funções puras sobre
// itens { conta, analise, pendencias, renovadaEm }.
import { SEVERIDADES, SITUACOES } from "./modelo.js";

// `soCliente` limita ao cliente ativo do Portal; o id vem do Shell, não da URL.
export const FILTROS_VAZIOS = Object.freeze({
  busca: "", marketplace: "", squad: "", gestor: "", saude: "", app: "", pendencia: "", situacao: "", soAcao: false, soCliente: false,
});

// Fila de trabalho: o que depende de alguém agora (mesma regra de
// server/services/integracoesCentral/pendencias.js).
export const precisaDeAcao = (p) => p.responsavel !== "sistema" && p.severidade !== "conferir";

const limpar = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

function casaBusca({ conta }, busca) {
  const termo = limpar(busca);
  if (!termo) return true;
  if (termo.startsWith("#")) return `#${conta.id}`.startsWith(termo);
  const alvo = limpar([conta.cliente.nome, conta.nome, conta.lojaNome, conta.lojaVinculada, conta.lojaSugerida, conta.jornada?.shopIdEsperado, `#${conta.id}`].filter(Boolean).join(" "));
  return termo.split(/\s+/).every((p) => alvo.includes(p));
}

const REGRAS = {
  busca: (i, v) => casaBusca(i, v),
  marketplace: (i, v) => i.conta.marketplace === v,
  squad: (i, v) => String(i.conta.squad?.id) === String(v),
  gestor: (i, v) => String(i.conta.gestor?.id) === String(v),
  saude: (i, v) => i.analise.eixos.tecnica.estado === v,
  // "erp" = com o app conectado; "!erp" = sem o app.
  app: (i, v) => {
    const sem = v.startsWith("!");
    const a = i.analise.apps.find((x) => x.app === (sem ? v.slice(1) : v));
    return Boolean(a) && a.conectado !== sem;
  },
  pendencia: (i, v) => i.pendencias.some((p) => p.tipo === v),
  situacao: (i, v) => i.analise.situacao === v,
  soAcao: (i) => i.pendencias.some(precisaDeAcao),
};

export function filtrar(itens, filtros, { ignorar = [], clienteId = null } = {}) {
  const ativos = Object.entries(filtros).filter(([k, v]) => v && REGRAS[k] && !ignorar.includes(k));
  const doCliente = filtros.soCliente && clienteId != null ? String(clienteId) : null;
  return itens.filter((i) => (!doCliente || String(i.conta.cliente.id) === doCliente) && ativos.every(([k, v]) => REGRAS[k](i, v)));
}

// Contas por situação sob os demais filtros: os números sempre batem com o que
// a tabela mostra ao clicar em cada indicador.
export function contarSituacoes(itens, filtros, opcoes = {}) {
  const base = filtrar(itens, filtros, { ...opcoes, ignorar: ["situacao"] });
  const r = { total: base.length, clientes: new Set(base.map((i) => i.conta.cliente.id)).size };
  for (const s of Object.keys(SITUACOES)) r[s] = base.filter((i) => i.analise.situacao === s).length;
  return r;
}

const ORDEM_SITUACAO = { conflito: 0, desconectada: 1, restricao: 2, aguardando: 3, operacional: 4 };
const texto = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });
const pior = (i) => (i.pendencias.length ? SEVERIDADES[i.pendencias[0].severidade].ordem : 9);
const nome = (a, b) => texto.compare(a.conta.cliente.nome, b.conta.cliente.nome) || texto.compare(a.conta.nome, b.conta.nome);

const COMPARAR = {
  cliente: nome,
  loja: (a, b) => texto.compare(a.conta.lojaVinculada || "~", b.conta.lojaVinculada || "~"),
  apps: (a, b) => a.analise.eixos.cobertura.conectados / a.analise.eixos.cobertura.total - b.analise.eixos.cobertura.conectados / b.analise.eixos.cobertura.total,
  situacao: (a, b) => pior(a) - pior(b) || ORDEM_SITUACAO[a.analise.situacao] - ORDEM_SITUACAO[b.analise.situacao],
};

export function ordenar(itens, { campo, direcao }) {
  const s = direcao === "desc" ? -1 : 1;
  if (campo === "renovacao") {
    return [...itens].sort((a, b) => {
      if (!a.renovadaEm || !b.renovadaEm) return (a.renovadaEm ? 0 : 1) - (b.renovadaEm ? 0 : 1) || nome(a, b);
      return s * (new Date(a.renovadaEm) - new Date(b.renovadaEm)) || nome(a, b);
    });
  }
  return [...itens].sort((a, b) => s * COMPARAR[campo](a, b) || nome(a, b));
}

export function agruparPorCliente(itens) {
  const grupos = new Map();
  for (const i of itens) {
    const { id } = i.conta.cliente;
    if (!grupos.has(id)) grupos.set(id, { cliente: i.conta.cliente, squad: i.conta.squad, gestor: i.conta.gestor, itens: [] });
    grupos.get(id).itens.push(i);
  }
  return [...grupos.values()];
}
