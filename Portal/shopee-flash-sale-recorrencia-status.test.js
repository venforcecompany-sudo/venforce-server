/*
 * Recorrência Shopee — status por vigência no Portal (foco, offline).
 *
 * Chrome headless real com toda a API de produção interceptada e respondida por fixtures
 * no formato do contrato (RECORRENCIA-CONTRATO.md). Cobre o contrato aditivo:
 *   • recorrencia.worker.modo === "por_vigencia" seleciona o texto novo ("Ao ligar e na
 *     virada do dia", sem 09:00 e sem prometer a próxima abertura pelo relógio);
 *   • previa.dias[].confirmadaAoVivo === true é a ÚNICA prova de "agendada" na prévia;
 *     histórico, status legado, relógio e timeout não confirmam;
 *   • histórico separa "Última tentativa" (finalizadoEm ou diaExecucao) de "Vigência
 *     registrada" (dia), destaca falha/pendência e escapa o texto vindo do servidor;
 *   • ativar atualiza a leitura pelos pontos existentes, sem PUT nem POST extra;
 *   • API antiga (sem worker.modo) mantém a UI legada, os mesmos controles e o mesmo
 *     comportamento (inclusive confiar no status legado da prévia);
 *   • respostas fora de ordem e troca de conta não cruzam dados.
 *
 * Rodar: node --test Portal/shopee-flash-sale-recorrencia-status.test.js
 * (CHROME_BIN opcional). Nenhuma chamada real: o host de produção é interceptado.
 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { URL } = require("node:url");

const PORTAL_DIR = __dirname;
const PROD_HOST = "venforce-server.onrender.com";
const CHROME = process.env.CHROME_BIN
  || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "google-chrome");

function inicioDia(off, h, m) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + off);
  d.setHours(h || 0, m || 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}
function diaLocal(off) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + off);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

// ---------- fixtures no formato real ----------
const OFERTA_BASE = {
  flash_sale_id: 901, timeslot_id: 5, status: 1, type: 3,
  start_time: inicioDia(-6), end_time: inicioDia(-6, 23, 59),
  item_count: 2, enabled_item_count: 2, remindme_count: 0, click_count: 0,
};
const HORARIOS = [
  { timeslot_id: 11, start_time: inicioDia(1), end_time: inicioDia(1, 23, 59) },
  { timeslot_id: 12, start_time: inicioDia(2), end_time: inicioDia(2, 23, 59) },
  { timeslot_id: 13, start_time: inicioDia(3), end_time: inicioDia(3, 23, 59) },
];
const CRITERIOS = { criteria: [{ criteria_id: 1, min_discount: 10, max_discount: 90 }], pair_ids: [] };
const ITENS_901 = {
  item_info: [
    { item_id: 101, item_name: "Panela 5 peças", purchase_limit: 2, item_status: 1, original_price: 100, input_promotion_price: 80, stock: 50, campaign_stock: 10 },
    { item_id: 102, item_name: "Tábua bambu", purchase_limit: 2, item_status: 1, original_price: 50, input_promotion_price: 40, stock: 30, campaign_stock: 10 },
  ],
  models: [], total_count: 2,
};
const CONTAS_LIVE = {
  ok: true,
  contas: [
    { clienteContaId: 60, cliente: "Loja Nova", conta: "Shopee", grant: { status: "active", shopId: 6001 } },
    { clienteContaId: 61, cliente: "Loja Antiga", conta: "Shopee", grant: { status: "active", shopId: 6101 } },
  ],
};

const WORKER_NOVO = {
  habilitado: true, modo: "por_vigencia", timezone: "America/Sao_Paulo",
  horaLocal: "09:00", aguardandoTentativaHoje: true, proximaExecucaoEm: null,
};
const WORKER_LEGADO = {
  habilitado: true, timezone: "America/Sao_Paulo",
  horaLocal: "09:00", aguardandoTentativaHoje: true, proximaExecucaoEm: null,
};

const R60 = {
  id: 10, ativa: true,
  regra: { modo: "pct", valor: 50 }, excecoes: {},
  base: { flashSaleId: "901", timeslotId: "5", startTime: inicioDia(-6), endTime: inicioDia(-6, 23, 59), snapshotVersao: 3, snapshotFingerprint: "sha256:x", snapshotCriadoEm: new Date().toISOString() },
  worker: WORKER_NOVO,
  ultimaExecucao: {
    id: 31, dia: "2026-12-12", diaExecucao: "2026-12-10", status: "falhou",
    statusLabel: "Falha confirmada (sem oferta)", flashSaleId: null, erroCodigo: "LEITURA_FALHOU",
    criadoEm: "2026-12-10T16:44:00.000Z", finalizadoEm: "2026-12-10T16:45:00.000Z",
  },
  criadoEm: "2026-12-09T12:00:00.000Z", atualizadoEm: "2026-12-10T12:00:00.000Z",
};
const R61 = {
  id: 20, ativa: true,
  regra: { modo: "pct", valor: 50 }, excecoes: {},
  base: { flashSaleId: "901", timeslotId: "5", startTime: inicioDia(-6), endTime: inicioDia(-6, 23, 59), snapshotVersao: 1, snapshotFingerprint: "sha256:y", snapshotCriadoEm: new Date().toISOString() },
  worker: WORKER_LEGADO,
  ultimaExecucao: {
    id: 41, dia: diaLocal(2), diaExecucao: diaLocal(0), status: "pulada",
    statusLabel: "Dia pulado", flashSaleId: null, erroCodigo: "DIA_OCUPADO",
    criadoEm: new Date().toISOString(), finalizadoEm: new Date().toISOString(),
  },
  criadoEm: "2026-12-01T12:00:00.000Z", atualizadoEm: "2026-12-10T12:00:00.000Z",
};
const REC = { 60: R60, 61: R61 };

const HIST_60 = {
  ok: true, clienteContaId: 60, total: 3, offset: 0, limit: 20,
  execucoes: [
    { id: 31, dia: "2026-12-12", diaExecucao: "2026-12-10", status: "falhou", statusLabel: "Falha confirmada (sem oferta)", flashSaleId: null, itens: null, erroCodigo: "LEITURA_FALHOU", criadoEm: "2026-12-10T16:44:00.000Z", finalizadoEm: "2026-12-10T16:45:00.000Z" },
    { id: 30, dia: "2026-12-11", diaExecucao: "2026-12-10", status: "pendente", statusLabel: "Aguardando execução", flashSaleId: null, itens: null, erroCodigo: null, criadoEm: "2026-12-10T16:40:00.000Z", finalizadoEm: null },
    { id: 29, dia: "2026-12-13", diaExecucao: "2026-12-10", status: "criada", statusLabel: "<img src=x onerror=window.__xss=1>Oferta criada", flashSaleId: "4444", itens: { anuncios: 1, variacoes: 1, unidades: 10, ignorados: 0 }, erroCodigo: null, criadoEm: "2026-12-10T16:30:00.000Z", finalizadoEm: "2026-12-10T16:31:00.000Z" },
  ],
};
const HIST_61 = {
  ok: true, clienteContaId: 61, total: 1, offset: 0, limit: 20,
  execucoes: [
    { id: 41, dia: diaLocal(2), diaExecucao: diaLocal(0), status: "pulada", statusLabel: "Dia pulado", flashSaleId: null, itens: null, erroCodigo: "DIA_OCUPADO", criadoEm: new Date().toISOString() },
  ],
};

function sim() {
  return { bloqueio: null, anuncios: [], anunciosOk: 2, anunciosTotal: 2, variacoesOk: 2, variacoesTotal: 2, unidades: 20, porMotivo: {} };
}
function ofertaDia(i, id, origem) {
  return { flashSaleId: String(id), status: 1, origem: origem, startTime: inicioDia(i), endTime: inicioDia(i, 23, 59) };
}
function previa60(body) {
  const st = [
    { status: "hoje_livre" },
    { status: "agendado", confirmadaAoVivo: true, ofertaExistente: ofertaDia(1, 4444, "recorrencia") },
    { status: "agendado", confirmadaAoVivo: false, ofertaExistente: null },
    { status: "ocupado", motivoCodigo: "DIA_OCUPADO", ofertaExistente: ofertaDia(3, 900, "manual") },
    { status: "sem_periodo", motivoCodigo: "SEM_JANELA_INTEGRAL" },
    { status: "planejado" },
    { status: "planejado" },
  ];
  const p = {
    ok: true, somenteLeitura: true, clienteContaId: 60, shopId: "6001", timezone: "America/Sao_Paulo",
    base: { flashSaleId: body.baseFlashSaleId, fingerprint: "sha256:x", anuncios: 2, variacoes: 2 },
    desconto: { minimo: 0.1, maximo: 0.9 },
    simulacao: sim(),
    dias: st.map((s, i) => Object.assign({
      data: diaLocal(i), indice: i, timeslotId: String(10 + i),
      janelaInicio: inicioDia(i), janelaFim: inicioDia(i, 23, 59), ofertaExistente: null, motivoCodigo: null,
    }, s)),
    avisos: ["Aviso de critério do servidor."],
  };
  if (API.previaDuplicada60) {
    // Payload malformado: o dia 2 traz uma oferta registrada sem confirmação viva; o dia 3
    // repete o índice 2 e confirma ao vivo outra data/oferta. A UI não pode emprestar a prova.
    p.dias[2] = Object.assign({}, p.dias[2], { status: "agendado", confirmadaAoVivo: false, ofertaExistente: ofertaDia(2, 8000, "manual") });
    p.dias[3] = Object.assign({}, p.dias[3], { indice: 2, status: "agendado", confirmadaAoVivo: true, ofertaExistente: ofertaDia(3, 4445, "recorrencia") });
    // Motivo de leitura incompleta tem rótulo próprio (não é histórico stale).
    p.dias[5] = Object.assign({}, p.dias[5], { status: "pendente", motivoCodigo: "LEITURA_INCOMPLETA" });
  }
  return p;
}
function previa61(body) {
  const st = [
    { status: "hoje_livre" },
    { status: "agendado", ofertaExistente: ofertaDia(1, 5555, "recorrencia") },
    { status: "sem_periodo", motivoCodigo: "SEM_JANELA_INTEGRAL" },
    { status: "planejado" },
    { status: "planejado" },
    { status: "planejado" },
    { status: "planejado" },
  ];
  return {
    ok: true, somenteLeitura: true, clienteContaId: 61, shopId: "6101", timezone: "America/Sao_Paulo",
    base: { flashSaleId: body.baseFlashSaleId, fingerprint: "sha256:y", anuncios: 2, variacoes: 2 },
    desconto: { minimo: 0.1, maximo: 0.9 },
    simulacao: sim(),
    dias: st.map((s, i) => Object.assign({
      data: diaLocal(i), indice: i, timeslotId: String(10 + i),
      janelaInicio: inicioDia(i), janelaFim: inicioDia(i, 23, 59), ofertaExistente: null, motivoCodigo: null,
    }, s)),
    avisos: [],
  };
}

const API = {
  atrasoRec61: 0,
  atrasoPrevia61: 0,
  atrasoPausa60: 0,
  atrasoPut60: 0,
  previaDuplicada60: false,
  pausas: [],
  escritas: [],
  chamadas: [],
  excecoes: [],
};
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---------- estático + champanhe do Chrome ----------
function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/vf-shell.js") {
      res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
      res.end(SHELL_STUB);
      return;
    }
    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) { res.writeHead(403).end("forbidden"); return; }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
      res.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const SHELL_STUB = `
  (function(){
    var st = { id: 60, mk: "shopee" };
    window.VF = window.VF || {};
    window.VF.context = {
      getState: function(){ return "READY"; },
      getContext: function(){ return { clienteContaId: st.id }; },
      getAccountMeta: function(){ return { marketplace: st.mk }; },
    };
    window.__setCtx = function(id, mk){ st.id = id; st.mk = mk || "shopee"; document.dispatchEvent(new CustomEvent("vf:context")); };
    document.dispatchEvent(new CustomEvent("vf:context"));
  })();
`;
const SEMENTE = `
  try { localStorage.setItem("vf-token", "fs-status-token"); } catch (e) {}
  window.confirm = function(t){ window.__confirmTexts = (window.__confirmTexts||[]).concat(String(t||"")); return true; };
`;

class Cdp {
  constructor(url) { this.socket = new WebSocket(url); this.nextId = 1; this.pending = new Map(); this.onEvent = null; }
  async open() {
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const m = JSON.parse(event.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
        return;
      }
      if (m.method && this.onEvent) this.onEvent(m.method, m.params);
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || "Falha na avaliação");
    return r.result.value;
  }
  close() { this.socket.close(); }
}

async function waitChrome(port) {
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { /* aguardando */ }
    await sleep(50);
  }
  throw new Error("Chrome DevTools não iniciou.");
}
async function waitFor(cdp, expression, message) {
  for (let i = 0; i < 160; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

function wire(cdp) {
  const respond = async (m, p) => {
    try { await cdp.send(m, p); } catch (err) { if (!/Invalid InterceptionId/.test(err.message || "")) throw err; }
  };
  cdp.onEvent = async (method, params) => {
    if (method === "Runtime.exceptionThrown") {
      API.excecoes.push(`${params && params.exceptionDetails && params.exceptionDetails.text || ""} ${params && params.exceptionDetails && params.exceptionDetails.exception && params.exceptionDetails.exception.description || ""}`.trim());
    }
    if (method !== "Fetch.requestPaused") return;
    const url = params.request.url;
    if (/fonts\.(googleapis|gstatic)\.com/.test(url)) {
      await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/css" }], body: "" });
      return;
    }
    if (!url.includes(PROD_HOST)) { await respond("Fetch.continueRequest", { requestId: params.requestId }); return; }
    const cors = [
      { name: "access-control-allow-origin", value: "*" },
      { name: "access-control-allow-headers", value: "authorization,content-type" },
      { name: "access-control-allow-methods", value: "GET,POST,PUT,PATCH,DELETE,OPTIONS" },
    ];
    if (params.request.method === "OPTIONS") { await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 204, responseHeaders: cors }); return; }
    const u = new URL(url);
    API.chamadas.push(params.request.method + " " + u.pathname + u.search);
    const json = (obj, code) => respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: code || 200, responseHeaders: [...cors, { name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify(obj)).toString("base64") });
    const ok = (dados, conta) => json({ ok: true, clienteContaId: conta, shopId: String(conta * 100 + 1), shopeeRequestId: "req-" + API.chamadas.length, aviso: null, dados });
    let body = null;
    if (params.request.method !== "GET") {
      try { body = JSON.parse(params.request.postData || "null"); } catch (_) { body = null; }
      API.escritas.push({ method: params.request.method, path: u.pathname, body });
    }
    if (u.pathname === "/shopee/live/contas") { await json(CONTAS_LIVE); return; }
    const m = u.pathname.match(/^\/shopee\/live\/flash-sale\/contas\/(\d+)(\/.*)$/);
    if (!m) { await json({ ok: false, erro: "rota desconhecida no teste" }, 404); return; }
    const conta = Number(m[1]);
    const resto = m[2];
    if (params.request.method === "GET" && resto === "/ofertas") { await ok({ flash_sale_list: [OFERTA_BASE], total_count: 1 }, conta); return; }
    if (params.request.method === "GET" && resto === "/horarios") { await ok(HORARIOS, conta); return; }
    if (params.request.method === "GET" && resto === "/criterios") { await ok(CRITERIOS, conta); return; }
    if (resto === "/recorrencia" || resto.startsWith("/recorrencia/")) {
      if (params.request.method === "GET" && resto === "/recorrencia") {
        if (conta === 61 && API.atrasoRec61) await sleep(API.atrasoRec61);
        await json({ ok: true, clienteContaId: conta, shopId: String(conta * 100 + 1), recorrencia: REC[conta] || null });
        return;
      }
      if (params.request.method === "PUT" && resto === "/recorrencia") {
        if (conta === 60 && API.atrasoPut60) await sleep(API.atrasoPut60);
        REC[conta] = Object.assign({}, REC[conta], {
          regra: body.regra, excecoes: body.excecoes,
          base: Object.assign({}, REC[conta].base, {
            flashSaleId: body.baseFlashSaleId,
            snapshotVersao: REC[conta].base.snapshotVersao + 1,
            snapshotCriadoEm: new Date().toISOString(),
          }),
          atualizadoEm: new Date().toISOString(),
        });
        await json({ ok: true, clienteContaId: conta, shopId: String(conta * 100 + 1), recorrencia: REC[conta] });
        return;
      }
      if (params.request.method === "POST" && resto === "/recorrencia/pausa") {
        API.pausas.push({ conta, body });
        if (!REC[conta]) { await json({ ok: false, code: "SEM_CONFIGURACAO", erro: "Sem configuração salva." }, 409); return; }
        if (conta === 60 && API.atrasoPausa60) await sleep(API.atrasoPausa60);
        REC[conta].ativa = !body.pausada;
        await json({ ok: true, clienteContaId: conta, shopId: String(conta * 100 + 1), recorrencia: REC[conta] });
        return;
      }
      if (params.request.method === "POST" && resto === "/recorrencia/previa") {
        if (conta === 61 && API.atrasoPrevia61) await sleep(API.atrasoPrevia61);
        await json(conta === 60 ? previa60(body) : previa61(body));
        return;
      }
      if (params.request.method === "GET" && resto === "/recorrencia/historico") {
        await json(conta === 60 ? HIST_60 : HIST_61);
        return;
      }
      if (params.request.method === "GET" && resto === "/recorrencia") { await json({ ok: true, recorrencia: REC[conta] || null }); return; }
      await json({ ok: false, erro: "rota de recorrência fora do teste" }, 404);
      return;
    }
    let mm = resto.match(/^\/ofertas\/(\d+)\/itens$/);
    if (params.request.method === "GET" && mm) {
      await ok(Number(mm[1]) === 901 ? ITENS_901 : { item_info: [], models: [], total_count: 0 }, conta);
      return;
    }
    await json({ ok: false, erro: "não previsto no teste" }, 404);
  };
}

