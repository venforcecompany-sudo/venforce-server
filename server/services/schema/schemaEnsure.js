// server/services/schema/schemaEnsure.js
//
// VenForce V3 — Pós-Convergência #2 / Production Hardening (BLOCO 3/4/17/18).
//
// ───────────────────────────────────────────────────────────────────────────
// O BUG DE PRODUÇÃO QUE ESTE ARQUIVO FECHA
// ───────────────────────────────────────────────────────────────────────────
// `/financeiro-v3.html` (Resultado e Fechamento) quebrava em produção com
//
//     column "cliente_conta_id" does not exist
//
// CAUSA RAIZ: o DDL de `entregas_cliente` — incluindo
// `ADD COLUMN IF NOT EXISTS cliente_conta_id` (V3 P2.6 D1) — vive SÓ dentro do
// handler da rota `GET /setup` em server/index.js, que é `403` em produção
// (`ENABLE_SETUP_ROUTE !== "true"`). A migration
// `sql/migrations/20260828_entregas_cliente_conta_p26.sql` NUNCA foi ligada a
// nenhum runner automático: `squadsRepository.migrationFiles` tem só os 2
// arquivos de Squads, e `ensureCentralVendasTables`/`ensureColunasCustos`/etc.
// não tocam em `entregas_cliente`. O doc da Convergência #2 dizia "coluna
// garantida no boot" — não estava. Ambientes de teste/dev tinham a coluna
// porque criam o schema do zero (ou rodam `/setup`); produção não.
//
// ───────────────────────────────────────────────────────────────────────────
// A CORREÇÃO
// ───────────────────────────────────────────────────────────────────────────
// Um `ensure` aditivo e idempotente, no MESMO padrão de `ensureColunasCustos`
// (server/services/bases/baseCustosService.js:349) — que existe exatamente
// porque `/setup` é desabilitado em produção. Roda no boot
// (server/index.js, junto dos outros `ensure*Tables()`), e a rota `/setup`
// também passa a chamá-lo para não haver duas cópias do DDL divergindo.
//
// GARANTIAS (o `ensure` é seguro em todos estes casos):
//   - banco vazio          → CREATE TABLE IF NOT EXISTS cria `entregas_cliente`
//   - banco legado          → ADD COLUMN IF NOT EXISTS adiciona `cliente_conta_id`
//   - banco já atualizado   → todo comando é IF NOT EXISTS / guardado → no-op
//   - execução repetida     → idempotente + latch `_ensured`
//   - deploy anterior       → idem (nada destrutivo, nenhuma ordem de coluna)
//   - rollback de código    → a coluna é NULLABLE e sem NOT NULL/CHECK; código
//                             antigo simplesmente a ignora
//
// O QUE ESTE ARQUIVO **NÃO** FAZ (deliberado — BLOCO 5):
//   - NÃO cria o índice UNIQUE de D4
//     (`20260828_entregas_cliente_unicidade_p26.sql`). Ele depende de auditoria
//     humana de duplicatas reais; criá-lo numa base com duplicatas FALHA. A
//     unicidade continua garantida na aplicação (409 ENTREGA_JA_EXISTE +
//     substituir:true, em `entregasClienteService.encontrarEntregaDaCompetencia`).
//   - NÃO faz backfill. Entrega antiga fica `cliente_conta_id = NULL` — que é
//     a verdade sobre ela.
//   - NÃO roda migration de Squads nem de `cliente_contas`.

const fs = require("fs");
const path = require("path");
const pool = require("../../config/database");
const { aplicarSchemaVersionado } = require("./schemaVersionado");

const migrationsDir = path.join(__dirname, "..", "..", "sql", "migrations");

// DDL CANÔNICO de `entregas_cliente`. Fonte única: `/setup` (server/index.js) e
// o boot consomem daqui. Mantido byte-a-byte igual ao que `/setup` já criava
// (só extraído para cá) para não mudar o schema de quem já rodou `/setup`.
const ENTREGAS_CLIENTE_DDL = `
  CREATE TABLE IF NOT EXISTS entregas_cliente (
    id SERIAL PRIMARY KEY,
    tipo VARCHAR(50) NOT NULL,
    cliente_id INTEGER REFERENCES clientes(id) ON DELETE SET NULL,
    cliente_slug VARCHAR(255),
    cliente_nome VARCHAR(255),
    titulo VARCHAR(255) NOT NULL,
    periodo VARCHAR(100),
    status VARCHAR(30) DEFAULT 'rascunho',
    token_publico VARCHAR(120) UNIQUE,
    publicado BOOLEAN DEFAULT FALSE,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    origem_tipo VARCHAR(50),
    origem_id INTEGER,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW(),
    published_at TIMESTAMP,
    expires_at TIMESTAMP
  );

  -- V3 P2.6 D1 — operação (ClienteConta) da entrega. Aditiva e NULLABLE.
  ALTER TABLE entregas_cliente ADD COLUMN IF NOT EXISTS cliente_conta_id INTEGER;

  -- FK so quando cliente_contas ja existe (ela vem de uma migration manual,
  -- 20260817_cliente_contas_foundation.sql, que pode nao ter rodado nesta
  -- base). Sem a FK a aplicacao funciona igual -- a integridade referencial e
  -- desejavel, nao obrigatoria para o contrato.
  DO $$
  BEGIN
    IF to_regclass('public.cliente_contas') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_entregas_cliente_conta')
    THEN
      ALTER TABLE entregas_cliente
        ADD CONSTRAINT fk_entregas_cliente_conta
        FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE SET NULL;
    END IF;
  END
  $$;

  CREATE INDEX IF NOT EXISTS idx_entregas_cliente_cliente_id ON entregas_cliente(cliente_id);
  CREATE INDEX IF NOT EXISTS idx_entregas_cliente_conta_id ON entregas_cliente(cliente_conta_id);
  CREATE INDEX IF NOT EXISTS idx_entregas_cliente_token_publico ON entregas_cliente(token_publico);
  CREATE INDEX IF NOT EXISTS idx_entregas_cliente_tipo ON entregas_cliente(tipo);
  CREATE INDEX IF NOT EXISTS idx_entregas_cliente_created_at ON entregas_cliente(created_at);

  -- Consulta mais quente depois de D1: "a entrega desta operação nesta
  -- competência". Parcial, NÃO-única — a unicidade física é D4 (manual).
  CREATE INDEX IF NOT EXISTS idx_entregas_cliente_conta_periodo
    ON entregas_cliente(cliente_id, cliente_conta_id, periodo)
    WHERE tipo = 'fechamento_mensal';
`;

let _ensured = false;

