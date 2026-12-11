// Persistência do fechamento Shopee via API (migration 20261211):
//   extração  = snapshot CRU da Shopee (gzip + sha256), imutável;
//   cálculo   = extração + base de custos congelada + ajustes + versão do
//               motor + impressão digital do resultado, imutável.
// O fechamento SALVO continua sendo uma entrega (entregas_cliente) que aponta
// para o cálculo. Nada aqui chama a Shopee.
//
// Leituras NUNCA disparam DDL: com a tabela ausente (antes do primeiro uso)
// respondem "nada gravado". Escritas garantem o schema antes.
const crypto = require("crypto");
const zlib = require("zlib");
const { ensureShopeeFechamentoApiSchema } = require("../../schema/schemaEnsure");

const FORMATO_SNAPSHOT = "shopee-api-snapshot/1";

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

// JSON com chaves ordenadas: a impressão do resultado não pode depender da
// ordem de inserção das chaves.
function stableStringify(valor) {
  if (valor === null || typeof valor !== "object") return JSON.stringify(valor === undefined ? null : valor);
  if (Array.isArray(valor)) return `[${valor.map(stableStringify).join(",")}]`;
  const chaves = Object.keys(valor).filter((k) => valor[k] !== undefined).sort();
  return `{${chaves.map((k) => `${JSON.stringify(k)}:${stableStringify(valor[k])}`).join(",")}}`;
}

// Impressão digital do resultado financeiro inteiro (summary, linhas, pedidos,
// produtos, pendências, custos ausentes). Mesmo snapshot + mesma base + mesmos
// ajustes + mesma versão do motor ⇒ mesma impressão.
function impressaoResultado(resultado) {
  const r = resultado || {};
  return sha256(
    stableStringify({
      summary: r.summary,
      detailedRows: r.detailedRows,
      orderRows: r.orderRows,
      productRows: r.productRows,
      pendencias: r.pendencias,
      unmatchedCosts: r.unmatchedCosts,
    })
  );
}

function compactar(objeto) {
  const json = Buffer.from(JSON.stringify(objeto), "utf8");
  return { gz: zlib.gzipSync(json, { level: 9 }), sha: sha256(json), bytes: json.length };
}

function descompactar(gz, shaEsperado) {
  const json = zlib.gunzipSync(gz);
  if (shaEsperado && sha256(json) !== shaEsperado) {
    const err = new Error("Integridade do registro gravado não confere (sha256).");
    err.statusCode = 500;
    err.code = "PERSISTENCIA_CORROMPIDA";
    throw err;
  }
  return JSON.parse(json.toString("utf8"));
}

async function tabelasExistem(db) {
  const r = await db.query("SELECT to_regclass('public.shopee_fechamento_extracoes') AS e, to_regclass('public.shopee_fechamento_calculos') AS c");
  return !!(r.rows[0] && r.rows[0].e && r.rows[0].c);
}

function metaExtracao(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    clienteContaId: Number(row.cliente_conta_id),
    competencia: row.competencia,
    app: row.app,
    shopId: row.shop_id,
    formato: row.formato,
    extraidoEm: row.extraido_em instanceof Date ? row.extraido_em.toISOString() : row.extraido_em,
    integral: row.integral === true,
    pedidosTotal: Number(row.pedidos_total),
    pedidosComFinanceiro: Number(row.pedidos_com_financeiro),
    sha256: row.snapshot_sha256,
    bytes: Number(row.snapshot_bytes),
    gravadoEm: row.criado_em instanceof Date ? row.criado_em.toISOString() : row.criado_em,
  };
}

const COLUNAS_META_EXTRACAO = `id, cliente_conta_id, competencia, app, shop_id, formato, extraido_em, integral,
  pedidos_total, pedidos_com_financeiro, snapshot_sha256, snapshot_bytes, criado_em`;

// "integral" = todos os pedidos listados entraram com detalhe e escrow, sem
// erro de extração e sem ser amostra — o mesmo critério que o motor usa para
// marcar EXTRACAO_INCOMPLETA / SNAPSHOT_AMOSTRA / EXTRACAO_* como bloqueantes.
function contagens(snapshot) {
  const cob = (snapshot && snapshot.cobertura) || {};
  const pedidos = Array.isArray(snapshot && snapshot.pedidos) ? snapshot.pedidos : [];
  const num = (v, alt) => (Number.isFinite(Number(v)) ? Number(v) : alt);
  const total = num(cob.pedidosListados, pedidos.length);
  const noSnapshot = num(cob.pedidosNoSnapshot, pedidos.length);
  const comFinanceiro = num(cob.comEscrow, pedidos.filter((p) => p && p.escrow).length);
  const comDetalhe = num(cob.comDetalhe, pedidos.filter((p) => p && p.detalhe).length);
  const semErros = !(Array.isArray(snapshot && snapshot.erros) && snapshot.erros.length) &&
    !(Array.isArray(cob.pedidosComErro) && cob.pedidosComErro.length);
  const integral = !(snapshot && snapshot.amostra) && semErros &&
    noSnapshot >= total && comDetalhe >= total && comFinanceiro >= total;
  return { total, comFinanceiro, integral };
}

