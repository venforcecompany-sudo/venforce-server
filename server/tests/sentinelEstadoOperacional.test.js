"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const inc = require("../services/sentinel/sentinelIncidentes");

const AGORA = Date.parse("2026-12-07T16:00:00Z");
const hb = { contas: [1, 2, 3], admitidas: [2], pausa429Ate: null };
const base = { contaId: 1, desativada: false, temCheckpoint: true, situacao: "ok", categoriaErro: null, atrasoSegundos: 5, checkpoint: "2026-12-07T15:59:55Z" };
const estado = (x, h = hb) => inc.estadoOperacional({ ...base, ...x }, h, AGORA);

test("estados operacionais saem da evidência", () => {
  assert.equal(estado({}), "ativo");
  assert.equal(estado({ temCheckpoint: false }), "aguardando_admissao");
  assert.equal(estado({ temCheckpoint: false, contaId: 9 }), "nao_monitorada");
  assert.equal(estado({ temCheckpoint: false }, null), "nao_monitorada");
  assert.equal(estado({ contaId: 2, situacao: "atrasada", atrasoSegundos: 20000 }), "carga_inicial");
  assert.equal(estado({ categoriaErro: "orcamento", situacao: "erro", atrasoSegundos: 21652 }), "limitado_orcamento");
  assert.equal(estado({ categoriaErro: "orcamento", situacao: "erro", atrasoSegundos: 30 * 3600 }), "falha_persistente");
  assert.equal(estado({ categoriaErro: "token", situacao: "atrasada", contaId: 9 }), "falha_autenticacao");
  assert.equal(estado({}, { ...hb, pausa429Ate: "2026-12-07T16:10:00Z" }), "pausa_api");
  assert.equal(estado({ desativada: true }), "desativada");
  assert.equal(estado({ categoriaErro: "api", situacao: "erro", atrasoSegundos: 9000 }), "falha_persistente");
  assert.equal(estado({ categoriaErro: "api", situacao: "ok_com_erro" }), "ativo_com_erro");
});

test("orçamento em conta atendida não abre caso; grant ausente é falha de autenticação", () => {
  const cfg = { leituraLimiteMin: 120 };
  const cp = (erro, horas, execMin = 1) => ({ ultimo_date_last_updated: new Date(AGORA - horas * 3600000), ultima_execucao_em: new Date(AGORA - execMin * 60000), ultimo_erro: erro });
  assert.deepEqual(inc.detectarLeituraAtrasada(cp("SENTINEL_ORCAMENTO_CHAMADAS: teto", 6), AGORA, cfg), []);
  assert.equal(inc.detectarLeituraAtrasada(cp("SENTINEL_ORCAMENTO_CHAMADAS: teto", 30), AGORA, cfg).length, 1);
  assert.equal(inc.detectarLeituraAtrasada(cp("SENTINEL_ORCAMENTO_CHAMADAS: teto", 6, 180), AGORA, cfg).length, 1);
  assert.equal(inc.detectarLeituraAtrasada(cp("SENTINEL_SEM_PROGRESSO: x", 6), AGORA, cfg).length, 1);
  const [caso] = inc.detectarLeituraAtrasada(cp("ML_GRANT_NOT_FOUND: Grant não encontrado", 3), AGORA, cfg);
  assert.equal(caso.detalhes.categoria, "token");
});

test("sem progresso persistente não vira carga saudável nem é ocultado pela tolerância", () => {
  const parada = { categoriaErro: "orcamento", situacao: "erro", atrasoSegundos: 6 * 3600 };
  assert.equal(estado({ ...parada, ciclosSemProgresso: 2 }), "limitado_orcamento");
  assert.equal(estado({ ...parada, ciclosSemProgresso: 3 }), "falha_persistente");
  assert.equal(estado({ ...parada, contaId: 2, checkpoint: null, atrasoSegundos: null, ciclosSemProgresso: 5 }), "falha_persistente");
  const cp = { ultimo_date_last_updated: new Date(AGORA - 6 * 3600000), ultima_execucao_em: new Date(AGORA - 60000), ultimo_erro: "SENTINEL_ORCAMENTO_CHAMADAS: teto", ciclos_sem_progresso: 3 };
  assert.equal(inc.detectarLeituraAtrasada(cp, AGORA, { leituraLimiteMin: 120 }).length, 1);
});

test("conta fora da seleção do worker não conta como monitorada, mesmo com checkpoint", async () => {
  const linha = (id) => ({ conta_id: id, ativo: true, ck_conta: id, ultimo_date_last_updated: new Date(AGORA - 9 * 3600000), ultima_execucao_em: new Date(AGORA - 9 * 3600000), ultimo_erro: null });
  const db = (hbAt, contas) => ({ query: async (sql) => {
    if (sql.includes("to_regclass")) return { rows: [{ t: "x" }] };
    if (sql.includes("worker_processo")) return { rows: [{ motivo: JSON.stringify({ polling: { contas } }), atualizado_em: hbAt }] };
    return { rows: [linha(1), linha(13)] };
  } });
  const ler = async (d) => inc.saudeContas(d, { contaIds: [1, 13], agora: AGORA, env: {} });
  for (const hbAt of [new Date(AGORA), new Date(AGORA - 5 * 3600000)]) {
    const [a, b] = await ler(db(hbAt, [1]));
    assert.equal(a.monitorada, true);
    assert.deepEqual([b.monitorada, b.situacao, b.estadoOperacional], [false, "nao_monitorada", "nao_monitorada"]);
  }
  const [, semEvidencia] = await ler(db(new Date(AGORA), []));
  assert.equal(semEvidencia.monitorada, true);
});
