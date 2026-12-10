// Repositório da recorrência com `db` FALSO: sem Postgres, mas prova SQL
// parametrizado, filtro por conta (tenant), conflito de unicidade como
// {criado:false} e UPDATE condicionado por status.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createShopeeFlashSaleRecorrenciaRepository } = require("../services/shopee/shopeeFlashSaleRecorrenciaRepository");

function criarDb(handler) {
  const queries = [];
  const db = {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      return (await handler(sql, params)) || { rows: [] };
    },
  };
  return db;
}

test("obterRecorrenciaPorConta e obterShopIdDaLoja filtram conta e grant ativo", async () => {
  const db = criarDb((sql) => {
    if (/FROM shopee_flash_sale_recorrencias/.test(sql)) return { rows: [{ id: 1, cliente_conta_id: 48 }] };
    return { rows: [{ shop_id: 555 }] };
  });
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  const row = await repo.obterRecorrenciaPorConta(48);
  assert.equal(row.id, 1);
  const shop = await repo.obterShopIdDaLoja(48);
  assert.equal(shop, "555");
  assert.match(db.queries[0].sql, /WHERE r\.cliente_conta_id = \$1/);
  assert.deepEqual(db.queries[0].params, [48]);
  assert.match(db.queries[1].sql, /ambiente = 'live'/);
  assert.match(db.queries[1].sql, /app = 'marketing'/);
  assert.match(db.queries[1].sql, /status = 'active'/);
  assert.deepEqual(db.queries[1].params, [48]);
});

test("listarAtivas só busca ativa=true, com limite parametrizado e cursor por id", async () => {
  const db = criarDb(() => ({ rows: [] }));
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  await repo.listarAtivas(500);
  assert.match(db.queries[0].sql, /WHERE r\.ativa = TRUE/);
  assert.deepEqual(db.queries[0].params, [100, 0]);
  await repo.listarAtivas(20, { aposId: 42 });
  assert.match(db.queries[1].sql, /r\.id > \$2::bigint/);
  assert.deepEqual(db.queries[1].params, [20, 42]);
});

test("salvarConfig usa transação, lock por conta e grava snapshot versionado", async () => {
  const chamadas = [];
  const client = {
    async query(sql, params) {
      chamadas.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: [] }; // primeira configuração
      if (/INSERT INTO shopee_flash_sale_recorrencias/.test(sql)) return { rows: [{ id: 10 }] };
      if (/MAX\(versao\)/.test(sql)) return { rows: [{ versao: 1 }] };
      if (/INSERT INTO shopee_flash_sale_recorrencia_snapshots/.test(sql)) return { rows: [{ id: 20 }] };
      if (/^UPDATE shopee_flash_sale_recorrencias SET/.test(sql.trim())) return { rows: [{ id: 10 }] };
      return { rows: [] };
    },
    release() {},
  };
  const db = { connect: async () => client };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  // O SELECT final pós-commit usa o mesmo `db` (sem connect), então o fake
  // precisa responder query direto também.
  db.query = async () => ({ rows: [{ id: 10, cliente_conta_id: 48, snapshot_versao: 1, snapshot_fingerprint: "sha256:x" }] });

  const row = await repo.salvarConfig({
    clienteId: 7, clienteContaId: 48, shopId: 555,
    baseFlashSaleId: 802, baseTimeslotId: 9, baseStartTime: 1, baseEndTime: 2,
    regra: { modo: "pct", valor: 50 }, excecoes: {}, ativa: false,
    snapshot: { fingerprint: "sha256:x", itens: { anuncios: [] }, criterios: {} },
    userId: null,
  });
  assert.equal(row.id, 10);
  assert.equal(chamadas[0].sql, "BEGIN");
  assert.match(chamadas[1].sql, /FOR UPDATE/);
  assert.deepEqual(chamadas[1].params, [48]);
  assert.ok(chamadas.some((c) => /INSERT INTO shopee_flash_sale_recorrencia_snapshots/.test(c.sql)));
  const insertSnapshot = chamadas.find((c) => /INSERT INTO shopee_flash_sale_recorrencia_snapshots/.test(c.sql));
  assert.equal(insertSnapshot.params[3], "sha256:x");
  const update = chamadas.find((c) => /^UPDATE shopee_flash_sale_recorrencias SET/.test(c.sql.trim()));
  assert.deepEqual(update.params.slice(0, 4), [48, 7, 555, 802]);
  assert.ok(!chamadas.some((c) => /DELETE FROM shopee_flash_sale_recorrencia_execucoes/.test(c.sql)),
    "salvar config NÃO pode apagar execuções (histórico/limite diário ficam)");
  assert.equal(chamadas.at(-1).sql, "COMMIT");
});

