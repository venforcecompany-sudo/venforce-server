// server/tests/chatIaToolsAds.test.js
//
// Tools de Ads e reputação do Chat de IA, pela via REAL (criarRegistro +
// executar), sem Postgres e sem rede:
//   - o pool é mockado por marcador SQL (authz/painelAcesso/chatIa);
//   - Ads usa `financeiro_ads_cache` (mock) + `buscarPerformanceML` FAKE;
//   - reputação usa `carregarReputacao` FAKE.
//
// Cobre: cache financeiro válido sem chamar o ML, detalhamento de campanhas
// ordenado por pior ACOS, ACOS null com GMV zero, cache em memória (1 chamada
// por conta/mês), prazo excedido, ausência de escrita, requisitos da reputação
// com null preservado, cache de reputação e cliente sem conta.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");
const { criarRegistro } = require("../services/chatIa/tools");
const saida = require("../services/chatIa/saida");

const adsMod = require("../services/chatIa/tools/ads.js");
const repMod = require("../services/chatIa/tools/reputacao.js");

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
const sqlParamsLog = [];
let CACHE_FINANCEIRO = {};

function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  sqlLog.push(q);
  sqlParamsLog.push({ sql: q, params: Array.isArray(params) ? [...params] : params });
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
    return { rows: acessaSquad(u, c) || (GESTOR_RESP[u] || []).includes(c) ? [{ x: 1 }] : [] };
  }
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
  if (q.includes("chatIa:ADS_CACHE_FINANCEIRO")) {
    const chave = `${Number(params[0])}:${String(params[1])}`;
    const row = CACHE_FINANCEIRO[chave];
    if (!row) return { rows: [] };
    // Emula o SELECT real: quando ele filtra por cliente_slug (params[2]),
    // só devolve a linha se o par cliente+conta bater.
    if (q.includes("cliente_slug =") && String(row.cliente_slug) !== String(params[2])) {
      return { rows: [] };
    }
    return { rows: [row] };
  }
  return { rows: [] };
}

const gestorA = { id: 10, role: "membro" };
const gestorB = { id: 20, role: "user" };
const agoraFixo = () => new Date("2026-12-03T12:00:00.000Z");

function campanha({ id, nome = `Campanha ${id}`, status = "active", investimento = 100, gmv = 1000, cliques = 10 }) {
  return {
    campaignId: String(id),
    nome,
    status,
    investimentoAds: investimento,
    gmvAds: gmv,
    roas: investimento > 0 ? gmv / investimento : 0,
    cliques,
    impressoes: 100,
    totalAnuncios: 3,
  };
}

function performance(extra = {}) {
  return {
    investimentoAds: 1000,
    gmvAds: 5000,
    roas: 5,
    campanhas: [],
    anuncios: [{ itemId: "SECRETO", metrics: {} }],
    avisos: [],
    totalApi: 20,
    codigo: "OK",
    ...extra,
  };
}

function fakeBuscar(retornoOuFn) {
  const estado = { calls: 0, args: [] };
  const fn = async (...args) => {
    estado.calls += 1;
    estado.args.push(args);
    if (typeof retornoOuFn === "function") return retornoOuFn(...args);
    return retornoOuFn;
  };
  return { fn, estado };
}

const reg = criarRegistro([adsMod, repMod]);

function resetCaches() {
  adsMod._resetarCaches();
  repMod._resetarCaches();
  CACHE_FINANCEIRO = {};
}

function semEscrita() {
  return !sqlLog.some((q) => /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(q));
}

