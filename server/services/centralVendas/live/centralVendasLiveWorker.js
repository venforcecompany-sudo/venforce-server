// server/services/centralVendas/live/centralVendasLiveWorker.js
//
// Agendador da camada LIVE, dentro do processo da API (como o noturno):
//   - só com CENTRAL_VENDAS_LIVE=true e contas na lista;
//   - um tick a cada CENTRAL_VENDAS_LIVE_TICK_S (padrão 30 s), sem reentrância;
//   - UMA conta por vez (concorrência 1): a LIVE nunca disputa a API em paralelo
//     com ela mesma, e cede ao noturno (janela 02:30–05:30 e sync da conta rodando);
//   - recuperação após reinício: fila, marca d'água e ritmo ficam no banco;
//     um lease expirado (processo morto) libera a conta sozinho;
//   - limpeza de hora em hora, só de linhas já incorporadas pelo noturno.

const config = require("./centralVendasLiveConfig");
const repo = require("./centralVendasLiveRepository");
const service = require("./centralVendasLiveService");

const LOG = "[central-live]";
const CONTAS_TTL_MS = 10 * 60 * 1000;
const LIMPEZA_MS = 60 * 60 * 1000;
const CONTAS_POR_TICK = 3;

const estado = { timer: null, rodando: null, parado: true, contas: { em: 0, ids: [] }, ultimaLimpeza: 0, ticks: 0 };

async function contasDaLive(db, agoraMs) {
  if (agoraMs - estado.contas.em < CONTAS_TTL_MS) return estado.contas.ids;
  const lista = config.listaContas(process.env.CENTRAL_VENDAS_LIVE_CONTAS);
  const { rows } = await db.query(
    `SELECT cc.id FROM cliente_contas cc JOIN clientes c ON c.id = cc.cliente_id
      WHERE lower(cc.marketplace) = 'meli' AND cc.ativo = true AND c.ativo IS NOT FALSE
        AND cc.external_account_id IS NOT NULL AND trim(cc.external_account_id) <> ''
        AND ($1::boolean OR cc.id = ANY($2::int[]))
      ORDER BY cc.id`,
    [lista.todas, lista.todas ? [] : [...lista.ids]]
  );
  const ids = rows.map((r) => Number(r.id));
  await repo.garantirContas(db, ids);
  estado.contas = { em: agoraMs, ids };
  return ids;
}

async function tick(deps = {}) {
  const db = deps.db || require("../../../config/database");
  const agoraMs = (deps.agora || Date.now)();
  if (!config.isColetaLiveLigada()) return { status: "desligada" };
  const p = config.parametros();
  if (config.dentroDaPausaNoturna(new Date(agoraMs), p.pausaNoturno)) return { status: "janela_noturno" };
  if (!(await repo.tabelasDisponiveis(db))) return { status: "tabelas_ausentes" };
  const ids = await contasDaLive(db, agoraMs);
  const devidas = await repo.contasDevidas(db, { ids, agoraMs, limite: CONTAS_POR_TICK });
  const resultados = [];
  for (const c of devidas) {
    if (estado.parado && !deps.forcar) break;
    resultados.push({ clienteContaId: c.clienteContaId, ...(await service.processarConta(c.clienteContaId, deps.servico || {})) });
  }
  if (agoraMs - estado.ultimaLimpeza > LIMPEZA_MS) {
    estado.ultimaLimpeza = agoraMs;
    const n = await repo.limparIncorporados(db, { dias: p.limpezaDias, lote: p.limpezaLote });
    if (n) console.log(`${LOG} limpeza: ${n} linha(s) LIVE já incorporadas pelo noturno removidas`);
  }
  return { status: "ok", resultados };
}

function habilitado() {
  return config.isColetaLiveLigada();
}

function iniciar() {
  if (!habilitado()) return false;
  if (estado.timer) return true;
  estado.parado = false;
  const { tickMs } = config.parametros();
  const agendar = (ms) => {
    estado.timer = setTimeout(async () => {
      if (estado.parado) return;
      estado.ticks += 1;
      estado.rodando = tick().catch((err) => console.error(`${LOG} tick falhou:`, err?.message || err));
      await estado.rodando;
      estado.rodando = null;
      if (!estado.parado) agendar(tickMs);
    }, ms);
    if (typeof estado.timer.unref === "function") estado.timer.unref();
  };
  // Primeiro tick 60 s depois do boot: nunca disputa o boot com as migrations/recuperações.
  agendar(60 * 1000);
  console.log(`${LOG} iniciada (tick ${Math.round(tickMs / 1000)} s; contas: ${process.env.CENTRAL_VENDAS_LIVE_CONTAS})`);
  return true;
}

async function parar({ aguardarMs = 15000 } = {}) {
  estado.parado = true;
  if (estado.timer) clearTimeout(estado.timer);
  estado.timer = null;
  if (estado.rodando) {
    await Promise.race([estado.rodando, new Promise((r) => setTimeout(r, aguardarMs))]);
  }
}

module.exports = { iniciar, parar, habilitado, tick, _estado: estado };