test("Portal: status da recorrência por vigência (offline)", { timeout: 180000 }, async (t) => {
  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 23100 + Math.floor(Math.random() * 700);
  const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "vf-fs-status-"));
  const chrome = childProcess.spawn(CHROME, [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run",
    "--disable-background-networking", "--disable-component-update", "--disable-quic",
    "--proxy-server=http://127.0.0.1:1",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${perfil}`, "about:blank",
  ], { stdio: "ignore" });

  let cdp;
  try {
    await waitChrome(debugPort);
    const alvo = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(alvo.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEMENTE });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    wire(cdp);

    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/shopee-flash-sale.html` });
    await waitFor(cdp, "document.querySelectorAll('#corpoOfertas tr[data-fs]').length === 1", "lista de ofertas da conta 60 não carregou");

    const $t = (sel) => cdp.evaluate(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent||""`);
    const dias = () => cdp.evaluate("Array.from(document.querySelectorAll('#recDias [data-dia]')).map(b=>b.dataset.status)");
    const clicarDia = async (i) => {
      await cdp.evaluate(`document.querySelector('#recDias [data-dia="${i}"]').click()`);
    };

    await waitFor(cdp, "document.querySelectorAll('#recDias [data-dia]').length === 7", "dias da prévia do servidor não carregaram");

    await t.test("modo por_vigencia: copy 'Ao ligar e na virada do dia' sem 09:00", async () => {
      await waitFor(cdp, "/Ao ligar e na virada do dia/.test(document.getElementById('recServidor').textContent)", "banner não adotou o texto por vigência");
      const banner = await $t("#recServidor");
      assert.match(banner, /Recorrência ligada/);
      assert.doesNotMatch(banner, /09:00|Aguardando tentativa de agendamento/, "texto novo não pode prometer horário fixo nem tentativa do dia");
      const resumo = await $t("#recResumo");
      assert.match(resumo, /Ao ligar e na virada do dia/);
      assert.match(resumo, /America\/Sao_Paulo/);
      assert.doesNotMatch(resumo, /09:00/, "resumo novo não pode mostrar a janela das 09h");
      assert.match(resumo, /Vigência da oferta/);
      assert.match(resumo, /00:00 às 23:59/);
      const recSw = await cdp.evaluate("document.getElementById('recSwitch').title");
      assert.doesNotMatch(recSw, /09:00/, "title do switch não pode falar em 09:00 no modo novo");
    });

    await t.test("prévia: só 'agendado' com confirmadaAoVivo; status legado/histórico não confirma", async () => {
      const st = await dias();
      assert.deepStrictEqual(st, ["hoje_livre", "agendado", "pendente", "ocupado", "sem_periodo", "planejado", "planejado"]);
      await clicarDia(2);
      await waitFor(cdp, "Boolean(document.querySelector('.sfs-dia-explica'))", "explicação do dia pendente não apareceu");
      const pend = await $t(".sfs-dia-explica");
      assert.match(pend, /não foi confirmada ao vivo/i, "dia sem confirmação viva deve ficar pendente");
      assert.match(pend, /Não trate como agendada/i, "pendência não pode ser lida como agendamento");
      assert.doesNotMatch(pend, /criada pela recorrência/i, "histórico não pode confirmar agendamento");
      await clicarDia(1);
      await waitFor(cdp, "/4444/.test(document.querySelector('.sfs-dia-explica').textContent)", "dia confirmado ao vivo deveria citar a oferta");
      assert.match(await $t(".sfs-dia-explica"), /criada pela recorrência/i);
      await clicarDia(3);
      await waitFor(cdp, "/DIA_OCUPADO/.test(document.querySelector('.sfs-dia-explica').textContent)", "motivoCodigo do bloqueio não foi consumido");
      assert.match(await $t("#recPreviaServidor"), /Aviso de critério do servidor/, "avisos do servidor devem continuar visíveis");
    });

    await t.test("payload com índice duplicado não empresta confirmadaAoVivo de outra data/oferta", async () => {
      API.previaDuplicada60 = true;
      try {
        await cdp.evaluate("document.getElementById('btnConferirServidor').click()");
        await waitFor(cdp, "document.querySelectorAll('#recDias [data-dia=\"2\"]').length === 2", "prévia duplicada não refletiu");
        const st = await cdp.evaluate("Array.from(document.querySelectorAll('#recDias [data-dia=\"2\"]')).map(b=>b.dataset.status)");
        assert.deepStrictEqual(st, ["pendente", "pendente"], "índice duplicado não pode emprestar a confirmação ao vivo de outra data/oferta");
        await clicarDia(5);
        await waitFor(cdp, "/A consulta de horários da Shopee veio incompleta\\. Aguardando nova consulta\\./.test(document.querySelector('.sfs-dia-explica').textContent)", "motivo LEITURA_INCOMPLETA não recebeu o rótulo próprio");
        assert.doesNotMatch(await $t(".sfs-dia-explica"), /ainda não foi confirmada ao vivo/, "LEITURA_INCOMPLETA não é o texto de histórico stale");
      } finally {
        API.previaDuplicada60 = false;
      }
      await cdp.evaluate("document.getElementById('btnConferirServidor').click()");
      await waitFor(cdp, "document.querySelectorAll('#recDias [data-dia=\"2\"]').length === 1 && document.querySelector('#recDias [data-dia=\"2\"]').dataset.status === 'pendente'", "prévia normal não voltou após o caso duplicado");
      assert.strictEqual((await dias())[2], "pendente", "dia sem prova viva deve continuar pendente na prévia normal");
    });

    await t.test("histórico: Última tentativa (finalizadoEm/diaExecucao) x Vigência registrada (dia), falha/pendência em destaque, texto escapado", async () => {
      await waitFor(cdp, "/Vigência registrada/.test(document.getElementById('recHistorico').textContent)", "histórico por vigência não carregou");
      const h = await $t("#recHistorico");
      assert.match(h, /Vigência registrada: 12\/12\/2026/);
      assert.match(h, /Última tentativa: \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/, "finalizadoEm deveria virar a última tentativa com data e hora");
      assert.match(h, /Última tentativa: 10\/12\/2026/, "sem finalizadoEm, diaExecucao deve rotular a última tentativa");
      assert.doesNotMatch(h, /registrada \d{2}\/\d{2}\/\d{4}/, "criadoEm não pode se passar por última tentativa no modo novo");
      assert.ok(await cdp.evaluate("(document.querySelector('#recHistorico [data-exec-status=\"falhou\"] .sfs-tag')||{}).className.includes('is-danger')"), "falha deveria estar em destaque (danger)");
      assert.ok(await cdp.evaluate("(document.querySelector('#recHistorico [data-exec-status=\"pendente\"] .sfs-tag')||{}).className.includes('is-warning')"), "pendência deveria estar em destaque (warning)");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#recHistorico img').length"), 0, "statusLabel não pode virar HTML");
      assert.strictEqual(await cdp.evaluate("typeof window.__xss"), "undefined", "onerror injetado não pode executar");
      assert.match(h, /<img src=x onerror=window\.__xss=1>Oferta criada/, "texto do servidor deve aparecer escapado, não sumir");
    });

    await t.test("ativar: usa a resposta da pausa + refresh existente, sem PUT nem POST extra", async () => {
      const pausasAntes = API.pausas.length;
      const previasAntes = API.escritas.filter((e) => /\/recorrencia\/previa$/.test(e.path)).length;
      const putsAntes = API.escritas.filter((e) => e.method === "PUT").length;
      await cdp.evaluate("document.getElementById('recSwitch').click()");
      await waitFor(cdp, "document.getElementById('recSwitch').getAttribute('aria-checked')==='false'", "não pausou");
      await cdp.evaluate("document.getElementById('recSwitch').click()");
      await waitFor(cdp, "document.getElementById('recSwitch').getAttribute('aria-checked')==='true'", "não religou");
      await waitFor(cdp, "/Ao ligar e na virada do dia/.test(document.getElementById('recServidor').textContent)", "após religar, o banner não voltou ao texto novo");
      const confirms = await cdp.evaluate("window.__confirmTexts||[]");
      const textoLigar = confirms[confirms.length - 1] || "";
      assert.match(textoLigar, /Ao ligar e na virada do dia/, "confirmação do switch deve usar o texto por vigência");
      assert.doesNotMatch(textoLigar, /09:00|a partir das/, "confirmação do switch não pode citar janela fixa no modo novo");
      const novas = API.pausas.slice(pausasAntes);
      assert.deepStrictEqual(novas.map((x) => x.body), [{ pausada: true }, { pausada: false }]);
      assert.strictEqual(API.escritas.filter((e) => e.method === "PUT").length, putsAntes, "ligar/pausar não pode reenviar a configuração");
      const previasDepois = API.escritas.filter((e) => /\/recorrencia\/previa$/.test(e.path)).length;
      assert.strictEqual(previasDepois, previasAntes + 2, "cada alternância deve reler a prévia existente (sem POST de execução)");
      assert.strictEqual(API.escritas.filter((e) => /\/contas\/60\/ofertas$/.test(e.path) && e.method === "POST").length, 0, "a UI não pode criar oferta");
    });

    await t.test("salvar e ligar/pausar são serializados; retorno descartado não prende estado", async () => {
      const puts = () => API.escritas.filter((e) => e.method === "PUT" && /\/contas\/60\/recorrencia$/.test(e.path)).length;
      const pausas = () => API.pausas.filter((x) => x.conta === 60).length;

      API.atrasoPausa60 = 600;
      try {
        const putsAntes = puts();
        await cdp.evaluate("document.getElementById('recSwitch').click()");
        await waitFor(cdp, "document.getElementById('recSwitch').disabled", "switch deveria ficar desabilitado com a pausa em voo");
        await cdp.evaluate("document.getElementById('btnSalvarRec').click()");
        await sleep(120);
        assert.strictEqual(puts(), putsAntes, "salvar não pode sair enquanto a pausa está em voo");
        await waitFor(cdp, "document.getElementById('recSwitch').getAttribute('aria-checked')==='false'", "pausa não concluiu");
      } finally {
        API.atrasoPausa60 = 0;
      }
      await waitFor(cdp, "!document.getElementById('recSwitch').disabled", "switch ficou preso após a pausa");

      API.atrasoPut60 = 600;
      try {
        const pausasAntes = pausas();
        const putsAntes = puts();
        await waitFor(cdp, "!document.getElementById('btnSalvarRec').disabled", "salvar deveria habilitar após a pausa");
        await cdp.evaluate("document.getElementById('btnSalvarRec').click()");
        await waitFor(cdp, "document.getElementById('recSwitch').disabled", "switch deveria ficar desabilitado com o PUT em voo");
        await cdp.evaluate("document.getElementById('recSwitch').click()");
        await sleep(120);
        assert.strictEqual(pausas(), pausasAntes, "pausa não pode sair enquanto o PUT está em voo");
        await waitFor(cdp, "document.getElementById('btnSalvarRec').textContent==='Salvar configuração' && !document.getElementById('recSwitch').disabled", "estado ficou preso após o PUT");
        assert.strictEqual(puts(), putsAntes + 1, "o PUT em voo deveria concluir normalmente");
      } finally {
        API.atrasoPut60 = 0;
      }
    });

    await t.test("API antiga sem worker.modo mantém a UI legada", async () => {
      await cdp.evaluate("window.__setCtx(61)");
      await waitFor(cdp, "/Aguardando tentativa de agendamento hoje, para um dia futuro/.test(document.getElementById('recServidor').textContent)", "estado legado não apareceu na conta antiga");
      const banner = await $t("#recServidor");
      assert.doesNotMatch(banner, /Ao ligar e na virada do dia/, "copy nova não pode vazar para a API antiga");
      const resumo = await $t("#recResumo");
      assert.match(resumo, /a partir das 09:00 \(America\/Sao_Paulo\)/);
      await waitFor(cdp, "document.querySelectorAll('#recDias [data-dia]').length === 7", "dias legados não carregaram");
      assert.deepStrictEqual(await dias(), ["hoje_livre", "agendado", "sem_periodo", "planejado", "planejado", "planejado", "planejado"], "status legado da prévia continua valendo sem modo novo");
      await waitFor(cdp, "/Dia pulado/.test(document.getElementById('recHistorico').textContent)", "histórico legado não carregou");
      const h = await $t("#recHistorico");
      assert.match(h, /Dia \d{2}\/\d{2}\/\d{4}/, "histórico legado mantém o rótulo antigo");
      assert.doesNotMatch(h, /Vigência registrada|Última tentativa/, "rótulos novos não podem aparecer na API antiga");
    });

    await t.test("troca de conta e resposta fora de ordem não cruzam dados", async () => {
      API.atrasoPrevia61 = 700;
      try {
        await cdp.evaluate("window.__setCtx(60)");
        await waitFor(cdp, "/Ao ligar e na virada do dia/.test(document.getElementById('recServidor').textContent)", "conta 60 não voltou");
        await cdp.evaluate("window.__setCtx(61)");
        await waitFor(cdp, "/Aguardando tentativa de agendamento hoje/.test(document.getElementById('recServidor').textContent)", "conta 61 não apareceu antes do retorno atrasado");
        await cdp.evaluate("window.__setCtx(60)");
        await waitFor(cdp, "/Ao ligar e na virada do dia/.test(document.getElementById('recServidor').textContent)", "conta 60 não retornou");
        await sleep(1100);
        const st = await dias();
        assert.strictEqual(st[2], "pendente", "prévia atrasada da conta 61 não pode substituir os dias da conta 60");
        assert.strictEqual(st[1], "agendado", "dia confirmado da conta 60 deveria permanecer");
        assert.doesNotMatch(await $t("#recServidor"), /Aguardando tentativa/, "banner da conta 61 não pode vazar");
      } finally {
        API.atrasoPrevia61 = 0;
      }
      API.atrasoRec61 = 700;
      try {
        await cdp.evaluate("window.__setCtx(61)");
        await cdp.evaluate("window.__setCtx(60)");
        await waitFor(cdp, "/Ao ligar e na virada do dia/.test(document.getElementById('recServidor').textContent)", "conta 60 não voltou com GET atrasado em voo");
        await sleep(1000);
        assert.match(await $t("#recServidor"), /Ao ligar e na virada do dia/, "GET atrasado da conta 61 não pode sobrescrever a conta 60");
        assert.doesNotMatch(await $t("#recServidor"), /Aguardando tentativa/, "resposta atrasada da conta 61 vazou");
      } finally {
        API.atrasoRec61 = 0;
      }
      const st = await dias();
      assert.strictEqual(st[1], "agendado");
      assert.strictEqual(st[2], "pendente");
    });

    assert.deepStrictEqual(API.excecoes, [], "exceções no navegador: " + API.excecoes.join(" | "));
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    server.close();
    try { fs.rmSync(perfil, { recursive: true, force: true }); } catch (_) { /* perfil em uso */ }
  }
});
