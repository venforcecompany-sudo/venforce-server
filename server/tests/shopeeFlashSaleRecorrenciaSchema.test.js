// Contrato do schema da recorrência Shopee por inspeção do SQL versionado
// (não há Postgres real nesta suíte). Trava as guardas de unicidade e a
// ausência de dados sensíveis.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const { MIGRATIONS_INVENTARIO, MIGRATIONS_AUTO, migrationsDir } = require("../services/schema/schemaEnsure");
const {
  ensureShopeeFlashSaleRecorrenciaSchema,
  shopeeFlashSaleRecorrenciaDdl,
  SHOPEE_FLASH_SALE_RECORRENCIA_MIGRATION,
  SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY,
  SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_MIGRATION,
  SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE,
  shopeeFlashSaleRecorrenciaRunDayIndexDdl,
} = require("../services/schema/schemaEnsure");

const ARQUIVO = "20261208_shopee_flash_sale_recorrencia.sql";
const ARQUIVO_INDICE = "20261210_shopee_flash_sale_recorrencia_run_day_index.sql";

test("migration da recorrência existe, está no inventário auto e tem runner exportado", () => {
  assert.equal(SHOPEE_FLASH_SALE_RECORRENCIA_MIGRATION, ARQUIVO);
  assert.ok(fs.existsSync(path.join(migrationsDir, ARQUIVO)));
  const item = MIGRATIONS_INVENTARIO.find((m) => m.arquivo === ARQUIVO);
  assert.ok(item);
  assert.equal(item.auto, true);
  assert.match(item.runner, /ensureShopeeFlashSaleRecorrenciaSchema/);
  assert.ok(MIGRATIONS_AUTO.includes(ARQUIVO));
  assert.equal(typeof ensureShopeeFlashSaleRecorrenciaSchema, "function");
});