function fakeSalvarConfig({ ativaAtual, ativaNova, fingerprintAtual = "sha256:x" }) {
  const chamadas = [];
  const atual = ativaAtual === undefined
    ? null
    : { id: 10, cliente_id: 7, shop_id: "555", snapshot_id: 20, ativa: ativaAtual };
  const client = {
    async query(sql, params) {
      chamadas.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: atual ? [atual] : [] };
      if (/SELECT id, fingerprint, versao FROM shopee_flash_sale_recorrencia_snapshots/.test(sql)) {
        return { rows: [{ id: 20, fingerprint: fingerprintAtual, versao: 1 }] };
      }
      if (/INSERT INTO shopee_flash_sale_recorrencias/.test(sql)) return { rows: [{ id: 10 }] };
      if (/MAX\(versao\)/.test(sql)) return { rows: [{ versao: 2 }] };
      if (/INSERT INTO shopee_flash_sale_recorrencia_snapshots/.test(sql)) return { rows: [{ id: 21 }] };
      if (/^UPDATE shopee_flash_sale_recorrencias SET/.test(sql.trim())) return { rows: [{ id: 10 }] };
      return { rows: [] };
    },
    release() {},
  };
  const db = { connect: async () => client, query: async () => ({ rows: [{ id: 10 }] }) };
  chamadas.dados = { ativaNova };
  return { chamadas, db };
}

test("salvarConfig com ativa ausente preserva o valor LIDO SOB LOCK (pausa concorrente vence) e INICIAL é false", async () => {
  for (const ativaAtual of [true, false]) {
    const fake = fakeSalvarConfig({ ativaAtual });
    const repo = createShopeeFlashSaleRecorrenciaRepository({ db: fake.db });
    await repo.salvarConfig({
      clienteId: 7, clienteContaId: 48, shopId: 555,
      baseFlashSaleId: 802, regra: { modo: "pct", valor: 50 }, excecoes: {}, ativa: undefined,
      snapshot: { fingerprint: "sha256:x", itens: {}, criterios: {} },
    });
    const update = fake.chamadas.find((c) => /^UPDATE shopee_flash_sale_recorrencias SET/.test(c.sql.trim()));
    // params: [conta, cliente, shop, base, timeslot, start, end, modo, valor, excecoes, snapshot, ativa, user]
    assert.equal(update.params[11], ativaAtual);
  }

  const nova = fakeSalvarConfig({ ativaAtual: undefined });
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: nova.db });
  await repo.salvarConfig({
    clienteId: 7, clienteContaId: 48, shopId: 555,
    baseFlashSaleId: 802, regra: { modo: "pct", valor: 50 }, excecoes: {}, ativa: undefined,
    snapshot: { fingerprint: "sha256:x", itens: {}, criterios: {} },
  });
  const insert = nova.chamadas.find((c) => /INSERT INTO shopee_flash_sale_recorrencias/.test(c.sql));
  assert.equal(insert.params[10], false, "configuração inicial com ativa ausente nasce desligada");
});

test("salvarConfig com ativa explícita respeita o valor enviado", async () => {
  const fake = fakeSalvarConfig({ ativaAtual: true });
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: fake.db });
  await repo.salvarConfig({
    clienteId: 7, clienteContaId: 48, shopId: 555,
    baseFlashSaleId: 802, regra: { modo: "pct", valor: 50 }, excecoes: {}, ativa: false,
    snapshot: { fingerprint: "sha256:x", itens: {}, criterios: {} },
  });
  const update = fake.chamadas.find((c) => /^UPDATE shopee_flash_sale_recorrencias SET/.test(c.sql.trim()));
  assert.equal(update.params[11], false);
});

