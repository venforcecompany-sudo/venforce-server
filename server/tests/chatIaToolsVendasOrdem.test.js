// server/tests/chatIaToolsVendasOrdem.test.js
//
// vendas_top_produtos com `ordem: "desc" | "asc"` (piores produtos), pela via
// REAL (criarRegistro + executar), sem banco e sem rede: pool mockado por
// marcador SQL e `carregarVendasHibrido` FAKE injetado em deps, com `agora` fixo
// (2026-12-03 15:00 de São Paulo).
//
// Cobre: asc por lucro/faturamento/unidades, padrão desc idêntico ao explícito,
// métrica null sempre por último, lucro provisório LIVE quando não há oficial,
// rejeição de `ordem` inválida pelo schema e descrição da tool.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");
const { criarRegistro } = require("../services/chatIa/tools");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

// ── Mundo mockado (mesmo padrão de chatIaToolsVendas.test.js) ───────────────
const CLIENTES = {
  1: { id: 1, slug: "cli-1", nome: "Cliente Um", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100 };
const MEMBROS = { 10: [100] };
const CONTAS = {
  101: { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja Um", external_account_id: "555", is_primary: true },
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
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) {
    const u = Number(params[0]); const c = Number(params[1]);
    return { rows: acessaSquad(u, c) ? [{ x: 1 }] : [] };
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

function montarCarga({
  de,
  ate,
  pedidos = [],
  central = null,
  centralLive = null,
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
  marcar(centralLive, "central_live");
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
      central_live: faixa("central_live"),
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

const vendasTools = require("../services/chatIa/tools/vendas");
const reg = criarRegistro([vendasTools]);

const DE = "2026-11-01";
const ATE = "2026-11-30";

function cargaQuarentaProdutos() {
  const itens = Array.from({ length: 40 }, (_, i) => ITEM(
    `MLB-${String(i).padStart(2, "0")}`,
    `Produto ${String(i).padStart(2, "0")}`,
    1,
    100,
    i * 10 - 50,
    `item-${i}`
  ));
  const lucroTotal = itens.reduce((soma, item) => soma + item.resultado, 0);
  return montarCarga({
    de: DE,
    ate: ATE,
    central: [{ de: DE, ate: ATE }],
    pedidos: [
      pedido({ data: "2026-11-10", valor: 4000, resultado: lucroTotal, unidades: 40, itens }),
    ],
  });
}

function nulosNoFim(lista, campo) {
  let viuNulo = false;
  for (const item of lista) {
    if (item[campo] === null) viuNulo = true;
    else if (viuNulo) return false;
  }
  return true;
}

function crescente(lista, campo) {
  const numeros = lista.filter((item) => item[campo] !== null).map((item) => item[campo]);
  return numeros.every((valor, i) => i === 0 || numeros[i - 1] <= valor);
}

function decrescente(lista, campo) {
  const numeros = lista.filter((item) => item[campo] !== null).map((item) => item[campo]);
  return numeros.every((valor, i) => i === 0 || numeros[i - 1] >= valor);
}

async function run() {
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  try {
    // ── descrição e schema ──
    {
      const top = vendasTools.find((t) => t.nome === "vendas_top_produtos");
      ok("desc: cita ordem asc como piores produtos", /ordem/.test(top.descricao)
        && /asc/.test(top.descricao) && /piores/.test(top.descricao));
      ok("desc: roteia venda com prejuízo para vendas_prejuizo", top.descricao.includes("vendas_prejuizo"));
      ok("schema: ordem é enum asc|desc opcional",
        JSON.stringify(top.schema.properties.ordem && top.schema.properties.ordem.enum) === JSON.stringify(["desc", "asc"])
        && top.schema.properties.ordem.type === "string"
        && !(top.schema.required || []).includes("ordem"));
    }

    // ── 1) lucro asc: piores primeiro, lista inteira ordenada, corte avisado ──
    {
      const { deps } = criarDeps(cargaQuarentaProdutos());
      const r = await reg.executar("vendas_top_produtos", {
        cliente: "cli-1", de: DE, ate: ATE, metrica: "lucro", ordem: "asc", limite: 5,
      }, { user: gestorA }, deps);
      ok("1: ok", r.ok === true);
      ok("1: saída traz ordem asc", r.saida.ordem === "asc" && r.saida.metrica === "lucro");
      ok("1: primeiro é o de lucro -50", r.saida.produtos.length === 5
        && r.saida.produtos[0].mlb === "MLB-00" && r.saida.produtos[0].lucro === -50);
      ok("1: lista crescente de lucro", crescente(r.saida.produtos, "lucro")
        && JSON.stringify(r.saida.produtos.map((p) => p.lucro)) === JSON.stringify([-50, -40, -30, -20, -10]));
      ok("1: total é o de 40 produtos (ordenou antes do corte)", r.saida.totalProdutos === 40);
      ok("1: aviso de corte cita menores primeiro",
        r.saida.avisos.includes("Exibindo 5 de 40 produtos (menores primeiro)."));
    }

    // ── 2) sem ordem = desc explícito ──
    {
      const carga = cargaQuarentaProdutos();
      const { deps: depsSem } = criarDeps(carga);
      const sem = await reg.executar("vendas_top_produtos", {
        cliente: "cli-1", de: DE, ate: ATE, metrica: "lucro", limite: 10,
      }, { user: gestorA }, depsSem);
      const { deps: depsDesc } = criarDeps(carga);
      const desc = await reg.executar("vendas_top_produtos", {
        cliente: "cli-1", de: DE, ate: ATE, metrica: "lucro", ordem: "desc", limite: 10,
      }, { user: gestorA }, depsDesc);
      ok("2: ambos ok", sem.ok === true && desc.ok === true);
      ok("2: ordem padrão e explícita são desc", sem.saida.ordem === "desc" && desc.saida.ordem === "desc");
      ok("2: mesmo JSON de produtos", JSON.stringify(sem.saida.produtos) === JSON.stringify(desc.saida.produtos));
      ok("2: decrescente (primeiro 340)", desc.saida.produtos[0].lucro === 340 && decrescente(desc.saida.produtos, "lucro"));
      ok("2: aviso de corte segue o padrão",
        sem.saida.avisos.includes("Exibindo 10 de 40 produtos.")
        && !sem.saida.avisos.some((a) => a.includes("menores primeiro")));
    }

    // ── 3) faturamento e unidades asc ──
    {
      const itens = Array.from({ length: 12 }, (_, idx) => {
        const n = 12 - idx;
        return ITEM(`MLB-F${String(n).padStart(2, "0")}`, `Produto F${n}`, n, n * 10, 0, `f-${n}`);
      });
      const carga = montarCarga({
        de: DE,
        ate: ATE,
        central: [{ de: DE, ate: ATE }],
        pedidos: [pedido({ data: "2026-11-10", valor: 780, resultado: 0, unidades: 78, itens })],
      });
      const { deps: depsFat } = criarDeps(carga);
      const fat = await reg.executar("vendas_top_produtos", {
        cliente: "cli-1", de: DE, ate: ATE, metrica: "faturamento", ordem: "asc", limite: 30,
      }, { user: gestorA }, depsFat);
      ok("3: faturamento asc ok", fat.ok === true && fat.saida.ordem === "asc" && fat.saida.metrica === "faturamento");
      ok("3: faturamento crescente (10..120)", crescente(fat.saida.produtos, "faturamento")
        && fat.saida.produtos[0].faturamento === 10 && fat.saida.produtos[11].faturamento === 120);
      const { deps: depsUn } = criarDeps(carga);
      const un = await reg.executar("vendas_top_produtos", {
        cliente: "cli-1", de: DE, ate: ATE, metrica: "unidades", ordem: "asc", limite: 30,
      }, { user: gestorA }, depsUn);
      ok("3: unidades asc ok", un.ok === true && un.saida.ordem === "asc" && un.saida.metrica === "unidades");
      ok("3: unidades crescente (1..12)", crescente(un.saida.produtos, "unidades")
        && un.saida.produtos[0].unidades === 1 && un.saida.produtos[11].unidades === 12);
    }

    // ── 4) null nunca antes de número (asc e desc) ──
    {
      const itens = [
        ITEM("MLB-NULO-A", "Produto Nulo A", "invalido", 50, 10, "na"),
        ITEM("MLB-NULO-B", "Produto Nulo B", "invalido", 150, 10, "nb"),
        ITEM("MLB-MENOR", "Produto Menor", 2, 100, 10, "m"),
        ITEM("MLB-MAIOR", "Produto Maior", 5, 200, 10, "g"),
      ];
      const carga = montarCarga({
        de: DE,
        ate: ATE,
        central: [{ de: DE, ate: ATE }],
        pedidos: [pedido({ data: "2026-11-10", valor: 500, resultado: 40, unidades: 7, itens })],
      });
      for (const ordem of ["asc", "desc"]) {
        const { deps } = criarDeps(carga);
        const un = await reg.executar("vendas_top_produtos", {
          cliente: "cli-1", de: DE, ate: ATE, metrica: "unidades", ordem, limite: 30,
        }, { user: gestorA }, deps);
        ok(`4: unidades ${ordem} ok`, un.ok === true && un.saida.ordem === ordem);
        ok(`4: unidades ${ordem} põe null por último`, nulosNoFim(un.saida.produtos, "unidades")
          && un.saida.produtos[un.saida.produtos.length - 2].unidades === null
          && un.saida.produtos[un.saida.produtos.length - 1].unidades === null);
        const numeros = un.saida.produtos.filter((p) => p.unidades !== null).map((p) => p.unidades);
        ok(`4: unidades ${ordem} ordena os números`, JSON.stringify(numeros) === JSON.stringify(ordem === "asc" ? [2, 5] : [5, 2]));
      }
    }

    // ── 5) lucro asc sem oficial, LIVE provisório completo ──
    {
      const itens = [
        ITEM("MLB-L-A", "Live A", 1, 100, -30, "la"),
        ITEM("MLB-L-B", "Live B", 1, 100, 20, "lb"),
        ITEM("MLB-L-C", "Live C", 1, 100, 5, "lc"),
      ];
      const carga = montarCarga({
        de: DE,
        ate: ATE,
        centralLive: [{ de: DE, ate: ATE }],
        pedidos: [
          pedido({ data: "2026-11-10", valor: 300, resultado: -5, unidades: 3, fonte: "central_live", itens }),
        ],
      });
      const { deps } = criarDeps(carga);
      const r = await reg.executar("vendas_top_produtos", {
        cliente: "cli-1", de: DE, ate: ATE, metrica: "lucro", ordem: "asc", limite: 10,
      }, { user: gestorA }, deps);
      ok("5: ok", r.ok === true);
      ok("5: usa provisório e marca metricaProvisoria", r.saida.metricaProvisoria === true && r.saida.ordem === "asc");
      ok("5: produtos ordenados pelo lucro provisório crescente",
        r.saida.produtos.map((p) => p.mlb).join(",") === "MLB-L-A,MLB-L-C,MLB-L-B"
        && crescente(r.saida.produtos, "lucroProvisorio"));
      ok("5: lucro oficial null e provisório -30 no primeiro",
        r.saida.produtos[0].lucro === null && r.saida.produtos[0].lucroProvisorio === -30);
    }

    // ── 6) ordem inválida rejeitada pelo schema ──
    {
      const { calls, deps } = criarDeps(montarCarga({ de: DE, ate: ATE, central: [] }));
      const r = await reg.executar("vendas_top_produtos", {
        cliente: "cli-1", de: DE, ate: ATE, metrica: "faturamento", ordem: "xyz",
      }, { user: gestorA }, deps);
      ok("6: ordem xyz → ARGUMENTOS_INVALIDOS sem carga",
        r.ok === false && r.saida.erro === "ARGUMENTOS_INVALIDOS" && calls.length === 0);
    }

    console.log(`\nchatIaToolsVendasOrdem: ${checks} checks ok`);
  } finally {
    pool.query = original;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
