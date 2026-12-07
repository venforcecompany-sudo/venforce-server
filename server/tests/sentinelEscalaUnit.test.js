// server/tests/sentinelEscalaUnit.test.js
// S2 — carteira inteira: partes PURAS do agendamento justo, da admissão, do atalho (fast path) e da seleção `*`.
// Sem banco e sem ML. node --test tests/sentinelEscalaUnit.test.js

const test = require("node:test");
const assert = require("node:assert/strict");
const W = require("../services/sentinel/sentinelPollingWorker");
const { lerSelecao, admissaoLiberada } = require("../workers/sentinelWorker");
const { configAgenda } = require("../services/sentinel/sentinelAgendaBilling");
const { construirIndiceCusto } = require("../services/sentinel/sentinelCusto");

const MIN = 60000;

test("ordenarCiclo: atendida há mais tempo primeiro, NULLS FIRST, id desempata; novas só até o limite", () => {
  const agora = 1_000_000_000;
  const cp = new Map([
    [5, { ultimaExecMs: agora - 1 * MIN }],
    [3, { ultimaExecMs: agora - 9 * MIN }],
    [9, { ultimaExecMs: null }],
    [4, { ultimaExecMs: agora - 9 * MIN }],
  ]);
  const p = W.ordenarCiclo([1, 2, 3, 4, 5, 6, 7, 8, 9], cp, { novasMax: 2, admitirNovas: true, agoraMs: agora });
  assert.deepEqual(p.ordem, [9, 3, 4, 5, 1, 2]);
  assert.deepEqual(p.admitidas, [1, 2]);
  assert.deepEqual(p.aguardandoAdmissao, [6, 7, 8]);
  assert.equal(p.maiorEsperaS, 540);
});

test("ordenarCiclo: sem admissão (ciclo anterior não saudável) nenhuma nova entra; existentes seguem", () => {
  const p = W.ordenarCiclo([1, 2, 3], new Map([[2, { ultimaExecMs: 10 }]]), { novasMax: 3, admitirNovas: false, agoraMs: 20 });
  assert.deepEqual(p.ordem, [2]);
  assert.deepEqual(p.admitidas, []);
  assert.deepEqual(p.aguardandoAdmissao, [1, 3]);
});

test("ordenarCiclo: justiça — com k contas atendidas por ciclo, as N são atendidas em ⌈N/k⌉ ciclos e nenhuma espera 2 voltas", () => {
  const N = 77; const k = 10;
  const cp = new Map(Array.from({ length: N }, (_, i) => [i + 1, { ultimaExecMs: 0 }]));
  let agora = 1;
  const atendidasEm = new Map();
  for (let ciclo = 1; ciclo <= 3 * Math.ceil(N / k); ciclo += 1) {
    const { ordem } = W.ordenarCiclo([...cp.keys()], cp, { agoraMs: agora });
    for (const id of ordem.slice(0, k)) { cp.set(id, { ultimaExecMs: agora }); if (!atendidasEm.has(id)) atendidasEm.set(id, ciclo); }
    agora += 1;
  }
  assert.equal(atendidasEm.size, N);
  assert.ok(Math.max(...atendidasEm.values()) <= Math.ceil(N / k));
});

const indice = construirIndiceCusto([{ produto_id: "MLB1", custo_produto: 10, imposto_percentual: 5, id_model: null, sku: "" }]);
const itemGravado = (custo = 10, imposto = 5) => [{ item_id: "MLB1", variation_id: null, sku: null, custo_unitario: custo, imposto_percentual: imposto, estado_custo: "ok" }];
const order = (extra = {}) => ({ id: 77, date_last_updated: "2026-12-07T10:00:00.000Z", ...extra });
const gravado = (extra = {}) => ({ ms: Date.parse("2026-12-07T10:00:00.000Z"), estado: "confirmada", itens: itemGravado(), ...extra });
const semExc = { retentando: new Set() };

test("inalteradoNaJanela: só pula estável + mesma date + sem retentando + custo/imposto iguais à base ATUAL", () => {
  assert.equal(W.inalteradoNaJanela(order(), gravado(), semExc, indice), true);
  assert.equal(W.inalteradoNaJanela(order({ date_last_updated: "2026-12-07T10:00:00.001Z" }), gravado(), semExc, indice), false, "date nova");
  assert.equal(W.inalteradoNaJanela(order(), gravado({ estado: "provisoria" }), semExc, indice), false, "provisória nunca pula");
  assert.equal(W.inalteradoNaJanela(order(), gravado({ estado: "erro" }), semExc, indice), false);
  assert.equal(W.inalteradoNaJanela(order(), null, semExc, indice), false, "sem linha gravada");
  assert.equal(W.inalteradoNaJanela(order(), gravado(), { retentando: new Set(["77"]) }, indice), false, "retentando");
  assert.equal(W.inalteradoNaJanela(order(), gravado({ itens: itemGravado(9) }), semExc, indice), false, "custo mudou na base");
  assert.equal(W.inalteradoNaJanela(order(), gravado({ itens: itemGravado(10, 6) }), semExc, indice), false, "imposto mudou na base");
  assert.equal(W.inalteradoNaJanela(order(), gravado(), semExc, null), false, "sem índice ⇒ conservador");
  assert.equal(W.inalteradoNaJanela(order({ date_last_updated: null }), gravado(), semExc, indice), false);
});

