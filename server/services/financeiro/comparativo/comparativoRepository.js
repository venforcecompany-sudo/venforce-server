// server/services/financeiro/comparativo/comparativoRepository.js
//
// Leituras do comparativo (nenhuma escrita, nenhum DDL). 3 SELECTs para não
// carregar payload_json gigante:
//   1. índice das entregas do cliente (desta conta + legados sem conta) no tipo
//      fechamento_mensal;
//   2. summary/metadados/linhas completas só das entregas escolhidas, travadas
//      por id, cliente e conta;
//   3. detailedRows só dos DOIS meses comparados, mesmas travas.

const pool = require("../../../config/database");

const MARKETPLACE_PAYLOAD_SQL = `COALESCE(NULLIF(payload_json->>'marketplace',''), NULLIF(payload_json->'metadados'->>'marketplace',''), NULLIF(payload_json->'summary'->>'marketplace',''))`;

async function listarIndice({ clienteId, clienteContaId }, db = pool) {
  const r = await db.query(
    `SELECT id, cliente_conta_id, periodo, status, publicado, token_publico IS NOT NULL AS teve_link, created_at, published_at,
            ${MARKETPLACE_PAYLOAD_SQL} AS marketplace_payload
       FROM entregas_cliente
      WHERE tipo = 'fechamento_mensal'
        AND cliente_id = $1
        AND (cliente_conta_id = $2 OR cliente_conta_id IS NULL)`,
    [clienteId, clienteContaId]
  );
  return r?.rows || [];
}

async function carregarEscolhidos({ ids, clienteId, clienteContaId }, db = pool) {
  if (!Array.isArray(ids) || !ids.length) return [];
  const r = await db.query(
    `SELECT id, payload_json->'summary' AS summary, payload_json->'metadados' AS metadados,
            (payload_json->'detailedRowsCompletas') = 'true'::jsonb AS linhas_completas
       FROM entregas_cliente
      WHERE id = ANY($1::int[])
        AND cliente_id = $2
        AND cliente_conta_id = $3`,
    [ids, clienteId, clienteContaId]
  );
  return r?.rows || [];
}

async function carregarLinhas({ ids, clienteId, clienteContaId }, db = pool) {
  if (!Array.isArray(ids) || !ids.length) return [];
  const r = await db.query(
    `SELECT id, payload_json->'detailedRows' AS linhas
       FROM entregas_cliente
      WHERE id = ANY($1::int[])
        AND cliente_id = $2
        AND cliente_conta_id = $3`,
    [ids, clienteId, clienteContaId]
  );
  return r?.rows || [];
}

// Competência mais recente com fechamento PRÓPRIO da conta (usado pelo chat):
// a competência é texto livre, então a escolha do maior AAAA-MM é feita aqui,
// não em ORDER BY.
async function listarPeriodosDaConta({ clienteId, clienteContaId }, db = pool) {
  const r = await db.query(
    `SELECT periodo,
            ${MARKETPLACE_PAYLOAD_SQL} AS marketplace_payload
       FROM entregas_cliente
      WHERE tipo = 'fechamento_mensal'
        AND cliente_id = $1
        AND cliente_conta_id = $2`,
    [clienteId, clienteContaId]
  );
  return r?.rows || [];
}

module.exports = {
  listarIndice,
  carregarEscolhidos,
  carregarLinhas,
  listarPeriodosDaConta,
};
