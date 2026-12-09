// server/controllers/chatIaController.js
//
// POST /chat-ia/mensagens — resposta em SSE (text/event-stream).
// Eventos: meta {requestId, modelo} · delta {texto} · tool_inicio {id, nome} ·
//          tool_fim {id, nome, ok, erro?} · erro {codigo, mensagem} · fim {uso}.
// Erros ANTES do stream (validação, desativado, limite) saem como JSON normal.
// Log: uma linha por conversa, sem prompt, resposta ou args de tool.

const { executarConversa } = require("../services/chatIa/orquestrador");

const MAX_MENSAGENS = 20;
const MAX_CHARS_MENSAGEM = 4000;
const HEARTBEAT_MS = 15000;

const _deps = {
  executarConversa,
  resolverConfigChat: (env) => require("../services/ai/claudeChatClient").resolverConfigChat(env),
  log: (linha) => console.log(linha),
  heartbeatMs: HEARTBEAT_MS,
};

// Opt-in explícito: só liga com CHAT_IA_ENABLED exatamente "1"/"true"/"on".
// Ausente, vazio ou qualquer outro valor mantém o chat desligado — ter a
// chave (AI_CHAT_API_KEY/ANTHROPIC_API_KEY) sozinha não liga nada.
const CHAT_IA_FLAGS_LIGADAS = new Set(["1", "true", "on"]);

function chatLigadoPorFlag(env = process.env) {
  const flag = String(env.CHAT_IA_ENABLED || "").trim().toLowerCase();
  return CHAT_IA_FLAGS_LIGADAS.has(flag);
}

// CHAT_IA_USUARIOS (ids separados por vírgula) é opcional. Vazia/ausente =
// todos os papéis já liberados pelo gate da rota (admin|user|membro). Sempre
// comparada como texto para não depender do tipo do id no token.
function usuariosAllowlist(env = process.env) {
  const bruto = typeof env.CHAT_IA_USUARIOS === "string" ? env.CHAT_IA_USUARIOS : "";
  return bruto.split(",").map((item) => item.trim()).filter(Boolean);
}

function usuarioNaAllowlist(env, userId) {
  const lista = usuariosAllowlist(env);
  if (lista.length === 0) return true;
  return userId !== null && userId !== undefined && lista.includes(String(userId));
}

function chatDesativado(env = process.env) {
  if (!chatLigadoPorFlag(env)) return true;
  const { apiKey } = _deps.resolverConfigChat(env);
  return !apiKey;
}

function chatHabilitadoParaUsuario(env, userId) {
  return !chatDesativado(env) && usuarioNaAllowlist(env, userId);
}

// Valida o body. Retorna { mensagens, contexto } ou { erro }.
function validarBody(body) {
  const b = body && typeof body === "object" ? body : {};
  const lista = b.mensagens;
  if (!Array.isArray(lista) || lista.length === 0) return { erro: "Envie ao menos uma mensagem." };
  if (lista.length > MAX_MENSAGENS) return { erro: `Envie no máximo ${MAX_MENSAGENS} mensagens.` };
  const mensagens = [];
  for (const m of lista) {
    if (!m || typeof m !== "object") return { erro: "Mensagem inválida." };
    if (m.role !== "user" && m.role !== "assistant") return { erro: "Papel de mensagem inválido." };
    if (typeof m.content !== "string" || !m.content.trim()) return { erro: "Mensagem vazia." };
    if (m.content.length > MAX_CHARS_MENSAGEM) return { erro: `Cada mensagem pode ter no máximo ${MAX_CHARS_MENSAGEM} caracteres.` };
    mensagens.push({ role: m.role, content: m.content });
  }
  if (mensagens[0].role !== "user") return { erro: "A conversa precisa começar com uma mensagem do usuário." };
  if (mensagens[mensagens.length - 1].role !== "user") return { erro: "A última mensagem precisa ser do usuário." };
  for (let i = 1; i < mensagens.length; i += 1) {
    if (mensagens[i].role === mensagens[i - 1].role) return { erro: "As mensagens precisam alternar usuário e assistente." };
  }

  let contexto = null;
  if (b.contexto !== undefined && b.contexto !== null) {
    if (typeof b.contexto !== "object" || Array.isArray(b.contexto)) return { erro: "Contexto inválido." };
    const inteiro = (v) => (v === undefined || v === null || v === "" ? null
      : (/^\d+$/.test(String(v)) && Number(v) > 0 ? Number(v) : NaN));
    const clienteId = inteiro(b.contexto.clienteId);
    const clienteContaId = inteiro(b.contexto.clienteContaId);
    if (Number.isNaN(clienteId) || Number.isNaN(clienteContaId)) return { erro: "Contexto inválido." };
    if (clienteId !== null) contexto = { clienteId, clienteContaId };
  }
  return { mensagens, contexto };
}

