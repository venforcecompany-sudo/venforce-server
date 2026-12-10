// Persistência da recorrência diária Shopee (server/sql/migrations/
// 20261208_shopee_flash_sale_recorrencia.sql).
//
// - Nunca guarda token/partner key: só ids, regra, snapshot de itens/preços da
//   oferta-base e o estado das execuções.
// - Toda leitura/escrita de configuração filtra cliente_conta_id (tenant+conta).
// - `criarExecucaoClaim` é o claim atômico da vigência: trava a recorrência
//   (cliente_conta_id) FOR UPDATE, revalida ativa/tenant/shop/snapshot e insere
//   pendente na mesma transação. O índice único parcial (shop_id, dia) segue
//   barrando duas ofertas vivas no mesmo dia/loja; (recorrencia_id,
//   dia_execucao) é auditoria não única (retry por cooldown, não por dia civil).
// - `db` é injetável (testes); o default é o pool do processo, resolvido de
//   forma preguiçosa.

const COLUNAS_CONFIG = `
  r.id, r.cliente_id, r.cliente_conta_id, r.shop_id,
  r.base_flash_sale_id, r.base_timeslot_id, r.base_start_time, r.base_end_time,
  r.regra_modo, r.regra_valor, r.excecoes_json, r.snapshot_id, r.ativa,
  r.criado_por, r.atualizado_por, r.criado_em, r.atualizado_em,
  s.versao AS snapshot_versao, s.fingerprint AS snapshot_fingerprint, s.criado_em AS snapshot_criado_em`;

const SQL_CONFIG = `
  SELECT ${COLUNAS_CONFIG}
    FROM shopee_flash_sale_recorrencias r
    LEFT JOIN shopee_flash_sale_recorrencia_snapshots s ON s.id = r.snapshot_id
   WHERE r.cliente_conta_id = $1`;

const SQL_GRANT_SHOP = `
  SELECT shop_id
    FROM shopee_grants
   WHERE cliente_conta_id = $1 AND ambiente = 'live' AND app = 'marketing' AND status = 'active'
   LIMIT 1`;

const CAMPOS_EXECUCAO = new Set([
  "status", "flash_sale_id", "shopee_request_id", "itens_json",
  "itens_anuncios", "itens_variacoes", "itens_unidades", "itens_ignorados",
  "erro_codigo", "erro_detalhe_json", "tentativas", "tentativas_itens",
]);

