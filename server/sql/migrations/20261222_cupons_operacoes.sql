-- server/sql/migrations/20261222_cupons_operacoes.sql
-- Cupons (ML + Shopee) — trilha auditável de operações de escrita
-- (preparar → executar). Fonte única do DDL, lida pelo runner
-- schemaEnsure.ensureCuponsOperacoesSchema e aplicada no boot pelo
-- orquestrador (etapasDeBoot em server/index.js) e como proteção no
-- repositório (cuponsOperacoes.js).
--
-- Aditiva e idempotente: CREATE TABLE/INDEX IF NOT EXISTS, nenhuma tabela
-- existente é alterada. Serializada por pg_advisory_xact_lock no runner.
--
-- 1 linha = 1 intenção de escrita em cupom de UMA conta:
--   preparado  → simulação validada; fingerprint e expira_em (10 min) gravados
--   executando → claim atômico (claim_token); 1 por (conta, ação)
--   concluido  → marketplace confirmou; resultado_json (whitelist) preenchido
--   falhou     → recusa comprovada ANTES de enviar (ou marketplace recusou)
--   incerto    → pode ter sido aplicado; NUNCA reenvia (replay devolve 504)
--   expirado   → preparo venceu antes do execute
--   divergente → estado ao vivo mudou desde o preparo; nada foi enviado
--
-- NUNCA guardar access_token/refresh_token/corpo cru do marketplace:
-- resultado_json é whitelist (cupom canônico, cupomId, avisos ou erro seguro).

CREATE TABLE IF NOT EXISTS cupons_operacoes (
  id BIGSERIAL PRIMARY KEY,

  user_id BIGINT NOT NULL,
  user_email TEXT,
  cliente_id BIGINT NOT NULL,
  cliente_conta_id BIGINT NOT NULL,
  marketplace TEXT NOT NULL,
  acao TEXT NOT NULL,

  -- Cupom alvo (null em criar; id do cupom em editar/encerrar/excluir).
  alvo_id TEXT,

  -- Entrada canônica validada pelo adaptador (whitelist) e recorte estável
  -- do cupom visto no preparo (null em criar; nunca inclui saldo/usos).
  entrada_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  estado_visto_json JSONB,

  -- sha256 do JSON canônico {user_id, cliente_conta_id, marketplace, acao,
  -- alvo_id, entrada, estado_visto}.
  fingerprint TEXT NOT NULL,

  -- Chave de idempotência do executar (única por usuário).
  idempotency_key TEXT,
  claim_token TEXT,

  status TEXT NOT NULL DEFAULT 'preparado',
  expira_em TIMESTAMPTZ NOT NULL,
  resultado_json JSONB,
  erro_codigo TEXT,

  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT ck_cupons_operacoes_marketplace CHECK (marketplace IN ('meli', 'shopee')),
  CONSTRAINT ck_cupons_operacoes_acao CHECK (acao IN ('criar', 'editar', 'encerrar', 'excluir')),
  CONSTRAINT ck_cupons_operacoes_status CHECK (status IN
    ('preparado', 'executando', 'concluido', 'falhou', 'incerto', 'expirado', 'divergente'))
);

-- Replay da mesma chave devolve o mesmo resultado: uma chave por usuário,
-- só quando usada (preparado ainda não tem chave).
CREATE UNIQUE INDEX IF NOT EXISTS uq_cupons_operacoes_idempotency
  ON cupons_operacoes (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Exclusão mútua: no máximo UMA execução em curso por (conta, ação).
-- A 2ª transição preparado→executando viola este índice (23505).
CREATE UNIQUE INDEX IF NOT EXISTS uq_cupons_operacoes_em_voo
  ON cupons_operacoes (cliente_conta_id, acao)
  WHERE status = 'executando';

-- "Criados pela VenForce": acao='criar', status='concluido', alvo_id da conta.
CREATE INDEX IF NOT EXISTS idx_cupons_operacoes_venforce
  ON cupons_operacoes (cliente_conta_id, acao, status, alvo_id);