test("salvarConfig marca a transição false->true para acordar só a conta", async () => {
  const fake = fakeSalvarConfig({ ativaAtual: false });
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: fake.db });
  const row = await repo.salvarConfig({
    clienteId: 7, clienteContaId: 48, shopId: 555,
    baseFlashSaleId: 802, regra: { modo: "pct", valor: 50 }, excecoes: {}, ativa: true,
    snapshot: { fingerprint: "sha256:x", itens: {}, criterios: {} },
  });
  assert.equal(row.id, 10);
  assert.equal(row.ativacao_transicionada, true);

  const jaAtiva = fakeSalvarConfig({ ativaAtual: true });
  const repo2 = createShopeeFlashSaleRecorrenciaRepository({ db: jaAtiva.db });
  const row2 = await repo2.salvarConfig({
    clienteId: 7, clienteContaId: 48, shopId: 555,
    baseFlashSaleId: 802, regra: { modo: "pct", valor: 50 }, excecoes: {}, ativa: true,
    snapshot: { fingerprint: "sha256:x", itens: {}, criterios: {} },
  });
  assert.equal(row2.ativacao_transicionada, false);
});

test("atualizarAtiva usa lock por conta e marca só a transição real", async () => {
  const chamadas = [];
  const client = {
    async query(sql, params) {
      chamadas.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: [{ id: 10, ativa: false }] };
      if (/UPDATE shopee_flash_sale_recorrencias/.test(sql)) return { rows: [{ id: 10 }] };
      return { rows: [] };
    },
    release() {},
  };
  const db = {
    connect: async () => client,
    query: async () => ({ rows: [{ id: 10, cliente_conta_id: 48, ativa: true }] }),
  };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  const row = await repo.atualizarAtiva({ clienteContaId: 48, ativa: true, userId: 7 });
  assert.equal(row.ativacao_transicionada, true);
  assert.equal(chamadas[0].sql, "BEGIN");
  assert.match(chamadas[1].sql, /FOR UPDATE/);
  assert.match(chamadas[2].sql, /UPDATE shopee_flash_sale_recorrencias/);
  assert.equal(chamadas.at(-1).sql, "COMMIT");
});

test("salvarConfig recusa conta/loja divergente sem escrever", async () => {
  const client = {
    async query(sql) {
      if (sql === "BEGIN") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: [{ id: 10, cliente_id: 7, shop_id: "555", snapshot_id: 20 }] };
      return { rows: [] };
    },
    release() {},
  };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: { connect: async () => client } });
  await assert.rejects(
    () => repo.salvarConfig({
      clienteId: 8, clienteContaId: 48, shopId: 999,
      baseFlashSaleId: 1, regra: { modo: "pct", valor: 1 }, excecoes: {}, ativa: false,
      snapshot: { fingerprint: "sha256:x", itens: {}, criterios: {} },
    }),
    (err) => err.code === "CONTA_DIVERGENTE"
  );
});

test("criarExecucao usa ON CONFLICT DO NOTHING e devolve conflito sem exceção", async () => {
  const db = criarDb((sql) => {
    assert.match(sql, /ON CONFLICT DO NOTHING/);
    return { rows: [] };
  });
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  const r = await repo.criarExecucao({
    recorrenciaId: 1, clienteId: 7, clienteContaId: 48, shopId: 555,
    dia: "2026-12-09", diaExecucao: "2026-12-08", status: "pendente",
    timeslotId: 9, janelaInicio: 100, janelaFim: 200, itens: [], ofertasAntes: [],
  });
  assert.deepEqual(r, { criado: false, motivo: "DIA_JA_TENTADO" });
});

