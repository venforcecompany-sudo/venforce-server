// Leitura agregada da Central de Integrações. Só SELECT, sem DDL (as funções
// ensure*Schema dos outros módulos não são chamadas aqui), e NUNCA seleciona
// token, hash de link ou state: do refresh token só sai se ele existe.
//
// O recorte por carteira entra no próprio SQL (`clienteIds`); null = admin.
const { currentGrantSql } = require("../mlGrantIdentity");

const ACOES = Object.freeze({
  conflito: "shopee.autorizacao.conflito",
  correcao: "shopee.vinculo.corrigir",
  mlConectar: "admin.ml.conectar",
  mlDesconectar: "admin.ml.desconectar",
  gerar: "integracoes.autorizacao.gerar",
  revogar: "integracoes.autorizacao.revogar",
  solicitar: "integracoes.autorizacao.solicitar",
  renovar: "integracoes.acesso.renovar",
  confirmar: "integracoes.identidade.confirmar",
});

// Colunas TIMESTAMP sem fuso são gravadas em UTC (servidor e banco em UTC).
const utc = (coluna) => `(${coluna} AT TIME ZONE 'UTC')`;

const SQL_CONTAS = `/* integracoesCentral:CONTAS */
SELECT cc.id, cc.nome, cc.marketplace, cc.external_account_id, cc.metadata_json->>'nickname' AS nickname, ${utc("cc.created_at")} AS criada_em,
       c.id AS cliente_id, c.nome AS cliente_nome, c.slug AS cliente_slug,
       sq.id AS squad_id, sq.nome AS squad_nome, resp.id AS gestor_id, resp.nome AS gestor_nome, resp.funcao AS gestor_funcao,
       sg.grants AS shopee_grants, to_jsonb(ml) AS ml_grant, to_jsonb(jo) AS jornada, prova.em AS loja_esperada_em, st.conflitos AS conflitos_jornada
  FROM cliente_contas cc
  JOIN clientes c ON c.id = cc.cliente_id AND c.ativo = true
  LEFT JOIN cliente_squad_history csh ON csh.cliente_id = c.id AND csh.fim_em IS NULL
  LEFT JOIN squads sq ON sq.id = csh.squad_id
  LEFT JOIN LATERAL (
    SELECT u.id, u.nome, x.funcao FROM (
      SELECT r.user_id, 'gestor' AS funcao, 0 AS ordem FROM cliente_responsaveis r WHERE r.cliente_id = c.id AND r.ativo = true AND r.papel = 'gestor'
      UNION ALL
      SELECT sm.user_id, sm.funcao, CASE sm.funcao WHEN 'gestor' THEN 1 ELSE 2 END FROM squad_members sm
       WHERE sm.squad_id = csh.squad_id AND sm.ativo = true AND sm.funcao IN ('gestor', 'coordenador')
    ) x JOIN users u ON u.id = x.user_id AND u.ativo = true
    ORDER BY x.ordem, u.id LIMIT 1
  ) resp ON true
  LEFT JOIN LATERAL (
    SELECT json_agg(json_build_object('id', g.id, 'app', g.app, 'status', g.status, 'lojaId', g.shop_id::text,
             'autorizadoEm', g.authorized_at, 'criadoEm', g.created_at, 'ultimoRefreshEm', g.last_refresh_at, 'ultimaTentativaEm', g.last_refresh_attempt_at,
             'expiraEm', g.access_token_expires_at, 'refreshTokenPresente', COALESCE(g.refresh_token_enc, '') <> '', 'ultimoErroRefresh', g.last_refresh_error)) AS grants
      FROM shopee_grants g WHERE g.cliente_conta_id = cc.id AND g.ambiente = 'live'
  ) sg ON cc.marketplace = 'shopee'
  LEFT JOIN LATERAL (
    SELECT t.id, lower(COALESCE(NULLIF(t.token_status, ''), 'valid')) AS status, t.ml_user_id::text AS "lojaId", ${utc("t.created_at")} AS "criadoEm", ${utc("t.updated_at")} AS "atualizadoEm",
           ${utc("t.expires_at")} AS "expiraEm", (COALESCE(t.access_token, '') <> '' AND COALESCE(t.refresh_token, '') <> '') AS "refreshTokenPresente",
           t.last_refresh_error AS "ultimoErroRefresh", ${utc("t.last_refresh_error_at")} AS "ultimaTentativaEm", COALESCE(t.refresh_failures, 0) AS "falhasRefresh",
           ${utc("t.next_refresh_attempt_at")} AS "proximaTentativaEm", COALESCE(t.is_primary, false) AS principal
      FROM ml_tokens t WHERE t.cliente_conta_id = cc.id AND ${currentGrantSql("t")}
     ORDER BY t.is_primary DESC NULLS LAST, t.updated_at DESC NULLS LAST, t.id DESC LIMIT 1
  ) ml ON cc.marketplace = 'meli'
  LEFT JOIN LATERAL (
    SELECT j.id, j.status, j.apps, j.shop_id_esperado::text AS "shopIdEsperado", j.criado_em AS "criadoEm", j.expira_em AS "expiraEm",
           j.ultimo_acesso_em AS "ultimoAcessoEm", j.concluido_em AS "concluidoEm", j.revogado_em AS "revogadoEm", j.motivo_revogacao AS "motivoRevogacao"
      FROM shopee_autorizacao_jornadas j WHERE j.cliente_conta_id = cc.id AND j.ambiente = 'live' ORDER BY j.criado_em DESC, j.id DESC LIMIT 1
  ) jo ON cc.marketplace = 'shopee'
  -- Prova independente: a loja foi informada ANTES de existir qualquer acesso na
  -- conta (loja_confirmada_em nulo = a jornada já nasceu com loja esperada) e a
  -- autorização veio dessa mesma loja. Jornada sem loja esperada fixa a primeira
  -- que chegar, e por isso não prova nada.
  LEFT JOIN LATERAL (
    SELECT min(s.consumido_em) AS em
      FROM shopee_autorizacao_jornadas j JOIN shopee_autorizacao_jornada_states s ON s.jornada_id = j.id AND s.resultado = 'GRANT_SALVO'
     WHERE j.cliente_conta_id = cc.id AND j.ambiente = 'live' AND j.loja_confirmada_em IS NULL AND j.shop_id_esperado::text = cc.external_account_id
       AND NOT EXISTS (SELECT 1 FROM shopee_grants g WHERE g.cliente_conta_id = cc.id AND g.created_at < j.criado_em)
  ) prova ON cc.marketplace = 'shopee'
  LEFT JOIN LATERAL (
    SELECT json_agg(json_build_object('em', s.consumido_em, 'app', s.app, 'tipo', s.resultado, 'jornadaId', s.jornada_id, 'shopIdEsperado', j.shop_id_esperado::text) ORDER BY s.consumido_em DESC) AS conflitos
      FROM shopee_autorizacao_jornada_states s JOIN shopee_autorizacao_jornadas j ON j.id = s.jornada_id
     WHERE s.cliente_conta_id = cc.id AND s.resultado IN ('LOJA_EM_OUTRA_CONTA', 'LOJA_DIVERGENTE')
  ) st ON cc.marketplace = 'shopee'
 WHERE cc.ativo = true AND cc.marketplace IN ('shopee', 'meli')
   AND ($1::int[] IS NULL OR cc.cliente_id = ANY($1::int[]))
   AND ($2::int IS NULL OR cc.id = $2::int)
 ORDER BY c.nome, cc.marketplace, cc.nome, cc.id`;

