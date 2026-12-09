// server/tests/chatIaMargemAnuncio.test.js
//
// Fase 4 — margem_prejuizo por anúncio (PROJETADA × REALIZADA/EFETIVA).
// Exercita a tool pela via REAL (criarRegistro + executar), sem Postgres e sem
// rede: o pool é mockado só para autorização e o Margin Snapshot é um service
// FAKE injetado em deps.marginSnapshotRead.
//
// Cobre: compatibilidade da chamada antiga (LOSS/active/limite 10), MLB exato
// (igualdade, nunca o anúncio parecido), título, lista todos paginada,
// limite/teto, ativo/pausado, leitura desabilitada, snapshot ausente (inclusive
// realizada fallback), realizada ausente, escopo cliente/conta pelo executor,
// nenhum fetch/escrita e descrição/schema da tool.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const pool = require("../config/database");
const { criarRegistro } = require("../services/chatIa/tools");
const saida = require("../services/chatIa/saida");

const NOW = new Date("2026-12-04T15:00:00.000Z"); // 12:00 em São Paulo
const STATUS_MARGEM = ["HEALTHY", "LOW_MARGIN", "LOSS", "UNVALIDATED", "SUSPECT_DATA", "RECONCILING"];

// ── Mundo mockado de autorização (mesmo padrão de chatIaToolsAnuncios) ───────
const CLIENTES = {
  1: { id: 1, slug: "cli-1", nome: "Cliente Um", ativo: true },
  2: { id: 2, slug: "cli-2", nome: "Cliente Dois", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200 };
const MEMBROS = { 10: [100], 20: [200] };
const CONTAS = {
  101: { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja Um", external_account_id: "555", is_primary: true },
  201: { id: 201, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Loja Dois", external_account_id: "777", is_primary: true },
};

const acessa = (userId, clienteId) => (MEMBROS[userId] || []).includes(CLIENTE_SQUAD[clienteId]);
const gestorA = { id: 10, role: "membro" };
const gestorB = { id: 20, role: "user" };

let sqlLog = [];
let fetches = 0;

function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  sqlLog.push({ q, params });
  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) {
    const c = Object.values(CLIENTES).find((x) => x.slug === params[0]);
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:RESOLVE_CLIENTE_ID")) {
    const c = CLIENTES[Number(params[0])];
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_ADMIN")) return { rows: CLIENTES[Number(params[0])] ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_SELLER")) return { rows: [] };
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) {
    return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  }
  if (q.includes("authz:PORTFOLIO_ADMIN_ALL") || q.includes("painelAcesso:ADMIN_TODOS")) {
    return { rows: Object.values(CLIENTES) };
  }
  if (q.includes("authz:PORTFOLIO_INTERNAL_BY_SQUAD") || q.includes("painelAcesso:CLIENTES_DOS_SQUADS")) {
    const u = Number(params[0]);
    return { rows: Object.values(CLIENTES).filter((c) => acessa(u, c.id)) };
  }
  if (q.includes("painelAcesso:")) return { rows: [] };
  if (q.includes("chatIa:CONTAS_MELI_DO_CLIENTE")) {
    const cid = Number(params[0]);
    return { rows: Object.values(CONTAS).filter((c) => c.cliente_id === cid && c.marketplace === "meli") };
  }
  if (q.includes("chatIa:CONTA_POR_ID")) {
    const c = CONTAS[Number(params[0])];
    return { rows: c ? [c] : [] };
  }
  return { rows: [] };
}

