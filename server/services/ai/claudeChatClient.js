// server/services/ai/claudeChatClient.js
// -----------------------------------------------------------------------------
// Client de chat da Anthropic (Messages API) com STREAMING e TOOL USE.
//
// Separado de propósito do claudeClient.js (usado pelo SEO), que é síncrono,
// sem tools e sem stream. Aqui o contrato é outro: alta latência, streaming de
// texto para o cliente, blocos tool_use e possibilidade de abortar no meio.
//
// Sem dependências externas: usa o fetch nativo do Node (>= 18) e o
// TextDecoder nativo. A chave/modelo vêm do ambiente (ver resolverConfigChat).
//
// Regras de ouro deste módulo:
//  - NUNCA loga prompt/resposta (nem a chave). Se algo for registrado, é só
//    código/status/latência.
//  - SEM retry: quem decide repetir é o orquestrador.
//  - Nada de handle pendurado ao final (timers e listeners são limpos).
// -----------------------------------------------------------------------------

const { DEFAULT_MODEL, aceitaTemperature } = require("./claudeClient");

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

// Dependências trocáveis em teste. `fetch` é resolvido em tempo de chamada para
// que o stub global (ou `_deps.fetch`) valha mesmo depois do require.
const _deps = {
  fetch: (url, init) =>
    typeof globalThis.fetch === "function"
      ? globalThis.fetch(url, init)
      : Promise.reject(new Error("fetch indisponível")),
};

// ---------------------------------------------------------------------------
// Erro padronizado do client. `codigo` é o que o orquestrador consome.
// `bytesRecebidos` diz se algum delta de texto já foi entregue ao cliente
// (importante para decidir se dá para reconectar/continuar).
// ---------------------------------------------------------------------------
class ErroChatLlm extends Error {
  constructor(codigo, mensagem, extras) {
    super(mensagem || codigo);
    this.name = "ErroChatLlm";
    this.codigo = codigo;
    this.bytesRecebidos = false;
    if (extras && extras.tipo !== undefined) this.tipo = extras.tipo;
    if (extras && extras.bytesRecebidos !== undefined) {
      this.bytesRecebidos = !!extras.bytesRecebidos;
    }
  }
}

// ---------------------------------------------------------------------------
// resolverConfigChat — de onde vêm a chave e o modelo do CHAT.
//
// Precedência: AI_CHAT_API_KEY / AI_CHAT_MODEL (próprios do chat), depois as
// envs históricas do SEO (ANTHROPIC_*), depois o DEFAULT_MODEL do claudeClient.
// Assim o chat pode ter chave/workspace separado do SEO sem quebrar deploy.
// ---------------------------------------------------------------------------
//
// AI_CHAT_BASE_URL (opcional) aponta para um gateway compatível com a Messages
// API (ex.: OpenCode Go: https://opencode.ai/inference/go/anthropic/v1). Sem
// ela, usa a Anthropic direta. Nesse caso use AI_CHAT_API_KEY (não cai no
// ANTHROPIC_API_KEY, para não mandar a chave da Anthropic a outro host).
// ---------------------------------------------------------------------------
function resolverConfigChat(env) {
  const e = env || process.env;
  const baseUrl = typeof e.AI_CHAT_BASE_URL === "string" ? e.AI_CHAT_BASE_URL.trim().replace(/\/+$/, "") : "";
  const apiKey = baseUrl
    ? e.AI_CHAT_API_KEY || null
    : e.AI_CHAT_API_KEY || e.ANTHROPIC_API_KEY || null;
  const model = e.AI_CHAT_MODEL || (baseUrl ? null : e.ANTHROPIC_MODEL) || DEFAULT_MODEL;
  const url = baseUrl ? baseUrl + "/messages" : ANTHROPIC_URL;
  return { apiKey: apiKey || null, model: model || DEFAULT_MODEL, url, gateway: !!baseUrl };
}

// Hosts em que HTTP sem TLS é aceitável (teste local). Fora deles a chave não
// pode ser enviada em texto claro.
const HOSTS_HTTP_LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