// Idempotente. `db` injetável para teste (mesmo padrão de squadsRepository).
// No pool do processo: marcador de versão (só roda quando o DDL muda) +
// lock_timeout — `ALTER TABLE entregas_cliente ... IF NOT EXISTS` pede ACCESS
// EXCLUSIVE mesmo quando a coluna já existe (P0 03/11/2026).
async function ensureEntregasClienteSchema(db = pool) {
  if (_ensured && db === pool) return;
  if (db === pool) {
    await aplicarSchemaVersionado({ db, chave: "entregas_cliente", sql: ENTREGAS_CLIENTE_DDL, lockKey: "vf:schema:entregas_cliente" });
  } else {
    await db.query(ENTREGAS_CLIENTE_DDL);
  }
  if (db === pool) _ensured = true;
}

// ───────────────────────────────────────────────────────────────────────────
// FASE 1 — Snapshot de margem PROJETADA (Anúncios ML), fundação de
// persistência para a futura ordenação global por margem. Ver
// docs/AUDITORIA_ANUNCIOS_ML_MARGEM_PROJETADA_GLOBAL_PLANO_TECNICO.md.
//
// Só o ÚLTIMO snapshot por (cliente_id, item_id) — decisão §5.4 do plano:
// margem projetada é reamostragem periódica do mesmo cálculo ao vivo, não um
// fato econômico com valor de auditoria por si (diferente do realizado).
//
// CHAVE NATURAL = (cliente_id, item_id), sem `cliente_conta_id` na UNIQUE:
// `meli_anuncios` já tem `UNIQUE (cliente_id, item_id)` (auditado nesta
// sessão via information_schema — não presumido) e NÃO inclui
// `cliente_conta_id` nessa chave. Ou seja, cada item_id já pertence a no
// máximo 1 linha de `meli_anuncios` (e por extensão, a no máximo 1
// cliente_conta_id). Incluir `cliente_conta_id` na UNIQUE deste snapshot só
// reintroduziria o problema "NULL não é igual a NULL" (2 linhas legado
// coexistindo) sem nenhum ganho de integridade — a coluna aqui é uma cópia
// desnormalizada para filtro de leitura (mesmo padrão de `clausulaConta`),
// nunca parte da chave.
//
// FK COMPOSTA para meli_anuncios(cliente_id, item_id): auditado nesta sessão
// que o índice único que a viabiliza já existe em produção
// (`meli_anuncios_cliente_id_item_id_key`) — a suposição do plano de que "não
// há chave única para referenciar" estava desatualizada/incompleta; corrigida
// aqui. ON DELETE CASCADE é seguro porque `meli_anuncios` nunca tem DELETE no
// código (upsert-only, confirmado por grep) — a linha só desapareceria se o
// próprio anúncio fosse removido do catálogo, e aí o snapshot órfão realmente
// não deveria sobreviver.
//
// GUARDAS via to_regclass (mesmo padrão de ENTREGAS_CLIENTE_DDL): tanto
// `meli_anuncios` (schema criado sob demanda por
// `meliAnunciosService.ensureSchema`, NUNCA chamado no boot) quanto
// `cliente_contas` (migration `auto:false`, aplicação manual) podem não
// existir ainda no instante em que este `ensure` roda no boot — sem a guarda,
// a FK falharia numa base nova/de teste antes de qualquer request tocar
// nessas tabelas.
const ANUNCIOS_MARGEM_PROJETADA_SNAPSHOT_DDL = `
  CREATE TABLE IF NOT EXISTS anuncios_margem_projetada_snapshot (
    id SERIAL PRIMARY KEY,
    cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
    cliente_conta_id INTEGER,
    item_id TEXT NOT NULL,
    margin_percent NUMERIC,
    profit NUMERIC,
    computable BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(30),
    preco_atual NUMERIC,
    preco_original NUMERIC,
    faltantes_json JSONB,
    calculado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    origem_job VARCHAR(30) NOT NULL,
    UNIQUE (cliente_id, item_id)
  );

  DO $$
  BEGIN
    IF to_regclass('public.meli_anuncios') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_amps_meli_anuncio')
    THEN
      ALTER TABLE anuncios_margem_projetada_snapshot
        ADD CONSTRAINT fk_amps_meli_anuncio
        FOREIGN KEY (cliente_id, item_id) REFERENCES meli_anuncios(cliente_id, item_id) ON DELETE CASCADE;
    END IF;
  END
  $$;

  DO $$
  BEGIN
    IF to_regclass('public.cliente_contas') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_amps_cliente_conta')
    THEN
      ALTER TABLE anuncios_margem_projetada_snapshot
        ADD CONSTRAINT fk_amps_cliente_conta
        FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE SET NULL;
    END IF;
  END
  $$;

  CREATE INDEX IF NOT EXISTS idx_amps_cliente_conta ON anuncios_margem_projetada_snapshot(cliente_id, cliente_conta_id);
  CREATE INDEX IF NOT EXISTS idx_amps_margin_percent ON anuncios_margem_projetada_snapshot(margin_percent);
  CREATE INDEX IF NOT EXISTS idx_amps_calculado_em ON anuncios_margem_projetada_snapshot(calculado_em);
`;

let _ensuredAmps = false;

// Idempotente. `db` injetável para teste (mesmo padrão de ensureEntregasClienteSchema).
// Sem consumidor ainda — a tabela fica vazia até a Fase 2 (job) existir.
async function ensureAnunciosMargemProjetadaSnapshotSchema(db = pool) {
  if (_ensuredAmps && db === pool) return;
  if (db === pool) {
    await aplicarSchemaVersionado({
      db, chave: "anuncios_margem_projetada_snapshot", sql: ANUNCIOS_MARGEM_PROJETADA_SNAPSHOT_DDL,
      lockKey: "vf:schema:anuncios_margem_projetada_snapshot",
    });
  } else {
    await db.query(ANUNCIOS_MARGEM_PROJETADA_SNAPSHOT_DDL);
  }
  if (db === pool) _ensuredAmps = true;
}

