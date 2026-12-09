// server/services/chatIa/tools/index.js
//
// Registro + EXECUTOR das tools do Chat de IA. Núcleo compartilhado: só o
// orquestrador humano/IA da implementação altera este arquivo.
//
// Cada módulo desta pasta (exceto index.js) exporta um ARRAY de definições:
//   {
//     nome: "vendas_resumo",            // ^[a-z][a-z0-9_]{2,63}$, único no registro
//     descricao: "...",                 // texto para o modelo (PT-BR)
//     schema: { type:"object", additionalProperties:false, properties:{...}, required:[...] },
//     escopo: "cliente" | "conta_obrigatoria" | "carteira",
//     executar: async ({ args, cliente, conta, carteira, user }, deps) => objetoPequeno,
//   }
//
// Garantias do executor (ordem):
//   1. tool existe;
//   2. args validados contra o schema (propriedade extra = rejeição);
//   3. gate de papel (admin|user|membro) com ctx.user (= req.user);
//   4. escopo "cliente"/"conta_obrigatoria": autoriza `args.cliente` e decide a
//      conta (`args.contaId` = ÍNDICE 1..N ou única conta meli ativa; 2+ → CONTA_AMBIGUA) ANTES
//      de chamar a tool; escopo "carteira": entrega a carteira já filtrada;
//   5. a tool recebe `args` SEM `cliente`/`contaId`/`contaNome` (só o objeto autorizado);
//   6. prazo por chamada (30 s) e saída limitada a 8 KB (`limitar`).
// Nenhum schema pode declarar userId/clienteId/mlUserId e afins: o registro
// recusa a definição na carga.

const fs = require("fs");
const path = require("path");
const pool = require("../../../config/database");
const { comPrazo } = require("../../../utils/comPrazo");
const { limitar, MAX_BYTES_PADRAO } = require("../saida");
const {
  ErroChat,
  assertPodeUsarChat,
  clientesGlobaisAtivo,
  autorizarCliente,
  resolverConta,
  listarCarteira,
} = require("../autorizacaoChat");

const ESCOPOS = new Set(["cliente", "conta_obrigatoria", "carteira"]);
const NOME_VALIDO = /^[a-z][a-z0-9_]{2,63}$/;
// Propriedades que identificam usuário/cliente interno/conta ML: proibidas em
// qualquer nível do schema. O cliente vem por `cliente` (slug) e a conta por `contaId`
// (índice público 1..N — nunca o id do banco).
const PROPRIEDADES_PROIBIDAS = new Set([
  "user", "users", "userid", "user_id", "usuario", "usuarioid", "usuario_id",
  "clienteid", "cliente_id", "clientecontaid", "cliente_conta_id",
  "mluserid", "ml_user_id", "sellerid", "seller_id", "token", "accesstoken",
]);
const TIPOS_SUPORTADOS = new Set(["object", "string", "integer", "number", "boolean", "array"]);
const PRAZO_TOOL_MS = 30000;

function erroDefinicao(nome, msg) {
  return new Error(`[chatIa/tools] definição inválida${nome ? ` (${nome})` : ""}: ${msg}`);
}