// Auditoria ligada às contas do recorte. As ações são poucas e indexadas
// (idx_activity_logs_acao); o vínculo com a conta fica dentro de `detalhes`.
const SQL_LOGS = `/* integracoesCentral:LOGS */
SELECT l.id, l.acao, l.status, l.user_nome, l.detalhes, ${utc("l.created_at")} AS em
  FROM activity_logs l
 WHERE l.acao = ANY($1::text[]) AND jsonb_typeof(l.detalhes) = 'object'
   AND (l.detalhes->>'conta_destino' = ANY($2::text[]) OR l.detalhes->>'conta_origem' = ANY($2::text[])
     OR l.detalhes->>'cliente_conta_id' = ANY($2::text[])
     OR (l.detalhes->>'cliente_conta_id' IS NULL AND l.detalhes->>'ml_user_id' = ANY($3::text[])))
 ORDER BY l.id DESC`;

// Clientes em que a pessoa responde pela carteira: gestora do cliente
// (cliente_responsaveis) ou gestora/coordenadora do Squad vigente. É a mesma
// régua do "Responsável" da lista. Outros membros do Squad veem, mas só pedem.
const SQL_CLIENTES_GERIDOS = `/* integracoesCentral:CLIENTES_GERIDOS */
SELECT c.id FROM clientes c
 WHERE c.ativo = true AND (
   EXISTS (SELECT 1 FROM cliente_responsaveis r
            WHERE r.cliente_id = c.id AND r.user_id = $1 AND r.ativo = true AND r.papel = 'gestor')
   OR EXISTS (SELECT 1 FROM cliente_squad_history csh
                JOIN squads s ON s.id = csh.squad_id AND s.ativo = true
                JOIN squad_members sm ON sm.squad_id = csh.squad_id AND sm.user_id = $1 AND sm.ativo = true
                 AND sm.funcao IN ('gestor', 'coordenador')
               WHERE csh.cliente_id = c.id AND csh.fim_em IS NULL))`;

