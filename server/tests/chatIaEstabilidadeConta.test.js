// server/tests/chatIaEstabilidadeConta.test.js
//
// Correção Luna 2 — índice de conta ESTÁVEL durante a conversa:
//   - índice = posição por cliente_contas.id ASC entre TODAS as contas meli
//     (ativas e inativas); criar acrescenta no fim; renomear, desativar e
//     trocar a principal não renumera;
//   - CONTA_AMBIGUA/contexto listam só ativas, com os índices estáveis
//     (buracos são esperados);
//   - índice de conta inativa → CONTA_INATIVA com índice/nome, sem ler dados;
//   - contaNome obrigatório na prática: divergência (renomeação) → CONTA_MUDOU
//     com a lista atual, sem ler dados;
//   - conta de outro cliente continua CONTA_NAO_ENCONTRADA;
//   - nenhum id de banco no prompt nem no tool_result.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

const { criarRegistro } = require("../services/chatIa/tools");
const { executarConversa } = require("../services/chatIa/orquestrador");

// ── Mundo mutável entre "turnos" ────────────────────────────────────────────
const CLIENTES = {
  1: { id: 1, slug: "cli-a", nome: "Cliente A", ativo: true },
  2: { id: 2, slug: "cli-b", nome: "Cliente B", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 100 };
const MEMBROS = { 10: [100] };
const CONTAS = [
  { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja A", external_account_id: "555", is_primary: true },
  { id: 103, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja B", external_account_id: "556", is_primary: false },
  { id: 105, cliente_id: 1, marketplace: "meli", ativo: false, nome: "Loja C", external_account_id: "557", is_primary: false },
  { id: 201, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Loja X", external_account_id: "999", is_primary: true },
];

const log = [];
function acessaSquad(userId, clienteId) {
  return (MEMBROS[userId] || []).includes(CLIENTE_SQUAD[clienteId]);
}
function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  log.push({ q, params });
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
    return { rows: acessaSquad(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  }
  if (q.includes("authz:PORTFOLIO_ADMIN_ALL") || q.includes("painelAcesso:ADMIN_TODOS")) {
    return { rows: Object.values(CLIENTES) };
  }
  if (q.includes("authz:PORTFOLIO_INTERNAL_BY_SQUAD") || q.includes("painelAcesso:CLIENTES_DOS_SQUADS")) {
    const u = Number(params[0]);
    return { rows: Object.values(CLIENTES).filter((c) => acessaSquad(u, c.id)) };
  }
  if (q.includes("painelAcesso:SQUADS_DO_USUARIO")) {
    const u = Number(params[0]);
    return { rows: (MEMBROS[u] || []).map((id) => ({ id, nome: `S${id}`, slug: `s${id}`, funcao: "gestor" })) };
  }
  if (q.includes("chatIa:CONTAS_MELI_DO_CLIENTE")) {
    return { rows: CONTAS.filter((c) => c.cliente_id === Number(params[0]) && c.marketplace === "meli") };
  }
  if (q.includes("dados:")) return { rows: [{ valor: 42 }] };
  return { rows: [] };
}
const leuDados = () => log.some((e) => e.q.includes("dados:"));

const gestorA = { id: 10, role: "membro" };

// Tool fake mínima: recebe a conta já autorizada pelo executor e devolve só
// índice/nome (nunca o id interno).
const chamadas = [];
const tool = {
  nome: "teste_estavel",
  descricao: "Tool de teste da estabilidade do índice de conta.",
  escopo: "conta_obrigatoria",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      cliente: { type: "string", minLength: 1, maxLength: 80 },
      contaId: { type: "integer", minimum: 1 },
      contaNome: { type: "string", minLength: 1, maxLength: 120 },
    },
    required: ["cliente"],
  },
  async executar(entrada, deps) {
    chamadas.push(entrada);
    const { rows } = await deps.db.query("/* dados:ESTAVEL */ SELECT 1", [entrada.conta.id]);
    return {
      cliente: entrada.cliente.slug,
      conta: entrada.conta.indice,
      nome: entrada.conta.nome,
      ativo: entrada.conta.ativo,
      valor: rows[0].valor,
    };
  },
};

async function chamar(reg, args) {
  log.length = 0;
  chamadas.length = 0;
  const r = await reg.executar("teste_estavel", args, { user: gestorA }, {});
  const txt = JSON.stringify(r.saida);
  ok(`[${JSON.stringify(args)}] sem id de banco no tool_result`,
    !txt.includes("101") && !txt.includes("103") && !txt.includes("105") && !txt.includes("201")
    && !txt.includes("555") && !txt.includes("556") && !txt.includes("557") && !txt.includes("999")
    && !/external(AccountId|_account_id)|"cliente_id"|"user_id"/.test(txt));
  return r;
}
function semLeitura(label) {
  ok(`${label} → nenhuma leitura de dados`, !leuDados());
}

async function run() {
  const originalQuery = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  const registro = criarRegistro([[
    tool,
    {
      nome: "teste_obrigatoria",
      descricao: "Tool de teste conta obrigatória.",
      escopo: "conta_obrigatoria",
      schema: tool.schema,
      executar: tool.executar,
    },
  ]]);

  try {
    // 1. Índices iniciais (101→1, 103→2, 105→3 inativa; 201→1 no outro cliente)
    {
      const r = await chamar(registro, { cliente: "cli-a", contaId: 2, contaNome: "Loja B" });
      ok("inicial: conta 2 resolve a 103", r.ok === true && r.saida.conta === 2 && r.saida.nome === "Loja B");
      ok("inicial: leu dados da conta certa", leuDados() && chamadas[0].conta.id === 103);
      ok("executor não entrega cliente/contaId/contaNome crus à tool",
        !("cliente" in chamadas[0].args) && !("contaId" in chamadas[0].args) && !("contaNome" in chamadas[0].args));
    }
    {
      const r = await chamar(registro, { cliente: "cli-a" });
      ok("CONTA_AMBIGUA lista só ativas com índice estável [1,2]",
        r.ok === false && r.saida.erro === "CONTA_AMBIGUA"
        && JSON.stringify(r.saida.contas.map((c) => c.conta)) === JSON.stringify([1, 2]));
      semLeitura("CONTA_AMBIGUA");
    }

    // 2. Criar conta entre turnos: só acrescenta no fim
    CONTAS.push({ id: 107, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja D", external_account_id: "558", is_primary: false });
    {
      const r = await chamar(registro, { cliente: "cli-a", contaId: 2, contaNome: "Loja B" });
      ok("criar conta: índice 2 continua na 103", r.ok && r.saida.conta === 2 && chamadas[0].conta.id === 103);
      const novo = await chamar(registro, { cliente: "cli-a", contaId: 4, contaNome: "Loja D" });
      ok("criar conta: nova entra como 4", novo.ok && novo.saida.conta === 4 && chamadas[0].conta.id === 107);
      const amb = await chamar(registro, { cliente: "cli-a" });
      ok("criar conta: ambiguidade passa a [1,2,4]", JSON.stringify(amb.saida.contas.map((c) => c.conta)) === JSON.stringify([1, 2, 4]));
    }

    // 3. Renomear: nome antigo → CONTA_MUDOU sem ler; novo nome (caixa/acento) resolve
    CONTAS.find((c) => c.id === 103).nome = "Café Central";
    {
      const r = await chamar(registro, { cliente: "cli-a", contaId: 2, contaNome: "Loja B" });
      ok("renomear: nome antigo → CONTA_MUDOU", r.ok === false && r.saida.erro === "CONTA_MUDOU");
      ok("CONTA_MUDOU devolve a lista atual (índice+nome)",
        JSON.stringify(r.saida.contas.map((c) => [c.conta, c.nome]))
        === JSON.stringify([[1, "Loja A"], [2, "Café Central"], [4, "Loja D"]]));
      semLeitura("CONTA_MUDOU");
      const okNome = await chamar(registro, { cliente: "cli-a", contaId: 2, contaNome: "cafe central" });
      ok("renomear: nome novo sem acento/caixa resolve a mesma conta", okNome.ok && okNome.saida.conta === 2 && chamadas[0].conta.id === 103);
    }

    // 4. Trocar a principal não renumera
    CONTAS.find((c) => c.id === 101).is_primary = false;
    CONTAS.find((c) => c.id === 103).is_primary = true;
    {
      const r1 = await chamar(registro, { cliente: "cli-a", contaId: 1, contaNome: "Loja A" });
      const id1 = chamadas[0] && chamadas[0].conta.id;
      const r2 = await chamar(registro, { cliente: "cli-a", contaId: 2, contaNome: "Café Central" });
      const id2 = chamadas[0] && chamadas[0].conta.id;
      ok("principal: índice 1 continua na 101", r1.ok && id1 === 101);
      ok("principal: índice 2 continua na 103", r2.ok && id2 === 103);
    }

    // 5. Desativar não renumera; índice inativo → CONTA_INATIVA sem dados
    CONTAS.find((c) => c.id === 101).ativo = false;
    {
      const r = await chamar(registro, { cliente: "cli-a", contaId: 1, contaNome: "Loja A" });
      ok("desativar: índice 1 vira CONTA_INATIVA", r.ok === false && r.saida.erro === "CONTA_INATIVA");
      ok("CONTA_INATIVA traz índice e nome", r.saida.conta === 1 && r.saida.nome === "Loja A" && !JSON.stringify(r.saida).includes("101"));
      semLeitura("CONTA_INATIVA (101)");
      const r2 = await chamar(registro, { cliente: "cli-a", contaId: 2, contaNome: "Café Central" });
      ok("desativar: índice 2 continua na 103", r2.ok && chamadas[0].conta.id === 103);
      const amb = await chamar(registro, { cliente: "cli-a" });
      ok("desativar: ambiguidade lista ativas com buraco [2,4]",
        JSON.stringify(amb.saida.contas.map((c) => c.conta)) === JSON.stringify([2, 4]));
    }
    {
      const r = await chamar(registro, { cliente: "cli-a", contaId: 3, contaNome: "Loja C" });
      ok("índice 3 (inativa 105) → CONTA_INATIVA", r.ok === false && r.saida.erro === "CONTA_INATIVA"
        && r.saida.conta === 3 && r.saida.nome === "Loja C");
      semLeitura("CONTA_INATIVA (105)");
      const semNome = await chamar(registro, { cliente: "cli-a", contaId: 3 });
      ok("índice inativo sem contaNome também nega", semNome.ok === false && semNome.saida.erro === "CONTA_INATIVA");
    }

    // 6. Conta de outro cliente continua CONTA_NAO_ENCONTRADA
    {
      const r = await chamar(registro, { cliente: "cli-a", contaId: 201, contaNome: "Loja X" });
      ok("índice que só existe no outro cliente → CONTA_NAO_ENCONTRADA", r.ok === false && r.saida.erro === "CONTA_NAO_ENCONTRADA");
      semLeitura("conta de outro cliente");
      const outro = await chamar(registro, { cliente: "cli-b", contaId: 1, contaNome: "Loja X" });
      ok("outro cliente: índice 1 resolve a 201 e lê dados", outro.ok && chamadas[0].conta.id === 201);
      const cruzado = await chamar(registro, { cliente: "cli-b", contaId: 2, contaNome: "Café Central" });
      ok("outro cliente: índice 2 não existe → CONTA_NAO_ENCONTRADA", cruzado.ok === false && cruzado.saida.erro === "CONTA_NAO_ENCONTRADA");
    }

    // 7. Prompt/contexto sem id de banco: cliente A com a conta 103 aberta
    {
      let sistema = null;
      const stream = async (opcoes) => {
        sistema = opcoes.system;
        return { model: "m", stopReason: "end_turn", conteudo: [{ type: "text", text: "ok" }], usoTokens: { entrada: 1, saida: 1 } };
      };
      log.length = 0;
      const r = await executarConversa(
        { mensagens: [{ role: "user", content: "x" }], contexto: { clienteId: 1, clienteContaId: 103 }, user: gestorA, emitir: () => {} },
        { streamMensagem: stream, registro, db: pool }
      );
      ok("orquestrador: prompt monta com conta 2 e nome", r.status === "ok"
        && sistema.includes('Conta do Mercado Livre aberta: conta 2: "Café Central"'));
      ok("orquestrador: prompt não contém ids de cliente/conta/external",
        !sistema.includes("101") && !sistema.includes("103") && !sistema.includes("105") && !sistema.includes("201")
        && !/external(AccountId|_account_id)/.test(sistema));
    }
  } finally {
    pool.query = originalQuery;
  }
  console.log(`\nchatIaEstabilidadeConta: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
