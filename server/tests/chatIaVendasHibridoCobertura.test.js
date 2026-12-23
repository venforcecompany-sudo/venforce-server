// server/tests/chatIaVendasHibridoCobertura.test.js
//
// CORRECOES-2 — o leitor híbrido passa a sinalizar o que antes era silencioso:
//   - `coberturaNaoComprovada`: dia oficial (< hoje) cujo import não tem
//     coverage_date_* contendo o dia ou foi publicado antes do fim do dia;
//   - `completudeOficial`: completude do payload oficial quando não "complete".
// Sem Postgres e sem rede: deps fakes injetadas (mesmo padrão de
// chatIaVendasHibrido.test.js). Garante também que diasPorFonte/fontes/pedidos/
// incompleto continuam iguais aos de antes.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const { carregarVendasHibrido } = require("../services/chatIa/readers/vendasHibrido");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
function igual(label, atual, esperado) {
  ok(label, JSON.stringify(atual) === JSON.stringify(esperado));
}

const CLIENTE = { id: 1, slug: "cli-teste", nome: "Cliente Teste" };
const CONTA = { id: 101, nome: "Loja Teste", external_account_id: "555" };
const AGORA = Date.parse("2026-12-03T12:05:00.000Z");

function pedido(data, valor = 10) {
  return { data, valor, status: "pago", confianca: "confiavel" };
}

