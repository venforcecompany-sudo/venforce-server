// server/tests/chatIaRollout.test.js
//
// Rollout opt-in do Chat de IA:
//   - CHAT_IA_ENABLED só liga em 1/true/on; ausente/qualquer outro = desligado;
//   - CHAT_IA_USUARIOS (allowlist) restringe por id sem mudar o gate de papel;
//   - GET /chat-ia/status devolve só { ok, habilitado } (sem provedor, modelo,
//     URL, chave nem lista de usuários);
//   - o log de linha registra provedor=anthropic|gateway sem vazar URL/chave;
//   - a negação da allowlist acontece ANTES da validação do body e de qualquer
//     execução de conversa.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";

const assert = require("assert");
const express = require("express");
const pool = require("../config/database");
const controller = require("../controllers/chatIaController");
const router = require("../routes/chatIaRoutes");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

const ENV_KEYS = [
  "CHAT_IA_ENABLED",
  "CHAT_IA_USUARIOS",
  "AI_CHAT_API_KEY",
  "AI_CHAT_MODEL",
  "AI_CHAT_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
];

function guardarEnv() {
  return Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
}
function restaurarEnv(salvo) {
  for (const k of ENV_KEYS) {
    if (salvo[k] === undefined) delete process.env[k];
    else process.env[k] = salvo[k];
  }
}
function limparEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    set(k, v) { this.headers[k] = v; return this; },
  };
}
function fakeReq(user, body = {}) {
  return { user, body, requestId: "rollout-teste", headers: {} };
}

