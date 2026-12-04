-- server/sql/migrations/20261203_central_vendas_live.sql
--
-- Camada LIVE da Central de Vendas (aditiva): pedidos recentes entre um
-- noturno e outro. NÃO é aplicada no boot (não está em schemaEnsure): só
-- manualmente, depois da autorização do piloto. Sem as tabelas, o código da
-- LIVE fica inerte (42P01 ⇒ "camada indisponível"), e a Central oficial
-- continua exatamente igual.
--
-- FKs só para clientes/cliente_contas (ON DELETE CASCADE): purge de cliente e
-- remoção de conta limpam a LIVE sozinhos. Nada aqui referencia os imports históricos por FK: a LIVE nunca prende,
-- trava ou apaga um import. `incorporado_import_id` é só a prova de que um
-- import publicado leu a mesma versão (ou mais nova) do pedido.
--
-- Rollback (sem dado que precise ser preservado — a LIVE é refeita pela API):
--   DROP TABLE central_vendas_live_fila, central_vendas_live_contas, central_vendas_live_pedidos;

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Uma linha por (conta, pedido), mutável. Guarda SÓ o que o motor produziu
-- para o pedido (pedido/itens/componentes, ~1–3 kB), nunca o JSON do ML.
CREATE TABLE IF NOT EXISTS central_vendas_live_pedidos (
  id BIGSERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
  cliente_conta_id INTEGER NOT NULL REFERENCES cliente_contas(id) ON DELETE CASCADE,
  marketplace TEXT NOT NULL DEFAULT 'meli',
  pedido_id TEXT NOT NULL,
  pack_id TEXT,
  shipment_id TEXT,
  data_pedido DATE,
  competencia CHAR(7) NOT NULL,
  -- order.last_updated do ML: ordena as versões (evento atrasado nunca sobrescreve um mais novo)
  ml_atualizado_em TIMESTAMPTZ,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT,
  faturamento NUMERIC(14,2),
  quantidade INTEGER,
  resultado NUMERIC(14,2),
  -- provisorio (calculado, sujeito a mudança) | incompleto (falta componente essencial)
  qualidade TEXT NOT NULL CHECK (qualidade IN ('provisorio', 'incompleto')),
  motor JSONB NOT NULL,
  base_custos JSONB,
  digest TEXT NOT NULL,
  origem TEXT NOT NULL CHECK (origem IN ('webhook', 'incremental')),
  incorporado_import_id BIGINT,
  incorporado_em TIMESTAMPTZ,
  CONSTRAINT central_vendas_live_pedidos_conta_pedido_key UNIQUE (cliente_conta_id, pedido_id)
);
CREATE INDEX IF NOT EXISTS central_vendas_live_pedidos_conta_data_idx
  ON central_vendas_live_pedidos (cliente_conta_id, data_pedido);
CREATE INDEX IF NOT EXISTS central_vendas_live_pedidos_pendentes_idx
  ON central_vendas_live_pedidos (cliente_conta_id, competencia) WHERE incorporado_import_id IS NULL;

-- Fila de pedidos avisados (webhook orders_v2). Persistente: sobrevive a
-- reinício/deploy. Aviso repetido só incrementa `versao` (deduplicação); um
-- aviso que chega DURANTE o processamento muda a versão e mantém a linha.
CREATE TABLE IF NOT EXISTS central_vendas_live_fila (
  cliente_conta_id INTEGER NOT NULL REFERENCES cliente_contas(id) ON DELETE CASCADE,
  pedido_id TEXT NOT NULL,
  recebido_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  versao INTEGER NOT NULL DEFAULT 1,
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ultimo_erro TEXT,
  PRIMARY KEY (cliente_conta_id, pedido_id)
);
CREATE INDEX IF NOT EXISTS central_vendas_live_fila_proxima_idx
  ON central_vendas_live_fila (cliente_conta_id, proxima_em);

-- Estado por conta: marca d'água do incremental, ritmo adaptativo e lease.
CREATE TABLE IF NOT EXISTS central_vendas_live_contas (
  cliente_conta_id INTEGER PRIMARY KEY REFERENCES cliente_contas(id) ON DELETE CASCADE,
  marca_dagua TIMESTAMPTZ,
  proxima_varredura_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  intervalo_s INTEGER NOT NULL DEFAULT 900,
  ultima_varredura_em TIMESTAMPTZ,
  ultimo_aviso_em TIMESTAMPTZ,
  falhas_seguidas INTEGER NOT NULL DEFAULT 0,
  ultimo_erro TEXT,
  cobertura_incompleta BOOLEAN NOT NULL DEFAULT FALSE,
  lease_ate TIMESTAMPTZ,
  estat JSONB
);

COMMIT;
