// frontend-react/src/services/chatIaApi.js
//
// Cliente HTTP do chat de IA (POST + SSE). NÃO reaproveita `requisitar()`
// porque ele faz `resposta.json()` e o corpo aqui é um stream. Reaproveita
// apenas o mecanismo de autenticação do Portal: mesmo token, mesma base, mesmo
// comportamento de 401 (manda para o login).
//
// Contrato do servidor:
//   POST {API_BASE}/chat-ia/mensagens
//   body  { mensagens: [{ role, content }], contexto?: { clienteId?, clienteContaId? } }
//   erros ANTES do stream: JSON normal { ok:false, code, erro }
//   stream: frames `event: <nome>\ndata: <json>\n\n` + heartbeat `: ping`
//
// O evento `AbortError` (Parar/fechar o drawer/desmontar) é silencioso: sobe
// como está para o chamador decidir, nunca é convertido em ApiError.

import { API_BASE, getToken, irParaLogin, ApiError } from "./apiClient.js";
import { criarParserSse } from "./sseParser.js";

function mensagemHttp(status) {
  return `Falha na requisição (HTTP ${status}).`;
}

function lerRetryAfter(resposta) {
  const bruto =
    (resposta.headers && typeof resposta.headers.get === "function" && resposta.headers.get("retry-after")) ||
    (resposta.headers && typeof resposta.headers.get === "function" && resposta.headers.get("Retry-After")) ||
    null;
  const segundos = Number(bruto);
  return Number.isFinite(segundos) && segundos > 0 ? segundos : null;
}

async function lerErroJson(resposta) {
  try {
    return await resposta.json();
  } catch {
    return null;
  }
}

/**
 * Abre o stream do chat e entrega cada evento já parseado por `onEvento`.
 * @param {object} params
 * @param {Array<{role: "user"|"assistant", content: string}>} params.mensagens
 * @param {{ clienteId?: number, clienteContaId?: number }=} params.contexto
 * @param {AbortSignal=} params.signal
 * @param {(evento: string, dados: unknown) => void} params.onEvento
 */
export async function streamChat({ mensagens, contexto, signal, onEvento }) {
  const token = getToken();
  if (!token) {
    irParaLogin();
    throw new ApiError("Sessão expirada.", { status: 401, codigo: "nao_autenticado" });
  }

  const body = { mensagens };
  if (contexto && contexto.clienteId != null) body.contexto = contexto;

  let resposta;
  try {
    resposta = await fetch(`${API_BASE}/chat-ia/mensagens`, {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new ApiError("Não foi possível falar com o servidor. Verifique a conexão.", {
      status: 0,
      codigo: "rede",
    });
  }

  if (resposta.status === 401) {
    irParaLogin();
    throw new ApiError("Sessão expirada. Faça login novamente.", { status: 401, codigo: "nao_autenticado" });
  }

  if (!resposta.ok) {
    const dados = await lerErroJson(resposta);

    if (resposta.status === 429) {
      const erro = new ApiError(dados?.erro || mensagemHttp(429), {
        status: 429,
        codigo: dados?.code || "limite_mensagens",
      });
      erro.retryAfter = lerRetryAfter(resposta);
      throw erro;
    }

    if (resposta.status === 503 && dados?.code === "CHAT_IA_DESATIVADO") {
      throw new ApiError("Chat indisponível", { status: 503, codigo: "CHAT_IA_DESATIVADO" });
    }

    // 403 aqui é o do servidor (ele manda o texto certo sobre carteira); não
    // use a mensagem genérica do apiClient de "ver este cliente".
    if (resposta.status === 403) {
      throw new ApiError(dados?.erro || "Você não tem permissão para usar o assistente neste cliente.", {
        status: 403,
        codigo: dados?.code || "sem_permissao",
      });
    }

    throw new ApiError(dados?.erro || mensagemHttp(resposta.status), {
      status: resposta.status,
      codigo: dados?.code || "erro_api",
    });
  }

  if (!resposta.body || typeof resposta.body.getReader !== "function") {
    throw new ApiError("O servidor não iniciou o stream da resposta.", { status: 0, codigo: "sem_stream" });
  }

  const parser = criarParserSse(onEvento);
  const leitor = resposta.body.getReader();
  const decodificador = new TextDecoder("utf-8");

  for (;;) {
    const { value, done } = await leitor.read();
    if (done) break;
    parser.alimentar(decodificador.decode(value, { stream: true }));
  }

  const resto = decodificador.decode();
  if (resto) parser.alimentar(resto);
  parser.finalizar();
}