async function run() {
  const envAntes = guardarEnv();
  const depsAntes = { ...controller._deps };
  const queryAntes = pool.query;
  pool.query = async () => ({ rows: [] }); // nenhuma leitura de dados neste teste

  try {
    // 1. Matriz flag × chave ------------------------------------------------
    limparEnv();
    process.env.ANTHROPIC_API_KEY = "chave-anthropic";
    ok("sem CHAT_IA_ENABLED: chave sozinha NÃO liga", controller.chatDesativado(process.env) === true);
    ok("sem CHAT_IA_ENABLED: usuário não habilitado", controller.chatHabilitadoParaUsuario(process.env, 10) === false);

    for (const flag of ["1", "true", "on", "TRUE", " On "]) {
      process.env.CHAT_IA_ENABLED = flag;
      ok(`CHAT_IA_ENABLED="${flag}" + ANTHROPIC_API_KEY liga`, controller.chatHabilitadoParaUsuario(process.env, 10) === true);
    }
    for (const flag of ["", "0", "false", "off", "no", "disabled", "yes", "qualquer"]) {
      process.env.CHAT_IA_ENABLED = flag;
      ok(`CHAT_IA_ENABLED="${flag}" mantém desligado`, controller.chatDesativado(process.env) === true);
    }

    process.env.CHAT_IA_ENABLED = "true";
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.AI_CHAT_API_KEY;
    ok("flag ligada sem chave → desativado", controller.chatDesativado(process.env) === true);

    // 2. Allowlist ---------------------------------------------------------
    process.env.AI_CHAT_API_KEY = "chave-chat";
    delete process.env.CHAT_IA_USUARIOS;
    ok("allowlist ausente = todos os papéis do gate", controller.usuarioNaAllowlist(process.env, 10) === true);
    process.env.CHAT_IA_USUARIOS = "";
    ok("allowlist vazia = todos", controller.usuarioNaAllowlist(process.env, 999) === true);
    process.env.CHAT_IA_USUARIOS = "10, 20 ,30";
    ok("allowlist: id da lista entra", controller.usuarioNaAllowlist(process.env, 10) === true);
    ok("allowlist: id da lista em texto entra", controller.usuarioNaAllowlist(process.env, "20") === true);
    ok("allowlist: id fora fica de fora", controller.usuarioNaAllowlist(process.env, 11) === false);
    ok("allowlist: sem usuário fica de fora", controller.usuarioNaAllowlist(process.env, null) === false);
    ok("allowlist fora → não habilitado", controller.chatHabilitadoParaUsuario(process.env, 11) === false);

    // 3. GET /chat-ia/status (handler) ------------------------------------
    {
      process.env.CHAT_IA_USUARIOS = "10";
      const r = fakeRes();
      controller.status(fakeReq({ id: 10, role: "membro" }), r);
      ok("status logado na allowlist → 200", r.statusCode === 200 && r.body && r.body.ok === true);
      ok("status logado na allowlist → habilitado=true", r.body.habilitado === true);
      ok("status devolve SÓ ok/habilitado", JSON.stringify(Object.keys(r.body).sort()) === JSON.stringify(["habilitado", "ok"]));
      const texto = JSON.stringify(r.body);
      ok("status não vaza modelo/URL/chave/usuários",
        !/model|url|key|chave|usu[aá]rio|opencode|anthropic/i.test(texto));

      const fora = fakeRes();
      controller.status(fakeReq({ id: 11, role: "membro" }), fora);
      ok("status fora da allowlist → 200 com habilitado=false", fora.statusCode === 200 && fora.body.habilitado === false);

      delete process.env.CHAT_IA_ENABLED;
      const off = fakeRes();
      controller.status(fakeReq({ id: 10, role: "membro" }), off);
      ok("status com flag desligada → habilitado=false", off.statusCode === 200 && off.body.habilitado === false);
      process.env.CHAT_IA_ENABLED = "true";
    }

    // 4. Rota registrada sem limiter de mensagens --------------------------
    {
      const rota = router.stack.find((layer) => layer.route && layer.route.path === "/status");
      ok("router tem GET /status", !!rota && rota.route.methods.get === true);
      ok("GET /status tem 3 camadas (auth, acesso, handler) e não usa o limiter",
        !!rota && rota.route.stack.length === 3 && !rota.route.stack.some((l) => l.handle === router._limitarMensagensChat));
      const post = router.stack.find((layer) => layer.route && layer.route.path === "/mensagens");
      ok("POST /mensagens mantém o limiter", !!post && post.route.stack.some((l) => l.handle === router._limitarMensagensChat));
    }

    // 5. Negação antes do body, e SSE com provedor no log -------------------
    const logs = [];
    controller._deps.log = (linha) => logs.push(linha);
    controller._deps.executarConversa = async ({ emitir }) => {
      emitir("fim", { uso: { entrada: 1, saida: 2 } });
      return { status: "ok", codigo: null, voltas: 1, tools: [], uso: { entrada: 1, saida: 2 }, modelo: "modelo-de-teste" };
    };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = req.headers["x-teste-user"] === "fora" ? { id: 99, role: "membro" } : { id: 10, role: "membro" };
      req.requestId = "req-rollout";
      next();
    });
    app.get("/chat-ia/status", controller.status);
    app.post("/chat-ia/mensagens", controller.mensagens);
    const servidor = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    const base = `http://127.0.0.1:${servidor.address().port}`;
    const bodyValido = { mensagens: [{ role: "user", content: "oi" }] };

    try {
      process.env.CHAT_IA_ENABLED = "true";
      process.env.AI_CHAT_API_KEY = "chave-chat";
      process.env.CHAT_IA_USUARIOS = "10";
      delete process.env.AI_CHAT_BASE_URL;

      const statusHttp = await fetch(`${base}/chat-ia/status`);
      const statusJson = await statusHttp.json();
      ok("HTTP status 200 + habilitado=true", statusHttp.status === 200 && statusJson.habilitado === true);

      const fora = await fetch(`${base}/chat-ia/mensagens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-teste-user": "fora" },
        body: JSON.stringify({}), // body inválido de propósito
      });
      const foraJson = await fora.json();
      ok("allowlist nega ANTES do body → 403 CHAT_IA_FORA_DO_ROLLOUT",
        fora.status === 403 && foraJson.code === "CHAT_IA_FORA_DO_ROLLOUT");
      ok("nenhuma conversa executada para fora da allowlist", logs.length === 0);

      const dentro = await fetch(`${base}/chat-ia/mensagens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyValido),
      });
      ok("usuário na allowlist passa (SSE 200)", dentro.status === 200);
      await dentro.text();
      ok("log tem exatamente uma linha da conversa", logs.length === 1);
      ok("log registra provedor=anthropic", logs[0].includes("provedor=anthropic"));
      ok("log não vaza chave nem URL", !logs[0].includes("chave-chat") && !logs[0].includes("http"));

      logs.length = 0;
      process.env.AI_CHAT_BASE_URL = "https://gateway.exemplo.invalid/v1";
      process.env.AI_CHAT_MODEL = "modelo-gateway";
      const gw = await fetch(`${base}/chat-ia/mensagens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyValido),
      });
      ok("gateway configurado passa (SSE 200)", gw.status === 200);
      await gw.text();
      ok("log registra provedor=gateway", logs.length === 1 && logs[0].includes("provedor=gateway"));
      ok("log do gateway não vaza host/chave", !logs[0].includes("gateway.exemplo") && !logs[0].includes("chave-chat"));

      delete process.env.AI_CHAT_BASE_URL;
      delete process.env.CHAT_IA_ENABLED;
      const desligado = await fetch(`${base}/chat-ia/mensagens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyValido),
      });
      const desligadoJson = await desligado.json();
      ok("flag ausente → 503 CHAT_IA_DESATIVADO", desligado.status === 503 && desligadoJson.code === "CHAT_IA_DESATIVADO");

      const statusOff = await fetch(`${base}/chat-ia/status`);
      ok("status com flag ausente → habilitado=false", (await statusOff.json()).habilitado === false);
    } finally {
      await new Promise((resolve) => servidor.close(resolve));
    }
  } finally {
    pool.query = queryAntes;
    Object.assign(controller._deps, depsAntes);
    restaurarEnv(envAntes);
  }

  console.log(`\nchatIaRollout: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