function createShopeeFlashSaleRecorrenciaRepository({ db } = {}) {
  let _db = db;
  const obterDb = () => {
    if (_db === undefined) _db = require("../../config/database");
    return _db;
  };

  async function comTransacao(fn) {
    const database = obterDb();
    const usaPool = typeof database.connect === "function" && typeof database.release !== "function";
    const client = usaPool ? await database.connect() : database;
    try {
      await client.query("BEGIN");
      const resultado = await fn(client);
      await client.query("COMMIT");
      return resultado;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch (_) { /* conexão pode ter caído */ }
      throw err;
    } finally {
      if (usaPool && typeof client.release === "function") client.release();
    }
  }

  async function obterShopIdDaLoja(clienteContaId) {
    const r = await obterDb().query(SQL_GRANT_SHOP, [Number(clienteContaId)]);
    return r && r.rows && r.rows[0] && r.rows[0].shop_id != null ? String(r.rows[0].shop_id) : null;
  }

  async function obterRecorrenciaPorConta(clienteContaId) {
    const r = await obterDb().query(SQL_CONFIG, [Number(clienteContaId)]);
    return (r && r.rows && r.rows[0]) || null;
  }

  async function listarAtivas(limite = 20, { aposId = 0 } = {}) {
    const limiteSeguro = Math.min(Math.max(Number(limite) || 20, 1), 100);
    const apos = Number.isSafeInteger(Number(aposId)) && Number(aposId) > 0 ? Number(aposId) : 0;
    const r = await obterDb().query(
      `SELECT ${COLUNAS_CONFIG}
         FROM shopee_flash_sale_recorrencias r
         LEFT JOIN shopee_flash_sale_recorrencia_snapshots s ON s.id = r.snapshot_id
        WHERE r.ativa = TRUE AND ($2::bigint = 0 OR r.id > $2::bigint)
        ORDER BY r.id
        LIMIT $1`,
      [limiteSeguro, apos]
    );
    return r.rows;
  }

  // Upsert da configuração + snapshot versionado, numa transação.
  // `snapshot.fingerprint` igual ao snapshot ativo reusa a mesma versão;
  // diferente cria a próxima versão.
  async function salvarConfig(dados) {
    let ativacaoTransicionada = false;
    return comTransacao(async (client) => {
      const atual = (await client.query(
        "SELECT id, cliente_id, shop_id, snapshot_id, ativa FROM shopee_flash_sale_recorrencias WHERE cliente_conta_id = $1 FOR UPDATE",
        [dados.clienteContaId]
      )).rows[0] || null;

      if (atual && (Number(atual.cliente_id) !== Number(dados.clienteId) || String(atual.shop_id) !== String(dados.shopId))) {
        const erro = new Error("Configuração de recorrência pertence a outra Conta/loja.");
        erro.code = "CONTA_DIVERGENTE";
        throw erro;
      }

      // ativa ausente = preservar o valor lido SOB O LOCK (uma pausa/retomada
      // concorrente durante as leituras da Shopee vence). Config nova = false.
      const ativa = dados.ativa === undefined ? (atual ? atual.ativa === true : false) : dados.ativa === true;
      ativacaoTransicionada = ativa === true && !(atual && atual.ativa === true);

      let recorrenciaId = atual ? Number(atual.id) : null;
      let snapshotId = null;

      if (recorrenciaId) {
        const ativo = (await client.query(
          "SELECT id, fingerprint, versao FROM shopee_flash_sale_recorrencia_snapshots WHERE id = $1",
          [atual.snapshot_id]
        )).rows[0] || null;
        if (ativo && ativo.fingerprint === dados.snapshot.fingerprint) {
          snapshotId = Number(ativo.id);
        }
      }

      if (!recorrenciaId) {
        const criado = (await client.query(
          `INSERT INTO shopee_flash_sale_recorrencias
             (cliente_id, cliente_conta_id, shop_id, base_flash_sale_id, base_timeslot_id,
              base_start_time, base_end_time, regra_modo, regra_valor, excecoes_json,
              snapshot_id, ativa, criado_por, atualizado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11,$12,$12)
           RETURNING id`,
          [
            dados.clienteId, dados.clienteContaId, dados.shopId, dados.baseFlashSaleId,
            dados.baseTimeslotId, dados.baseStartTime, dados.baseEndTime,
            dados.regra.modo, dados.regra.valor, JSON.stringify(dados.excecoes || {}),
            ativa, dados.userId || null,
          ]
        )).rows[0];
        recorrenciaId = Number(criado.id);
      }

      if (!snapshotId) {
        const proximaVersao = Number((await client.query(
          "SELECT COALESCE(MAX(versao), 0) + 1 AS versao FROM shopee_flash_sale_recorrencia_snapshots WHERE recorrencia_id = $1",
          [recorrenciaId]
        )).rows[0].versao);
        snapshotId = Number((await client.query(
          `INSERT INTO shopee_flash_sale_recorrencia_snapshots
             (recorrencia_id, versao, base_flash_sale_id, fingerprint, itens_json, criterios_json, criado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           RETURNING id`,
          [
            recorrenciaId, proximaVersao, dados.baseFlashSaleId, dados.snapshot.fingerprint,
            JSON.stringify(dados.snapshot.itens || {}), JSON.stringify(dados.snapshot.criterios || {}),
            dados.userId || null,
          ]
        )).rows[0].id);
      }

      const row = (await client.query(
        `UPDATE shopee_flash_sale_recorrencias SET
           cliente_id = $2, shop_id = $3, base_flash_sale_id = $4, base_timeslot_id = $5,
           base_start_time = $6, base_end_time = $7, regra_modo = $8, regra_valor = $9,
           excecoes_json = $10, snapshot_id = $11, ativa = $12,
           atualizado_por = $13, atualizado_em = NOW()
         WHERE cliente_conta_id = $1
         RETURNING id`,
        [
          dados.clienteContaId, dados.clienteId, dados.shopId, dados.baseFlashSaleId,
          dados.baseTimeslotId, dados.baseStartTime, dados.baseEndTime,
          dados.regra.modo, dados.regra.valor, JSON.stringify(dados.excecoes || {}),
          snapshotId, ativa, dados.userId || null,
        ]
      )).rows[0];

      return Number(row.id);
    }).then(async (recorrenciaId) => {
      const r = await obterDb().query(
        `SELECT ${COLUNAS_CONFIG}
           FROM shopee_flash_sale_recorrencias r
           LEFT JOIN shopee_flash_sale_recorrencia_snapshots s ON s.id = r.snapshot_id
          WHERE r.id = $1`,
        [recorrenciaId]
      );
      const row = r.rows[0] || null;
      if (row) row.ativacao_transicionada = ativacaoTransicionada;
      return row;
    });
  }

  async function atualizarAtiva({ clienteContaId, ativa, userId = null }) {
    let ativacaoTransicionada = false;
    const row = await comTransacao(async (client) => {
      const atual = (await client.query(
        "SELECT id, ativa FROM shopee_flash_sale_recorrencias WHERE cliente_conta_id = $1 FOR UPDATE",
        [Number(clienteContaId)]
      )).rows[0] || null;
      if (!atual) return null;
      ativacaoTransicionada = ativa === true && atual.ativa !== true;
      await client.query(
        `UPDATE shopee_flash_sale_recorrencias
            SET ativa = $2, atualizado_por = $3, atualizado_em = NOW()
          WHERE id = $1`,
        [Number(atual.id), ativa === true, userId]
      );
      return Number(atual.id);
    });
    if (row == null) return null;
    const completo = await obterRecorrenciaPorConta(clienteContaId);
    if (completo) completo.ativacao_transicionada = ativacaoTransicionada;
    return completo;
  }

  async function registrarEvento({ recorrenciaId, clienteContaId, tipo, detalhe = null, userId = null }) {
    await obterDb().query(
      `INSERT INTO shopee_flash_sale_recorrencia_eventos
         (recorrencia_id, cliente_conta_id, tipo, detalhe_json, user_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [recorrenciaId, clienteContaId, tipo, JSON.stringify(detalhe || {}), userId]
    );
    return true;
  }

  async function criarExecucao(dados) {
    const r = await obterDb().query(
      `INSERT INTO shopee_flash_sale_recorrencia_execucoes
         (recorrencia_id, cliente_id, cliente_conta_id, shop_id, snapshot_id, dia, dia_execucao,
          status, timeslot_id, janela_inicio, janela_fim, itens_json, itens_anuncios,
          itens_variacoes, itens_unidades, itens_ignorados, ofertas_antes_json,
          erro_codigo, erro_detalhe_json, tentativas)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,1)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [
        dados.recorrenciaId, dados.clienteId, dados.clienteContaId, dados.shopId,
        dados.snapshotId || null, dados.dia || null, dados.diaExecucao,
        dados.status || "pendente", dados.timeslotId == null ? null : dados.timeslotId,
        dados.janelaInicio == null ? null : new Date(dados.janelaInicio * 1000),
        dados.janelaFim == null ? null : new Date(dados.janelaFim * 1000),
        dados.itens == null ? null : JSON.stringify(dados.itens),
        dados.itensAnuncios || 0, dados.itensVariacoes || 0,
        dados.itensUnidades || 0, dados.itensIgnorados || 0,
        JSON.stringify(dados.ofertasAntes || []),
        dados.erroCodigo || null, dados.erroDetalhe ? JSON.stringify(dados.erroDetalhe) : null,
      ]
    );
    if (!r.rows.length) return { criado: false, motivo: "DIA_JA_TENTADO" };
    return { criado: true, execucao: r.rows[0] };
  }

  // Claim da vigência: a linha da recorrência é travada primeiro (serializa
  // alvos da mesma loja) e CADA checagem seguinte roda em statement próprio no
  // READ COMMITTED — nunca um único CTE com snapshot anterior à espera do lock.
  async function criarExecucaoClaim(dados) {
    if (!dados || typeof dados !== "object" || !dados.hoje || !dados.dia) {
      return { criado: false, motivo: "PARAMETRO_INVALIDO" };
    }
    return comTransacao(async (client) => {
      const rec = (await client.query(
        `SELECT id, cliente_id, shop_id, snapshot_id, ativa
           FROM shopee_flash_sale_recorrencias
          WHERE cliente_conta_id = $1
          FOR UPDATE`,
        [Number(dados.clienteContaId)]
      )).rows[0] || null;
      if (!rec) return { criado: false, motivo: "SEM_CONFIGURACAO" };
      if (Number(rec.id) !== Number(dados.recorrenciaId)
        || Number(rec.cliente_id) !== Number(dados.clienteId)
        || String(rec.shop_id) !== String(dados.shopId)) {
        return { criado: false, motivo: "CONFIG_ALTERADA" };
      }
      if (rec.ativa !== true) return { criado: false, motivo: "PAUSADA" };
      if (dados.snapshotId != null && Number(rec.snapshot_id) !== Number(dados.snapshotId)) {
        return { criado: false, motivo: "CONFIG_ALTERADA" };
      }

      // EM_VOO/ambíguo: qualquer execução sem desfecho que possa estar criando
      // oferta bloqueia novo alvo. É proteção SEPARADA da cobertura.
      const emVoo = (await client.query(
        `SELECT 1 FROM shopee_flash_sale_recorrencia_execucoes
          WHERE shop_id = $1
            AND status IN ('pendente', 'criando', 'incerta', 'itens_pendentes')
            AND (dia IS NULL OR dia >= $2::date)
          LIMIT 1`,
        [String(dados.shopId), dados.hoje]
      )).rows.length > 0;
      if (emVoo) return { criado: false, motivo: "EM_VOO" };

      // Cobertura futura válida é TETO: um alvo não pode ficar depois dela.
      // O dia de HOJE já começou; ele nunca cobre o dia seguinte.
      const coberto = (await client.query(
        `SELECT 1 FROM shopee_flash_sale_recorrencia_execucoes
          WHERE shop_id = $1
            AND dia IS NOT NULL
            AND dia > $2::date
            AND dia <= $3::date
            AND status IN ('pendente', 'criando', 'criada', 'parcial', 'sem_itens',
                           'itens_pendentes', 'incerta', 'reconciliada')
          LIMIT 1`,
        [String(dados.shopId), dados.hoje, dados.dia]
      )).rows.length > 0;
      if (coberto) return { criado: false, motivo: "HISTORICO_NAO_CONFIRMADO" };

      const r = await client.query(
        `INSERT INTO shopee_flash_sale_recorrencia_execucoes
           (recorrencia_id, cliente_id, cliente_conta_id, shop_id, snapshot_id, dia, dia_execucao,
            status, timeslot_id, janela_inicio, janela_fim, itens_json, itens_anuncios,
            itens_variacoes, itens_unidades, itens_ignorados, ofertas_antes_json,
            erro_codigo, erro_detalhe_json, tentativas)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,1)
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [
          dados.recorrenciaId, dados.clienteId, dados.clienteContaId, dados.shopId,
          dados.snapshotId || null, dados.dia, dados.diaExecucao,
          dados.status || "pendente", dados.timeslotId == null ? null : dados.timeslotId,
          dados.janelaInicio == null ? null : new Date(dados.janelaInicio * 1000),
          dados.janelaFim == null ? null : new Date(dados.janelaFim * 1000),
          dados.itens == null ? null : JSON.stringify(dados.itens),
          dados.itensAnuncios || 0, dados.itensVariacoes || 0,
          dados.itensUnidades || 0, dados.itensIgnorados || 0,
          JSON.stringify(dados.ofertasAntes || []),
          dados.erroCodigo || null, dados.erroDetalhe ? JSON.stringify(dados.erroDetalhe) : null,
        ]
      );
      if (!r.rows.length) return { criado: false, motivo: "DIA_JA_TENTADO" };
      return { criado: true, execucao: r.rows[0] };
    });
  }

  // Promoção pendente→criando com CAS e revalidação de ativa/tenant/shop/
  // snapshot SOB O LOCK da recorrência, imediatamente antes do relógio/POST.
  // Pausa/config alterada ANTES do CAS finaliza o pendente sem I/O Shopee;
  // depois da promoção o trabalho é em voo (a pausa não interrompe).
  async function promoverExecucaoParaCriando(id, dados = {}) {
    return comTransacao(async (client) => {
      const rec = (await client.query(
        `SELECT id, cliente_id, shop_id, snapshot_id, ativa
           FROM shopee_flash_sale_recorrencias
          WHERE cliente_conta_id = $1
          FOR UPDATE`,
        [Number(dados.clienteContaId)]
      )).rows[0] || null;
      let motivo = null;
      if (!rec) {
        motivo = "SEM_CONFIGURACAO";
      } else if (Number(rec.id) !== Number(dados.recorrenciaId)
        || Number(rec.cliente_id) !== Number(dados.clienteId)
        || String(rec.shop_id) !== String(dados.shopId)) {
        motivo = "CONFIG_ALTERADA";
      } else if (rec.ativa !== true) {
        motivo = "PAUSADA";
      } else if (dados.snapshotId != null && Number(rec.snapshot_id) !== Number(dados.snapshotId)) {
        motivo = "CONFIG_ALTERADA";
      }

      if (motivo) {
        const finalizada = (await client.query(
          `UPDATE shopee_flash_sale_recorrencia_execucoes
              SET status = 'falhou',
                  erro_codigo = $2,
                  finalizado_em = NOW(),
                  atualizado_em = NOW()
            WHERE id = $1 AND status = 'pendente'
            RETURNING *`,
          [Number(id), motivo === "PAUSADA" ? "PAUSADO_ANTES_DO_POST" : "CONFIG_ALTERADA_ANTES_DO_POST"]
        )).rows[0] || null;
        return { promovida: false, motivo, finalizada };
      }

      const promovida = (await client.query(
        `UPDATE shopee_flash_sale_recorrencia_execucoes
            SET status = 'criando', atualizado_em = NOW()
          WHERE id = $1 AND status = 'pendente'
          RETURNING *`,
        [Number(id)]
      )).rows[0] || null;
      if (!promovida) return { promovida: false, motivo: "DIA_JA_TENTADO" };
      return { promovida: true, motivo: null, execucao: promovida };
    });
  }

  async function atualizarExecucao(id, campos = {}, { statusEsperado = null } = {}) {
    const sets = [];
    const params = [Number(id)];
    for (const chave of Object.keys(campos)) {
      if (!CAMPOS_EXECUCAO.has(chave)) continue;
      if (campos[chave] === undefined) continue;
      params.push(chave === "erro_detalhe_json" || chave === "itens_json"
        ? (campos[chave] == null ? null : JSON.stringify(campos[chave]))
        : campos[chave]);
      sets.push(`${chave} = $${params.length}`);
    }
    if (!sets.length) return null;
    sets.push("atualizado_em = NOW()");

    // O status novo é avaliado como parâmetro (SET não é sequencial no PG).
    const statusFinal = campos.status != null ? campos.status : statusEsperado;
    if (statusFinal != null) {
      params.push(statusFinal);
      sets.push(
        `finalizado_em = CASE WHEN $${params.length} IN ('criada','parcial','sem_itens','reconciliada','falhou','pulada')`
        + " THEN NOW() ELSE finalizado_em END"
      );
    }

    let where = "id = $1";
    if (statusEsperado != null) {
      params.push(statusEsperado);
      where += ` AND status = $${params.length}`;
    }
    const r = await obterDb().query(
      `UPDATE shopee_flash_sale_recorrencia_execucoes SET ${sets.join(", ")} WHERE ${where} RETURNING *`,
      params
    );
    return r.rows[0] || null;
  }

  async function obterExecucao(id) {
    const r = await obterDb().query("SELECT * FROM shopee_flash_sale_recorrencia_execucoes WHERE id = $1", [Number(id)]);
    return r.rows[0] || null;
  }

  async function obterExecucaoDoDiaExecucao(recorrenciaId, diaExecucao) {
    const r = await obterDb().query(
      `SELECT *, dia::text AS dia_texto, dia_execucao::text AS dia_execucao_texto
         FROM shopee_flash_sale_recorrencia_execucoes
        WHERE recorrencia_id = $1 AND dia_execucao = $2
        ORDER BY id DESC
        LIMIT 1`,
      [Number(recorrenciaId), diaExecucao]
    );
    const x = r.rows[0];
    return x ? { ...x, dia: x.dia_texto, dia_execucao: x.dia_execucao_texto } : null;
  }

  // Claim da reconciliação: só uma instância processa a mesma execução de cada
  // vez. Lease expira sozinho (processo morto) e o próximo tick retoma.
  async function reclamarReconciliacao(id, { leaseMs = 120000 } = {}) {
    const r = await obterDb().query(
      `UPDATE shopee_flash_sale_recorrencia_execucoes
          SET reconciliando_desde = NOW(), atualizado_em = NOW()
        WHERE id = $1
          AND status IN ('pendente', 'incerta', 'itens_pendentes', 'criando')
          AND (reconciliando_desde IS NULL
               OR reconciliando_desde <= NOW() - ($2::double precision * INTERVAL '1 millisecond'))
        RETURNING *, dia::text AS dia_texto, dia_execucao::text AS dia_execucao_texto`,
      [Number(id), Math.max(Number(leaseMs) || 120000, 0)]
    );
    const x = r.rows[0];
    return x ? { ...x, dia: x.dia_texto, dia_execucao: x.dia_execucao_texto } : null;
  }

  async function listarExecucoesPorDia({ clienteContaId, de, ate }) {
    const r = await obterDb().query(
      `SELECT *, dia::text AS dia_texto, dia_execucao::text AS dia_execucao_texto
         FROM shopee_flash_sale_recorrencia_execucoes
        WHERE cliente_conta_id = $1 AND dia IS NOT NULL AND dia BETWEEN $2 AND $3
        ORDER BY dia, criado_em, id`,
      [Number(clienteContaId), de, ate]
    );
    return r.rows.map((x) => ({ ...x, dia: x.dia_texto, dia_execucao: x.dia_execucao_texto }));
  }

  // Liberação auditada de linha histórica terminal (oferta confirmada como
  // excluída na Shopee). Trava a recorrência (mesmo lock do claim) e faz CAS
  // exato em id/status/flash_sale_id/conta; nunca DELETE.
  async function marcarExcluida({ execucaoId, statusAtual, flashSaleId, clienteContaId, detalhe }) {
    return comTransacao(async (client) => {
      const rec = (await client.query(
        "SELECT id FROM shopee_flash_sale_recorrencias WHERE cliente_conta_id = $1 FOR UPDATE",
        [Number(clienteContaId)]
      )).rows[0] || null;
      if (!rec) return false;
      const r = await client.query(
        `UPDATE shopee_flash_sale_recorrencia_execucoes
            SET status = 'excluida',
                erro_codigo = 'OFERTA_EXCLUIDA',
                erro_detalhe_json = $5,
                atualizado_em = NOW()
          WHERE id = $1 AND status = $2 AND flash_sale_id = $3 AND cliente_conta_id = $4`,
        [
          Number(execucaoId), statusAtual, Number(flashSaleId), Number(clienteContaId),
          JSON.stringify(detalhe || {}),
        ]
      );
      return Number(r && r.rowCount) === 1;
    });
  }

  async function obterUltimaExecucao(clienteContaId) {
    const r = await obterDb().query(
      `SELECT *, dia::text AS dia_texto, dia_execucao::text AS dia_execucao_texto
         FROM shopee_flash_sale_recorrencia_execucoes
        WHERE cliente_conta_id = $1
        ORDER BY criado_em DESC, id DESC
        LIMIT 1`,
      [Number(clienteContaId)]
    );
    const x = r.rows[0];
    return x ? { ...x, dia: x.dia_texto, dia_execucao: x.dia_execucao_texto } : null;
  }

  async function listarHistorico({ clienteContaId, offset, limit }) {
    const conta = Number(clienteContaId);
    const totalR = await obterDb().query(
      "SELECT COUNT(*)::int AS total FROM shopee_flash_sale_recorrencia_execucoes WHERE cliente_conta_id = $1",
      [conta]
    );
    const r = await obterDb().query(
      `SELECT *, dia::text AS dia_texto, dia_execucao::text AS dia_execucao_texto
         FROM shopee_flash_sale_recorrencia_execucoes
        WHERE cliente_conta_id = $1
        ORDER BY criado_em DESC, id DESC
        OFFSET $2 LIMIT $3`,
      [conta, offset, limit]
    );
    return {
      total: Number(totalR.rows[0] && totalR.rows[0].total) || 0,
      linhas: r.rows.map((x) => ({ ...x, dia: x.dia_texto, dia_execucao: x.dia_execucao_texto })),
    };
  }

  // 'pendente' sem POST e 'criando' antigo também entram: o processo pode ter
  // morrido no meio. Vigência já iniciada fica fora da varredura repetida (o
  // claim/auditoria antigos são preservados, mas não travam o próximo dia).
  async function listarPendentesReconciliacao({ limite = 20, hoje = null, maisAntigoQueMs = 60000 } = {}) {
    const r = await obterDb().query(
      `SELECT *, dia::text AS dia_texto, dia_execucao::text AS dia_execucao_texto
         FROM shopee_flash_sale_recorrencia_execucoes
        WHERE (status IN ('incerta', 'itens_pendentes')
               OR (status IN ('pendente', 'criando') AND atualizado_em <= NOW() - ($1::double precision * INTERVAL '1 millisecond')))
          AND ($2::date IS NULL OR dia IS NULL OR dia >= $2::date)
        ORDER BY atualizado_em ASC
        LIMIT $3`,
      [Math.max(Number(maisAntigoQueMs) || 60000, 0), hoje || null, Math.min(Math.max(Number(limite) || 20, 1), 100)]
    );
    return r.rows.map((x) => ({ ...x, dia: x.dia_texto, dia_execucao: x.dia_execucao_texto }));
  }

  return {
    obterShopIdDaLoja,
    obterRecorrenciaPorConta,
    listarAtivas,
    salvarConfig,
    atualizarAtiva,
    registrarEvento,
    criarExecucao,
    criarExecucaoClaim,
    promoverExecucaoParaCriando,
    atualizarExecucao,
    obterExecucao,
    obterExecucaoDoDiaExecucao,
    marcarExcluida,
    reclamarReconciliacao,
    listarExecucoesPorDia,
    obterUltimaExecucao,
    listarHistorico,
    listarPendentesReconciliacao,
  };
}

let padrao = null;
function repository() {
  if (!padrao) padrao = createShopeeFlashSaleRecorrenciaRepository();
  return padrao;
}

module.exports = { createShopeeFlashSaleRecorrenciaRepository, repository };
