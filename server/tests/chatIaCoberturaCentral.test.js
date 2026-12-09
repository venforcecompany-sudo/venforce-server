// server/tests/chatIaCoberturaCentral.test.js
//
// Cobertura da Central por dia (Fase 2) sem Postgres e sem rede: o pool é
// mockado por marcador SQL e as funções PURAS são exercitadas direto.
//
// Cobre: Red Fish (fim da cobertura → ao vivo), DM atrasada, escolha do melhor
// published (mais dias, depois published_at, depois id), cobertura começando
// no meio do mês, legacy (sozinho e com published), virada de ano, condição de
// conta (0/1/2 contas), UMA query só de dados (sem escrita) e DATE local.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");
const {
  carregarCoberturaCentral,
  montarCoberturaPorDia,
  segmentarPorFonte,
} = require("../services/chatIa/readers/coberturaCentral");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

// ── Mock do pool ────────────────────────────────────────────────────────────
const ESCRITA = /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE)\b/i;
let rowsDaConsulta = [];
const sqlLog = [];

function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ").trim();
  if (ESCRITA.test(q)) throw new Error(`SQL de escrita proibido no chat: ${q}`);
  sqlLog.push({ sql: q, params: [...params] });
  if (q.includes("chatIa:COBERTURA_CENTRAL")) return { rows: rowsDaConsulta };
  throw new Error(`query inesperada: ${q}`);
}

function preparar(rows) {
  rowsDaConsulta = rows;
  sqlLog.length = 0;
}

function consultaDados() {
  return sqlLog.find((x) => x.sql.includes("chatIa:COBERTURA_CENTRAL")) || null;
}

function chavesDias(dias) {
  return Object.keys(dias || {}).sort();
}

// ── Linhas de central_vendas_imports ────────────────────────────────────────
function publicado({ id, competencia, de, ate, publicadoEm = "2026-01-10T12:00:00.000Z" }) {
  return {
    id,
    competencia,
    publication_status: "published",
    coverage_date_from: de,
    coverage_date_to: ate,
    published_at: publicadoEm,
    created_at: "2026-01-09T12:00:00.000Z",
  };
}

function legado({ id, competencia, createdAt = "2026-01-10T12:00:00.000Z" }) {
  return {
    id,
    competencia,
    publication_status: "legacy",
    coverage_date_from: null,
    coverage_date_to: null,
    published_at: null,
    created_at: createdAt,
  };
}

const RED_FISH = { id: 1, slug: "red-fish" };

