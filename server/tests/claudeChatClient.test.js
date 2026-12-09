// server/tests/claudeChatClient.test.js
//
// Testes do client de chat streaming (server/services/ai/claudeChatClient.js).
// Sem framework (padrão do repo) e sem rede externa:
//  - a maioria dos casos usa `_deps.fetch` falso devolvendo um ReadableStream
//    montado a partir de chunks (permite partir frames e bytes multibyte);
//  - timeout/aborto usam um http.createServer local + `fetch` nativo real,
//    como o caso 12f de claudeClient.test.js.
//
// O processo PRECISA terminar sozinho: timers, listeners e sockets são limpos.

const assert = require("assert");
const http = require("http");

const {
  streamMensagem,
  resolverConfigChat,
  ErroChatLlm,
  _deps,
} = require("../services/ai/claudeChatClient");
const { DEFAULT_MODEL } = require("../services/ai/claudeClient");

const fetchNativo = globalThis.fetch;
const stubFetch = _deps.fetch;

const ENV = {
  AI_CHAT_API_KEY: "chat-key",
  AI_CHAT_MODEL: "claude-haiku-4-5-20251001",
};

let chamadas = [];
let roteiro = [];

// Stub padrão: consome um roteiro de funções (uma por chamada esperada).
_deps.fetch = async (url, init) => {
  chamadas.push({ url, init, body: JSON.parse(init.body) });
  const passo = roteiro.shift();
  if (!passo) throw new Error("fetch chamado mais vezes que o roteiro previa");
  return passo(init);
};

function reset(passos) {
  chamadas = [];
  roteiro = (passos || []).slice();
}

// ── montagem de SSE ─────────────────────────────────────────────────────────
function frame(evento, dados) {
  return "event: " + evento + "\ndata: " + JSON.stringify(dados) + "\n\n";
}

function sseTexto(trechos, opts) {
  const o = opts || {};
  const model = o.model || ENV.AI_CHAT_MODEL;
  const entrada = o.input_tokens != null ? o.input_tokens : 10;
  const saida = o.output_tokens != null ? o.output_tokens : 7;
  const stop = o.stop_reason || "end_turn";
  let s = "";
  s += frame("message_start", {
    type: "message_start",
    message: {
      id: "msg_teste",
      type: "message",
      role: "assistant",
      model,
      content: [],
      usage: { input_tokens: entrada, output_tokens: 0 },
    },
  });
  s += frame("content_block_start", {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  });
  for (const t of trechos) {
    s += frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: t },
    });
  }
  s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
  s += frame("message_delta", {
    type: "message_delta",
    delta: { stop_reason: stop },
    usage: { output_tokens: saida },
  });
  s += frame("message_stop", { type: "message_stop" });
  return s;
}

function respostaSse(conteudo, opts) {
  const o = opts || {};
  const status = o.status || 200;
  const chunks =
    typeof conteudo === "string"
      ? [new TextEncoder().encode(conteudo)]
      : conteudo;
  const body = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    body,
  };
}

function respostaErro(status, mensagem) {
  return {
    ok: false,
    status,
    headers: { get: () => null },
    json: async () => ({
      type: "error",
      error: { type: "invalid_request_error", message: mensagem || "erro" },
    }),
  };
}

