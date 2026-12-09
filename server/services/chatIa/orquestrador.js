// server/services/chatIa/orquestrador.js
//
// Laço de tool use do Chat de IA:
//   modelo (stream) → tool_use? → executor (autoriza com ctx.user) → tool_result → modelo ...
// Limites: no máximo MAX_VOLTAS rodadas com ferramenta; prazo total PRAZO_TOTAL_MS
// (aborta a chamada à Anthropic); cada tool com o prazo que sobrar (teto 30 s).
//
// Emite eventos pelo callback `emitir(evento, dados)` — o controller transforma
// em SSE. Nunca emite conteúdo de tool para o cliente (só nome/ok/código).
// Devolve um resumo SEM conteúdo para o log de uma linha.

const { obterRegistro } = require("./tools");
const { montarPromptSistema } = require("./promptSistema");
const { autorizarCliente, listarContasMeli, ErroChat } = require("./autorizacaoChat");

const MAX_VOLTAS = 5;
const PRAZO_TOTAL_MS = 60000;
const PRAZO_TOOL_MAX_MS = 30000;
const MAX_TOKENS_RESPOSTA = 2048;

// Mensagens ao usuário por código do cliente LLM (sem detalhe técnico).
const ERROS_LLM = {
  SEM_CHAVE: ["CHAT_IA_NAO_CONFIGURADO", "O chat de IA não está configurado no servidor."],
  CONFIG_INVALIDA: ["CHAT_IA_NAO_CONFIGURADO", "O chat de IA não está configurado corretamente no servidor."],
  HTTP_429: ["IA_OCUPADA", "A IA está com muitas requisições agora. Tente de novo em instantes."],
  HTTP_529: ["IA_OCUPADA", "A IA está sobrecarregada agora. Tente de novo em instantes."],
  TIMEOUT_PRIMEIRO_BYTE: ["IA_SEM_RESPOSTA", "A IA demorou para responder. Tente de novo."],
  TIMEOUT_OCIOSO: ["IA_SEM_RESPOSTA", "A resposta da IA parou no meio. Tente de novo."],
  STREAM_INCOMPLETO: ["IA_SEM_RESPOSTA", "A resposta da IA veio incompleta. Tente de novo."],
};

function erroLlmParaUsuario(err) {
  const codigo = String(err?.codigo || "");
  if (ERROS_LLM[codigo]) return ERROS_LLM[codigo];
  if (/^HTTP_5\d\d$/.test(codigo)) return ["IA_INDISPONIVEL", "A IA está indisponível no momento. Tente de novo em instantes."];
  return ["FALHA_IA", "Não foi possível falar com a IA agora."];
}

// Valida a DICA de contexto da tela. Negado/inexistente → sem contexto (silencioso).
// O body do Portal manda o id INTERNO da conta; a conversão para o índice
// público (1..N) acontece aqui, depois de autorizar o cliente. O id do banco
// nunca entra no prompt.
async function resolverContextoTela(contexto, user, db) {
  if (!contexto || contexto.clienteId === undefined || contexto.clienteId === null) return null;
  try {
    const cliente = await autorizarCliente(user, String(contexto.clienteId), db);
    let conta = null;
    if (contexto.clienteContaId !== undefined && contexto.clienteContaId !== null) {
      const procurada = Number(contexto.clienteContaId);
      const contas = await listarContasMeli(cliente.id, db);
      conta = contas.find((c) => c.id === procurada) || null;
    }
    return {
      cliente: { slug: cliente.slug, nome: cliente.nome },
      conta: conta ? { indice: conta.indice, nome: conta.nome } : null,
    };
  } catch (err) {
    if (err instanceof ErroChat) return null;
    throw err;
  }
}

function hojeSaoPaulo(agora) {
  // en-CA formata como AAAA-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(agora);
}

/**
 * @param {object} p
 * @param {Array<{role:"user"|"assistant", content:string}>} p.mensagens  histórico já validado
 * @param {{clienteId?, clienteContaId?}|null} p.contexto  dica da tela (revalidada aqui)
 * @param {object} p.user        req.user
 * @param {(evento:string, dados:object)=>void} p.emitir
 * @param {AbortSignal} [p.signal]  aborta quando o cliente desconecta
 * @param {object} [deps]  { streamMensagem, registro, db, agora, prazoTotalMs, maxVoltas }
 * @returns {Promise<{status:string, codigo:string|null, voltas:number, tools:Array, uso:{entrada:number|null, saida:number|null}, modelo:string|null}>}
 */