// A URL que recebe a chave precisa ser HTTPS; HTTP só para host local. URL
// inválida ou esquema/host não permitido → CONFIG_INVALIDA antes de qualquer
// fetch. A mensagem não inclui a URL para não vazar configuração.
function validarUrlChat(url) {
  let alvo;
  try {
    alvo = new URL(url);
  } catch (_e) {
    throw new ErroChatLlm("CONFIG_INVALIDA", "A URL do serviço de IA está inválida.");
  }
  if (alvo.protocol === "https:") return;
  if (alvo.protocol === "http:" && HOSTS_HTTP_LOCAL.has(alvo.hostname.toLowerCase())) return;
  throw new ErroChatLlm("CONFIG_INVALIDA", "A URL do serviço de IA usa um esquema ou host não permitido.");
}

function erroAbort() {
  const e = new Error("aborted");
  e.name = "AbortError";
  return e;
}

// ---------------------------------------------------------------------------
// Parser de SSE próprio (sem lib). Recebe texto já decodificado e chama
// `aoFrame(tipo, dados)` a cada frame completo (separado por linha em branco).
//
// Regras:
//  - `\r\n` é normalizado (o `\r` pode chegar no fim de um chunk);
//  - linhas `event:` e `data:`; várias `data:` são concatenadas com `\n`;
//  - linhas de comentário (começam com `:`) são ignoradas;
//  - frame e caractere multibyte partidos entre chunks são tratados (o decode
//    em modo stream fica por conta de quem chama o push).
// ---------------------------------------------------------------------------
function criarParserSse(aoFrame) {
  let buffer = "";
  let evento = null;
  let dados = [];

  function despachar() {
    const teveDados = dados.length > 0;
    const tipoLinha = evento;
    const texto = dados.join("\n");
    evento = null;
    dados = [];
    if (!teveDados) return;
    let json;
    try {
      json = JSON.parse(texto);
    } catch (_e) {
      throw new ErroChatLlm("ERRO_STREAM", "Frame SSE com JSON inválido.");
    }
    const tipo = tipoLinha || (json && json.type) || null;
    aoFrame(tipo, json);
  }

  function processarLinha(linha) {
    if (linha === "") {
      despachar();
      return;
    }
    if (linha[0] === ":") return; // comentário/heartbeat
    if (linha.startsWith("event:")) {
      evento = linha.slice(6).trim();
      return;
    }
    if (linha.startsWith("data:")) {
      let valor = linha.slice(5);
      if (valor[0] === " ") valor = valor.slice(1);
      dados.push(valor);
      return;
    }
    // campo desconhecido (id:, retry:) — ignora
  }

  return {
    push(texto) {
      if (!texto) return;
      buffer += texto;
      let idx;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        let linha = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (linha.endsWith("\r")) linha = linha.slice(0, -1);
        processarLinha(linha);
      }
    },
    fim() {
      if (buffer.length) {
        let linha = buffer;
        buffer = "";
        if (linha.endsWith("\r")) linha = linha.slice(0, -1);
        if (linha.length) processarLinha(linha);
      }
      despachar();
    },
  };
}

// Lê o corpo como uma sequência de chunks, com corrida contra o aborto (assim
// um ReadableStream falso que ignore o sinal também é interrompido).
async function* lerChunks(body, aborto) {
  if (!body) return;

  if (typeof body.getReader === "function") {
    const reader = body.getReader();
    try {
      for (;;) {
        const { value, done } = await Promise.race([reader.read(), aborto.promise]);
        if (done) break;
        if (value != null) yield value;
      }
    } finally {
      try {
        await reader.cancel();
      } catch (_e) {
        /* já fechado */
      }
      try {
        reader.releaseLock();
      } catch (_e) {
        /* já liberado */
      }
    }
    return;
  }

  if (typeof body[Symbol.asyncIterator] === "function") {
    const it = body[Symbol.asyncIterator]();
    try {
      for (;;) {
        const { value, done } = await Promise.race([it.next(), aborto.promise]);
        if (done) break;
        if (value != null) yield value;
      }
    } finally {
      try {
        if (typeof it.return === "function") await it.return();
      } catch (_e) {
        /* já fechado */
      }
    }
    return;
  }

  throw new ErroChatLlm("REDE", "Corpo da resposta não é legível.");
}

// Promise que só rejeita quando o AbortController interno dispara. Criada uma
// vez por stream; `cancelar` remove o listener no fim.
function criarAbortoPromise(signal) {
  let aoAbortar = null;
  const promise = new Promise((_resolve, reject) => {
    if (signal.aborted) {
      reject(erroAbort());
      return;
    }
    aoAbortar = () => reject(erroAbort());
    signal.addEventListener("abort", aoAbortar, { once: true });
  });
  promise.catch(() => {});
  return {
    promise,
    cancelar() {
      if (aoAbortar) signal.removeEventListener("abort", aoAbortar);
      aoAbortar = null;
    },
  };
}

