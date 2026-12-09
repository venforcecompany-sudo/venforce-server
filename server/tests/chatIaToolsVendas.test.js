// server/tests/chatIaToolsVendas.test.js
//
// Tools de vendas/carteira do Chat de IA, exercitadas pela via REAL
// (criarRegistro + executar), sem Postgres e sem rede:
//   - o pool é mockado por marcador SQL (authz/painelAcesso/chatIa);
//   - o Painel (carteira) recebe um repositório FAKE por injeção;
//   - vendas recebem `carregarVendasHibrido` FAKE + `agora` fixo
//     (2026-12-03 15:00 de São Paulo).
//
// Cobre: isolamento da carteira por ids, ordenação, comparação com UMA carga,
// limites de 366 dias, fonte por dia (Central x ao vivo x sem_dado), totais
// separados (lucro só Central), série diária/semanal/mensal, avisos, top N,
// nada disponível e teto de 8 KB. Nunca carrega pedido real.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");
const { criarRegistro } = require("../services/chatIa/tools");
const saida = require("../services/chatIa/saida");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

// ── Mundo mockado (mesmo padrão de chatIaAutorizacao.test.js) ───────────────
const CLIENTES = {
  1: { id: 1, slug: "cli-1", nome: "Cliente Um", ativo: true },
  2: { id: 2, slug: "cli-2", nome: "Cliente Dois", ativo: true },
  3: { id: 3, slug: "cli-3", nome: "Cliente Tres", ativo: true },
  4: { id: 4, slug: "cli-4", nome: "Cliente Quatro", ativo: true },
  5: { id: 5, slug: "cli-5", nome: "Cliente Cinco", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200, 3: 100, 4: 100 };
const MEMBROS = { 10: [100], 20: [200] };
const GESTOR_RESP = { 10: [5] };
const CONTAS = {
  101: { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja Um", external_account_id: "555", is_primary: true },
  102: { id: 102, cliente_id: 1, marketplace: "meli", ativo: false, nome: "Loja Um antiga", external_account_id: "556", is_primary: false },
  103: { id: 103, cliente_id: 1, marketplace: "shopee", ativo: true, nome: "Shopee Um", external_account_id: "s1", is_primary: false },
  201: { id: 201, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Loja Dois", external_account_id: "777", is_primary: true },
  301: { id: 301, cliente_id: 3, marketplace: "meli", ativo: true, nome: "Tres A", external_account_id: "888", is_primary: true },
  302: { id: 302, cliente_id: 3, marketplace: "meli", ativo: true, nome: "Tres B", external_account_id: "889", is_primary: false },
};

function acessaSquad(userId, clienteId) {
  return (MEMBROS[userId] || []).includes(CLIENTE_SQUAD[clienteId]);
}

const sqlLog = [];
function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  sqlLog.push(q);
  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) {
    const c = Object.values(CLIENTES).find((x) => x.slug === params[0]);
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:RESOLVE_CLIENTE_ID")) {
    const c = CLIENTES[Number(params[0])];
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_ADMIN")) return { rows: CLIENTES[Number(params[0])] ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) return { rows: acessaSquad(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_SELLER")) return { rows: [] };
  if (q.includes("authz:PORTFOLIO_ADMIN_ALL") || q.includes("painelAcesso:ADMIN_TODOS")) {
    return { rows: Object.values(CLIENTES) };
  }
  if (q.includes("authz:PORTFOLIO_INTERNAL_BY_SQUAD") || q.includes("painelAcesso:CLIENTES_DOS_SQUADS")) {
    const u = Number(params[0]);
    return { rows: Object.values(CLIENTES).filter((c) => acessaSquad(u, c.id)) };
  }
  if (q.includes("painelAcesso:CLIENTES_GESTOR")) {
    const u = Number(params[0]);
    return { rows: (GESTOR_RESP[u] || []).map((id) => CLIENTES[id]) };
  }
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) {
    const u = Number(params[0]); const c = Number(params[1]);
    return { rows: acessaSquad(u, c) || (GESTOR_RESP[u] || []).includes(c) ? [{ x: 1 }] : [] };
  }
  if (q.includes("painelAcesso:SQUADS_DO_USUARIO")) {
    const u = Number(params[0]);
    return { rows: (MEMBROS[u] || []).map((id) => ({ id, nome: `S${id}`, slug: `s${id}`, funcao: "gestor" })) };
  }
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

const gestorA = { id: 10, role: "membro" };
const gestorB = { id: 20, role: "user" };
const semCarteira = { id: 30, role: "membro" };

// ── Repositório fake do Painel (carteira) ───────────────────────────────────
// cli-1: fat cai de 10000 (set) para 5000 (out) e lucro 2000 → 1000
// cli-3: fat cai de 10000 (set) para 9000 (out) e lucro 2000 → 1800
// cli-4: sem snapshot em nenhum mês (sem dado)
const RESUMOS = {
  "2026-10": [
    { clienteId: 1, clienteSlug: "cli-1", competencia: "2026-10", faturamento: 5000, mcMedia: 0.2, adsInvestido: null, lucroContribuicao: 1000, lucroContribuicaoPresente: true, sincronizadoEm: null, fonte: "api", mcFonte: null, centralDadosAte: "2026-10-31", centralImportIds: [11] },
    { clienteId: 3, clienteSlug: "cli-3", competencia: "2026-10", faturamento: 9000, mcMedia: 0.2, adsInvestido: null, lucroContribuicao: 1800, lucroContribuicaoPresente: true, sincronizadoEm: null, fonte: "api", mcFonte: null, centralDadosAte: "2026-10-31", centralImportIds: [31] },
  ],
  "2026-09": [
    { clienteId: 1, clienteSlug: "cli-1", competencia: "2026-09", faturamento: 10000, mcMedia: 0.2, adsInvestido: null, lucroContribuicao: 2000, lucroContribuicaoPresente: true, sincronizadoEm: null, fonte: "api", mcFonte: null, centralDadosAte: "2026-09-30", centralImportIds: [10] },
    { clienteId: 3, clienteSlug: "cli-3", competencia: "2026-09", faturamento: 10000, mcMedia: 0.2, adsInvestido: null, lucroContribuicao: 2000, lucroContribuicaoPresente: true, sincronizadoEm: null, fonte: "api", mcFonte: null, centralDadosAte: "2026-09-30", centralImportIds: [30] },
  ],
};

