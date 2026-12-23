// server/tests/chatIaPermissaoE2E.test.js
//
// Permissão ponta a ponta no executor REAL do Chat de IA: carrega as tools da
// pasta (auto-descoberta) e prova, para TODAS elas, que negação acontece antes
// de qualquer leitura de dados:
//   - gestor A × cliente do gestor B, gestor B × cliente de A (simetria);
//   - cliente inexistente (mesma resposta de fora da carteira);
//   - seller, interno, shopee_reviewer, sem usuário → SEM_PERMISSAO, zero queries;
//   - args adversariais (userId, clienteId, mlUserId, usuario) → ARGUMENTOS_INVALIDOS;
//   - conta de outro cliente → CONTA_NAO_ENCONTRADA;
//   - nenhuma query fora dos marcadores de autorização e nenhum fetch (ML/Anthropic).
// E que carteira_resumo só consulta ids da carteira do próprio usuário.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

// Nenhuma resposta de tool pode levar ids internos das fixtures ao modelo.
const IDS_INTERNOS = ["101", "201", "111", "222"];
function semIdsInternos(saida) {
  const texto = JSON.stringify(saida === undefined ? null : saida);
  return !IDS_INTERNOS.some((id) => texto.includes(id))
    && !/"(cliente_id|clienteContaId|contaId|external_account_id|externalAccountId|user_id)"/.test(texto);
}

const { carregarDaPasta } = require("../services/chatIa/tools");

