// server/tests/chatIaVendasIntegracao.test.js
//
// Integração da Fase 2 pelo EXECUTOR REAL: autorização do núcleo → tool
// vendas_resumo → vendasHibrido → coberturaCentral (pool mockado) → leitor ao
// vivo (fake no ponto de injeção). Prova a costura entre os módulos que os
// testes unitários não pegam:
//   - a conta que chega ao ao vivo é a do núcleo ({ externalAccountId }),
//     nunca algo vindo dos args;
//   - o AbortSignal da conversa chega ao ao vivo;
//   - Central (01..02/12) + ao vivo (03/12 = hoje) somam sem duplicar;
//     lucro só da Central; parcial_hoje.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

const { carregarDaPasta } = require("../services/chatIa/tools");
const { buildMotorFromOrders } = require("../services/centralVendas/centralVendasSyncService");
const { normalizarPedidosAoVivo } = require("../services/chatIa/readers/vendasAoVivo");

const CLIENTE = { id: 1, slug: "cli-a", nome: "Cliente A", ativo: true };
const CONTA = { id: 41, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja A", external_account_id: "999", is_primary: true };
const AGORA = Date.parse("2026-12-03T18:00:00Z"); // 15:00 em São Paulo

function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  if (/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(q)) throw new Error(`escrita proibida: ${q.slice(0, 80)}`);
  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) return { rows: params[0] === CLIENTE.slug ? [CLIENTE] : [] };
  if (q.includes("authz:RESOLVE_CLIENTE_ID")) return { rows: Number(params[0]) === 1 ? [CLIENTE] : [] };
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) return { rows: Number(params[0]) === 10 ? [{ x: 1 }] : [] };
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) return { rows: Number(params[0]) === 10 ? [{ x: 1 }] : [] };
  if (q.includes("authz:") || q.includes("painelAcesso:")) return { rows: [] };
  if (q.includes("chatIa:CONTAS_MELI_DO_CLIENTE")) return { rows: Number(params[0]) === 1 ? [CONTA] : [] };
  if (q.includes("chatIa:CONTA_POR_ID")) return { rows: Number(params[0]) === 41 ? [CONTA] : [] };
  if (q.includes("chatIa:COBERTURA_CENTRAL")) {
    return {
      rows: [{
        id: 7, competencia: "2026-12", publication_status: "published",
        coverage_date_from: "2026-12-01", coverage_date_to: "2026-12-02",
        published_at: "2026-12-03T06:10:00Z", created_at: "2026-12-03T06:00:00Z",
      }],
    };
  }
  return { rows: [] };
}

function order(id, dia, valor, status = "paid") {
  return {
    id, status, date_created: `${dia}T10:00:00.000-03:00`, total_amount: valor,
    order_items: [{ item: { id: "MLB1", title: "Produto" }, quantity: 1, unit_price: valor }],
    shipping: { id: null }, payments: [],
  };
}

async function run() {
  const registro = carregarDaPasta();
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);

  const chamadasCentral = [];
  const chamadasAoVivo = [];
  const controle = new AbortController();

  const ordersCentral = [order(1, "2026-12-01", 100), order(2, "2026-12-02", 50), order(3, "2026-12-02", 30, "cancelled")];
  const motor = buildMotorFromOrders({ orders: ordersCentral, costMap: new Map(), clienteSlug: "cli-a", competencia: "2026-12" });
  // Central com lucro: marca resultado nos pedidos válidos (o motor sem custo deixa null).
  const pedidosComResultado = motor.pedidos.map((p) => ({ ...p, resultado: p.status === "cancelled" ? null : 20, confianca: "confiavel" }));

  const deps = {
    agora: () => AGORA,
    signal: controle.signal,
    centralVendas: {
      async resolveRangeContext(slug, opts) {
        chamadasCentral.push({ slug, ...opts });
        return { cliente: CLIENTE, dateFrom: opts.dateFrom, dateTo: opts.dateTo, snapshot: { importacao: { id: 7 }, pedidos: pedidosComResultado, itens: motor.itens, componentes: motor.componentes } };
      },
    },
    carregarPedidosAoVivo: async (params, depsAoVivo) => {
      chamadasAoVivo.push({ params, depsAoVivo });
      return {
        pedidos: normalizarPedidosAoVivo([order(9, "2026-12-03", 70), order(1, "2026-12-01", 100)], { clienteSlug: "cli-a" }),
        diasCobertos: ["2026-12-03"], semDado: [], incompleto: false, motivoIncompleto: null,
        consultadoEm: new Date(AGORA).toISOString(), paginas: 1,
      };
    },
  };

  try {
    const r = await registro.executar("vendas_resumo",
      { cliente: "cli-a", de: "2026-12-01", ate: "2026-12-03", comparar: false, serieDiaria: true },
      { user: { id: 10, role: "membro" } }, deps);
    ok("vendas_resumo ok pelo executor real", r.ok === true);
    const s = r.saida;

    ok("Central lida só na faixa coberta 01..02/12", chamadasCentral.length === 1
      && chamadasCentral[0].dateFrom === "2026-12-01" && chamadasCentral[0].dateTo === "2026-12-02");
    ok("Central escopada pela conta autorizada", chamadasCentral[0].clienteContaId === 41 && chamadasCentral[0].slug === "cli-a");

    ok("ao vivo chamado uma vez", chamadasAoVivo.length === 1);
    const pAo = chamadasAoVivo[0].params;
    ok("ao vivo recebe a conta do NÚCLEO com externalAccountId", pAo.conta && pAo.conta.id === 41 && pAo.conta.externalAccountId === "999");
    ok("ao vivo recebe o cliente autorizado", pAo.cliente && pAo.cliente.id === 1);
    ok("ao vivo só com o dia de hoje", JSON.stringify(pAo.segmentos.map((x) => [x.de, x.ate])) === JSON.stringify([["2026-12-03", "2026-12-03"]]));
    ok("ao vivo recebe o AbortSignal da conversa", chamadasAoVivo[0].depsAoVivo && chamadasAoVivo[0].depsAoVivo.signal === controle.signal);

    ok("faturamento = Central (150) + ao vivo de hoje (70), sem duplicar o pedido 1", s.totais.faturamento === 220);
    ok("vendas = 3 (cancelado fora)", s.totais.vendas === 3);
    ok("lucro só da Central (2 × 20)", s.totais.lucro === 40);
    ok("lucroDisponivel = 01..02/12", s.lucroDisponivel && s.lucroDisponivel.de === "2026-12-01" && s.lucroDisponivel.ate === "2026-12-02");
    ok("fontes central/ao_vivo", s.fontes.central.dias === 2 && s.fontes.ao_vivo.dias === 1 && s.fontes.sem_dado.length === 0);
    ok("parcial_hoje", s.parcial_hoje === true);
    const pontoHoje = (s.serie.pontos || []).find((p) => p.dia === "2026-12-03");
    ok("série: hoje ao vivo com lucro null", pontoHoje && pontoHoje.fonte === "ao_vivo" && pontoHoje.lucro === null && pontoHoje.faturamento === 70);
    ok("aviso de lucro cita 02/12/2026", s.avisos.some((a) => a.includes("02/12/2026")));
  } finally {
    pool.query = original;
  }
  console.log(`\nchatIaVendasIntegracao: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