// ── Itens no contrato do read service (comporItem) ─────────────────────────
function itemFake({
  itemId, titulo, sku = null, status = "LOSS", statusAnuncio = "active",
  preco = 100, marginPercent = -10, profit = -10, confianca = "CONFIAVEL", limiteInferior = false,
  hasOrders = false, unidades = null, pedidos = null, receita = null, resultadoTotal = null,
  realizadoPercent = null, realizadoProfit = null, calculatedAt = "2026-12-02T09:00:00.000Z",
  refreshStatus = "fresh", problema = null,
}) {
  return {
    itemId, titulo, sku, status,
    diagnostico: { statusAnuncio },
    precoVigente: { precoComprador: preco, precoCalculo: preco, precoCheio: preco },
    margin: {
      projected: { marginPercent, profit },
      realized: hasOrders
        ? { marginPercent: realizadoPercent, profit: realizadoProfit, computable: true }
        : { marginPercent: null, profit: null, computable: false },
    },
    projected: { profit, confianca, limiteInferior, rebate: null },
    sales: { hasOrders, unidades, pedidos, receita, resultadoRecalculado: resultadoTotal },
    snapshot: { calculatedAt, refreshStatus },
    problema,
    // Campos grandes que a tool NUNCA deve repassar.
    fields: { segredo: "segredo-nao-pode-sair" },
    projectedVsRealized: { segredo: "x" },
  };
}

function itensPadrao() {
  return [
    itemFake({
      itemId: "MLB1000", titulo: "Produto Parecido", sku: "SKU1000", status: "LOSS",
      preco: 50, marginPercent: -20, profit: -10,
    }),
    itemFake({
      itemId: "MLB100", titulo: "Produto Exato", sku: "SKU100", status: "LOSS",
      preco: 99.9, marginPercent: -12.5, profit: -8.5,
      hasOrders: true, unidades: 2, pedidos: 1, receita: 199.8, resultadoTotal: -3,
      realizadoPercent: -3, realizadoProfit: -1.5, problema: "Margem negativa",
    }),
    itemFake({
      itemId: "MLB10", titulo: "Produto Dez", sku: "SKU10", status: "LOSS",
      preco: 10, marginPercent: -5, profit: -1,
    }),
    itemFake({
      itemId: "MLB200", titulo: "Produto Saudável", sku: "SKU200", status: "HEALTHY",
      preco: 80, marginPercent: 0, profit: 0, confianca: "CONFIAVEL",
    }),
    itemFake({
      itemId: "MLB300", titulo: "Produto Pausado", sku: "SKU300", status: "LOSS",
      statusAnuncio: "paused", preco: 30, marginPercent: -15, profit: -7,
      hasOrders: true, unidades: 1, pedidos: 1, receita: 30, resultadoTotal: -7,
      realizadoPercent: -20, realizadoProfit: -7,
    }),
    itemFake({
      itemId: "MLB400", titulo: "Produto Sem Dados", sku: "SKU400", status: "UNVALIDATED",
      preco: 40, marginPercent: null, profit: null, confianca: "BLOQUEADA", limiteInferior: true,
      problema: "Falta custo",
    }),
  ];
}

function itensMuitos(total = 25) {
  return Array.from({ length: total }, (_, i) => itemFake({
    itemId: `MLB${500 + i}`,
    titulo: `Produto ${500 + i}`,
    sku: `SKU${500 + i}`,
    status: "LOSS",
    preco: 100 + i,
    marginPercent: -10,
    profit: -10,
  }));
}

function periodoFake(params = {}) {
  const referencia = { hoje: "2026-12-04", ontem: "2026-12-03", fuso: "America/Sao_Paulo" };
  if (params.periodo) {
    const [ano, mes] = params.periodo.split("-").map(Number);
    const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    return {
      dateFrom: `${params.periodo}-01`,
      dateTo: `${params.periodo}-${String(ultimoDia).padStart(2, "0")}`,
      modo: "mes",
      periodo: params.periodo,
      rotulo: `${params.periodo}`,
      referencia,
    };
  }
  if (params.dateFrom && params.dateTo) {
    return {
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
      modo: "personalizado",
      periodo: null,
      rotulo: `${params.dateFrom} a ${params.dateTo}`,
      referencia,
    };
  }
  return {
    dateFrom: "2026-11-04",
    dateTo: "2026-12-03",
    modo: "ultimos30",
    periodo: null,
    rotulo: "Últimos 30 dias (até 03/12/2026)",
    referencia,
  };
}

const COBERTURA = {
  estado: "PARCIAL",
  meses: 1,
  mesesComImport: 1,
  origem: "published",
  sincronizadoAte: "2026-12-03",
  ultimaPublicacaoEm: "2026-12-04T06:00:00.000Z",
  ultimoImportEm: "2026-12-04T05:00:00.000Z",
  lacunas: [],
};

