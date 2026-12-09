// server/tests/chatIaOrquestrador.test.js
//
// Orquestrador do Chat de IA (laço de tool use) + controller SSE.
// Cliente LLM e tools são falsos; banco mockado por marcador SQL (mesmo mundo
// de chatIaAutorizacao.test.js, reduzido). Sem rede externa: o teste SSE sobe
// um express local em porta 0.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const express = require("express");
const pool = require("../config/database");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

const { executarConversa } = require("../services/chatIa/orquestrador");
const { criarRegistro } = require("../services/chatIa/tools");
const controller = require("../controllers/chatIaController");

// ── mundo ──
const CLIENTES = {
  1: { id: 1, slug: "cli-1", nome: "Cliente Um", ativo: true },
  2: { id: 2, slug: "cli-2", nome: "Cliente Segredo", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200 };
const MEMBROS = { 10: [100], 20: [200] };
const log = [];
const acessa = (u, c) => (MEMBROS[u] || []).includes(CLIENTE_SQUAD[c]);
function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  log.push(q);
  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) { const c = Object.values(CLIENTES).find((x) => x.slug === params[0]); return { rows: c ? [c] : [] }; }
  if (q.includes("authz:RESOLVE_CLIENTE_ID")) { const c = CLIENTES[Number(params[0])]; return { rows: c ? [c] : [] }; }
  if (q.includes("authz:CAN_ACCESS_ADMIN")) return { rows: CLIENTES[Number(params[0])] ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("chatIa:CONTAS_MELI_DO_CLIENTE")) return { rows: [{ id: Number(params[0]) * 100 + 1, nome: "Loja", external_account_id: "1", is_primary: true, ativo: true }] };
  if (q.includes("chatIa:CONTA_POR_ID")) {
    const id = Number(params[0]);
    return { rows: [{ id, cliente_id: Math.floor(id / 100), marketplace: "meli", ativo: true, nome: `Conta ${id}`, external_account_id: "1", is_primary: true }] };
  }
  if (q.includes("dados:")) return { rows: [{ valor: 123 }] };
  return { rows: [] };
}

const toolVendas = {
  nome: "vendas_teste",
  descricao: "Tool de teste do orquestrador.",
  escopo: "cliente",
  schema: {
    type: "object", additionalProperties: false,
    properties: { cliente: { type: "string" }, contaId: { type: "integer" } },
    required: ["cliente"],
  },
  async executar({ cliente }, deps) {
    const { rows } = await deps.db.query("/* dados:VENDAS */ SELECT 1", [cliente.id]);
    return { cliente: cliente.slug, faturamento: rows[0].valor, lucro: null };
  },
};
const registro = criarRegistro([[toolVendas]]);
const gestorA = { id: 10, role: "membro" };

class ErroChatLlm extends Error {
  constructor(codigo) { super(codigo); this.name = "ErroChatLlm"; this.codigo = codigo; }
}

function textoResp(texto, uso = { entrada: 10, saida: 5 }) {
  return { ok: true, stopReason: "end_turn", conteudo: [{ type: "text", text: texto }], usoTokens: uso, model: "modelo-teste" };
}
function toolResp(id, input) {
  return { ok: true, stopReason: "tool_use", conteudo: [{ type: "text", text: "Vou consultar." }, { type: "tool_use", id, name: "vendas_teste", input }], usoTokens: { entrada: 7, saida: 3 }, model: "modelo-teste" };
}

// streamMensagem falso: roteiro de respostas; registra chamadas.
function fakeStream(roteiro) {
  const chamadas = [];
  const fn = async (opts) => {
    chamadas.push({ ...opts, messages: JSON.parse(JSON.stringify(opts.messages)) });
    const passo = roteiro[Math.min(chamadas.length - 1, roteiro.length - 1)];
    return passo(opts);
  };
  fn.chamadas = chamadas;
  return fn;
}
const comDeltas = (partes, resp) => async (opts) => { for (const p of partes) opts.onTexto(p); return resp; };

function coletor() {
  const eventos = [];
  const emitir = (evento, dados) => eventos.push({ evento, dados });
  emitir.eventos = eventos;
  emitir.nomes = () => eventos.map((e) => e.evento);
  return emitir;
}

