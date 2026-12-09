// server/tests/chatIaClientesGlobais.test.js
//
// Flag CHAT_IA_CLIENTES_GLOBAIS (default DESLIGADA):
//   - ligada: qualquer usuário do gate do chat (admin|user|membro com id > 0)
//     consulta QUALQUER cliente válido e ativo da base, sem pasar por
//     carteira global/Painel/Squads;
//   - cliente inexistente/inativo/nome ambíguo continua negado com o MESMO
//     código e a MESMA mensagem (sem adivinhar nome);
//   - listarCarteira devolve todos os clientes ativos, no mesmo formato;
//   - papéis fora do gate continuam negados ANTES de qualquer query;
//   - contas (índice estável, CONTA_INATIVA, CONTA_NAO_ENCONTRADA) idênticas,
//     sem id interno/external_account_id no que vai ao modelo;
//   - desligada (ausente/""/false/0): negativas antigas e interseção intactas.
//
// Sem Postgres: pool.query casa os marcadores SQL conhecidos e registra tudo.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

const autz = require("../services/chatIa/autorizacaoChat");
const {
  ErroChat,
  clientesGlobaisAtivo,
  autorizarCliente,
  autorizarConta,
  resolverConta,
  listarCarteira,
  contaParaModelo,
} = autz;
const { criarRegistro } = require("../services/chatIa/tools");
const { montarPromptSistema } = require("../services/chatIa/promptSistema");
const toolsCarteira = require("../services/chatIa/tools/carteira");

// ── Mundo ──────────────────────────────────────────────────────────────────
// Clientes 1..4 têm Squad (1/3/4 no 100; 2 no 200); 5 só é gestor no Painel
// (cliente_responsaveis); 6 é INATIVO. Nenhum cliente tem nome/slug único
// suficiente para busca parcial: "Cliente" casa todos e NÃO deve resolver.
const CLIENTES = {
  1: { id: 1, slug: "cli-1", nome: "Cliente Um", ativo: true },
  2: { id: 2, slug: "cli-2", nome: "Cliente Dois", ativo: true },
  3: { id: 3, slug: "cli-3", nome: "Cliente Tres", ativo: true },
  4: { id: 4, slug: "cli-4", nome: "Cliente Quatro", ativo: true },
  5: { id: 5, slug: "cli-5", nome: "Cliente Cinco", ativo: true },
  6: { id: 6, slug: "cli-6", nome: "Cliente Inativo", ativo: false },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200, 3: 100, 4: 100 };
