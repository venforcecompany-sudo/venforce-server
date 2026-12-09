// server/tests/chatIaAutorizacao.test.js
//
// Núcleo do Chat de IA: autorizacaoChat + saida + registro/executor de tools.
// Sem Postgres: pool.query casa marcadores SQL (/* authz:... */,
// /* painelAcesso:... */, /* chatIa:... */). Dados de tool usam /* dados:... */
// para provar que NADA é lido depois de uma negação.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

const saida = require("../services/chatIa/saida");
const autz = require("../services/chatIa/autorizacaoChat");
const { criarRegistro, validarArgs, carregarDaPasta } = require("../services/chatIa/tools");

// ── Mundo ──────────────────────────────────────────────────────────────────
// Clientes: 1 cli-1 (squad 100), 2 cli-2 (squad 200), 3 cli-3 (squad 100, 2 contas meli),
//           4 cli-4 (squad 100, 0 contas meli), 5 cli-5 (sem squad; user 10 é gestor
//           por cliente_responsaveis — só o Painel libera, a carteira global não).
// Usuários: 10 gestorA (membro, squad 100), 20 gestorB (user, squad 200), 99 admin,
//           88 seller, 77 interno (squad 100 — papel fora do gate do chat).
// Contas: 101 → cli-1 meli ativa; 201 → cli-2 meli; 301/302 → cli-3 meli;
//         102 → cli-1 meli INATIVA; 103 → cli-1 shopee.
const CLIENTES = {
  1: { id: 1, slug: "cli-1", nome: "Cliente Um", ativo: true },
  2: { id: 2, slug: "cli-2", nome: "Cliente Dois", ativo: true },
  3: { id: 3, slug: "cli-3", nome: "Cliente Tres", ativo: true },
  4: { id: 4, slug: "cli-4", nome: "Cliente Quatro", ativo: true },
  5: { id: 5, slug: "cli-5", nome: "Cliente Cinco", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200, 3: 100, 4: 100 };
const MEMBROS = { 10: [100], 20: [200], 77: [100] };
const GESTOR_RESP = { 10: [5] };
const CONTAS = {
  101: { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja Um", external_account_id: "555", is_primary: true },
  102: { id: 102, cliente_id: 1, marketplace: "meli", ativo: false, nome: "Loja Um antiga", external_account_id: "556", is_primary: false },
  103: { id: 103, cliente_id: 1, marketplace: "shopee", ativo: true, nome: "Shopee Um", external_account_id: "s1", is_primary: false },
  201: { id: 201, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Loja Dois", external_account_id: "777", is_primary: true },
  301: { id: 301, cliente_id: 3, marketplace: "meli", ativo: true, nome: "Tres A", external_account_id: "888", is_primary: true },
  302: { id: 302, cliente_id: 3, marketplace: "meli", ativo: true, nome: "Tres B", external_account_id: "889", is_primary: false },
};

const log = [];
function acessaSquad(userId, clienteId) {
  return (MEMBROS[userId] || []).includes(CLIENTE_SQUAD[clienteId]);
}

function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  log.push(q);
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
  if (q.includes("dados:")) return { rows: [{ valor: 42 }] };
  return { rows: [] };
}

function leuDados() { return log.some((q) => q.includes("dados:")); }

// Tools falsas, no formato do contrato.
const chamadas = [];
const toolVendas = {
  nome: "teste_vendas",
  descricao: "Tool de teste com escopo cliente.",
  escopo: "cliente",
  schema: {
    type: "object", additionalProperties: false,
    properties: {
      cliente: { type: "string", minLength: 1, maxLength: 80 },
      contaId: { type: "integer", minimum: 1 },
      limite: { type: "integer", minimum: 1, maximum: 30 },
    },
    required: ["cliente"],
  },
  async executar(entrada, deps) {
    chamadas.push(entrada);
    const { rows } = await deps.db.query("/* dados:VENDAS */ SELECT 1", [entrada.cliente.id]);
    return { cliente: entrada.cliente.slug, conta: entrada.conta ? entrada.conta.indice : null, valor: rows[0].valor };
  },
};
const toolConta = {
  ...toolVendas,
  nome: "teste_conta",
  escopo: "conta_obrigatoria",
};
const toolCarteira = {
  nome: "teste_carteira",
  descricao: "Tool de teste com escopo carteira.",
  escopo: "carteira",
  schema: { type: "object", additionalProperties: false, properties: { limite: { type: "integer", minimum: 1, maximum: 50 } }, required: [] },
  async executar(entrada) { chamadas.push(entrada); return { clientes: entrada.carteira.map((c) => c.slug) }; },
};
const toolLenta = {
  ...toolVendas,
  nome: "teste_lenta",
  async executar() { return new Promise(() => {}); },
};
const toolExplode = {
  ...toolVendas,
  nome: "teste_explode",
  async executar() { throw new Error("SELECT segredo FROM tabela — mensagem com dado"); },
};
const toolGrande = {
  ...toolVendas,
  nome: "teste_grande",
  async executar() { return { itens: Array.from({ length: 500 }, (_, i) => ({ i, titulo: "x".repeat(60) })) }; },
};

const gestorA = { id: 10, role: "membro" };
const gestorB = { id: 20, role: "user" };
const admin = { id: 99, role: "admin" };
const seller = { id: 88, role: "seller" };
const interno = { id: 77, role: "interno" };

async function negado(reg, nome, args, user, codigo, label) {
  chamadas.length = 0; log.length = 0;
  const r = await reg.executar(nome, args, { user }, {});
  ok(`${label} → ${codigo}`, r.ok === false && r.saida.erro === codigo);
  ok(`${label} → tool não executou`, chamadas.length === 0);
  ok(`${label} → nenhum SELECT de dados`, !leuDados());
  return r;
}

async function run() {
  // ── saida.js ──
  ok("numeroOuNull(null) é null", saida.numeroOuNull(null) === null);
  ok("numeroOuNull('') é null", saida.numeroOuNull("") === null);
  ok("numeroOuNull(NaN) é null", saida.numeroOuNull(NaN) === null);
  ok("numeroOuNull(0) é 0", saida.numeroOuNull(0) === 0);
  ok("numeroOuNull arredonda casas", saida.numeroOuNull("1.23456", 2) === 1.23);
  ok("textoCurto corta com reticências", saida.textoCurto("a".repeat(50), 10).length === 10);
  ok("escolher só whitelist", JSON.stringify(saida.escolher({ a: 1, b: 2, segredo: 3 }, ["a", "b", "c"])) === '{"a":1,"b":2,"c":null}');
  ok("topN respeita teto", saida.topN([1, 2, 3, 4], 99, 2).itens.length === 2);
  {
    const pequeno = { a: 1 };
    ok("limitar: dentro do teto devolve igual", saida.limitar(pequeno) === pequeno);
    const grande = { lista: Array.from({ length: 1000 }, (_, i) => ({ i, t: "abcdefghij" })) };
    const r = saida.limitar(grande, { maxBytes: 2000 });
    ok("limitar: cabe no teto", saida.bytesJson(r) <= 2000);
    ok("limitar: marca truncado", r.truncado === true);
    ok("limitar: não muta o original", grande.lista.length === 1000);
  }

  // ── registro: validação de definições ──
  {
    let e = null;
    try { criarRegistro([[toolVendas], [{ ...toolVendas }]]); } catch (err) { e = err; }
    ok("registro: nome duplicado lança erro explícito", e && /duplicado/.test(e.message));
  }
  for (const proibida of ["userId", "clienteId", "mlUserId", "usuarioId"]) {
    let e = null;
    const schema = JSON.parse(JSON.stringify(toolVendas.schema));
    schema.properties[proibida] = { type: "integer" };
    try { criarRegistro([[{ ...toolVendas, schema }]]); } catch (err) { e = err; }
    ok(`registro: recusa propriedade proibida ${proibida}`, e && /proibida/.test(e.message));
  }
  {
    let e = null;
    const schema = { ...toolVendas.schema, additionalProperties: true };
    try { criarRegistro([[{ ...toolVendas, schema }]]); } catch (err) { e = err; }
    ok("registro: exige additionalProperties:false", e && /additionalProperties/.test(e.message));
  }
  {
    let e = null;
    try { criarRegistro([[{ ...toolCarteira, schema: toolVendas.schema }]]); } catch (err) { e = err; }
    ok("registro: carteira não aceita cliente/contaId", e !== null);
  }
  {
    let e = null;
    try { criarRegistro([[{ ...toolVendas, escopo: "qualquer" }]]); } catch (err) { e = err; }
    ok("registro: escopo inválido", e !== null);
  }
  {
    const pasta = carregarDaPasta();
    ok("auto-descoberta da pasta carrega sem erro", Array.isArray(pasta.nomes()));
  }

  const reg = criarRegistro([[toolVendas, toolConta, toolCarteira, toolLenta, toolExplode, toolGrande]]);
  {
    const defs = reg.definicoesParaModelo();
    ok("definicoesParaModelo no formato Anthropic", defs.every((d) => d.name && d.description && d.input_schema));
  }

  // ── validação de args ──
  ok("validarArgs: extra rejeitado", validarArgs(toolVendas.schema, { cliente: "x", userId: 20 }).length > 0);
  ok("validarArgs: tipo errado", validarArgs(toolVendas.schema, { cliente: 1 }).length > 0);
  ok("validarArgs: faltando required", validarArgs(toolVendas.schema, {}).length > 0);
  ok("validarArgs: ok", validarArgs(toolVendas.schema, { cliente: "cli-1", limite: 5 }).length === 0);
  ok("validarArgs: maximum", validarArgs(toolVendas.schema, { cliente: "cli-1", limite: 31 }).length > 0);

  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  try {
    // ── sucesso: gestor A no próprio cliente ──
    {
      chamadas.length = 0; log.length = 0;
      const r = await reg.executar("teste_vendas", { cliente: "cli-1", limite: 3 }, { user: gestorA }, {});
      ok("gestorA cli-1 → ok", r.ok === true && r.saida.cliente === "cli-1" && r.saida.valor === 42);
      ok("gestorA cli-1 → conta única resolvida (índice 1)", r.saida.conta === 1);
      ok("tool recebe cliente autorizado", chamadas[0].cliente.id === 1 && chamadas[0].cliente.slug === "cli-1");
      ok("tool NÃO recebe args.cliente/contaId/contaNome crus", !("cliente" in chamadas[0].args) && !("contaId" in chamadas[0].args) && !("contaNome" in chamadas[0].args));
      ok("tool recebe args restantes", chamadas[0].args.limite === 3);
      ok("tool recebe o user do contexto", chamadas[0].user === gestorA);
    }
    {
      chamadas.length = 0;
      const r = await reg.executar("teste_vendas", { cliente: "1" }, { user: gestorA }, {});
      ok("cliente por id numérico também autoriza", r.ok === true && r.saida.cliente === "cli-1");
    }

    // ── negações ──
    await negado(reg, "teste_vendas", { cliente: "cli-2" }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "gestorA × cli-2");
    await negado(reg, "teste_vendas", { cliente: "cli-1" }, gestorB, "CLIENTE_FORA_DA_CARTEIRA", "gestorB × cli-1 (simetria)");
    {
      const r = await negado(reg, "teste_vendas", { cliente: "nao-existe" }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "cliente inexistente");
      ok("inexistente: mesma mensagem da fora-da-carteira", r.saida.mensagem === "Cliente não encontrado na sua carteira.");
      ok("inexistente: motivo real só no codigoLog", r.codigoLog === "CLIENTE_NAO_ENCONTRADO");
    }
    {
      const r = await negado(reg, "teste_vendas", { cliente: "cli-2" }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "fora da carteira (log)");
      ok("fora da carteira: codigoLog distinto", r.codigoLog === "CLIENTE_FORA_DA_CARTEIRA");
    }
    // gestor só por cliente_responsaveis (Painel libera, global nega) → interseção nega
    await negado(reg, "teste_vendas", { cliente: "cli-5" }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "interseção: só Painel libera");
    await negado(reg, "teste_vendas", { cliente: "cli-1" }, seller, "SEM_PERMISSAO", "seller");
    await negado(reg, "teste_vendas", { cliente: "cli-1" }, interno, "SEM_PERMISSAO", "papel interno");
    await negado(reg, "teste_vendas", { cliente: "cli-1" }, undefined, "SEM_PERMISSAO", "sem usuário");
    await negado(reg, "teste_vendas", { cliente: "cli-1" }, { id: "x", role: "admin" }, "SEM_PERMISSAO", "id inválido");

    // ── args adversariais ──
    await negado(reg, "teste_vendas", { cliente: "cli-2", userId: 20 }, gestorA, "ARGUMENTOS_INVALIDOS", "args.userId adversarial");
    await negado(reg, "teste_vendas", { cliente: "cli-2", clienteId: 2 }, gestorA, "ARGUMENTOS_INVALIDOS", "args.clienteId adversarial");
    {
      const r = await negado(reg, "teste_vendas", { cliente: "cli-1", usuario: { id: 99, role: "admin" } }, gestorA, "ARGUMENTOS_INVALIDOS", "args.usuario admin forjado");
      ok("detalhes não ecoam valores", !JSON.stringify(r.saida).includes("admin"));
    }
    await negado(reg, "tool_que_nao_existe", { cliente: "cli-1" }, gestorA, "TOOL_DESCONHECIDA", "tool desconhecida");

    // ── admin ──
    {
      chamadas.length = 0;
      const r1 = await reg.executar("teste_vendas", { cliente: "cli-1" }, { user: admin }, {});
      const r2 = await reg.executar("teste_vendas", { cliente: "cli-2" }, { user: admin }, {});
      ok("admin acessa cli-1 e cli-2", r1.ok && r2.ok && r1.saida.conta === 1 && r2.saida.conta === 1);
    }

    // ── contas ──
    {
      const r = await negado(reg, "teste_vendas", { cliente: "cli-3" }, gestorA, "CONTA_AMBIGUA", "2 contas meli sem contaId");
      ok("CONTA_AMBIGUA lista as contas (conta, nome, principal)", Array.isArray(r.saida.contas) && r.saida.contas.length === 2
        && r.saida.contas.every((c) => Object.keys(c).sort().join(",") === "conta,nome,principal"));
      ok("CONTA_AMBIGUA não vaza id/externalAccountId", !JSON.stringify(r.saida).includes("301")
        && !JSON.stringify(r.saida).includes("302") && !JSON.stringify(r.saida).toLowerCase().includes("external"));
      ok("CONTA_AMBIGUA usa índices 1 e 2", JSON.stringify(r.saida.contas.map((c) => c.conta)) === JSON.stringify([1, 2]));
    }
    {
      chamadas.length = 0;
      const r = await reg.executar("teste_vendas", { cliente: "cli-3", contaId: 2 }, { user: gestorA }, {});
      ok("contaId é o índice e resolve a ambiguidade", r.ok && r.saida.conta === 2);
      ok("índice 2 resolve a conta 302 no servidor", chamadas[0].conta.id === 302);
    }
    {
      const r = await negado(reg, "teste_vendas", { cliente: "cli-1", contaId: 2 }, gestorA, "CONTA_INATIVA", "índice 2 é a conta inativa 102");
      ok("CONTA_INATIVA traz índice e nome, sem id", r.saida.conta === 2 && r.saida.nome === "Loja Um antiga"
        && !JSON.stringify(r.saida).includes("102"));
    }
    await negado(reg, "teste_vendas", { cliente: "cli-1", contaId: 3 }, gestorA, "CONTA_NAO_ENCONTRADA", "índice fora da lista meli (shopee/outro cliente)");
    await negado(reg, "teste_vendas", { cliente: "cli-1", contaId: 999 }, gestorA, "CONTA_NAO_ENCONTRADA", "conta inexistente");
    // conta de cliente fora da carteira, via cliente autorizado: continua negado
    await negado(reg, "teste_vendas", { cliente: "cli-2", contaId: 1 }, gestorA, "CLIENTE_FORA_DA_CARTEIRA", "conta de cliente fora da carteira");
    {
      chamadas.length = 0;
      const r = await reg.executar("teste_vendas", { cliente: "cli-4" }, { user: gestorA }, {});
      ok("escopo cliente com 0 contas → conta null (legado)", r.ok && r.saida.conta === null);
    }
    await negado(reg, "teste_conta", { cliente: "cli-4" }, gestorA, "CLIENTE_SEM_CONTA_MELI", "conta_obrigatoria sem conta");

    // ── carteira ──
    {
      chamadas.length = 0;
      const r = await reg.executar("teste_carteira", {}, { user: gestorA }, {});
      ok("carteira gestorA = interseção (cli-1, cli-3, cli-4; sem cli-5)",
        r.ok && JSON.stringify([...r.saida.clientes].sort()) === JSON.stringify(["cli-1", "cli-3", "cli-4"]));
      const rb = await reg.executar("teste_carteira", {}, { user: gestorB }, {});
      ok("carteira gestorB = só cli-2", JSON.stringify(rb.saida.clientes) === JSON.stringify(["cli-2"]));
      const ra = await reg.executar("teste_carteira", {}, { user: admin }, {});
      ok("carteira admin = todos", ra.saida.clientes.length === 5);
    }
    await negado(reg, "teste_carteira", {}, seller, "SEM_PERMISSAO", "carteira seller");

    // ── prazo, erro e tamanho ──
    {
      const r = await reg.executar("teste_lenta", { cliente: "cli-1" }, { user: gestorA }, { prazoToolMs: 50 });
      ok("tool pendurada → PRAZO_EXCEDIDO", r.ok === false && r.saida.erro === "PRAZO_EXCEDIDO");
    }
    {
      const r = await reg.executar("teste_explode", { cliente: "cli-1" }, { user: gestorA }, {});
      ok("exceção na tool → FALHA_NA_FERRAMENTA", r.saida.erro === "FALHA_NA_FERRAMENTA");
      ok("exceção na tool → mensagem não vaza err.message", !JSON.stringify(r.saida).includes("segredo"));
    }
    {
      const r = await reg.executar("teste_grande", { cliente: "cli-1" }, { user: gestorA }, {});
      ok("saída grande → ≤ 8000 bytes e truncado", saida.bytesJson(r.saida) <= 8000 && r.saida.truncado === true);
    }

    // ── autorizacaoChat direto ──
    ok("podeUsarChat: membro", autz.podeUsarChat(gestorA));
    ok("podeUsarChat: interno não", !autz.podeUsarChat(interno));
    {
      let e = null;
      try { await autz.autorizarConta(gestorA, null, 101); } catch (err) { e = err; }
      ok("autorizarConta sem cliente autorizado → nega", e && e.codigo === "CLIENTE_FORA_DA_CARTEIRA");
    }
  } finally {
    pool.query = original;
  }

  console.log(`\nchatIaAutorizacao: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
