// server/services/centralVendas/live/centralVendasLiveRepository.js
//
// SQL da camada LIVE. Nenhuma função aqui toca os imports oficiais além de
// LER (prova de incorporação). Sem as tabelas (migration não aplicada), toda
// função de leitura devolve vazio e as de escrita lançam LIVE_INDISPONIVEL —
// quem chama trata como "camada desligada".

const T_PEDIDOS = "central_vendas_live_pedidos";
const T_FILA = "central_vendas_live_fila";
const T_CONTAS = "central_vendas_live_contas";

const cacheTabelas = new WeakMap();
const chaveDb = (db) => (db && typeof db === "object" ? db : cacheTabelas);

// "existe" fica em cache por pool; "não existe" nunca (a migration pode ser
// aplicada com o processo no ar).
async function tabelasDisponiveis(db) {
  const k = chaveDb(db);
  if (cacheTabelas.get(k) === true) return true;
  const { rows } = await db.query(
    `SELECT to_regclass('public.${T_PEDIDOS}') IS NOT NULL
        AND to_regclass('public.${T_FILA}') IS NOT NULL
        AND to_regclass('public.${T_CONTAS}') IS NOT NULL AS ok`
  );
  const ok = rows[0] && rows[0].ok === true;
  if (ok) cacheTabelas.set(k, true);
  return ok;
}

function erroIndisponivel() {
  const e = new Error("LIVE_INDISPONIVEL: tabelas da camada LIVE ausentes (migration 20261203 não aplicada)");
  e.code = "LIVE_INDISPONIVEL";
  return e;
}

async function exigirTabelas(db) {
  if (!(await tabelasDisponiveis(db))) throw erroIndisponivel();
}

// ── fila (webhook) ─────────────────────────────────────────────────────────────────────────
// Aviso repetido: versão +1, o prazo NÃO é empurrado (avisos em rajada não adiam a leitura).
async function enfileirar(db, { clienteContaId, pedidoId, agoraMs = Date.now(), atrasoMs = 0 }) {
  const recebido = new Date(agoraMs).toISOString();
  const proxima = new Date(agoraMs + atrasoMs).toISOString();
  await db.query(
    `/* cv:live-enfileirar */
     INSERT INTO ${T_FILA} (cliente_conta_id, pedido_id, recebido_em, proxima_em)
     VALUES ($1, $2, $3::timestamptz, $4::timestamptz)
     ON CONFLICT (cliente_conta_id, pedido_id) DO UPDATE SET
       versao = ${T_FILA}.versao + 1,
       recebido_em = EXCLUDED.recebido_em,
       proxima_em = LEAST(${T_FILA}.proxima_em, EXCLUDED.proxima_em)`,
    [Number(clienteContaId), String(pedidoId), recebido, proxima]
  );
}

async function pegarFila(db, { clienteContaId, limite, agoraMs = Date.now() }) {
  const { rows } = await db.query(
    `SELECT pedido_id, versao, tentativas FROM ${T_FILA}
      WHERE cliente_conta_id = $1 AND proxima_em <= $2::timestamptz
      ORDER BY recebido_em ASC LIMIT $3`,
    [Number(clienteContaId), new Date(agoraMs).toISOString(), limite]
  );
  return rows.map((r) => ({ pedidoId: String(r.pedido_id), versao: Number(r.versao), tentativas: Number(r.tentativas) }));
}

