-- server/sql/migrations/20261208_shopee_flash_sale_recorrencia.sql
-- Recorrência diária de ofertas relâmpago Shopee.
--
-- Só tabelas NOVAS (aditivo). Nenhuma tabela existente é alterada. Aplicada no
-- boot por schemaEnsure.ensureShopeeFlashSaleRecorrenciaSchema, serializada por
-- advisory lock e marcador de versão (schemaVersionado).
--
-- Invariantes de segurança:
--   - uma recorrência por conta (cliente_conta_id) e uma por loja (shop_id);
--   - no máximo UMA tentativa de execução por recorrência/dia_execucao;
--   - no máximo UMA execução "viva" (pendente/criando/criada/parcial/sem_itens/
--     itens_pendentes/incerta/reconciliada) por loja/dia;
--   - nenhum token/partner key é gravado aqui (ficam só em shopee_grants).
-- Rollback: DROP TABLE das quatro tabelas (nenhuma tabela existente muda).

CREATE TABLE IF NOT EXISTS shopee_flash_sale_recorrencias (
  id                  BIGSERIAL PRIMARY KEY,
  cliente_id          INTEGER NOT NULL,
  cliente_conta_id    INTEGER NOT NULL,
  shop_id             BIGINT NOT NULL,
  base_flash_sale_id  BIGINT NOT NULL,
  base_timeslot_id    BIGINT,
  base_start_time     BIGINT,
  base_end_time       BIGINT,
  regra_modo          TEXT NOT NULL,
  regra_valor         INTEGER NOT NULL,
  excecoes_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
  snapshot_id         BIGINT,
  ativa               BOOLEAN NOT NULL DEFAULT FALSE,
  criado_por          INTEGER,
  atualizado_por      INTEGER,
  criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shopee_flash_sale_recorrencias_modo_check
    CHECK (regra_modo IN ('pct', 'fixo')),
  CONSTRAINT shopee_flash_sale_recorrencias_valor_check
    CHECK ((regra_modo = 'pct' AND regra_valor BETWEEN 1 AND 100)
        OR (regra_modo = 'fixo' AND regra_valor BETWEEN 1 AND 9999))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_conta
  ON shopee_flash_sale_recorrencias (cliente_conta_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_shop
  ON shopee_flash_sale_recorrencias (shop_id);
CREATE INDEX IF NOT EXISTS idx_sfsr_cliente
  ON shopee_flash_sale_recorrencias (cliente_id);

DO $$
BEGIN
  IF to_regclass('public.cliente_contas') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sfsr_cliente_conta_fk'
  ) THEN
    ALTER TABLE shopee_flash_sale_recorrencias
      ADD CONSTRAINT sfsr_cliente_conta_fk
      FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE CASCADE;
  END IF;
  IF to_regclass('public.clientes') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sfsr_cliente_fk'
  ) THEN
    ALTER TABLE shopee_flash_sale_recorrencias
      ADD CONSTRAINT sfsr_cliente_fk
      FOREIGN KEY (cliente_id) REFERENCES clientes(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS shopee_flash_sale_recorrencia_snapshots (
  id                  BIGSERIAL PRIMARY KEY,
  recorrencia_id      BIGINT NOT NULL REFERENCES shopee_flash_sale_recorrencias(id) ON DELETE CASCADE,
  versao              INTEGER NOT NULL,
  base_flash_sale_id  BIGINT NOT NULL,
  fingerprint         TEXT NOT NULL,
  itens_json          JSONB NOT NULL,
  criterios_json      JSONB NOT NULL DEFAULT '{}'::jsonb,
  criado_por          INTEGER,
  criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sfsr_snapshot_versao_check CHECK (versao >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_snapshot_versao
  ON shopee_flash_sale_recorrencia_snapshots (recorrencia_id, versao);
CREATE INDEX IF NOT EXISTS idx_sfsr_snapshot_fingerprint
  ON shopee_flash_sale_recorrencia_snapshots (recorrencia_id, fingerprint);

CREATE TABLE IF NOT EXISTS shopee_flash_sale_recorrencia_execucoes (
  id                    BIGSERIAL PRIMARY KEY,
  recorrencia_id        BIGINT NOT NULL REFERENCES shopee_flash_sale_recorrencias(id) ON DELETE CASCADE,
  cliente_id            INTEGER NOT NULL,
  cliente_conta_id      INTEGER NOT NULL,
  shop_id               BIGINT NOT NULL,
  snapshot_id           BIGINT,
  dia                   DATE,
  dia_execucao          DATE NOT NULL,
  status                TEXT NOT NULL,
  timeslot_id           BIGINT,
  janela_inicio         TIMESTAMPTZ,
  janela_fim            TIMESTAMPTZ,
  flash_sale_id         BIGINT,
  shopee_request_id     TEXT,
  itens_json            JSONB,
  itens_anuncios        INTEGER NOT NULL DEFAULT 0,
  itens_variacoes       INTEGER NOT NULL DEFAULT 0,
  itens_unidades        INTEGER NOT NULL DEFAULT 0,
  itens_ignorados       INTEGER NOT NULL DEFAULT 0,
  ofertas_antes_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
  erro_codigo           TEXT,
  erro_detalhe_json     JSONB,
  tentativas            INTEGER NOT NULL DEFAULT 1,
  tentativas_itens      INTEGER NOT NULL DEFAULT 0,
  reconciliando_desde   TIMESTAMPTZ,
  criado_em             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finalizado_em         TIMESTAMPTZ,
  CONSTRAINT sfsr_exec_status_check CHECK (status IN (
    'pendente', 'criando', 'criada', 'parcial', 'sem_itens',
    'itens_pendentes', 'incerta', 'reconciliada', 'falhou', 'pulada'
  ))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_exec_run_day
  ON shopee_flash_sale_recorrencia_execucoes (recorrencia_id, dia_execucao);

-- Só status que podem ter (ou estar criando) uma oferta real bloqueiam o dia.
-- 'falhou' e 'pulada' ficam fora para permitir nova tentativa em outro dia de
-- execução; 'pulada' nunca contém oferta.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sfsr_exec_shop_day
  ON shopee_flash_sale_recorrencia_execucoes (shop_id, dia)
  WHERE dia IS NOT NULL
    AND status IN ('pendente', 'criando', 'criada', 'parcial', 'sem_itens',
                   'itens_pendentes', 'incerta', 'reconciliada');

CREATE INDEX IF NOT EXISTS idx_sfsr_exec_conta_data
  ON shopee_flash_sale_recorrencia_execucoes (cliente_conta_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_sfsr_exec_status
  ON shopee_flash_sale_recorrencia_execucoes (status, atualizado_em);

CREATE TABLE IF NOT EXISTS shopee_flash_sale_recorrencia_eventos (
  id                BIGSERIAL PRIMARY KEY,
  recorrencia_id    BIGINT NOT NULL REFERENCES shopee_flash_sale_recorrencias(id) ON DELETE CASCADE,
  cliente_conta_id  INTEGER NOT NULL,
  tipo              TEXT NOT NULL,
  detalhe_json      JSONB NOT NULL DEFAULT '{}'::jsonb,
  user_id           INTEGER,
  criado_em         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sfsr_evento_conta_data
  ON shopee_flash_sale_recorrencia_eventos (cliente_conta_id, criado_em DESC);