// ───────────────────────────────────────────────────────────────────────────
// Central de Margem — trilha de precificação (margem_precificacao_aplicacoes).
//
// Diferente dos DDLs inline acima, a FONTE é o arquivo versionado
// sql/migrations/20260930_margem_precificacao_aplicacoes.sql (lido daqui).
//
// SERIALIZADO entre instâncias: `CREATE TABLE IF NOT EXISTS` NÃO é seguro sob
// concorrência no Postgres (duas sessões podem passar pelo "não existe" e a
// segunda falha com 23505 em pg_type). Duas instâncias subindo juntas (deploy
// com sobreposição) executariam exatamente isso. Por isso o DDL roda numa
// transação que primeiro pega pg_advisory_xact_lock: a 2ª instância espera a
// 1ª terminar e então encontra tudo criado (IF NOT EXISTS → no-op). O lock é
// de transação (liberado no COMMIT/ROLLBACK), então não vaza em conexão do
// pool. Dentro do processo, chamadas concorrentes compartilham a mesma
// promessa (single-flight); falha não fica memorizada.
const MARGEM_PRECIFICACAO_MIGRATION = "20260930_margem_precificacao_aplicacoes.sql";
const MARGEM_PRECIFICACAO_LOCK_KEY = "vf:schema:margem_precificacao_aplicacoes";
const margemPrecificacaoEmCurso = new WeakMap();

function margemPrecificacaoDdl() {
  return fs.readFileSync(path.join(migrationsDir, MARGEM_PRECIFICACAO_MIGRATION), "utf8");
}

// Runner comum das migrations versionadas aplicadas no boot: BEGIN → advisory
// lock de transação → DDL do arquivo → COMMIT.
//
// 03/11/2026 (P0 estabilidade do PostgreSQL): com um pool real, passa por
// aplicarSchemaVersionado — marcador por arquivo (o DDL só roda quando o hash
// do .sql muda), mesma chave/função de advisory lock de antes, e
// statement_timeout/lock_timeout no DDL. Client/fake de teste: caminho antigo.
//
// `chave` opcional (padrão: a própria lockKey) permite que uma migration DELTA
// use um marcador próprio e, ao mesmo tempo, o MESMO advisory lock do
// baseline — duas instâncias com versões diferentes do código continuam
// serializadas. No fake sem connect o marcador não é consultado: o DDL roda a
// cada chamada, como antes.
async function aplicarMigrationSerializada(db, ddl, lockKey, chave = lockKey) {
  // Pool real: uma conexão dedicada para a transação inteira. Client/fake de
  // teste (sem connect): a própria `db` é a sessão.
  const usaPool = typeof db.connect === "function" && typeof db.release !== "function";
  if (usaPool) {
    await aplicarSchemaVersionado({ db, chave, sql: ddl, lockKey, lockFn: "hashtext" });
    return;
  }
  const client = usaPool ? await db.connect() : db;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey]);
    await client.query(ddl);
    await client.query("COMMIT");
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (_) { /* conexão já pode ter caído */ }
    throw err;
  } finally {
    if (usaPool && typeof client.release === "function") client.release();
  }
}

// Single-flight por db: chamadas concorrentes no processo compartilham a
// mesma promessa; falha não fica memorizada.
function singleFlight(emCurso, db, aplicar) {
  const chave = db && typeof db === "object" ? db : pool;
  const atual = emCurso.get(chave);
  if (atual) return atual;
  const promessa = aplicar(chave);
  emCurso.set(chave, promessa);
  promessa.catch(() => emCurso.delete(chave));
  return promessa;
}

async function ensureMargemPrecificacaoSchema(db = pool) {
  return singleFlight(margemPrecificacaoEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, margemPrecificacaoDdl(), MARGEM_PRECIFICACAO_LOCK_KEY));
}

// ───────────────────────────────────────────────────────────────────────────
// Promo Snapshot por conta (promo_snapshot_runs/itens/run_lotes/contas).
// Mesmo desenho da trilha de precificação: o .sql versionado é a fonte, o
// boot aplica serializado por advisory lock e os repositórios chamam o mesmo
// runner como proteção.
const PROMO_SNAPSHOT_MIGRATION = "20261001_promo_snapshot_account_sync.sql";
const PROMO_SNAPSHOT_LOCK_KEY = "vf:schema:promo_snapshot_account_sync";
const promoSnapshotEmCurso = new WeakMap();

function promoSnapshotDdl() {
  return fs.readFileSync(path.join(migrationsDir, PROMO_SNAPSHOT_MIGRATION), "utf8");
}

async function ensurePromoSnapshotSchema(db = pool) {
  return singleFlight(promoSnapshotEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, promoSnapshotDdl(), PROMO_SNAPSHOT_LOCK_KEY));
}

// ───────────────────────────────────────────────────────────────────────────
// Anúncios ML — "Promoções com rebate" (promocoes_rebate_jobs). Mesmo desenho
// das trilhas acima: o .sql versionado é a fonte, o boot aplica serializado
// por advisory lock e o serviço chama o mesmo runner como proteção.
const PROMOCOES_REBATE_MIGRATION = "20261015_promocoes_rebate_jobs.sql";
const PROMOCOES_REBATE_LOCK_KEY = "vf:schema:promocoes_rebate_jobs";
const promocoesRebateEmCurso = new WeakMap();

function promocoesRebateDdl() {
  return fs.readFileSync(path.join(migrationsDir, PROMOCOES_REBATE_MIGRATION), "utf8");
}

async function ensurePromocoesRebateSchema(db = pool) {
  return singleFlight(promocoesRebateEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, promocoesRebateDdl(), PROMOCOES_REBATE_LOCK_KEY));
}

// ───────────────────────────────────────────────────────────────────────────
// Financeiro V3 — cache do investimento do Mercado Ads por conta+competência
// (campo ADS do Fechamento). Mesmo desenho das trilhas acima.
const FINANCEIRO_ADS_CACHE_MIGRATION = "20261020_financeiro_ads_cache.sql";
const FINANCEIRO_ADS_CACHE_LOCK_KEY = "vf:schema:financeiro_ads_cache";
const financeiroAdsCacheEmCurso = new WeakMap();

function financeiroAdsCacheDdl() {
  return fs.readFileSync(path.join(migrationsDir, FINANCEIRO_ADS_CACHE_MIGRATION), "utf8");
}

async function ensureFinanceiroAdsCacheSchema(db = pool) {
  return singleFlight(financeiroAdsCacheEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, financeiroAdsCacheDdl(), FINANCEIRO_ADS_CACHE_LOCK_KEY));
}

// ───────────────────────────────────────────────────────────────────────────
// Financeiro V3 — cache do custo do Full (billing do ML) por conta+competência
// (campo FULL do Fechamento). Mesmo desenho do cache de Ads.
const FINANCEIRO_FULL_CACHE_MIGRATION = "20261112_financeiro_full_cache.sql";
const FINANCEIRO_FULL_CACHE_LOCK_KEY = "vf:schema:financeiro_full_cache";
const financeiroFullCacheEmCurso = new WeakMap();

function financeiroFullCacheDdl() {
  return fs.readFileSync(path.join(migrationsDir, FINANCEIRO_FULL_CACHE_MIGRATION), "utf8");
}