function extrairDetalheErro(json) {
  if (!json) return "";
  if (typeof json === "string") return json.slice(0, 200);
  if (json.error && typeof json.error === "object") {
    return json.error.message || json.error.type || "";
  }
  if (typeof json.message === "string") return json.message;
  return "";
}

async function lerCorpoErro(resp) {
  try {
    if (typeof resp.json === "function") return extrairDetalheErro(await resp.json());
  } catch (_e) {
    /* tenta text */
  }
  try {
    if (typeof resp.text === "function") {
      return extrairDetalheErro(await resp.text());
    }
  } catch (_e) {
    /* sem corpo */
  }
  return "";
}

// ---------------------------------------------------------------------------
// streamMensagem — chamada streaming da Messages API.
//
// Retorno (sucesso):
//   { ok:true, stopReason, conteudo, usoTokens:{entrada,saida}, model }
//
// Falha: lança ErroChatLlm com `.codigo` e `.bytesRecebidos`.
// ---------------------------------------------------------------------------
async function streamMensagem(opts) {
  const {
    system,
    messages,
    tools,
    maxTokens = 2048,
    temperature,
    signal,
    onTexto,
    timeoutPrimeiroByteMs = 30000,
    timeoutOciosoMs = 30000,
    sessaoId,
    env,
  } = opts || {};

  const { apiKey, model: modeloConfig, url, gateway } = resolverConfigChat(env);

  // A chave vai no header: a URL precisa ser segura antes de qualquer fetch.
  validarUrlChat(url);

  // Sem chave: falha imediata, sem fetch.
  if (!apiKey) {
    throw new ErroChatLlm("SEM_CHAVE", "Nenhuma chave da API de IA está configurada.");
  }

  const model = modeloConfig;

  // Corpo enviado à API. `tools` vazio não é enviado (a API rejeita array
  // vazio) e `temperature` só vai se o modelo aceitar e o valor for numérico.
  const body = {
    model,
    max_tokens: typeof maxTokens === "number" ? maxTokens : 2048,
    messages: Array.isArray(messages) ? messages : [],
    stream: true,
  };
  if (typeof system === "string" && system !== "") body.system = system;
  if (Array.isArray(tools) && tools.length > 0) body.tools = tools;
  if (typeof temperature === "number" && aceitaTemperature(model)) {
    body.temperature = temperature;
  }

  // Estado do stream.
  const blocos = [];
  let stopReason = null;
  let entrada = null;
  let saida = null;
  let modelRetornado = model;
  let finalizado = false; // message_stop recebido
  let bytesRecebidos = false; // algum text_delta já entregue ao chamador

  const controlador = new AbortController();
  let motivoAborto = null;
  let timerPrimeiro = null;
  let timerOcioso = null;

  function abortar(motivo) {
    if (controlador.signal.aborted) return;
    motivoAborto = motivo;
    try {
      controlador.abort();
    } catch (_e) {
      /* nada */
    }
  }

  function limparTimers() {
    if (timerPrimeiro) {
      clearTimeout(timerPrimeiro);
      timerPrimeiro = null;
    }
    if (timerOcioso) {
      clearTimeout(timerOcioso);
      timerOcioso = null;
    }
  }

  function reiniciarOcioso() {
    if (!(timeoutOciosoMs > 0)) return;
    if (timerOcioso) clearTimeout(timerOcioso);
    timerOcioso = setTimeout(() => abortar("TIMEOUT_OCIOSO"), timeoutOciosoMs);
  }

  function aoReceberChunk() {
    if (timerPrimeiro) {
      clearTimeout(timerPrimeiro);
      timerPrimeiro = null;
    }
    reiniciarOcioso();
  }

  function erroComBytes(codigo, mensagem, extras) {
    const e = new ErroChatLlm(codigo, mensagem, extras);
    e.bytesRecebidos = bytesRecebidos;
    return e;
  }

  function erroPorMotivo() {
    if (motivoAborto === "CHAMADOR") {
      return erroComBytes("ABORTADO", "A requisição foi abortada pelo chamador.");
    }
    if (motivoAborto === "TIMEOUT_OCIOSO") {
      return erroComBytes("TIMEOUT_OCIOSO", "O stream ficou ocioso além do limite.");
    }
    // Primeiro byte ou aborto sem motivo explícito.
    return erroComBytes("TIMEOUT_PRIMEIRO_BYTE", "A IA não começou a responder no prazo.");
  }

  // Listener do sinal do chamador + timer do primeiro byte.
  const aoAbortarChamador = () => abortar("CHAMADOR");
  let listenerChamador = false;
  if (signal) {
    if (signal.aborted) {
      abortar("CHAMADOR");
    } else {
      signal.addEventListener("abort", aoAbortarChamador, { once: true });
      listenerChamador = true;
    }
  }
  if (timeoutPrimeiroByteMs > 0 && !controlador.signal.aborted) {
    timerPrimeiro = setTimeout(
      () => abortar("TIMEOUT_PRIMEIRO_BYTE"),
      timeoutPrimeiroByteMs
    );
  }

  function processarEvento(tipo, dados) {
    const d = dados || {};
    switch (tipo) {
      case "message_start": {
        const msg = d.message || {};
        if (typeof msg.model === "string" && msg.model) modelRetornado = msg.model;
        const uso = msg.usage || d.usage;
        if (uso && typeof uso.input_tokens === "number") entrada = uso.input_tokens;
        break;
      }
      case "content_block_start": {
        const i = typeof d.index === "number" ? d.index : blocos.length;
        const cb = d.content_block || {};
        if (cb.type === "text") {
          blocos[i] = { type: "text", text: typeof cb.text === "string" ? cb.text : "" };
        } else if (cb.type === "tool_use") {
          blocos[i] = {
            type: "tool_use",
            id: cb.id,
            name: cb.name,
            _json: "",
          };
        } else if (cb.type === "thinking") {
          // Raciocínio do modelo: guardado para devolver no histórico do tool use
          // (a API exige o bloco intacto); NUNCA vai para o cliente.
          blocos[i] = {
            type: "thinking",
            thinking: typeof cb.thinking === "string" ? cb.thinking : "",
            signature: typeof cb.signature === "string" ? cb.signature : "",
          };
        } else if (cb.type === "redacted_thinking") {
          blocos[i] = { type: "redacted_thinking", data: cb.data };
        } else {
          blocos[i] = { type: cb.type || "desconhecido" };
        }
        break;
      }
      case "content_block_delta": {
        const i = typeof d.index === "number" ? d.index : blocos.length - 1;
        if (!blocos[i]) blocos[i] = { type: "desconhecido" };
        const delta = d.delta || {};
        if (delta.type === "text_delta") {
          const trecho = typeof delta.text === "string" ? delta.text : "";
          if (blocos[i].type !== "text") blocos[i] = { type: "text", text: "" };
          blocos[i].text = (blocos[i].text || "") + trecho;
          if (trecho) {
            bytesRecebidos = true;
            if (typeof onTexto === "function") onTexto(trecho);
          }
        } else if (delta.type === "input_json_delta") {
          if (blocos[i].type !== "tool_use") {
            blocos[i] = { type: "tool_use", id: blocos[i].id, name: blocos[i].name, _json: "" };
          }
          blocos[i]._json = (blocos[i]._json || "") + (delta.partial_json || "");
        } else if (delta.type === "thinking_delta") {
          if (blocos[i].type !== "thinking") blocos[i] = { type: "thinking", thinking: "", signature: "" };
          blocos[i].thinking = (blocos[i].thinking || "") + (typeof delta.thinking === "string" ? delta.thinking : "");
        } else if (delta.type === "signature_delta") {
          if (blocos[i].type === "thinking") {
            blocos[i].signature = (blocos[i].signature || "") + (typeof delta.signature === "string" ? delta.signature : "");
          }
        }
        break;
      }
      case "content_block_stop": {
        const i = typeof d.index === "number" ? d.index : blocos.length - 1;
        const bloco = blocos[i];
        if (bloco && bloco.type === "tool_use") {
          let input = {};
          if (bloco._json && bloco._json.length > 0) {
            try {
              input = JSON.parse(bloco._json);
            } catch (_e) {
              throw erroComBytes("JSON_TOOL_INVALIDO", "O JSON dos argumentos da tool é inválido.");
            }
          }
          bloco.input = input;
          delete bloco._json;
        }
        break;
      }
      case "message_delta": {
        const delta = d.delta || {};
        if (delta.stop_reason != null) stopReason = delta.stop_reason;
        else if (d.stop_reason != null) stopReason = d.stop_reason;
        const uso = d.usage;
        if (uso && typeof uso.output_tokens === "number") saida = uso.output_tokens;
        break;
      }
      case "message_stop":
        finalizado = true;
        break;
      case "ping":
        break;
      case "error": {
        const err = d.error || {};
        throw erroComBytes("ERRO_STREAM", "A IA reportou um erro durante o stream.", {
          tipo: err.type,
        });
      }
      default:
        // tipo desconhecido — ignora (forward compatibility)
        break;
    }
  }

  const parser = criarParserSse(processarEvento);
  const decoder = new TextDecoder("utf-8");
  const aborto = criarAbortoPromise(controlador.signal);

  let resp;
  try {
    const headers = {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
    };
    if (gateway) {
      // OpenCode Go exige um id de sessão para rotear (e o Cloudflare deles
      // bloqueia requisições sem user-agent).
      headers["user-agent"] = "venforce-chat-ia";
      if (typeof sessaoId === "string" && sessaoId) headers["x-opencode-session"] = sessaoId;
    }
    resp = await _deps.fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controlador.signal,
      // Nunca siga redirect com a credencial no header.
      redirect: "error",
    });
  } catch (err) {
    limparTimers();
    aborto.cancelar();
    if (motivoAborto) throw erroPorMotivo();
    throw erroComBytes("REDE", "Falha de rede ao contatar a IA.");
  }

  // Resposta não-2xx: lê o corpo se der (só para a mensagem), sem retry.
  if (!resp.ok) {
    let detalhe = "";
    try {
      detalhe = await Promise.race([lerCorpoErro(resp), aborto.promise]);
    } catch (_e) {
      detalhe = "";
    }
    limparTimers();
    aborto.cancelar();
    const status = resp.status;
    throw erroComBytes(
      "HTTP_" + status,
      "A API da IA respondeu com erro " + status + (detalhe ? " (" + detalhe + ")" : "") + "."
    );
  }

  try {
    for await (const chunk of lerChunks(resp.body, aborto)) {
      aoReceberChunk();
      if (typeof chunk === "string") {
        parser.push(chunk);
      } else {
        parser.push(decoder.decode(chunk, { stream: true }));
      }
      if (finalizado) break;
    }

    if (!finalizado) {
      // Fecha o decoder (pode haver bytes multibyte pendentes) e processa o
      // resto do buffer antes de decidir que o stream veio incompleto.
      parser.push(decoder.decode());
      parser.fim();
    }

    if (!finalizado) {
      throw erroComBytes("STREAM_INCOMPLETO", "O stream terminou sem message_stop.");
    }
  } catch (err) {
    if (motivoAborto) throw erroPorMotivo();
    if (err instanceof ErroChatLlm) {
      if (!err.bytesRecebidos) err.bytesRecebidos = bytesRecebidos;
      throw err;
    }
    throw erroComBytes("REDE", "Falha ao ler o stream da IA.");
  } finally {
    limparTimers();
    aborto.cancelar();
    if (listenerChamador) signal.removeEventListener("abort", aoAbortarChamador);
  }

  const conteudo = Object.keys(blocos)
    .map(Number)
    .sort((a, b) => a - b)
    .map((i) => blocos[i])
    .filter(Boolean)
    .map((b) => {
      if (b.type === "text") return { type: "text", text: b.text || "" };
      if (b.type === "tool_use") {
        return { type: "tool_use", id: b.id, name: b.name, input: b.input || {} };
      }
      if (b.type === "thinking") return { type: "thinking", thinking: b.thinking || "", signature: b.signature || "" };
      if (b.type === "redacted_thinking") return { type: "redacted_thinking", data: b.data };
      return null; // tipo desconhecido: não volta ao histórico (a API rejeitaria)
    })
    .filter(Boolean);

  return {
    ok: true,
    stopReason,
    conteudo,
    usoTokens: { entrada, saida },
    model: modelRetornado,
  };
}

module.exports = {
  streamMensagem,
  resolverConfigChat,
  ErroChatLlm,
  _deps,
};
