// server/services/chatIa/readers/anunciosReader.js
//
// SELECTs PUROS (somente leitura) sobre `meli_anuncios` para as tools do Chat
// de IA. Não chama `ensureSchema` nem qualquer função de `meliAnunciosService`
// que o faça: a tabela já existe em produção (relatório §2.2). Todos os filtros
// são parametrizados e cada query tem marcador `/* chatIa:ANUNCIOS_... */`.
//
// Filtro de conta idêntico ao do service (`meliAnunciosService.js:364-370` e
// `:481-486`): com conta → linhas da conta (+ legado sem conta quando
// `includeLegacy`); sem conta (cliente sem conta meli) → só `cliente_id`.

const pool = require("../../../config/database");

function numeroOuNulo(valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = typeof valor === "number" ? valor : Number(valor);
  return Number.isFinite(n) ? n : null;
}

function inteiroOuNulo(valor) {
  const n = numeroOuNulo(valor);
  return n === null ? null : Math.round(n);
}

// Monta o WHERE de cliente/conta no MESMO formato do service, empilhando os
// parâmetros em `params`. Retorna a string do WHERE.
function montarWhereConta({ clienteId, contaId = null, includeLegacy = true } = {}, params = []) {
  const id = Number(clienteId);
  if (!Number.isInteger(id) || id <= 0) throw new Error("clienteId obrigatório");
  const where = ["cliente_id = $1"];
  params.push(id);
  if (contaId !== null && contaId !== undefined) {
    const idx = params.length + 1;
    where.push(includeLegacy
      ? `(cliente_conta_id = $${idx} OR cliente_conta_id IS NULL)`
      : `cliente_conta_id = $${idx}`);
    params.push(Number(contaId));
  }
  return where.join(" AND ");
}

function clampInteiro(valor, padrao, min, max) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return padrao;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

// Espelha os FILTERs de `obterResumo` (§2.1) + MIN(last_synced_at) para o
// frescor honesto (MAX sozinho mascara linhas velhas — §2.4).
async function resumo({ clienteId, contaId = null, includeLegacy = true } = {}, db = pool) {
  const params = [];
  const whereSql = montarWhereConta({ clienteId, contaId, includeLegacy }, params);
  const { rows } = await db.query(
    `/* chatIa:ANUNCIOS_RESUMO */
     SELECT
       COUNT(*)::int                                                AS total,
       COUNT(*) FILTER (WHERE status = 'active')::int                AS ativos,
       COUNT(*) FILTER (WHERE status = 'paused')::int                AS pausados,
       COUNT(*) FILTER (WHERE status = 'closed')::int                AS encerrados,
       COUNT(*) FILTER (WHERE is_full = true)::int                   AS full,
       COUNT(*) FILTER (WHERE sku IS NULL OR sku = '')::int          AS sem_sku,
       COUNT(*) FILTER (WHERE COALESCE(pictures_count, 0) < 3)::int  AS fotos_insuficientes,
       COUNT(*) FILTER (WHERE COALESCE(score_venforce, 0) < 60)::int AS score_baixo,
       MAX(last_synced_at)                                           AS ultima_sync,
       MIN(last_synced_at)                                           AS sinc_mais_antiga
     FROM meli_anuncios
     WHERE ${whereSql};`,
    params
  );
  const r = rows[0] || {};
  const total = inteiroOuNulo(r.total) || 0;
  const ativos = inteiroOuNulo(r.ativos) || 0;
  const pausados = inteiroOuNulo(r.pausados) || 0;
  const encerrados = inteiroOuNulo(r.encerrados) || 0;
  return {
    total,
    ativos,
    pausados,
    encerrados,
    // Outros status do ML (não 'active'/'paused'/'closed'); não negativo.
    outros: Math.max(total - ativos - pausados - encerrados, 0),
    full: inteiroOuNulo(r.full) || 0,
    semSku: inteiroOuNulo(r.sem_sku) || 0,
    fotosInsuficientes: inteiroOuNulo(r.fotos_insuficientes) || 0,
    scoreBaixo: inteiroOuNulo(r.score_baixo) || 0,
    ultimaSync: r.ultima_sync || null,
    sincMaisAntiga: r.sinc_mais_antiga || null,
  };
}

