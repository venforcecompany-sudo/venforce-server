// Worker da recorrência diária Shopee.
//
// A execução real é OPT-IN: só liga com
// SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED=true (default OFF — qualquer
// outro valor, inclusive "1"/"false", é OFF). Sem a flag, não existe timer nem
// chamada de escrita; configuração/prévia/histórico continuam funcionando.
//
// A cada tick (default 5 min):
//   - antes da hora local configurada (default 09:00, America/Sao_Paulo): não
//     faz nada;
//   - depois: chama service.executarRecorrencias, que reconcilia execuções
//     ambíguas por GET e cria no máximo UMA oferta por loja/dia (índice único
//     no banco). Repetir o tick no mesmo dia é seguro: o banco barra o claim.
//
// Nunca chama delete/update de oferta: pausar/desligar não cancela nada.
const {
  TZ_PADRAO,
  parseHora,
  partesNoFuso,
} = require("./shopeeFlashSaleRecorrenciaDominio");
const { horaDoEnv, workerHabilitadoDoEnv } = require("./shopeeFlashSaleRecorrenciaService");

const LOG = "[Shopee Recorrencia]";
const INTERVALO_PADRAO_MS = 5 * 60 * 1000;

function intervaloDoEnv(env = process.env) {
  const n = Number.parseInt(env.SHOPEE_FLASH_SALE_RECORRENCIA_INTERVALO_MS, 10);
  return Number.isFinite(n) && n >= 60000 ? n : INTERVALO_PADRAO_MS;
}

function createShopeeFlashSaleRecorrenciaWorker({
  env = process.env,
  agora = Date.now,
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutFn = (t) => clearTimeout(t),
  getService = () => require("./shopeeFlashSaleRecorrenciaService").createShopeeFlashSaleRecorrenciaService(),
  logger = console,
  timeZone = TZ_PADRAO,
  intervaloMs,
} = {}) {
  const estado = {
    iniciado: false,
    parado: false,
    timer: null,
    emExecucao: false,
    ultimoResultado: null,
    intervaloMs: intervaloMs || intervaloDoEnv(env),
    hora: horaDoEnv(env),
  };

  function habilitado() {
    return workerHabilitadoDoEnv(env);
  }

  function dentroDaHora(nowMs) {
    const alvo = parseHora(estado.hora) || parseHora("09:00");
    const p = partesNoFuso(nowMs, timeZone);
    return p.hora > alvo.hora || (p.hora === alvo.hora && p.minuto >= alvo.minuto);
  }

  function codigoSeguro(err) {
    return err && typeof err.code === "string" ? err.code.slice(0, 64) : "ERRO_INTERNO";
  }

  async function dispararTick() {
    if (estado.parado) return { executado: false, motivo: "PARADO" };
    if (!habilitado()) return { executado: false, motivo: "DESLIGADO" };
    if (estado.emExecucao) return { executado: false, motivo: "EM_ANDAMENTO" };
    if (!dentroDaHora(agora())) return { executado: false, motivo: "FORA_DO_HORARIO" };
    estado.emExecucao = true;
    try {
      const resultado = await getService().executarRecorrencias({ agoraMs: agora() });
      estado.ultimoResultado = resultado;
      return resultado;
    } catch (err) {
      logger.error(`${LOG} worker erro=${codigoSeguro(err)}`);
      return { executado: false, motivo: "ERRO" };
    } finally {
      estado.emExecucao = false;
    }
  }

  function agendar() {
    if (estado.parado) return;
    estado.timer = setTimeoutFn(() => {
      estado.timer = null;
      dispararTick()
        .catch((err) => logger.error(`${LOG} worker erro=${codigoSeguro(err)}`))
        .finally(() => agendar());
    }, estado.intervaloMs);
    if (estado.timer && typeof estado.timer.unref === "function") estado.timer.unref();
  }

  function iniciar() {
    if (estado.iniciado && !estado.parado) return true;
    if (!habilitado()) {
      logger.log(`${LOG} execução agendada desabilitada (SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED != true)`);
      return false;
    }
    estado.parado = false;
    estado.iniciado = true;
    agendar();
    logger.log(`${LOG} execução agendada habilitada (hora local ${estado.hora} ${timeZone})`);
    return true;
  }

  async function parar() {
    estado.parado = true;
    estado.iniciado = false;
    if (estado.timer && typeof clearTimeoutFn === "function") clearTimeoutFn(estado.timer);
    estado.timer = null;
    return true;
  }

  function info() {
    return {
      iniciado: estado.iniciado,
      habilitado: habilitado(),
      hora: estado.hora,
      timezone: timeZone,
      intervaloMs: estado.intervaloMs,
      emExecucao: estado.emExecucao,
      temTimer: Boolean(estado.timer),
    };
  }

  return { iniciar, parar, dispararTick, estado: info };
}

let padrao = null;
function instancia() {
  if (!padrao) padrao = createShopeeFlashSaleRecorrenciaWorker();
  return padrao;
}

module.exports = {
  createShopeeFlashSaleRecorrenciaWorker,
  workerHabilitadoDoEnv,
  intervaloDoEnv,
  INTERVALO_PADRAO_MS,
  shopeeFlashSaleRecorrenciaWorker: {
    iniciar: () => instancia().iniciar(),
    parar: () => (padrao ? padrao.parar() : Promise.resolve(true)),
    dispararTick: () => instancia().dispararTick(),
    estado: () => (padrao ? padrao.estado() : null),
  },
};
