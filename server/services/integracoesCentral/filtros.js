// Filtros da listagem. Os mesmos valem para contas, pendências e indicadores,
// sempre sobre itens que já passaram pelo recorte da carteira.
const { precisaDeAcao, SEVERIDADES } = require("./pendencias");

const limpar = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const SITUACOES = Object.freeze(["operacional", "restricao", "desconectada", "aguardando", "conflito"]);

function casaBusca({ conta }, busca) {
  const termo = limpar(busca);
  if (termo.startsWith("#")) return `#${conta.id}`.startsWith(termo);
  const alvo = limpar([conta.cliente.nome, conta.nome, conta.lojaNome, conta.lojaVinculada, conta.lojaSugerida, conta.jornada?.shopIdEsperado, `#${conta.id}`].filter(Boolean).join(" "));
  return termo.split(/\s+/).every((p) => alvo.includes(p));
}

const REGRAS = {
  busca: casaBusca,
  cliente: (i, v) => String(i.conta.cliente.id) === v,
  marketplace: (i, v) => i.conta.marketplace === v,
  squad: (i, v) => String(i.conta.squad?.id) === v,
  gestor: (i, v) => String(i.conta.gestor?.id) === v,
  saude: (i, v) => i.analise.eixos.tecnica.estado === v,
  identidade: (i, v) => i.analise.eixos.identidade.estado === v,
  // "erp" = com o app conectado; "!erp" = sem o app.
  app: (i, v) => {
    const falta = v.startsWith("!");
    const a = i.analise.apps.find((x) => x.app === (falta ? v.slice(1) : v));
    return Boolean(a) && a.conectado !== falta;
  },
  pendencia: (i, v) => i.pendencias.some((p) => p.tipo === v),
  situacao: (i, v) => i.analise.situacao === v,
  soAcao: (i, v) => v !== "1" || i.pendencias.some(precisaDeAcao),
};

function lerFiltros(query = {}) {
  const f = {};
  for (const k of Object.keys(REGRAS)) if (typeof query[k] === "string" && query[k].trim()) f[k] = query[k].trim().slice(0, 120);
  return f;
}

function filtrar(itens, filtros, ignorar = null) {
  const ativos = Object.entries(filtros).filter(([k]) => k !== ignorar);
  return itens.filter((i) => ativos.every(([k, v]) => REGRAS[k](i, v)));
}

// Contas por situação sob os demais filtros: o número do indicador é o que a
// lista mostra ao clicar nele.
function resumir(itens, filtros) {
  const base = filtrar(itens, filtros, "situacao");
  const situacoes = Object.fromEntries(SITUACOES.map((s) => [s, base.filter((i) => i.analise.situacao === s).length]));
  return { total: base.length, clientes: new Set(base.map((i) => i.conta.cliente.id)).size, ...situacoes, pendencias: base.reduce((n, i) => n + i.pendencias.filter(precisaDeAcao).length, 0) };
}

const PESO = { conflito: 0, desconectada: 1, restricao: 2, aguardando: 3, operacional: 4 };
const texto = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });
const nome = (a, b) => texto.compare(a.conta.cliente.nome, b.conta.cliente.nome) || texto.compare(a.conta.nome, b.conta.nome) || a.conta.id - b.conta.id;
const pior = (i) => (i.pendencias.length ? SEVERIDADES[i.pendencias[0].severidade] : 9);
const ORDENS = { cliente: nome, situacao: (a, b) => pior(a) - pior(b) || PESO[a.analise.situacao] - PESO[b.analise.situacao] || nome(a, b) };
const ordenar = (itens, campo) => [...itens].sort(ORDENS[campo] || ORDENS.situacao);

module.exports = { SITUACOES, lerFiltros, filtrar, resumir, ordenar };