async function run() {
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  try {
    // ── 1. Red Fish: published de dezembro cobre só 01..02/12 ──────────────
    {
      preparar([publicado({ id: 11, competencia: "2026-12", de: "2026-12-01", ate: "2026-12-02", publicadoEm: "2026-12-06T12:00:00.000Z" })]);
      const r = await carregarCoberturaCentral({ cliente: RED_FISH, conta: null, de: "2026-12-01", ate: "2026-12-03" });
      ok("1: dias cobertos 01..02/12", JSON.stringify(chavesDias(r.dias)) === JSON.stringify(["2026-12-01", "2026-12-02"]));
      ok("1: dia 01/12 é do import 11, não legado", r.dias["2026-12-01"].importId === 11 && r.dias["2026-12-01"].legado === false);
      ok("1: dia 03/12 fora da Central", r.dias["2026-12-03"] === undefined);
      ok("1: segmentos central 01..02 / ao vivo 03..03",
        JSON.stringify(r.segmentos) === JSON.stringify([
          { fonte: "central", de: "2026-12-01", ate: "2026-12-02" },
          { fonte: "ao_vivo", de: "2026-12-03", ate: "2026-12-03" },
        ]));
      ok("1: publicadoEm é o published_at do import usado", r.publicadoEm === "2026-12-06T12:00:00.000Z");
      ok("1: params [slug, competência de, competência ate]", JSON.stringify(consultaDados().params) === JSON.stringify(["red-fish", "2026-12", "2026-12"]));
    }

    // ── 2. DM atrasada: novembro coberto até 17; dezembro sem import ────────
    {
      preparar([
        publicado({ id: 21, competencia: "2025-11", de: "2025-11-01", ate: "2025-11-17", publicadoEm: "2025-11-18T09:00:00.000Z" }),
        publicado({ id: 22, competencia: "2025-11", de: "2025-11-01", ate: "2025-11-10", publicadoEm: "2025-12-20T09:00:00.000Z" }),
      ]);
      const r = await carregarCoberturaCentral({ cliente: { id: 2, slug: "dm" }, conta: null, de: "2025-11-01", ate: "2025-12-03" });
      ok("2: central 01..17/11 (id 22 perde: cobre menos dias)", chavesDias(r.dias).length === 17
        && r.dias["2025-11-01"].importId === 21 && r.dias["2025-11-17"].importId === 21);
      ok("2: 18/11 em diante não é Central", r.dias["2025-11-18"] === undefined && r.dias["2025-12-01"] === undefined);
      ok("2: segmentos central 01..17/11 / ao vivo 18/11..03/12",
        JSON.stringify(r.segmentos) === JSON.stringify([
          { fonte: "central", de: "2025-11-01", ate: "2025-11-17" },
          { fonte: "ao_vivo", de: "2025-11-18", ate: "2025-12-03" },
        ]));
      ok("2: publicadoEm do published escolhido", r.publicadoEm === "2025-11-18T09:00:00.000Z");
    }

    // ── 3. Mês inteiro: dois published de cobertura igual → published_at ───
    {
      preparar([
        publicado({ id: 31, competencia: "2026-11", de: "2026-11-01", ate: "2026-11-30", publicadoEm: "2026-12-01T08:00:00.000Z" }),
        publicado({ id: 32, competencia: "2026-11", de: "2026-11-01", ate: "2026-11-30", publicadoEm: "2026-12-02T08:00:00.000Z" }),
      ]);
      const r = await carregarCoberturaCentral({ cliente: { id: 3, slug: "loja" }, conta: null, de: "2026-11-01", ate: "2026-11-30" });
      ok("3: mês inteiro coberto (30 dias)", chavesDias(r.dias).length === 30);
      ok("3: vence o published_at mais recente (import 32)", r.dias["2026-11-01"].importId === 32 && r.dias["2026-11-30"].importId === 32);
      ok("3: segmento único central", JSON.stringify(r.segmentos) === JSON.stringify([{ fonte: "central", de: "2026-11-01", ate: "2026-11-30" }]));

      preparar([
        publicado({ id: 33, competencia: "2026-11", de: "2026-11-01", ate: "2026-11-30", publicadoEm: "2026-12-02T08:00:00.000Z" }),
        publicado({ id: 34, competencia: "2026-11", de: "2026-11-01", ate: "2026-11-30", publicadoEm: "2026-12-02T08:00:00.000Z" }),
      ]);
      const r2 = await carregarCoberturaCentral({ cliente: { id: 3, slug: "loja" }, conta: null, de: "2026-11-01", ate: "2026-11-30" });
      ok("3: empate total → id maior (import 34)", r2.dias["2026-11-15"].importId === 34);
    }

    // ── 4. Cobertura começando no meio do mês ──────────────────────────────
    {
      preparar([publicado({ id: 41, competencia: "2026-11", de: "2026-11-20", ate: "2026-11-30" })]);
      const r = await carregarCoberturaCentral({ cliente: { id: 4, slug: "meio" }, conta: null, de: "2026-11-01", ate: "2026-11-30" });
      ok("4: central só 20..30/11", chavesDias(r.dias).length === 11 && r.dias["2026-11-20"].importId === 41 && r.dias["2026-11-19"] === undefined);
      ok("4: segmentos ao vivo 01..19 + central 20..30",
        JSON.stringify(r.segmentos) === JSON.stringify([
          { fonte: "ao_vivo", de: "2026-11-01", ate: "2026-11-19" },
          { fonte: "central", de: "2026-11-20", ate: "2026-11-30" },
        ]));
    }

    // ── 5. Legacy ──────────────────────────────────────────────────────────
    {
      preparar([legado({ id: 51, competencia: "2026-10" })]);
      const r = await carregarCoberturaCentral({ cliente: { id: 5, slug: "anti" }, conta: null, de: "2026-10-01", ate: "2026-10-31" });
      ok("5a: legacy sozinho cobre o mês inteiro", chavesDias(r.dias).length === 31 && r.dias["2026-10-01"].importId === 51);
      ok("5a: dias legado = true", Object.values(r.dias).every((d) => d.legado === true));
      ok("5a: segmento único central", JSON.stringify(r.segmentos) === JSON.stringify([{ fonte: "central", de: "2026-10-01", ate: "2026-10-31" }]));
      ok("5a: publicadoEm null (legacy)", r.publicadoEm === null);
    }
    {
      preparar([
        legado({ id: 52, competencia: "2026-10", createdAt: "2026-11-05T10:00:00.000Z" }),
        publicado({ id: 53, competencia: "2026-10", de: "2026-10-10", ate: "2026-10-20", publicadoEm: "2026-11-01T10:00:00.000Z" }),
      ]);
      const r = await carregarCoberturaCentral({ cliente: { id: 5, slug: "anti" }, conta: null, de: "2026-10-01", ate: "2026-10-31" });
      ok("5b: published intersecta → vale o published (10..20)", chavesDias(r.dias).length === 11
        && r.dias["2026-10-10"].importId === 53 && r.dias["2026-10-10"].legado === false);
      ok("5b: legacy não preenche o resto",
        JSON.stringify(r.segmentos) === JSON.stringify([
          { fonte: "ao_vivo", de: "2026-10-01", ate: "2026-10-09" },
          { fonte: "central", de: "2026-10-10", ate: "2026-10-20" },
          { fonte: "ao_vivo", de: "2026-10-21", ate: "2026-10-31" },
        ]));
    }
    {
      preparar([
        legado({ id: 54, competencia: "2026-09" }),
        publicado({ id: 55, competencia: "2026-09", de: "2026-09-25", ate: "2026-09-30" }),
      ]);
      const r = await carregarCoberturaCentral({ cliente: { id: 5, slug: "anti" }, conta: null, de: "2026-09-01", ate: "2026-09-20" });
      ok("5c: published não intersecta a fatia → legacy cobre tudo", chavesDias(r.dias).length === 20
        && r.dias["2026-09-01"].importId === 54 && r.dias["2026-09-01"].legado === true);
    }

    // ── 6. Virada de ano, várias competências ──────────────────────────────
    {
      preparar([
        publicado({ id: 61, competencia: "2025-10", de: "2025-10-01", ate: "2025-10-31", publicadoEm: "2025-11-02T10:00:00.000Z" }),
        publicado({ id: 62, competencia: "2025-11", de: "2025-11-01", ate: "2025-11-15", publicadoEm: "2025-11-16T10:00:00.000Z" }),
        legado({ id: 63, competencia: "2025-12", createdAt: "2026-01-02T10:00:00.000Z" }),
        publicado({ id: 64, competencia: "2026-01", de: "2026-01-01", ate: "2026-01-05", publicadoEm: "2026-01-06T10:00:00.000Z" }),
      ]);
      const r = await carregarCoberturaCentral({ cliente: { id: 6, slug: "virada" }, conta: null, de: "2025-10-15", ate: "2026-01-10" });
      ok("6: 68 dias cobertos (17+15+31+5)", chavesDias(r.dias).length === 68);
      ok("6: outubro recortado em 15..31", r.dias["2025-10-14"] === undefined && r.dias["2025-10-15"].importId === 61);
      ok("6: novembro central até 15", r.dias["2025-11-15"].importId === 62 && r.dias["2025-11-16"] === undefined);
      ok("6: dezembro legacy inteiro", r.dias["2025-12-01"].legado === true && r.dias["2025-12-31"].importId === 63);
      ok("6: janeiro só 01..05", r.dias["2026-01-05"].importId === 64 && r.dias["2026-01-06"] === undefined);
      ok("6: 4 segmentos contíguos cobrindo o pedido",
        JSON.stringify(r.segmentos) === JSON.stringify([
          { fonte: "central", de: "2025-10-15", ate: "2025-11-15" },
          { fonte: "ao_vivo", de: "2025-11-16", ate: "2025-11-30" },
          { fonte: "central", de: "2025-12-01", ate: "2026-01-05" },
          { fonte: "ao_vivo", de: "2026-01-06", ate: "2026-01-10" },
        ]));
      ok("6: publicadoEm = maior published_at usado", r.publicadoEm === "2026-01-06T10:00:00.000Z");
    }

    // ── 7. Condição de conta ───────────────────────────────────────────────
    {
      preparar([]);
      await carregarCoberturaCentral({ cliente: { id: 42, slug: "Cli-Com-Conta" }, conta: null, de: "2025-11-01", ate: "2025-12-31" });
      const q = consultaDados();
      ok("7a: conta null → cliente_conta_id IS NULL", q.sql.includes("cliente_conta_id IS NULL"));
      ok("7a: params sem $4", JSON.stringify(q.params) === JSON.stringify(["cli-com-conta", "2025-11", "2025-12"]));
    }
    {
      let chamadaListar = null;
      const deps1 = {
        listarContasMeli: async (clienteId, db) => { chamadaListar = { clienteId, db }; return [{ id: 900 }]; },
      };
      preparar([]);
      await carregarCoberturaCentral({ cliente: { id: 42, slug: "cli-com-conta" }, conta: { id: 7 }, de: "2025-11-01", ate: "2025-12-31" }, deps1);
      const q = consultaDados();
      ok("7b: 1 conta ativa → (cliente_conta_id = $4 OR cliente_conta_id IS NULL)",
        q.sql.includes("(cliente_conta_id = $4 OR cliente_conta_id IS NULL)"));
      ok("7b: $4 é conta.id e cliente.id vai ao listarContasMeli",
        q.params.length === 4 && q.params[3] === 7 && chamadaListar.clienteId === 42 && chamadaListar.db === pool);
    }
    {
      const deps2 = { listarContasMeli: async () => [{ id: 1 }, { id: 2 }] };
      preparar([]);
      await carregarCoberturaCentral({ cliente: { id: 42, slug: "cli-com-conta" }, conta: { id: 7 }, de: "2025-11-01", ate: "2025-12-31" }, deps2);
      const q = consultaDados();
      ok("7c: 2 contas → sem OR legado", q.sql.includes("cliente_conta_id = $4") && !q.sql.includes("OR cliente_conta_id IS NULL"));
      ok("7c: params [slug, comp, comp, conta]", JSON.stringify(q.params) === JSON.stringify(["cli-com-conta", "2025-11", "2025-12", 7]));
    }

    // ── 8. Sem escrita e UMA query de dados ────────────────────────────────
    {
      let bloqueou = false;
      try { mock("UPDATE central_vendas_imports SET status = 'x'", []); } catch { bloqueou = true; }
      ok("8: mock rejeita UPDATE (guarda do teste ativa)", bloqueou);

      preparar([publicado({ id: 81, competencia: "2026-12", de: "2026-12-01", ate: "2026-12-31" })]);
      const r = await carregarCoberturaCentral({ cliente: { id: 8, slug: "sem-escrita" }, conta: null, de: "2026-12-01", ate: "2026-12-31" });
      const dados = sqlLog.filter((x) => x.sql.includes("chatIa:COBERTURA_CENTRAL"));
      ok("8: exatamente 1 query de dados", dados.length === 1);
      ok("8: SELECT sem payload_json", !/payload_json/i.test(dados[0].sql));
      ok("8: cobertura ok", r.dias["2026-12-31"].importId === 81);
    }

    // ── 9. DATE do pg como Date local não desloca o dia ────────────────────
    {
      preparar([publicado({
        id: 91,
        competencia: "2026-12",
        de: new Date(2026, 11, 2),
        ate: new Date(2026, 11, 3),
        publicadoEm: "2026-12-04T10:00:00.000Z",
      })]);
      const r = await carregarCoberturaCentral({ cliente: { id: 9, slug: "date-local" }, conta: null, de: "2026-12-01", ate: "2026-12-04" });
      ok("9: Date local vira 02..03/12 (sem toISOString)", JSON.stringify(chavesDias(r.dias)) === JSON.stringify(["2026-12-02", "2026-12-03"]));
      ok("9: segmentos ao vivo 01 / central 02..03 / ao vivo 04",
        JSON.stringify(r.segmentos) === JSON.stringify([
          { fonte: "ao_vivo", de: "2026-12-01", ate: "2026-12-01" },
          { fonte: "central", de: "2026-12-02", ate: "2026-12-03" },
          { fonte: "ao_vivo", de: "2026-12-04", ate: "2026-12-04" },
        ]));
    }

    // ── Funções puras direto ───────────────────────────────────────────────
    {
      const dias = montarCoberturaPorDia({
        de: "2026-12-02",
        ate: "2026-12-04",
        rows: [publicado({ id: 95, competencia: "2026-12", de: "2026-11-20", ate: "2026-12-10" })],
      });
      ok("puro: montar recorta a cobertura em [de, ate]", JSON.stringify(chavesDias(dias)) === JSON.stringify(["2026-12-02", "2026-12-03", "2026-12-04"]));
      ok("puro: segmentar cobre [de, ate] inteiro",
        JSON.stringify(segmentarPorFonte({ de: "2026-12-01", ate: "2026-12-03", dias: { "2026-12-02": { importId: 1 } } }))
        === JSON.stringify([
          { fonte: "ao_vivo", de: "2026-12-01", ate: "2026-12-01" },
          { fonte: "central", de: "2026-12-02", ate: "2026-12-02" },
          { fonte: "ao_vivo", de: "2026-12-03", ate: "2026-12-03" },
        ]));
      ok("puro: range invertido devolve vazio", Object.keys(montarCoberturaPorDia({ de: "2026-12-03", ate: "2026-12-01", rows: [] })).length === 0
        && segmentarPorFonte({ de: "2026-12-03", ate: "2026-12-01", dias: {} }).length === 0);
    }

    console.log(`\nchatIaCoberturaCentral: ${checks} checks ok`);
  } finally {
    pool.query = original;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
