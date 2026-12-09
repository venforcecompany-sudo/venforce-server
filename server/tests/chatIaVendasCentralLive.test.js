// server/tests/chatIaVendasCentralLive.test.js
//
// Fase 4: leitor de vendas do chat lendo a Central COMBINADA (oficial + LIVE)
// por composição das APIs públicas do read service/live. Usa módulos REAIS de
// sobreposição/anotação/payload e#462; só o resolver oficial, a cobertura, o
// fallback ao vivo e o Postgres (pool) são injetados/mockados. Nenhuma escrita,
// nenhuma chamada ao Mercado Livre real.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const { carregarVendasHibrido } = require("../services/chatIa/readers/vendasHibrido");
const { buildMotorFromOrders } = require("../services/centralVendas/centralVendasSyncService");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }
function igual(label, atual, esperado) { ok(label, JSON.stringify(atual) === JSON.stringify(esperado)); }

const CLIENTE = { id: 1, slug: "cli-live", nome: "Cliente Live" };
const CONTA = { id: 41, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja Live", externalAccountId: "999" };
const AGORA = Date.parse("2026-12-03T12:00:00.000Z");
const ESCRITA = /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE)\b/i;

function order(id, dia, valor, status = "paid", mlb = "MLB1") {
  return {
    id: String(id),
    status,
    date_created: `${dia}T10:00:00.000-03:00`,
    total_amount: valor,
    order_items: [{ item: { id: mlb, title: `Produto ${mlb}` }, quantity: 1, unit_price: valor }],
    shipping: { id: null },
    payments: [],
  };
}

function motorDosPedidos(orders, { resultados = {}, competencia = "2026-12" } = {}) {
  const motor = buildMotorFromOrders({ orders, costMap: new Map(), clienteSlug: CLIENTE.slug, competencia });
  motor.pedidos = motor.pedidos.map((pedido) => {
    const resultado = resultados[pedido.pedidoId];
    return {
      ...pedido,
      resultado: resultado === undefined ? pedido.resultado : resultado,
      lucroContribuicao: resultado === undefined ? pedido.lucroContribuicao : resultado,
      confianca: resultado === undefined ? pedido.confianca : "confiavel",
    };
  });
  motor.itens = motor.itens.map((item) => {
    const resultado = resultados[item.pedidoId];
    return resultado === undefined ? item : { ...item, resultado, lucroContribuicao: resultado };
  });
  return motor;
}

function snapshotOficial({ id = 7, de, ate, pedidos = [], itens = [], componentes = [], competencia } = {}) {
  const comp = competencia || String(de).slice(0, 7);
  const importacao = {
    id,
    competencia: comp,
    publication_status: "published",
    coverage_date_from: de,
    coverage_date_to: ate,
    published_at: "2026-12-03T06:00:00.000Z",
  };
  return { importacao, imports: [importacao], pedidos, itens, componentes };
}

function linhaLive({ id, pedidoId, dia, motor, incorporadoImportId = null, atualizadoEm = "2026-12-03T11:55:00.000Z" }) {
  const pedido = motor.pedido || (motor.pedidos || []).find((p) => String(p.pedidoId) === String(pedidoId)) || motor.pedidos[0];
  const conteudo = motor.pedido ? motor : {
    pedido,
    itens: (motor.itens || []).filter((item) => String(item.pedidoId) === String(pedidoId)),
    componentes: (motor.componentes || []).filter((item) => String(item.pedidoId) === String(pedidoId)),
  };
  return {
    id,
    cliente_conta_id: CONTA.id,
    pedido_id: String(pedidoId),
    data_pedido: dia,
    competencia: String(dia).slice(0, 7),
    status: pedido.status,
    qualidade: pedido.confianca === "confiavel" ? "provisorio" : "incompleto",
    motor: conteudo,
    atualizado_em: atualizadoEm,
    ml_atualizado_em: atualizadoEm,
    incorporado_import_id: incorporadoImportId,
  };
}