test("inalteradoNaJanela: pack/envio compartilhado só pula com verificação completa recente (memória do worker)", () => {
  const agoraMs = 10 * 3600000;
  const pack = order({ pack_id: 555 });
  assert.equal(W.inalteradoNaJanela(pack, gravado(), semExc, indice), false, "sem memória (run-once/testes) nunca pula");
  assert.equal(W.inalteradoNaJanela(pack, gravado(), semExc, indice, { packVerificadoMs: agoraMs - 10 * MIN, agoraMs, packVerificacaoMs: 3600000 }), true);
  assert.equal(W.inalteradoNaJanela(pack, gravado(), semExc, indice, { packVerificadoMs: agoraMs - 61 * MIN, agoraMs, packVerificacaoMs: 3600000 }), false, "verificação vencida");
  assert.equal(W.inalteradoNaJanela(order(), gravado(), semExc, indice, { emGrupo: true }), false, "shipment compartilhado sem pack_id");
});

test("deveAvaliarIncidentes: sem Map avalia sempre; com Map só quando gravou/errou ou venceu o intervalo", () => {
  const nada = { porResultado: { pulado: 5 }, quarentena: 0, retentando: 0 };
  assert.equal(W.deveAvaliarIncidentes(null, 1, nada, { agoraMs: 0, intervaloMs: 900000 }), true);
  const m = new Map([[1, 1000]]);
  assert.equal(W.deveAvaliarIncidentes(m, 1, nada, { agoraMs: 2000, intervaloMs: 900000 }), false);
  assert.equal(W.deveAvaliarIncidentes(m, 1, { ...nada, porResultado: { gravado: 1 } }, { agoraMs: 2000, intervaloMs: 900000 }), true);
  assert.equal(W.deveAvaliarIncidentes(m, 1, nada, { agoraMs: 1000 + 900000, intervaloMs: 900000 }), true);
  assert.equal(W.deveAvaliarIncidentes(m, 2, nada, { agoraMs: 2000, intervaloMs: 900000 }), true, "conta nunca avaliada");
});

test("lerSelecao: `*`, lista, vazia e bloqueadas", () => {
  assert.deepEqual(lerSelecao({ SENTINEL_CONTAS_ALLOWLIST: "*", SENTINEL_CONTAS_BLOQUEADAS: "7, 9" }), { todas: true, ids: [], bloqueadas: [7, 9] });
  assert.deepEqual(lerSelecao({ SENTINEL_CONTAS_ALLOWLIST: "3,41,86", SENTINEL_CONTAS_BLOQUEADAS: "41" }), { todas: false, ids: [3, 86], bloqueadas: [41] });
  assert.deepEqual(lerSelecao({ SENTINEL_CONTAS_ALLOWLIST: " " }), { todas: false, ids: [], bloqueadas: [] });
});

test("configAgenda: SENTINEL_CONCILIACAO_CONTAS=* ⇒ todas:true; lista explícita intacta", () => {
  const a = configAgenda({ SENTINEL_CONCILIACAO_AGENDADA_ENABLED: "true", SENTINEL_CONCILIACAO_CONTAS: "*", SENTINEL_CONTAS_BLOQUEADAS: "5" });
  assert.equal(a.todas, true); assert.deepEqual(a.contas, []); assert.deepEqual(a.bloqueadas, [5]);
  const b = configAgenda({ SENTINEL_CONCILIACAO_AGENDADA_ENABLED: "true", SENTINEL_CONCILIACAO_CONTAS: "41" });
  assert.equal(b.todas, false); assert.deepEqual(b.contas, [41]);
});

test("admissaoLiberada: boot libera; ciclo com adiadas, pausa 429, orçamento ou lento bloqueia", () => {
  const cfg = { cicloMaxMs: 300000 };
  const ok = { resultado: "concluido", adiadas: [], pausa429Ate: null, contas: [], duracaoMs: 60000 };
  assert.equal(admissaoLiberada(null, cfg), true);
  assert.equal(admissaoLiberada(ok, cfg), true);
  assert.equal(admissaoLiberada({ ...ok, adiadas: [9] }, cfg), false);
  assert.equal(admissaoLiberada({ ...ok, pausa429Ate: "2026-12-07T10:00:00Z" }, cfg), false);
  assert.equal(admissaoLiberada({ ...ok, duracaoMs: 250000 }, cfg), false);
  assert.equal(admissaoLiberada({ ...ok, contas: [{ erro: "SENTINEL_ORCAMENTO_CHAMADAS" }] }, cfg), false);
  assert.equal(admissaoLiberada({ ...ok, resultado: "abortado" }, cfg), false);
});