// Anúncios ativos/pausados com estoque conhecido e <= limiar. Ordena por
// estoque ascendente e vendidos vitalícios descendentes. `estoque IS NULL`
// fica de fora e é contado à parte (nunca vira 0).
async function estoqueBaixo({
  clienteId,
  contaId = null,
  includeLegacy = true,
  limiar = 5,
  limite = 15,
} = {}, db = pool) {
  const limiarNum = clampInteiro(limiar, 5, 0, 100);
  const limiteNum = clampInteiro(limite, 15, 1, 100);

  const params = [];
  const whereSql = montarWhereConta({ clienteId, contaId, includeLegacy }, params);
  const pLimiar = params.length + 1;
  params.push(limiarNum);
  const pLimite = params.length + 1;
  params.push(limiteNum);

  const { rows } = await db.query(
    `/* chatIa:ANUNCIOS_ESTOQUE_BAIXO */
     SELECT
       item_id, titulo, sku, estoque, status, sub_status, is_full, vendidos, last_synced_at,
       COUNT(*) OVER()::int                            AS total_no_criterio,
       COUNT(*) FILTER (WHERE estoque = 0) OVER()::int AS sem_estoque
     FROM meli_anuncios
     WHERE ${whereSql}
       AND estoque IS NOT NULL
       AND estoque <= $${pLimiar}
       AND status IN ('active', 'paused')
     ORDER BY estoque ASC, vendidos DESC, item_id ASC
     LIMIT $${pLimite};`,
    params
  );

  const paramsDesc = [];
  const whereDesc = montarWhereConta({ clienteId, contaId, includeLegacy }, paramsDesc);
  const desconhecido = await db.query(
    `/* chatIa:ANUNCIOS_ESTOQUE_DESCONHECIDO */
     SELECT COUNT(*)::int AS total
     FROM meli_anuncios
     WHERE ${whereDesc}
       AND estoque IS NULL
       AND status IN ('active', 'paused');`,
    paramsDesc
  );

  const primeiro = rows[0] || {};
  return {
    itens: rows.map((r) => ({
      itemId: r.item_id == null ? null : String(r.item_id),
      titulo: r.titulo == null ? null : String(r.titulo),
      sku: r.sku == null ? null : String(r.sku),
      // Estoque cru: NULL continua NULL (desconhecido), nunca 0.
      estoque: r.estoque == null ? null : Number(r.estoque),
      status: r.status || null,
      subStatus: r.sub_status == null ? null : String(r.sub_status),
      full: r.is_full == null ? null : r.is_full === true,
      vendidosTotal: r.vendidos == null ? null : Number(r.vendidos),
      ultimaSync: r.last_synced_at || null,
    })),
    totalNoCriterio: inteiroOuNulo(primeiro.total_no_criterio) || 0,
    semEstoque: inteiroOuNulo(primeiro.sem_estoque) || 0,
    estoqueDesconhecido: inteiroOuNulo(desconhecido.rows[0] && desconhecido.rows[0].total) || 0,
  };
}

// Pausados agrupados pelo texto CRU de `sub_status` (um anúncio pode ter vários
// motivos separados por vírgula no mesmo campo — §2.1). Top 15 motivos por
// contagem, com até `exemplos` itens por motivo.
async function pausadosPorMotivo({
  clienteId,
  contaId = null,
  includeLegacy = true,
  exemplos = 2,
} = {}, db = pool) {
  const exemplosNum = clampInteiro(exemplos, 2, 0, 3);
  const params = [];
  const whereSql = montarWhereConta({ clienteId, contaId, includeLegacy }, params);

  const { rows } = await db.query(
    `/* chatIa:ANUNCIOS_PAUSADOS_MOTIVO */
     SELECT
       COALESCE(NULLIF(sub_status, ''), '(sem motivo)') AS motivo,
       COUNT(*)::int                                    AS total
     FROM meli_anuncios
     WHERE ${whereSql}
       AND status = 'paused'
     GROUP BY 1
     ORDER BY total DESC
     LIMIT 15;`,
    params
  );

  const motivos = rows.map((r) => ({
    subStatus: r.motivo == null ? "(sem motivo)" : String(r.motivo),
    total: inteiroOuNulo(r.total) || 0,
    exemplos: [],
  }));

  if (exemplosNum > 0 && motivos.length) {
    const paramsEx = [];
    const whereEx = montarWhereConta({ clienteId, contaId, includeLegacy }, paramsEx);
    const pEx = paramsEx.length + 1;
    paramsEx.push(exemplosNum);
    const exemplosRes = await db.query(
      `/* chatIa:ANUNCIOS_PAUSADOS_EXEMPLOS */
       SELECT motivo, item_id, titulo
       FROM (
         SELECT
           COALESCE(NULLIF(sub_status, ''), '(sem motivo)') AS motivo,
           item_id, titulo,
           ROW_NUMBER() OVER (
             PARTITION BY COALESCE(NULLIF(sub_status, ''), '(sem motivo)')
             ORDER BY last_synced_at DESC NULLS LAST
           ) AS rn
         FROM meli_anuncios
         WHERE ${whereEx}
           AND status = 'paused'
       ) t
       WHERE rn <= $${pEx};`,
      paramsEx
    );
    const porMotivo = new Map();
    for (const r of exemplosRes.rows) {
      const chave = r.motivo == null ? "(sem motivo)" : String(r.motivo);
      if (!porMotivo.has(chave)) porMotivo.set(chave, []);
      porMotivo.get(chave).push({
        itemId: r.item_id == null ? null : String(r.item_id),
        titulo: r.titulo == null ? null : String(r.titulo),
      });
    }
    for (const m of motivos) {
      m.exemplos = (porMotivo.get(m.subStatus) || []).slice(0, exemplosNum);
    }
  }

  return { motivos };
}

module.exports = {
  resumo,
  estoqueBaixo,
  pausadosPorMotivo,
};
