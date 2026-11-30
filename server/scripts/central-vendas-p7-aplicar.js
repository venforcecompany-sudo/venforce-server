#!/usr/bin/env node
// server/scripts/central-vendas-p7-aplicar.js
//
// P7 do piloto (doc 12 §12–14): aplica a migration ADITIVA dos componentes
// compactos (20261126 — só cria 2 tabelas vazias) SOMENTE se as condições
// técnicas estiverem satisfeitas, conferidas aqui mesmo, no banco:
//   1. reuso comprovado nas 3 contas piloto: em cada uma, um import publicado
//      de 2026-11 (orders_api, manifesto) com vínculos > 0;
//   2. paridade C1 nesses imports: pedidos lidos (próprios + vinculados, sem
//      repetição) = pedidosTotal do motor;
//   3. tabelas novas ausentes, ou já existentes e VAZIAS (reexecução segura);
//   4. backup recuperável confirmado por quem executa (aba Recovery do banco no
//      painel do Render): BACKUP_CONFIRMADO=sim. Sem isso, nada é aplicado.
// Nunca apaga nada. Saída: JSON; código 0 = aplicada (ou já aplicada e vazia),
// 2 = condição não satisfeita, 1 = erro.
//
//   uso: BACKUP_CONFIRMADO=sim node scripts/central-vendas-p7-aplicar.js [--conferir]
//        --conferir  só confere as condições (não aplica)

const fs = require("fs");
const path = require("path");

const CONTAS = [21, 41, 248];
const COMPETENCIA = "2026-11";
const MIGRATION = path.join(__dirname, "..", "sql", "migrations", "20261126_central_vendas_pedido_componentes.sql");
const TABELAS = ["central_vendas_componente_textos", "central_vendas_pedido_componentes"];

async function conferirReuso(db, contas = CONTAS) {
  const out = {};
  for (const conta of contas) {
    const { rows } = await db.query(
      `SELECT i.id, (i.resumo_json->>'pedidosTotal')::int AS motor,
              (SELECT count(*) FROM central_vendas_import_pedidos v WHERE v.import_id = i.id)::int AS vinculos,
              (SELECT count(*) FROM (SELECT p.id FROM central_vendas_pedidos p WHERE p.import_id = i.id
                                     UNION ALL SELECT v.pedido_row_id FROM central_vendas_import_pedidos v WHERE v.import_id = i.id) t)::int AS lidos,
              (SELECT count(DISTINCT t.id) FROM (SELECT p.id FROM central_vendas_pedidos p WHERE p.import_id = i.id
                                     UNION ALL SELECT v.pedido_row_id FROM central_vendas_import_pedidos v WHERE v.import_id = i.id) t(id))::int AS distintos
         FROM central_vendas_imports i
        WHERE i.cliente_conta_id = $1 AND i.competencia = $2 AND i.fonte = 'orders_api'
          AND i.publication_status = 'published' AND i.payload_json->>'formato' = 'cv_sync_manifesto_v1'
        ORDER BY i.id DESC LIMIT 1`,
      [conta, COMPETENCIA]
    );
    const r = rows[0] || null;
    out[conta] = r
      ? { importId: Number(r.id), vinculos: r.vinculos, lidos: r.lidos, distintos: r.distintos, motor: r.motor,
          reuso: r.vinculos > 0, c1: r.lidos === r.motor && r.distintos === r.lidos }
      : { importId: null, reuso: false, c1: false };
  }
  return out;
}

async function estadoTabelas(db) {
  const out = {};
  for (const t of TABELAS) {
    const { rows: [e] } = await db.query("SELECT to_regclass($1) IS NOT NULL AS existe", [`public.${t}`]);
    let linhas = null;
    if (e.existe) linhas = Number((await db.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n);
    out[t] = { existe: e.existe, linhas };
  }
  return out;
}

function avaliar({ reuso, tabelas, backupConfirmado }) {
  const motivos = [];
  for (const [conta, r] of Object.entries(reuso)) {
    if (!r.reuso) motivos.push(`conta ${conta}: reuso ainda não comprovado (import ${r.importId ?? "—"} sem vínculos)`);
    if (r.importId && !r.c1) motivos.push(`conta ${conta}: paridade C1 falhou no import ${r.importId} (lidos ${r.lidos}, distintos ${r.distintos}, motor ${r.motor})`);
  }
  for (const [t, e] of Object.entries(tabelas)) if (e.existe && e.linhas > 0) motivos.push(`${t} já existe com ${e.linhas} linhas: nada a aplicar`);
  if (!backupConfirmado) motivos.push("backup recuperável não confirmado: confira a aba Recovery do banco no painel do Render e rode com BACKUP_CONFIRMADO=sim");
  return { ok: motivos.length === 0, motivos };
}

async function main(argv = process.argv.slice(2), env = process.env, { contas = CONTAS } = {}) {
  const pool = require("../config/database");
  const relatorio = { etapa: "p7", em: new Date().toISOString() };
  try {
    relatorio.reuso = await conferirReuso(pool, contas);
    relatorio.tabelasAntes = await estadoTabelas(pool);
    relatorio.avaliacao = avaliar({ reuso: relatorio.reuso, tabelas: relatorio.tabelasAntes, backupConfirmado: String(env.BACKUP_CONFIRMADO || "").toLowerCase() === "sim" });
    if (argv.includes("--conferir") || !relatorio.avaliacao.ok) {
      relatorio.aplicada = false;
      console.log(JSON.stringify(relatorio, null, 2));
      return relatorio.avaliacao.ok ? 0 : 2;
    }
    const jaExiste = Object.values(relatorio.tabelasAntes).every((e) => e.existe);
    if (!jaExiste) await pool.query(fs.readFileSync(MIGRATION, "utf8"));
    relatorio.tabelasDepois = await estadoTabelas(pool);
    relatorio.aplicada = Object.values(relatorio.tabelasDepois).every((e) => e.existe && e.linhas === 0);
    relatorio.jaExistia = jaExiste;
    console.log(JSON.stringify(relatorio, null, 2));
    return relatorio.aplicada ? 0 : 1;
  } finally {
    await pool.end().catch(() => {});
  }
}

module.exports = { conferirReuso, estadoTabelas, avaliar, main, CONTAS, TABELAS };

if (require.main === module) {
  main().then((c) => process.exit(c), (err) => { console.error(err?.message || err); process.exit(1); });
}