async function ensureFinanceiroFullCacheSchema(db = pool) {
  return singleFlight(financeiroFullCacheEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, financeiroFullCacheDdl(), FINANCEIRO_FULL_CACHE_LOCK_KEY));
}

// ───────────────────────────────────────────────────────────────────────────
// Shopee LIVE — grants (tokens cifrados) por Conta. Mesmo desenho das trilhas acima.
const SHOPEE_GRANTS_MIGRATION = "20261029_shopee_grants.sql";
// Metadados do refresh (colunas anuláveis): aplicada na MESMA trilha, depois da
// tabela. O hash do SQL concatenado muda ⇒ o marcador de versão aplica 1 vez.
const SHOPEE_GRANTS_REFRESH_MIGRATION = "20261106_shopee_grants_refresh.sql";
const SHOPEE_GRANTS_LOCK_KEY = "vf:schema:shopee_grants";
const shopeeGrantsEmCurso = new WeakMap();

function shopeeGrantsDdl() {
  return [SHOPEE_GRANTS_MIGRATION, SHOPEE_GRANTS_REFRESH_MIGRATION]
    .map((arquivo) => fs.readFileSync(path.join(migrationsDir, arquivo), "utf8"))
    .join("\n");
}

async function ensureShopeeGrantsSchema(db = pool) {
  return singleFlight(shopeeGrantsEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, shopeeGrantsDdl(), SHOPEE_GRANTS_LOCK_KEY));
}

// ───────────────────────────────────────────────────────────────────────────
// Shopee LIVE — recorrência diária de ofertas relâmpago. Quatro tabelas novas:
// configuração por tenant+conta, snapshots versionados da oferta-base,
// execuções (claim de loja/dia + reconciliação) e eventos. A execução real do
// worker é opt-in por flag; o schema pode ser garantido no boot sempre.
//
// Delta incremental (20261210): converte uq_sfsr_exec_run_day de UNIQUE para
// índice de consulta NÃO único com o MESMO nome físico legado. A unicidade
// (recorrencia_id, dia_execucao) deixou de ser invariante (retries no mesmo dia
// civil); todas as linhas e uq_sfsr_exec_shop_day são preservadas. Roda sempre
// DEPOIS do baseline, com marcador próprio e o mesmo advisory lock, para que
// reaplicar o baseline antigo (`CREATE UNIQUE INDEX IF NOT EXISTS`) encontre o
// índice existente e não recrie a unicidade. Drift tratado: tabela existente
// com índice diário AUSENTE → recria não único; tabela-base ausente →
// RAISE EXCEPTION (nada é marcado). Índice já não único → no-op verdadeiro.
const SHOPEE_FLASH_SALE_RECORRENCIA_MIGRATION = "20261208_shopee_flash_sale_recorrencia.sql";
const SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_MIGRATION =
  "20261210_shopee_flash_sale_recorrencia_run_day_index.sql";
const SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY = "vf:schema:shopee_flash_sale_recorrencia";
const SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE =
  "vf:schema:shopee_flash_sale_recorrencia_run_day_index";
const shopeeFlashSaleRecorrenciaEmCurso = new WeakMap();

function shopeeFlashSaleRecorrenciaDdl() {
  return fs.readFileSync(path.join(migrationsDir, SHOPEE_FLASH_SALE_RECORRENCIA_MIGRATION), "utf8");
}

function shopeeFlashSaleRecorrenciaRunDayIndexDdl() {
  return fs.readFileSync(path.join(migrationsDir, SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_MIGRATION), "utf8");
}

async function ensureShopeeFlashSaleRecorrenciaSchema(db = pool) {
  return singleFlight(shopeeFlashSaleRecorrenciaEmCurso, db, async (chave) => {
    await aplicarMigrationSerializada(chave, shopeeFlashSaleRecorrenciaDdl(), SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY);
    await aplicarMigrationSerializada(
      chave,
      shopeeFlashSaleRecorrenciaRunDayIndexDdl(),
      SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY,
      SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE
    );
  });
}

// ───────────────────────────────────────────────────────────────────────────
// Shopee LIVE — autorização unificada (link único por Conta que orquestra os
// grants individuais). Duas tabelas novas, sem token Shopee. Garantida na
// primeira utilização (não entra no boot).
const SHOPEE_AUTORIZACAO_JORNADAS_MIGRATION = "20261210_shopee_autorizacao_jornadas.sql";
const SHOPEE_AUTORIZACAO_JORNADAS_LOCK_KEY = "vf:schema:shopee_autorizacao_jornadas";
const shopeeAutorizacaoJornadasEmCurso = new WeakMap();

function shopeeAutorizacaoJornadasDdl() {
  return fs.readFileSync(path.join(migrationsDir, SHOPEE_AUTORIZACAO_JORNADAS_MIGRATION), "utf8");
}

async function ensureShopeeAutorizacaoJornadasSchema(db = pool) {
  return singleFlight(shopeeAutorizacaoJornadasEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, shopeeAutorizacaoJornadasDdl(), SHOPEE_AUTORIZACAO_JORNADAS_LOCK_KEY));
}

// ───────────────────────────────────────────────────────────────────────────
// Fechamento Shopee via API (Financeiro V3) — extrações e cálculos gravados,
// imutáveis, chaveados pela Conta. Garantida na primeira utilização (não entra
// no boot), como a autorização unificada.
const SHOPEE_FECHAMENTO_API_MIGRATION = "20261211_shopee_fechamento_api_persistencia.sql";
const SHOPEE_FECHAMENTO_API_LOCK_KEY = "vf:schema:shopee_fechamento_api";
const shopeeFechamentoApiEmCurso = new WeakMap();

function shopeeFechamentoApiDdl() {
  return fs.readFileSync(path.join(migrationsDir, SHOPEE_FECHAMENTO_API_MIGRATION), "utf8");
}

async function ensureShopeeFechamentoApiSchema(db = pool) {
  return singleFlight(shopeeFechamentoApiEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, shopeeFechamentoApiDdl(), SHOPEE_FECHAMENTO_API_LOCK_KEY));
}

// E6 do Financeiro: revisões de entregas (histórico antes de substituir) e
// cenários do simulador. Depende de 20261211 (FK para os cálculos): garante
// aquela antes. Mesmo desenho: .sql versionado, serializado por advisory lock.
const FINANCEIRO_CENARIOS_REVISOES_MIGRATION = "20261215_financeiro_cenarios_revisoes.sql";
const FINANCEIRO_CENARIOS_REVISOES_LOCK_KEY = "vf:schema:financeiro_cenarios_revisoes";
const financeiroCenariosRevisoesEmCurso = new WeakMap();