const SQL_JORNADAS = `/* integracoesCentral:JORNADAS */
SELECT j.cliente_conta_id AS conta, j.id, j.status, j.apps, j.criado_em, j.expira_em, j.concluido_em, j.revogado_em, j.motivo_revogacao,
       u.nome AS criado_por, r.nome AS revogado_por
  FROM shopee_autorizacao_jornadas j LEFT JOIN users u ON u.id = j.criado_por LEFT JOIN users r ON r.id = j.revogado_por
 WHERE j.cliente_conta_id = ANY($1::int[]) AND j.ambiente = 'live' ORDER BY j.id DESC LIMIT $2`;

const SQL_ETAPAS = `/* integracoesCentral:ETAPAS */
SELECT s.cliente_conta_id AS conta, s.jornada_id, s.app, s.resultado, s.consumido_em
  FROM shopee_autorizacao_jornada_states s
 WHERE s.cliente_conta_id = ANY($1::int[]) AND s.consumido_em IS NOT NULL AND s.resultado IN ('GRANT_SALVO', 'LOJA_EM_OUTRA_CONTA', 'LOJA_DIVERGENTE')
 ORDER BY s.id DESC LIMIT $2`;

function criarRepositorio({ db }) {
  return {
    // Uma conexão, em sequência: a tela não pode ocupar várias do pool.
    async lerContas({ clienteIds = null, contaId = null }) {
      const { rows } = await db.query(SQL_CONTAS, [clienteIds, contaId]);
      const logs = rows.length ? await this.lerLogs(rows, [ACOES.conflito, ACOES.correcao, ACOES.mlConectar, ACOES.solicitar, ACOES.confirmar]) : [];
      return { linhas: rows, logs };
    },
    async lerLogs(linhas, acoes = Object.values(ACOES)) {
      const ids = linhas.map((l) => String(l.id));
      const lojasMl = linhas.filter((l) => l.marketplace === "meli" && l.external_account_id).map((l) => String(l.external_account_id));
      return (await db.query(SQL_LOGS, [acoes, ids, lojasMl])).rows;
    },
    async clientesGeridos(userId) {
      if (!Number.isInteger(Number(userId))) return [];
      return (await db.query(SQL_CLIENTES_GERIDOS, [Number(userId)])).rows.map((r) => Number(r.id));
    },
    async lerJornadas(ids, limite) {
      const jornadas = (await db.query(SQL_JORNADAS, [ids, limite])).rows;
      const etapas = (await db.query(SQL_ETAPAS, [ids, limite])).rows;
      return { jornadas, etapas };
    },
    // Auditoria com ator, conta e resultado. Propaga a falha: confirmação de
    // loja e solicitação só existem se este registro existir.
    async registrar({ user, acao, contaId, detalhes = {}, ip = null, status = "sucesso" }) {
      await db.query("INSERT INTO activity_logs (user_id, user_email, user_nome, acao, detalhes, ip, status) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)",
        [user?.id ?? null, user?.email ?? null, user?.nome ?? null, acao, JSON.stringify({ cliente_conta_id: contaId, ...detalhes }), ip, status]);
    },
  };
}

module.exports = { ACOES, criarRepositorio };