function criarDb({ liveRows = [], estado = null, tabelas = true, coberturaRows = null, contas = [CONTA], proibirLive = false } = {}) {
  const db = {
    query: async (sql, params = []) => {
      const q = String(sql).replace(/\s+/g, " ").trim();
      if (ESCRITA.test(q)) throw new Error(`escrita proibida: ${q.slice(0, 80)}`);
      if (q.includes("to_regclass")) return { rows: [{ ok: tabelas }] };
      if (q.includes("cv:live-leitura")) {
        if (proibirLive) throw new Error("leitura LIVE proibida neste caso");
        return {
          rows: liveRows.filter((row) => Number(row.cliente_conta_id) === Number(params[0])
            && row.data_pedido >= params[1] && row.data_pedido <= params[2]),
        };
      }
      if (q.includes("central_vendas_live_contas")) return { rows: estado ? [estado] : [] };
      if (q.includes("chatIa:COBERTURA_CENTRAL")) return { rows: coberturaRows || [] };
      if (q.includes("chatIa:CONTAS_MELI_DO_CLIENTE")) return { rows: contas };
      throw new Error(`query inesperada: ${q}`);
    },
  };
  return db;
}

function liveConfigDe({ ligada = true, hoje = "2026-12-03", ontem = "2026-12-02" } = {}) {
  return {
    isLeituraLiveHabilitada: ({ clienteContaId }) => ligada && Number(clienteContaId) === CONTA.id,
    hojeLocal: () => hoje,
    ontemLocal: () => ontem,
  };
}

function criarDeps({
  snapshots = {},
  cobertura = { segmentos: [], publicadoEm: null },
  liveRows = [],
  estado = null,
  tabelas = true,
  ligada = true,
  coberturaRows = null,
  contas = [CONTA],
  fallback = null,
  proibirLive = false,
  hoje = "2026-12-03",
  ontem = "2026-12-02",
  agora = AGORA,
  lerParaLeituraLive = null,
  sobreporSnapshot = null,
} = {}) {
  const chamadasOficiais = [];
  const chamadasFallback = [];
  const db = criarDb({ liveRows, estado, tabelas, coberturaRows, contas, proibirLive });
  const deps = {
    db,
    agora: () => agora,
    liveConfig: liveConfigDe({ ligada, hoje, ontem }),
    centralReadService: {
      async resolveRangeContext(slug, params) {
        chamadasOficiais.push({ slug, ...params });
        const encontrado = snapshots[`${params.dateFrom}|${params.dateTo}`];
        if (!encontrado) {
          return { cliente: CLIENTE, context: null, snapshot: null, dateFrom: params.dateFrom, dateTo: params.dateTo };
        }
        return {
          cliente: CLIENTE,
          context: encontrado.context === undefined ? null : encontrado.context,
          snapshot: encontrado.snapshot || null,
          dateFrom: params.dateFrom,
          dateTo: params.dateTo,
        };
      },
    },
    carregarCoberturaCentral: async () => cobertura,
    ...(lerParaLeituraLive ? { lerParaLeituraLive } : {}),
    ...(sobreporSnapshot ? { sobreporSnapshot } : {}),
    carregarPedidosAoVivo: async (args) => {
      chamadasFallback.push(args);
      return fallback || {
        pedidos: [],
        diasCobertos: args.segmentos.flatMap((seg) => {
          const dias = [];
          for (let d = seg.de; d <= seg.ate; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86400000).toISOString().slice(0, 10)) dias.push(d);
          return dias;
        }),
        semDado: [],
        incompleto: false,
        motivoIncompleto: null,
        consultadoEm: "2026-12-03T12:00:00.000Z",
        paginas: 0,
      };
    },
  };
  return { deps, chamadasOficiais, chamadasFallback, db };
}

async function carregar(deps, { de, ate, hoje = "2026-12-03" }) {
  return carregarVendasHibrido({ cliente: CLIENTE, conta: CONTA, de, ate, hoje }, deps);
}