test("atualizarExecucao é parametrizado e condiciona por status esperado", async () => {
  const db = criarDb(() => ({ rows: [{ id: 5, status: "criada" }] }));
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  await repo.atualizarExecucao(5, { status: "criada", flash_sale_id: 777, erro_detalhe_json: null }, { statusEsperado: "itens_pendentes" });
  const { sql, params } = db.queries[0];
  assert.match(sql, /UPDATE shopee_flash_sale_recorrencia_execucoes SET/);
  assert.match(sql, /status = \$2/);
  assert.match(sql, /flash_sale_id = \$3/);
  assert.match(sql, /erro_detalhe_json = \$4/);
  assert.match(sql, /WHERE id = \$1 AND status = \$6/);
  assert.deepEqual(params, [5, "criada", 777, null, "criada", "itens_pendentes"]);
  assert.match(sql, /finalizado_em = CASE WHEN \$5 IN/);
});

test("obterExecucaoDoDiaExecucao e reclamarReconciliacao filtram por chaves e lease", async () => {
  const db = criarDb((sql) => {
    if (/FROM shopee_flash_sale_recorrencia_execucoes\s+WHERE recorrencia_id = \$1 AND dia_execucao = \$2/.test(sql)) {
      return { rows: [{ id: 3, dia_texto: "2026-12-09", dia_execucao_texto: "2026-12-08" }] };
    }
    if (/UPDATE shopee_flash_sale_recorrencia_execucoes\s+SET reconciliando_desde/.test(sql)) {
      return { rows: [{ id: 3, status: "incerta", dia_texto: "2026-12-09", dia_execucao_texto: "2026-12-08" }] };
    }
    return { rows: [] };
  });
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  const exec = await repo.obterExecucaoDoDiaExecucao(1, "2026-12-08");
  assert.equal(exec.dia, "2026-12-09");
  assert.deepEqual(db.queries[0].params, [1, "2026-12-08"]);
  const claim = await repo.reclamarReconciliacao(3, { leaseMs: 120000 });
  assert.equal(claim.id, 3);
  assert.match(db.queries[1].sql, /status IN \('pendente', 'incerta', 'itens_pendentes', 'criando'\)/);
  assert.match(db.queries[1].sql, /reconciliando_desde <= NOW\(\)/);
  assert.deepEqual(db.queries[1].params, [3, 120000]);
});

test("listarPendentesReconciliacao inclui pendente antigo, exclui vigência passada e recebe hoje", async () => {
  const db = criarDb(() => ({ rows: [] }));
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  await repo.listarPendentesReconciliacao({ limite: 30, hoje: "2026-12-10", maisAntigoQueMs: 60000 });
  const { sql, params } = db.queries[0];
  assert.match(sql, /status IN \('incerta', 'itens_pendentes'\)/);
  assert.match(sql, /status IN \('pendente', 'criando'\) AND atualizado_em <= NOW\(\)/);
  assert.match(sql, /dia IS NULL OR dia >= \$2::date/);
  assert.deepEqual(params, [60000, "2026-12-10", 30]);
});