function financeiroCenariosRevisoesDdl() {
  return fs.readFileSync(path.join(migrationsDir, FINANCEIRO_CENARIOS_REVISOES_MIGRATION), "utf8");
}

async function ensureFinanceiroCenariosRevisoesSchema(db = pool) {
  return singleFlight(financeiroCenariosRevisoesEmCurso, db, async (chave) => {
    await ensureShopeeFechamentoApiSchema(chave);
    await aplicarMigrationSerializada(chave, financeiroCenariosRevisoesDdl(), FINANCEIRO_CENARIOS_REVISOES_LOCK_KEY);
  });
}

// Ads automático do Financeiro Shopee: histórico diário de investimento por
// Conta (aditivo, 2 tabelas novas). Garantida na primeira utilização.
const SHOPEE_ADS_DIARIO_MIGRATION = "20261216_shopee_ads_diario.sql";
const SHOPEE_ADS_DIARIO_LOJA_MIGRATION = "20261221_shopee_ads_diario_loja.sql";
const SHOPEE_ADS_DIARIO_LOCK_KEY = "vf:schema:shopee_ads_diario";
const shopeeAdsDiarioEmCurso = new WeakMap();

function shopeeAdsDiarioDdl() {
  return [SHOPEE_ADS_DIARIO_MIGRATION, SHOPEE_ADS_DIARIO_LOJA_MIGRATION]
    .map((arquivo) => fs.readFileSync(path.join(migrationsDir, arquivo), "utf8")).join("\n");
}

async function ensureShopeeAdsDiarioSchema(db = pool) {
  return singleFlight(shopeeAdsDiarioEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, shopeeAdsDiarioDdl(), SHOPEE_ADS_DIARIO_LOCK_KEY));
}

// Biblioteca Financeira: organização (pastas do cliente + onde cada documento
// salvo está). Aditivo, 2 tabelas novas, só metadados. Garantida na primeira
// utilização da Biblioteca.
const FINANCEIRO_BIBLIOTECA_MIGRATION = "20261217_financeiro_biblioteca_organizacao.sql";
const FINANCEIRO_BIBLIOTECA_LOCK_KEY = "vf:schema:financeiro_biblioteca";
const financeiroBibliotecaEmCurso = new WeakMap();

function financeiroBibliotecaDdl() {
  return fs.readFileSync(path.join(migrationsDir, FINANCEIRO_BIBLIOTECA_MIGRATION), "utf8");
}

async function ensureFinanceiroBibliotecaSchema(db = pool) {
  return singleFlight(financeiroBibliotecaEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, financeiroBibliotecaDdl(), FINANCEIRO_BIBLIOTECA_LOCK_KEY));
}

// Cupons (ML + Shopee) — trilha auditável das operações de escrita
// (preparar → executar, idempotência, claim atômico e "criados pela VenForce").
// Aditiva, uma tabela nova; garantida no boot pelo orquestrador e chamada pelo
// repositório cuponsOperacoes como proteção.
const CUPONS_OPERACOES_MIGRATION = "20261222_cupons_operacoes.sql";
const CUPONS_OPERACOES_LOCK_KEY = "vf:schema:cupons_operacoes";
const cuponsOperacoesEmCurso = new WeakMap();

function cuponsOperacoesDdl() {
  return fs.readFileSync(path.join(migrationsDir, CUPONS_OPERACOES_MIGRATION), "utf8");
}

async function ensureCuponsOperacoesSchema(db = pool) {
  return singleFlight(cuponsOperacoesEmCurso, db, (chave) =>
    aplicarMigrationSerializada(chave, cuponsOperacoesDdl(), CUPONS_OPERACOES_LOCK_KEY));
}

