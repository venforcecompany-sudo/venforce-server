-- server/sql/migrations/20261211_shopee_fechamento_api_persistencia.sql
-- Fechamento Shopee via API no Financeiro V3: o que foi EXTRAÍDO e o que foi
-- CALCULADO ficam gravados, para reabrir, mudar Ads/despesas, baixar o Excel e
-- recalcular com a base atualizada SEM consultar a Shopee de novo.
--
-- Só tabelas NOVAS (aditivo). Nenhuma tabela existente é alterada. O
-- fechamento salvo continua sendo uma linha de entregas_cliente (histórico,
-- duplicidade, substituir, publicação): o payload dela só APONTA para o
-- cálculo (metadados.shopeeApi.calculoId) — snapshot cru e base congelada
-- nunca vão para o payload_json, que é servido no link público.
--
-- Chaveadas só pela Conta (sem cliente_id): a Conta sobrevive à unificação de
-- clientes com o mesmo id, como shopee_grants. O cliente vem da Conta.
--
-- Imutáveis: trigger recusa UPDATE. Reprocessar cria uma linha nova; o
-- histórico do que foi extraído/calculado nunca é reescrito.
--
-- Aplicada na PRIMEIRA utilização (schemaEnsure.ensureShopeeFechamentoApiSchema),
-- não no boot; serializada por advisory lock.
-- Rollback: DROP TABLE shopee_fechamento_calculos, shopee_fechamento_extracoes;
-- DROP FUNCTION shopee_fechamento_imutavel(). Entregas que apontam para um
-- cálculo continuam abrindo pelo summary/detailedRows gravados nelas.

CREATE TABLE IF NOT EXISTS shopee_fechamento_extracoes (
  id                  BIGSERIAL PRIMARY KEY,
  cliente_conta_id    INTEGER NOT NULL,
  competencia         TEXT NOT NULL,
  app                 TEXT NOT NULL,
  shop_id             TEXT,
  formato             TEXT NOT NULL,
  extraido_em         TIMESTAMPTZ NOT NULL,
  integral            BOOLEAN NOT NULL,
  pedidos_total       INTEGER NOT NULL,
  pedidos_com_financeiro INTEGER NOT NULL,
  snapshot_gz         BYTEA NOT NULL,
  snapshot_sha256     TEXT NOT NULL,
  snapshot_bytes      INTEGER NOT NULL,
  criado_por          INTEGER,
  criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sfe_competencia_check CHECK (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT sfe_app_check CHECK (app = 'erp'),
  CONSTRAINT sfe_sha_check CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS idx_sfe_conta_competencia
  ON shopee_fechamento_extracoes (cliente_conta_id, competencia, criado_em DESC, id DESC);

CREATE TABLE IF NOT EXISTS shopee_fechamento_calculos (
  id                  BIGSERIAL PRIMARY KEY,
  extracao_id         BIGINT NOT NULL REFERENCES shopee_fechamento_extracoes(id), -- NO ACTION: checado no fim do statement (cascata da Conta resolve as duas)
  cliente_conta_id    INTEGER NOT NULL,
  competencia         TEXT NOT NULL,
  versao_calculo      TEXT NOT NULL,
  base_id             INTEGER,
  base_slug           TEXT,
  base_nome           TEXT,
  custos_gz           BYTEA,
  custos_sha256       TEXT,
  ajustes_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
  resumo_json         JSONB NOT NULL,
  resultado_sha256    TEXT NOT NULL,
  criado_por          INTEGER,
  criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sfc_competencia_check CHECK (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT sfc_sha_check CHECK (resultado_sha256 ~ '^[0-9a-f]{64}$'),
  -- base e custos andam juntos: ou o cálculo teve base (custos congelados), ou não teve nenhuma
  CONSTRAINT sfc_base_custos_check CHECK ((custos_gz IS NULL) = (custos_sha256 IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_sfc_conta_competencia
  ON shopee_fechamento_calculos (cliente_conta_id, competencia, criado_em DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sfc_extracao
  ON shopee_fechamento_calculos (extracao_id);

CREATE OR REPLACE FUNCTION shopee_fechamento_imutavel() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'shopee_fechamento: registro imutavel (%)', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sfe_imutavel ON shopee_fechamento_extracoes;
CREATE TRIGGER trg_sfe_imutavel BEFORE UPDATE ON shopee_fechamento_extracoes
  FOR EACH ROW EXECUTE FUNCTION shopee_fechamento_imutavel();
DROP TRIGGER IF EXISTS trg_sfc_imutavel ON shopee_fechamento_calculos;
CREATE TRIGGER trg_sfc_imutavel BEFORE UPDATE ON shopee_fechamento_calculos
  FOR EACH ROW EXECUTE FUNCTION shopee_fechamento_imutavel();

DO $$
BEGIN
  IF to_regclass('public.cliente_contas') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sfe_cliente_conta_fk'
  ) THEN
    ALTER TABLE shopee_fechamento_extracoes
      ADD CONSTRAINT sfe_cliente_conta_fk
      FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE CASCADE;
  END IF;
  IF to_regclass('public.cliente_contas') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sfc_cliente_conta_fk'
  ) THEN
    ALTER TABLE shopee_fechamento_calculos
      ADD CONSTRAINT sfc_cliente_conta_fk
      FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE CASCADE;
  END IF;
END $$;
