// server/tests/chatIaVendasHibrido.test.js
//
// Leitor HÍBRIDO de vendas do Chat de IA (Central + Mercado Livre ao vivo),
// exercitado SEM Postgres e SEM rede: cobertura, Central e ao vivo são fakes
// injetados que seguem o contrato da Fase 2. Nunca carrega pedido real.
//
// Cobre: tudo Central, tudo ao vivo, misto no dia (Red Fish), DM incompleto,
// dois trechos Central separados por buraco ao vivo, segmento Central sem
// snapshot, merge de produtos/importIds e conta null → sem_dado.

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
const DIA_MS = 24 * 60 * 60 * 1000;

function pedido(data, valor = 10) {
  return { data, valor, status: "pago", confianca: "confiavel" };
}

function diasDe(de, ate) {
  const out = [];
  for (let t = Date.parse(`${de}T00:00:00Z`); t <= Date.parse(`${ate}T00:00:00Z`); t += DIA_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

// Mundo fake: cobertura devolve `segmentos`; cada segmento Central é resolvido
// pelo mapa `centralPorFaixa` ("de|ate" → { snapshot }) e o payload vem de
// `snapshot.payload` (o fake de buildPayloadFromRange devolve isso).
function criarDeps({ segmentos = [], centralPorFaixa = {}, aoVivo = null, publicadoEm = null, agora = AGORA } = {}) {
  const centralCalls = [];
  const aoVivoCalls = [];
  const aoVivoDepsCalls = [];
  const coberturaCalls = [];
  const deps = {
    centralVendas: {
      async resolveRangeContext(slug, opts) {
        centralCalls.push({ slug, ...opts });
        const chave = `${opts.dateFrom}|${opts.dateTo}`;
        const valor = centralPorFaixa[chave];
        if (!valor || valor.snapshot === null) {
          return { cliente: { ...CLIENTE, slug }, context: null, snapshot: null, dateFrom: opts.dateFrom, dateTo: opts.dateTo };
        }
        const bruto = valor.snapshot || { importacao: { id: 1 } };
        const snapshot = bruto.payload
          ? {
            importacao: { id: bruto.payload.motor?.importId ?? null },
            imports: [{
              id: bruto.payload.motor?.importId ?? null,
              competencia: String(opts.dateFrom).slice(0, 7),
              coverage_date_from: opts.dateFrom,
              coverage_date_to: opts.dateTo,
            }],
            pedidos: bruto.payload.pedidos || [],
            itens: [],
            componentes: [],
            produtos: bruto.payload.produtos || {},
          }
          : bruto;
        return {
          cliente: { ...CLIENTE, slug },
          context: null,
          snapshot,
          dateFrom: opts.dateFrom,
          dateTo: opts.dateTo,
        };
      },
    },
    buildPayloadFromRange(cliente, range, snapshot) {
      if (!snapshot) return { pedidos: [], produtos: {}, motor: { importId: null } };
      if (snapshot.payload) return snapshot.payload;
      return {
        pedidos: snapshot.pedidos || [],
        produtos: snapshot.produtos || {},
        motor: { importId: snapshot.importacao?.id ?? null },
      };
    },
    carregarCoberturaCentral: async (args, coberturaDeps) => {
      coberturaCalls.push({ args, deps: coberturaDeps });
      return { dias: {}, segmentos, publicadoEm };
    },
    carregarPedidosAoVivo: async (args, aoVivoDeps) => {
      aoVivoCalls.push(args);
      aoVivoDepsCalls.push(aoVivoDeps);
      return aoVivo || {
        pedidos: [],
        diasCobertos: [],
        semDado: [],
        incompleto: false,
        motivoIncompleto: null,
        consultadoEm: null,
        paginas: 0,
      };
    },
    agora: () => agora,
  };
  return { deps, centralCalls, aoVivoCalls, aoVivoDepsCalls, coberturaCalls };
}

const SEM_COMPLETUDE = {
  pedidos: [],
  diasCobertos: [],
  semDado: [],
  incompleto: false,
  motivoIncompleto: null,
  consultadoEm: "2026-12-03T12:00:00.000Z",
  paginas: 0,
};

async function run() {
  // ── 1. Tudo Central (1 segmento) ─────────────────────────────────────────
  {
    const payload = {
      pedidos: [pedido("2026-12-01", 100), pedido("2026-12-02", 50)],
      produtos: { "MLB-1": { mlb: "MLB-1", titulo: "Produto 1" } },
      motor: { importId: 501 },
    };
    const { deps, centralCalls, aoVivoCalls, coberturaCalls } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-02" }],
      centralPorFaixa: { "2026-12-01|2026-12-02": { snapshot: { payload } } },
      publicadoEm: "2026-12-03T08:00:00.000Z",
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-02", hoje: "2026-12-03" },
      deps
    );
    ok("central: cobertura recebe a faixa pedida", coberturaCalls.length === 1
      && coberturaCalls[0].args.de === "2026-12-01" && coberturaCalls[0].args.ate === "2026-12-02");
    ok("central: uma consulta à Central", centralCalls.length === 1);
    ok("central: faixa exata, marketplace e conta", centralCalls[0].dateFrom === "2026-12-01"
      && centralCalls[0].dateTo === "2026-12-02" && centralCalls[0].marketplace === "meli"
      && centralCalls[0].clienteContaId === 101 && centralCalls[0].slug === "cli-teste");
    ok("central: zero chamada ao vivo", aoVivoCalls.length === 0);
    ok("central: fontes.ao_vivo null", r.fontes.ao_vivo === null);
    igual("central: fontes.central cobre os 2 dias", r.fontes.central, { de: "2026-12-01", ate: "2026-12-02", dias: 2 });
    igual("central: lucroDisponivel = faixa central", r.lucroDisponivel, { de: "2026-12-01", ate: "2026-12-02", dias: 2 });
    ok("central: todos os dias central", diasDe("2026-12-01", "2026-12-02").every((d) => r.diasPorFonte[d] === "central"));
    ok("central: pedidos com fonte central", r.pedidos.length === 2 && r.pedidos.every((p) => p.fonte === "central"));
    ok("central: sem_dado vazio", r.fontes.sem_dado.length === 0);
    ok("central: não é parcial e não está incompleto", r.parcial_hoje === false && r.incompleto === false);
    ok("central: frescor completo", r.frescor.consultadoEm === new Date(AGORA).toISOString()
      && r.frescor.centralPublicadoEm === "2026-12-03T08:00:00.000Z"
      && r.frescor.aoVivoConsultadoEm === null
      && JSON.stringify(r.frescor.importIds) === JSON.stringify([501]));
  }

  // ── 2. Tudo ao vivo (sem cobertura) ──────────────────────────────────────
  {
    const { deps, centralCalls, aoVivoCalls } = criarDeps({
      segmentos: [{ fonte: "ao_vivo", de: "2026-12-01", ate: "2026-12-03" }],
      aoVivo: {
        pedidos: [pedido("2026-12-02", 120), pedido("2026-12-03", 80)],
        diasCobertos: ["2026-12-01", "2026-12-02", "2026-12-03"],
        semDado: [],
        incompleto: false,
        motivoIncompleto: null,
        consultadoEm: "2026-12-03T11:00:00.000Z",
        paginas: 4,
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-03", hoje: "2026-12-03" },
      deps
    );
    ok("ao vivo: zero consulta à Central", centralCalls.length === 0);
    ok("ao vivo: uma chamada com o segmento inteiro", aoVivoCalls.length === 1
      && JSON.stringify(aoVivoCalls[0].segmentos) === JSON.stringify([{ de: "2026-12-01", ate: "2026-12-03" }]));
    ok("ao vivo: fontes.central e lucroDisponivel null", r.fontes.central === null && r.lucroDisponivel === null);
    igual("ao vivo: fontes.ao_vivo cobre os 3 dias", r.fontes.ao_vivo, { de: "2026-12-01", ate: "2026-12-03", dias: 3 });
    ok("ao vivo: todos os dias ao_vivo", diasDe("2026-12-01", "2026-12-03").every((d) => r.diasPorFonte[d] === "ao_vivo"));
    ok("ao vivo: pedidos com fonte ao_vivo", r.pedidos.length === 2 && r.pedidos.every((p) => p.fonte === "ao_vivo"));
    ok("ao vivo: frescor", r.frescor.aoVivoConsultadoEm === "2026-12-03T11:00:00.000Z"
      && r.frescor.centralPublicadoEm === null && r.frescor.importIds.length === 0);
    ok("ao vivo: parcial_hoje true", r.parcial_hoje === true);
  }

  // ── 3. Misto Red Fish: central 01..02/12 + ao_vivo 03/12 (hoje) ──────────
  {
    const payload = {
      pedidos: [pedido("2026-12-01", 100), pedido("2026-12-02", 50), pedido("2026-11-30", 999)],
      produtos: {},
      motor: { importId: 601 },
    };
    const { deps, aoVivoCalls } = criarDeps({
      segmentos: [
        { fonte: "central", de: "2026-12-01", ate: "2026-12-02" },
        { fonte: "ao_vivo", de: "2026-12-03", ate: "2026-12-03" },
      ],
      centralPorFaixa: { "2026-12-01|2026-12-02": { snapshot: { payload } } },
      aoVivo: {
        // O ao vivo não deveria devolver um dia Central; se devolver, o pedido
        // NÃO pode entrar duplicado como ao_vivo.
        pedidos: [pedido("2026-12-03", 70), pedido("2026-12-01", 999)],
        diasCobertos: ["2026-12-03"],
        semDado: [],
        incompleto: false,
        motivoIncompleto: null,
        consultadoEm: "2026-12-03T11:30:00.000Z",
        paginas: 1,
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-03", hoje: "2026-12-03" },
      deps
    );
    ok("misto: pedido Central fora da faixa é descartado", r.pedidos.length === 3
      && !r.pedidos.some((p) => p.data === "2026-11-30"));
    ok("misto: pedidos com as duas fontes", r.pedidos.filter((p) => p.fonte === "central").length === 2
      && r.pedidos.filter((p) => p.fonte === "ao_vivo").length === 1);
    {
      const doDiaCentral = r.pedidos.filter((p) => p.data === "2026-12-01");
      ok("misto: dia Central devolvido pelo ao vivo não duplica", doDiaCentral.length === 1
        && doDiaCentral[0].fonte === "central" && doDiaCentral[0].valor === 100);
    }
    igual("misto: fontes.central 01..02/12", r.fontes.central, { de: "2026-12-01", ate: "2026-12-02", dias: 2 });
    igual("misto: fontes.ao_vivo 03/12", r.fontes.ao_vivo, { de: "2026-12-03", ate: "2026-12-03", dias: 1 });
    ok("misto: uma chamada ao vivo só com o dia 03", aoVivoCalls.length === 1
      && JSON.stringify(aoVivoCalls[0].segmentos) === JSON.stringify([{ de: "2026-12-03", ate: "2026-12-03" }]));
    ok("misto: parcial_hoje true e incompleto false", r.parcial_hoje === true && r.incompleto === false);
    ok("misto: diasPorFonte por dia", r.diasPorFonte["2026-12-01"] === "central"
      && r.diasPorFonte["2026-12-02"] === "central" && r.diasPorFonte["2026-12-03"] === "ao_vivo");
  }

  // ── 4. DM: central 01..17/11, ao vivo 18/11..03/12 incompleto no fim ─────
  {
    const payload = { pedidos: [pedido("2026-11-05", 10)], produtos: {}, motor: { importId: 701 } };
    const cobertos = diasDe("2026-11-18", "2026-11-30");
    const { deps } = criarDeps({
      segmentos: [
        { fonte: "central", de: "2026-11-01", ate: "2026-11-17" },
        { fonte: "ao_vivo", de: "2026-11-18", ate: "2026-12-03" },
      ],
      centralPorFaixa: { "2026-11-01|2026-11-17": { snapshot: { payload } } },
      aoVivo: {
        pedidos: [pedido("2026-11-20", 30)],
        diasCobertos: cobertos,
        semDado: [{ de: "2026-12-01", ate: "2026-12-03", motivo: "O Mercado Livre não respondeu a tempo." }],
        incompleto: true,
        motivoIncompleto: "O Mercado Livre não respondeu a tempo.",
        consultadoEm: "2026-12-03T12:00:00.000Z",
        paginas: 10,
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-11-01", ate: "2026-12-03", hoje: "2026-12-03" },
      deps
    );
    ok("DM: mapa cobre os 33 dias", Object.keys(r.diasPorFonte).length === 33);
    igual("DM: central 01..17/11", r.fontes.central, { de: "2026-11-01", ate: "2026-11-17", dias: 17 });
    igual("DM: ao vivo 18..30/11", r.fontes.ao_vivo, { de: "2026-11-18", ate: "2026-11-30", dias: 13 });
    igual("DM: sem_dado 01..03/12 com o motivo", r.fontes.sem_dado, [
      { de: "2026-12-01", ate: "2026-12-03", motivo: "O Mercado Livre não respondeu a tempo." },
    ]);
    ok("DM: sucesso parcial conta como incompleto", r.incompleto === true
      && r.motivoIncompleto === "O Mercado Livre não respondeu a tempo.");
    ok("DM: dias sem dado nunca viram 0", r.diasPorFonte["2026-12-01"] === "sem_dado"
      && r.diasPorFonte["2026-12-03"] === "sem_dado");
    ok("DM: parcial_hoje true", r.parcial_hoje === true);
  }

  // ── 4b. sem_dado agrupa dias contíguos por motivo ────────────────────────
  {
    const { deps } = criarDeps({
      segmentos: [{ fonte: "ao_vivo", de: "2026-12-01", ate: "2026-12-05" }],
      aoVivo: {
        pedidos: [],
        diasCobertos: ["2026-12-03"],
        semDado: [
          { de: "2026-12-01", ate: "2026-12-02", motivo: "limite de pedidos da consulta ao vivo" },
          { de: "2026-12-04", ate: "2026-12-05", motivo: "o Mercado Livre não respondeu a tempo" },
        ],
        incompleto: true,
        motivoIncompleto: "limite de pedidos da consulta ao vivo",
        consultadoEm: "2026-12-03T12:00:00.000Z",
        paginas: 60,
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-05", hoje: "2026-12-05" },
      deps
    );
    igual("sem_dado: dois grupos separados por dia ao vivo", r.fontes.sem_dado, [
      { de: "2026-12-01", ate: "2026-12-02", motivo: "limite de pedidos da consulta ao vivo" },
      { de: "2026-12-04", ate: "2026-12-05", motivo: "o Mercado Livre não respondeu a tempo" },
    ]);
    igual("sem_dado: único dia ao vivo", r.fontes.ao_vivo, { de: "2026-12-03", ate: "2026-12-03", dias: 1 });
  }

  // ── 5+7. Dois trechos Central + merge de produtos/importIds ──────────────
  {
    const payloadA = {
      pedidos: [pedido("2026-12-02", 10)],
      produtos: { "MLB-A": { mlb: "MLB-A", titulo: "Produto A" } },
      motor: { importId: 10 },
    };
    const payloadB = {
      pedidos: [pedido("2026-12-06", 10)],
      produtos: { "MLB-B": { mlb: "MLB-B", titulo: "Produto B" } },
      motor: { importId: 10 },
    };
    const { deps, centralCalls, aoVivoCalls } = criarDeps({
      segmentos: [
        { fonte: "central", de: "2026-12-01", ate: "2026-12-03" },
        { fonte: "ao_vivo", de: "2026-12-04", ate: "2026-12-05" },
        { fonte: "central", de: "2026-12-06", ate: "2026-12-07" },
      ],
      centralPorFaixa: {
        "2026-12-01|2026-12-03": { snapshot: { payload: payloadA } },
        "2026-12-06|2026-12-07": { snapshot: { payload: payloadB } },
      },
      aoVivo: { ...SEM_COMPLETUDE, diasCobertos: ["2026-12-04", "2026-12-05"] },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: { id: 303 }, de: "2026-12-01", ate: "2026-12-07", hoje: "2026-12-07" },
      deps
    );
    ok("dois trechos: 2 consultas à Central", centralCalls.length === 2);
    ok("dois trechos: primeira faixa exata e conta", centralCalls[0].dateFrom === "2026-12-01"
      && centralCalls[0].dateTo === "2026-12-03" && centralCalls[0].clienteContaId === 303);
    ok("dois trechos: segunda faixa exata e conta", centralCalls[1].dateFrom === "2026-12-06"
      && centralCalls[1].dateTo === "2026-12-07" && centralCalls[1].clienteContaId === 303);
    ok("dois trechos: UMA chamada ao vivo com o buraco", aoVivoCalls.length === 1
      && JSON.stringify(aoVivoCalls[0].segmentos) === JSON.stringify([{ de: "2026-12-04", ate: "2026-12-05" }]));
    igual("dois trechos: produtosCatalogo é o merge dos trechos", r.produtosCatalogo, {
      "MLB-A": { mlb: "MLB-A", titulo: "Produto A" },
      "MLB-B": { mlb: "MLB-B", titulo: "Produto B" },
    });
    ok("dois trechos: importIds sem duplicata", JSON.stringify(r.frescor.importIds) === JSON.stringify([10]));
    ok("dois trechos: fontes.central abrange menor..maior dia", JSON.stringify(r.fontes.central)
      === JSON.stringify({ de: "2026-12-01", ate: "2026-12-07", dias: 5 }));
  }

  // ── 6. Segmento Central sem snapshot → vira ao vivo ─────────────────────
  {
    const { deps, centralCalls, aoVivoCalls } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-02" }],
      centralPorFaixa: { "2026-12-01|2026-12-02": { snapshot: null } },
      aoVivo: {
        ...SEM_COMPLETUDE,
        pedidos: [pedido("2026-12-01", 40)],
        diasCobertos: ["2026-12-01", "2026-12-02"],
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-02", hoje: "2026-12-03" },
      deps
    );
    ok("sem snapshot: consultou a Central e caiu no ao vivo", centralCalls.length === 1 && aoVivoCalls.length === 1);
    ok("sem snapshot: segmento foi repassado ao vivo", JSON.stringify(aoVivoCalls[0].segmentos)
      === JSON.stringify([{ de: "2026-12-01", ate: "2026-12-02" }]));
    ok("sem snapshot: fontes.central e lucroDisponivel null", r.fontes.central === null && r.lucroDisponivel === null);
    ok("sem snapshot: dias marcados ao_vivo", r.diasPorFonte["2026-12-01"] === "ao_vivo"
      && r.diasPorFonte["2026-12-02"] === "ao_vivo");
    ok("sem snapshot: pedido ao vivo", r.pedidos.length === 1 && r.pedidos[0].fonte === "ao_vivo");
  }

  // ── 8. Conta null → clienteContaId null e sem_dado do ao vivo ────────────
  {
    const { deps, centralCalls, aoVivoCalls } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-02" }],
      centralPorFaixa: { "2026-12-01|2026-12-02": { snapshot: null } },
      aoVivo: {
        ...SEM_COMPLETUDE,
        semDado: [{ de: "2026-12-01", ate: "2026-12-02", motivo: "Cliente sem conta do Mercado Livre conectada." }],
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: null, de: "2026-12-01", ate: "2026-12-02", hoje: "2026-12-03" },
      deps
    );
    ok("conta null: clienteContaId null repassado à Central", centralCalls.length === 1
      && centralCalls[0].clienteContaId === null);
    ok("conta null: conta null repassada ao vivo", aoVivoCalls.length === 1 && aoVivoCalls[0].conta === null);
    igual("conta null: dias ficam sem_dado com o motivo", r.fontes.sem_dado, [
      { de: "2026-12-01", ate: "2026-12-02", motivo: "Cliente sem conta do Mercado Livre conectada." },
    ]);
    ok("conta null: pedidos vazios, sem lucro e sem importId", r.pedidos.length === 0
      && r.lucroDisponivel === null && r.frescor.importIds.length === 0);
  }

  // ── 9. data do pedido como Date (coluna DATE do pg) ──────────────────────
  {
    const payload = {
      pedidos: [{ data: new Date(2026, 11, 2), valor: 55, status: "pago" }],
      produtos: {},
      motor: { importId: 801 },
    };
    const { deps } = criarDeps({
      segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-02" }],
      centralPorFaixa: { "2026-12-01|2026-12-02": { snapshot: { payload } } },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-02", hoje: "2026-12-03" },
      deps
    );
    ok("Date: pedido Central com data Date é mantido", r.pedidos.length === 1
      && r.pedidos[0].valor === 55 && r.pedidos[0].fonte === "central");
  }
  {
    const { deps } = criarDeps({
      segmentos: [{ fonte: "ao_vivo", de: "2026-12-01", ate: "2026-12-02" }],
      aoVivo: {
        ...SEM_COMPLETUDE,
        pedidos: [{ data: new Date(2026, 11, 1), valor: 33, status: "pago" }],
        diasCobertos: ["2026-12-01"],
      },
    });
    const r = await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-02", hoje: "2026-12-03" },
      deps
    );
    ok("Date: pedido ao vivo com data Date é mantido", r.pedidos.length === 1
      && r.pedidos[0].valor === 33 && r.pedidos[0].fonte === "ao_vivo");
  }

  // ── 10. cancelamento: AbortSignal repassado ao leitor ao vivo ────────────
  {
    const controlador = new AbortController();
    const signal = controlador.signal;
    const { deps, aoVivoDepsCalls } = criarDeps({
      segmentos: [{ fonte: "ao_vivo", de: "2026-12-01", ate: "2026-12-01" }],
      aoVivo: { ...SEM_COMPLETUDE, diasCobertos: ["2026-12-01"] },
    });
    await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-01", hoje: "2026-12-01" },
      { ...deps, signal }
    );
    ok("cancelamento: signal repassado como 2º argumento do ao vivo", aoVivoDepsCalls.length === 1
      && aoVivoDepsCalls[0].signal === signal);
  }

  // ── checks gerais do contrato ────────────────────────────────────────────
  {
    const { deps, coberturaCalls } = criarDeps({
      segmentos: [{ fonte: "ao_vivo", de: "2026-12-01", ate: "2026-12-01" }],
      aoVivo: { ...SEM_COMPLETUDE, diasCobertos: ["2026-12-01"] },
    });
    const dbFake = { query: async () => { throw new Error("não deveria consultar o banco"); } };
    await carregarVendasHibrido(
      { cliente: CLIENTE, conta: CONTA, de: "2026-12-01", ate: "2026-12-01", hoje: "2026-12-01" },
      { ...deps, db: dbFake }
    );
    ok("db injetado é repassado à cobertura", coberturaCalls[0].deps.db === dbFake);
  }

  console.log(`\nchatIaVendasHibrido: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
