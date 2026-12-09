// server/services/chatIa/autorizacaoChat.js
//
// Autorização do Chat de IA. Toda tool passa por aqui ANTES de ler qualquer
// dado; o usuário vem SEMPRE de `req.user` (nunca do prompt nem dos args).
//
// Regras (PLANO-CHAT-IA §5, aprovadas em 03/12/2026):
//   - Gate de papel = o mesmo de requireAutomacoesAccess: admin | user | membro.
//     `interno`, `seller`, `shopee_reviewer` e desconhecidos ficam fora.
//   - Cliente = INTERSEÇÃO da carteira global (assertClienteNaCarteira) com o
//     escopo do Painel de Contas (assertClienteNoPainel). O chat nunca libera
//     algo que uma rota existente negaria.
//   - Carteira (listagem) = resolverEscopoPainel ∩ resolvePortfolioClientes.
//   - EXCEÇÃO opt-in: com CHAT_IA_CLIENTES_GLOBAIS ligada (1/true/on), o gate
//     de papel continua o mesmo, mas qualquer usuário aceito consulta qualquer
//     cliente ATIVO da base (lookup canônico por id/slug, sem adivinhar nome) e
//     a listagem devolve todos os ativos. A flag é lida a cada chamada; ausente
//     ou falsa = política antiga de carteira ∩ Painel, sem mudança de fluxo.
//   - Conta = pertence ao cliente, ativa, marketplace meli. O modelo NUNCA vê
//     o id do banco: ele recebe o ÍNDICE ESTÁVEL (1, 2, 3…) — a posição do
//     cliente_contas.id em ordem ASCENTE entre TODAS as contas meli do
//     cliente (ativas e inativas). Criar conta acrescenta no fim; renomear,
//     desativar ou trocar a principal não renumera. CONTA_AMBIGUA e o contexto
//     da tela listam só as ativas, com os índices estáveis (pode haver
//     buracos: 1, 3). O servidor resolve índice→conta depois de autorizar o
//     cliente e confere o nome enviado junto (contaNome) para detectar
//     renomeação/remoção: divergência → CONTA_MUDOU com a lista atual.
//
// Vazamento: "cliente não existe" e "cliente fora da carteira" chegam ao
// modelo com o MESMO código e a MESMA mensagem (CLIENTE_FORA_DA_CARTEIRA);
// o motivo real fica só em `codigoLog` (log de uma linha, sem conteúdo).
// O mesmo vale para conta inexistente × conta de outro cliente.

const pool = require("../../config/database");
const {
  assertClienteNaCarteira,
  resolvePortfolioClientes,
  resolverClienteRef,
} = require("../squads/authorizationService");
const {
  assertClienteNoPainel,
  resolverEscopoPainel,
} = require("../painelContas/painelContasAcesso");

const PAPEIS_CHAT = new Set(["admin", "user", "membro"]);

const FLAGS_CLIENTES_GLOBAIS_LIGADAS = new Set(["1", "true", "on"]);
const MENSAGEM_CLIENTE_GLOBAL = "Cliente não encontrado.";

const MENSAGENS = Object.freeze({
  SEM_PERMISSAO: "Seu perfil não tem acesso ao chat de IA.",
  CLIENTE_FORA_DA_CARTEIRA: "Cliente não encontrado na sua carteira.",
  CONTA_NAO_ENCONTRADA: "Conta não encontrada para este cliente.",
  CONTA_INATIVA: "Esta conta está inativa.",
  MARKETPLACE_INCOMPATIVEL: "Esta conta não é do Mercado Livre.",
  CONTA_AMBIGUA: "O cliente tem mais de uma conta do Mercado Livre. Pergunte ao usuário qual conta usar.",
  CONTA_MUDOU: "A conta escolhida mudou desde a última resposta. Mostre as contas atuais e pergunte qual usar.",
  CLIENTE_SEM_CONTA_MELI: "O cliente não tem conta ativa do Mercado Livre.",
});

class ErroChat extends Error {
  // codigo: o que o modelo vê. codigoLog: motivo real, só para log.
  constructor(codigo, { codigoLog = null, extra = null, mensagem = null } = {}) {
    super(mensagem || MENSAGENS[codigo] || codigo);
    this.name = "ErroChat";
    this.codigo = codigo;
    this.codigoLog = codigoLog || codigo;
    this.extra = extra; // dados SEGUROS para o modelo (ex.: lista de contas da carteira)
  }

  paraModelo() {
    return { erro: this.codigo, mensagem: this.message, ...(this.extra || {}) };
  }
}

function papel(user) {
  return String(user?.role || "").toLowerCase();
}

function podeUsarChat(user) {
  const id = Number(user?.id);
  return PAPEIS_CHAT.has(papel(user)) && Number.isInteger(id) && id > 0;
}