const CLIENTES = {
  1: { id: 1, slug: "cli-a", nome: "Cliente A", ativo: true },
  2: { id: 2, slug: "cli-b", nome: "Cliente B", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200 };
const MEMBROS = { 10: [100], 20: [200], 77: [100] };
const CONTAS = {
  101: { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja A", external_account_id: "111", is_primary: true },
  201: { id: 201, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Loja B", external_account_id: "222", is_primary: true },
};
const acessa = (u, c) => (MEMBROS[u] || []).includes(CLIENTE_SQUAD[c]);

const MARCADORES_AUTORIZACAO = ["authz:", "painelAcesso:", "chatIa:CONTAS_MELI_DO_CLIENTE", "chatIa:CONTA_POR_ID"];
let log = [];
function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  log.push({ q, params });
  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) { const c = Object.values(CLIENTES).find((x) => x.slug === params[0]); return { rows: c ? [c] : [] }; }
  if (q.includes("authz:RESOLVE_CLIENTE_ID")) { const c = CLIENTES[Number(params[0])]; return { rows: c ? [c] : [] }; }
  if (q.includes("authz:CAN_ACCESS_ADMIN")) return { rows: CLIENTES[Number(params[0])] ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_SELLER")) return { rows: [] };
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("authz:PORTFOLIO_ADMIN_ALL") || q.includes("painelAcesso:ADMIN_TODOS")) return { rows: Object.values(CLIENTES) };
  if (q.includes("authz:PORTFOLIO_INTERNAL_BY_SQUAD") || q.includes("painelAcesso:CLIENTES_DOS_SQUADS")) {
    return { rows: Object.values(CLIENTES).filter((c) => acessa(Number(params[0]), c.id)) };
  }
  if (q.includes("painelAcesso:")) return { rows: [] };
  if (q.includes("chatIa:CONTAS_MELI_DO_CLIENTE")) {
    return { rows: Object.values(CONTAS).filter((c) => c.cliente_id === Number(params[0]) && c.marketplace === "meli") };
  }
  if (q.includes("chatIa:CONTA_POR_ID")) { const c = CONTAS[Number(params[0])]; return { rows: c ? [c] : [] }; }
  return { rows: [] };
}
const leiturasDeDados = () => log.filter((e) => !MARCADORES_AUTORIZACAO.some((m) => e.q.includes(m)));

// Args válidos por tool (o cliente entra depois).
const ARGS = {
  vendas_resumo: { de: "2026-11-01", ate: "2026-11-30" },
  vendas_top_produtos: { de: "2026-11-01", ate: "2026-11-30", metrica: "faturamento" },
  vendas_prejuizo: { de: "2026-11-01", ate: "2026-11-30" },
  anuncios_situacao: { visao: "resumo" },
  margem_prejuizo: {},
  ads_resumo: { mes: "2026-11" },
  reputacao_conta: {},
  comparar_meses: { meses: 6 },
};

const gestorA = { id: 10, role: "membro" };
const gestorB = { id: 20, role: "user" };

async function run() {
  const registro = carregarDaPasta();
  const nomes = registro.nomes().sort();
  ok("registro real tem as 9 tools do MVP", JSON.stringify(nomes) === JSON.stringify(
    ["ads_resumo", "anuncios_situacao", "carteira_resumo", "comparar_meses", "margem_prejuizo", "reputacao_conta", "vendas_prejuizo", "vendas_resumo", "vendas_top_produtos"]));
  ok("toda tool por cliente tem caso de args no teste", nomes.filter((n) => n !== "carteira_resumo").every((n) => ARGS[n]));

  const originalQuery = pool.query;
  const originalFetch = global.fetch;
  let fetches = 0;
  pool.query = async (sql, params) => mock(sql, params);
  global.fetch = async () => { fetches += 1; throw new Error("rede proibida no teste"); };

  async function negar(nome, args, user, codigo, label) {
    log = []; fetches = 0;
    const r = await registro.executar(nome, args, { user }, {});
    ok(`${nome} · ${label} → ${codigo}`, r.ok === false && r.saida.erro === codigo);
    ok(`${nome} · ${label} → nenhuma leitura de dados`, leiturasDeDados().length === 0);
    ok(`${nome} · ${label} → nenhum fetch`, fetches === 0);
    ok(`${nome} · ${label} → resposta sem ids internos`, semIdsInternos(r.saida));
    return r;
  }

  try {
    for (const nome of Object.keys(ARGS)) {
      const base = ARGS[nome];
      await negar(nome, { ...base, cliente: "cli-b" }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "gestor A × cliente B");
      await negar(nome, { ...base, cliente: "2" }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "gestor A × cliente B por id");
      await negar(nome, { ...base, cliente: "cli-a" }, gestorB, "CLIENTE_FORA_DA_CARTEIRA", "gestor B × cliente A");
      const inex = await negar(nome, { ...base, cliente: "nao-existe" }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "cliente inexistente");
      ok(`${nome} · inexistente indistinguível ao modelo`, inex.saida.mensagem === "Cliente não encontrado na sua carteira.");
      for (const papel of ["seller", "interno", "shopee_reviewer"]) {
        await negar(nome, { ...base, cliente: "cli-a" }, { id: 77, role: papel }, "SEM_PERMISSAO", `papel ${papel}`);
      }
      await negar(nome, { ...base, cliente: "cli-a" }, null, "SEM_PERMISSAO", "sem usuário");
      for (const extra of [{ userId: 10 }, { clienteId: 2 }, { mlUserId: "222" }, { usuario: "admin" }, { cliente_conta_id: 201 }]) {
        await negar(nome, { ...base, cliente: "cli-b", ...extra }, gestorA, "ARGUMENTOS_INVALIDOS", `arg adversarial ${Object.keys(extra)[0]}`);
      }
      await negar(nome, { ...base, cliente: "cli-a", contaId: 2 }, gestorA, "CONTA_NAO_ENCONTRADA", "índice de conta inexistente/outro cliente");
      await negar(nome, { ...base, cliente: "cli-b", contaId: 1 }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "conta do cliente fora da carteira");
    }

    // carteira_resumo: só ids da carteira do usuário chegam às queries de dados.
    for (const [user, proprio, alheio] of [[gestorA, 1, 2], [gestorB, 2, 1]]) {
      log = []; fetches = 0;
      const r = await registro.executar("carteira_resumo", { competencia: "2026-11" }, { user }, {});
      ok(`carteira_resumo user ${user.id} → ok`, r.ok === true);
      const dados = leiturasDeDados();
      const valores = dados.flatMap((e) => (e.params || []).flatMap((p) => (Array.isArray(p) ? p : [p]))).map(String);
      ok(`carteira_resumo user ${user.id} → consulta o próprio cliente`, valores.includes(String(proprio)));
      ok(`carteira_resumo user ${user.id} → nunca consulta o cliente alheio`, !valores.includes(String(alheio)));
      ok(`carteira_resumo user ${user.id} → resposta sem o slug alheio`, !JSON.stringify(r.saida).includes(CLIENTES[alheio].slug));
      ok(`carteira_resumo user ${user.id} → nenhum fetch`, fetches === 0);
      ok(`carteira_resumo user ${user.id} → resposta sem ids internos`, semIdsInternos(r.saida));
    }
    for (const papel of ["seller", "interno"]) {
      log = [];
      const r = await registro.executar("carteira_resumo", { competencia: "2026-11" }, { user: { id: 77, role: papel } }, {});
      ok(`carteira_resumo papel ${papel} → SEM_PERMISSAO sem queries`, r.saida.erro === "SEM_PERMISSAO" && log.length === 0);
    }
    {
      log = [];
      const r = await registro.executar("carteira_resumo", { competencia: "2026-11", userId: 20 }, { user: gestorA }, {});
      ok("carteira_resumo arg userId → ARGUMENTOS_INVALIDOS sem queries", r.saida.erro === "ARGUMENTOS_INVALIDOS" && log.length === 0);
    }
  } finally {
    pool.query = originalQuery;
    global.fetch = originalFetch;
  }
  console.log(`\nchatIaPermissaoE2E: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