async function gravarExtracao(db, { clienteContaId, competencia, app, shopId, snapshot, criadoPor = null }) {
  await ensureShopeeFechamentoApiSchema(db);
  const { gz, sha, bytes } = compactar(snapshot);
  const c = contagens(snapshot);
  const r = await db.query(
    `INSERT INTO shopee_fechamento_extracoes
       (cliente_conta_id, competencia, app, shop_id, formato, extraido_em, integral,
        pedidos_total, pedidos_com_financeiro, snapshot_gz, snapshot_sha256, snapshot_bytes, criado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING ${COLUNAS_META_EXTRACAO}`,
    [
      clienteContaId, competencia, app, shopId ? String(shopId) : null, FORMATO_SNAPSHOT,
      snapshot && snapshot.extraidoEm ? new Date(snapshot.extraidoEm) : new Date(),
      c.integral, c.total, c.comFinanceiro, gz, sha, bytes, criadoPor,
    ]
  );
  return metaExtracao(r.rows[0]);
}

async function ultimaExtracao(db, { clienteContaId, competencia }) {
  if (!(await tabelasExistem(db))) return null;
  const r = await db.query(
    `SELECT ${COLUNAS_META_EXTRACAO} FROM shopee_fechamento_extracoes
      WHERE cliente_conta_id = $1 AND competencia = $2
      ORDER BY criado_em DESC, id DESC LIMIT 1`,
    [clienteContaId, competencia]
  );
  return metaExtracao(r.rows[0]);
}

// Lê a extração COM o snapshot. Conta e competência fazem parte da chave: um
// id de outra Conta nunca é servido (isolamento, não só "existe").
async function lerExtracao(db, { id, clienteContaId, competencia }) {
  if (!(await tabelasExistem(db))) return null;
  const r = await db.query(
    `SELECT ${COLUNAS_META_EXTRACAO}, snapshot_gz FROM shopee_fechamento_extracoes
      WHERE id = $1 AND cliente_conta_id = $2 AND competencia = $3`,
    [id, clienteContaId, competencia]
  );
  const row = r.rows[0];
  if (!row) return null;
  return { meta: metaExtracao(row), snapshot: descompactar(row.snapshot_gz, row.snapshot_sha256) };
}

async function gravarCalculo(db, { extracaoId, clienteContaId, competencia, versaoCalculo, base, costRows, ajustes, resumo, resultadoSha256, criadoPor = null }) {
  await ensureShopeeFechamentoApiSchema(db);
  const custos = Array.isArray(costRows) ? compactar(costRows) : null;
  // Mesmo cálculo já gravado (ex.: o 1º salvar caiu no 409 de duplicidade e o
  // gestor confirmou "substituir"): reaproveita, não acumula linha órfã.
  const existente = await db.query(
    `SELECT id, criado_em FROM shopee_fechamento_calculos
      WHERE extracao_id = $1 AND cliente_conta_id = $2 AND resultado_sha256 = $3
        AND versao_calculo = $4 AND custos_sha256 IS NOT DISTINCT FROM $5
      ORDER BY id DESC LIMIT 1`,
    [extracaoId, clienteContaId, resultadoSha256, versaoCalculo, custos ? custos.sha : null]
  );
  if (existente.rows[0]) {
    const row = existente.rows[0];
    return { id: Number(row.id), criadoEm: row.criado_em instanceof Date ? row.criado_em.toISOString() : row.criado_em, reaproveitado: true };
  }
  const r = await db.query(
    `INSERT INTO shopee_fechamento_calculos
       (extracao_id, cliente_conta_id, competencia, versao_calculo, base_id, base_slug, base_nome,
        custos_gz, custos_sha256, ajustes_json, resumo_json, resultado_sha256, criado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING id, criado_em`,
    [
      extracaoId, clienteContaId, competencia, versaoCalculo,
      base && Number.isFinite(Number(base.id)) ? Number(base.id) : null,
      base ? base.slug || null : null, base ? base.nome || null : null,
      custos ? custos.gz : null, custos ? custos.sha : null,
      JSON.stringify(ajustes || {}), JSON.stringify(resumo || {}), resultadoSha256, criadoPor,
    ]
  );
  return { id: Number(r.rows[0].id), criadoEm: r.rows[0].criado_em instanceof Date ? r.rows[0].criado_em.toISOString() : r.rows[0].criado_em };
}

async function lerCalculo(db, { id, clienteContaId }) {
  if (!(await tabelasExistem(db))) return null;
  const r = await db.query(
    `SELECT id, extracao_id, cliente_conta_id, competencia, versao_calculo, base_id, base_slug, base_nome,
            custos_gz, custos_sha256, ajustes_json, resumo_json, resultado_sha256, criado_em
       FROM shopee_fechamento_calculos WHERE id = $1 AND cliente_conta_id = $2`,
    [id, clienteContaId]
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    extracaoId: Number(row.extracao_id),
    clienteContaId: Number(row.cliente_conta_id),
    competencia: row.competencia,
    versaoCalculo: row.versao_calculo,
    base: row.base_slug || row.base_id != null ? { id: row.base_id, slug: row.base_slug, nome: row.base_nome } : null,
    costRows: row.custos_gz ? descompactar(row.custos_gz, row.custos_sha256) : null,
    ajustes: row.ajustes_json || {},
    resumo: row.resumo_json || {},
    resultadoSha256: row.resultado_sha256,
    criadoEm: row.criado_em instanceof Date ? row.criado_em.toISOString() : row.criado_em,
  };
}

module.exports = {
  FORMATO_SNAPSHOT,
  stableStringify,
  impressaoResultado,
  gravarExtracao,
  ultimaExtracao,
  lerExtracao,
  gravarCalculo,
  lerCalculo,
};