async function run() {
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  try {
    // 1. resposta simples
    {
      const emitir = coletor();
      const stream = fakeStream([comDeltas(["Olá", ", tudo bem?"], textoResp("Olá, tudo bem?"))]);
      const r = await executarConversa({ mensagens: [{ role: "user", content: "oi" }], user: gestorA, emitir }, { streamMensagem: stream, registro });
      ok("simples: deltas na ordem", emitir.eventos.filter((e) => e.evento === "delta").map((e) => e.dados.texto).join("") === "Olá, tudo bem?");
      ok("simples: termina com fim e uso", emitir.nomes().at(-1) === "fim" && emitir.eventos.at(-1).dados.uso.entrada === 10);
      ok("simples: status ok, 0 voltas", r.status === "ok" && r.voltas === 0);
      ok("simples: tools enviadas ao modelo", stream.chamadas[0].tools.length === 1 && stream.chamadas[0].tools[0].name === "vendas_teste");
      ok("simples: system tem a data", /Hoje é \d{4}-\d{2}-\d{2}/.test(stream.chamadas[0].system));
    }

    // 2. laço com tool
    {
      const emitir = coletor();
      log.length = 0;
      const stream = fakeStream([async () => toolResp("tu_1", { cliente: "cli-1" }), comDeltas(["Faturou 123."], textoResp("Faturou 123."))]);
      const r = await executarConversa({ mensagens: [{ role: "user", content: "vendas do cli-1" }], user: gestorA, emitir }, { streamMensagem: stream, registro });
      ok("laço: 2 chamadas ao modelo", stream.chamadas.length === 2);
      ok("laço: eventos tool_inicio → tool_fim ok", JSON.stringify(emitir.nomes()) === JSON.stringify(["tool_inicio", "tool_fim", "delta", "fim"]));
      ok("laço: tool_fim sem conteúdo", JSON.stringify(emitir.eventos[1].dados) === JSON.stringify({ id: "tu_1", nome: "vendas_teste", ok: true }));
      const hist = stream.chamadas[1].messages;
      ok("laço: histórico tem assistant com tool_use", hist[1].role === "assistant" && hist[1].content.some((b) => b.type === "tool_use" && b.id === "tu_1"));
      const tr = hist[2].content[0];
      ok("laço: tool_result com tool_use_id", hist[2].role === "user" && tr.type === "tool_result" && tr.tool_use_id === "tu_1" && !tr.is_error);
      ok("laço: tool_result preserva null", JSON.parse(tr.content).lucro === null && JSON.parse(tr.content).faturamento === 123);
      ok("laço: uso somado das 2 chamadas", r.uso.entrada === 17 && r.uso.saida === 8);
      ok("laço: resumo da tool para log", r.tools.length === 1 && r.tools[0].nome === "vendas_teste" && r.tools[0].ok === true);
      ok("laço: 1 volta", r.voltas === 1);
    }

    // 3. negação: modelo pede cliente de outra carteira
    {
      const emitir = coletor();
      log.length = 0;
      const stream = fakeStream([async () => toolResp("tu_x", { cliente: "cli-2" }), async () => textoResp("Não encontrei.")]);
      const r = await executarConversa({ mensagens: [{ role: "user", content: "vendas do cli-2" }], user: gestorA, emitir }, { streamMensagem: stream, registro });
      const fimTool = emitir.eventos.find((e) => e.evento === "tool_fim");
      ok("negação: tool_fim ok:false com código", fimTool.dados.ok === false && fimTool.dados.erro === "CLIENTE_FORA_DA_CARTEIRA");
      ok("negação: nenhum SELECT de dados", !log.some((q) => q.includes("dados:")));
      const tr = stream.chamadas[1].messages[2].content[0];
      ok("negação: tool_result is_error", tr.is_error === true && JSON.parse(tr.content).erro === "CLIENTE_FORA_DA_CARTEIRA");
      ok("negação: resposta não contém nome do cliente negado", !tr.content.includes("Segredo"));
      ok("negação: log guarda o código", r.tools[0].codigo === "CLIENTE_FORA_DA_CARTEIRA");
    }

    // 4. args adversariais (userId) → rejeitados antes da autorização
    {
      const emitir = coletor();
      log.length = 0;
      const stream = fakeStream([async () => toolResp("tu_a", { cliente: "cli-2", userId: 20 }), async () => textoResp("ok")]);
      await executarConversa({ mensagens: [{ role: "user", content: "x" }], user: gestorA, emitir }, { streamMensagem: stream, registro });
      const fimTool = emitir.eventos.find((e) => e.evento === "tool_fim");
      ok("adversarial: userId nos args → ARGUMENTOS_INVALIDOS", fimTool.dados.erro === "ARGUMENTOS_INVALIDOS");
      ok("adversarial: sem SELECT de dados", !log.some((q) => q.includes("dados:")));
    }

    // 5. limite de voltas
    {
      const emitir = coletor();
      let n = 0;
      const stream = fakeStream([async () => toolResp(`tu_${n++}`, { cliente: "cli-1" })]);
      const r = await executarConversa({ mensagens: [{ role: "user", content: "x" }], user: gestorA, emitir }, { streamMensagem: stream, registro });
      ok("limite: 6 chamadas ao modelo (5 voltas + a que estourou)", stream.chamadas.length === 6);
      ok("limite: 5 voltas executadas", r.voltas === 5 && r.tools.length === 5);
      ok("limite: evento erro LIMITE_FERRAMENTAS", emitir.eventos.some((e) => e.evento === "erro" && e.dados.codigo === "LIMITE_FERRAMENTAS"));
      ok("limite: termina com fim", emitir.nomes().at(-1) === "fim");
    }

    // 6. erro do cliente LLM
    {
      const emitir = coletor();
      const stream = fakeStream([async () => { throw new ErroChatLlm("HTTP_429"); }]);
      const r = await executarConversa({ mensagens: [{ role: "user", content: "x" }], user: gestorA, emitir }, { streamMensagem: stream, registro });
      ok("erro LLM: evento erro IA_OCUPADA", emitir.eventos.some((e) => e.evento === "erro" && e.dados.codigo === "IA_OCUPADA"));
      ok("erro LLM: mensagem sem detalhe técnico", !/HTTP_429/.test(JSON.stringify(emitir.eventos)));
      ok("erro LLM: fim emitido e status erro", emitir.nomes().at(-1) === "fim" && r.status === "erro" && r.codigoLog === "HTTP_429");
    }
    {
      const emitir = coletor();
      const stream = fakeStream([async () => { throw new Error("detalhe interno com dado"); }]);
      await executarConversa({ mensagens: [{ role: "user", content: "x" }], user: gestorA, emitir }, { streamMensagem: stream, registro });
      ok("erro inesperado: ERRO_INTERNO sem vazar mensagem", emitir.eventos.some((e) => e.dados.codigo === "ERRO_INTERNO") && !JSON.stringify(emitir.eventos).includes("detalhe interno"));
    }

    // 7. abort pelo cliente (desconexão no meio do stream)
    {
      const emitir = coletor();
      const desconexao = new AbortController();
      let sinalRecebido = null;
      const stream = fakeStream([async (opts) => {
        sinalRecebido = opts.signal;
        opts.onTexto("parcial");
        desconexao.abort();
        const e = new ErroChatLlm("ABORTADO");
        throw e;
      }]);
      const r = await executarConversa({ mensagens: [{ role: "user", content: "x" }], user: gestorA, emitir, signal: desconexao.signal }, { streamMensagem: stream, registro });
      ok("abort: signal repassado ao cliente LLM foi abortado", sinalRecebido && sinalRecebido.aborted === true);
      ok("abort: status abortado", r.status === "abortado" && r.codigo === "CLIENTE_DESCONECTOU");
      ok("abort: sem evento erro nem fim", !emitir.nomes().includes("erro") && !emitir.nomes().includes("fim"));
    }

    // 8. prazo total
    {
      const emitir = coletor();
      const stream = fakeStream([(opts) => new Promise((_, rej) => {
        opts.signal.addEventListener("abort", () => rej(new ErroChatLlm("ABORTADO")), { once: true });
      })]);
      const r = await executarConversa({ mensagens: [{ role: "user", content: "x" }], user: gestorA, emitir }, { streamMensagem: stream, registro, prazoTotalMs: 60 });
      ok("prazo total: erro PRAZO_EXCEDIDO", emitir.eventos.some((e) => e.evento === "erro" && e.dados.codigo === "PRAZO_EXCEDIDO"));
      ok("prazo total: fim emitido", emitir.nomes().at(-1) === "fim" && r.status === "erro");
    }

    // 9. contexto da tela
    {
      const stream = fakeStream([async () => textoResp("ok")]);
      await executarConversa({ mensagens: [{ role: "user", content: "x" }], contexto: { clienteId: 1, clienteContaId: 101 }, user: gestorA, emitir: coletor() }, { streamMensagem: stream, registro });
      ok("contexto autorizado entra no prompt", stream.chamadas[0].system.includes("Cliente Um")
        && stream.chamadas[0].system.includes('Conta do Mercado Livre aberta: conta 1: "Loja"'));
      ok("prompt do contexto não vaza o id interno da conta", !stream.chamadas[0].system.includes("101"));
      const stream2 = fakeStream([async () => textoResp("ok")]);
      await executarConversa({ mensagens: [{ role: "user", content: "x" }], contexto: { clienteId: 2 }, user: gestorA, emitir: coletor() }, { streamMensagem: stream2, registro });
      ok("contexto fora da carteira NÃO entra no prompt", !stream2.chamadas[0].system.includes("Segredo") && stream2.chamadas[0].system.includes("nenhum cliente aberto"));
      const stream3 = fakeStream([async () => textoResp("ok")]);
      await executarConversa({ mensagens: [{ role: "user", content: "x" }], contexto: { clienteId: 1, clienteContaId: 201 }, user: gestorA, emitir: coletor() }, { streamMensagem: stream3, registro });
      ok("conta de outro cliente no contexto é descartada", stream3.chamadas[0].system.includes("Cliente Um")
        && !stream3.chamadas[0].system.includes("Conta do Mercado Livre aberta") && !stream3.chamadas[0].system.includes("201"));
    }

    // 10. validação do body
    {
      const v = controller.validarBody;
      ok("body: vazio rejeitado", !!v({}).erro);
      ok("body: 21 mensagens rejeitado", !!v({ mensagens: Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "a" })) }).erro);
      ok("body: mensagem > 4000 rejeitada", !!v({ mensagens: [{ role: "user", content: "a".repeat(4001) }] }).erro);
      ok("body: papel system rejeitado", !!v({ mensagens: [{ role: "system", content: "a" }] }).erro);
      ok("body: última precisa ser user", !!v({ mensagens: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] }).erro);
      ok("body: alternância exigida", !!v({ mensagens: [{ role: "user", content: "a" }, { role: "user", content: "b" }] }).erro);
      ok("body: contexto inválido rejeitado", !!v({ mensagens: [{ role: "user", content: "a" }], contexto: { clienteId: "abc" } }).erro);
      const bom = v({ mensagens: [{ role: "user", content: "a", extra: 1 }], contexto: { clienteId: "3", clienteContaId: 7 } });
      ok("body: válido normaliza contexto e descarta campos extras", !bom.erro && bom.contexto.clienteId === 3 && bom.contexto.clienteContaId === 7 && !("extra" in bom.mensagens[0]));
    }

    // 11. desativado (opt-in explícito)
    {
      ok("sem flag e sem chave → desativado", controller.chatDesativado({}) === true);
      ok("chave sozinha NÃO liga (sem CHAT_IA_ENABLED)", controller.chatDesativado({ ANTHROPIC_API_KEY: "x" }) === true);
      ok("CHAT_IA_ENABLED=true + chave → ativo", controller.chatDesativado({ ANTHROPIC_API_KEY: "x", CHAT_IA_ENABLED: "true" }) === false);
      ok("CHAT_IA_ENABLED=1 + AI_CHAT_API_KEY → ativo", controller.chatDesativado({ AI_CHAT_API_KEY: "x", CHAT_IA_ENABLED: "1" }) === false);
      ok("CHAT_IA_ENABLED=on + chave → ativo", controller.chatDesativado({ AI_CHAT_API_KEY: "x", CHAT_IA_ENABLED: "on" }) === false);
      ok("CHAT_IA_ENABLED=false desliga", controller.chatDesativado({ AI_CHAT_API_KEY: "x", CHAT_IA_ENABLED: "false" }) === true);
      ok("CHAT_IA_ENABLED ausente desliga mesmo com chave própria", controller.chatDesativado({ AI_CHAT_API_KEY: "x" }) === true);
      ok("CHAT_IA_ENABLED=true sem chave → desativado", controller.chatDesativado({ CHAT_IA_ENABLED: "true" }) === true);
    }

    // 12. SSE ponta a ponta (express local, fetch real)
    {
      const envAntes = process.env.AI_CHAT_API_KEY;
      const flagAntes = process.env.CHAT_IA_ENABLED;
      process.env.AI_CHAT_API_KEY = "chave-de-teste";
      process.env.CHAT_IA_ENABLED = "true";
      const depsAntes = { ...controller._deps };
      const logs = [];
      controller._deps.log = (l) => logs.push(l);
      controller._deps.heartbeatMs = 30;
      let sinalServidor = null;
      controller._deps.executarConversa = async ({ emitir, user, signal, mensagens }) => {
        sinalServidor = signal;
        emitir("delta", { texto: "Olá " });
        await new Promise((r) => setTimeout(r, 80)); // deixa passar heartbeat
        emitir("tool_inicio", { id: "t1", nome: "vendas_teste" });
        emitir("tool_fim", { id: "t1", nome: "vendas_teste", ok: true });
        emitir("delta", { texto: `user ${user.id}, ${mensagens.length} msg` });
        emitir("fim", { uso: { entrada: 1, saida: 2 } });
        return { status: "ok", codigo: null, voltas: 1, tools: [{ nome: "vendas_teste", ok: true, codigo: null, duracaoMs: 3 }], uso: { entrada: 1, saida: 2 }, modelo: "m" };
      };
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => { req.user = gestorA; req.requestId = "req-teste-123"; next(); });
      app.post("/chat-ia/mensagens", controller.mensagens);
      const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
      const url = `http://127.0.0.1:${server.address().port}/chat-ia/mensagens`;
      try {
        const resp = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mensagens: [{ role: "user", content: "oi SEGREDO-DO-PROMPT" }] }) });
        ok("SSE: status 200", resp.status === 200);
        ok("SSE: content-type event-stream", /text\/event-stream/.test(resp.headers.get("content-type")));
        ok("SSE: cache-control no-cache, no-transform", resp.headers.get("cache-control") === "no-cache, no-transform");
        ok("SSE: X-Accel-Buffering no", resp.headers.get("x-accel-buffering") === "no");
        const corpo = await resp.text();
        const eventos = corpo.split("\n\n").filter(Boolean).filter((f) => !f.startsWith(":")).map((f) => {
          const ev = /^event: (.+)$/m.exec(f)[1]; const data = JSON.parse(/^data: (.+)$/m.exec(f)[1]); return { ev, data };
        });
        ok("SSE: primeiro evento meta com requestId", eventos[0].ev === "meta" && eventos[0].data.requestId === "req-teste-123");
        ok("SSE: sequência", JSON.stringify(eventos.map((e) => e.ev)) === JSON.stringify(["meta", "delta", "tool_inicio", "tool_fim", "delta", "fim"]));
        ok("SSE: heartbeat enviado", corpo.includes(": ping\n\n"));
        ok("SSE: user do req chega ao orquestrador", eventos[4].data.texto.startsWith("user 10"));
        ok("SSE: log de uma linha sem conteúdo", logs.length === 1 && logs[0].startsWith("[chat-ia] requestId=req-teste-123") && !logs[0].includes("SEGREDO") && logs[0].includes("tools=vendas_teste:ok"));
      } finally { /* segue para o teste de 503/400 */ }

      // 400 e 503 antes do stream
      {
        const r400 = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mensagens: [] }) });
        const j = await r400.json();
        ok("HTTP: body inválido → 400 MENSAGENS_INVALIDAS JSON", r400.status === 400 && j.code === "MENSAGENS_INVALIDAS");
        delete process.env.AI_CHAT_API_KEY;
        const keyAnthropic = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY;
        const r503 = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mensagens: [{ role: "user", content: "a" }] }) });
        ok("HTTP: sem chave → 503 CHAT_IA_DESATIVADO", r503.status === 503 && (await r503.json()).code === "CHAT_IA_DESATIVADO");
        if (keyAnthropic !== undefined) process.env.ANTHROPIC_API_KEY = keyAnthropic;
        process.env.AI_CHAT_API_KEY = "chave-de-teste";
      }

      // desconexão do cliente aborta o signal do orquestrador
      {
        let resolverFim;
        const terminou = new Promise((r) => { resolverFim = r; });
        controller._deps.executarConversa = async ({ emitir, signal }) => {
          sinalServidor = signal;
          emitir("delta", { texto: "a" });
          await new Promise((r) => { if (signal.aborted) r(); else signal.addEventListener("abort", r, { once: true }); setTimeout(r, 2000); });
          resolverFim(signal.aborted);
          return { status: "abortado", codigo: "CLIENTE_DESCONECTOU", voltas: 0, tools: [], uso: { entrada: null, saida: null } };
        };
        const ac = new AbortController();
        const resp = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mensagens: [{ role: "user", content: "a" }] }), signal: ac.signal });
        const leitor = resp.body.getReader();
        await leitor.read();
        ac.abort();
        const abortou = await terminou;
        ok("SSE: cliente desconecta → signal do orquestrador abortado", abortou === true && sinalServidor.aborted === true);
      }
      await new Promise((r) => server.close(r));
      Object.assign(controller._deps, depsAntes);
      if (envAntes === undefined) delete process.env.AI_CHAT_API_KEY; else process.env.AI_CHAT_API_KEY = envAntes;
      if (flagAntes === undefined) delete process.env.CHAT_IA_ENABLED; else process.env.CHAT_IA_ENABLED = flagAntes;
    }

    // 13. limitador de mensagens
    {
      const router = require("../routes/chatIaRoutes");
      const lim = router._limitarMensagensChat;
      router._mensagensPorUsuario.clear();
      const res = () => ({ statusCode: 200, headers: {}, body: null, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
      let passou = 0;
      for (let i = 0; i < 10; i += 1) lim({ user: { id: 55 } }, res(), () => { passou += 1; });
      const r11 = res();
      lim({ user: { id: 55 } }, r11, () => { passou += 1; });
      ok("limitador: 10 passam, 11ª → 429", passou === 10 && r11.statusCode === 429 && r11.body.code === "LIMITE_MENSAGENS_CHAT" && Number(r11.headers["Retry-After"]) > 0);
      let outro = false;
      lim({ user: { id: 56 } }, res(), () => { outro = true; });
      ok("limitador: por usuário", outro === true);
    }

    // 14. sessaoId: estável nas voltas, único por execução e sem dados do usuário
    {
      const textos = ["SEGREDO-DA-MENSAGEM-A", "SEGREDO-DA-MENSAGEM-B"];
      const usuarioA = { id: 987654321, role: "membro" };
      const usuarioB = { id: 123456789, role: "membro" };
      const execucaoA = fakeStream([async () => toolResp("tu_s1", { cliente: "cli-1" }), async () => textoResp("ok")]);
      await executarConversa({ mensagens: [{ role: "user", content: textos[0] }], user: usuarioA, emitir: coletor() }, { streamMensagem: execucaoA, registro });
      const execucaoB = fakeStream([async () => toolResp("tu_s2", { cliente: "cli-1" }), async () => textoResp("ok")]);
      await executarConversa({ mensagens: [{ role: "user", content: textos[1] }], user: usuarioB, emitir: coletor() }, { streamMensagem: execucaoB, registro });
      const idsA = execucaoA.chamadas.map((c) => c.sessaoId);
      const idsB = execucaoB.chamadas.map((c) => c.sessaoId);
      ok("sessaoId: mesmo em todas as voltas da execução", idsA.length >= 2 && typeof idsA[0] === "string" && idsA.every((id) => id === idsA[0]));
      ok("sessaoId: diferente entre duas execuções", typeof idsB[0] === "string" && idsB[0] !== idsA[0]);
      ok("sessaoId: sem id do usuário e sem texto da mensagem", !idsA[0].includes(String(usuarioA.id)) && !idsB[0].includes(String(usuarioB.id)) && !idsA[0].includes(textos[0]) && !idsB[0].includes(textos[1]));
    }
  } finally {
    pool.query = original;
  }
  console.log(`\nchatIaOrquestrador: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