test("criarExecucaoClaim trava a recorrência, checa voo/cobertura e insere na mesma transação", async () => {
  const chamadas = [];
  const client = {
    async query(sql, params) {
      chamadas.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FROM shopee_flash_sale_recorrencias\s+WHERE cliente_conta_id = \$1\s+FOR UPDATE/.test(sql)) {
        return { rows: [{ id: 10, cliente_id: 7, shop_id: "555", snapshot_id: 20, ativa: true }] };
      }
      if (/FROM shopee_flash_sale_recorrencia_execucoes\s+WHERE shop_id = \$1\s+AND status IN/.test(sql)) {
        return { rows: [] }; // sem execução em voo
      }
      if (/FROM shopee_flash_sale_recorrencia_execucoes\s+WHERE shop_id = \$1\s+AND dia IS NOT NULL/.test(sql)) {
        return { rows: [] }; // sem cobertura futura <= alvo
      }
      if (/INSERT INTO shopee_flash_sale_recorrencia_execucoes/.test(sql)) {
        return { rows: [{ id: 99, status: "pendente", dia: "2026-12-09" }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: { connect: async () => client } });
  const r = await repo.criarExecucaoClaim({
    recorrenciaId: 10, clienteId: 7, clienteContaId: 48, shopId: 555,
    snapshotId: 20, dia: "2026-12-09", diaExecucao: "2026-12-08", hoje: "2026-12-08",
    status: "pendente", timeslotId: 9, janelaInicio: 100, janelaFim: 200, itens: [], ofertasAntes: [],
  });
  assert.equal(r.criado, true);
  assert.equal(r.execucao.id, 99);
  assert.equal(chamadas[0].sql, "BEGIN");
  assert.match(chamadas[1].sql, /FOR UPDATE/);
  assert.match(chamadas[2].sql, /status IN \('pendente', 'criando', 'incerta', 'itens_pendentes'\)/);
  assert.match(chamadas[2].sql, /dia IS NULL OR dia >= \$2::date/);
  assert.match(chamadas[3].sql, /dia > \$2::date/);
  assert.match(chamadas[3].sql, /dia <= \$3::date/);
  assert.deepEqual(chamadas[3].params, ["555", "2026-12-08", "2026-12-09"]);
  assert.match(chamadas[4].sql, /INSERT INTO shopee_flash_sale_recorrencia_execucoes/);
  assert.equal(chamadas.at(-1).sql, "COMMIT");
});

test("criarExecucaoClaim não insere com cobertura futura e nunca usa CTE única", async () => {
  const chamadas = [];
  const client = {
    async query(sql) {
      chamadas.push({ sql });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: [{ id: 10, cliente_id: 7, shop_id: "555", snapshot_id: 20, ativa: true }] };
      if (/status IN \('pendente', 'criando', 'incerta', 'itens_pendentes'\)/.test(sql)) return { rows: [] };
      if (/dia > \$2::date/.test(sql)) return { rows: [{ "?column?": 1 }] };
      return { rows: [] };
    },
    release() {},
  };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: { connect: async () => client } });
  const r = await repo.criarExecucaoClaim({
    recorrenciaId: 10, clienteId: 7, clienteContaId: 48, shopId: 555,
    snapshotId: 20, dia: "2026-12-10", diaExecucao: "2026-12-08", hoje: "2026-12-08",
    status: "pendente", timeslotId: 9, janelaInicio: 100, janelaFim: 200, itens: [], ofertasAntes: [],
  });
  assert.deepEqual(r, { criado: false, motivo: "HISTORICO_NAO_CONFIRMADO" });
  assert.ok(!chamadas.some((c) => /INSERT INTO/.test(c.sql)));
  assert.ok(chamadas.every((c) => !/\bWITH\b/.test(c.sql)), "não pode usar CTE única com snapshot antigo");
});

test("promoverExecucaoParaCriando faz CAS sob lock e finaliza sem I/O se pausou antes", async () => {
  const chamadas = [];
  const client = {
    async query(sql, params) {
      chamadas.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: [{ id: 10, cliente_id: 7, shop_id: "555", snapshot_id: 20, ativa: false }] };
      if (/SET status = 'falhou'/.test(sql)) return { rows: [{ id: 99, status: "falhou", erro_codigo: "PAUSADO_ANTES_DO_POST" }] };
      return { rows: [] };
    },
    release() {},
  };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: { connect: async () => client } });
  const r = await repo.promoverExecucaoParaCriando(99, {
    clienteContaId: 48, recorrenciaId: 10, clienteId: 7, shopId: 555, snapshotId: 20,
  });
  assert.equal(r.promovida, false);
  assert.equal(r.motivo, "PAUSADA");
  assert.match(chamadas[2].sql, /WHERE id = \$1 AND status = 'pendente'/);
  assert.deepEqual(chamadas[2].params, [99, "PAUSADO_ANTES_DO_POST"]);
  assert.ok(!chamadas.some((c) => /SET status = 'criando'/.test(c.sql)));
  assert.equal(chamadas.at(-1).sql, "COMMIT");
});