function criarPainelRepo() {
  const calls = [];
  return {
    calls,
    async listarResumosDaCompetencia(ids, competencia) {
      calls.push({ fn: "listarResumosDaCompetencia", ids: [...ids], competencia });
      return (RESUMOS[competencia] || []).filter((r) => ids.includes(Number(r.clienteId)));
    },
    async listarContasDeClientes(ids) {
      calls.push({ fn: "listarContasDeClientes", ids: [...ids] });
      return Object.values(CONTAS).filter((c) => ids.includes(Number(c.cliente_id)));
    },
    async listarImportsDaCompetencia(contaIds, competencia) {
      calls.push({ fn: "listarImportsDaCompetencia", contaIds: [...contaIds], competencia });
      return [];
    },
  };
}

// ── Vendas híbridas FAKE ────────────────────────────────────────────────────
const HOJE = "2026-12-03";
const AGORA = "2026-12-03T18:00:00.000Z"; // 15:00 em São Paulo

function pedido({ data, valor, resultado, unidades = 1, itens = [], fonte = "central", confianca = "confiavel" }) {
  return {
    status: "pago",
    confianca,
    data,
    valor,
    resultado,
    unidades,
    custo: valor / 2,
    frete: 0,
    taxas: 0,
    imposto: 0,
    full: false,
    itens,
    componentes: [],
    fonte,
  };
}

const ITEM = (mlb, titulo, quantidade, receitaProduto, resultado, itemId) => ({
  mlb, titulo, quantidade, receitaProduto, resultado, itemId, confianca: "confiavel",
});

function listar(de, ate) {
  const dias = [];
  const fim = Date.parse(`${ate}T00:00:00Z`);
  for (let t = Date.parse(`${de}T00:00:00Z`); t <= fim; t += 24 * 60 * 60 * 1000) {
    dias.push(new Date(t).toISOString().slice(0, 10));
  }
  return dias;
}

// Monta uma carga no MESMO contrato de carregarVendasHibrido (seção 4).
function montarCarga({
  de,
  ate,
  pedidos = [],
  central = null,
  aoVivo = null,
  semDado = [],
  incompleto = false,
  motivoIncompleto = null,
  aoVivoConsultadoEm = AGORA,
  importIds = [77],
} = {}) {
  const diasPorFonte = {};
  for (const dia of listar(de, ate)) diasPorFonte[dia] = "sem_dado";
  const marcar = (faixas, fonte) => {
    for (const faixa of faixas || []) {
      for (const dia of listar(faixa.de, faixa.ate)) {
        if (Object.prototype.hasOwnProperty.call(diasPorFonte, dia)) diasPorFonte[dia] = fonte;
      }
    }
  };
  marcar(central, "central");
  marcar(aoVivo, "ao_vivo");
  const faixa = (fonte) => {
    const daFonte = Object.keys(diasPorFonte).sort().filter((dia) => diasPorFonte[dia] === fonte);
    if (!daFonte.length) return null;
    return { de: daFonte[0], ate: daFonte[daFonte.length - 1], dias: daFonte.length };
  };
  const gruposSemDado = (semDado || []).map((g) => ({ de: g.de, ate: g.ate, motivo: g.motivo }));
  return {
    pedidos,
    produtosCatalogo: {},
    diasPorFonte,
    fontes: {
      central: faixa("central"),
      ao_vivo: faixa("ao_vivo"),
      sem_dado: gruposSemDado,
    },
    lucroDisponivel: faixa("central"),
    parcial_hoje: ate === HOJE,
    incompleto,
    motivoIncompleto,
    frescor: {
      consultadoEm: AGORA,
      centralPublicadoEm: central ? "2026-12-03T11:00:00.000Z" : null,
      aoVivoConsultadoEm: aoVivo ? aoVivoConsultadoEm : null,
      importIds: central ? importIds : [],
    },
  };
}

function criarDeps(cargaOuConfig) {
  const calls = [];
  const deps = {
    agora: () => AGORA,
    signal: { abortada: false },
    async carregarVendasHibrido(opts, depsRecebido) {
      calls.push({
        ...opts,
        mesmoDeps: Boolean(depsRecebido && depsRecebido.carregarVendasHibrido === deps.carregarVendasHibrido),
        depsComDb: Boolean(depsRecebido && depsRecebido.db),
        signal: depsRecebido && depsRecebido.signal,
      });
      return typeof cargaOuConfig === "function" ? cargaOuConfig(opts) : cargaOuConfig;
    },
  };
  return { calls, deps };
}

function avisosJuntos(r, trecho) {
  return r.saida.avisos.some((a) => a.includes(trecho));
}

const reg = criarRegistro([
  require("../services/chatIa/tools/carteira.js"),
  require("../services/chatIa/tools/vendas.js"),
]);