function diasDe(de, ate) {
  const out = [];
  for (let t = Date.parse(`${de}T00:00:00Z`); t <= Date.parse(`${ate}T00:00:00Z`); t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

function importRow({ id = 1, competencia = "2026-12", de = null, ate = null, publishedAt = undefined, createdAt = undefined } = {}) {
  const imp = { id, competencia };
  if (de !== null) imp.coverage_date_from = de;
  if (ate !== null) imp.coverage_date_to = ate;
  if (publishedAt !== undefined) imp.published_at = publishedAt;
  if (createdAt !== undefined) imp.created_at = createdAt;
  return imp;
}

function snapshotCom(imports, { pedidos = [], completude = undefined } = {}) {
  return {
    importacao: imports[0] || null,
    imports,
    pedidos,
    itens: [],
    componentes: [],
    produtos: {},
    ...(completude !== undefined ? { completude } : {}),
  };
}

function criarDeps({ segmentos = [], centralPorFaixa = {}, aoVivo = null, agora = AGORA } = {}) {
  const centralCalls = [];
  const deps = {
    centralVendas: {
      async resolveRangeContext(slug, opts) {
        centralCalls.push({ slug, ...opts });
        const chave = `${opts.dateFrom}|${opts.dateTo}`;
        const valor = centralPorFaixa[chave];
        if (!valor || valor.snapshot === null) {
          return { cliente: { ...CLIENTE, slug }, context: null, snapshot: null, dateFrom: opts.dateFrom, dateTo: opts.dateTo };
        }
        return {
          cliente: { ...CLIENTE, slug },
          context: null,
          snapshot: valor.snapshot,
          dateFrom: opts.dateFrom,
          dateTo: opts.dateTo,
        };
      },
    },
    buildPayloadFromRange(cliente, range, snapshot) {
      if (!snapshot) return { pedidos: [], produtos: {}, motor: { importId: null }, completude: null };
      return {
        pedidos: snapshot.pedidos || [],
        produtos: snapshot.produtos || {},
        motor: { importId: snapshot.importacao ? (snapshot.importacao.id ?? null) : null },
        completude: snapshot.completude !== undefined ? snapshot.completude : null,
      };
    },
    carregarCoberturaCentral: async () => ({ dias: {}, segmentos, publicadoEm: null }),
    carregarPedidosAoVivo: async () => aoVivo || {
      pedidos: [],
      diasCobertos: [],
      semDado: [],
      incompleto: false,
      motivoIncompleto: null,
      consultadoEm: null,
      paginas: 0,
    },
    agora: () => agora,
  };
  return { deps, centralCalls };
}

async function run() {
  // ── 1. import com cobertura e publicado depois → [] ──────────────────────
  {
    const imports = [
      importRow({
        id: 1, competencia: "2026-12", de: "2026-12-01", ate: "2026-12-03",
        publishedAt: "2026-12-04T12:00:00.000Z",
      }),
    ];
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-03" }],
      centralPorFaixa: {
        "2026-12-01|2026-12-03": { snapshot: snapshotCom(imports, { pedidos: [pedido("2026-12-01", 100)] }) },
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-03", hoje: "2026-12-03" },
      deps
    );
    igual("1: cobertura e publicação posterior → []", r.coberturaNaoComprovada, []);
    ok("1: campo completudeOficial presente e null", Object.prototype.hasOwnProperty.call(r, "completudeOficial")
      && r.completudeOficial === null);
    ok("1: diasPorFonte/pedidos/incompleto inalterados", r.diasPorFonte["2026-12-01"] === "central"
      && r.diasPorFonte["2026-12-02"] === "central"
      && r.pedidos.length === 1 && r.pedidos[0].fonte === "central"
      && r.incompleto === false);
  }
  {
    // created_at como fallback de published_at
    const imports = [
      importRow({ id: 2, competencia: "2026-12", de: "2026-12-01", ate: "2026-12-02", createdAt: "2026-12-03T15:00:00.000Z" }),
    ];
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-02" }],
      centralPorFaixa: { "2026-12-01|2026-12-02": { snapshot: snapshotCom(imports) } },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-02", hoje: "2026-12-03" },
      deps
    );
    igual("1b: sem published_at usa created_at posterior → []", r.coberturaNaoComprovada, []);
  }

  // ── 2. legacy sem cobertura → import_sem_cobertura no período ────────────
  {
    const imports = [importRow({ id: 3, competencia: "2026-12", createdAt: "2026-12-03T15:00:00.000Z" })];
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-02" }],
      centralPorFaixa: { "2026-12-01|2026-12-02": { snapshot: snapshotCom(imports, { pedidos: [pedido("2026-12-01")] }) } },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-02", hoje: "2026-12-03" },
      deps
    );
    igual("2: legacy sem coverage_date_* → faixa do período import_sem_cobertura", r.coberturaNaoComprovada, [
      { de: "2026-12-01", ate: "2026-12-02", motivo: "import_sem_cobertura" },
    ]);
    ok("2: dias seguem central (comportamento antigo preservado)", r.diasPorFonte["2026-12-01"] === "central"
      && r.diasPorFonte["2026-12-02"] === "central"
      && JSON.stringify(r.fontes.central) === JSON.stringify({ de: "2026-12-01", ate: "2026-12-02", dias: 2 })
      && r.pedidos.length === 1 && r.incompleto === false);
  }

  // ── 3. cobertura até dia 20 publicada dia 10 às 12h ──────────────────────
  {
    const imports = [
      importRow({
        id: 4, competencia: "2026-11", de: "2026-11-01", ate: "2026-11-20",
        publishedAt: "2026-11-10T15:00:00.000Z",
      }),
    ];
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-11-01", ate: "2026-11-25" }],
      centralPorFaixa: { "2026-11-01|2026-11-25": { snapshot: snapshotCom(imports) } },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-11-01", ate: "2026-11-25", hoje: "2026-11-25" },
      deps
    );
    igual("3: dias 10..20 publicados antes do fim do dia; 1..9 comprovados", r.coberturaNaoComprovada, [
      { de: "2026-11-10", ate: "2026-11-20", motivo: "publicado_antes_do_fim_do_dia" },
    ]);
    ok("3: dias 01..20 continuam central e 21..25 sem_dado (inalterado)",
      diasDe("2026-11-01", "2026-11-20").every((d) => r.diasPorFonte[d] === "central")
      && diasDe("2026-11-21", "2026-11-25").every((d) => r.diasPorFonte[d] === "sem_dado"));
  }

  // ── 4. publicado 02:00 UTC do dia seguinte (23h em SP) → não comprovado ──
  {
    const imports = [
      importRow({
        id: 5, competencia: "2026-12", de: "2026-12-01", ate: "2026-12-01",
        publishedAt: "2026-12-02T02:00:00.000Z",
      }),
    ];
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-01" }],
      centralPorFaixa: { "2026-12-01|2026-12-01": { snapshot: snapshotCom(imports) } },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-01", hoje: "2026-12-03" },
      deps
    );
    igual("4: 02:00 UTC do dia seguinte ainda é 23h SP do dia → não comprovado", r.coberturaNaoComprovada, [
      { de: "2026-12-01", ate: "2026-12-01", motivo: "publicado_antes_do_fim_do_dia" },
    ]);
  }
  {
    const imports = [
      importRow({
        id: 6, competencia: "2026-12", de: "2026-12-01", ate: "2026-12-01",
        publishedAt: "2026-12-02T03:00:00.000Z",
      }),
    ];
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-01" }],
      centralPorFaixa: { "2026-12-01|2026-12-01": { snapshot: snapshotCom(imports) } },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-01", hoje: "2026-12-03" },
      deps
    );
    igual("4b: 03:00 UTC do dia seguinte (00h SP) → comprovado", r.coberturaNaoComprovada, []);
  }

  // ── 5. hoje nunca entra ──────────────────────────────────────────────────
  {
    const imports = [importRow({ id: 7, competencia: "2026-12", createdAt: "2026-12-03T15:00:00.000Z" })];
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-02", ate: "2026-12-03" }],
      centralPorFaixa: { "2026-12-02|2026-12-03": { snapshot: snapshotCom(imports) } },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-02", ate: "2026-12-03", hoje: "2026-12-03" },
      deps
    );
    igual("5: hoje (03/12) fica fora; só o dia anterior aparece", r.coberturaNaoComprovada, [
      { de: "2026-12-02", ate: "2026-12-02", motivo: "import_sem_cobertura" },
    ]);
  }
  {
    const imports = [importRow({ id: 8, competencia: "2026-12" })];
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-03", ate: "2026-12-03" }],
      centralPorFaixa: { "2026-12-03|2026-12-03": { snapshot: snapshotCom(imports) } },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-03", ate: "2026-12-03", hoje: "2026-12-03" },
      deps
    );
    igual("5b: período só com hoje → []", r.coberturaNaoComprovada, []);
  }

  // ── 6. dois meses: um bom e um legacy ────────────────────────────────────
  {
    const importsOut = [
      importRow({
        id: 11, competencia: "2026-10", de: "2026-10-30", ate: "2026-10-31",
        publishedAt: "2026-11-01T12:00:00.000Z",
      }),
    ];
    const importsNov = [importRow({ id: 12, competencia: "2026-11", createdAt: "2026-11-10T12:00:00.000Z" })];
    const { deps, centralCalls } = criarDeps({
      segmentos: [
        { fonte: "central", de: "2026-10-30", ate: "2026-10-31" },
        { fonte: "central", de: "2026-11-01", ate: "2026-11-03" },
      ],
      centralPorFaixa: {
        "2026-10-30|2026-10-31": { snapshot: snapshotCom(importsOut, { pedidos: [pedido("2026-10-30", 20)] }) },
        "2026-11-01|2026-11-03": { snapshot: snapshotCom(importsNov, { pedidos: [pedido("2026-11-02", 30)] }) },
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-10-30", ate: "2026-11-03", hoje: "2026-12-03" },
      deps
    );
    ok("6: duas consultas à Central (uma por trecho)", centralCalls.length === 2);
    igual("6: outubro comprovado; novembro legacy → import_sem_cobertura", r.coberturaNaoComprovada, [
      { de: "2026-11-01", ate: "2026-11-03", motivo: "import_sem_cobertura" },
    ]);
    ok("6: diasPorFonte/pedidos/incompleto iguais aos de antes",
      diasDe("2026-10-30", "2026-11-03").every((d) => r.diasPorFonte[d] === "central")
      && r.pedidos.length === 2
      && r.pedidos.filter((p) => p.fonte === "central").length === 2
      && JSON.stringify(r.fontes.central) === JSON.stringify({ de: "2026-10-30", ate: "2026-11-03", dias: 5 })
      && r.incompleto === false && r.fontes.sem_dado.length === 0);
  }

  // ── 7. completude: partial/failed → campo; complete/ausente → null ───────
  {
    const de = "2026-12-01";
    const ate = "2026-12-02";
    const imports = [
      importRow({ id: 21, competencia: "2026-12", de, ate, publishedAt: "2026-12-03T15:00:00.000Z" }),
    ];
    async function rodar(completude) {
      const { deps } = criarDeps({
        segmentos: [{ fonte: "central", de, ate }],
        centralPorFaixa: { [`${de}|${ate}`]: { snapshot: snapshotCom(imports, { completude }) } },
      });
      return carregarVendasHibrido({ cliente: CLIENTE, conta: CONTA, de, ate, hoje: "2026-12-03" }, deps);
    }
    const rPartial = await rodar({ status: "partial", fontesIncompletas: ["claims", "shipments"] });
    igual("7: completude partial → campo com status e fontes", rPartial.completudeOficial, {
      status: "partial", fontesIncompletas: ["claims", "shipments"],
    });
    const rFailed = await rodar({ status: "failed", fontesIncompletas: ["orders", { id: 99 }, null] });
    igual("7b: failed mantém só nomes de fontes (sem id interno)", rFailed.completudeOficial, {
      status: "failed", fontesIncompletas: ["orders"],
    });
    const rComplete = await rodar({ status: "complete", fontesIncompletas: [] });
    ok("7c: completude complete → null", rComplete.completudeOficial === null);
    const rAusente = await rodar(undefined);
    ok("7d: completude ausente → null", rAusente.completudeOficial === null);
    ok("7e: campos antigos preservados com completude",
      rPartial.diasPorFonte[de] === "central" && rPartial.diasPorFonte[ate] === "central"
      && rPartial.incompleto === false && Array.isArray(rPartial.pedidos));
  }

  // ── 8. retorno antecipado (!dias.length) também devolve os campos ────────
  {
    const { deps } = criarDeps();
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-03", ate: "2026-12-02", hoje: "2026-12-03" },
      deps
    );
    igual("8: sem dias → coberturaNaoComprovada []", r.coberturaNaoComprovada, []);
    ok("8: sem dias → completudeOficial null", r.completudeOficial === null);
    ok("8: retorno antecipado mantém campos antigos", Array.isArray(r.pedidos) && r.pedidos.length === 0
      && JSON.stringify(r.diasPorFonte) === JSON.stringify({}) && r.incompleto === false);
  }

  console.log(`\nchatIaVendasHibridoCobertura: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