// ── Validação do SCHEMA na carga ─────────────────────────────────────────────
function validarNoSchema(no, caminho, nomeTool) {
  if (!no || typeof no !== "object") throw erroDefinicao(nomeTool, `${caminho} não é objeto`);
  const tipo = no.type;
  if (!TIPOS_SUPORTADOS.has(tipo)) throw erroDefinicao(nomeTool, `${caminho}.type "${tipo}" não suportado`);
  if (tipo === "object") {
    if (no.additionalProperties !== false) {
      throw erroDefinicao(nomeTool, `${caminho} precisa de additionalProperties:false`);
    }
    const props = no.properties || {};
    for (const [chave, sub] of Object.entries(props)) {
      if (PROPRIEDADES_PROIBIDAS.has(chave.toLowerCase())) {
        throw erroDefinicao(nomeTool, `propriedade proibida "${chave}" em ${caminho}`);
      }
      validarNoSchema(sub, `${caminho}.${chave}`, nomeTool);
    }
    for (const req of no.required || []) {
      if (!Object.prototype.hasOwnProperty.call(props, req)) {
        throw erroDefinicao(nomeTool, `required "${req}" não existe em ${caminho}.properties`);
      }
    }
  }
  if (tipo === "array") {
    if (!no.items) throw erroDefinicao(nomeTool, `${caminho} (array) precisa de items`);
    if (!Number.isInteger(no.maxItems)) throw erroDefinicao(nomeTool, `${caminho} (array) precisa de maxItems`);
    validarNoSchema(no.items, `${caminho}[]`, nomeTool);
  }
}

function validarDefinicao(def) {
  const nome = def && def.nome;
  if (!def || typeof def !== "object") throw erroDefinicao(null, "não é objeto");
  if (!NOME_VALIDO.test(String(nome || ""))) throw erroDefinicao(nome, "nome inválido");
  if (typeof def.descricao !== "string" || def.descricao.trim().length < 10) {
    throw erroDefinicao(nome, "descricao ausente ou curta demais");
  }
  if (!ESCOPOS.has(def.escopo)) throw erroDefinicao(nome, `escopo "${def.escopo}" inválido`);
  if (typeof def.executar !== "function") throw erroDefinicao(nome, "executar não é função");
  validarNoSchema(def.schema, "schema", nome);
  const props = def.schema.properties || {};
  if (def.escopo === "carteira") {
    if (props.cliente || props.contaId) throw erroDefinicao(nome, "escopo carteira não recebe cliente/contaId");
  } else {
    if (!props.cliente || props.cliente.type !== "string") {
      throw erroDefinicao(nome, "escopo por cliente exige a propriedade cliente (string)");
    }
    if (!(def.schema.required || []).includes("cliente")) throw erroDefinicao(nome, "cliente precisa ser required");
    if (!props.contaId || props.contaId.type !== "integer") {
      throw erroDefinicao(nome, "escopo por cliente exige a propriedade contaId (integer, opcional)");
    }
  }
  return def;
}