async function run() {
  // ── 1. Dia oficial VAZIO continua oficial (nunca sem_dado/zero inventado) ──
  {
    const snapshot = snapshotOficial({ de: "2026-12-02", ate: "2026-12-02" });
    const { deps, chamadasFallback } = criarDeps({
      snapshots: { "2026-12-02|2026-12-02": { snapshot } },
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-02", ate: "2026-12-02" }], publicadoEm: "2026-12-03T06:00:00.000Z" },
    });
    const r = await carregar(deps, { de: "2026-12-02", ate: "2026-12-02" });
    ok("oficial vazio: dia marcado central", r.diasPorFonte["2026-12-02"] === "central");
    ok("oficial vazio: sem fallback", chamadasFallback.length === 0);
    ok("oficial vazio: zero pedidos e lucro null", r.pedidos.length === 0 && r.lucroDisponivel !== null);
    ok("oficial vazio: LIVE disponível sem pedidos", r.live.disponivel === true && r.live.pedidosLive === 0);
    ok("oficial vazio: frescor publicado", r.frescor.centralPublicadoEm === "2026-12-03T06:00:00.000Z");
  }

  // ── 2. Pedido oficial com alteração recente: valores oficiais mantidos ────
  {
    const motorOficial = motorDosPedidos([order(1, "2026-12-01", 100)], { resultados: { "1": 20 } });
    const motorAlterado = motorDosPedidos([order(1, "2026-12-01", 100, "cancelled")]);
    const snapshot = snapshotOficial({ de: "2026-12-01", ate: "2026-12-01", pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes });
    const live = linhaLive({ id: 900, pedidoId: 1, dia: "2026-12-01", motor: motorAlterado, incorporadoImportId: null });
    const { deps } = criarDeps({
      snapshots: { "2026-12-01|2026-12-01": { snapshot } },
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-01" }] },
      liveRows: [live],
      estado: { ultima_varredura_em: "2026-12-03T11:56:00.000Z", ultimo_pedido_em: "2026-12-03T11:55:00.000Z", cobertura_incompleta: false },
    });
    const r = await carregar(deps, { de: "2026-12-01", ate: "2026-12-01" });
    const oficial = r.pedidos.filter((p) => p.fonte === "central");
    ok("alteração: um pedido oficial e nenhum LIVE novo", oficial.length === 1 && r.pedidos.filter((p) => p.fonte === "central_live").length === 0);
    ok("alteração: valores oficiais não mudam", oficial[0].valor === 100 && oficial[0].status === "pago" && oficial[0].resultado === 20);
    ok("alteração: sinalizada no pedido oficial", oficial[0].alteracaoRecente && oficial[0].alteracaoRecente.status === "cancelled");
    ok("alteração: contagem e timestamp LIVE", r.live.alteracoesRecentes === 1 && r.frescor.liveUltimoCiclo === "2026-12-03T11:56:00.000Z");
  }

  // ── 3. Hoje só LIVE: oficialAte ontem, nenhum fallback para o dia LIVE ────
  {
    const motorLive = motorDosPedidos([order(3, "2026-12-03", 70)], { resultados: { "3": 15 } });
    const live = linhaLive({ id: 901, pedidoId: 3, dia: "2026-12-03", motor: motorLive });
    const { deps, chamadasOficiais, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-03", ate: "2026-12-03" }] },
      liveRows: [live],
      estado: { ultima_varredura_em: "2026-12-03T11:58:00.000Z", ultimo_pedido_em: "2026-12-03T11:57:00.000Z", cobertura_incompleta: false },
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-03" });
    ok("hoje LIVE: oficialAte ontem não marca hoje oficial", r.diasPorFonte["2026-12-03"] === "central_live" && r.fontes.central === null);
    ok("hoje LIVE: pedido com fonte e provisório", r.pedidos.length === 1 && r.pedidos[0].fonte === "central_live"
      && r.pedidos[0].provisorio === true && r.pedidos[0].resultado === 15);
    ok("hoje LIVE: nenhum fallback", chamadasFallback.length === 0);
    ok("hoje LIVE: timestamp por pedido", r.frescor.liveAtualizadoEm === "2026-12-03T11:55:00.000Z");
    ok("hoje LIVE: incompleto false", r.incompletoLive === false && r.live.coberturaIncompleta === false);
    ok("hoje LIVE: resolver oficial foi consultado", chamadasOficiais.length >= 1 && chamadasOficiais.every((c) => c.clienteContaId === 41));
  }

  // ── 3b. Mistura oficial+LIVE no MESMO dia e aliases snake_case ────────────
  {
    const motorOficial = motorDosPedidos([order(50, "2026-12-02", 100)], { resultados: { "50": 20 } });
    const snapshot = snapshotOficial({ de: "2026-12-02", ate: "2026-12-02", pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes });
    const motorLiveAlias = {
      pedido: {
        pedido_id: "51",
        data_pedido: "2026-12-02",
        status: "paid",
        faturamento: 40,
        quantidade_itens: 1,
        resultado: 8,
        margem_contribuicao_percentual: 20,
        confianca: "confiavel",
      },
      itens: [{ pedido_row_id: -950, mlb: "MLB-ALIAS", quantidade: 1, receita_produto: 40, resultado: 8 }],
      componentes: [],
    };
    const live = linhaLive({ id: 950, pedidoId: 51, dia: "2026-12-02", motor: motorLiveAlias });
    const incorporado = linhaLive({
      id: 951,
      pedidoId: 52,
      dia: "2026-12-02",
      motor: motorDosPedidos([order(52, "2026-12-02", 10)]),
      incorporadoImportId: 99,
    });
    const { deps, chamadasFallback } = criarDeps({
      snapshots: { "2026-12-02|2026-12-02": { snapshot } },
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-02", ate: "2026-12-02" }] },
      liveRows: [live, incorporado],
    });
    const r = await carregar(deps, { de: "2026-12-02", ate: "2026-12-02" });
    ok("misto no dia: fonte primária continua oficial", r.diasPorFonte["2026-12-02"] === "central");
    ok("misto no dia: oficial + LIVE sem duplicar", r.pedidos.filter((p) => p.fonte === "central").length === 1
      && r.pedidos.filter((p) => p.fonte === "central_live").length === 1);
    const alias = r.pedidos.find((p) => p.fonte === "central_live");
    ok("aliases snake: pedido LIVE lido", alias && alias.pedidoId === "51" && alias.data === "2026-12-02" && alias.valor === 40);
    ok("incorporados fora do recorte: só contam, não entram", r.live.incorporadosForaDoRecorte === 1
      && !r.pedidos.some((p) => String(p.pedidoId) === "52"));
    ok("misto no dia: fonte LIVE reconhecida separadamente", r.fontes.central_live && r.fontes.central_live.dias === 1
      && r.diasComLive.includes("2026-12-02"));
    ok("misto no dia: sem fallback", chamadasFallback.length === 0);
  }

  // ── 4. Hoje só LIVE incompleto: lucro provisório fica null ────────────────
  {
    const motorLive = motorDosPedidos([order(4, "2026-12-03", 90)]);
    motorLive.pedidos[0].resultado = null;
    motorLive.pedidos[0].lucroContribuicao = null;
    const live = linhaLive({ id: 902, pedidoId: 4, dia: "2026-12-03", motor: motorLive });
    const { deps } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [] },
      liveRows: [live],
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-03" });
    ok("LIVE incompleto: pedido provisório sem resultado", r.pedidos[0].fonte === "central_live" && r.pedidos[0].resultado === null);
    ok("LIVE incompleto: sinalizado", r.incompletoLive === true && typeof r.motivoIncompletoLive === "string");
    ok("LIVE incompleto: nenhum fallback", r.fontes.ao_vivo === null);
  }

  // ── 5. Flag/allowlist desligada: fallback cobre só dias fora do oficial ──
  {
    const motorOficial = motorDosPedidos([order(5, "2026-12-01", 100)], { resultados: { "5": 20 } });
    const snapshot = snapshotOficial({ de: "2026-12-01", ate: "2026-12-01", pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes });
    const { deps, chamadasFallback } = criarDeps({
      snapshots: { "2026-12-01|2026-12-01": { snapshot } },
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-01" }, { fonte: "ao_vivo", de: "2026-12-02", ate: "2026-12-03" }] },
      ligada: false,
      proibirLive: true,
    });
    const r = await carregar(deps, { de: "2026-12-01", ate: "2026-12-03" });
    igual("flag off: fallback só 02..03", chamadasFallback[0].segmentos, [{ de: "2026-12-02", ate: "2026-12-03" }]);
    ok("flag off: fonte oficial + fallback", r.fontes.central.dias === 1 && r.fontes.ao_vivo.dias === 2);
    ok("flag off: live indisponível com motivo", r.live.disponivel === false && r.live.motivo === "leitura_live_desabilitada");
  }

  // ── 5b. Tabelas LIVE ausentes (disponivel=false) → fallback ───────────────
  {
    const { deps, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [{ fonte: "ao_vivo", de: "2026-12-03", ate: "2026-12-03" }] },
      tabelas: false,
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-03" });
    ok("tabelas ausentes: fallback chamado", chamadasFallback.length === 1);
    ok("tabelas ausentes: live indisponível", r.live.disponivel === false && r.live.motivo === "tabelas_ausentes");
  }

  // ── 6. Período misto sem dupla contagem e dedupe por pedidoId ─────────────
  {
    const motorOficial = motorDosPedidos([
      order(11, "2026-12-01", 100),
      order(12, "2026-12-02", 50),
    ], { resultados: { "11": 20, "12": 10 } });
    const snapshot = snapshotOficial({
      de: "2026-12-01", ate: "2026-12-02",
      pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes,
    });
    const motorLiveCentral = motorDosPedidos([order(13, "2026-12-03", 70)], { resultados: { "13": 15 } });
    const live = linhaLive({ id: 903, pedidoId: 13, dia: "2026-12-03", motor: motorLiveCentral });
    const fallbackPedidos = [
      { ...motorDosPedidos([order(14, "2026-12-04", 30)], { resultados: { "14": 5 } }).pedidos[0], data: "2026-12-04", pedidoId: "14" },
      { ...motorDosPedidos([order(11, "2026-12-04", 100)], { resultados: { "11": 20 } }).pedidos[0], data: "2026-12-04", pedidoId: "11" },
      { ...motorDosPedidos([order(99, "2026-12-05", 999)]).pedidos[0], data: "2026-12-05", pedidoId: "99" },
    ];
    const { deps, chamadasFallback } = criarDeps({
      snapshots: { "2026-12-01|2026-12-02": { snapshot } },
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-02" }, { fonte: "ao_vivo", de: "2026-12-03", ate: "2026-12-04" }] },
      liveRows: [live],
      fallback: {
        pedidos: fallbackPedidos,
        diasCobertos: ["2026-12-04"],
        semDado: [],
        incompleto: false,
        motivoIncompleto: null,
        consultadoEm: "2026-12-04T12:00:00.000Z",
        paginas: 1,
      },
      hoje: "2026-12-04",
      ontem: "2026-12-03",
    });
    const r = await carregar(deps, { de: "2026-12-01", ate: "2026-12-04", hoje: "2026-12-04" });
    igual("misto: fallback só no dia 04", chamadasFallback[0].segmentos, [{ de: "2026-12-04", ate: "2026-12-04" }]);
    ok("misto: oficial 2 + LIVE 1 + fallback 1", r.pedidos.filter((p) => p.fonte === "central").length === 2
      && r.pedidos.filter((p) => p.fonte === "central_live").length === 1
      && r.pedidos.filter((p) => p.fonte === "ao_vivo").length === 1);
    ok("misto: pedido oficial repetido no fallback é descartado", !r.pedidos.some((p) => p.fonte === "ao_vivo" && String(p.pedidoId) === "11"));
    ok("misto: pedido fora do período é descartado", !r.pedidos.some((p) => String(p.pedidoId) === "99"));
    ok("misto: fontes distintas", r.fontes.central.dias === 2 && r.fontes.central_live.dias === 1 && r.fontes.ao_vivo.dias === 1);
  }

  // ── 7. Conta retornada divergente não é aceita; fallback usa a autorizada ─
  {
    const motorOficial = motorDosPedidos([order(21, "2026-12-02", 100)], { resultados: { "21": 20 } });
    const snapshot = snapshotOficial({ de: "2026-12-02", ate: "2026-12-02", pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes });
    const { deps, chamadasOficiais, chamadasFallback } = criarDeps({
      snapshots: { "2026-12-01|2026-12-02": { snapshot, context: { conta: { id: 999 } } } },
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-02" }] },
      ligada: false,
      proibirLive: true,
    });
    const r = await carregar(deps, { de: "2026-12-01", ate: "2026-12-02" });
    ok("conta divergente: oficial descartado", r.fontes.central === null && r.pedidos.length === 0);
    ok("conta divergente: fallback recebe os dois dias", chamadasFallback[0].segmentos.length === 1
      && chamadasFallback[0].segmentos[0].de === "2026-12-01" && chamadasFallback[0].segmentos[0].ate === "2026-12-02");
    ok("conta divergente: conta autorizada repassada", chamadasOficiais[0].clienteContaId === 41 && chamadasFallback[0].conta.id === 41);
  }

  // ── 8. Cobertura real (Fase 2) + módulo real: lacuna histórica resgatada ──
  {
    const motorOficial = motorDosPedidos([order(31, "2026-11-01", 100)], { resultados: { "31": 20 } });
    const snapshot = snapshotOficial({ de: "2026-11-01", ate: "2026-11-02", pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes });
    const coberturaRows = [{
      id: 77,
      competencia: "2026-11",
      publication_status: "published",
      coverage_date_from: "2026-11-01",
      coverage_date_to: "2026-11-02",
      published_at: "2026-11-03T06:00:00.000Z",
      created_at: "2026-11-03T05:00:00.000Z",
    }];
    const { deps, chamadasFallback } = criarDeps({
      snapshots: { "2026-11-01|2026-11-02": { snapshot } },
      coberturaRows,
      ligada: false,
      proibirLive: true,
      hoje: "2026-11-04",
      ontem: "2026-11-03",
    });
    delete deps.carregarCoberturaCentral;
    const r = await carregar(deps, { de: "2026-11-01", ate: "2026-11-04", hoje: "2026-11-04" });
    ok("lacuna histórica: cobertura real acha 01..02", r.fontes.central && r.fontes.central.de === "2026-11-01" && r.fontes.central.ate === "2026-11-02");
    ok("lacuna histórica: fallback só 03..04", chamadasFallback.length === 1
      && chamadasFallback[0].segmentos[0].de === "2026-11-03" && chamadasFallback[0].segmentos[0].ate === "2026-11-04");
  }

  // ── 9. Relógio de São Paulo / #462: vira UTC, oficial até ontem ───────────
  {
    const motorOficial = motorDosPedidos([order(41, "2026-12-01", 100), order(42, "2026-12-02", 60)], { resultados: { "41": 20, "42": 10 } });
    const snapshotCompleto = snapshotOficial({
      de: "2026-12-01", ate: "2026-12-03",
      pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes,
    });
    const snapshotOntem = snapshotOficial({
      de: "2026-12-01", ate: "2026-12-02",
      pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes,
    });
    const motorLive = motorDosPedidos([order(43, "2026-12-03", 80)], { resultados: { "43": 18 } });
    const live = linhaLive({ id: 904, pedidoId: 43, dia: "2026-12-03", motor: motorLive });
    const { deps, chamadasOficiais } = criarDeps({
      snapshots: {
        "2026-12-01|2026-12-03": { snapshot: snapshotCompleto },
        "2026-12-01|2026-12-02": { snapshot: snapshotOntem },
      },
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-03" }] },
      liveRows: [live],
      agora: Date.parse("2026-12-04T02:30:00.000Z"),
    });
    const r = await carregar(deps, { de: "2026-12-01", ate: "2026-12-03", hoje: "2026-12-03" });
    ok("#462: buscou o oficial até ontem", chamadasOficiais.some((c) => c.dateFrom === "2026-12-01" && c.dateTo === "2026-12-02"));
    ok("#462: não marcou hoje como oficial", r.diasPorFonte["2026-12-01"] === "central"
      && r.diasPorFonte["2026-12-02"] === "central" && r.diasPorFonte["2026-12-03"] === "central_live");
    ok("#462: 2 oficiais + 1 LIVE sem dupla", r.pedidos.filter((p) => p.fonte === "central").length === 2
      && r.pedidos.filter((p) => p.fonte === "central_live").length === 1);
  }

  // ── 9b. Confiança parcial da LIVE com número continua incompleta ─────────
  {
    const motorParcial = {
      pedido: {
        pedidoId: "61",
        dataPedido: "2026-12-03",
        status: "paid",
        faturamento: 150,
        quantidadeItens: 1,
        resultado: 30,
        margemContribuicaoPercentual: 20,
        confianca: "parcial",
        pendencias: [],
      },
      itens: [{ pedidoId: "61", itemId: "61:MLB-P:0", mlb: "MLB-P", quantidade: 1, receitaProduto: 150, resultado: 30, confianca: "parcial" }],
      componentes: [],
    };
    const live = linhaLive({ id: 960, pedidoId: 61, dia: "2026-12-03", motor: motorParcial });
    live.qualidade = "incompleto";
    const { deps, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [] },
      liveRows: [live],
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-03" });
    ok("parcial: pedido LIVE classificado incompleto", r.pedidos.length === 1
      && r.pedidos[0].fonte === "central_live" && r.pedidos[0].resultado === 30
      && r.pedidos[0].liveQualidade === "incompleto" && r.pedidos[0].resultadoStatusLive === "incompleto");
    ok("parcial: leitura marcada incompleta", r.incompletoLive === true && r.motivoIncompletoLive);
    ok("parcial: nenhum fallback", chamadasFallback.length === 0);
  }

  // ── 9c. incorporadosForaDoRecorte bloqueia fallback do dia inseguro ───────
  {
    const live = linhaLive({
      id: 970,
      pedidoId: 71,
      dia: "2026-12-03",
      motor: motorDosPedidos([order(71, "2026-12-03", 90)], { resultados: { "71": 20 } }),
      incorporadoImportId: 99,
    });
    const { deps, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [{ fonte: "ao_vivo", de: "2026-12-03", ate: "2026-12-03" }] },
      liveRows: [live],
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-03" });
    ok("incorporados: dia inseguro não vai ao fallback", chamadasFallback.length === 0);
    ok("incorporados: motivo/limitação marcado", r.diasPorFonte["2026-12-03"] === "sem_dado"
      && r.fontes.sem_dado.some((g) => g.motivo.includes("incorporado"))
      && r.fallbackBloqueado && r.fallbackBloqueado.porDia.some((d) => d.dia === "2026-12-03"));
    ok("incorporados: nenhum pedido recuperado por engano", r.pedidos.length === 0);
  }

  // ── 9d. LIVE desligada mantém a seleção oficial completa ─────────────────
  {
    const motorOficial = motorDosPedidos([order(81, "2026-12-02", 100)], { resultados: { "81": 20 } });
    const snapshot = snapshotOficial({
      de: "2026-12-01", ate: "2026-12-03",
      pedidos: motorOficial.pedidos, itens: motorOficial.itens, componentes: motorOficial.componentes,
    });
    const { deps, chamadasOficiais, chamadasFallback } = criarDeps({
      snapshots: { "2026-12-01|2026-12-03": { snapshot } },
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-01", ate: "2026-12-03" }] },
      ligada: false,
      proibirLive: true,
    });
    const r = await carregar(deps, { de: "2026-12-01", ate: "2026-12-03" });
    ok("LIVE off: oficial cobre a faixa inteira", r.fontes.central.dias === 3 && r.fontes.central_live === null);
    ok("LIVE off: uma única consulta oficial sem #462", chamadasOficiais.length === 1
      && chamadasOficiais[0].dateFrom === "2026-12-01" && chamadasOficiais[0].dateTo === "2026-12-03");
    ok("LIVE off: sem fallback", chamadasFallback.length === 0);
  }

  // ── 9e. Falha ao distinguir incorporados → fallback fail-closed ──────────
  {
    const live = linhaLive({
      id: 980,
      pedidoId: 72,
      dia: "2026-12-03",
      motor: motorDosPedidos([order(72, "2026-12-03", 90)]),
      incorporadoImportId: 99,
    });
    const { deps, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [] },
      liveRows: [live],
      lerParaLeituraLive: async () => { throw new Error("falha de leitura"); },
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-03" });
    ok("fail-closed: fallback não roda", chamadasFallback.length === 0);
    ok("fail-closed: limitação marcada", r.fallbackBloqueado && r.fallbackBloqueado.failClosed === true
      && r.diasPorFonte["2026-12-03"] === "sem_dado");
  }

  // ── 9f. Falha oficial em faixa conhecida não vira ausência comprovada ────
  {
    const { deps, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [{ fonte: "central", de: "2026-12-02", ate: "2026-12-02" }] },
      ligada: false,
      proibirLive: true,
    });
    const r = await carregar(deps, { de: "2026-12-02", ate: "2026-12-02" });
    ok("oficial falhou: não vira dia oficial vazio", r.fontes.central === null && r.diasPorFonte["2026-12-02"] === "ao_vivo");
    ok("oficial falhou: registro de falha e fallback", Array.isArray(r.falhasOficiais) && r.falhasOficiais.length === 1
      && chamadasFallback.length === 1);
  }

  // ── 9g. Cobertura incompleta da conta marca recorte provisório ────────────
  {
    const motorLive = motorDosPedidos([order(73, "2026-12-03", 90)], { resultados: { "73": 20 } });
    const live = linhaLive({ id: 981, pedidoId: 73, dia: "2026-12-03", motor: motorLive });
    const { deps } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [] },
      liveRows: [live],
      estado: { ultima_varredura_em: "2026-12-03T11:58:00.000Z", ultimo_pedido_em: "2026-12-03T11:55:00.000Z", cobertura_incompleta: true },
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-03" });
    ok("cobertura incompleta: pedido calculável continua provisório", r.pedidos[0].resultado === 20 && r.pedidos[0].provisorio === true);
    ok("cobertura incompleta: flag da conta separada da qualidade", r.incompletoLive === false && r.live.coberturaIncompleta === true);
  }

  // ── 9h. Sobreposição falhou: leitura auxiliar comprova dias ocupados ─────
  {
    const chamadasAux = [];
    const { deps, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [] },
      sobreporSnapshot: async () => { throw new Error("falha da sobreposição"); },
      lerParaLeituraLive: async (db, args) => {
        chamadasAux.push(args);
        return [
          { data_pedido: "2026-12-03", incorporado_import_id: null },
          { data_pedido: "2026-12-04", incorporado_import_id: 99 },
        ];
      },
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-05" });
    ok("sobreposição falhou: auxiliar limita conta e período", chamadasAux.length === 1
      && chamadasAux[0].clienteContaId === 41 && chamadasAux[0].dateFrom === "2026-12-03" && chamadasAux[0].dateTo === "2026-12-05");
    ok("sobreposição falhou: só o dia comprovadamente vazio vai ao fallback", chamadasFallback.length === 1
      && chamadasFallback[0].segmentos.length === 1 && chamadasFallback[0].segmentos[0].de === "2026-12-05");
    ok("sobreposição falhou: dias ocupados ficam sem_dado", r.diasPorFonte["2026-12-03"] === "sem_dado"
      && r.diasPorFonte["2026-12-04"] === "sem_dado" && r.diasPorFonte["2026-12-05"] === "ao_vivo");
    ok("sobreposição falhou: motivo explícito", r.fallbackBloqueado && r.fallbackBloqueado.motivo.includes("leitura combinada")
      && r.fallbackBloqueado.porDia.length === 2);
  }

  // ── 9i. Sobreposição e auxiliar falharam: fail-closed total ───────────────
  {
    const { deps, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [] },
      sobreporSnapshot: async () => { throw new Error("falha da sobreposição"); },
      lerParaLeituraLive: async () => { throw new Error("falha auxiliar"); },
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-04" });
    ok("dupla falha: fallback bloqueado", chamadasFallback.length === 0);
    ok("dupla falha: fail-closed marcado", r.fallbackBloqueado && r.fallbackBloqueado.failClosed === true);
    ok("dupla falha: dias sem_dado", r.diasPorFonte["2026-12-03"] === "sem_dado" && r.diasPorFonte["2026-12-04"] === "sem_dado");
  }

  // ── 9j. Tabelas ausentes comprovadas (auxiliar null) liberam fallback ────
  {
    const { deps, chamadasFallback } = criarDeps({
      snapshots: {},
      cobertura: { segmentos: [] },
      sobreporSnapshot: async () => { throw new Error("falha da sobreposição"); },
      lerParaLeituraLive: async () => null,
    });
    const r = await carregar(deps, { de: "2026-12-03", ate: "2026-12-03" });
    ok("tabelas ausentes: fallback liberado", chamadasFallback.length === 1 && r.fallbackBloqueado === null);
  }

  // ── 10. Guarda de escrita do mock (nenhuma operação de escrita) ───────────
  {
    const { db } = criarDeps({});
    let bloqueou = false;
    try { await db.query("UPDATE central_vendas_imports SET status = 'x'", []); } catch { bloqueou = true; }
    ok("mock rejeita escrita", bloqueou);
  }

  console.log(`\nchatIaVendasCentralLive: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