function vendasFake(indisponivel = false) {
  if (indisponivel) {
    return {
      sincronizado: false,
      pedidosNoPeriodo: 0,
      cobertura: { estado: "SEM_SINCRONIZACAO", sincronizadoAte: null, ultimaPublicacaoEm: null, ultimoImportEm: null, lacunas: [] },
      realizado: null,
      realizado_motivo: "SEM_SINCRONIZACAO",
      realizado_mensagem: "Nenhuma sincronização cobre este período. O realizado está indisponível — não é zero.",
    };
  }
  return { sincronizado: true, pedidosNoPeriodo: 4, cobertura: COBERTURA };
}

function criarMarginFake({ itens = itensPadrao() } = {}) {
  return {
    habilitado: true,
    estado: "ready",
    itens,
    realizadoIndisponivel: false,
    resumoChamadas: 0,
    listarChamadas: [],
    carregadaChamadas: [],
    resumoArgs: null,
    reset() {
      this.resumoChamadas = 0;
      this.listarChamadas = [];
      this.carregadaChamadas = [];
      this.resumoArgs = null;
    },
    async leituraHabilitada() { return this.habilitado; },
    async obterResumo(params) {
      this.resumoChamadas += 1;
      this.resumoArgs = { ...params };
      if (!this.habilitado) return { ok: true, habilitado: false, modo: "legacy" };
      if (this.estado === "missing") {
        return {
          ok: true, habilitado: true, modo: "snapshot", estado: "missing",
          snapshot: { totalItens: null, ultimoCalculoEm: null, foraDoCatalogo: null },
          kpis: null, acao: "refresh",
        };
      }
      return {
        ok: true, habilitado: true, modo: "snapshot", estado: "ready",
        snapshot: { totalItens: this.itens.length, ultimoCalculoEm: "2026-12-02T09:00:00.000Z", foraDoCatalogo: 0 },
        kpis: {
          total: this.itens.length,
          porStatus: { HEALTHY: 1, LOW_MARGIN: 1, LOSS: 2, UNVALIDATED: 1, SUSPECT_DATA: 1, RECONCILING: 0 },
          anuncios: { total: this.itens.length, ativos: 5, pausados: 1 },
          comMargem: this.itens.length - 1,
          lcPrejuizo: -15.5,
          limiteInferior: { total: 1, LOSS: 1, LOW_MARGIN: 0 },
        },
      };
    },
    async listarItens(params = {}) {
      this.listarChamadas.push({ ...params });
      const periodo = periodoFake(params);
      const vendas = vendasFake(this.realizadoIndisponivel);
      if (this.estado === "missing") {
        return {
          ok: true, estado: "missing", itens: [],
          paginacao: { page: 1, limit: params.limit || 50, total: null, totalPaginas: null },
          periodo, vendas,
        };
      }
      let lista = this.itens.slice();
      if (params.busca) {
        const termo = String(params.busca).toLowerCase();
        lista = lista.filter((it) => String(it.itemId).toLowerCase().includes(termo)
          || String(it.titulo || "").toLowerCase().includes(termo)
          || String(it.sku || "").toLowerCase().includes(termo));
      }
      if (params.status) {
        const set = new Set(String(params.status).split(",").map((s) => s.trim()));
        lista = lista.filter((it) => set.has(it.status));
      }
      if (params.statusAnuncio) {
        lista = lista.filter((it) => it.diagnostico.statusAnuncio === params.statusAnuncio);
      }
      const rank = { LOSS: 0, LOW_MARGIN: 1 };
      lista.sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2) || String(a.itemId).localeCompare(String(b.itemId)));
      const page = params.page || 1;
      const limit = params.limit || 50;
      const total = lista.length;
      const totalPaginas = Math.max(Math.ceil(total / limit), 1);
      return {
        ok: true,
        estado: "ready",
        itens: lista.slice((page - 1) * limit, page * limit),
        paginacao: { page, limit, total, totalPaginas },
        ordenacao: { chave: params.ordenacao || "margin_percent", direcao: params.direcao || "ASC" },
        periodo,
        vendas,
        ultimoCalculoEm: "2026-12-02T09:00:00.000Z",
      };
    },
    async carregarRealizadaDoPeriodo(args = {}) {
      this.carregadaChamadas.push({
        clienteSlug: args.cliente && args.cliente.slug,
        clienteContaId: args.conta && args.conta.id,
        periodo: args.periodo,
        dateFrom: args.dateFrom,
        dateTo: args.dateTo,
      });
      const periodo = periodoFake(args);
      if (this.realizadoIndisponivel) {
        return {
          periodo, sincronizado: false, pedidosNoPeriodo: 0,
          porMlb: new Map(), reembolsoPorMlb: new Map(), cobertura: { estado: "SEM_SINCRONIZACAO", lacunas: [] },
          indisponivel: { motivo: "SEM_SINCRONIZACAO", mensagem: "Nenhuma sincronização cobre este período. O realizado está indisponível — não é zero." },
        };
      }
      return {
        periodo, sincronizado: true, pedidosNoPeriodo: 3,
        porMlb: new Map([["MLB999", {
          unidades: 3,
          pedidos: new Set(["p1"]),
          receita: 300,
          resultadoPersistido: { itensComValor: 1, soma: 15 },
          ultimaVendaEm: "2026-12-02",
        }]]),
        reembolsoPorMlb: new Map(),
        cobertura: COBERTURA,
        indisponivel: null,
        fallbackObservedAt: "2026-12-04T05:00:00.000Z",
      };
    },
  };
}

