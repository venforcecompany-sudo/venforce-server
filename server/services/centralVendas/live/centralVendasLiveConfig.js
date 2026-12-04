// server/services/centralVendas/live/centralVendasLiveConfig.js
//
// Flags da camada LIVE. Tudo DESLIGADO por padrão; nenhuma combinação liga
// a LIVE para "todas" por engano de configuração.
//
//   CENTRAL_VENDAS_LIVE=true                 liga a coleta (webhook + incremental)
//   CENTRAL_VENDAS_LIVE_CONTAS=41,248 | *    contas da coleta (vazia ⇒ nenhuma)
//   CENTRAL_VENDAS_LIVE_LEITURA=true         leitura combinada oficial + LIVE (opt-in)
//   CENTRAL_VENDAS_LIVE_INTERVALO_MIN_S      ritmo mínimo do incremental (padrão 600)
//   CENTRAL_VENDAS_LIVE_INTERVALO_MAX_S      ritmo máximo (padrão 3600)
//   CENTRAL_VENDAS_LIVE_ORCAMENTO_CHAMADAS   teto de chamadas ML por conta por ciclo (padrão 60)
//   CENTRAL_VENDAS_LIVE_PAUSA_NOTURNO        janela sem LIVE, hora local (padrão "02:30-05:30")

const LIGADO = new Set(["true", "1", "on", "yes", "sim"]);

function ligado(v) {
  return v != null && LIGADO.has(String(v).trim().toLowerCase());
}

function inteiro(v, padrao, min, max) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return padrao;
  return Math.min(max, Math.max(min, n));
}

function listaContas(v) {
  const itens = String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (itens.includes("*")) return { todas: true, ids: null };
  const ids = new Set(itens.map(Number).filter((n) => Number.isInteger(n) && n > 0));
  return { todas: false, ids };
}

function contaNaLista(lista, clienteContaId) {
  if (lista.todas) return true;
  return clienteContaId != null && lista.ids.has(Number(clienteContaId));
}

function isColetaLiveHabilitada({ clienteContaId } = {}, env = process.env) {
  if (!ligado(env.CENTRAL_VENDAS_LIVE)) return false;
  return contaNaLista(listaContas(env.CENTRAL_VENDAS_LIVE_CONTAS), clienteContaId);
}

function isColetaLiveLigada(env = process.env) {
  if (!ligado(env.CENTRAL_VENDAS_LIVE)) return false;
  const l = listaContas(env.CENTRAL_VENDAS_LIVE_CONTAS);
  return l.todas || l.ids.size > 0;
}

// Leitura combinada: precisa da flag de leitura E a conta na lista da coleta
// (não faz sentido somar uma LIVE que ninguém atualiza).
function isLeituraLiveHabilitada({ clienteContaId } = {}, env = process.env) {
  if (!ligado(env.CENTRAL_VENDAS_LIVE_LEITURA)) return false;
  return contaNaLista(listaContas(env.CENTRAL_VENDAS_LIVE_CONTAS), clienteContaId);
}

function parametros(env = process.env) {
  const min = inteiro(env.CENTRAL_VENDAS_LIVE_INTERVALO_MIN_S, 600, 120, 3600);
  const max = Math.max(min, inteiro(env.CENTRAL_VENDAS_LIVE_INTERVALO_MAX_S, 3600, 300, 6 * 3600));
  const janela = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(String(env.CENTRAL_VENDAS_LIVE_PAUSA_NOTURNO || "02:30-05:30").trim());
  const pausa = janela
    ? { de: Number(janela[1]) * 60 + Number(janela[2]), ate: Number(janela[3]) * 60 + Number(janela[4]) }
    : { de: 150, ate: 330 };
  return {
    intervaloMinS: min,
    intervaloMaxS: max,
    orcamentoChamadas: inteiro(env.CENTRAL_VENDAS_LIVE_ORCAMENTO_CHAMADAS, 60, 5, 500),
    // Teto de pedidos que uma janela do incremental pode trazer de uma vez
    // (acima disso a janela é dividida ao meio).
    maxPedidosPorJanela: inteiro(env.CENTRAL_VENDAS_LIVE_MAX_PEDIDOS_JANELA, 500, 50, 2000),
    // Atraso do webhook: avisos repetidos do mesmo pedido (o ML manda 3–6) viram uma leitura.
    atrasoAvisoMs: inteiro(env.CENTRAL_VENDAS_LIVE_ATRASO_AVISO_MS, 45000, 0, 600000),
    // Acima disso a fila da conta vira uma varredura incremental (1 chamada a cada 50 pedidos).
    filaParaIncremental: inteiro(env.CENTRAL_VENDAS_LIVE_FILA_PARA_INCREMENTAL, 25, 1, 1000),
    pausaNoturno: pausa,
    intervaloChamadaMs: inteiro(env.CENTRAL_VENDAS_LIVE_INTERVALO_CHAMADA_MS, 250, 0, 5000),
    pausa429Ms: inteiro(env.CENTRAL_VENDAS_LIVE_PAUSA_429_S, 900, 60, 7200) * 1000,
    // Limpeza: só linhas INCORPORADAS há mais de N dias, no máximo M por vez.
    limpezaDias: inteiro(env.CENTRAL_VENDAS_LIVE_LIMPEZA_DIAS, 3, 1, 60),
    limpezaLote: inteiro(env.CENTRAL_VENDAS_LIVE_LIMPEZA_LOTE, 2000, 100, 20000),
    tickMs: inteiro(env.CENTRAL_VENDAS_LIVE_TICK_S, 30, 5, 600) * 1000,
  };
}

const TIMEZONE = "America/Sao_Paulo";

function minutoLocal(agora = new Date()) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(agora);
  const h = Number(p.find((x) => x.type === "hour").value);
  const m = Number(p.find((x) => x.type === "minute").value);
  return h * 60 + m;
}

function dentroDaPausaNoturna(agora, pausa) {
  const m = minutoLocal(agora);
  return pausa.de <= pausa.ate ? m >= pausa.de && m < pausa.ate : m >= pausa.de || m < pausa.ate;
}

function hojeLocal(agora = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
}

function diaAnterior(isoDia) {
  return new Date(Date.parse(`${isoDia}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
}

function ontemLocal(agora = new Date()) {
  return diaAnterior(hojeLocal(agora));
}

module.exports = {
  ontemLocal,
  diaAnterior,
  isColetaLiveHabilitada,
  isColetaLiveLigada,
  isLeituraLiveHabilitada,
  parametros,
  listaContas,
  dentroDaPausaNoturna,
  hojeLocal,
  minutoLocal,
  TIMEZONE,
};