test("migration cria as quatro tabelas e não altera tabela existente", () => {
  const sql = fs.readFileSync(path.join(migrationsDir, ARQUIVO), "utf8");
  for (const tabela of [
    "shopee_flash_sale_recorrencias",
    "shopee_flash_sale_recorrencia_snapshots",
    "shopee_flash_sale_recorrencia_execucoes",
    "shopee_flash_sale_recorrencia_eventos",
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${tabela}`));
  }
  assert.ok(!/ALTER TABLE (?!shopee_flash_sale_recorrencias)/.test(sql));
  assert.ok(!/^\s*DROP\s+TABLE/im.test(sql));
});

test("guardas de unicidade: conta, loja, recorrencia+dia de execução e loja+dia com oferta", () => {
  const sql = fs.readFileSync(path.join(migrationsDir, ARQUIVO), "utf8");
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_conta\s+ON shopee_flash_sale_recorrencias \(cliente_conta_id\)/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_shop\s+ON shopee_flash_sale_recorrencias \(shop_id\)/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_exec_run_day\s+ON shopee_flash_sale_recorrencia_execucoes \(recorrencia_id, dia_execucao\)/);
  const parcial = sql.slice(sql.indexOf("CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_exec_shop_day"));
  assert.ok(parcial.includes("(shop_id, dia)"));
  assert.ok(parcial.includes("WHERE dia IS NOT NULL"));
  for (const status of ["pendente", "criando", "criada", "parcial", "sem_itens", "itens_pendentes", "incerta", "reconciliada"]) {
    assert.ok(parcial.includes(`'${status}'`), `status ${status} na guarda de loja/dia`);
  }
  assert.ok(!parcial.includes("'pulada'"));
  assert.ok(!parcial.includes("'falhou'"));
});

test("server/index.js monta as rotas e o boot garante schema + worker (flag decide)", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.match(src, /const shopeeFlashSaleRecorrenciaRoutes = require\("\.\/routes\/shopeeFlashSaleRecorrenciaRoutes"\)/);
  assert.match(src, /app\.use\("\/shopee\/live\/flash-sale", shopeeFlashSaleRecorrenciaRoutes\)/);
  assert.match(src, /ensureShopeeFlashSaleRecorrenciaSchema/);
  assert.match(src, /shopeeFlashSaleRecorrenciaWorker"\)\.shopeeFlashSaleRecorrenciaWorker\.iniciar\(\)/);
  assert.match(src, /shopeeFlashSaleRecorrenciaWorker"\)\.shopeeFlashSaleRecorrenciaWorker\.parar\(\)/);
});

test("execuções cobrem todos os estados usados pelo service e nenhum token é gravado", () => {
  const sql = fs.readFileSync(path.join(migrationsDir, ARQUIVO), "utf8");
  for (const status of ["pendente", "criando", "criada", "parcial", "sem_itens", "itens_pendentes", "incerta", "reconciliada", "falhou", "pulada"]) {
    assert.ok(sql.includes(`'${status}'`), `status ${status}`);
  }
  for (const proibido of ["access_token", "refresh_token", "partner_key", "sign"]) {
    assert.ok(!new RegExp(proibido, "i").test(sql), `não pode conter ${proibido}`);
  }
  assert.match(sql, /ofertas_antes_json/);
  assert.match(sql, /dia_execucao/);
  assert.match(sql, /tentativas_itens/);
  assert.match(sql, /reconciliando_desde/);
});

// ───────────────────────────────────────────────────────────────────────────
// Conversão incremental de uq_sfsr_exec_run_day (unicidade por tentativa/dia)
// para índice de consulta NÃO único, mantendo o nome físico legado.
// ───────────────────────────────────────────────────────────────────────────

test("delta do índice diário existe, está no inventário auto e usa o runner da recorrência", () => {
  assert.equal(SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_MIGRATION, ARQUIVO_INDICE);
  assert.ok(fs.existsSync(path.join(migrationsDir, ARQUIVO_INDICE)));
  const item = MIGRATIONS_INVENTARIO.find((m) => m.arquivo === ARQUIVO_INDICE);
  assert.ok(item);
  assert.equal(item.auto, true);
  assert.match(item.runner, /ensureShopeeFlashSaleRecorrenciaSchema/);
  assert.ok(MIGRATIONS_AUTO.includes(ARQUIVO_INDICE));
  assert.equal(typeof shopeeFlashSaleRecorrenciaRunDayIndexDdl, "function");
  assert.equal(typeof SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE, "string");
  assert.notEqual(SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE, SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY);
});

test("baseline continua criando o índice legado e a guarda loja+dia intactas", () => {
  const sql = shopeeFlashSaleRecorrenciaDdl();
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_exec_run_day\s+ON shopee_flash_sale_recorrencia_execucoes \(recorrencia_id, dia_execucao\)/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_exec_shop_day/);
  assert.match(sql, /WHERE dia IS NOT NULL/);
});

test("delta só derruba índice AINDA único, preserva nome físico legado e não toca linhas", () => {
  const sql = shopeeFlashSaleRecorrenciaRunDayIndexDdl();
  const codigo = sql.replace(/--[^\n]*/g, "");
  assert.match(sql, /DO \$\$/);
  assert.match(sql, /FROM pg_index/);
  assert.match(sql, /indisunique/);
  assert.match(sql, /DROP INDEX/);
  assert.ok(sql.indexOf("indisunique") < sql.indexOf("DROP INDEX"),
    "a guarda de catálogo deve vir antes do DROP");
  assert.match(sql, /CREATE INDEX uq_sfsr_exec_run_day\s+ON shopee_flash_sale_recorrencia_execucoes \(recorrencia_id, dia_execucao\)/);
  assert.ok(!/CREATE UNIQUE INDEX/.test(codigo), "a recriação não pode voltar a ser única");
  assert.ok(!/\b(DELETE|UPDATE|TRUNCATE)\b/i.test(codigo), "nenhuma linha pode ser lida/alterada/removida");
  assert.ok(!/DROP TABLE/i.test(codigo));
  const alters = codigo.match(/ALTER TABLE[^;]*;/g) || [];
  for (const alter of alters) {
    assert.match(alter, /ALTER TABLE shopee_flash_sale_recorrencia_execucoes\s+(DROP CONSTRAINT IF EXISTS|ADD CONSTRAINT) sfsr_exec_status_check/,
      "ALTER TABLE só pode mexer no CHECK de status");
  }
  assert.ok(!/uq_sfsr_exec_shop_day/.test(codigo), "a guarda loja+dia não pode ser tocada");
  assert.match(sql, /to_regclass\('shopee_flash_sale_recorrencia_execucoes'\)/);
  // Tabela ausente não pode virar no-op silencioso: sem tabela-base o delta
  // falha visível e o marcador não é gravado (a transação inteira volta).
  assert.match(sql, /RAISE EXCEPTION/);
  assert.ok(sql.indexOf("RAISE EXCEPTION") < sql.indexOf("FROM pg_index"),
    "a checagem da tabela-base deve vir antes da guarda do índice");
  // Índice já convertido (não único) é no-op verdadeiro, sem DROP.
  assert.match(sql, /IF v_index IS NOT NULL AND v_indisunique IS NOT TRUE THEN\s+RETURN;/);
  assert.ok(sql.indexOf("v_indisunique IS NOT TRUE") < sql.indexOf("DROP INDEX"));
  // Drift: índice ausente (NULL) pula o DROP e o CREATE com o nome legado
  // acontece incondicionalmente — recria NÃO único.
  assert.match(codigo, /IF v_index IS NOT NULL THEN\s+EXECUTE format\('DROP INDEX %s', v_index\);\s+END IF;\s+CREATE INDEX uq_sfsr_exec_run_day/);
});

test("delta estende sfsr_exec_status_check com 'excluida' de forma idempotente e sem DML", () => {
  const sql = shopeeFlashSaleRecorrenciaRunDayIndexDdl();
  const codigo = sql.replace(/--[^\n]*/g, "");
  assert.match(sql, /pg_get_constraintdef/);
  assert.match(sql, /sfsr_exec_status_check/);
  assert.match(sql, /'excluida'/);
  assert.match(sql, /to_regclass\('shopee_flash_sale_recorrencia_execucoes'\)/);
  assert.match(sql, /RAISE EXCEPTION/);
  // Idempotência: definição atual já contém 'excluida' → no-op.
  assert.match(codigo, /IF v_status_def IS NOT NULL AND v_status_def LIKE '%''excluida''%' THEN\s+RETURN;/);
  assert.ok(codigo.indexOf("LIKE '%''excluida''%'") < codigo.indexOf("DROP CONSTRAINT IF EXISTS"));
  // Constraint antiga → DROP IF EXISTS + ADD com a lista nova (inclui 'excluida').
  assert.match(codigo, /ALTER TABLE shopee_flash_sale_recorrencia_execucoes\s+DROP CONSTRAINT IF EXISTS sfsr_exec_status_check/);
  assert.match(codigo, /ADD CONSTRAINT sfsr_exec_status_check CHECK \(status IN \(\s*'pendente', 'criando', 'criada', 'parcial', 'sem_itens',\s*'itens_pendentes', 'incerta', 'reconciliada', 'falhou', 'pulada', 'excluida'\s*\)\)/);
  assert.ok(codigo.indexOf("DROP CONSTRAINT IF EXISTS") < codigo.indexOf("ADD CONSTRAINT sfsr_exec_status_check"));
  assert.ok(!/\b(DELETE|UPDATE|TRUNCATE)\b/i.test(codigo), "o delta não pode ter DML");
  // Drift: constraint ausente cai direto no ADD (o DROP é guardado por v_status_def).
  assert.match(codigo, /IF v_status_def IS NOT NULL THEN\s+ALTER TABLE shopee_flash_sale_recorrencia_execucoes\s+DROP CONSTRAINT IF EXISTS sfsr_exec_status_check;\s+END IF;\s+ALTER TABLE shopee_flash_sale_recorrencia_execucoes\s+ADD CONSTRAINT/);
  // Baseline intocado: a lista antiga continua sem 'excluida'.
  const baseline = shopeeFlashSaleRecorrenciaDdl();
  assert.match(baseline, /CHECK \(status IN \(\s*'pendente', 'criando', 'criada', 'parcial', 'sem_itens',\s*'itens_pendentes', 'incerta', 'reconciliada', 'falhou', 'pulada'\s*\)\)/);
  assert.ok(!baseline.includes("'excluida'"));
  // uq_sfsr_exec_shop_day usa lista positiva; 'excluida' fica fora sem mexer no índice.
  const posIndice = codigo.indexOf("uq_sfsr_exec_shop_day");
  assert.equal(posIndice, -1, "o índice loja+dia não pode ser alterado no delta");
  assert.match(sql, /uq_sfsr_exec_shop_day/); // citado apenas no comentário explicativo
});

test("fallback fake (db sem connect) mantém BEGIN→lock→DDL→COMMIT, baseline antes do delta", async () => {
  const capturas = [];
  const dbFake = {
    async query(sql, params = []) {
      capturas.push({ sql: String(sql), params });
      return { rows: [] };
    },
  };
  await ensureShopeeFlashSaleRecorrenciaSchema(dbFake);

  assert.equal(capturas.filter((c) => /^BEGIN$/.test(c.sql)).length, 2);
  assert.equal(capturas.filter((c) => /^COMMIT$/.test(c.sql)).length, 2);
  const locks = capturas.filter((c) => /pg_advisory_xact_lock\(hashtext\(\$1\)\)/.test(c.sql));
  assert.equal(locks.length, 2);
  for (const lock of locks) assert.deepEqual(lock.params, [SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY]);
  const posBaseline = capturas.findIndex((c) => c.sql.includes("CREATE TABLE IF NOT EXISTS shopee_flash_sale_recorrencias"));
  const posDelta = capturas.findIndex((c) => c.sql.includes("DROP INDEX"));
  assert.ok(posBaseline >= 0 && posDelta >= 0 && posBaseline < posDelta);
});

// Pool fake que simula venforce_schema_versoes e o protocolo de
// aplicarSchemaVersionado (pool.connect/release + BEGIN/COMMIT). Permite
// provar ordem, advisory lock e idempotência de marcador sem Postgres.
function criarPoolVersionado(estado = { versoes: new Map(), eventos: [] }) {
  const { versoes, eventos } = estado;
  const responder = (sql, params = []) => {
    const texto = String(sql);
    eventos.push({ sql: texto, params });
    if (/FROM venforce_schema_versoes WHERE chave = \$1/.test(texto)) {
      const hash = versoes.get(params[0]);
      return { rows: hash ? [{ hash }] : [] };
    }
    if (/INSERT INTO venforce_schema_versoes/.test(texto)) {
      versoes.set(params[0], params[1]);
      return { rows: [] };
    }
    return { rows: [] };
  };
  const pool = {
    versoes,
    eventos,
    async query(sql, params) { return responder(sql, params); },
    async connect() {
      return {
        async query(sql, params) { return responder(sql, params); },
        release() {},
      };
    },
  };
  return pool;
}

test("ensure aplica baseline antes do delta, com o MESMO advisory lock e marcadores distintos", async () => {
  const estado = criarPoolVersionado();
  await ensureShopeeFlashSaleRecorrenciaSchema(criarPoolVersionado(estado));

  assert.equal(estado.versoes.size, 2, "baseline e delta devem ter marcadores próprios");
  assert.ok(estado.versoes.has(SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY));
  assert.ok(estado.versoes.has(SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE));

  const locksDeNegocio = estado.eventos.filter((e) => /pg_advisory_xact_lock\(hashtext\(\$1\)\)/.test(e.sql));
  assert.equal(locksDeNegocio.length, 2);
  for (const lock of locksDeNegocio) {
    assert.deepEqual(lock.params, [SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY]);
  }

  const posBaseline = estado.eventos.findIndex((e) => e.sql.includes("CREATE TABLE IF NOT EXISTS shopee_flash_sale_recorrencias"));
  const posDelta = estado.eventos.findIndex((e) => e.sql.includes("DROP INDEX"));
  assert.ok(posBaseline >= 0, "baseline deve rodar");
  assert.ok(posDelta >= 0, "delta deve rodar depois");
  assert.ok(posBaseline < posDelta, "baseline precisa vir antes do delta");
});

test("segunda passada com marcadores gravados só lê versões e não reaplica DDL", async () => {
  const estado = criarPoolVersionado();
  await ensureShopeeFlashSaleRecorrenciaSchema(criarPoolVersionado(estado));

  const inicio = estado.eventos.length;
  await ensureShopeeFlashSaleRecorrenciaSchema(criarPoolVersionado(estado));
  const segundaPassada = estado.eventos.slice(inicio);

  assert.ok(segundaPassada.length > 0);
  assert.ok(segundaPassada.every((e) => /FROM venforce_schema_versoes WHERE chave = \$1/.test(e.sql)),
    "com os dois marcadores em dia, nada além do SELECT pode rodar");
  assert.ok(!segundaPassada.some((e) => /DROP INDEX|CREATE TABLE|pg_advisory_xact_lock/.test(e.sql)));
});

test("hash diferente no marcador do delta reaplica só o delta (baseline permanece no-op)", async () => {
  const estado = criarPoolVersionado();
  await ensureShopeeFlashSaleRecorrenciaSchema(criarPoolVersionado(estado));
  const hashAtualDoDelta = estado.versoes.get(SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE);
  assert.ok(hashAtualDoDelta);

  // Simula o DDL publicado anteriormente (hash antigo): o CHECK novo mudou o hash.
  estado.versoes.set(SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE, "hash-do-ddl-publicado-antes");

  const inicio = estado.eventos.length;
  await ensureShopeeFlashSaleRecorrenciaSchema(criarPoolVersionado(estado));
  const reaplicacao = estado.eventos.slice(inicio);

  assert.ok(reaplicacao.some((e) => e.sql.includes("DROP INDEX")), "delta deve reaplicar com hash diferente");
  assert.ok(reaplicacao.some((e) => e.sql.includes("DROP CONSTRAINT IF EXISTS sfsr_exec_status_check")),
    "o novo CHECK deve ser aplicado na reaplicação");
  assert.ok(!reaplicacao.some((e) => e.sql.includes("CREATE TABLE IF NOT EXISTS shopee_flash_sale_recorrencias")),
    "o baseline com hash inalterado continua no-op");
  assert.equal(estado.versoes.get(SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE), hashAtualDoDelta);
});