async function contarFila(db, { clienteContaId, agoraMs = Date.now() }) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n, min(recebido_em) AS mais_antigo FROM ${T_FILA}
      WHERE cliente_conta_id = $1 AND proxima_em <= $2::timestamptz`,
    [Number(clienteContaId), new Date(agoraMs).toISOString()]
  );
  return { n: rows[0].n, maisAntigo: rows[0].mais_antigo ? new Date(rows[0].mais_antigo).getTime() : null };
}

// Só remove a entrada se nenhum aviso novo chegou durante o processamento.
async function concluirFila(db, { clienteContaId, entradas }) {
  if (!entradas.length) return 0;
  const r = await db.query(
    `DELETE FROM ${T_FILA} f USING unnest($2::text[], $3::int[]) AS e(pedido_id, versao)
      WHERE f.cliente_conta_id = $1 AND f.pedido_id = e.pedido_id AND f.versao = e.versao`,
    [Number(clienteContaId), entradas.map((e) => e.pedidoId), entradas.map((e) => e.versao)]
  );
  return r.rowCount;
}

// Falha: backoff exponencial (1, 2, 4… min, teto 60). Depois de `maxTentativas`
// a entrada sai da fila — o incremental (marca d'água) cobre o pedido.
async function adiarFila(db, { clienteContaId, pedidoIds, erro, agoraMs = Date.now(), maxTentativas = 6 }) {
  if (!pedidoIds.length) return;
  await db.query(
    `DELETE FROM ${T_FILA} WHERE cliente_conta_id = $1 AND pedido_id = ANY($2::text[]) AND tentativas + 1 >= $3`,
    [Number(clienteContaId), pedidoIds, maxTentativas]
  );
  await db.query(
    `UPDATE ${T_FILA}
        SET tentativas = tentativas + 1,
            proxima_em = $3::timestamptz + make_interval(mins => LEAST(60, power(2, tentativas)::int)),
            ultimo_erro = left($4, 200)
      WHERE cliente_conta_id = $1 AND pedido_id = ANY($2::text[])`,
    [Number(clienteContaId), pedidoIds, new Date(agoraMs).toISOString(), String(erro || "erro")]
  );
}

// ── pedidos ────────────────────────────────────────────────────────────────────────────────
// Upsert idempotente em UM comando. Escreve só quando o conteúdo mudou (digest)
// E a versão não é mais velha que a gravada (ml_atualizado_em): evento atrasado
// nunca sobrescreve um mais novo; leitura repetida do mesmo pedido não escreve.
// Uma versão nova invalida a prova de incorporação.
async function upsertPedidos(db, linhas) {
  if (!linhas.length) return { inseridos: 0, atualizados: 0, ignorados: 0 };
  const { rows } = await db.query(
    `/* cv:live-upsert */
     INSERT INTO ${T_PEDIDOS} AS l
       (cliente_id, cliente_conta_id, marketplace, pedido_id, pack_id, shipment_id, data_pedido, competencia,
        ml_atualizado_em, atualizado_em, status, faturamento, quantidade, resultado, qualidade, motor,
        base_custos, digest, origem)
     SELECT x.cliente_id, x.cliente_conta_id, 'meli', x.pedido_id, x.pack_id, x.shipment_id, x.data_pedido::date,
            x.competencia, x.ml_atualizado_em::timestamptz, x.atualizado_em::timestamptz, x.status,
            x.faturamento::numeric(14,2), x.quantidade, x.resultado::numeric(14,2), x.qualidade, x.motor,
            x.base_custos, x.digest, x.origem
       FROM jsonb_to_recordset($1::jsonb) AS x(
              cliente_id int, cliente_conta_id int, pedido_id text, pack_id text, shipment_id text,
              data_pedido text, competencia text, ml_atualizado_em text, atualizado_em text, status text,
              faturamento numeric, quantidade int, resultado numeric, qualidade text, motor jsonb,
              base_custos jsonb, digest text, origem text)
     ON CONFLICT (cliente_conta_id, pedido_id) DO UPDATE SET
       pack_id = EXCLUDED.pack_id, shipment_id = EXCLUDED.shipment_id, data_pedido = EXCLUDED.data_pedido,
       competencia = EXCLUDED.competencia, ml_atualizado_em = EXCLUDED.ml_atualizado_em,
       atualizado_em = EXCLUDED.atualizado_em, status = EXCLUDED.status, faturamento = EXCLUDED.faturamento,
       quantidade = EXCLUDED.quantidade, resultado = EXCLUDED.resultado, qualidade = EXCLUDED.qualidade,
       motor = EXCLUDED.motor, base_custos = EXCLUDED.base_custos, digest = EXCLUDED.digest,
       origem = EXCLUDED.origem, incorporado_import_id = NULL, incorporado_em = NULL
     WHERE l.digest IS DISTINCT FROM EXCLUDED.digest
       AND (l.ml_atualizado_em IS NULL
            OR (EXCLUDED.ml_atualizado_em IS NOT NULL AND EXCLUDED.ml_atualizado_em >= l.ml_atualizado_em))
     RETURNING (xmax = 0) AS inserido`,
    [JSON.stringify(linhas)]
  );
  const inseridos = rows.filter((r) => r.inserido).length;
  return { inseridos, atualizados: rows.length - inseridos, ignorados: linhas.length - rows.length };
}

async function digestsGravados(db, { clienteContaId, pedidoIds }) {
  if (!pedidoIds.length) return new Map();
  const { rows } = await db.query(
    `SELECT pedido_id, digest, ml_atualizado_em, qualidade, atualizado_em FROM ${T_PEDIDOS}
      WHERE cliente_conta_id = $1 AND pedido_id = ANY($2::text[])`,
    [Number(clienteContaId), pedidoIds]
  );
  return new Map(rows.map((r) => [String(r.pedido_id), r]));
}

// Prova de incorporação: um import PUBLICADO da mesma conta e competência,
// cujo run começou DEPOIS da última alteração do pedido (leu essa versão ou
// uma mais nova), contém o pedido (linha própria ou vinculada pelo reuso).
async function marcarIncorporados(db, { clienteContaId }) {
  const r = await db.query(
    `/* cv:live-incorporacao */
     UPDATE ${T_PEDIDOS} l SET incorporado_import_id = x.import_id, incorporado_em = NOW()
       FROM (
         SELECT DISTINCT ON (l2.id) l2.id, i.id AS import_id
           FROM ${T_PEDIDOS} l2
           JOIN central_vendas_imports i
             ON i.cliente_conta_id = l2.cliente_conta_id AND i.competencia = l2.competencia
            AND i.fonte = 'orders_api' AND i.publication_status = 'published'
           JOIN central_vendas_sync_runs r ON r.id = i.sync_run_id
          WHERE l2.cliente_conta_id = $1 AND l2.incorporado_import_id IS NULL
            AND l2.ml_atualizado_em IS NOT NULL AND r.created_at >= l2.ml_atualizado_em
            AND (EXISTS (SELECT 1 FROM central_vendas_pedidos p WHERE p.import_id = i.id AND p.pedido_id = l2.pedido_id)
                 OR (to_regclass('public.central_vendas_import_pedidos') IS NOT NULL AND EXISTS (
                      SELECT 1 FROM central_vendas_import_pedidos v JOIN central_vendas_pedidos p ON p.id = v.pedido_row_id
                       WHERE v.import_id = i.id AND p.pedido_id = l2.pedido_id)))
          ORDER BY l2.id, i.id DESC
       ) x
      WHERE l.id = x.id`,
    [Number(clienteContaId)]
  );
  return r.rowCount;
}

// Limpeza segura: SÓ linhas incorporadas há mais de `dias`, no máximo `lote`
// por chamada. Linha não incorporada nunca é apagada aqui (nem pela data).
async function limparIncorporados(db, { dias, lote }) {
  const r = await db.query(
    `DELETE FROM ${T_PEDIDOS} WHERE id IN (
       SELECT id FROM ${T_PEDIDOS}
        WHERE incorporado_import_id IS NOT NULL AND incorporado_em < NOW() - make_interval(days => $1)
        ORDER BY id LIMIT $2)`,
    [dias, lote]
  );
  return r.rowCount;
}

async function lerParaLeitura(db, { clienteContaId, dateFrom, dateTo }) {
  if (!(await tabelasDisponiveis(db))) return null;
  const { rows } = await db.query(
    `/* cv:live-leitura */
     SELECT id, pedido_id, data_pedido::text AS data_pedido, competencia, status, qualidade, motor,
            atualizado_em, ml_atualizado_em, incorporado_import_id
       FROM ${T_PEDIDOS}
      WHERE cliente_conta_id = $1 AND data_pedido BETWEEN $2::date AND $3::date
      ORDER BY data_pedido, pedido_id`,
    [Number(clienteContaId), dateFrom, dateTo]
  );
  return rows;
}

async function lerPorId(db, { id, clienteContaId }) {
  if (!(await tabelasDisponiveis(db))) return null;
  const { rows } = await db.query(
    `SELECT id, pedido_id, data_pedido::text AS data_pedido, competencia, status, qualidade, motor, base_custos,
            atualizado_em, ml_atualizado_em, incorporado_import_id
       FROM ${T_PEDIDOS} WHERE id = $1 AND cliente_conta_id = $2`,
    [Number(id), Number(clienteContaId)]
  );
  return rows[0] || null;
}

// ── estado por conta ───────────────────────────────────────────────────────────────────────
async function garantirContas(db, ids) {
  if (!ids.length) return;
  await db.query(
    `INSERT INTO ${T_CONTAS} (cliente_conta_id) SELECT unnest($1::int[]) ON CONFLICT DO NOTHING`,
    [ids.map(Number)]
  );
}

// Contas com varredura vencida OU fila vencida, sem lease ativo.
async function contasDevidas(db, { ids, agoraMs = Date.now(), limite = 10 }) {
  if (!ids.length) return [];
  const agora = new Date(agoraMs).toISOString();
  const { rows } = await db.query(
    `SELECT c.cliente_conta_id,
            (c.proxima_varredura_em <= $2::timestamptz) AS varredura_vencida,
            EXISTS (SELECT 1 FROM ${T_FILA} f WHERE f.cliente_conta_id = c.cliente_conta_id AND f.proxima_em <= $2::timestamptz) AS fila
       FROM ${T_CONTAS} c
      WHERE c.cliente_conta_id = ANY($1::int[])
        AND (c.lease_ate IS NULL OR c.lease_ate < $2::timestamptz)
        AND (c.proxima_varredura_em <= $2::timestamptz
             OR EXISTS (SELECT 1 FROM ${T_FILA} f WHERE f.cliente_conta_id = c.cliente_conta_id AND f.proxima_em <= $2::timestamptz))
      -- o que vence primeiro (varredura OU aviso na fila): aviso do webhook não espera atrás das varreduras
      ORDER BY LEAST(c.proxima_varredura_em,
                     COALESCE((SELECT min(f.proxima_em) FROM ${T_FILA} f WHERE f.cliente_conta_id = c.cliente_conta_id), c.proxima_varredura_em)) ASC
      LIMIT $3`,
    [ids.map(Number), agora, limite]
  );
  return rows.map((r) => ({ clienteContaId: Number(r.cliente_conta_id), varreduraVencida: r.varredura_vencida, fila: r.fila }));
}

// Lease por conta: dois processos (deploy sobreposto) nunca processam a mesma conta.
async function adquirirLease(db, { clienteContaId, agoraMs = Date.now(), duracaoMs = 10 * 60 * 1000 }) {
  const { rows } = await db.query(
    `UPDATE ${T_CONTAS} SET lease_ate = $3::timestamptz
      WHERE cliente_conta_id = $1 AND (lease_ate IS NULL OR lease_ate < $2::timestamptz)
      RETURNING marca_dagua, intervalo_s, falhas_seguidas, cobertura_incompleta, proxima_varredura_em`,
    [Number(clienteContaId), new Date(agoraMs).toISOString(), new Date(agoraMs + duracaoMs).toISOString()]
  );
  if (!rows[0]) return null;
  return {
    marcaDagua: rows[0].marca_dagua ? new Date(rows[0].marca_dagua).getTime() : null,
    intervaloS: Number(rows[0].intervalo_s),
    falhasSeguidas: Number(rows[0].falhas_seguidas),
    proximaVarreduraMs: rows[0].proxima_varredura_em ? new Date(rows[0].proxima_varredura_em).getTime() : null,
  };
}

async function concluirConta(db, { clienteContaId, marcaDaguaMs, proximaMs, intervaloS, falhasSeguidas, erro, coberturaIncompleta, varreu, estat, agoraMs = Date.now() }) {
  await db.query(
    `UPDATE ${T_CONTAS} SET
        marca_dagua = COALESCE($2::timestamptz, marca_dagua),
        proxima_varredura_em = COALESCE($3::timestamptz, proxima_varredura_em),
        intervalo_s = COALESCE($4, intervalo_s),
        falhas_seguidas = $5, ultimo_erro = $6, cobertura_incompleta = $7,
        ultima_varredura_em = CASE WHEN $8 THEN $10::timestamptz ELSE ultima_varredura_em END,
        estat = $9::jsonb, lease_ate = NULL
      WHERE cliente_conta_id = $1`,
    [
      Number(clienteContaId),
      marcaDaguaMs != null ? new Date(marcaDaguaMs).toISOString() : null,
      proximaMs != null ? new Date(proximaMs).toISOString() : null,
      intervaloS ?? null,
      falhasSeguidas || 0,
      erro ? String(erro).slice(0, 200) : null,
      !!coberturaIncompleta,
      !!varreu,
      JSON.stringify(estat || null),
      new Date(agoraMs).toISOString(),
    ]
  );
}

async function estadoDasContas(db, ids) {
  if (!(await tabelasDisponiveis(db))) return [];
  const { rows } = await db.query(
    `SELECT c.*, (SELECT count(*)::int FROM ${T_FILA} f WHERE f.cliente_conta_id = c.cliente_conta_id) AS fila,
            (SELECT count(*)::int FROM ${T_PEDIDOS} p WHERE p.cliente_conta_id = c.cliente_conta_id) AS pedidos,
            (SELECT count(*)::int FROM ${T_PEDIDOS} p WHERE p.cliente_conta_id = c.cliente_conta_id AND p.incorporado_import_id IS NULL) AS pendentes
       FROM ${T_CONTAS} c WHERE c.cliente_conta_id = ANY($1::int[]) ORDER BY c.cliente_conta_id`,
    [ids.map(Number)]
  );
  return rows;
}

async function ultimaAtualizacao(db, { clienteContaId }) {
  if (!(await tabelasDisponiveis(db))) return null;
  const { rows } = await db.query(
    `SELECT ultima_varredura_em, cobertura_incompleta, falhas_seguidas,
            (SELECT max(atualizado_em) FROM ${T_PEDIDOS} p WHERE p.cliente_conta_id = $1) AS ultimo_pedido_em
       FROM ${T_CONTAS} WHERE cliente_conta_id = $1`,
    [Number(clienteContaId)]
  );
  return rows[0] || null;
}

// Releitura de incompletos por falta de frete/receita de envio. O last_updated
// do pedido não muda quando só o envio muda, então sem isto a linha ficaria
// incompleta até o noturno. Só pedidos recentes, não incorporados, fora da
// fila, não verificados há `antesDeMs`.
async function incompletosSemFrete(db, { clienteContaId, antesDeMs, desdeData, limite }) {
  if (!(limite > 0)) return [];
  const { rows } = await db.query(
    `SELECT l.pedido_id FROM ${T_PEDIDOS} l
      WHERE l.cliente_conta_id = $1 AND l.qualidade = 'incompleto' AND l.incorporado_import_id IS NULL
        AND l.atualizado_em < $2::timestamptz AND l.data_pedido >= $3::date
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(l.motor->'componentes') c
                     WHERE c->>'tipo' IN ('frete_seller', 'receita_envio') AND c->'valor' = 'null'::jsonb)
        AND NOT EXISTS (SELECT 1 FROM ${T_FILA} f WHERE f.cliente_conta_id = l.cliente_conta_id AND f.pedido_id = l.pedido_id)
      ORDER BY l.atualizado_em ASC LIMIT $4`,
    [Number(clienteContaId), new Date(antesDeMs).toISOString(), desdeData, Number(limite)]
  );
  return rows.map((r) => String(r.pedido_id));
}

// Marca como verificada agora uma linha incompleta relida sem mudança
// (evita reler a mesma linha a cada ciclo).
async function tocarIncompletos(db, { clienteContaId, pedidoIds, agoraMs = Date.now() }) {
  if (!pedidoIds.length) return 0;
  const r = await db.query(
    `UPDATE ${T_PEDIDOS} SET atualizado_em = $3::timestamptz
      WHERE cliente_conta_id = $1 AND pedido_id = ANY($2::text[]) AND qualidade = 'incompleto' AND atualizado_em < $3::timestamptz`,
    [Number(clienteContaId), pedidoIds, new Date(agoraMs).toISOString()]
  );
  return r.rowCount || 0;
}

module.exports = {
  incompletosSemFrete,
  tocarIncompletos,
  tabelasDisponiveis,
  exigirTabelas,
  enfileirar,
  pegarFila,
  contarFila,
  concluirFila,
  adiarFila,
  upsertPedidos,
  digestsGravados,
  marcarIncorporados,
  limparIncorporados,
  lerParaLeitura,
  lerPorId,
  garantirContas,
  contasDevidas,
  adquirirLease,
  concluirConta,
  estadoDasContas,
  ultimaAtualizacao,
  T_PEDIDOS,
  T_FILA,
  T_CONTAS,
};