const reg = criarRegistro([require("../services/chatIa/tools/margem.js")]);

function deps(margin) {
  return { marginSnapshotRead: margin, now: NOW };
}

test("margem_prejuizo por anúncio: PROJETADA × REALIZADA/EFETIVA", async (t) => {
  const originalQuery = pool.query;
  const originalFetch = global.fetch;
  pool.query = async (sql, params) => mock(sql, params);
  global.fetch = async () => { fetches += 1; throw new Error("rede proibida no teste"); };

  try {
    await t.test("descrição e schema distinguem PROJETADA de REALIZADA/EFETIVA", () => {
      const def = reg.obter("margem_prejuizo");
      assert.ok(def, "tool margem_prejuizo registrada com o mesmo nome");
      assert.match(def.descricao, /PROJETADA/);
      assert.match(def.descricao, /(REALIZADA|EFETIVA)/);
      assert.match(def.descricao, /MLB/);
      assert.match(def.descricao, /todos/);
      assert.match(def.descricao, /conta/i);
      assert.equal(def.escopo, "conta_obrigatoria");
      assert.deepEqual(
        [...def.schema.properties.status.enum].sort(),
        [...STATUS_MARGEM, "LOSS_E_LOW_MARGIN", "todos"].sort()
      );
      assert.deepEqual([...def.schema.properties.statusAnuncio.enum].sort(), ["active", "paused", "todos"].sort());
      assert.equal(def.schema.properties.limite.maximum, 20);
      assert.equal(def.schema.properties.limite.minimum, 1);
      assert.ok(def.schema.properties.busca);
      assert.ok(def.schema.properties.page);
      assert.ok(def.schema.properties.ordenacao);
      assert.ok(def.schema.properties.periodo);
      assert.ok(def.schema.properties.de);
      assert.ok(def.schema.properties.ate);
    });

    await t.test("chamada antiga mantém LOSS/active/limite 10 e o header de KPIs", async () => {
      const margin = criarMarginFake();
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1" }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      assert.equal(margin.resumoChamadas, 1);
      assert.equal(margin.listarChamadas.length, 1);
      const chamada = margin.listarChamadas[0];
      assert.equal(chamada.status, "LOSS");
      assert.equal(chamada.statusAnuncio, "active");
      assert.equal(chamada.limit, 10);
      assert.equal(chamada.page, 1);
      assert.equal(chamada.ordenacao, "worklist");
      assert.equal(chamada.clienteSlug, "cli-1");
      assert.equal(chamada.clienteContaId, 101);
      assert.equal(chamada.periodo, "2026-12", "realizada do anúncio usa o mês corrente de São Paulo");
      assert.equal(r.saida.escopo, "conta");
      assert.equal(r.saida.conta.indice, 1);
      assert.equal("id" in r.saida.conta, false);
      {
        const txt = JSON.stringify(r.saida);
        assert.equal(!txt.includes("101") && !txt.includes("555") && !txt.includes("externalAccountId") && !/"cliente_id"|"user_id"/.test(txt), true);
      }
      assert.equal(r.saida.estado, "ready");
      assert.equal(r.saida.status, "LOSS");
      assert.equal(r.saida.statusAnuncio, "active");
      assert.equal(r.saida.totalLoss, 2);
      assert.equal(r.saida.lcPrejuizo, -15.5);
      assert.equal(r.saida.limiteInferior.total, 1);
      assert.equal(r.saida.suspeitos.SUSPECT_DATA, 1);
      assert.ok(r.saida.avisos.some((a) => /PROJETADA/i.test(a)));
      assert.ok(r.saida.avisos.some((a) => /NÃO prejuízo/i.test(a)));
      assert.ok(r.saida.avisos.some((a) => /REALIZADA|EFETIVA/i.test(a)));
      assert.equal(r.saida.frescor.ultimoCalculoEm, "2026-12-02T09:00:00.000Z");
      assert.equal(r.saida.periodoRealizado.periodo, "2026-12");
      assert.equal(r.saida.periodoRealizado.de, "2026-12-01");
      assert.equal(r.saida.periodoRealizado.ate, "2026-12-31");
      assert.ok(r.saida.coberturaRealizado);

      const item = r.saida.itens.find((i) => i.itemId === "MLB100");
      assert.ok(item);
      assert.equal(item.precoVigente, 99.9);
      assert.equal(item.statusAnuncio, "active");
      assert.equal(item.projetada.margemPercent, -12.5);
      assert.equal(item.projetada.lucroUnidade, -8.5);
      assert.equal(item.projetada.confianca, "CONFIAVEL");
      assert.equal(item.projetada.limiteInferior, false);
      assert.equal(item.realizada.margemPercent, -3);
      assert.equal(item.realizada.lucroUnidade, -1.5);
      assert.equal(item.realizada.lucroTotal, -3);
      assert.equal(item.realizada.pedidos, 1);
      assert.equal(item.realizada.unidades, 2);
      assert.equal(item.snapshot.calculatedAt, "2026-12-02T09:00:00.000Z");
      assert.equal(item.problema, "Margem negativa");
      assert.ok(!JSON.stringify(r.saida).includes("segredo"));
    });

    await t.test("busca por MLB exato usa igualdade e não devolve o anúncio parecido", async () => {
      const margin = criarMarginFake();
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", busca: "MLB100" }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      const chamada = margin.listarChamadas[0];
      assert.equal(chamada.busca, "MLB100");
      assert.equal(chamada.status, undefined, "busca específica sem status omite o filtro de status");
      assert.equal(chamada.statusAnuncio, undefined, "busca específica inclui pausados quando não filtrado");
      assert.equal(r.saida.status, "todos");
      assert.equal(r.saida.statusAnuncio, "todos");
      assert.equal(r.saida.itens.length, 1);
      assert.equal(r.saida.itens[0].itemId, "MLB100");
      assert.ok(!r.saida.itens.some((i) => i.itemId === "MLB1000"));
      assert.equal(r.saida.totalItens, 1);
      assert.equal(r.saida.paginacao.total, 1);
      assert.equal(margin.carregadaChamadas.length, 0, "realizada já vem do listarItens; não repete leitura");
    });

    await t.test("MLB exato sem linha projetada devolve projetadaAusente + realizada do período", async () => {
      const margin = criarMarginFake();
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", busca: "MLB999" }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      assert.equal(r.saida.itens.length, 0);
      assert.equal(r.saida.projetadaAusente.itemId, "MLB999");
      assert.equal(r.saida.projetadaAusente.motivo, "SEM_LINHA_PROJETADA");
      assert.match(r.saida.projetadaAusente.mensagem, /projetada/i);
      assert.match(r.saida.projetadaAusente.limitacao, /não é composta|sem linha/i);
      assert.equal(r.saida.projetadaAusente.vendasRealizadas.unidades, 3);
      assert.equal(r.saida.projetadaAusente.vendasRealizadas.receita, 300);
      assert.equal(r.saida.projetadaAusente.vendasRealizadas.resultadoPersistido, 15);
      assert.equal(r.saida.projetadaAusente.vendasRealizadas.pedidos, 1);
      assert.equal(margin.carregadaChamadas.length, 1, "uma leitura de realizada para o MLB sem snapshot");
      assert.equal(margin.carregadaChamadas[0].clienteSlug, "cli-1");
      assert.equal(margin.carregadaChamadas[0].clienteContaId, 101);
      assert.equal(margin.carregadaChamadas[0].periodo, "2026-12");
      assert.equal(r.saida.periodoRealizado.periodo, "2026-12");
    });

    await t.test("busca por título delega ao serviço e não adivinha MLB sem resultado", async () => {
      const margin = criarMarginFake();
      const comResultado = await reg.executar("margem_prejuizo", { cliente: "cli-1", busca: "Produto" }, { user: gestorA }, deps(margin));
      assert.equal(comResultado.ok, true);
      assert.equal(margin.listarChamadas[0].busca, "Produto");
      assert.equal(margin.listarChamadas[0].status, undefined);
      assert.ok(comResultado.saida.itens.length > 1, "título pode casar vários anúncios");
      assert.ok(comResultado.saida.itens.some((i) => i.itemId === "MLB1000"));

      margin.reset();
      const semResultado = await reg.executar("margem_prejuizo", { cliente: "cli-1", busca: "Inexistente" }, { user: gestorA }, deps(margin));
      assert.equal(semResultado.ok, true);
      assert.equal(semResultado.saida.itens.length, 0);
      assert.equal(semResultado.saida.projetadaAusente, undefined, "sem MLB exato não inventa projetadaAusente");
      assert.equal(margin.carregadaChamadas.length, 0, "título sem resultado não lê realizada por MLB");
      assert.ok(semResultado.saida.avisos.some((a) => /nenhum MLB/i.test(a)));
    });

    await t.test("lista todos omite status, pagina e mantém ordenação", async () => {
      const margin = criarMarginFake({ itens: itensMuitos(25) });
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", status: "todos", page: 2, limite: 20 }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      const chamada = margin.listarChamadas[0];
      assert.equal(chamada.status, undefined, "status=todos omite o filtro");
      assert.equal(chamada.statusAnuncio, "active", "chamada antiga sem busca mantém active");
      assert.equal(chamada.page, 2);
      assert.equal(chamada.limit, 20);
      assert.equal(chamada.ordenacao, "worklist");
      assert.equal(r.saida.status, "todos");
      assert.equal(r.saida.paginacao.page, 2);
      assert.equal(r.saida.paginacao.total, 25);
      assert.equal(r.saida.paginacao.totalPaginas, 2);
      assert.equal(r.saida.paginacao.limite, 20);
      assert.equal(r.saida.itens.length, 5);
      assert.equal(r.saida.itens[0].itemId, "MLB520");
      assert.equal(r.saida.totalItens, 25);
    });

    await t.test("limite tem teto 20 e chamadas acima são rejeitadas sem leitura", async () => {
      const margin = criarMarginFake({ itens: itensMuitos(10) });
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", limite: 20 }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      assert.equal(margin.listarChamadas[0].limit, 20);

      margin.reset();
      const acima = await reg.executar("margem_prejuizo", { cliente: "cli-1", limite: 21 }, { user: gestorA }, deps(margin));
      assert.equal(acima.ok, false);
      assert.equal(acima.saida.erro, "ARGUMENTOS_INVALIDOS");
      assert.equal(margin.resumoChamadas, 0);
      assert.equal(margin.listarChamadas.length, 0);
    });

    await t.test("status financeiro usa o enum real (HEALTHY) sem inventar filtro", async () => {
      const margin = criarMarginFake();
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", status: "HEALTHY" }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      assert.equal(margin.listarChamadas[0].status, "HEALTHY");
      assert.deepEqual(r.saida.itens.map((i) => i.itemId), ["MLB200"]);
      assert.equal(r.saida.status, "HEALTHY");
    });

    await t.test("statusAnuncio explícito e busca específica incluem pausado", async () => {
      const margin = criarMarginFake();
      const pausados = await reg.executar("margem_prejuizo", { cliente: "cli-1", statusAnuncio: "paused" }, { user: gestorA }, deps(margin));
      assert.equal(margin.listarChamadas[0].statusAnuncio, "paused");
      assert.deepEqual(pausados.saida.itens.map((i) => i.itemId), ["MLB300"]);

      margin.reset();
      const buscaPausado = await reg.executar("margem_prejuizo", { cliente: "cli-1", busca: "MLB300" }, { user: gestorA }, deps(margin));
      assert.equal(margin.listarChamadas[0].statusAnuncio, undefined);
      assert.deepEqual(buscaPausado.saida.itens.map((i) => i.itemId), ["MLB300"]);
      assert.equal(buscaPausado.saida.itens[0].statusAnuncio, "paused");
    });

    await t.test("leitura desabilitada não chama resumo nem lista", async () => {
      const margin = criarMarginFake();
      margin.habilitado = false;
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1" }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      assert.equal(r.saida.disponivel, false);
      assert.equal(margin.resumoChamadas, 0);
      assert.equal(margin.listarChamadas.length, 0);
      assert.equal(margin.carregadaChamadas.length, 0);
    });

    await t.test("snapshot ausente: chamada antiga não vira 0; MLB exato usa realizada fallback", async () => {
      const margin = criarMarginFake();
      margin.estado = "missing";

      const antiga = await reg.executar("margem_prejuizo", { cliente: "cli-1" }, { user: gestorA }, deps(margin));
      assert.equal(antiga.ok, true);
      assert.equal(antiga.saida.disponivel, false);
      assert.match(antiga.saida.motivo, /não calculada/i);
      assert.equal(margin.listarChamadas.length, 0);
      assert.equal(margin.carregadaChamadas.length, 0);

      margin.reset();
      const exato = await reg.executar("margem_prejuizo", { cliente: "cli-1", busca: "MLB999" }, { user: gestorA }, deps(margin));
      assert.equal(exato.ok, true);
      assert.equal(exato.saida.estado, "missing");
      assert.equal(exato.saida.projetadaAusente.itemId, "MLB999");
      assert.equal(margin.listarChamadas.length, 0, "sem snapshot nem tenta listar itens");
      assert.equal(margin.carregadaChamadas.length, 1, "uma leitura da realizada para o MLB");
      assert.equal(exato.saida.projetadaAusente.vendasRealizadas.receita, 300);
    });

    await t.test("realizada ausente fica null; zero projetado legítimo permanece 0", async () => {
      const margin = criarMarginFake();
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", status: "todos" }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);

      const zero = r.saida.itens.find((i) => i.itemId === "MLB200");
      assert.ok(zero);
      assert.equal(zero.projetada.margemPercent, 0);
      assert.equal(zero.projetada.lucroUnidade, 0);
      assert.equal(zero.realizada, null, "sem venda = null, nunca 0");

      const semDados = r.saida.itens.find((i) => i.itemId === "MLB400");
      assert.ok(semDados);
      assert.equal(semDados.projetada.margemPercent, null);
      assert.equal(semDados.projetada.lucroUnidade, null);
      assert.equal(semDados.realizada, null);
      assert.equal(semDados.projetada.limiteInferior, true);
    });

    await t.test("Central indisponível: realizado null + motivo, sem zerar item", async () => {
      const margin = criarMarginFake();
      margin.realizadoIndisponivel = true;
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", status: "todos" }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      assert.equal(r.saida.realizadoIndisponivel.motivo, "SEM_SINCRONIZACAO");
      assert.equal(r.saida.realizadoIndisponivel.realizado, undefined);
      assert.ok(r.saida.itens.every((i) => i.realizada === null));
      assert.equal(r.saida.coberturaRealizado.estado, "SEM_SINCRONIZACAO");
    });

    await t.test("período explícito é preservado; formato inválido retorna PERIODO_INVALIDO", async () => {
      const margin = criarMarginFake();
      const mes = await reg.executar("margem_prejuizo", { cliente: "cli-1", periodo: "2026-11" }, { user: gestorA }, deps(margin));
      assert.equal(mes.ok, true);
      assert.equal(margin.listarChamadas[0].periodo, "2026-11");
      assert.equal(margin.listarChamadas[0].dateFrom, undefined);

      margin.reset();
      const datas = await reg.executar(
        "margem_prejuizo",
        { cliente: "cli-1", de: "2026-11-01", ate: "2026-11-30" },
        { user: gestorA },
        deps(margin)
      );
      assert.equal(datas.ok, true);
      assert.equal(margin.listarChamadas[0].dateFrom, "2026-11-01");
      assert.equal(margin.listarChamadas[0].dateTo, "2026-11-30");

      margin.reset();
      const futuro = await reg.executar("margem_prejuizo", { cliente: "cli-1", periodo: "2027-01" }, { user: gestorA }, deps(margin));
      assert.equal(futuro.ok, false);
      assert.equal(futuro.saida.erro, "PERIODO_INVALIDO");
      assert.equal(margin.listarChamadas.length, 0);

      const meio = await reg.executar("margem_prejuizo", { cliente: "cli-1", de: "2026-11-01" }, { user: gestorA }, deps(margin));
      assert.equal(meio.ok, false);
      assert.equal(meio.saida.erro, "PERIODO_INVALIDO");

      const dataImpossivel = await reg.executar(
        "margem_prejuizo",
        { cliente: "cli-1", de: "2026-11-01", ate: "2026-11-31" },
        { user: gestorA },
        deps(margin)
      );
      assert.equal(dataImpossivel.ok, false);
      assert.equal(dataImpossivel.saida.erro, "PERIODO_INVALIDO");
      assert.equal(margin.listarChamadas.length, 0);
    });

    await t.test("escopo cliente/conta vem do executor autorizado, sem fallback", async () => {
      const margin = criarMarginFake();
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-2" }, { user: gestorB }, deps(margin));
      assert.equal(r.ok, true);
      assert.equal(margin.resumoArgs.clienteSlug, "cli-2");
      assert.equal(margin.resumoArgs.clienteContaId, 201);
      assert.equal(margin.listarChamadas[0].clienteSlug, "cli-2");
      assert.equal(margin.listarChamadas[0].clienteContaId, 201);

      margin.reset();
      const alheio = await reg.executar("margem_prejuizo", { cliente: "cli-2" }, { user: gestorA }, deps(margin));
      assert.equal(alheio.ok, false);
      assert.equal(alheio.saida.erro, "CLIENTE_FORA_DA_CARTEIRA");
      assert.equal(margin.resumoChamadas, 0);
      assert.equal(margin.listarChamadas.length, 0);

      const contaAlheia = await reg.executar("margem_prejuizo", { cliente: "cli-1", contaId: 2 }, { user: gestorA }, deps(margin));
      assert.equal(contaAlheia.ok, false);
      assert.equal(contaAlheia.saida.erro, "CONTA_NAO_ENCONTRADA");
      assert.equal(margin.resumoChamadas, 0);
      assert.equal(margin.listarChamadas.length, 0);
    });

    await t.test("saída é enxuta (≤ 8 KB) mesmo com 20 itens", async () => {
      const margin = criarMarginFake({ itens: itensMuitos(40) });
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", status: "todos", limite: 20 }, { user: gestorA }, deps(margin));
      assert.equal(r.ok, true);
      assert.ok(saida.bytesJson(r.saida) <= 8000);
      assert.ok(r.saida.itens.length <= 20);
    });

    await t.test("nenhum fetch (ML/Anthropic) e nenhuma escrita no banco", () => {
      assert.equal(fetches, 0);
      const escrita = sqlLog.some(({ q }) => /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/i.test(q));
      assert.equal(escrita, false);
    });

  } finally {
    pool.query = originalQuery;
    global.fetch = originalFetch;
  }
});