const MEMBROS = { 10: [100], 20: [200] };
const GESTOR_RESP = { 10: [5] };
const CONTAS = {
  101: { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja Um", external_account_id: "555", is_primary: true },
  102: { id: 102, cliente_id: 1, marketplace: "meli", ativo: false, nome: "Loja Um antiga", external_account_id: "556", is_primary: false },
  103: { id: 103, cliente_id: 1, marketplace: "shopee", ativo: true, nome: "Shopee Um", external_account_id: "s1", is_primary: false },
  201: { id: 201, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Loja Dois", external_account_id: "777", is_primary: true },
};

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
  if (q.includes("chatIa:CLIENTES_GLOBAIS")) {
    return {
      rows: Object.values(CLIENTES).filter((c) => c.ativo)
        .map(({ id, slug, nome }) => ({ id, slug, nome })),
    };
  }
  if (q.includes("authz:CAN_ACCESS_ADMIN")) return { rows: CLIENTES[Number(params[0])] ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) return { rows: acessaSquad(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_SELLER")) return { rows: [] };
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) {
    const u = Number(params[0]); const c = Number(params[1]);
    return { rows: acessaSquad(u, c) || (GESTOR_RESP[u] || []).includes(c) ? [{ x: 1 }] : [] };
  }
  if (q.includes("authz:PORTFOLIO_ADMIN_ALL") || q.includes("painelAcesso:ADMIN_TODOS")) {
    return { rows: Object.values(CLIENTES).filter((c) => c.ativo) };
  }
  if (q.includes("authz:PORTFOLIO_INTERNAL_BY_SQUAD") || q.includes("painelAcesso:CLIENTES_DOS_SQUADS")) {
    const u = Number(params[0]);
    return { rows: Object.values(CLIENTES).filter((c) => c.ativo && acessaSquad(u, c.id)) };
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
  if (q.includes("dados:")) return { rows: [{ valor: 42 }] };
  return { rows: [] };
}

const MARCADORES_CARTEIRA_PAINEL = ["authz:CAN_ACCESS", "authz:PORTFOLIO", "painelAcesso:"];
function chamouCarteiraOuPainel() {
  return log.some((e) => MARCADORES_CARTEIRA_PAINEL.some((m) => e.q.includes(m)));
}
function queriesDeResolucao() {
  return log.filter((e) => e.q.includes("authz:RESOLVE_CLIENTE_"));
}

const admin = { id: 99, role: "admin" };
const membro = { id: 10, role: "membro" };
const user = { id: 20, role: "user" };
const seller = { id: 88, role: "seller" };
const interno = { id: 77, role: "interno" };
const reviewer = { id: 66, role: "shopee_reviewer" };
const desconhecido = { id: 55, role: "financeiro" };
const semId = { role: "user" };

const FLAG = "CHAT_IA_CLIENTES_GLOBAIS";
async function comFlag(valor, fn) {
  const antes = process.env[FLAG];
  if (valor === undefined) delete process.env[FLAG];
  else process.env[FLAG] = valor;
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env[FLAG];
    else process.env[FLAG] = antes;
  }
}

async function capturar(fn) {
  try { await fn(); return null; } catch (err) { return err; }
}
function negou(err, codigo, codigoLog = null) {
  return err instanceof ErroChat
    && err.codigo === codigo
    && (codigoLog === null || err.codigoLog === codigoLog);
}
function semIdsInternos(valor) {
  const texto = JSON.stringify(valor === undefined ? null : valor);
  return !["101", "102", "201"].some((id) => texto.includes(id))
    && !/555|556|777|external(AccountId|_account_id)|"cliente_id"/.test(texto);
}

// ── Tools falsas para o executor real ───────────────────────────────────────
const schemaPorCliente = {
  type: "object",
  additionalProperties: false,
  properties: {
    cliente: { type: "string", minLength: 1, maxLength: 80 },
    contaId: { type: "integer", minimum: 1 },
    contaNome: { type: "string", minLength: 1, maxLength: 120 },
  },
  required: ["cliente"],
};
const contasVistasPelaTool = [];
const toolConta = {
  nome: "teste_global_conta",
  descricao: "Tool de teste do acesso global: devolve só dados públicos da conta.",
  escopo: "conta_obrigatoria",
  schema: schemaPorCliente,
  async executar(entrada) {
    contasVistasPelaTool.push(entrada.conta);
    return {
      cliente: entrada.cliente.slug,
      nome: entrada.cliente.nome,
      conta: contaParaModelo(entrada.conta),
    };
  },
};
const toolForbidden = {
  nome: "teste_global_erro",
  descricao: "Tool de teste que simula erro de autorização vindo da execução.",
  escopo: "cliente",
  schema: schemaPorCliente,
  async executar() {
    const e = new Error("Cliente fora da sua carteira.");
    e.statusCode = 403;
    e.code = "CLIENTE_FORA_DA_CARTEIRA";
    throw e;
  },
};

async function run() {
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  const registro = criarRegistro([[toolConta, toolForbidden]]);

  try {
    // ── Leitura da flag em tempo de chamada ──────────────────────────────
    ok("flag: função clientesGlobaisAtivo exportada", typeof clientesGlobaisAtivo === "function");
    for (const valor of ["1", "true", "TRUE", "on", " On "]) {
      ok(`flag "${valor}" liga`, clientesGlobaisAtivo({ [FLAG]: valor }) === true);
    }
    for (const valor of [undefined, "", "0", "false", "off", "no", "yes", "qualquer"]) {
      ok(`flag ${JSON.stringify(valor)} desliga (default off)`, clientesGlobaisAtivo({ [FLAG]: valor }) === false);
    }

    // ── Flag LIGADA: admin/user/membro consultam cliente fora do escopo ──
    await comFlag("true", async () => {
      for (const [u, ref, label] of [
        [admin, "cli-2", "admin × cli-2"],
        [user, "cli-1", "user × cli-1"],
        [membro, "cli-2", "membro × cli-2"],
        [membro, "cli-5", "membro × cli-5 (só Painel no modo antigo)"],
      ]) {
        log.length = 0;
        const r = await autorizarCliente(u, ref);
        ok(`ligada: ${label} → autorizado`, r && r.slug === ref && r.ativo === true);
        ok(`ligada: ${label} → nenhuma query de carteira/Painel/Squads`, !chamouCarteiraOuPainel());
        ok(`ligada: ${label} → só resolveu o cliente canonicamente`, queriesDeResolucao().length === 1 && log.length === 1);
      }
    });

    // ── Flag LIGADA: listarCarteira = todos os ativos, ordenados pt-BR ───
    await comFlag("true", async () => {
      log.length = 0;
      const lista = await listarCarteira(membro);
      ok("ligada: listarCarteira usa a consulta global marcada", log.some((e) => e.q.includes("chatIa:CLIENTES_GLOBAIS")));
      ok("ligada: listarCarteira não passa por carteira/Painel", !chamouCarteiraOuPainel());
      ok("ligada: listarCarteira = todos os ativos ordenados pt-BR",
        JSON.stringify(lista.map((c) => c.slug)) === JSON.stringify(["cli-5", "cli-2", "cli-4", "cli-3", "cli-1"]));
      ok("ligada: listarCarteira no formato {id,slug,nome}",
        lista.every((c) => JSON.stringify(Object.keys(c).sort()) === JSON.stringify(["id", "nome", "slug"])));
      ok("ligada: listarCarteira exclui inativo", !lista.some((c) => c.slug === "cli-6"));
      ok("ligada: listarCarteira não vaza id de conta/external", semIdsInternos(lista));

      log.length = 0;
      let coerente = true;
      for (const c of lista) {
        try {
          const porSlug = await autorizarCliente(membro, c.slug);
          const porId = await autorizarCliente(membro, String(c.id));
          if (porSlug.id !== c.id || porId.slug !== c.slug) coerente = false;
        } catch { coerente = false; }
      }
      ok("ligada: listarCarteira coerente com autorizarCliente (slug e id)", coerente);
    });

    // ── Flag LIGADA: slug/id, inexistente, inativo e nome ambíguo ────────
    await comFlag("true", async () => {
      for (const ref of ["cli-1", "1", 1, " 1 "]) {
        const r = await autorizarCliente(membro, ref);
        ok(`ligada: ref ${JSON.stringify(ref)} resolve cli-1`, r.id === 1 && r.slug === "cli-1");
      }
      const inexistente = await capturar(() => autorizarCliente(membro, "nao-existe"));
      const inativo = await capturar(() => autorizarCliente(membro, "cli-6"));
      const inativoPorId = await capturar(() => autorizarCliente(membro, "6"));
      ok("ligada: inexistente → CLIENTE_FORA_DA_CARTEIRA (log CLIENTE_NAO_ENCONTRADO)",
        negou(inexistente, "CLIENTE_FORA_DA_CARTEIRA", "CLIENTE_NAO_ENCONTRADO"));
      ok("ligada: inativo → CLIENTE_FORA_DA_CARTEIRA (log CLIENTE_INATIVO)",
        negou(inativo, "CLIENTE_FORA_DA_CARTEIRA", "CLIENTE_INATIVO")
        && negou(inativoPorId, "CLIENTE_FORA_DA_CARTEIRA", "CLIENTE_INATIVO"));
      ok("ligada: inexistente e inativo têm a MESMA mensagem",
        inexistente.paraModelo().mensagem === inativo.paraModelo().mensagem);
      ok("ligada: mensagem nova sem falar em carteira",
        inexistente.paraModelo().mensagem === "Cliente não encontrado.");
      ok("ligada: erro não vaza id/nome interno", semIdsInternos(inexistente.paraModelo()));

      log.length = 0;
      const ambiguo = await capturar(() => autorizarCliente(membro, "Cliente"));
      ok("ligada: nome parcial/ambíguo NÃO resolve por adivinhação",
        negou(ambiguo, "CLIENTE_FORA_DA_CARTEIRA", "CLIENTE_NAO_ENCONTRADO"));
      ok("ligada: ambiguidade só consultou o slug exato", queriesDeResolucao().length === 1
        && queriesDeResolucao()[0].params[0] === "cliente" && log.length === 1);

      log.length = 0;
      const vazio = await capturar(() => autorizarCliente(membro, "   "));
      ok("ligada: ref vazio → CLIENTE_FORA_DA_CARTEIRA sem query",
        negou(vazio, "CLIENTE_FORA_DA_CARTEIRA", "CLIENTE_VAZIO") && log.length === 0);
    });

    // ── Flag LIGADA: papéis negados = SEM_PERMISSAO e ZERO queries ───────
    await comFlag("true", async () => {
      for (const [u, label] of [
        [seller, "seller"], [interno, "interno"], [reviewer, "shopee_reviewer"],
        [desconhecido, "desconhecido"], [semId, "user sem id"], [undefined, "sem usuário"],
        [{ id: "x", role: "admin" }, "id inválido"],
      ]) {
        log.length = 0;
        const a = await capturar(() => autorizarCliente(u, "cli-1"));
        ok(`ligada: ${label} em autorizarCliente → SEM_PERMISSAO`, negou(a, "SEM_PERMISSAO"));
        ok(`ligada: ${label} em autorizarCliente → zero queries`, log.length === 0);
        log.length = 0;
        const b = await capturar(() => listarCarteira(u));
        ok(`ligada: ${label} em listarCarteira → SEM_PERMISSAO`, negou(b, "SEM_PERMISSAO"));
        ok(`ligada: ${label} em listarCarteira → zero queries`, log.length === 0);
        log.length = 0;
        const c = await capturar(() => autorizarConta(u, { id: 1 }, 1));
        ok(`ligada: ${label} em autorizarConta → SEM_PERMISSAO`, negou(c, "SEM_PERMISSAO"));
        ok(`ligada: ${label} em autorizarConta → zero queries`, log.length === 0);
        log.length = 0;
        const r = await registro.executar("teste_global_conta", { cliente: "cli-1", contaId: 1 }, { user: u }, {});
        ok(`ligada: ${label} no executor → SEM_PERMISSAO`, r.ok === false && r.saida.erro === "SEM_PERMISSAO");
        ok(`ligada: ${label} no executor → zero queries`, log.length === 0);
      }
    });

    // ── Flag LIGADA: contas idênticas (outro cliente/inativa) ────────────
    await comFlag("true", async () => {
      log.length = 0;
      const cliente = await autorizarCliente(membro, "cli-1");
      const inativa = await capturar(() => autorizarConta(membro, cliente, 2, "Loja Um antiga"));
      ok("ligada: índice de conta inativa → CONTA_INATIVA", negou(inativa, "CONTA_INATIVA", "CONTA_INATIVA"));
      ok("ligada: CONTA_INATIVA traz índice/nome, sem id/external",
        inativa.paraModelo().conta === 2 && inativa.paraModelo().nome === "Loja Um antiga"
        && semIdsInternos(inativa.paraModelo()));

      const deOutroCliente = await capturar(() => autorizarConta(membro, cliente, 201, "Loja Dois"));
      ok("ligada: índice de conta de outro cliente → CONTA_NAO_ENCONTRADA",
        negou(deOutroCliente, "CONTA_NAO_ENCONTRADA", "CONTA_INDICE_INEXISTENTE"));
      ok("ligada: CONTA_NAO_ENCONTRADA não vaza id/external", semIdsInternos(deOutroCliente.paraModelo()));

      const unica = await resolverConta(membro, cliente, undefined, { obrigatoria: true });
      ok("ligada: conta única ativa resolvida sem ambiguidade", unica && unica.indice === 1 && unica.nome === "Loja Um");
      ok("ligada: contaParaModelo sem id interno/external", semIdsInternos(contaParaModelo(unica)));

      contasVistasPelaTool.length = 0;
      log.length = 0;
      const r = await registro.executar(
        "teste_global_conta",
        { cliente: "cli-1", contaId: 1, contaNome: "Loja Um" },
        { user }, {}
      );
      ok("ligada: executor resolve cliente fora da carteira do user", r.ok === true && r.saida.cliente === "cli-1");
      ok("ligada: tool recebe a conta autorizada", contasVistasPelaTool.length === 1 && contasVistasPelaTool[0].id === 101);
      ok("ligada: resultado da tool não leva id de conta/external", semIdsInternos(r.saida)
        && JSON.stringify(r.saida.conta) === JSON.stringify({ indice: 1, nome: "Loja Um" }));
    });

    // ── Flag LIGADA: prompt/descrição verdadeiros nos dois modos ─────────
    await comFlag("true", async () => {
      const prompt = montarPromptSistema({ hoje: "2026-12-09" });
      ok("ligada: prompt fala em todos os clientes ativos", /todos os clientes ativos/.test(prompt));
      ok("ligada: prompt não diz que o cliente tem que estar na carteira", !/na carteira do usuário/.test(prompt));
      ok("ligada: registro do executor segue válido", JSON.stringify(registro.nomes().sort()) === JSON.stringify(["teste_global_conta", "teste_global_erro"]));
    });
    {
      const defs = criarRegistro([toolsCarteira]).definicoesParaModelo();
      const desc = defs.find((d) => d.name === "carteira_resumo").description;
      ok("descrição de carteira_resumo não diz 'sua carteira'", !/sua carteira/i.test(desc));
      ok("descrição de carteira_resumo fala em clientes que você pode consultar", /clientes que você pode consultar/i.test(desc));
    }

    // ── Flag LIGADA: fallback do executor usa a mensagem nova ────────────
    await comFlag("true", async () => {
      log.length = 0;
      const r = await registro.executar("teste_global_erro", { cliente: "cli-2" }, { user: membro }, {});
      ok("ligada: erro de autorização vindo da tool → mensagem nova",
        r.ok === false && r.saida.erro === "CLIENTE_FORA_DA_CARTEIRA"
        && r.saida.mensagem === "Cliente não encontrado.");
    });

    // ── Flag DESLIGADA: interseção e negativas antigas ───────────────────
    for (const valor of [undefined, "", "false", "0"]) {
      const rotulo = valor === undefined ? "ausente" : JSON.stringify(valor);
      await comFlag(valor, async () => {
        ok(`off(${rotulo}): flag desligada`, clientesGlobaisAtivo() === false);

        const foraCarteira = await capturar(() => autorizarCliente(membro, "cli-2"));
        ok(`off(${rotulo}): fora da carteira → CLIENTE_FORA_DA_CARTEIRA`,
          negou(foraCarteira, "CLIENTE_FORA_DA_CARTEIRA", "CLIENTE_FORA_DA_CARTEIRA"));
        ok(`off(${rotulo}): mensagem antiga preservada`,
          foraCarteira.paraModelo().mensagem === "Cliente não encontrado na sua carteira.");

        const soPainel = await capturar(() => autorizarCliente(membro, "cli-5"));
        ok(`off(${rotulo}): só Painel libera → interseção nega`,
          negou(soPainel, "CLIENTE_FORA_DA_CARTEIRA")
          && soPainel.paraModelo().mensagem === "Cliente não encontrado na sua carteira.");

        const inexistente = await capturar(() => autorizarCliente(membro, "nao-existe"));
        ok(`off(${rotulo}): inexistente → mensagem antiga`,
          negou(inexistente, "CLIENTE_FORA_DA_CARTEIRA", "CLIENTE_NAO_ENCONTRADO")
          && inexistente.paraModelo().mensagem === "Cliente não encontrado na sua carteira.");

        log.length = 0;
        const lista = await listarCarteira(membro);
        ok(`off(${rotulo}): listarCarteira = interseção da carteira`,
          JSON.stringify(lista.map((c) => c.slug)) === JSON.stringify(["cli-4", "cli-3", "cli-1"]));
        ok(`off(${rotulo}): listarCarteira não usa a consulta global`,
          !log.some((e) => e.q.includes("chatIa:CLIENTES_GLOBAIS")));
        ok(`off(${rotulo}): listarCarteira passa por carteira/Painel`, chamouCarteiraOuPainel());
      });
    }
  } finally {
    pool.query = original;
  }

  console.log(`\nchatIaClientesGlobais: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