/** CHAT_IA_CLIENTES_GLOBAIS: lida a cada chamada; só 1/true/on liga. */
function clientesGlobaisAtivo(env = process.env) {
  const flag = String(env?.CHAT_IA_CLIENTES_GLOBAIS || "").trim().toLowerCase();
  return FLAGS_CLIENTES_GLOBAIS_LIGADAS.has(flag);
}

function assertPodeUsarChat(user) {
  if (!podeUsarChat(user)) throw new ErroChat("SEM_PERMISSAO");
}

// Mesmo código para o modelo em qualquer negação de cliente; a mensagem muda
// só com a flag global (não existe "carteira" no modo global) e o motivo real
// continua apenas em codigoLog.
function erroClienteForaDaCarteira(codigoLog, globais = clientesGlobaisAtivo()) {
  return new ErroChat("CLIENTE_FORA_DA_CARTEIRA", {
    codigoLog,
    mensagem: globais ? MENSAGEM_CLIENTE_GLOBAL : null,
  });
}

// Converte erro de autorização dos services (statusCode/code) em ErroChat.
// 404 e 403 viram o MESMO código para o modelo; 5xx sobe como está.
function traduzirErroCliente(err) {
  const status = Number(err?.statusCode);
  if (status === 404 || status === 403) {
    return new ErroChat("CLIENTE_FORA_DA_CARTEIRA", { codigoLog: err.code || `HTTP_${status}` });
  }
  return err;
}

/**
 * Resolve e autoriza o cliente (slug ou id) para o usuário.
 * @returns {Promise<{id:number, slug:string, nome:string, ativo:boolean}>}
 */
async function autorizarCliente(user, ref, db = pool) {
  assertPodeUsarChat(user);
  const globais = clientesGlobaisAtivo();
  const bruto = String(ref ?? "").trim();
  if (!bruto) throw erroClienteForaDaCarteira("CLIENTE_VAZIO", globais);

  if (globais) {
    // Consulta canônica (id numérico ou slug EXATO): nome parcial não resolve.
    const cliente = await resolverClienteRef(bruto, db);
    if (!cliente) throw erroClienteForaDaCarteira("CLIENTE_NAO_ENCONTRADO", globais);
    if (cliente.ativo === false) throw erroClienteForaDaCarteira("CLIENTE_INATIVO", globais);
    return { id: Number(cliente.id), slug: cliente.slug, nome: cliente.nome, ativo: cliente.ativo !== false };
  }

  let cliente;
  try {
    cliente = await assertClienteNaCarteira(user, bruto, db);
    // Segunda checagem (escopo do Painel). Também resolve a ref de novo:
    // custo de 1-2 SELECTs, aceito para manter as duas regras intactas.
    await assertClienteNoPainel(user, bruto, db);
  } catch (err) {
    throw traduzirErroCliente(err);
  }
  return { id: Number(cliente.id), slug: cliente.slug, nome: cliente.nome, ativo: cliente.ativo !== false };
}

/** Contas meli do cliente (ATIVAS E INATIVAS), com índice ESTÁVEL: a ordem
 *  é cliente_contas.id ASCENDENTE. `id`/`externalAccountId` são internos:
 *  nunca vão ao modelo. */
async function listarTodasContasMeli(clienteId, db = pool) {
  const { rows } = await db.query(
    `/* chatIa:CONTAS_MELI_DO_CLIENTE */
     SELECT cc.id, cc.nome, cc.external_account_id, cc.is_primary, cc.ativo
       FROM cliente_contas cc
      WHERE cc.cliente_id = $1 AND cc.marketplace = 'meli'
      ORDER BY cc.id ASC`,
    [Number(clienteId)]
  );
  return rows.map((r, i) => ({
    id: Number(r.id),
    nome: r.nome || null,
    externalAccountId: r.external_account_id == null ? null : String(r.external_account_id),
    principal: r.is_primary === true,
    ativo: r.ativo !== false,
    indice: i + 1,
  }));
}

/** Contas meli ATIVAS, preservando o índice estável (buracos são esperados). */
async function listarContasMeli(clienteId, db = pool) {
  return (await listarTodasContasMeli(clienteId, db)).filter((c) => c.ativo);
}

