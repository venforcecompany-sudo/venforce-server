// frontend-react/src/services/chatIaApi.test.js

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  irParaLogin: vi.fn(),
  getToken: vi.fn(() => "token-teste"),
}));

vi.mock("./apiClient.js", () => {
  class ApiError extends Error {
    constructor(mensagem, { status = 0, codigo = "erro_api" } = {}) {
      super(mensagem);
      this.name = "ApiError";
      this.status = status;
      this.codigo = codigo;
    }
  }
  return {
    API_BASE: "http://api.test",
    getToken: mocks.getToken,
    irParaLogin: mocks.irParaLogin,
    ApiError,
  };
});

import { streamChat } from "./chatIaApi.js";

function streamDe(pedacos) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const pedaco of pedacos) controller.enqueue(encoder.encode(pedaco));
      controller.close();
    },
  });
}

function respostaJson(status, corpo, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => corpo,
    body: null,
  };
}

beforeEach(() => {
  mocks.irParaLogin.mockReset();
  mocks.getToken.mockReset().mockReturnValue("token-teste");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamChat", () => {
  it("faz POST com Bearer, envia o contexto e repassa os eventos parseados", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: streamDe([
        'event: meta\ndata: {"requestId":"r1","modelo":"m"}\n\n',
        'event: delta\ndata: {"texto":"olá"}\n\n',
        'event: delta\ndata: {"texto":" mundo"}\n\n',
        'event: fim\ndata: {"uso":{"entrada":1,"saida":2}}\n\n',
      ]),
    });
    vi.stubGlobal("fetch", fetchMock);

    const eventos = [];
    await streamChat({
      mensagens: [{ role: "user", content: "oi" }],
      contexto: { clienteId: 1, clienteContaId: 2 },
      onEvento: (evento, dados) => eventos.push([evento, dados]),
    });

    const [url, opcoes] = fetchMock.mock.calls[0];
    expect(url).toBe("http://api.test/chat-ia/mensagens");
    expect(opcoes.method).toBe("POST");
    expect(opcoes.headers.Authorization).toBe("Bearer token-teste");
    expect(opcoes.headers.Accept).toBe("text/event-stream");
    expect(JSON.parse(opcoes.body)).toEqual({
      mensagens: [{ role: "user", content: "oi" }],
      contexto: { clienteId: 1, clienteContaId: 2 },
    });

    expect(eventos).toEqual([
      ["meta", { requestId: "r1", modelo: "m" }],
      ["delta", { texto: "olá" }],
      ["delta", { texto: " mundo" }],
      ["fim", { uso: { entrada: 1, saida: 2 } }],
    ]);
  });

  it("401 chama irParaLogin e lança ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respostaJson(401, { ok: false, code: "nao_autenticado", erro: "x" })));

    await expect(
      streamChat({ mensagens: [{ role: "user", content: "oi" }], onEvento: () => {} })
    ).rejects.toMatchObject({ name: "ApiError", status: 401 });
    expect(mocks.irParaLogin).toHaveBeenCalledTimes(1);
  });

  it("sem token chama irParaLogin sem bater no fetch", async () => {
    mocks.getToken.mockReturnValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      streamChat({ mensagens: [{ role: "user", content: "oi" }], onEvento: () => {} })
    ).rejects.toMatchObject({ name: "ApiError", status: 401 });
    expect(mocks.irParaLogin).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("429 expõe retryAfter a partir do header Retry-After", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        respostaJson(429, { ok: false, code: "LIMITE_MENSAGENS_CHAT", erro: "Muitas mensagens." }, { "Retry-After": "7" })
      )
    );

    let capturado = null;
    try {
      await streamChat({ mensagens: [{ role: "user", content: "oi" }], onEvento: () => {} });
    } catch (err) {
      capturado = err;
    }
    expect(capturado).toMatchObject({ name: "ApiError", status: 429, retryAfter: 7 });
  });

  it("503 CHAT_IA_DESATIVADO vira 'Chat indisponível'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(respostaJson(503, { ok: false, code: "CHAT_IA_DESATIVADO", erro: "desligado" }))
    );

    await expect(
      streamChat({ mensagens: [{ role: "user", content: "oi" }], onEvento: () => {} })
    ).rejects.toMatchObject({ name: "ApiError", status: 503, codigo: "CHAT_IA_DESATIVADO", message: "Chat indisponível" });
  });

  it("AbortError permanece AbortError (silencioso), não vira ApiError", async () => {
    const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));

    await expect(
      streamChat({ mensagens: [{ role: "user", content: "oi" }], onEvento: () => {} })
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