// Divide a string em N chunks de bytes (pode partir frame e multibyte).
function fatiarBytes(texto, pontos) {
  const buf = Buffer.from(texto, "utf8");
  const ordenados = Array.from(new Set(pontos))
    .filter((p) => p > 0 && p < buf.length)
    .sort((a, b) => a - b);
  const partes = [];
  let inicio = 0;
  for (const p of ordenados) {
    partes.push(new Uint8Array(buf.subarray(inicio, p)));
    inicio = p;
  }
  partes.push(new Uint8Array(buf.subarray(inicio)));
  return partes;
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

let falhas = 0;
async function check(nome, fn) {
  try {
    await fn();
    console.log("  ✓ " + nome);
  } catch (e) {
    falhas++;
    console.error("  ✗ " + nome + "\n    " + (e.stack || e.message));
  }
}

function capturarErro(fn) {
  return fn().then(
    () => {
      throw new Error("esperava ErroChatLlm, mas resolveu");
    },
    (e) => e
  );
}

(async () => {
  console.log("claudeChatClient / streaming + tool use");

  // ── texto simples ─────────────────────────────────────────────────────────
  await check("texto: onTexto na ordem, conteudo e usoTokens corretos", async () => {
    reset([() => respostaSse(sseTexto(["Olá", ", ", "mundo"]))]);
    const trechos = [];
    const r = await streamMensagem({
      system: "S",
      messages: [{ role: "user", content: "oi" }],
      env: ENV,
      onTexto: (t) => trechos.push(t),
    });
    assert.deepStrictEqual(trechos, ["Olá", ", ", "mundo"]);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.stopReason, "end_turn");
    assert.deepStrictEqual(r.conteudo, [{ type: "text", text: "Olá, mundo" }]);
    assert.deepStrictEqual(r.usoTokens, { entrada: 10, saida: 7 });
    assert.strictEqual(r.model, ENV.AI_CHAT_MODEL);
  });

  // ── tool_use ──────────────────────────────────────────────────────────────
  await check("tool_use: input_json_delta em 3 pedaços vira input objeto", async () => {
    let s = "";
    s += frame("message_start", {
      type: "message_start",
      message: { model: ENV.AI_CHAT_MODEL, usage: { input_tokens: 20, output_tokens: 0 } },
    });
    s += frame("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_1", name: "buscar_cliente" },
    });
    s += frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '{"clienteId":' },
    });
    s += frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: " 42" },
    });
    s += frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: "}" },
    });
    s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
    s += frame("message_delta", {
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
      usage: { output_tokens: 9 },
    });
    s += frame("message_stop", { type: "message_stop" });

    reset([() => respostaSse(s)]);
    const r = await streamMensagem({
      messages: [{ role: "user", content: "acha o cliente" }],
      tools: [
        { name: "buscar_cliente", description: "d", input_schema: { type: "object" } },
      ],
      env: ENV,
    });
    assert.strictEqual(r.stopReason, "tool_use");
    assert.deepStrictEqual(r.conteudo, [
      { type: "tool_use", id: "toolu_1", name: "buscar_cliente", input: { clienteId: 42 } },
    ]);
    assert.deepStrictEqual(r.usoTokens, { entrada: 20, saida: 9 });
  });

  await check("tool_use sem deltas → input {}", async () => {
    let s = "";
    s += frame("message_start", { type: "message_start", message: { usage: { input_tokens: 1 } } });
    s += frame("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t", name: "n" },
    });
    s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
    s += frame("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" } });
    s += frame("message_stop", { type: "message_stop" });
    reset([() => respostaSse(s)]);
    const r = await streamMensagem({ messages: [], env: ENV });
    assert.deepStrictEqual(r.conteudo, [{ type: "tool_use", id: "t", name: "n", input: {} }]);
  });

  await check("texto + tool_use no mesmo turno, na ordem", async () => {
    let s = "";
    s += frame("message_start", { type: "message_start", message: { usage: { input_tokens: 3 } } });
    s += frame("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
    s += frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "Vou buscar." },
    });
    s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
    s += frame("content_block_start", {
      type: "content_block_start",
      index: 1,
      content_block: { type: "tool_use", id: "tu", name: "tool_x" },
    });
    s += frame("content_block_delta", {
      type: "content_block_delta",
      index: 1,
      delta: { type: "input_json_delta", partial_json: '{"a":1}' },
    });
    s += frame("content_block_stop", { type: "content_block_stop", index: 1 });
    s += frame("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" } });
    s += frame("message_stop", { type: "message_stop" });

    reset([() => respostaSse(s)]);
    const trechos = [];
    const r = await streamMensagem({ messages: [], env: ENV, onTexto: (t) => trechos.push(t) });
    assert.deepStrictEqual(trechos, ["Vou buscar."]);
    assert.deepStrictEqual(r.conteudo, [
      { type: "text", text: "Vou buscar." },
      { type: "tool_use", id: "tu", name: "tool_x", input: { a: 1 } },
    ]);
  });

  // ── chunking / UTF-8 ──────────────────────────────────────────────────────
  await check("frame partido no meio de data: e acentuação partida entre chunks", async () => {
    const texto = "café ção";
    const s = sseTexto([texto]);
    const buf = Buffer.from(s, "utf8");
    const inicioCedilha = buf.indexOf(Buffer.from("ç", "utf8"));
    const pontos = [5, inicioCedilha + 1, Math.floor(buf.length * 0.55)];
    const chunks = fatiarBytes(s, pontos);
    assert.ok(chunks.length >= 3, "deveria ter vários chunks");

    reset([() => respostaSse(chunks)]);
    const trechos = [];
    const r = await streamMensagem({ messages: [], env: ENV, onTexto: (t) => trechos.push(t) });
    assert.strictEqual(trechos.join(""), texto);
    assert.strictEqual(r.conteudo[0].text, texto);
  });

  await check("ping e comentário SSE são ignorados", async () => {
    let s = "";
    s += ": comentário de heartbeat\n\n";
    s += frame("ping", { type: "ping" });
    s += sseTexto(["ok"]);
    reset([() => respostaSse(s)]);
    const r = await streamMensagem({ messages: [], env: ENV });
    assert.deepStrictEqual(r.conteudo, [{ type: "text", text: "ok" }]);
  });

  // ── erros de stream ───────────────────────────────────────────────────────
  await check("evento error → ERRO_STREAM com .tipo", async () => {
    let s = frame("message_start", { type: "message_start", message: { usage: {} } });
    s += frame("error", {
      type: "error",
      error: { type: "overloaded_error", message: "sobrecarregado" },
    });
    reset([() => respostaSse(s)]);
    const e = await capturarErro(() => streamMensagem({ messages: [], env: ENV }));
    assert.ok(e instanceof ErroChatLlm);
    assert.strictEqual(e.codigo, "ERRO_STREAM");
    assert.strictEqual(e.tipo, "overloaded_error");
  });

  await check("stream sem message_stop → STREAM_INCOMPLETO", async () => {
    let s = frame("message_start", { type: "message_start", message: { usage: {} } });
    s += frame("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
    s += frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "parcial" },
    });
    reset([() => respostaSse(s)]);
    const e = await capturarErro(() => streamMensagem({ messages: [], env: ENV }));
    assert.strictEqual(e.codigo, "STREAM_INCOMPLETO");
    assert.strictEqual(e.bytesRecebidos, true, "texto já havia sido emitido");
  });

  await check("JSON de tool inválido → JSON_TOOL_INVALIDO", async () => {
    let s = frame("message_start", { type: "message_start", message: { usage: {} } });
    s += frame("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t", name: "n" },
    });
    s += frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: "{quebrado" },
    });
    s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
    reset([() => respostaSse(s)]);
    const e = await capturarErro(() => streamMensagem({ messages: [], env: ENV }));
    assert.strictEqual(e.codigo, "JSON_TOOL_INVALIDO");
  });

  // ── HTTP / configuração ───────────────────────────────────────────────────
  await check("HTTP 429 e 500 → HTTP_<status> e fetch chamado UMA vez", async () => {
    for (const status of [429, 500]) {
      reset([() => respostaErro(status, "limite")]);
      const e = await capturarErro(() => streamMensagem({ messages: [], env: ENV }));
      assert.strictEqual(e.codigo, "HTTP_" + status);
      assert.strictEqual(chamadas.length, 1, "não pode haver retry");
    }
  });

  await check("SEM_CHAVE não chama fetch", async () => {
    reset([]);
    const e = await capturarErro(() => streamMensagem({ messages: [], env: {} }));
    assert.ok(e instanceof ErroChatLlm);
    assert.strictEqual(e.codigo, "SEM_CHAVE");
    assert.strictEqual(chamadas.length, 0);
  });

  await check("AI_CHAT_BASE_URL http externo → CONFIG_INVALIDA sem fetch e sem vazar a URL", async () => {
    reset([]);
    const e = await capturarErro(() =>
      streamMensagem({
        messages: [],
        env: { AI_CHAT_BASE_URL: "http://gateway.interno/v1", AI_CHAT_API_KEY: "gk" },
      })
    );
    assert.ok(e instanceof ErroChatLlm);
    assert.strictEqual(e.codigo, "CONFIG_INVALIDA");
    assert.strictEqual(chamadas.length, 0, "não pode chamar fetch");
    assert.ok(!e.message.includes("gateway.interno"), "mensagem não pode vazar a URL");
  });

  await check("AI_CHAT_BASE_URL inválida ou esquema não permitido → CONFIG_INVALIDA sem fetch", async () => {
    for (const base of ["nao-e-uma-url", "ftp://gw/v1", "ws://gw/v1"]) {
      reset([]);
      const e = await capturarErro(() =>
        streamMensagem({
          messages: [],
          env: { AI_CHAT_BASE_URL: base, AI_CHAT_API_KEY: "gk" },
        })
      );
      assert.ok(e instanceof ErroChatLlm, base);
      assert.strictEqual(e.codigo, "CONFIG_INVALIDA", base);
      assert.strictEqual(chamadas.length, 0, base + ": não pode chamar fetch");
      assert.ok(!e.message.includes(base), "mensagem não pode vazar a URL");
    }
  });

  await check("AI_CHAT_BASE_URL http local (localhost/127.0.0.1/::1) é permitido", async () => {
    for (const base of ["http://localhost:8080/v1", "http://127.0.0.1:8080/v1", "http://[::1]:8080/v1"]) {
      reset([() => respostaSse(sseTexto(["ok"]))]);
      await streamMensagem({
        messages: [],
        env: { AI_CHAT_BASE_URL: base, AI_CHAT_API_KEY: "gk" },
      });
      assert.strictEqual(chamadas.length, 1, base);
      assert.strictEqual(chamadas[0].url, base + "/messages", base);
    }
  });

  await check("redirect: fetch exige redirect error e 3xx não é seguido", async () => {
    reset([() => respostaErro(302, "movido")]);
    const e = await capturarErro(() => streamMensagem({ messages: [], env: ENV }));
    assert.strictEqual(chamadas[0].init.redirect, "error");
    assert.strictEqual(e.codigo, "HTTP_302");

    reset([() => { throw new TypeError("Failed to fetch (redirect)"); }]);
    const e2 = await capturarErro(() => streamMensagem({ messages: [], env: ENV }));
    assert.strictEqual(chamadas.length, 1);
    assert.strictEqual(e2.codigo, "REDE");
  });

  await check("resolverConfigChat: precedência AI_CHAT_* e fallback ANTHROPIC_*", () => {
    const ANTHROPIC = { url: "https://api.anthropic.com/v1/messages", gateway: false };
    const comChat = resolverConfigChat({
      AI_CHAT_API_KEY: "ck",
      ANTHROPIC_API_KEY: "ak",
      AI_CHAT_MODEL: "m1",
      ANTHROPIC_MODEL: "m2",
    });
    assert.deepStrictEqual(comChat, { apiKey: "ck", model: "m1", ...ANTHROPIC });

    const soAnthropic = resolverConfigChat({
      ANTHROPIC_API_KEY: "ak",
      ANTHROPIC_MODEL: "m2",
    });
    assert.deepStrictEqual(soAnthropic, { apiKey: "ak", model: "m2", ...ANTHROPIC });

    const vazio = resolverConfigChat({});
    assert.deepStrictEqual(vazio, { apiKey: null, model: DEFAULT_MODEL, ...ANTHROPIC });
  });

  await check("corpo: stream, tools, system, histórico multi-turno e sem temperature p/ modelo novo", async () => {
    const msgs = [
      { role: "user", content: "primeira" },
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "resultado" }],
      },
    ];
    const tools = [
      { name: "x", description: "d", input_schema: { type: "object", properties: {} } },
    ];
    reset([() => respostaSse(sseTexto(["ok"], { model: "claude-sonnet-5-5" }))]);
    await streamMensagem({
      system: "SYS",
      messages: msgs,
      tools,
      temperature: 0.2,
      env: { AI_CHAT_API_KEY: "k", AI_CHAT_MODEL: "claude-sonnet-5-5" },
    });
    const body = chamadas[0].body;
    assert.strictEqual(body.stream, true);
    assert.strictEqual(body.model, "claude-sonnet-5-5");
    assert.strictEqual(body.system, "SYS");
    assert.deepStrictEqual(body.messages, msgs);
    assert.deepStrictEqual(body.tools, tools);
    assert.ok(!("temperature" in body), "temperature foi enviado a modelo que não aceita");
    assert.strictEqual(chamadas[0].init.headers["x-api-key"], "k");
    assert.strictEqual(chamadas[0].init.headers["anthropic-version"], "2023-06-01");
  });

  await check("corpo: temperature vai para modelo que aceita e tools vazio não é enviado", async () => {
    reset([() => respostaSse(sseTexto(["ok"]))]);
    await streamMensagem({
      messages: [{ role: "user", content: "oi" }],
      tools: [],
      temperature: 0.15,
      env: ENV,
    });
    const body = chamadas[0].body;
    assert.strictEqual(body.temperature, 0.15);
    assert.ok(!("tools" in body), "tools vazio não deve ser enviado");
    assert.strictEqual(body.max_tokens, 2048);
  });

  await check("AI_CHAT_API_KEY tem precedência no header enviado", async () => {
    reset([() => respostaSse(sseTexto(["ok"]))]);
    await streamMensagem({
      messages: [],
      env: {
        AI_CHAT_API_KEY: "prevalece",
        ANTHROPIC_API_KEY: "ignorada",
        AI_CHAT_MODEL: "claude-haiku-4-5-20251001",
      },
    });
    assert.strictEqual(chamadas[0].init.headers["x-api-key"], "prevalece");
  });

  // ── gateway compatível (OpenCode Go) ──────────────────────────────────────
  await check("gateway: AI_CHAT_BASE_URL troca a URL e NÃO usa ANTHROPIC_API_KEY/MODEL", () => {
    const g = resolverConfigChat({
      AI_CHAT_BASE_URL: "https://opencode.ai/inference/go/anthropic/v1/",
      ANTHROPIC_API_KEY: "ak",
      ANTHROPIC_MODEL: "m2",
    });
    assert.deepStrictEqual(g, {
      apiKey: null,
      model: DEFAULT_MODEL,
      url: "https://opencode.ai/inference/go/anthropic/v1/messages",
      gateway: true,
    });
    const g2 = resolverConfigChat({
      AI_CHAT_BASE_URL: "https://gw/v1",
      AI_CHAT_API_KEY: "gk",
      AI_CHAT_MODEL: "deepseek-v4.1-flash",
    });
    assert.strictEqual(g2.apiKey, "gk");
    assert.strictEqual(g2.model, "deepseek-v4.1-flash");
  });

  await check("gateway: fetch na URL do gateway com x-opencode-session e user-agent", async () => {
    reset([() => respostaSse(sseTexto(["ok"]))]);
    await streamMensagem({
      messages: [{ role: "user", content: "oi" }],
      sessaoId: "sessao-123",
      env: { AI_CHAT_BASE_URL: "https://gw/v1", AI_CHAT_API_KEY: "gk", AI_CHAT_MODEL: "deepseek-v4.1-flash" },
    });
    assert.strictEqual(chamadas[0].url, "https://gw/v1/messages");
    assert.strictEqual(chamadas[0].init.headers["x-api-key"], "gk");
    assert.strictEqual(chamadas[0].init.headers["x-opencode-session"], "sessao-123");
    assert.ok(chamadas[0].init.headers["user-agent"]);
  });

  await check("Anthropic direta: sem headers de gateway mesmo com sessaoId", async () => {
    reset([() => respostaSse(sseTexto(["ok"]))]);
    await streamMensagem({ messages: [], sessaoId: "s", env: ENV });
    assert.strictEqual(chamadas[0].url, "https://api.anthropic.com/v1/messages");
    assert.ok(!("x-opencode-session" in chamadas[0].init.headers));
  });

  await check("thinking: preservado intacto no conteudo, nunca vai para onTexto", async () => {
    let s = "";
    s += frame("message_start", { type: "message_start", message: { model: "m", usage: { input_tokens: 5 } } });
    s += frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "penso " } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "logo existo" } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } });
    s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
    s += frame("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "x" } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{}" } });
    s += frame("content_block_stop", { type: "content_block_stop", index: 1 });
    s += frame("content_block_start", { type: "content_block_start", index: 2, content_block: { type: "bloco_futuro" } });
    s += frame("content_block_stop", { type: "content_block_stop", index: 2 });
    s += frame("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 3 } });
    s += frame("message_stop", { type: "message_stop" });
    reset([() => respostaSse(s)]);
    const trechos = [];
    const r = await streamMensagem({ messages: [], env: ENV, onTexto: (t) => trechos.push(t) });
    assert.deepStrictEqual(trechos, []);
    assert.deepStrictEqual(r.conteudo, [
      { type: "thinking", thinking: "penso logo existo", signature: "sig" },
      { type: "tool_use", id: "t1", name: "x", input: {} },
    ]);
  });

  await check("redacted_thinking: preservado no conteudo com data idêntico", async () => {
    const blob = "EmBvYmxvY2FkbyBlbmNyaXB0YWRv+abc/def==";
    let s = "";
    s += frame("message_start", { type: "message_start", message: { model: "m", usage: { input_tokens: 4 } } });
    s += frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", data: blob } });
    s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
    s += frame("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "ok" } });
    s += frame("content_block_stop", { type: "content_block_stop", index: 1 });
    s += frame("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } });
    s += frame("message_stop", { type: "message_stop" });
    reset([() => respostaSse(s)]);
    const r = await streamMensagem({ messages: [], env: ENV });
    assert.deepStrictEqual(r.conteudo, [
      { type: "redacted_thinking", data: blob },
      { type: "text", text: "ok" },
    ]);
    assert.strictEqual(r.conteudo[0].data, blob, "data deve ser idêntico ao recebido");
  });

  await check("thinking: signature_delta em vários fragmentos concatena byte a byte", async () => {
    const partes = ["assin", "atura-", "αβ", "-fim"];
    let s = "";
    s += frame("message_start", { type: "message_start", message: { model: "m", usage: { input_tokens: 2 } } });
    s += frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "penso" } });
    for (const p of partes) {
      s += frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: p } });
    }
    s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
    s += frame("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } });
    s += frame("message_stop", { type: "message_stop" });
    reset([() => respostaSse(s)]);
    const r = await streamMensagem({ messages: [], env: ENV });
    assert.deepStrictEqual(r.conteudo, [
      { type: "thinking", thinking: "penso", signature: partes.join("") },
    ]);
    assert.strictEqual(r.conteudo[0].signature, partes.join(""), "assinatura deve ser a concatenação exata");
  });

  await check("bloco desconhecido entre thinking e tool_use é descartado sem quebrar a ordem", async () => {
    let s = "";
    s += frame("message_start", { type: "message_start", message: { model: "m", usage: { input_tokens: 6 } } });
    s += frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "raciocínio" } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } });
    s += frame("content_block_stop", { type: "content_block_stop", index: 0 });
    s += frame("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "bloco_futuro", extra: "x" } });
    s += frame("content_block_stop", { type: "content_block_stop", index: 1 });
    s += frame("content_block_start", { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tu_ok", name: "buscar" } });
    s += frame("content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"a":1}' } });
    s += frame("content_block_stop", { type: "content_block_stop", index: 2 });
    s += frame("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 3 } });
    s += frame("message_stop", { type: "message_stop" });
    reset([() => respostaSse(s)]);
    const r = await streamMensagem({ messages: [], env: ENV });
    assert.deepStrictEqual(r.conteudo, [
      { type: "thinking", thinking: "raciocínio", signature: "sig" },
      { type: "tool_use", id: "tu_ok", name: "buscar", input: { a: 1 } },
    ]);
  });

  // ── timeouts e aborto com servidor HTTP real ──────────────────────────────
  async function subirServidor(handler) {
    const sockets = new Set();
    const srv = http.createServer(handler);
    srv.on("connection", (s) => {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const porta = srv.address().port;
    return {
      porta,
      async fechar() {
        _deps.fetch = stubFetch;
        for (const s of sockets) s.destroy();
        await new Promise((r) => srv.close(r));
      },
    };
  }

  await check("TIMEOUT_OCIOSO: manda eventos e para → bytesRecebidos true", async () => {
    const srv = await subirServidor((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      res.write(frame("message_start", { type: "message_start", message: { usage: { input_tokens: 1 } } }));
      res.write(
        frame("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        })
      );
      res.write(
        frame("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "oi" },
        })
      );
      // e daqui em diante nunca mais manda nada (nem fecha)
    });
    _deps.fetch = (url, init) => fetchNativo("http://127.0.0.1:" + srv.porta + "/", init);
    const trechos = [];
    try {
      const e = await capturarErro(() =>
        streamMensagem({
          messages: [],
          env: ENV,
          onTexto: (t) => trechos.push(t),
          timeoutPrimeiroByteMs: 1000,
          timeoutOciosoMs: 150,
        })
      );
      assert.ok(e instanceof ErroChatLlm);
      assert.strictEqual(e.codigo, "TIMEOUT_OCIOSO");
      assert.strictEqual(e.bytesRecebidos, true);
      assert.deepStrictEqual(trechos, ["oi"]);
    } finally {
      await srv.fechar();
    }
  });

  await check("TIMEOUT_PRIMEIRO_BYTE: servidor não responde", async () => {
    const srv = await subirServidor(() => {
      // segura a requisição sem escrever nada
    });
    _deps.fetch = (url, init) => fetchNativo("http://127.0.0.1:" + srv.porta + "/", init);
    try {
      const e = await capturarErro(() =>
        streamMensagem({
          messages: [],
          env: ENV,
          timeoutPrimeiroByteMs: 150,
          timeoutOciosoMs: 1000,
        })
      );
      assert.ok(e instanceof ErroChatLlm);
      assert.strictEqual(e.codigo, "TIMEOUT_PRIMEIRO_BYTE");
      assert.strictEqual(e.bytesRecebidos, false);
    } finally {
      await srv.fechar();
    }
  });

  await check("ABORTADO: aborto do chamador no meio do stream", async () => {
    const srv = await subirServidor((req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      res.write(
        frame("message_start", {
          type: "message_start",
          message: { usage: { input_tokens: 1 } },
        })
      );
      // segura aberto
    });
    _deps.fetch = (url, init) => fetchNativo("http://127.0.0.1:" + srv.porta + "/", init);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 100);
    try {
      const e = await capturarErro(() =>
        streamMensagem({
          messages: [],
          env: ENV,
          signal: ctrl.signal,
          timeoutPrimeiroByteMs: 2000,
          timeoutOciosoMs: 2000,
        })
      );
      assert.ok(e instanceof ErroChatLlm);
      assert.strictEqual(e.codigo, "ABORTADO");
    } finally {
      clearTimeout(t);
      await srv.fechar();
    }
  });

  // Restaura o stub para não vazar estado entre arquivos (o run-all usa spawn,
  // mas manter a disciplina ajuda a rodar isolado).
  _deps.fetch = stubFetch;

  if (falhas) {
    console.error("\n" + falhas + " falha(s)");
    process.exitCode = 1;
    return;
  }
  console.log("\n✓ claudeChatClient ok");
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  _deps.fetch = stubFetch;
  process.exitCode = 1;
});
