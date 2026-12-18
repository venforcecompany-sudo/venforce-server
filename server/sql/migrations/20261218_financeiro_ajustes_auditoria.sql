-- server/sql/migrations/20261218_financeiro_ajustes_auditoria.sql
-- Financeiro V3: versões ajustadas, conferências, contestações e auditoria.
-- Cinco tabelas NOVAS. Nenhuma tabela, linha ou link existente é alterado.
--
-- 1) shopee_fechamento_ajustadas — cenário ou versão ajustada = cálculo salvo
--    (imutável) + operações tipadas. Guarda só a DIFERENÇA; o resultado
--    congelado (resumo + produtos) garante a leitura histórica se o motor
--    mudar. Imutável: alteração posterior é versão nova.
-- 2) financeiro_auditoria_eventos — somente inclusão, gravada na MESMA
--    transação da ação. Sem FK de propósito: sobrevive ao que descreve.
-- 3) financeiro_conferencias — "Conferir cálculo" salvo (imutável).
-- 4) financeiro_contestacoes + financeiro_contestacao_mensagens.
--
-- Aplicada na primeira gravação (schemaEnsure.ensureFinanceiroAjustesSchema),
-- serializada por advisory lock, DEPOIS de 20261211.
-- Rollback: DROP TABLE financeiro_contestacao_mensagens, financeiro_contestacoes,
-- financeiro_conferencias, financeiro_auditoria_eventos,
-- shopee_fechamento_ajustadas; DROP FUNCTION financeiro_registro_imutavel(),
-- shopee_ajustada_imutavel().