// ───────────────────────────────────────────────────────────────────────────
// BLOCO 18 — GOVERNANÇA DE MIGRATIONS (inventário legível por máquina)
// ───────────────────────────────────────────────────────────────────────────
// `auto: true`  → aplicada por um `ensure*` no boot (idempotente, aditiva).
// `auto: false` → aplicação MANUAL, exige pré-requisito humano. NUNCA entra
//                 em nenhum runner automático.
const MIGRATIONS_INVENTARIO = [
  {
    arquivo: "20260827_squads_foundation.sql",
    descricao: "squads / squad_members / cliente_squad_history / cliente_responsaveis",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "squadsRepository.ensureSquadsTables",
    idempotente: true,
    risco: "baixo",
    prerequisito: "nenhum",
    rollback: "DROP das tabelas novas (nenhuma tabela existente é alterada)",
  },
  {
    arquivo: "20260828_cliente_responsaveis_p24.sql",
    descricao: "colunas de encerramento/auditoria em cliente_responsaveis (P2.4)",
    tipo: "aditiva",
    auto: true,
    runner: "squadsRepository.ensureSquadsTables",
    idempotente: true,
    risco: "baixo",
    prerequisito: "20260827_squads_foundation.sql",
    rollback: "DROP COLUMN das colunas novas",
  },
  {
    arquivo: "20261015_squad_members_funcao_gestor.sql",
    descricao: "CHECK de squad_members.funcao passa a aceitar 'gestor'",
    tipo: "aditiva",
    auto: true,
    runner: "squadsRepository.ensureSquadsTables",
    idempotente: true,
    risco: "baixo",
    prerequisito: "20260827_squads_foundation.sql",
    rollback: "funcao 'gestor' → 'membro' e recriar o CHECK com ('membro', 'coordenador')",
  },
  {
    arquivo: "20260817_cliente_contas_foundation.sql",
    descricao: "cria cliente_contas + backfill determinístico a partir de ml_tokens",
    tipo: "aditiva + backfill",
    auto: false,
    runner: null,
    idempotente: true,
    risco: "médio",
    prerequisito:
      "backup; conferir schema real de ml_tokens/clientes/base_cliente_vinculos; rodar em homologação primeiro",
    rollback:
      "as colunas cliente_conta_id em ml_tokens/base_cliente_vinculos são NULLABLE; " +
      "DROP TABLE cliente_contas CASCADE reverte (perde só o mapeamento de contas)",
  },
  {
    arquivo: "20260828_entregas_cliente_conta_p26.sql",
    descricao:
      "entregas_cliente.cliente_conta_id (D1) — aditiva, NULLABLE, sem backfill, FK guardada",
    tipo: "aditiva",
    auto: true,
    runner: "schemaEnsure.ensureEntregasClienteSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito: "nenhum (FK só se cliente_contas existir)",
    rollback: "DROP COLUMN cliente_conta_id (código antigo já a ignorava)",
    nota:
      "ANTES desta correção não tinha runner nenhum — era o bug de produção. " +
      "O `ensure` replica este SQL inline (ENTREGAS_CLIENTE_DDL).",
  },
  {
    arquivo: "20260828_entregas_cliente_unicidade_p26.sql",
    descricao: "índice UNIQUE parcial (cliente, operação, competência) — D4",
    tipo: "constraint / índice único",
    auto: false,
    runner: null,
    idempotente: true,
    risco: "ALTO",
    prerequisito:
      "auditar duplicatas reais (query no cabeçalho do .sql); decisão humana sobre qual " +
      "linha sobrevive quando houver 2+ publicadas. Criar o índice numa base com duplicatas FALHA.",
    rollback: "DROP INDEX uq_entregas_fechamento_competencia",
    nota:
      "Enquanto o índice não existe, a unicidade é garantida na aplicação " +
      "(409 ENTREGA_JA_EXISTE + substituir:true). NÃO auto-aplicar.",
  },
  {
    arquivo: "20260925_anuncios_margem_projetada_snapshot.sql",
    descricao:
      "cria anuncios_margem_projetada_snapshot — fundação de persistência da margem " +
      "projetada (FASE 1 do plano de ordenação global por margem). Tabela nasce vazia, " +
      "sem consumidor nesta fase.",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureAnunciosMargemProjetadaSnapshotSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito: "nenhum (FKs para meli_anuncios/cliente_contas são guardadas por to_regclass)",
    rollback: "DROP TABLE anuncios_margem_projetada_snapshot (nenhum consumidor depende dela ainda)",
  },
  {
    arquivo: "20261001_cliente_contas_marketplace_tiktok.sql",
    descricao:
      "amplia a CHECK de cliente_contas.marketplace para aceitar 'tiktok' (operação TikTok " +
      "Shop no Painel de Contas, lançamento manual). Não cria nem altera linhas.",
    tipo: "aditiva (constraint)",
    auto: false,
    runner: null,
    idempotente: true,
    risco: "baixo",
    prerequisito: "20260817_cliente_contas_foundation.sql",
    rollback:
      "recriar a CHECK com ('meli','shopee') — só possível enquanto não existir conta 'tiktok'",
    nota:
      "Até rodar, criar conta TikTok responde 409 MARKETPLACE_PENDENTE_MIGRACAO; " +
      "a seção TikTok do Painel aparece vazia.",
  },
  {
    arquivo: MARGEM_PRECIFICACAO_MIGRATION,
    descricao:
      "cria margem_precificacao_aplicacoes (trilha preview→aplicação da Central de Margem: " +
      "fingerprint, claim/lease/fencing, auditoria, refresh durável) + índice parcial " +
      "idx_promo_diag_conta_concluido em promocoes_diagnosticos (Oportunidades)",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureMargemPrecificacaoSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (índice de promocoes_diagnosticos guardado por to_regclass). Serializado por " +
      "pg_advisory_xact_lock: seguro com duas instâncias subindo ao mesmo tempo",
    rollback:
      "DROP TABLE margem_precificacao_aplicacoes; DROP INDEX idx_promo_diag_conta_concluido " +
      "(nenhuma tabela existente é alterada)",
    nota: "O .sql É a fonte do DDL (lido pelo runner), não uma cópia de documentação.",
  },
  {
    arquivo: PROMO_SNAPSHOT_MIGRATION,
    descricao:
      "cria promo_snapshot_runs / promo_snapshot_itens / promo_snapshot_run_lotes / " +
      "promo_snapshot_contas — promoções do ML lidas por conta pelo Promo Snapshot Worker " +
      "(somente leitura no ML), com run ativo único por conta e ponteiro de snapshot atual",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensurePromoSnapshotSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (FKs para clientes/cliente_contas guardadas por to_regclass). Serializado por " +
      "pg_advisory_xact_lock: seguro com duas instâncias subindo ao mesmo tempo",
    rollback:
      "DROP TABLE promo_snapshot_itens, promo_snapshot_run_lotes, promo_snapshot_contas, " +
      "promo_snapshot_runs (nenhuma tabela existente é alterada; a Central volta a ler o " +
      "diagnóstico legado)",
    nota: "Sem backfill: promocoes_diagnosticos não tem cliente_conta_id. Cada conta nasce vazia.",
  },
  {
    arquivo: "20261014_custos_shopee_item_model.sql",
    descricao:
      "FIN-508: troca a unicidade de custos MELI/Shopee (base_id, produto_id, sku) por " +
      "(base_id, produto_id, sku, COALESCE(id_model,'')) — as variações Shopee do mesmo Item " +
      "coexistem. Índice novo é mais permissivo que o antigo; não cria nem altera linhas.",
    tipo: "estrutural (índice)",
    auto: true,
    runner: "baseCustosService.ensureColunasCustos",
    idempotente: true,
    risco: "baixo",
    prerequisito: "20260810_add_sku_id_tiktok.sql (colunas sku/sku_id)",
    rollback:
      "recriar uq_custos_base_produto_sku_legado — só possível enquanto nenhuma base Shopee " +
      "tiver 2+ Models do mesmo Item (senão o índice antigo falha por duplicidade)",
  },
  {
    arquivo: PROMOCOES_REBATE_MIGRATION,
    descricao:
      "cria promocoes_rebate_jobs — jobs de \"Promoções com rebate\" (Anúncios ML): análise " +
      "e execução disparadas por clique, com índice único parcial de um job 'processando' " +
      "por cliente",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensurePromocoesRebateSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (sem FKs). Serializado por pg_advisory_xact_lock: seguro com duas instâncias " +
      "subindo ao mesmo tempo",
    rollback: "DROP TABLE promocoes_rebate_jobs (nenhuma tabela existente é alterada)",
  },
  {
    arquivo: FINANCEIRO_ADS_CACHE_MIGRATION,
    descricao:
      "cria financeiro_ads_cache — investimento do Mercado Ads por conta ML e competência, " +
      "lido pelo campo ADS do Fechamento (Financeiro V3)",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureFinanceiroAdsCacheSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (sem FKs). Serializado por pg_advisory_xact_lock: seguro com duas instâncias " +
      "subindo ao mesmo tempo",
    rollback: "DROP TABLE financeiro_ads_cache (nenhuma tabela existente é alterada)",
  },
  {
    arquivo: FINANCEIRO_FULL_CACHE_MIGRATION,
    descricao:
      "cria financeiro_full_cache — custo do Full (billing do ML: armazenagem, coleta, " +
      "retirada) por conta ML e competência, lido pelo campo FULL do Fechamento (Financeiro V3)",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureFinanceiroFullCacheSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (sem FKs). Serializado por pg_advisory_xact_lock: seguro com duas instâncias " +
      "subindo ao mesmo tempo",
    rollback: "DROP TABLE financeiro_full_cache (nenhuma tabela existente é alterada)",
  },
  {
    arquivo: SHOPEE_GRANTS_MIGRATION,
    descricao:
      "cria shopee_grants — autorização Shopee LIVE por Conta (shop_id + tokens cifrados " +
      "AES-256-GCM, expiração do access_token), uma loja por Conta",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureShopeeGrantsSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (FK para cliente_contas guardada por to_regclass). Serializado por " +
      "pg_advisory_xact_lock: seguro com duas instâncias subindo ao mesmo tempo",
    rollback: "DROP TABLE shopee_grants (nenhuma tabela existente é alterada)",
  },
  {
    arquivo: SHOPEE_GRANTS_REFRESH_MIGRATION,
    descricao:
      "adiciona a shopee_grants os metadados do refresh do access_token (last_refresh_at, " +
      "last_refresh_request_id, last_refresh_attempt_at, last_refresh_error), todos anuláveis",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureShopeeGrantsSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "20261029_shopee_grants.sql (aplicada antes, na mesma transação/trilha). ADD COLUMN " +
      "IF NOT EXISTS anulável, sem backfill; tabela pequena, lock_timeout do schemaVersionado",
    rollback: "ALTER TABLE shopee_grants DROP COLUMN das quatro colunas last_refresh_*",
  },
  {
    arquivo: SHOPEE_FLASH_SALE_RECORRENCIA_MIGRATION,
    descricao:
      "cria as tabelas da recorrência diária de ofertas relâmpago Shopee " +
      "(configuração por tenant+conta, snapshots versionados da oferta-base, execuções " +
      "com guarda de unicidade loja/dia e eventos de auditoria)",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureShopeeFlashSaleRecorrenciaSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (FKs para clientes/cliente_contas guardadas por to_regclass). Serializado por " +
      "pg_advisory_xact_lock: seguro com duas instâncias subindo ao mesmo tempo",
    rollback:
      "DROP TABLE shopee_flash_sale_recorrencia_eventos, shopee_flash_sale_recorrencia_execucoes, " +
      "shopee_flash_sale_recorrencia_snapshots, shopee_flash_sale_recorrencias " +
      "(nenhuma tabela existente é alterada)",
  },
  {
    arquivo: SHOPEE_AUTORIZACAO_JORNADAS_MIGRATION,
    descricao:
      "cria shopee_autorizacao_jornadas e shopee_autorizacao_jornada_states — link único " +
      "de autorização Shopee por Conta (só hash do token/state, sem token Shopee), uma " +
      "jornada ativa por Conta e um state em aberto por jornada+app",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureShopeeAutorizacaoJornadasSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (FK para cliente_contas guardada por to_regclass). Aplicada na primeira " +
      "utilização da autorização unificada, serializada por pg_advisory_xact_lock",
    rollback:
      "DROP TABLE shopee_autorizacao_jornada_states, shopee_autorizacao_jornadas " +
      "(nenhuma tabela existente é alterada; grants intocados)",
  },
  {
    arquivo: SHOPEE_FECHAMENTO_API_MIGRATION,
    descricao:
      "cria shopee_fechamento_extracoes (snapshot cru da API Shopee, gzip + sha256) e " +
      "shopee_fechamento_calculos (extração + base congelada + ajustes + versão do motor + " +
      "impressão do resultado) — imutáveis, chaveadas pela Conta; a entrega só aponta o cálculo",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureShopeeFechamentoApiSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (FK para cliente_contas guardada por to_regclass). Aplicada na primeira " +
      "utilização do fechamento Shopee via API, serializada por pg_advisory_xact_lock",
    rollback:
      "DROP TABLE shopee_fechamento_calculos, shopee_fechamento_extracoes; DROP FUNCTION " +
      "shopee_fechamento_imutavel() (nenhuma tabela existente é alterada; entregas salvas " +
      "continuam abrindo pelo summary/detailedRows gravados nelas)",
  },
  {
    arquivo: SHOPEE_ADS_DIARIO_MIGRATION,
    descricao:
      "cria shopee_ads_diario (investimento diário de Shopee Ads por Conta, idempotente por " +
      "Conta+dia) e shopee_ads_coletas (último resultado de consulta por Conta+competência) — " +
      "aprovada em 15/12/2026",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureShopeeAdsDiarioSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum; FK para cliente_contas guardada por to_regclass. Aplicada na primeira utilização, " +
      "serializada por pg_advisory_xact_lock",
    rollback: "DROP TABLE shopee_ads_coletas, shopee_ads_diario (nenhuma tabela existente é alterada)",
  },
  {
    arquivo: SHOPEE_ADS_DIARIO_LOJA_MIGRATION,
    descricao:
      "acrescenta shop_id em shopee_ads_diario (loja de onde o dia foi lido) e preenche as linhas " +
      "antigas só com procedência comprovada pelo grant Marketing vigente na coleta — Ads de outra " +
      "loja deixa de entrar no fechamento da Conta",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureShopeeAdsDiarioSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito: "20261216_shopee_ads_diario.sql (aplicada no mesmo runner, antes)",
    rollback: "ALTER TABLE shopee_ads_diario DROP COLUMN shop_id (valores e datas não são alterados)",
  },
  {
    arquivo: FINANCEIRO_BIBLIOTECA_MIGRATION,
    descricao:
      "cria financeiro_biblioteca_pastas (pastas do cliente, aninháveis, sempre do mesmo cliente) e " +
      "financeiro_biblioteca_itens (pasta/arquivamento de cada documento salvo: entrega de qualquer " +
      "marketplace ou cenário) — só metadados de organização; aprovada em 16/12/2026",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureFinanceiroBibliotecaSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito: "nenhum. Aplicada na primeira utilização da Biblioteca, serializada por pg_advisory_xact_lock",
    rollback: "DROP TABLE financeiro_biblioteca_itens, financeiro_biblioteca_pastas (nenhuma tabela existente é alterada)",
  },
  {
    arquivo: FINANCEIRO_CENARIOS_REVISOES_MIGRATION,
    descricao:
      "cria entregas_cliente_revisoes (cópia imutável da entrega ANTES de substituir o conteúdo, " +
      "gravada no mesmo comando da substituição) e shopee_fechamento_cenarios (cálculo salvo + " +
      "parâmetros esparsos do simulador; só nome/arquivamento mudam) — aprovada em 15/12/2026",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureFinanceiroCenariosRevisoesSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "20261211 (garantida antes pelo próprio runner); FKs para entregas_cliente e " +
      "cliente_contas guardadas por to_regclass. Aplicada no boot e na primeira utilização, " +
      "serializada por pg_advisory_xact_lock",
    rollback:
      "DROP TABLE shopee_fechamento_cenarios, entregas_cliente_revisoes; DROP FUNCTION " +
      "entregas_cliente_revisao_imutavel(), shopee_cenario_imutavel() (nenhuma tabela existente é alterada)",
  },
  {
    arquivo: SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_MIGRATION,
    descricao:
      "converte uq_sfsr_exec_run_day de índice UNIQUE (recorrencia_id, dia_execucao) para " +
      "índice de consulta NÃO único com o MESMO nome físico legado; preserva todas as " +
      "linhas e uq_sfsr_exec_shop_day; acrescenta o status 'excluida' ao CHECK " +
      "sfsr_exec_status_check (lista positiva do índice loja+dia fica inalterada)",
    tipo: "estrutural (índice + constraint)",
    auto: true,
    runner: "schemaEnsure.ensureShopeeFlashSaleRecorrenciaSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "20261208_shopee_flash_sale_recorrencia.sql (aplicada antes, na mesma trilha e sob o " +
      "mesmo advisory lock; marcador de versão próprio). Tabela-base ausente faz o delta " +
      "falhar visivelmente sem gravar o marcador",
    rollback:
      "recriar a unicidade (recorrencia_id, dia_execucao) só depois de auditar e resolver " +
      "duplicatas; enquanto houver colisões o índice único falha. Remover 'excluida' do " +
      "CHECK exige que nenhuma linha use esse status. Rollback operacional preferido " +
      "preserva índice/constraint e mantém o worker desligado",
    nota:
      "Nenhuma linha é lida, alterada ou removida. Guarda de catálogo: UNIQUE → converte; " +
      "já não único → no-op verdadeiro; índice AUSENTE com tabela presente (drift) → cria " +
      "não único com o nome legado, para um ensure antigo não recriar UNIQUE. O CHECK é " +
      "idempotente por pg_get_constraintdef: se já contém 'excluida' é no-op; se ausente " +
      "(drift), apenas cria. O baseline usa CREATE UNIQUE INDEX IF NOT EXISTS e, sob " +
      "reaplicação, encontra o índice de mesmo nome — a conversão não derruba auditoria. " +
      "DROP+CREATE na mesma transação. O hash DDL mudou em relação à versão anterior " +
      "desta migration (ainda não publicada); reaplicação só ocorre quando o hash difere.",
  },
  {
    arquivo: CUPONS_OPERACOES_MIGRATION,
    descricao:
      "cria cupons_operacoes — trilha auditável das escritas de cupons (preparar → executar): " +
      "fingerprint, idempotência por usuário, claim atômico com 1 execução por conta+ação e " +
      "índice de cupons criados pela VenForce",
    tipo: "estrutural-aditiva",
    auto: true,
    runner: "schemaEnsure.ensureCuponsOperacoesSchema",
    idempotente: true,
    risco: "baixo",
    prerequisito:
      "nenhum (sem FKs). Serializado por pg_advisory_xact_lock: seguro com duas instâncias " +
      "subindo ao mesmo tempo",
    rollback: "DROP TABLE cupons_operacoes (nenhuma tabela existente é alterada)",
    nota: "O .sql É a fonte do DDL (lido pelo runner), não uma cópia de documentação.",
  },
];

// Arquivos que QUALQUER runner automático tem permissão de aplicar. Usado por
// teste para travar o invariante "a unicidade de D4 nunca é auto-aplicada".
const MIGRATIONS_AUTO = MIGRATIONS_INVENTARIO.filter((m) => m.auto).map((m) => m.arquivo);

module.exports = {
  ensureShopeeFechamentoApiSchema,
  ensureFinanceiroCenariosRevisoesSchema,
  ensureShopeeAdsDiarioSchema,
  ensureFinanceiroBibliotecaSchema,
  ensureCuponsOperacoesSchema,
  cuponsOperacoesDdl,
  CUPONS_OPERACOES_MIGRATION,
  CUPONS_OPERACOES_LOCK_KEY,
  ensureEntregasClienteSchema,
  ENTREGAS_CLIENTE_DDL,
  ensureAnunciosMargemProjetadaSnapshotSchema,
  ANUNCIOS_MARGEM_PROJETADA_SNAPSHOT_DDL,
  ensureMargemPrecificacaoSchema,
  margemPrecificacaoDdl,
  MARGEM_PRECIFICACAO_MIGRATION,
  MARGEM_PRECIFICACAO_LOCK_KEY,
  ensurePromoSnapshotSchema,
  promoSnapshotDdl,
  PROMO_SNAPSHOT_MIGRATION,
  PROMO_SNAPSHOT_LOCK_KEY,
  ensurePromocoesRebateSchema,
  promocoesRebateDdl,
  PROMOCOES_REBATE_MIGRATION,
  PROMOCOES_REBATE_LOCK_KEY,
  ensureFinanceiroAdsCacheSchema,
  ensureFinanceiroFullCacheSchema,
  financeiroAdsCacheDdl,
  FINANCEIRO_ADS_CACHE_MIGRATION,
  FINANCEIRO_ADS_CACHE_LOCK_KEY,
  ensureShopeeGrantsSchema,
  shopeeGrantsDdl,
  ensureShopeeAutorizacaoJornadasSchema,
  shopeeAutorizacaoJornadasDdl,
  SHOPEE_AUTORIZACAO_JORNADAS_MIGRATION,
  SHOPEE_GRANTS_MIGRATION,
  SHOPEE_GRANTS_REFRESH_MIGRATION,
  SHOPEE_GRANTS_LOCK_KEY,
  ensureShopeeFlashSaleRecorrenciaSchema,
  shopeeFlashSaleRecorrenciaDdl,
  SHOPEE_FLASH_SALE_RECORRENCIA_MIGRATION,
  SHOPEE_FLASH_SALE_RECORRENCIA_LOCK_KEY,
  shopeeFlashSaleRecorrenciaRunDayIndexDdl,
  SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_MIGRATION,
  SHOPEE_FLASH_SALE_RECORRENCIA_RUN_DAY_INDEX_CHAVE,
  MIGRATIONS_INVENTARIO,
  MIGRATIONS_AUTO,
  migrationsDir,
  aplicarMigrationSerializada,
  _resetEnsuredParaTeste: () => { _ensured = false; },
  _resetAmpsEnsuredParaTeste: () => { _ensuredAmps = false; },
};
