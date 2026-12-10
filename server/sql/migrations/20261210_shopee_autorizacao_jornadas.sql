-- server/sql/migrations/20261210_shopee_autorizacao_jornadas.sql
-- Autorização unificada Shopee: UM link por Conta que orquestra, em sequência,
-- as autorizações individuais dos apps LIVE (marketing, erp, produto).
--
-- NÃO guarda token Shopee, code, Partner Key nem nada que autorize chamadas:
-- os grants continuam em shopee_grants (fonte de verdade do progresso).
--
-- shopee_autorizacao_jornadas: o link enviado ao lojista. O token do link só
--   existe com o administrador/lojista; aqui fica o SHA-256 (token_hash).
--   No máximo UMA jornada 'ativa' por (Conta, ambiente): gerar outra revoga a
--   anterior na mesma transação.
-- shopee_autorizacao_jornada_states: o `state` OAuth de cada etapa (um app),
--   emitido só quando o lojista inicia aquela autorização. TTL curto, uso único
--   (consumido_em), preso a jornada+Conta+app+ambiente no servidor. Também só
--   o hash. Sobrevive a restart/deploy e é compartilhado entre instâncias.
--
-- Aditiva e idempotente: aplicada por
-- schemaEnsure.ensureShopeeAutorizacaoJornadasSchema (advisory lock), na
-- primeira utilização da funcionalidade. Nenhuma tabela existente é alterada.
-- Rollback: DROP TABLE shopee_autorizacao_jornada_states, shopee_autorizacao_jornadas.

CREATE TABLE IF NOT EXISTS shopee_autorizacao_jornadas (
  id                 BIGSERIAL PRIMARY KEY,
  token_hash         TEXT NOT NULL,
  cliente_conta_id   INTEGER NOT NULL,
  ambiente           TEXT NOT NULL,
  apps               TEXT[] NOT NULL,
  shop_id_esperado   BIGINT,
  status             TEXT NOT NULL DEFAULT 'ativa',
  criado_por         INTEGER,
  criado_em          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expira_em          TIMESTAMPTZ NOT NULL,
  loja_confirmada_em TIMESTAMPTZ,
  ultimo_acesso_em   TIMESTAMPTZ,
  concluido_em       TIMESTAMPTZ,
  revogado_em        TIMESTAMPTZ,
  revogado_por       INTEGER,
  motivo_revogacao   TEXT,
  atualizado_em      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shopee_aut_jornadas_ambiente_check CHECK (ambiente IN ('live')),
  CONSTRAINT shopee_aut_jornadas_status_check CHECK (status IN ('ativa', 'concluida', 'revogada')),
  CONSTRAINT shopee_aut_jornadas_apps_check CHECK (
    cardinality(apps) BETWEEN 1 AND 3 AND apps <@ ARRAY['marketing', 'erp', 'produto']::TEXT[]
  ),
  CONSTRAINT shopee_aut_jornadas_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_shopee_aut_jornadas_token
  ON shopee_autorizacao_jornadas (token_hash);

-- Concorrência entre jornadas: uma ativa por Conta+ambiente, garantida pelo banco.
CREATE UNIQUE INDEX IF NOT EXISTS uq_shopee_aut_jornadas_ativa_conta
  ON shopee_autorizacao_jornadas (cliente_conta_id, ambiente) WHERE status = 'ativa';

CREATE INDEX IF NOT EXISTS ix_shopee_aut_jornadas_conta
  ON shopee_autorizacao_jornadas (cliente_conta_id, criado_em DESC);

CREATE TABLE IF NOT EXISTS shopee_autorizacao_jornada_states (
  id                BIGSERIAL PRIMARY KEY,
  jornada_id        BIGINT NOT NULL REFERENCES shopee_autorizacao_jornadas(id) ON DELETE CASCADE,
  state_hash        TEXT NOT NULL,
  cliente_conta_id  INTEGER NOT NULL,
  ambiente          TEXT NOT NULL,
  app               TEXT NOT NULL,
  emitido_em        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expira_em         TIMESTAMPTZ NOT NULL,
  consumido_em      TIMESTAMPTZ,
  invalidado_em     TIMESTAMPTZ,
  resultado         TEXT,
  CONSTRAINT shopee_aut_states_ambiente_check CHECK (ambiente IN ('live')),
  CONSTRAINT shopee_aut_states_app_check CHECK (app IN ('marketing', 'erp', 'produto')),
  CONSTRAINT shopee_aut_states_hash_check CHECK (state_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_shopee_aut_states_hash
  ON shopee_autorizacao_jornada_states (state_hash);

-- No máximo UM state em aberto por jornada+app: emitir outro invalida o anterior.
CREATE UNIQUE INDEX IF NOT EXISTS uq_shopee_aut_states_aberto
  ON shopee_autorizacao_jornada_states (jornada_id, app)
  WHERE consumido_em IS NULL AND invalidado_em IS NULL;

-- FK guardada para cliente_contas (bancos de dev sem a fundação de Contas sobem igual).
DO $$
BEGIN
  IF to_regclass('cliente_contas') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shopee_aut_jornadas_cliente_conta_fk'
  ) THEN
    ALTER TABLE shopee_autorizacao_jornadas
      ADD CONSTRAINT shopee_aut_jornadas_cliente_conta_fk
      FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE CASCADE;
  END IF;
END $$;