CREATE TABLE IF NOT EXISTS shopee_fechamento_ajustadas (
  id                   BIGSERIAL PRIMARY KEY,
  tipo                 TEXT NOT NULL,
  calculo_id           BIGINT NOT NULL REFERENCES shopee_fechamento_calculos(id) ON DELETE CASCADE,
  versao_anterior_id   BIGINT REFERENCES shopee_fechamento_ajustadas(id) ON DELETE SET NULL,
  cliente_conta_id     INTEGER NOT NULL,
  competencia          TEXT NOT NULL,
  nome                 TEXT NOT NULL,
  justificativa        TEXT,
  metodologia          TEXT NOT NULL,
  versao_ajustes       TEXT NOT NULL,
  visao_financeira     TEXT NOT NULL DEFAULT 'concluidas',
  operacoes_gz         BYTEA NOT NULL,
  operacoes_sha256     TEXT NOT NULL,
  operacoes_total      INTEGER NOT NULL,
  resumo_json          JSONB NOT NULL,
  resultado_gz         BYTEA NOT NULL,
  resultado_gz_sha256  TEXT NOT NULL,
  resultado_sha256     TEXT NOT NULL,
  chave_idempotencia   TEXT NOT NULL,
  criado_por           INTEGER,
  criado_em            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  arquivado_por        INTEGER,
  arquivado_em         TIMESTAMPTZ,
  CONSTRAINT sfaj_tipo_check CHECK (tipo IN ('cenario', 'ajustada')),
  CONSTRAINT sfaj_visao_check CHECK (visao_financeira IN ('concluidas', 'vendas_validas')),
  CONSTRAINT sfaj_competencia_check CHECK (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT sfaj_nome_check CHECK (char_length(btrim(nome)) BETWEEN 1 AND 120),
  CONSTRAINT sfaj_justificativa_check CHECK (tipo = 'cenario' OR char_length(btrim(COALESCE(justificativa, ''))) >= 5),
  CONSTRAINT sfaj_sha_check CHECK (resultado_sha256 ~ '^[0-9a-f]{64}$' AND operacoes_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT sfaj_idempotencia_uniq UNIQUE (cliente_conta_id, chave_idempotencia)
);
CREATE INDEX IF NOT EXISTS idx_sfaj_conta_competencia ON shopee_fechamento_ajustadas (cliente_conta_id, competencia, criado_em DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sfaj_calculo ON shopee_fechamento_ajustadas (calculo_id);
CREATE INDEX IF NOT EXISTS idx_sfaj_anterior ON shopee_fechamento_ajustadas (versao_anterior_id) WHERE versao_anterior_id IS NOT NULL;

-- Só o arquivamento muda (e o SET NULL da própria FK).
CREATE OR REPLACE FUNCTION shopee_ajustada_imutavel() RETURNS trigger AS $$
BEGIN
  IF (to_jsonb(NEW) - 'arquivado_por' - 'arquivado_em' - 'versao_anterior_id') IS DISTINCT FROM (to_jsonb(OLD) - 'arquivado_por' - 'arquivado_em' - 'versao_anterior_id')
     OR (NEW.versao_anterior_id IS DISTINCT FROM OLD.versao_anterior_id AND NEW.versao_anterior_id IS NOT NULL) THEN
    RAISE EXCEPTION 'shopee_fechamento_ajustadas: versao imutavel; crie uma nova' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_sfaj_imutavel ON shopee_fechamento_ajustadas;
CREATE TRIGGER trg_sfaj_imutavel BEFORE UPDATE ON shopee_fechamento_ajustadas
  FOR EACH ROW EXECUTE FUNCTION shopee_ajustada_imutavel();

CREATE TABLE IF NOT EXISTS financeiro_auditoria_eventos (
  id                 BIGSERIAL PRIMARY KEY,
  lote               TEXT NOT NULL,
  acao               TEXT NOT NULL,
  cliente_conta_id   INTEGER,
  cliente_nome       TEXT,
  conta_nome         TEXT,
  marketplace        TEXT NOT NULL DEFAULT 'shopee',
  competencia        TEXT,
  documento_tipo     TEXT,
  documento_id       BIGINT,
  documento_nome     TEXT,
  versao_anterior    TEXT,
  versao_posterior   TEXT,
  componente         TEXT,
  componente_rotulo  TEXT,
  origem_valor       TEXT,
  operacao           TEXT,
  escopo_tipo        TEXT,
  escopo_resumo      TEXT,
  valor_original     NUMERIC(16,2),
  valor_anterior     NUMERIC(16,2),
  valor_novo         NUMERIC(16,2),
  pedidos_afetados   INTEGER,
  produtos_afetados  INTEGER,
  impacto_lc         NUMERIC(16,2),
  impacto_resultado  NUMERIC(16,2),
  impacto_mc         NUMERIC(12,8),
  justificativa      TEXT,
  detalhe_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
  autor_id           INTEGER,
  autor_nome         TEXT,
  autor_role         TEXT,
  criado_em          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fae_criado ON financeiro_auditoria_eventos (criado_em DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_fae_conta ON financeiro_auditoria_eventos (cliente_conta_id, competencia, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_fae_documento ON financeiro_auditoria_eventos (documento_tipo, documento_id);

CREATE OR REPLACE FUNCTION financeiro_registro_imutavel() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '%: registro imutavel', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_fae_imutavel ON financeiro_auditoria_eventos;
CREATE TRIGGER trg_fae_imutavel BEFORE UPDATE OR DELETE ON financeiro_auditoria_eventos
  FOR EACH ROW EXECUTE FUNCTION financeiro_registro_imutavel();

CREATE TABLE IF NOT EXISTS financeiro_conferencias (
  id                BIGSERIAL PRIMARY KEY,
  cliente_conta_id  INTEGER NOT NULL,
  competencia       TEXT NOT NULL,
  extracao_id       BIGINT,
  calculo_id        BIGINT,
  ajustada_id       BIGINT,
  alvo_tipo         TEXT NOT NULL,
  alvo_chave        TEXT NOT NULL,
  alvo_rotulo       TEXT,
  entrada_json      JSONB NOT NULL,
  resultado_json    JSONB NOT NULL,
  estado            TEXT NOT NULL,
  observacao        TEXT,
  criado_por        INTEGER,
  criado_em         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fconf_alvo_check CHECK (alvo_tipo IN ('pedido', 'produto')),
  CONSTRAINT fconf_competencia_check CHECK (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
CREATE INDEX IF NOT EXISTS idx_fconf_conta ON financeiro_conferencias (cliente_conta_id, competencia, criado_em DESC);
DROP TRIGGER IF EXISTS trg_fconf_imutavel ON financeiro_conferencias;
CREATE TRIGGER trg_fconf_imutavel BEFORE UPDATE ON financeiro_conferencias
  FOR EACH ROW EXECUTE FUNCTION financeiro_registro_imutavel();

CREATE TABLE IF NOT EXISTS financeiro_contestacoes (
  id                BIGSERIAL PRIMARY KEY,
  cliente_conta_id  INTEGER NOT NULL,
  competencia       TEXT NOT NULL,
  conferencia_id    BIGINT REFERENCES financeiro_conferencias(id) ON DELETE SET NULL,
  alvo_tipo         TEXT NOT NULL,
  alvo_chave        TEXT NOT NULL,
  alvo_rotulo       TEXT,
  titulo            TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'em_analise',
  revisao           INTEGER NOT NULL DEFAULT 1,
  criado_por        INTEGER,
  criado_em         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fcont_alvo_check CHECK (alvo_tipo IN ('pedido', 'produto', 'fechamento')),
  CONSTRAINT fcont_status_check CHECK (status IN ('em_analise', 'aguardando_informacao', 'divergencia_metodologia', 'registros_diferentes', 'erro_cadastro', 'erro_sistema', 'calculo_confirmado', 'resolvido'))
);
CREATE INDEX IF NOT EXISTS idx_fcont_conta ON financeiro_contestacoes (cliente_conta_id, competencia, atualizado_em DESC);
CREATE INDEX IF NOT EXISTS idx_fcont_status ON financeiro_contestacoes (status, atualizado_em DESC);

CREATE TABLE IF NOT EXISTS financeiro_contestacao_mensagens (
  id               BIGSERIAL PRIMARY KEY,
  contestacao_id   BIGINT NOT NULL REFERENCES financeiro_contestacoes(id) ON DELETE CASCADE,
  texto            TEXT NOT NULL,
  status_novo      TEXT,
  autor_id         INTEGER,
  autor_role       TEXT,
  criado_em        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fcmsg_texto_check CHECK (char_length(btrim(texto)) BETWEEN 1 AND 2000)
);
CREATE INDEX IF NOT EXISTS idx_fcmsg_contestacao ON financeiro_contestacao_mensagens (contestacao_id, id);

DO $$
DECLARE t TEXT;
BEGIN
  IF to_regclass('public.cliente_contas') IS NOT NULL THEN
    FOREACH t IN ARRAY ARRAY['shopee_fechamento_ajustadas', 'financeiro_conferencias', 'financeiro_contestacoes'] LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_conta_fk') THEN
        EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (cliente_conta_id) REFERENCES cliente_contas(id) ON DELETE CASCADE', t, t || '_conta_fk');
      END IF;
    END LOOP;
  END IF;
END $$;
