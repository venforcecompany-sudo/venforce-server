// Worker da recorrência: flag default OFF, sem timer quando desligado, um
// disparo por tick após a hora local, erro não derruba o processo.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createShopeeFlashSaleRecorrenciaWorker,
  workerHabilitadoDoEnv,
} = require("../services/shopee/shopeeFlashSaleRecorrenciaWorker");

const TZ = "America/Sao_Paulo";

function criarTimerFalso() {
  const agenda = [];
  let id = 0;
  return {
    agenda,
    setTimeoutFn(fn, ms) {
      id += 1;
      agenda.push({ id, fn, ms, cancelado: false });
      return id;
    },
    clearTimeoutFn(tid) {
      const t = agenda.find((x) => x.id === tid);
      if (t) t.cancelado = true;
    },
  };
}

function criarServicoFalso() {
  const chamadas = [];
  const estado = { erro: null };
  return {
    chamadas,
    estado,
    service: {
      async executarRecorrencias(opts) {
        chamadas.push({ metodo: "executarRecorrencias", opts });
        if (estado.erro) throw estado.erro;
        return { executado: true, resumo: { criadas: 1 } };
      },
      async reconciliarPendentes(opts) {
        chamadas.push({ metodo: "reconciliarPendentes", opts });
        return { tentadas: 0 };
      },
    },
  };
}

function criarWorker(over = {}) {
  const timer = over.timer || criarTimerFalso();
  const falso = over.servico || criarServicoFalso();
  const logger = over.logger || { log() {}, error() {}, warn() {} };
  const worker = createShopeeFlashSaleRecorrenciaWorker({
    env: over.env || {},
    agora: over.agora || (() => Date.parse("2026-12-08T12:01:00Z")), // 09:01 BRT
    setTimeoutFn: timer.setTimeoutFn,
    clearTimeoutFn: timer.clearTimeoutFn,
    getService: () => falso.service,
    logger,
    timeZone: TZ,
    intervaloMs: 300000,
  });
  return { worker, timer, falso, logger };
}

test("flag do worker só liga com o valor exato true", () => {
  assert.equal(workerHabilitadoDoEnv({}), false);
  assert.equal(workerHabilitadoDoEnv({ SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "false" }), false);
  assert.equal(workerHabilitadoDoEnv({ SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "1" }), false);
  assert.equal(workerHabilitadoDoEnv({ SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "TRUE" }), true);
});

test("desligado por padrão: iniciar() não agenda timer e tick não executa", async () => {
  const { worker, timer, falso } = criarWorker({ env: {} });
  assert.equal(worker.iniciar(), false);
  assert.equal(timer.agenda.length, 0);
  const r = await worker.dispararTick();
  assert.equal(r.executado, false);
  assert.equal(r.motivo, "DESLIGADO");
  assert.equal(falso.chamadas.length, 0);
});

test("ligado: agenda timer, tick antes da hora não executa e depois da hora executa", async () => {
  const timer = criarTimerFalso();
  let agora = Date.parse("2026-12-08T11:30:00Z"); // 08:30 BRT, antes das 09:00
  const { worker, falso } = criarWorker({
    env: { SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "true", SHOPEE_FLASH_SALE_RECORRENCIA_HORA: "09:00" },
    timer,
    agora: () => agora,
  });
  assert.equal(worker.iniciar(), true);
  assert.equal(timer.agenda.length, 1);
  assert.equal(timer.agenda[0].ms, 300000);

  let r = await worker.dispararTick();
  assert.equal(r.motivo, "FORA_DO_HORARIO");
  assert.equal(falso.chamadas.length, 0);

  agora = Date.parse("2026-12-08T12:01:00Z"); // 09:01 BRT
  r = await worker.dispararTick();
  assert.equal(r.executado, true);
  assert.equal(falso.chamadas.length, 1);
  assert.equal(falso.chamadas[0].metodo, "executarRecorrencias");
});

test("erro do service não derruba o worker e é logado sem dados sensíveis", async () => {
  const linhas = [];
  const logger = { log() {}, warn() {}, error: (...a) => linhas.push(a.join(" ")) };
  const { worker, falso } = criarWorker({
    env: { SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "true" },
    logger,
  });
  const e = new Error("falhou access_token=SEGREDO");
  e.code = "ERRO_TESTE";
  falso.estado.erro = e;
  const r = await worker.dispararTick();
  assert.equal(r.executado, false);
  assert.equal(r.motivo, "ERRO");
  assert.equal(linhas.length, 1);
  assert.ok(linhas[0].includes("ERRO_TESTE"));
  assert.ok(!linhas[0].includes("SEGREDO"));
});

test("parar() cancela o timer e impede novos disparos", async () => {
  const timer = criarTimerFalso();
  const { worker, falso } = criarWorker({
    env: { SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "true" },
    timer,
  });
  assert.equal(worker.iniciar(), true);
  const id = timer.agenda[0].id;
  await worker.parar();
  assert.equal(timer.agenda.find((x) => x.id === id).cancelado, true);
  const r = await worker.dispararTick();
  assert.equal(r.motivo, "PARADO");
  assert.equal(falso.chamadas.length, 0);
});