async function run() {
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  try {
    // ── registro ──
    ok("registra ads_resumo e reputacao_conta",
      reg.nomes().includes("ads_resumo") && reg.nomes().includes("reputacao_conta"));

    // ── ads: cache financeiro válido não chama o ML ──
    {
      resetCaches();
      sqlLog.length = 0;
      CACHE_FINANCEIRO["101:2026-10"] = {
        cliente_slug: "cli-1",
        investimento_ads: "1000.00", gmv_ads: "5000.00", roas: "5.00", campanhas: 3,
        consultado_em: "2026-11-10T12:00:00.000Z",
      };
      const buscar = fakeBuscar(performance());
      const deps = { buscarPerformanceML: buscar.fn, agora: agoraFixo };
      const r = await reg.executar("ads_resumo", { cliente: "cli-1", mes: "2026-10" }, { user: gestorA }, deps);
      ok("ads cache: ok", r.ok === true);
      ok("ads cache: fonte cache_financeiro", r.saida.fonte === "cache_financeiro");
      ok("ads cache: investimento 1000 e gmv 5000", r.saida.investimento === 1000 && r.saida.gmvAds === 5000);
      ok("ads cache: acos 20", r.saida.acos === 20);
      ok("ads cache: roas 5", r.saida.roas === 5);
      ok("ads cache: NÃO chama buscarPerformanceML", buscar.estado.calls === 0);
      ok("ads cache: sem detalhamento de campanhas", !("campanhas" in r.saida));
      ok("ads cache: faz o SELECT do cache financeiro", sqlLog.some((q) => q.includes("chatIa:ADS_CACHE_FINANCEIRO")));
      {
        const txt = JSON.stringify(r.saida);
        ok("ads cache: saída não vaza id de conta/external/cliente", !txt.includes("101") && !txt.includes("555")
          && !txt.includes("externalAccountId") && !txt.includes("external_account_id") && !/"cliente_id"|"user_id"/.test(txt));
      }
    }

    // ── ads: cache com cliente_slug de OUTRO cliente é ignorado ──
    {
      resetCaches();
      sqlLog.length = 0;
      sqlParamsLog.length = 0;
      CACHE_FINANCEIRO["101:2026-06"] = {
        cliente_slug: "cli-outro",
        investimento_ads: 9999, gmv_ads: 1, roas: 9999, campanhas: 9,
        consultado_em: "2026-11-10T12:00:00.000Z",
      };
      const buscar = fakeBuscar(performance({ investimentoAds: 111, gmvAds: 222, roas: 2 }));
      const deps = { buscarPerformanceML: buscar.fn, agora: agoraFixo };
      const r = await reg.executar("ads_resumo", { cliente: "cli-1", mes: "2026-06" }, { user: gestorA }, deps);
      ok("ads cache outro cliente: ok", r.ok === true);
      ok("ads cache outro cliente: NÃO usa o cache (fonte ao_vivo)", r.saida.fonte === "ao_vivo");
      ok("ads cache outro cliente: valores vêm do ML", r.saida.investimento === 111 && r.saida.gmvAds === 222);
      ok("ads cache outro cliente: chama o ML", buscar.estado.calls === 1);
      const q = sqlParamsLog.find((x) => x.sql.includes("chatIa:ADS_CACHE_FINANCEIRO"));
      ok("ads cache outro cliente: SELECT filtra por cliente_slug", q && q.params[2] === "cli-1");
    }

    // ── ads: incluirCampanhas → ao vivo, top N por pior ACOS, sem anúncios ──
    {
      resetCaches();
      sqlLog.length = 0;
      CACHE_FINANCEIRO["101:2026-10"] = {
        cliente_slug: "cli-1",
        investimento_ads: 1000, gmv_ads: 5000, roas: 5, campanhas: 3,
        consultado_em: "2026-11-10T12:00:00.000Z",
      };
      const buscar = fakeBuscar(performance({
        avisos: ["campaigns/search falhou parcialmente."],
        totalApi: 3500,
        campanhas: [
          campanha({ id: "c1", investimento: 100, gmv: 1000 }), // acos 10
          campanha({ id: "c2", investimento: 100, gmv: 200 }),  // acos 50
          campanha({ id: "c3", investimento: 100, gmv: 500 }),  // acos 20
          campanha({ id: "c4", investimento: 0, gmv: 0 }),      // filtrada (investimento 0)
          campanha({ id: "c5", investimento: 50, gmv: 0, nome: "Campanha com nome muito muito muito muito longo para cortar no limite de sessenta caracteres" }), // acos null = pior
        ],
      }));
      const deps = { buscarPerformanceML: buscar.fn, agora: agoraFixo };
      const r = await reg.executar("ads_resumo",
        { cliente: "cli-1", mes: "2026-10", incluirCampanhas: true, limite: 3 },
        { user: gestorA }, deps);
      ok("ads campanhas: ok", r.ok === true);
      ok("ads campanhas: incluirCampanhas ignora o cache e chama o ML", buscar.estado.calls === 1);
      ok("ads campanhas: top 3", Array.isArray(r.saida.campanhas) && r.saida.campanhas.length === 3);
      ok("ads campanhas: ordem por pior ACOS (null, 50, 20)",
        JSON.stringify(r.saida.campanhas.map((c) => c.acos)) === JSON.stringify([null, 50, 20]));
      ok("ads campanhas: investimento 0 filtrado", !r.saida.campanhas.some((c) => c.nome === "Campanha c4"));
      ok("ads campanhas: campaignId não vai ao modelo", r.saida.campanhas.every((c) => !("campaignId" in c)));
      ok("ads campanhas: acos null preservado", r.saida.campanhas[0].acos === null);
      ok("ads campanhas: nome ≤ 60", r.saida.campanhas[0].nome.length <= 60);
      ok("ads campanhas: NUNCA devolve anuncios", !("anuncios" in r.saida));
      ok("ads campanhas: repassa avisos do serviço",
        r.saida.avisos.some((a) => a.includes("campaigns/search falhou")));
      ok("ads campanhas: avisa truncamento totalApi > 3000",
        r.saida.avisos.some((a) => /3\.000|3000/.test(a)));
      ok("ads campanhas: saída ≤ 8000 bytes", saida.bytesJson(r.saida) <= 8000);
    }

    // ── ads: GMV zero → acos null (nunca Infinity) ──
    {
      resetCaches();
      sqlLog.length = 0;
      const buscar = fakeBuscar(performance({
        investimentoAds: 100,
        gmvAds: 0,
        roas: 0,
        campanhas: [campanha({ id: "z1", investimento: 100, gmv: 0 })],
      }));
      const deps = { buscarPerformanceML: buscar.fn, agora: agoraFixo };
      const r = await reg.executar("ads_resumo",
        { cliente: "cli-1", mes: "2026-09", incluirCampanhas: true },
        { user: gestorA }, deps);
      ok("ads gmv 0: ok", r.ok === true);
      ok("ads gmv 0: acos null (não Infinity)", r.saida.acos === null);
      ok("ads gmv 0: campanha acos null", r.saida.campanhas[0].acos === null);
    }

    // ── ads: 2ª chamada em < 10 min usa o cache em memória ──
    {
      resetCaches();
      sqlLog.length = 0;
      const buscar = fakeBuscar(performance());
      const deps = { buscarPerformanceML: buscar.fn, agora: agoraFixo };
      const r1 = await reg.executar("ads_resumo",
        { cliente: "cli-1", mes: "2026-08", incluirCampanhas: true },
        { user: gestorA }, deps);
      const r2 = await reg.executar("ads_resumo",
        { cliente: "cli-1", mes: "2026-08", incluirCampanhas: false },
        { user: gestorA }, deps);
      ok("ads memória: 1ª chamada ao vivo", r1.ok === true && r1.saida.fonte === "ao_vivo");
      ok("ads memória: 2ª chamada do cache (sem ML)", buscar.estado.calls === 1);
      ok("ads memória: fonte cache_memoria", r2.ok === true && r2.saida.fonte === "cache_memoria");
    }

    // ── ads: prazo excedido sem cache → disponivel:false ──
    {
      resetCaches();
      sqlLog.length = 0;
      const buscar = fakeBuscar(() => new Promise(() => {}));
      const deps = { buscarPerformanceML: buscar.fn, agora: agoraFixo, prazoAdsMs: 30 };
      const r = await reg.executar("ads_resumo", { cliente: "cli-1", mes: "2026-07" }, { user: gestorA }, deps);
      ok("ads prazo: ok (objeto normal)", r.ok === true);
      ok("ads prazo: disponivel:false com motivo", r.saida.disponivel === false && typeof r.saida.motivo === "string");
    }

    // ── ads: cliente sem conta meli → CLIENTE_SEM_CONTA_MELI ──
    {
      resetCaches();
      sqlLog.length = 0;
      const buscar = fakeBuscar(performance());
      const r = await reg.executar("ads_resumo", { cliente: "cli-4", mes: "2026-10" }, { user: gestorA },
        { buscarPerformanceML: buscar.fn, agora: agoraFixo });
      ok("ads sem conta → CLIENTE_SEM_CONTA_MELI", r.ok === false && r.saida.erro === "CLIENTE_SEM_CONTA_MELI");
      ok("ads sem conta: não chama o ML", buscar.estado.calls === 0);
      ok("ads sem conta: não lê o cache financeiro", !sqlLog.some((q) => q.includes("ADS_CACHE_FINANCEIRO")));
    }

    // ── ads: isolamento de carteira e argumento adversarial ──
    {
      resetCaches();
      const buscar = fakeBuscar(performance());
      const r = await reg.executar("ads_resumo", { cliente: "cli-2", mes: "2026-10" }, { user: gestorA },
        { buscarPerformanceML: buscar.fn, agora: agoraFixo });
      ok("ads: cliente de outro gestor → CLIENTE_FORA_DA_CARTEIRA", r.ok === false && r.saida.erro === "CLIENTE_FORA_DA_CARTEIRA");
      ok("ads: cliente negado não chama o ML", buscar.estado.calls === 0);
    }
    {
      resetCaches();
      const buscar = fakeBuscar(performance());
      const r = await reg.executar("ads_resumo",
        { cliente: "cli-1", mes: "2026-10", userId: 20 },
        { user: gestorA }, { buscarPerformanceML: buscar.fn, agora: agoraFixo });
      ok("ads: arg userId adversarial → ARGUMENTOS_INVALIDOS", r.ok === false && r.saida.erro === "ARGUMENTOS_INVALIDOS");
      ok("ads: args inválidos não chamam o ML", buscar.estado.calls === 0);
    }

    // ── reputação: requisitos com null preservado ──
    {
      resetCaches();
      sqlLog.length = 0;
      const rep = fakeBuscar({
        nivel: "4_light_green",
        mercadoLider: "gold",
        periodoDias: 60,
        vendasPeriodo: 100,
        reclamacoes: { taxaPct: 1.2, quantidade: 2 },
        cancelamentos: { taxaPct: null, quantidade: null },
        atrasos: { taxaPct: 3, quantidade: 3 },
        contaDesde: "2020-01-15T00:00:00.000Z",
        lidaEm: "2026-12-03T12:00:00.000Z",
      });
      const deps = { carregarReputacao: rep.fn, agora: agoraFixo };
      const r = await reg.executar("reputacao_conta", { cliente: "cli-1" }, { user: gestorA }, deps);
      ok("rep: ok", r.ok === true);
      ok("rep: nível e rótulo", r.saida.nivel === "4_light_green" && r.saida.nivelRotulo === "Verde-claro");
      ok("rep: mercadoLider gold", r.saida.mercadoLider === "gold");
      ok("rep: 5 requisitos", Array.isArray(r.saida.requisitos) && r.saida.requisitos.length === 5);
      const req = Object.fromEntries(r.saida.requisitos.map((q) => [q.requisito, q]));
      ok("rep: termômetro não-verde → ok false", req["Termômetro verde"].ok === false);
      ok("rep: reclamações 1,2% > 0,5% → ok false", req["Reclamações"].ok === false && req["Reclamações"].limite === 0.5);
      ok("rep: cancelamentos null preservado → ok null", req["Cancelamentos"].valor === null && req["Cancelamentos"].ok === null);
      ok("rep: atrasos 3% < 6% → ok true", req["Atrasos no envio"].ok === true);
      ok("rep: meses de conta calculado", req["Meses de conta"].valor === 82 && req["Meses de conta"].ok === true);
      ok("rep: métricas com null preservado", r.saida.metricas.cancelamentos.taxaPct === null
        && r.saida.metricas.cancelamentos.quantidade === null);
      ok("rep: vendasPeriodo e periodoDias", r.saida.vendasPeriodo === 100 && r.saida.periodoDias === 60);
      ok("rep: aviso fixo sobre reclamações excluídas",
        r.saida.avisos.some((a) => /excluídas/.test(a)));
      ok("rep: saída ≤ 8000 bytes", saida.bytesJson(r.saida) <= 8000);
    }

    // ── reputação: 2ª chamada vem do cache (1 chamada só) ──
    {
      resetCaches();
      const rep = fakeBuscar({
        nivel: "5_green", mercadoLider: null, periodoDias: 60, vendasPeriodo: 10,
        reclamacoes: { taxaPct: 0, quantidade: 0 },
        cancelamentos: { taxaPct: 0, quantidade: 0 },
        atrasos: { taxaPct: 0, quantidade: 0 },
        contaDesde: "2020-01-15T00:00:00.000Z",
        lidaEm: "2026-12-03T12:00:00.000Z",
      });
      const deps = { carregarReputacao: rep.fn, agora: agoraFixo };
      const r1 = await reg.executar("reputacao_conta", { cliente: "cli-1" }, { user: gestorA }, deps);
      const r2 = await reg.executar("reputacao_conta", { cliente: "cli-1" }, { user: gestorA }, deps);
      ok("rep cache: 1 chamada ao ML", rep.estado.calls === 1);
      ok("rep cache: 1ª ao vivo e 2ª do cache", r1.saida.fonte === "ml_ao_vivo" && r2.saida.fonte === "cache");
      ok("rep cache: termômetro verde ok", r2.saida.requisitos[0].ok === true);
    }

    // ── reputação: falha sem cache → disponivel:false sem vazar mensagem ──
    {
      resetCaches();
      const rep = fakeBuscar(() => { throw new Error("HTTP 500 do Mercado Livre — payload cru"); });
      const deps = { carregarReputacao: rep.fn, agora: agoraFixo };
      const r = await reg.executar("reputacao_conta", { cliente: "cli-1" }, { user: gestorA }, deps);
      ok("rep falha: objeto normal com disponivel:false", r.ok === true && r.saida.disponivel === false);
      ok("rep falha: motivo não vaza a mensagem crua", !/payload cru|HTTP 500/.test(JSON.stringify(r.saida)));
    }

    // ── nenhuma escrita no caminho ──
    ok("nenhuma query com INSERT/UPDATE/DELETE/DDL", semEscrita());

    console.log(`\nchatIaToolsAds: ${checks} checks ok`);
  } finally {
    pool.query = original;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