/** Normalização para comparar nomes sem acento/caixa (e sem espaços extras). */
function normalizarNomeConta(valor) {
  return String(valor == null ? "" : valor)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function nomeContaDiverge(conta, contaNome) {
  if (typeof contaNome !== "string" || !contaNome.trim()) return false;
  return normalizarNomeConta(contaNome) !== normalizarNomeConta(conta && conta.nome);
}

/** Forma SEGURA da conta para tool_result: nunca carrega id interno. */
function contaParaModelo(conta) {
  return {
    indice: Number.isInteger(conta && conta.indice) ? conta.indice : null,
    nome: (conta && conta.nome) || null,
  };
}

/** Item de lista pública (CONTA_AMBIGUA / CONTA_MUDOU): índice+nome+principal. */
function contaDaAmbiguidade(conta) {
  return {
    conta: Number.isInteger(conta && conta.indice) ? conta.indice : null,
    nome: (conta && conta.nome) || null,
    principal: Boolean(conta && conta.principal),
  };
}

function contasAtivasPublicas(contas) {
  return (Array.isArray(contas) ? contas : [])
    .filter((c) => c && c.ativo)
    .map(contaDaAmbiguidade);
}

function erroContaMudou(contas) {
  return new ErroChat("CONTA_MUDOU", {
    extra: { contas: contasAtivasPublicas(contas) },
    codigoLog: "CONTA_MUDOU",
  });
}

/**
 * Autoriza a conta pelo ÍNDICE ESTÁVEL (não pelo id do banco) e confere o
 * nome enviado junto. A lista já é filtrada por cliente autorizado + meli.
 * @returns {Promise<{id:number, nome:string|null, externalAccountId:string|null, principal:boolean, ativo:boolean, indice:number}>}
 */
async function autorizarConta(user, cliente, indice, contaNome = null, db = pool) {
  assertPodeUsarChat(user);
  if (!cliente || !Number.isInteger(Number(cliente.id))) {
    throw new ErroChat("CLIENTE_FORA_DA_CARTEIRA", { codigoLog: "CLIENTE_NAO_AUTORIZADO_ANTES_DA_CONTA" });
  }
  const n = Number(indice);
  if (!Number.isInteger(n) || n <= 0) throw new ErroChat("CONTA_NAO_ENCONTRADA", { codigoLog: "CONTA_INDICE_INVALIDO" });
  const contas = await listarTodasContasMeli(cliente.id, db);
  const conta = contas.find((c) => c.indice === n);
  // Índice inexistente (inclusive “conta de outro cliente”, que nunca entra
  // nesta lista) responde igual a conta não encontrada.
  if (!conta) throw new ErroChat("CONTA_NAO_ENCONTRADA", { codigoLog: "CONTA_INDICE_INEXISTENTE" });
  if (nomeContaDiverge(conta, contaNome)) throw erroContaMudou(contas);
  if (!conta.ativo) {
    throw new ErroChat("CONTA_INATIVA", {
      extra: { conta: conta.indice, nome: conta.nome },
      codigoLog: "CONTA_INATIVA",
    });
  }
  return conta;
}

/**
 * Decide a conta de uma chamada de tool.
 *   - contaId informado → autorizarConta (índice estável + contaNome).
 *   - sem contaId: 1 conta meli ativa → ela (conferindo contaNome); 2+ →
 *     CONTA_AMBIGUA (com índices); 0 → null (legado) ou CLIENTE_SEM_CONTA_MELI.
 */
async function resolverConta(user, cliente, contaId, { contaNome = null, obrigatoria = false } = {}, db = pool) {
  if (contaId !== undefined && contaId !== null) return autorizarConta(user, cliente, contaId, contaNome, db);
  const todas = await listarTodasContasMeli(cliente.id, db);
  const contas = todas.filter((c) => c.ativo);
  if (contas.length === 1) {
    if (nomeContaDiverge(contas[0], contaNome)) throw erroContaMudou(todas);
    return contas[0];
  }
  if (contas.length > 1) {
    throw new ErroChat("CONTA_AMBIGUA", { extra: { contas: contas.map(contaDaAmbiguidade) } });
  }
  if (obrigatoria) throw new ErroChat("CLIENTE_SEM_CONTA_MELI");
  return null;
}

/**
 * Carteira do usuário no chat: escopo do Painel ∩ carteira global.
 * @returns {Promise<Array<{id:number, slug:string, nome:string}>>} ordenada por nome
 */
async function listarCarteira(user, db = pool) {
  assertPodeUsarChat(user);
  if (clientesGlobaisAtivo()) {
    const { rows } = await db.query(
      `/* chatIa:CLIENTES_GLOBAIS */
       SELECT id, slug, nome FROM clientes WHERE ativo = true ORDER BY nome`
    );
    return (rows || [])
      .map((c) => ({ id: Number(c.id), slug: c.slug, nome: c.nome }))
      .sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"));
  }
  const [escopo, global] = await Promise.all([
    resolverEscopoPainel(user, db),
    resolvePortfolioClientes(user, db),
  ]);
  const idsGlobais = new Set((global || []).map((c) => Number(c.id)));
  return (escopo?.clientes || [])
    .filter((c) => idsGlobais.has(Number(c.id)))
    .map((c) => ({ id: Number(c.id), slug: c.slug, nome: c.nome }))
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"));
}

module.exports = {
  PAPEIS_CHAT,
  ErroChat,
  podeUsarChat,
  clientesGlobaisAtivo,
  assertPodeUsarChat,
  autorizarCliente,
  autorizarConta,
  resolverConta,
  listarContasMeli,
  listarTodasContasMeli,
  normalizarNomeConta,
  contaParaModelo,
  contaDaAmbiguidade,
  listarCarteira,
};