async function executarConversa({ mensagens, contexto = null, user, emitir, signal = null }, deps = {}) {
  const streamMensagem = deps.streamMensagem || require("../ai/claudeChatClient").streamMensagem;
  const registro = deps.registro || obterRegistro();
  const agora = deps.agora || (() => new Date());
  const prazoTotalMs = deps.prazoTotalMs || PRAZO_TOTAL_MS;
  const maxVoltas = deps.maxVoltas || MAX_VOLTAS;
  const inicio = Date.now();
  // Um id por pergunta, igual em todas as voltas (gateways como o OpenCode Go roteiam por ele).
  const sessaoId = require("crypto").randomUUID();

  const resumo = { status: "ok", codigo: null, voltas: 0, tools: [], uso: { entrada: null, saida: null }, modelo: null };
  const somarUso = (u) => {
    if (!u) return;
    for (const k of ["entrada", "saida"]) {
      if (typeof u[k] === "number") resumo.uso[k] = (resumo.uso[k] || 0) + u[k];
    }
  };

  // Um controller para o prazo total + desconexão do cliente.
  const controle = new AbortController();
  let motivoAbort = null;
  const abortar = (motivo) => { if (!controle.signal.aborted) { motivoAbort = motivo; controle.abort(); } };
  const timerTotal = setTimeout(() => abortar("PRAZO_TOTAL"), prazoTotalMs);
  const aoDesconectar = () => abortar("CLIENTE_DESCONECTOU");
  if (signal) {
    if (signal.aborted) aoDesconectar();
    else signal.addEventListener("abort", aoDesconectar, { once: true });
  }

  const falhar = (codigo, mensagem) => {
    resumo.status = "erro";
    resumo.codigo = codigo;
    if (motivoAbort !== "CLIENTE_DESCONECTOU") emitir("erro", { codigo, mensagem });
  };

  try {
    const contextoTela = await resolverContextoTela(contexto, user, deps.db);
    const system = montarPromptSistema({ hoje: hojeSaoPaulo(agora()), contexto: contextoTela });
    const tools = registro.definicoesParaModelo();
    const historico = mensagens.map((m) => ({ role: m.role, content: m.content }));

    for (;;) {
      if (controle.signal.aborted) break;
      const resp = await streamMensagem({
        system,
        messages: historico,
        tools,
        maxTokens: MAX_TOKENS_RESPOSTA,
        sessaoId,
        signal: controle.signal,
        onTexto: (texto) => { if (texto) emitir("delta", { texto }); },
      });
      resumo.modelo = resp.model || resumo.modelo;
      somarUso(resp.usoTokens);

      const chamadas = (resp.conteudo || []).filter((b) => b && b.type === "tool_use");
      if (resp.stopReason !== "tool_use" || chamadas.length === 0) break;

      if (resumo.voltas >= maxVoltas) {
        falhar("LIMITE_FERRAMENTAS", "A pergunta exigiu consultas demais. Tente uma pergunta mais específica.");
        break;
      }
      resumo.voltas += 1;
      historico.push({ role: "assistant", content: resp.conteudo });

      const resultados = [];
      for (const chamada of chamadas) {
        if (controle.signal.aborted) break;
        emitir("tool_inicio", { id: chamada.id, nome: chamada.name });
        const restante = prazoTotalMs - (Date.now() - inicio);
        const r = await registro.executar(chamada.name, chamada.input, { user }, {
          db: deps.db,
          // Desconexão do SSE chega à tool (o leitor ao vivo para de chamar o ML).
          signal: controle.signal,
          prazoToolMs: Math.max(1000, Math.min(PRAZO_TOOL_MAX_MS, restante - 2000)),
        });
        resumo.tools.push({ nome: r.nome, ok: r.ok, codigo: r.codigoLog, duracaoMs: r.duracaoMs });
        emitir("tool_fim", r.ok
          ? { id: chamada.id, nome: chamada.name, ok: true }
          : { id: chamada.id, nome: chamada.name, ok: false, erro: r.codigo });
        resultados.push({
          type: "tool_result",
          tool_use_id: chamada.id,
          content: JSON.stringify(r.saida),
          ...(r.ok ? {} : { is_error: true }),
        });
      }
      if (controle.signal.aborted) break;
      historico.push({ role: "user", content: resultados });
    }

    if (controle.signal.aborted && resumo.status === "ok") {
      if (motivoAbort === "PRAZO_TOTAL") falhar("PRAZO_EXCEDIDO", "A resposta passou do tempo limite. Tente uma pergunta mais simples.");
      else { resumo.status = "abortado"; resumo.codigo = "CLIENTE_DESCONECTOU"; }
    }
  } catch (err) {
    if (controle.signal.aborted && motivoAbort === "CLIENTE_DESCONECTOU") {
      resumo.status = "abortado";
      resumo.codigo = "CLIENTE_DESCONECTOU";
    } else if (controle.signal.aborted && motivoAbort === "PRAZO_TOTAL") {
      falhar("PRAZO_EXCEDIDO", "A resposta passou do tempo limite. Tente uma pergunta mais simples.");
    } else if (err && err.name === "ErroChatLlm") {
      const [codigo, mensagem] = erroLlmParaUsuario(err);
      falhar(codigo, mensagem);
      resumo.codigoLog = String(err.codigo || "").slice(0, 40);
    } else {
      falhar("ERRO_INTERNO", "Erro interno ao processar a mensagem.");
      resumo.codigoLog = String(err?.code || err?.name || "ERRO").slice(0, 40);
    }
  } finally {
    clearTimeout(timerTotal);
    if (signal) signal.removeEventListener("abort", aoDesconectar);
  }

  if (resumo.status !== "abortado") emitir("fim", { uso: resumo.uso });
  return resumo;
}

module.exports = { executarConversa, MAX_VOLTAS, PRAZO_TOTAL_MS, _interno: { resolverContextoTela, hojeSaoPaulo, erroLlmParaUsuario } };