async function run() {
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  try {
    // ── registro ──
    ok("registra as 3 tools", JSON.stringify(reg.nomes().sort()) === JSON.stringify(["carteira_resumo", "vendas_resumo", "vendas_top_produtos"]));

    // ───────────────────────── carteira_resumo ─────────────────────────
    {
      const repo = criarPainelRepo();
      sqlLog.length = 0;
      const r = await reg.executar("carteira_resumo", { competencia: "2026-10" }, { user: gestorA }, { painelRepo: repo });
      ok("carteira: ok", r.ok === true);
      ok("carteira: totalClientes = 3 (só a carteira do gestorA)", r.saida.totalClientes === 3);
      ok("carteira: slugs são só cli-1/cli-3/cli-4", JSON.stringify([...r.saida.clientes.map((c) => c.cliente)].sort()) === JSON.stringify(["cli-1", "cli-3", "cli-4"]));
      ok("carteira: ordem padrão por faturamento (cli-3 9000 primeiro)", r.saida.clientes[0].cliente === "cli-3");
      ok("carteira: cli-4 sem dados → faturamento null e semDados=1", r.saida.clientes.find((c) => c.cliente === "cli-4").faturamento === null && r.saida.semDados === 1);
      ok("carteira: null não vira 0", r.saida.clientes.find((c) => c.cliente === "cli-4").lucroContribuicao === null);
      const cli1 = r.saida.clientes.find((c) => c.cliente === "cli-1");
      ok("carteira: variação de faturamento -50%", cli1.varFaturamentoPct === -50);
      ok("carteira: fonte snapshot", cli1.fonte === "snapshot_cliente_360");

      const todasIds = repo.calls.filter((c) => c.ids).flatMap((c) => c.ids);
      ok("carteira: nenhuma query pede o cliente 2", !todasIds.includes(2));
      const contaIds = repo.calls.filter((c) => c.contaIds).flatMap((c) => c.contaIds);
      ok("carteira: nenhuma conta do cliente 2 na query", !contaIds.includes(201));
      ok("carteira: saída ≤ 8000 bytes", saida.bytesJson(r.saida) <= 8000);
    }
    {
      const repo = criarPainelRepo();
      const r = await reg.executar("carteira_resumo", { competencia: "2026-10", ordenarPor: "queda_faturamento" }, { user: gestorA }, { painelRepo: repo });
      ok("carteira: ordem queda_faturamento → cli-1, cli-3, cli-4", JSON.stringify(r.saida.clientes.map((c) => c.cliente)) === JSON.stringify(["cli-1", "cli-3", "cli-4"]));
    }
    {
      const repo = criarPainelRepo();
      const r = await reg.executar("carteira_resumo", { competencia: "2026-10", limite: 2 }, { user: gestorA }, { painelRepo: repo });
      ok("carteira: limite 2 respeitado", r.saida.clientes.length === 2 && r.saida.totalClientes === 3);
    }
    {
      const repoQueExplode = {
        async listarResumosDaCompetencia() { throw new Error("não deveria consultar carteira vazia"); },
        async listarContasDeClientes() { throw new Error("não deveria consultar carteira vazia"); },
        async listarImportsDaCompetencia() { throw new Error("não deveria consultar carteira vazia"); },
      };
      const r = await reg.executar("carteira_resumo", { competencia: "2026-10" }, { user: semCarteira }, { painelRepo: repoQueExplode });
      ok("carteira vazia: sem query e aviso", r.ok === true && r.saida.totalClientes === 0 && r.saida.clientes.length === 0
        && r.saida.avisos.includes("Sua carteira está vazia."));
    }
    {
      const repo = criarPainelRepo();
      const r = await reg.executar("carteira_resumo", { competencia: "2026-10", userId: 20 }, { user: gestorA }, { painelRepo: repo });
      ok("carteira: arg userId adversarial → ARGUMENTOS_INVALIDOS", r.ok === false && r.saida.erro === "ARGUMENTOS_INVALIDOS");
      ok("carteira: args inválidos não consultam o repo", repo.calls.length === 0);
    }

    // ───────────────────── 1) vendas_resumo tudo Central ─────────────────────
    {
      const de = "2026-11-28";
      const ate = "2026-12-02";
      const carga = montarCarga({
        de,
        ate,
        central: [{ de, ate }],
        pedidos: [
          pedido({ data: "2026-11-28", valor: 100, resultado: 30, unidades: 2 }),
          pedido({ data: "2026-12-01", valor: 100, resultado: 20, unidades: 1 }),
          pedido({ data: "2026-12-02", valor: 100, resultado: 10, unidades: 1 }),
        ],
      });
      const { calls, deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false, serieDiaria: true }, { user: gestorA }, deps);
      ok("1: ok", r.ok === true);
      ok("1: UMA chamada ao híbrido no período pedido", calls.length === 1 && calls[0].de === de && calls[0].ate === ate && calls[0].hoje === HOJE);
      ok("1: deps recebido repassado à carga (com db)", calls[0].mesmoDeps === true && calls[0].depsComDb === true);
      ok("1: deps.signal repassado ao híbrido", calls[0].signal === deps.signal);
      ok("1: faturamento 300 / lucro 60 / margem 20", r.saida.totais.faturamento === 300 && r.saida.totais.lucro === 60 && r.saida.totais.margemPct === 20);
      ok("1: vendas 3 / unidades 4 / ticket 100", r.saida.totais.vendas === 3 && r.saida.totais.unidades === 4 && r.saida.totais.ticket === 100);
      ok("1: shape dos totais", JSON.stringify(Object.keys(r.saida.totais).sort()) === JSON.stringify(["canceladas", "confiancaFechamento", "faturamento", "lucro", "margemPct", "semCusto", "ticket", "unidades", "vendas"]));
      ok("1: lucroDisponivel = período Central", JSON.stringify(r.saida.lucroDisponivel) === JSON.stringify({ de, ate, dias: 5 }));
      ok("1: fontes só Central", r.saida.fontes.central.dias === 5 && r.saida.fontes.ao_vivo === null && r.saida.fontes.sem_dado.length === 0);
      ok("1: sem aviso de ao vivo", !r.saida.avisos.some((a) => a.includes("ao vivo") || a.includes("Mercado Livre")));
      ok("1: parcial_hoje false e incompleto false", r.saida.parcial_hoje === false && r.saida.incompleto === false);
      ok("1: série diária com 5 pontos", r.saida.serie.granularidade === "dia" && r.saida.serie.pontos.length === 5);
      ok("1: série marca fonte Central e lucro", r.saida.serie.pontos.find((p) => p.dia === "2026-11-28").fonte === "central" && r.saida.serie.pontos.find((p) => p.dia === "2026-11-28").lucro === 30);
      ok("1: frescor do leitor", r.saida.frescor.aoVivoConsultadoEm === null && !("importIds" in r.saida.frescor));
      // O modelo lê o relógio literal do ISO: tem de vir em São Paulo (-03:00), nunca UTC "Z".
      ok("1: frescor em São Paulo", r.saida.frescor.centralPublicadoEm === "2026-12-03T08:00:00-03:00" && r.saida.frescor.fuso === "America/Sao_Paulo" && !String(r.saida.frescor.consultadoEm).endsWith("Z") && /-03:00$/.test(r.saida.frescor.consultadoEm));
      ok("1: saída ≤ 8000 bytes", saida.bytesJson(r.saida) <= 8000);
      {
        const txt = JSON.stringify(r.saida);
        ok("1: saída não vaza id de conta/external/cliente", !txt.includes("101") && !txt.includes("555")
          && !txt.includes("externalAccountId") && !txt.includes("external_account_id") && !/"cliente_id"|"user_id"/.test(txt));
      }
    }

    // ────────────── 2) vendas_resumo misto (Central + ao vivo hoje) ──────────────
    {
      const de = "2026-11-30";
      const ate = HOJE;
      const carga = montarCarga({
        de,
        ate,
        central: [{ de, ate: "2026-12-02" }],
        aoVivo: [{ de: HOJE, ate: HOJE }],
        pedidos: [
          pedido({ data: "2026-11-30", valor: 100, resultado: 30 }),
          pedido({ data: "2026-12-01", valor: 100, resultado: 20 }),
          pedido({ data: "2026-12-02", valor: 100, resultado: 10 }),
          pedido({ data: HOJE, valor: 50, resultado: null, fonte: "ao_vivo" }),
        ],
      });
      const { calls, deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false }, { user: gestorA }, deps);
      ok("2: ok", r.ok === true && calls.length === 1);
      ok("2: faturamento soma as duas fontes (350)", r.saida.totais.faturamento === 350);
      ok("2: vendas somam as duas fontes (4)", r.saida.totais.vendas === 4);
      ok("2: lucro SÓ da Central (60)", r.saida.totais.lucro === 60);
      ok("2: margem SÓ da Central (20)", r.saida.totais.margemPct === 20);
      ok("2: lucroDisponivel até 02/12", r.saida.lucroDisponivel.de === "2026-11-30" && r.saida.lucroDisponivel.ate === "2026-12-02");
      ok("2: fontes Central e ao vivo", r.saida.fontes.central.dias === 3 && r.saida.fontes.ao_vivo.dias === 1);
      ok("2: aviso do período do lucro cita 02/12", avisosJuntos(r, "Lucro e margem só nos dias da Central de Vendas (30/11/2026–02/12/2026)") && avisosJuntos(r, "02/12/2026"));
      ok("2: aviso cita o dia ao vivo", avisosJuntos(r, "dias ao vivo do Mercado Livre (03/12/2026) vêm sem custo e sem pós-venda."));
      ok("2: parcial_hoje true", r.saida.parcial_hoje === true);
      ok("2: aviso de hoje com HH:MM de São Paulo", avisosJuntos(r, "Hoje ainda está em andamento: números parciais até 15:00."));
    }

    // ───────────────────── 3) vendas_resumo só ao vivo ─────────────────────
    {
      const de = "2026-12-01";
      const ate = HOJE;
      const carga = montarCarga({
        de,
        ate,
        aoVivo: [{ de, ate }],
        pedidos: [pedido({ data: "2026-12-02", valor: 70, resultado: null, fonte: "ao_vivo" })],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false }, { user: gestorA }, deps);
      ok("3: ok", r.ok === true);
      ok("3: faturamento 70", r.saida.totais.faturamento === 70);
      ok("3: lucro/margem null (não 0)", r.saida.totais.lucro === null && r.saida.totais.margemPct === null);
      ok("3: semCusto/confiança null sem Central", r.saida.totais.semCusto === null && r.saida.totais.confiancaFechamento === null);
      ok("3: lucroDisponivel null", r.saida.lucroDisponivel === null);
      ok("3: aviso de período todo ao vivo", avisosJuntos(r, "Período todo ao vivo do Mercado Livre: sem lucro, margem nem pós-venda."));
    }

    // ────────────── 4) vendas_resumo incompleto com sem_dado ──────────────
    {
      const de = "2026-11-15";
      const ate = HOJE;
      const carga = montarCarga({
        de,
        ate,
        central: [{ de, ate: "2026-11-28" }],
        aoVivo: [{ de: "2026-12-02", ate }],
        semDado: [{ de: "2026-11-29", ate: "2026-12-01", motivo: "limite de pedidos da consulta ao vivo" }],
        incompleto: true,
        motivoIncompleto: "limite de pedidos da consulta ao vivo",
        pedidos: [
          pedido({ data: "2026-11-15", valor: 100, resultado: 25 }),
          pedido({ data: "2026-12-02", valor: 40, resultado: null, fonte: "ao_vivo" }),
          pedido({ data: HOJE, valor: 60, resultado: null, fonte: "ao_vivo" }),
        ],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false }, { user: gestorA }, deps);
      ok("4: ok", r.ok === true);
      ok("4: incompleto true e fontes.sem_dado com motivo", r.saida.incompleto === true && r.saida.fontes.sem_dado[0].motivo === "limite de pedidos da consulta ao vivo");
      ok("4: totais NÃO incluem os dias sem dado", r.saida.totais.faturamento === 200 && r.saida.totais.vendas === 3);
      ok("4: aviso de consulta incompleta com DD/MM–DD/MM e motivo", avisosJuntos(r, "Consulta ao vivo incompleta: os totais NÃO incluem 29/11/2026–01/12/2026 (limite de pedidos da consulta ao vivo)."));
      ok("4: um aviso por item de sem_dado", avisosJuntos(r, "Sem dados de 29/11/2026 a 01/12/2026: limite de pedidos da consulta ao vivo."));
    }

    // ───────────────────────── 5) série por granularidade ─────────────────────────
    {
      const de = "2026-11-02";
      const ate = "2026-12-02";
      const carga = montarCarga({
        de,
        ate,
        central: [{ de, ate: "2026-11-29" }],
        semDado: [{ de: "2026-11-30", ate: "2026-11-30", motivo: "sem dados para este dia" }],
        aoVivo: [{ de: "2026-12-01", ate }],
        pedidos: [
          pedido({ data: "2026-11-02", valor: 100, resultado: 30 }),
          pedido({ data: "2026-12-01", valor: 50, resultado: null, fonte: "ao_vivo" }),
        ],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false, serieDiaria: true }, { user: gestorA }, deps);
      ok("5a: 31 dias → granularidade dia", r.saida.serie.granularidade === "dia" && r.saida.serie.pontos.length === 31);
      const diaAoVivo = r.saida.serie.pontos.find((p) => p.dia === "2026-12-01");
      const diaSemDado = r.saida.serie.pontos.find((p) => p.dia === "2026-11-30");
      ok("5a: dia ao vivo com lucro null", diaAoVivo.fonte === "ao_vivo" && diaAoVivo.vendas === 1 && diaAoVivo.lucro === null);
      ok("5a: dia sem_dado com vendas/fat/lucro null", diaSemDado.fonte === "sem_dado" && diaSemDado.vendas === null && diaSemDado.faturamento === null && diaSemDado.lucro === null);
      ok("5a: dia Central com lucro", r.saida.serie.pontos.find((p) => p.dia === "2026-11-02").fonte === "central" && r.saida.serie.pontos.find((p) => p.dia === "2026-11-02").lucro === 30);
    }
    {
      const de = "2026-09-04";
      const ate = "2026-12-02";
      const carga = montarCarga({
        de, ate, central: [{ de, ate }],
        pedidos: [pedido({ data: "2026-10-10", valor: 100, resultado: 30 })],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false, serieDiaria: true }, { user: gestorA }, deps);
      ok("5b: 90 dias → granularidade semana", r.saida.serie.granularidade === "semana");
      ok("5b: pontos agregados têm de/ate/fonte", r.saida.serie.pontos.length > 0 && r.saida.serie.pontos.every((p) => p.de && p.ate && p.fonte === "central"));
    }
    {
      const de = "2026-05-18";
      const ate = HOJE;
      const carga = montarCarga({
        de, ate, central: [{ de, ate }],
        pedidos: [pedido({ data: "2026-07-01", valor: 100, resultado: 30 })],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false, serieDiaria: true }, { user: gestorA }, deps);
      ok("5c: 200 dias → granularidade mês", r.saida.serie.granularidade === "mes");
      ok("5c: 200 dias de janela", r.saida.serie.pontos.every((p) => p.de >= de && p.ate <= ate));
    }

    // ───────────────────────── 6) validação do período ─────────────────────────
    {
      const de = "2026-12-02";
      const ate = "2026-12-04";
      const { calls, deps } = criarDeps((opts) => montarCarga({ de: opts.de, ate: opts.ate, central: [{ de: opts.de, ate: opts.ate }] }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate }, { user: gestorA }, deps);
      ok("6: ate amanhã → PERIODO_INVALIDO", r.ok === false && r.saida.erro === "PERIODO_INVALIDO");
      ok("6: inválido não faz carga", calls.length === 0);
    }
    {
      const de = "2025-12-03";
      const ate = HOJE;
      const { calls, deps } = criarDeps((opts) => montarCarga({ de: opts.de, ate: opts.ate, central: [{ de: opts.de, ate: opts.ate }] }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false }, { user: gestorA }, deps);
      ok("6: 366 dias ok", r.ok === true && calls.length === 1);
    }
    {
      const de = "2025-12-02";
      const ate = HOJE;
      const { calls, deps } = criarDeps(montarCarga({ de, ate, central: [{ de, ate }] }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate }, { user: gestorA }, deps);
      ok("6: 367 dias → PERIODO_INVALIDO", r.ok === false && r.saida.erro === "PERIODO_INVALIDO" && calls.length === 0);
    }
    {
      const { calls, deps } = criarDeps(montarCarga({ de: "2026-12-03", ate: "2026-12-01", central: [] }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de: "2026-12-03", ate: "2026-12-01" }, { user: gestorA }, deps);
      ok("6: de > ate → PERIODO_INVALIDO", r.ok === false && r.saida.erro === "PERIODO_INVALIDO" && calls.length === 0);
    }
    {
      const { calls, deps } = criarDeps(montarCarga({ de: "2026-02-01", ate: "2026-02-02", central: [] }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de: "2026-02-30", ate: "2026-12-01" }, { user: gestorA }, deps);
      ok("6: data de calendário inexistente → PERIODO_INVALIDO", r.ok === false && r.saida.erro === "PERIODO_INVALIDO" && calls.length === 0);
    }

    // ───────────────────── 7) comparação com UMA carga ─────────────────────
    {
      const de = "2026-11-01";
      const ate = "2026-11-30";
      const { calls, deps } = criarDeps((opts) => montarCarga({
        de: opts.de,
        ate: opts.ate,
        central: [{ de: opts.de, ate: opts.ate }],
        pedidos: [
          pedido({ data: "2026-10-15", valor: 100, resultado: 20 }),
          pedido({ data: "2026-11-10", valor: 200, resultado: 50 }),
        ],
      }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate }, { user: gestorA }, deps);
      ok("7: UMA chamada ao híbrido", calls.length === 1);
      ok("7: carga união começa no início do período anterior", calls[0].de === "2026-10-02" && calls[0].ate === ate);
      ok("7: período anterior de mesmo tamanho", JSON.stringify(r.saida.periodoAnterior) === JSON.stringify({ de: "2026-10-02", ate: "2026-10-31" }));
      ok("7: anterior só com pedidos do período anterior", r.saida.anterior.faturamento === 100 && r.saida.anterior.lucro === 20);
      ok("7: variação faturamento +100% e lucro +150%", r.saida.variacao.faturamentoPct === 100 && r.saida.variacao.lucroPct === 150);
    }
    {
      const de = "2026-11-01";
      const ate = "2026-11-30";
      const { deps } = criarDeps((opts) => montarCarga({
        de: opts.de,
        ate: opts.ate,
        central: [{ de: opts.de, ate: "2026-10-27" }, { de, ate }],
        semDado: [{ de: "2026-10-28", ate: "2026-10-31", motivo: "dia ainda não sincronizado" }],
        pedidos: [pedido({ data: "2026-10-15", valor: 100, resultado: 20 }), pedido({ data: "2026-11-10", valor: 200, resultado: 50 })],
      }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate }, { user: gestorA }, deps);
      ok("7: aviso de comparação parcial", avisosJuntos(r, "Comparação parcial: o período anterior tem dias sem dado."));
    }
    {
      const de = "2026-11-01";
      const ate = "2026-11-30";
      const { deps } = criarDeps((opts) => montarCarga({
        de: opts.de,
        ate: opts.ate,
        central: [{ de, ate }],
        pedidos: [pedido({ data: "2026-11-10", valor: 200, resultado: 50 })],
      }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate }, { user: gestorA }, deps);
      ok("7: anterior sem Central → lucro/margem null", r.saida.anterior.lucro === null && r.saida.anterior.margemPct === null);
      ok("7: variação de lucro/margem null", r.saida.variacao.lucroPct === null && r.saida.variacao.margemPp === null);
    }

    // ─────────── correção 2.1: período > 92 dias omite a comparação ───────────
    {
      const de = "2026-05-18";
      const ate = HOJE;
      const { calls, deps } = criarDeps((opts) => montarCarga({
        de: opts.de,
        ate: opts.ate,
        central: [{ de: opts.de, ate: opts.ate }],
        pedidos: [pedido({ data: "2026-07-01", valor: 100, resultado: 30 })],
      }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate }, { user: gestorA }, deps);
      ok("fix2.1: 200 dias com comparar padrão → UMA carga só do período pedido", calls.length === 1 && calls[0].de === de && calls[0].ate === ate);
      ok("fix2.1: comparação omitida (periodoAnterior/anterior/variacao null)", r.saida.periodoAnterior === null && r.saida.anterior === null && r.saida.variacao === null);
      ok("fix2.1: aviso de comparação omitida", avisosJuntos(r, "Comparação com o período anterior omitida em períodos acima de 92 dias."));
    }

    // ──────── correção 2.2: aviso de lucro pelas faixas de diasPorFonte ────────
    {
      const de = "2026-01-01";
      const ate = "2026-03-31";
      const carga = montarCarga({
        de,
        ate,
        central: [{ de: "2026-01-01", ate: "2026-01-31" }, { de: "2026-03-01", ate: "2026-03-31" }],
        aoVivo: [{ de: "2026-02-01", ate: "2026-02-28" }],
        pedidos: [
          pedido({ data: "2026-01-10", valor: 100, resultado: 30 }),
          pedido({ data: "2026-02-10", valor: 50, resultado: null, fonte: "ao_vivo" }),
          pedido({ data: "2026-03-10", valor: 100, resultado: 20 }),
        ],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false }, { user: gestorA }, deps);
      ok("fix2.2: aviso lista as DUAS faixas Central", avisosJuntos(r, "Lucro e margem só nos dias da Central de Vendas (01/01/2026–31/01/2026, 01/03/2026–31/03/2026)"));
      ok("fix2.2: aviso cita a faixa ao vivo do meio", avisosJuntos(r, "dias ao vivo do Mercado Livre (01/02/2026–28/02/2026) vêm sem custo e sem pós-venda."));
    }
    {
      const de = "2026-11-01";
      const ate = "2026-11-09";
      const carga = montarCarga({
        de,
        ate,
        central: [{ de: "2026-11-01", ate: "2026-11-01" }, { de: "2026-11-03", ate: "2026-11-03" }, { de: "2026-11-05", ate: "2026-11-05" }, { de: "2026-11-07", ate: "2026-11-07" }, { de: "2026-11-09", ate: "2026-11-09" }],
        aoVivo: [{ de: "2026-11-02", ate: "2026-11-02" }, { de: "2026-11-04", ate: "2026-11-04" }, { de: "2026-11-06", ate: "2026-11-06" }, { de: "2026-11-08", ate: "2026-11-08" }],
        pedidos: [pedido({ data: de, valor: 10, resultado: 1 })],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false }, { user: gestorA }, deps);
      ok("fix2.2: no máximo 4 faixas por fonte, depois …", avisosJuntos(r, "Lucro e margem só nos dias da Central de Vendas (01/11/2026, 03/11/2026, 05/11/2026, 07/11/2026, …)"));
    }
    {
      const de = "2026-11-01";
      const ate = "2026-11-13";
      const carga = montarCarga({
        de,
        ate,
        central: [{ de: "2026-11-01", ate: "2026-11-05" }],
        aoVivo: [{ de: "2026-11-06", ate: "2026-11-07" }, { de: "2026-11-12", ate: "2026-11-13" }],
        semDado: [{ de: "2026-11-08", ate: "2026-11-09", motivo: "limite de pedidos da consulta ao vivo" }, { de: "2026-11-10", ate: "2026-11-11", motivo: "Mercado Livre não respondeu a tempo" }],
        incompleto: true,
        motivoIncompleto: "limite de pedidos da consulta ao vivo",
        pedidos: [pedido({ data: "2026-11-01", valor: 100, resultado: 30 })],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false }, { user: gestorA }, deps);
      ok("fix2.2: aviso incompleto lista as DUAS faixas sem_dado", avisosJuntos(r, "Consulta ao vivo incompleta: os totais NÃO incluem 08/11/2026–09/11/2026, 10/11/2026–11/11/2026 (limite de pedidos da consulta ao vivo)."));
    }

    // ───────────────────── 8) vendas_top_produtos híbrido ─────────────────────
    {
      const de = "2026-11-20";
      const ate = HOJE;
      const carga = montarCarga({
        de,
        ate,
        central: [{ de, ate: "2026-11-30" }],
        aoVivo: [{ de: "2026-12-01", ate }],
        pedidos: [
          pedido({
            data: "2026-11-25", valor: 300, resultado: 90, unidades: 3,
            itens: [ITEM("MLB-A", "Produto A", 2, 200, 40, "a1"), ITEM("MLB-B", "Produto B", 1, 100, 50, "b1")],
          }),
          pedido({
            data: "2026-12-02", valor: 200, resultado: null, unidades: 2, fonte: "ao_vivo",
            itens: [ITEM("MLB-A", "Produto A", 1, 150, null, "a2"), ITEM("MLB-C", "Produto C", 1, 50, null, "c1")],
          }),
        ],
      });
      const { calls, deps } = criarDeps(carga);
      const r = await reg.executar("vendas_top_produtos", { cliente: "cli-1", de, ate, metrica: "faturamento", limite: 30 }, { user: gestorA }, deps);
      ok("8: ok e UMA chamada", r.ok === true && calls.length === 1);
      ok("8: faturamento soma as duas fontes (A=350)", r.saida.produtos[0].mlb === "MLB-A" && r.saida.produtos[0].faturamento === 350);
      ok("8: lucro só da Central (A=40, C=null)", r.saida.produtos.find((p) => p.mlb === "MLB-A").lucro === 40 && r.saida.produtos.find((p) => p.mlb === "MLB-C").lucro === null);
      ok("8: limite 30 aceito", r.saida.produtos.length === 3 && r.saida.totalProdutos === 3);
      ok("8: fontes presentes", r.saida.fontes.central.dias === 11 && r.saida.fontes.ao_vivo.dias === 3);
      ok("8: lucroDisponivel da Central", r.saida.lucroDisponivel.de === de && r.saida.lucroDisponivel.ate === "2026-11-30");
      ok("8: aviso do período do lucro por faixa", avisosJuntos(r, "Lucro e margem só nos dias da Central de Vendas (20/11/2026–30/11/2026); dias ao vivo do Mercado Livre (01/12/2026–03/12/2026) vêm sem custo e sem pós-venda."));
    }
    {
      const de = "2026-11-20";
      const ate = HOJE;
      const carga = montarCarga({
        de,
        ate,
        central: [{ de, ate: "2026-11-30" }],
        aoVivo: [{ de: "2026-12-01", ate }],
        pedidos: [
          pedido({
            data: "2026-11-25", valor: 300, resultado: 90, unidades: 3,
            itens: [ITEM("MLB-A", "Produto A", 2, 200, 40, "a1"), ITEM("MLB-B", "Produto B", 1, 100, 50, "b1")],
          }),
          pedido({
            data: "2026-12-02", valor: 200, resultado: null, unidades: 2, fonte: "ao_vivo",
            itens: [ITEM("MLB-A", "Produto A", 1, 150, null, "a2"), ITEM("MLB-C", "Produto C", 1, 50, null, "c1")],
          }),
        ],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_top_produtos", { cliente: "cli-1", de, ate, metrica: "lucro", limite: 10 }, { user: gestorA }, deps);
      ok("8b: lucro ordena só produtos com lucro Central (B=50, A=40)", r.saida.produtos.map((p) => p.mlb).join(",") === "MLB-B,MLB-A");
      ok("8b: produto só ao vivo não entra no top lucro", !r.saida.produtos.some((p) => p.mlb === "MLB-C") && r.saida.totalProdutos === 2);
      ok("8b: saída ≤ 8000 bytes", saida.bytesJson(r.saida) <= 8000);
    }
    {
      const { calls, deps } = criarDeps(montarCarga({ de: "2026-11-01", ate: "2026-11-30", central: [] }));
      const r = await reg.executar("vendas_top_produtos", { cliente: "cli-1", de: "2026-11-01", ate: "2026-11-30", metrica: "faturamento", limite: 31 }, { user: gestorA }, deps);
      ok("8c: limite > 30 → ARGUMENTOS_INVALIDOS sem carga", r.ok === false && r.saida.erro === "ARGUMENTOS_INVALIDOS" && calls.length === 0);
    }

    // ───────────────────── 9) nada disponível ─────────────────────
    {
      const de = "2026-12-01";
      const ate = HOJE;
      const carga = montarCarga({
        de,
        ate,
        semDado: [{ de, ate, motivo: "Cliente sem conta do Mercado Livre conectada." }],
        incompleto: true,
        motivoIncompleto: "Cliente sem conta do Mercado Livre conectada.",
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false }, { user: gestorA }, deps);
      ok("9: disponivel false com motivo", r.ok === true && r.saida.disponivel === false && typeof r.saida.motivo === "string" && r.saida.motivo.length > 0);
      ok("9: fontes e avisos presentes", Boolean(r.saida.fontes) && Array.isArray(r.saida.avisos) && r.saida.avisos.length > 0);
      ok("9: saída ≤ 8000 bytes", saida.bytesJson(r.saida) <= 8000);
    }

    // ───────────────────── 10) saída ≤ 8 KB com 366 dias + série ─────────────────────
    {
      const de = "2025-12-03";
      const ate = HOJE;
      const carga = montarCarga({
        de,
        ate,
        central: [{ de, ate }],
        pedidos: [
          pedido({ data: "2025-12-03", valor: 100, resultado: 20 }),
          pedido({ data: "2026-06-15", valor: 200, resultado: 50 }),
          pedido({ data: HOJE, valor: 300, resultado: 80 }),
        ],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate, comparar: false, serieDiaria: true }, { user: gestorA }, deps);
      ok("10: 366 dias ok", r.ok === true);
      ok("10: saída ≤ 8000 bytes com série mensal", saida.bytesJson(r.saida) <= 8000 && r.saida.serie.granularidade === "mes");
    }

    // ───────────────────── vendas_resumo: resultado ausente ─────────────────────
    {
      const de = "2026-12-02";
      const carga = montarCarga({
        de,
        ate: de,
        central: [{ de, ate: de }],
        pedidos: [pedido({ data: de, valor: 100, resultado: null })],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de, ate: de, comparar: false }, { user: gestorA }, deps);
      ok("extra: sem resultado → lucro e margem null (não 0)", r.saida.totais.lucro === null && r.saida.totais.margemPct === null);
      ok("extra: confiança insuficiente", r.saida.totais.confiancaFechamento === "insuficiente");
    }

    // ───────────────────── autorização (executor antes da carga) ─────────────────────
    {
      const { calls, deps } = criarDeps(montarCarga({ de: "2026-11-01", ate: "2026-11-03", central: [] }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-3", de: "2026-11-01", ate: "2026-11-03" }, { user: gestorA }, deps);
      ok("authz: cli-3 sem contaId → CONTA_AMBIGUA", r.ok === false && r.saida.erro === "CONTA_AMBIGUA" && calls.length === 0);
      ok("authz: CONTA_AMBIGUA usa índices e não vaza ids", Array.isArray(r.saida.contas)
        && r.saida.contas.every((c) => Object.keys(c).sort().join(",") === "conta,nome,principal")
        && !JSON.stringify(r.saida).includes("301") && !JSON.stringify(r.saida).includes("302"));
    }
    {
      const { calls, deps } = criarDeps(montarCarga({ de: "2026-11-01", ate: "2026-11-03", central: [] }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-2", de: "2026-11-01", ate: "2026-11-03" }, { user: gestorA }, deps);
      ok("authz: cliente de outro gestor → CLIENTE_FORA_DA_CARTEIRA", r.ok === false && r.saida.erro === "CLIENTE_FORA_DA_CARTEIRA" && calls.length === 0);
    }
    {
      const { calls, deps } = criarDeps(montarCarga({ de: "2026-11-01", ate: "2026-11-03", central: [] }));
      const r = await reg.executar("vendas_resumo", { cliente: "cli-1", de: "2026-11-01", ate: "2026-11-03", userId: 20 }, { user: gestorA }, deps);
      ok("authz: arg userId adversarial → ARGUMENTOS_INVALIDOS sem carga", r.ok === false && r.saida.erro === "ARGUMENTOS_INVALIDOS" && calls.length === 0);
    }

    console.log(`\nchatIaToolsVendas: ${checks} checks ok`);
  } finally {
    pool.query = original;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