test("promoverExecucaoParaCriando promove pendente→criando só com ativa/snapshot válidos", async () => {
  const chamadas = [];
  const client = {
    async query(sql, params) {
      chamadas.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: [{ id: 10, cliente_id: 7, shop_id: "555", snapshot_id: 20, ativa: true }] };
      if (/SET status = 'criando'/.test(sql)) return { rows: [{ id: 99, status: "criando" }] };
      return { rows: [] };
    },
    release() {},
  };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: { connect: async () => client } });
  const r = await repo.promoverExecucaoParaCriando(99, {
    clienteContaId: 48, recorrenciaId: 10, clienteId: 7, shopId: 555, snapshotId: 20,
  });
  assert.equal(r.promovida, true);
  assert.match(chamadas[2].sql, /WHERE id = \$1 AND status = 'pendente'/);
  assert.deepEqual(chamadas[2].params, [99]);
  assert.equal(chamadas.at(-1).sql, "COMMIT");
});

test("listarHistorico filtra a conta e devolve DATE como texto", async () => {
  const db = criarDb((sql) => {
    if (/COUNT\(\*\)/.test(sql)) return { rows: [{ total: 1 }] };
    return { rows: [{ id: 1, cliente_conta_id: 48, dia_texto: "2026-12-09", dia_execucao_texto: "2026-12-08" }] };
  });
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db });
  const r = await repo.listarHistorico({ clienteContaId: 48, offset: 10, limit: 5 });
  assert.equal(r.total, 1);
  assert.equal(r.linhas[0].dia, "2026-12-09");
  assert.deepEqual(db.queries[1].params, [48, 10, 5]);
  assert.match(db.queries[1].sql, /cliente_conta_id = \$1/);
});

test("marcarExcluida usa lock, CAS exato e auditoria no detalhe (nunca DELETE)", async () => {
  const chamadas = [];
  const client = {
    async query(sql, params) {
      chamadas.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: [{ id: 10 }] };
      if (/UPDATE shopee_flash_sale_recorrencia_execucoes/.test(sql)) return { rows: [{ id: 80 }], rowCount: 1 };
      return { rows: [] };
    },
    release() {},
  };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: { connect: async () => client } });
  const detalhe = { liberadoEm: "2026-12-11T03:00:30.000Z", motivo: "shop_flash_sale_not_exist", statusAnterior: "criada" };
  const ok = await repo.marcarExcluida({
    execucaoId: 80, statusAtual: "criada", flashSaleId: 535257984221257, clienteContaId: 48, detalhe,
  });
  assert.equal(ok, true);
  assert.equal(chamadas[0].sql, "BEGIN");
  assert.match(chamadas[1].sql, /FROM shopee_flash_sale_recorrencias\s+WHERE cliente_conta_id = \$1\s+FOR UPDATE/);
  const update = chamadas[2];
  assert.match(update.sql, /SET status = 'excluida'/);
  assert.match(update.sql, /erro_codigo = 'OFERTA_EXCLUIDA'/);
  assert.match(update.sql, /WHERE id = \$1 AND status = \$2 AND flash_sale_id = \$3 AND cliente_conta_id = \$4/);
  assert.deepEqual(update.params.slice(0, 4), [80, "criada", 535257984221257, 48]);
  assert.deepEqual(JSON.parse(update.params[4]), detalhe);
  assert.ok(!chamadas.some((c) => /DELETE/i.test(c.sql)));
  assert.equal(chamadas.at(-1).sql, "COMMIT");
});

test("marcarExcluida perde o CAS se status/ID/conta mudou", async () => {
  const client = {
    async query(sql) {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (/FOR UPDATE/.test(sql)) return { rows: [{ id: 10 }] };
      if (/UPDATE shopee_flash_sale_recorrencia_execucoes/.test(sql)) return { rows: [], rowCount: 0 };
      return { rows: [] };
    },
    release() {},
  };
  const repo = createShopeeFlashSaleRecorrenciaRepository({ db: { connect: async () => client } });
  const ok = await repo.marcarExcluida({
    execucaoId: 80, statusAtual: "criada", flashSaleId: 535257984221257, clienteContaId: 48,
    detalhe: { liberadoEm: "x", motivo: "status_0", statusAnterior: "criada" },
  });
  assert.equal(ok, false);
});