function escreverEvento(res, evento, dados) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${evento}\ndata: ${JSON.stringify(dados)}\n\n`);
}

function registrarLinha(meta) {
  const v = (x) => (x === null || x === undefined ? "-" : x);
  try {
    _deps.log(
      "[chat-ia] requestId=" + v(meta.requestId) +
      " userId=" + v(meta.userId) +
      " status=" + v(meta.status) +
      " codigo=" + v(meta.codigo) +
      " codigoLog=" + v(meta.codigoLog) +
      " modelo=" + v(meta.modelo) +
      " provedor=" + v(meta.provedor) +
      " mensagens=" + v(meta.mensagens) +
      " voltas=" + v(meta.voltas) +
      " tools=" + (meta.tools && meta.tools.length ? meta.tools.map((t) => `${t.nome}:${t.ok ? "ok" : v(t.codigo)}:${v(t.duracaoMs)}ms`).join(",") : "-") +
      " inputTokens=" + v(meta.uso && meta.uso.entrada) +
      " outputTokens=" + v(meta.uso && meta.uso.saida) +
      " duracaoMs=" + v(meta.duracaoMs)
    );
  } catch (_) { /* log nunca derruba a resposta */ }
}

async function mensagens(req, res) {
  if (chatDesativado()) {
    return res.status(503).json({ ok: false, code: "CHAT_IA_DESATIVADO", erro: "O chat de IA não está disponível no momento." });
  }
  if (!usuarioNaAllowlist(process.env, req.user && req.user.id)) {
    return res.status(403).json({ ok: false, code: "CHAT_IA_FORA_DO_ROLLOUT", erro: "O chat de IA ainda não está disponível para a sua conta." });
  }
  const validado = validarBody(req.body);
  if (validado.erro) {
    return res.status(400).json({ ok: false, code: "MENSAGENS_INVALIDAS", erro: validado.erro });
  }

  const inicio = Date.now();
  const requestId = req.requestId || null;
  const { model, gateway } = _deps.resolverConfigChat(process.env);

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  // Desconexão do cliente. Usa `res` (e não `req`): em Node ≥ 16 o 'close' do
  // req dispara assim que o body termina de ser lido, antes da resposta.
  const desconexao = new AbortController();
  res.on("close", () => { if (!res.writableEnded) desconexao.abort(); });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
  }, _deps.heartbeatMs);
  if (typeof heartbeat.unref === "function") heartbeat.unref();

  escreverEvento(res, "meta", { requestId, modelo: model });

  let resumo = null;
  try {
    resumo = await _deps.executarConversa({
      mensagens: validado.mensagens,
      contexto: validado.contexto,
      user: req.user,
      emitir: (evento, dados) => escreverEvento(res, evento, dados),
      signal: desconexao.signal,
    });
  } catch (err) {
    // O orquestrador já trata os próprios erros; isto é só a rede de segurança.
    resumo = { status: "erro", codigo: "ERRO_INTERNO", codigoLog: String(err?.code || err?.name || "ERRO").slice(0, 40) };
    escreverEvento(res, "erro", { codigo: "ERRO_INTERNO", mensagem: "Erro interno ao processar a mensagem." });
    escreverEvento(res, "fim", { uso: { entrada: null, saida: null } });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  }

  registrarLinha({
    requestId,
    userId: req.user && req.user.id,
    mensagens: validado.mensagens.length,
    provedor: gateway ? "gateway" : "anthropic",
    duracaoMs: Date.now() - inicio,
    ...resumo,
  });
}

// GET /chat-ia/status — capacidade para o usuário LOGADO. Só devolve o
// booleano: nunca provedor, modelo, URL, chave nem a lista de usuários.
// 200 sempre que a sessão/papel passou pelo gate; o Portal esconde o botão
// quando habilitado=false.
function status(req, res) {
  const habilitado = chatHabilitadoParaUsuario(process.env, req.user && req.user.id);
  return res.status(200).json({ ok: true, habilitado });
}

module.exports = {
  mensagens,
  status,
  validarBody,
  chatLigadoPorFlag,
  chatDesativado,
  chatHabilitadoParaUsuario,
  usuarioNaAllowlist,
  usuariosAllowlist,
  _deps,
  MAX_MENSAGENS,
  MAX_CHARS_MENSAGEM,
};