// ── Validação dos ARGS em tempo de execução ─────────────────────────────────
// Subconjunto de JSON Schema: type, properties, required, additionalProperties
// (sempre false), enum, minimum/maximum, minLength/maxLength, pattern, items,
// maxItems/minItems. As mensagens NÃO ecoam valores (o modelo pode ter posto
// dado sensível ali).
function validarValor(schema, valor, caminho, erros) {
  const tipo = schema.type;
  const tipoOk = {
    object: () => valor !== null && typeof valor === "object" && !Array.isArray(valor),
    string: () => typeof valor === "string",
    integer: () => typeof valor === "number" && Number.isInteger(valor),
    number: () => typeof valor === "number" && Number.isFinite(valor),
    boolean: () => typeof valor === "boolean",
    array: () => Array.isArray(valor),
  }[tipo];
  if (!tipoOk || !tipoOk()) {
    erros.push(`${caminho}: esperado ${tipo}`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(valor)) {
    erros.push(`${caminho}: valor fora da lista permitida (${schema.enum.join(", ")})`);
  }
  if (tipo === "string") {
    if (Number.isInteger(schema.minLength) && valor.length < schema.minLength) erros.push(`${caminho}: curto demais`);
    if (Number.isInteger(schema.maxLength) && valor.length > schema.maxLength) erros.push(`${caminho}: longo demais`);
    if (schema.pattern && !new RegExp(schema.pattern).test(valor)) erros.push(`${caminho}: formato inválido`);
  }
  if (tipo === "integer" || tipo === "number") {
    if (typeof schema.minimum === "number" && valor < schema.minimum) erros.push(`${caminho}: menor que ${schema.minimum}`);
    if (typeof schema.maximum === "number" && valor > schema.maximum) erros.push(`${caminho}: maior que ${schema.maximum}`);
  }
  if (tipo === "array") {
    if (Number.isInteger(schema.maxItems) && valor.length > schema.maxItems) erros.push(`${caminho}: itens demais`);
    if (Number.isInteger(schema.minItems) && valor.length < schema.minItems) erros.push(`${caminho}: itens de menos`);
    valor.forEach((item, i) => validarValor(schema.items, item, `${caminho}[${i}]`, erros));
  }
  if (tipo === "object") {
    const props = schema.properties || {};
    for (const chave of Object.keys(valor)) {
      if (!Object.prototype.hasOwnProperty.call(props, chave)) {
        erros.push(`${caminho ? `${caminho}.` : ""}${String(chave).slice(0, 40)}: propriedade não permitida`);
      }
    }
    for (const req of schema.required || []) {
      if (valor[req] === undefined || valor[req] === null) erros.push(`${caminho ? `${caminho}.` : ""}${req}: obrigatório`);
    }
    for (const [chave, sub] of Object.entries(props)) {
      if (valor[chave] === undefined || valor[chave] === null) continue;
      validarValor(sub, valor[chave], `${caminho ? `${caminho}.` : ""}${chave}`, erros);
    }
  }
}

function validarArgs(schema, args) {
  const erros = [];
  const valor = args === undefined || args === null ? {} : args;
  validarValor(schema, valor, "", erros);
  return erros.map((e) => e.replace(/^: /, "args: "));
}

// ── Registro ─────────────────────────────────────────────────────────────────
function criarRegistro(listasDeDefinicoes = []) {
  const porNome = new Map();
  for (const lista of listasDeDefinicoes) {
    if (!Array.isArray(lista)) throw erroDefinicao(null, "módulo de tools precisa exportar um array");
    for (const def of lista) {
      validarDefinicao(def);
      if (porNome.has(def.nome)) {
        throw new Error(`[chatIa/tools] nome de tool duplicado: ${def.nome}`);
      }
      porNome.set(def.nome, Object.freeze({ ...def }));
    }
  }

  function definicoesParaModelo() {
    return [...porNome.values()].map((d) => ({
      name: d.nome,
      description: d.descricao,
      input_schema: d.schema,
    }));
  }

  function nomes() {
    return [...porNome.keys()];
  }

  /**
   * Executa uma tool para o usuário do contexto.
   * @param {string} nome
   * @param {object} argsBrutos  args vindos do modelo (não confiáveis)
   * @param {{user:object}} ctx  ctx.user = req.user (fonte única de identidade)
   * @param {object} deps        { db, prazoToolMs, maxBytes, ... } repassado à tool
   * @returns {Promise<{ok:boolean, nome:string, saida:object, codigo:string|null, codigoLog:string|null, duracaoMs:number}>}
   */
  async function executar(nome, argsBrutos, ctx = {}, deps = {}) {
    const inicio = Date.now();
    const db = deps.db || pool;
    const fim = (saida, codigoLog = null) => {
      const ok = !(saida && typeof saida === "object" && saida.erro);
      const final = limitar(saida, { maxBytes: deps.maxBytes || MAX_BYTES_PADRAO });
      return {
        ok,
        nome: String(nome || "").slice(0, 64),
        saida: final,
        codigo: ok ? null : String(saida.erro),
        codigoLog: ok ? null : (codigoLog || String(saida.erro)),
        duracaoMs: Date.now() - inicio,
      };
    };

    const def = porNome.get(nome);
    if (!def) return fim({ erro: "TOOL_DESCONHECIDA", mensagem: "Ferramenta inexistente." });

    const errosArgs = validarArgs(def.schema, argsBrutos);
    if (errosArgs.length) {
      return fim({ erro: "ARGUMENTOS_INVALIDOS", mensagem: "Argumentos inválidos para a ferramenta.", detalhes: errosArgs.slice(0, 10) });
    }
    const args = { ...(argsBrutos || {}) };
    const user = ctx.user;

    try {
      assertPodeUsarChat(user);
      const entrada = { user, cliente: null, conta: null, carteira: null };
      if (def.escopo === "carteira") {
        entrada.carteira = await listarCarteira(user, db);
      } else {
        entrada.cliente = await autorizarCliente(user, args.cliente, db);
        entrada.conta = await resolverConta(
          user, entrada.cliente, args.contaId,
          { contaNome: args.contaNome, obrigatoria: def.escopo === "conta_obrigatoria" }, db
        );
      }
      delete args.cliente;
      delete args.contaId;
      delete args.contaNome;
      entrada.args = Object.freeze(args);

      const resultado = await comPrazo(
        Promise.resolve().then(() => def.executar(entrada, { ...deps, db })),
        deps.prazoToolMs || PRAZO_TOOL_MS,
        { code: "PRAZO_TOOL_EXCEDIDO" }
      );
      if (resultado === null || resultado === undefined || typeof resultado !== "object") {
        return fim({ erro: "FALHA_NA_FERRAMENTA", mensagem: "A ferramenta não devolveu dados." }, "SAIDA_VAZIA");
      }
      return fim(resultado);
    } catch (err) {
      if (err instanceof ErroChat) return fim(err.paraModelo(), err.codigoLog);
      if (err && (err.code === "PRAZO_TOOL_EXCEDIDO" || err.code === "PRAZO_EXCEDIDO" || err.name === "PrazoExcedidoError")) {
        return fim({ erro: "PRAZO_EXCEDIDO", mensagem: "A consulta demorou demais. Tente de novo em instantes." }, err.code);
      }
      // Erro de autorização vindo de dentro da tool: mesma regra de não vazar.
      const status = Number(err?.statusCode);
      if (status === 403 || status === 404) {
        const mensagem = clientesGlobaisAtivo()
          ? "Cliente não encontrado."
          : "Cliente não encontrado na sua carteira.";
        return fim({ erro: "CLIENTE_FORA_DA_CARTEIRA", mensagem }, err.code || `HTTP_${status}`);
      }
      if (err && err.code === "MULTIPLE_MARKETPLACE_ACCOUNTS") {
        return fim({ erro: "CONTA_AMBIGUA", mensagem: "O cliente tem mais de uma conta do Mercado Livre. Pergunte ao usuário qual conta usar." }, err.code);
      }
      // Mensagem genérica: err.message pode conter dado; vai só o código ao log.
      return fim(
        { erro: "FALHA_NA_FERRAMENTA", mensagem: "Não foi possível obter esse dado agora." },
        String(err?.code || err?.name || "ERRO").slice(0, 60)
      );
    }
  }

  return { definicoesParaModelo, nomes, executar, obter: (n) => porNome.get(n) || null };
}

// Auto-descoberta: todo .js desta pasta, exceto index.js, em ordem alfabética.
function carregarDaPasta(diretorio = __dirname) {
  const arquivos = fs.readdirSync(diretorio)
    .filter((f) => f.endsWith(".js") && f !== "index.js" && !f.endsWith(".test.js"))
    .sort();
  const listas = arquivos.map((f) => {
    const mod = require(path.join(diretorio, f));
    if (!Array.isArray(mod)) throw erroDefinicao(f, "o módulo precisa exportar um array de definições");
    return mod;
  });
  return criarRegistro(listas);
}

let registroPadrao = null;
function obterRegistro() {
  if (!registroPadrao) registroPadrao = carregarDaPasta();
  return registroPadrao;
}

module.exports = {
  criarRegistro,
  carregarDaPasta,
  obterRegistro,
  validarDefinicao,
  validarArgs,
  PROPRIEDADES_PROIBIDAS,
  PRAZO_TOOL_MS,
};
