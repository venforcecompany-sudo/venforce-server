/*
 * Ofertas relâmpago Shopee — V1 · Painel integrado (página real).
 *
 * Chrome headless de verdade, 100% offline: a página é servida deste diretório, toda
 * chamada à API de produção é interceptada (Fetch.requestPaused) e respondida com dados
 * no formato real das 11 rotas de /shopee/live/flash-sale. O vf-shell.js é trocado por
 * um stub mínimo que só expõe window.VF.context e emite `vf:context` — exatamente a
 * interface que a tela consome; o Shell em si tem testes próprios.
 *
 * Prova: layout em abas no padrão do portal (Ofertas · Recorrência diária · Regras da Shopee),
 * detalhe em drawer com miniatura do anúncio e um só preço promocional, nenhuma rolagem
 * horizontal (desktop e estreito),
 * recursos existentes preservados, "Configurar OR base" + "Usar como base", prévia real
 * (% por variação, fixo por anúncio, exceções, revalidar desconto, 20 anúncios), dias com
 * janela integral / dia ocupado, recorrência pelo contrato do backend (GET/PUT da config,
 * pausa/retomada, prévia somente leitura, histórico; RECORRENCIA-CONTRATO.md §1–§5, com
 * mocks), persistência por loja após recarregar, duplicação pelas rotas existentes com o
 * preço da base (parando no primeiro lote com failed_items), isolamento por conta e
 * descarte de resposta antiga ao trocar de loja.
 *
 * Rodar: node Portal/shopee-flash-sale-ui.test.js   (CHROME_BIN opcional)
 */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const PROD_HOST = "venforce-server.onrender.com";
const CHROME = process.env.CHROME_BIN
  || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "google-chrome");

// ---------- datas (local) ----------
function inicioDia(off, h, m) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + off); d.setHours(h || 0, m || 0, 0, 0); return Math.floor(d.getTime() / 1000); }

// ---------- dados no formato real ----------
const OFERTAS_48 = [
  { flash_sale_id: 900, timeslot_id: 12, status: 1, start_time: inicioDia(2), end_time: inicioDia(2, 23, 59), type: 1, enabled_item_count: 1, item_count: 1, remindme_count: 0, click_count: 0 },
  { flash_sale_id: 901, timeslot_id: 5, status: 2, start_time: inicioDia(-6), end_time: inicioDia(-6, 23, 59), type: 3, enabled_item_count: 3, item_count: 3, remindme_count: 4, click_count: 9 },
  { flash_sale_id: 902, timeslot_id: 6, status: 2, start_time: inicioDia(-9), end_time: inicioDia(-9, 23, 59), type: 3, enabled_item_count: 25, item_count: 25, remindme_count: 0, click_count: 0 },
];
const ITENS_901 = {
  item_info: [
    { item_id: 101, item_name: "Panela 5 peças", purchase_limit: 2 },
    { item_id: 102, item_name: "Tábua bambu", image: "br-11134207-7r98o-tabua01", purchase_limit: 3, item_status: 1, original_price: 59.9, input_promotion_price: 44.9, promotion_price_with_tax: 44.9, stock: 120, campaign_stock: 30 },
    { item_id: 103, item_name: "Potes herméticos com tampa de bambu e trava lateral, kit com 10 unidades de tamanhos variados", purchase_limit: 1, item_status: 1, original_price: 69.9, input_promotion_price: 64.9, promotion_price_with_tax: 66.9, stock: 8, campaign_stock: 4 },
  ],
  models: [
    { item_id: 101, model_id: 1, model_name: "Vermelho", status: 1, original_price: 259.9, input_promotion_price: 189.9, stock: 37, campaign_stock: 10 },
    { item_id: 101, model_id: 2, model_name: "Preto", status: 1, original_price: 259.9, input_promotion_price: 189.9, stock: 12, campaign_stock: 5 },
    { item_id: 101, model_id: 3, model_name: "Grafite", status: 1, original_price: 259.9, input_promotion_price: 189.9, stock: 0, campaign_stock: 2 },
  ],
  total_count: 3,
};
const HORARIOS = [
  { timeslot_id: 11, start_time: inicioDia(1), end_time: inicioDia(1, 23, 59) },
  { timeslot_id: 12, start_time: inicioDia(2), end_time: inicioDia(2, 23, 59) },
  { timeslot_id: 13, start_time: inicioDia(3, 12), end_time: inicioDia(3, 23, 59) },
  { timeslot_id: 14, start_time: inicioDia(4), end_time: inicioDia(4, 23, 59) },
  { timeslot_id: 15, start_time: inicioDia(5), end_time: inicioDia(5, 23, 59) },
];
const CRITERIOS = { criteria: [{ criteria_id: 1, min_discount: 10, max_discount: 90 }], pair_ids: [] };
const CONTAS_LIVE = {
  ok: true,
  contas: [
    { clienteContaId: 48, cliente: "Casa Aurora", conta: "Shopee", grant: { status: "active", shopId: 4801 } },
    { clienteContaId: 49, cliente: "Bella Têxtil", conta: "Shopee", grant: { status: "active", shopId: 4901 } },
    { clienteContaId: 50, cliente: "Sem grant", conta: "Shopee", grant: null },
  ],
};
const OFERTAS_49 = [
  { flash_sale_id: 777, timeslot_id: 70, status: 2, start_time: inicioDia(-3), end_time: inicioDia(-3, 23, 59), type: 3, enabled_item_count: 1, item_count: 1 },
];

// ---------- recorrência (contrato do backend, mock em memória por conta) ----------
function diaLocal(off) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + off); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
const REC = { 48: null };
const WORKER = { habilitado: false, timezone: "America/Sao_Paulo", horaLocal: "09:00", proximaExecucaoEm: null };
function getRec(conta) { return { ok: true, clienteContaId: conta, shopId: String(conta * 100 + 1), recorrencia: REC[conta] || null }; }
const AVISO_CRITERIO = "Critério de desconto aplicado pelo mínimo global: a Shopee revalida por categoria.";
function previa(conta, body) {
  const st = ["hoje_livre", "pausado", "ocupado", "sem_periodo", "agendado", "planejado", "planejado"];
  return {
    ok: true, somenteLeitura: true, clienteContaId: conta, shopId: String(conta * 100 + 1), timezone: "America/Sao_Paulo",
    base: { flashSaleId: body.baseFlashSaleId, fingerprint: "sha256:x", anuncios: 3, variacoes: 5 },
    desconto: { minimo: 0.1, maximo: 0.9 },
    simulacao: { bloqueio: null, anuncios: [], anunciosOk: 1, anunciosTotal: 3, variacoesOk: 2, variacoesTotal: 5, unidades: 40, porMotivo: { saldo0: 1, excluido: 1, revalidar: 1 } },
    dias: st.map((s, i) => ({
      data: diaLocal(i), indice: i, status: s, timeslotId: i === 3 ? null : String(10 + i),
      janelaInicio: 0, janelaFim: 0,
      ofertaExistente: s === "ocupado" ? { flashSaleId: "900", status: 1, origem: "manual", startTime: inicioDia(2), endTime: inicioDia(2, 23, 59) }
        : s === "agendado" ? { flashSaleId: "4444", status: 1, origem: "recorrencia", startTime: inicioDia(4), endTime: inicioDia(4, 23, 59) } : null,
    })),
    avisos: [AVISO_CRITERIO],
  };
}
const HIST_48 = { ok: true, clienteContaId: 48, total: 2, offset: 0, limit: 20, execucoes: [
  { id: 31, dia: diaLocal(4), diaExecucao: diaLocal(0), status: "criada", statusLabel: "Oferta e itens criados", flashSaleId: "4444", itens: { anuncios: 2, variacoes: 2, unidades: 40, ignorados: 3 }, erroCodigo: null, criadoEm: new Date().toISOString() },
  { id: 30, dia: diaLocal(2), diaExecucao: diaLocal(-1), status: "pulada", statusLabel: "Dia pulado", flashSaleId: null, itens: null, erroCodigo: "DIA_OCUPADO", criadoEm: new Date().toISOString() },
] };
// Conta 49: origem com 60 anúncios → duplicação em 2 lotes; o 1º volta com failed_items.
const ITENS_777 = {
  item_info: Array.from({ length: 60 }, (_, i) => ({ item_id: 7000 + i, item_name: "Item " + i, purchase_limit: 1, item_status: 1, original_price: 100, input_promotion_price: 80, stock: 5, campaign_stock: 2 })),
  models: [], total_count: 60,
};

const IMAGENS = [];       // URLs de miniatura pedidas ao CDN da Shopee
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const ESCRITAS = [];      // todo método != GET que chegou à API
const CHAMADAS = [];      // todas as URLs da API
let atrasoOfertas49 = 0;
let atrasoRec49 = 0;

// Stub do Shell: só a interface de contexto que a tela usa.
const SHELL_STUB = `
  (function(){
    var st = { id: 48, mk: "shopee" };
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
  try { localStorage.setItem("vf-token", "fs-ui-token"); } catch (e) {}
  window.confirm = function(){ window.__confirms = (window.__confirms||0)+1; return true; };
  window.prompt = function(){ return null; };
`;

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

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitChrome(port) {
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { /* aguardando */ }
    await sleep(50);
  }
  throw new Error("Chrome DevTools não iniciou.");
}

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
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error((result.exceptionDetails.exception && result.exceptionDetails.exception.description) || result.exceptionDetails.text || "Falha na avaliação");
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message) {
  for (let i = 0; i < 120; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

async function foto(cdp, nome) {
  if (!process.env.SFS_SHOT) return;
  const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  fs.writeFileSync(path.join(process.env.SFS_SHOT, nome + ".png"), Buffer.from(r.data, "base64"));
}

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`ok ${checks} - ${name}`);
}

function wire(cdp) {
  const excecoes = [];
  const respond = async (m, p) => {
    try { await cdp.send(m, p); } catch (err) { if (!/Invalid InterceptionId/.test(err.message || "")) throw err; }
  };
  cdp.onEvent = async (method, params) => {
    if (method === "Runtime.exceptionThrown") {
      excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
    }
    if (method !== "Fetch.requestPaused") return;
    const url = params.request.url;
    // Offline: fontes vazias e imagens do CDN da Shopee viram um PNG 1×1.
    if (/fonts.(googleapis|gstatic).com/.test(url)) { await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/css" }], body: "" }); return; }
    if (url.includes("susercontent.com")) {
      IMAGENS.push(url);
      await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "image/png" }], body: PNG_1X1 });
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
    CHAMADAS.push(params.request.method + " " + u.pathname + u.search);
    const json = (obj, code) => respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: code || 200, responseHeaders: [...cors, { name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify(obj)).toString("base64") });
    const ok = (dados, conta) => json({ ok: true, clienteContaId: conta, shopId: String(conta * 100 + 1), shopeeRequestId: "req-" + CHAMADAS.length, aviso: null, dados });

    if (params.request.method !== "GET") {
      let body = null;
      try { body = JSON.parse(params.request.postData || "null"); } catch (_) { body = null; }
      ESCRITAS.push({ method: params.request.method, path: u.pathname, body });
    }
    if (u.pathname === "/shopee/live/contas") { await json(CONTAS_LIVE); return; }
    const m = u.pathname.match(/^\/shopee\/live\/flash-sale\/contas\/(\d+)(\/.*)$/);
    if (!m) { await json({ ok: false, erro: "rota desconhecida no teste" }, 404); return; }
    const conta = Number(m[1]);
    const resto = m[2];
    const q = u.searchParams;
    if (params.request.method === "GET" && resto === "/ofertas") {
      if (conta === 49 && atrasoOfertas49) await sleep(atrasoOfertas49);
      let lista = conta === 48 ? OFERTAS_48 : conta === 49 ? OFERTAS_49 : [];
      if (q.get("startTime")) {
        const a = Number(q.get("startTime")), b = Number(q.get("endTime"));
        lista = lista.filter((o) => o.start_time < b && o.end_time > a);
      }
      await ok({ flash_sale_list: lista, total_count: lista.length }, conta);
      return;
    }
    if (params.request.method === "GET" && resto === "/horarios") { await ok(conta === 48 || conta === 49 ? HORARIOS : [], conta); return; }
    if (resto === "/recorrencia" || resto.startsWith("/recorrencia/")) {
      const body = ESCRITAS.length && ESCRITAS[ESCRITAS.length - 1].path === u.pathname ? ESCRITAS[ESCRITAS.length - 1].body : null;
      if (conta === 49) {
        if (atrasoRec49) await sleep(atrasoRec49);
        await json({ ok: false, code: "NAO_CONFIGURADO", erro: "App Shopee LIVE não configurado neste servidor." }, 503);
        return;
      }
      if (params.request.method === "GET" && resto === "/recorrencia") { await json(getRec(conta)); return; }
      if (params.request.method === "PUT" && resto === "/recorrencia") {
        const ant = REC[conta];
        REC[conta] = {
          id: 12, ativa: ant ? ant.ativa : false, regra: body.regra, excecoes: body.excecoes,
          base: { flashSaleId: body.baseFlashSaleId, timeslotId: "5", startTime: 0, endTime: 0, snapshotVersao: ant ? ant.base.snapshotVersao + 1 : 1, snapshotFingerprint: "sha256:x", snapshotCriadoEm: new Date().toISOString() },
          worker: WORKER, ultimaExecucao: null, criadoEm: new Date().toISOString(), atualizadoEm: new Date().toISOString(),
        };
        await json(getRec(conta));
        return;
      }
      if (params.request.method === "POST" && resto === "/recorrencia/pausa") {
        if (!REC[conta]) { await json({ ok: false, code: "SEM_CONFIGURACAO", erro: "Sem configuração salva." }, 409); return; }
        REC[conta].ativa = !body.pausada;
        await json(getRec(conta));
        return;
      }
      if (params.request.method === "POST" && resto === "/recorrencia/previa") { await json(previa(conta, body)); return; }
      if (params.request.method === "GET" && resto === "/recorrencia/historico") { await json(REC[conta] ? HIST_48 : { ok: true, clienteContaId: conta, total: 0, offset: 0, limit: 20, execucoes: [] }); return; }
      await json({ ok: false, erro: "rota de recorrência fora do contrato" }, 404);
      return;
    }
    if (params.request.method === "GET" && resto === "/criterios") { await ok(CRITERIOS, conta); return; }
    let mm = resto.match(/^\/ofertas\/(\d+)\/itens$/);
    if (params.request.method === "GET" && mm) {
      await ok(Number(mm[1]) === 901 ? ITENS_901 : Number(mm[1]) === 777 ? ITENS_777 : { item_info: [], models: [], total_count: 0 }, conta);
      return;
    }
    mm = resto.match(/^\/ofertas\/(\d+)$/);
    if (params.request.method === "GET" && mm) {
      const of = (conta === 48 ? OFERTAS_48 : OFERTAS_49).find((o) => o.flash_sale_id === Number(mm[1])) || { flash_sale_id: Number(mm[1]), status: 1, type: 1, item_count: 0 };
      await ok(of, conta);
      return;
    }
    if (params.request.method === "POST" && resto === "/ofertas") { await ok({ flash_sale_id: conta === 49 ? 6666 : 5555 }, conta); return; }
    if (params.request.method === "POST" && /^\/ofertas\/5555\/itens$/.test(resto)) { await ok({ failed_items: [] }, conta); return; }
    if (params.request.method === "POST" && /^\/ofertas\/6666\/itens$/.test(resto)) {
      await ok({ failed_items: [{ item_id: 7003, model_id: 0, err_msg: "Preço promocional fora do permitido" }] }, conta);
      return;
    }
    await json({ ok: false, erro: "não previsto no teste" }, 404);
  };
  return excecoes;
}

async function run() {
  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 21000 + Math.floor(Math.random() * 900);
  const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "vf-fs-ui-"));
  const chrome = childProcess.spawn(CHROME, [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${perfil}`, "about:blank",
  ], { stdio: "ignore" });

  let cdp;
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEMENTE });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    const excecoes = wire(cdp);

    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/shopee-flash-sale.html` });
    await waitFor(cdp, "document.querySelectorAll('#corpoOfertas tr[data-fs]').length === 3", "a lista real de ofertas da conta 48 não carregou");

    const $t = (sel) => cdp.evaluate(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent||""`);

    await check("escopo CONTA do Shell: sem seletor próprio de loja", async () => {
      assert.strictEqual(await cdp.evaluate("document.body.dataset.vfScope"), "account");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#selConta,#contaSelect,[data-fk=ctx-loja]').length"), 0);
      assert.match(await $t("#lojaRotulo"), /Casa Aurora/);
    });

    await check("padrão do portal: cabeçalho V2, abas e lista sem rolagem horizontal", async () => {
      assert.match(await $t(".vf-page-header__title"), /Ofertas relâmpago/);
      const abas = await cdp.evaluate("Array.from(document.querySelectorAll('[role=tab]')).map(t=>t.textContent.replace(/\\s+/g,' ').trim())");
      assert.strictEqual(abas.length, 3);
      assert.match(abas[0], /^Ofertas/);
      assert.match(abas[1], /^Recorrência diária/);
      assert.match(abas[2], /Regras da Shopee/);
      assert.strictEqual(await cdp.evaluate("document.getElementById('abaRecorrencia').hidden"), true, "recorrência abre só pela aba");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('style').length"), 0, "estilo vem da folha da página, não de <style> embutido");
      assert.ok(await cdp.evaluate("document.getElementById('cardOfertas').scrollWidth <= document.getElementById('cardOfertas').clientWidth + 1"), "a lista de ofertas não pode rolar na horizontal");
      assert.ok(await cdp.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), "a página não pode rolar na horizontal");
      assert.match(await cdp.evaluate("document.querySelector('#corpoOfertas tr[data-fs=\"900\"]').textContent"), /00:00–23:59/);
    });

    await check("recursos existentes preservados (filtro, detalhe, criar, critérios, ações)", async () => {
      for (const id of ["filtroType", "cardDetalhe", "btnBuscarHorarios", "cardCriterios", "btnOfertasAnterior", "btnOfertasProxima", "btnNovaOferta"]) {
        assert.ok(await cdp.evaluate(`Boolean(document.getElementById('${id}'))`), id + " sumiu");
      }
      const acoes = await cdp.evaluate("Array.from(document.querySelectorAll('#corpoOfertas tr[data-fs=\"900\"] button')).map(b=>b.textContent.trim())");
      assert.ok(acoes.includes("Detalhe"), "Detalhe sumiu: " + acoes);
      assert.ok(acoes.includes("Duplicar"), "Duplicar ausente: " + acoes);
      // Habilitar/Desabilitar e Excluir ficam no detalhe (drawer), junto do contexto da oferta.
      await cdp.evaluate("Array.from(document.querySelectorAll('#corpoOfertas tr[data-fs=\"900\"] button')).find(b=>b.textContent.trim()==='Detalhe').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && document.getElementById('btnDetalheStatus').textContent==='Desabilitar'", "drawer de detalhe não abriu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheExcluir').hidden"), false, "Excluir sumiu do detalhe");
      await cdp.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden", "Esc não fechou o drawer");
      // Nova oferta: drawer com a busca de horários.
      await cdp.evaluate("document.getElementById('btnNovaOferta').click()");
      await waitFor(cdp, "!document.getElementById('cardCriar').hidden", "drawer de nova oferta não abriu");
      await cdp.evaluate("document.getElementById('sfsBackdrop').click()");
      await waitFor(cdp, "document.getElementById('cardCriar').hidden", "clique fora não fechou o drawer");
    });

    await check("detalhe: miniatura do anúncio, um só preço promocional e nada rolando na horizontal", async () => {
      await cdp.evaluate("Array.from(document.querySelectorAll('#corpoOfertas tr[data-fs=\"901\"] button')).find(b=>b.textContent.trim()==='Detalhe').click()");
      await waitFor(cdp, "/Tábua bambu/.test(document.getElementById('corpoItens').textContent)", "itens da oferta 901 não vieram");
      const src = await cdp.evaluate("(document.querySelector('#corpoItens .sfs-thumb img')||{}).src||''");
      assert.strictEqual(src, "https://down-br.img.susercontent.com/file/br-11134207-7r98o-tabua01_tn");
      await waitFor(cdp, "(document.querySelector('#corpoItens .sfs-thumb img')||{}).naturalWidth === 1", "miniatura não carregou");
      assert.ok(await cdp.evaluate("document.querySelectorAll('#corpoItens .sfs-thumb.is-vazia').length >= 1"), "item sem imagem deveria mostrar o ícone neutro");
      const cab = await cdp.evaluate("Array.from(document.querySelectorAll('#cardDetalhe thead th')).map(t=>t.textContent.trim())");
      assert.ok(!cab.some((t) => /imposto|Imagem/i.test(t)), "colunas c/ e s/ imposto e 'Imagem (id)' não podem voltar: " + cab);
      const txt = await $t("#corpoItens");
      assert.match(txt, /com imposto R\$\s?66,90/, "preço com imposto só aparece quando difere");
      assert.strictEqual((txt.match(/com imposto/g) || []).length, 1);
      assert.match(txt, /Potes herméticos com tampa de bambu e trava lateral, kit com 10 unidades de tamanhos variados/, "nome inteiro, sem corte");
      assert.match(txt, /R\$\s?189,90/);
      assert.ok(await cdp.evaluate("(function(b){return b.scrollWidth <= b.clientWidth + 1;})(document.querySelector('#cardDetalhe .vf-drawer__body'))"), "o detalhe não pode rolar na horizontal");
      await sleep(450);
      await foto(cdp, "desktop-detalhe");
      await cdp.evaluate("document.getElementById('btnDetalheFechar').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden", "detalhe não fechou");
    });

    await check("aba de recorrência: configuração à vista; sem base o painel explica e não escreve nada", async () => {
      await cdp.evaluate("document.getElementById('tabRecorrencia').click()");
      await waitFor(cdp, "!document.getElementById('abaRecorrencia').hidden", "aba de recorrência não abriu");
      assert.match(await $t("#painelRecorrencia h2"), /Recorrência diária/);
      assert.ok(await cdp.evaluate("Boolean(document.getElementById('recBaseSelect'))"), "configuração deveria estar sempre à vista");
      assert.match(await $t("#painelRecorrencia"), /Sem oferta-base/i);
      assert.strictEqual(ESCRITAS.length, 0);
      await cdp.evaluate("document.getElementById('tabOfertas').click()");
      assert.ok(CHAMADAS.includes("GET /shopee/live/flash-sale/contas/48/recorrencia"), "GET da recorrência salva não foi feito");
      await waitFor(cdp, "/Nenhuma recorrência salva/.test(document.getElementById('recServidor').textContent)", "estado 'sem configuração' do servidor não apareceu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('recSwitch').disabled"), true, "sem config salva não há o que ligar");
    });

    await check("'Usar como base' só em ofertas elegíveis (≤ 20 anúncios)", async () => {
      assert.ok(await cdp.evaluate("Boolean(document.querySelector('#corpoOfertas tr[data-fs=\"901\"] [data-acao=usar-base]'))"));
      assert.ok(!(await cdp.evaluate("Boolean(document.querySelector('#corpoOfertas tr[data-fs=\"902\"] [data-acao=usar-base]'))")));
      assert.match(await cdp.evaluate("document.querySelector('#corpoOfertas tr[data-fs=\"902\"]').textContent"), /acima do limite de 20/);
    });

    await check("escolher a base carrega os itens reais e simula: % por variação, revalidar desconto, 20 anúncios", async () => {
      await cdp.evaluate("document.querySelector('#corpoOfertas tr[data-fs=\"901\"] [data-acao=usar-base]').click()");
      await waitFor(cdp, "/2 \\/ 20/.test((document.getElementById('recKpiAnuncios')||{}).textContent||'')", "KPI de anúncios não veio");
      assert.strictEqual((await $t("#recKpiUnidades")).trim(), "84"); // 18 + 6 + 60
      assert.match(await $t("#recMotivos"), /Revalidar desconto · 1/);
      assert.match(await $t("#recMotivos"), /Saldo 0 · 1/);
      assert.match(await cdp.evaluate("document.querySelector('#corpoOfertas tr[data-fs=\"901\"]').textContent"), /Oferta-base/);
    });

    await check("fixo é teto total por anúncio e exceção 'Excluir' tira o anúncio", async () => {
      await waitFor(cdp, "!document.getElementById('abaRecorrencia').hidden", "'Usar como base' deveria levar à aba de recorrência");
      await cdp.evaluate("document.querySelector('[data-acao=regra-fixo]').click()");
      await cdp.evaluate("(function(i){ i.value='40'; i.dispatchEvent(new Event('input',{bubbles:true})); })(document.getElementById('recRegraValor'))");
      await waitFor(cdp, "(document.getElementById('recKpiUnidades')||{}).textContent.trim()==='80'", "fixo 40 deveria dar 40 + 40");
      await cdp.evaluate("(function(s){ s.value='excluir'; s.dispatchEvent(new Event('change',{bubbles:true})); })(document.querySelector('[data-excecao=\"102\"]'))");
      await waitFor(cdp, "(document.getElementById('recKpiUnidades')||{}).textContent.trim()==='40'", "exceção excluir não refletiu");
      await cdp.evaluate("(function(i){ i.value='0'; i.dispatchEvent(new Event('input',{bubbles:true})); })(document.getElementById('recRegraValor'))");
      await waitFor(cdp, "/inteiro de 1 a 9999/.test(document.getElementById('recConfig').textContent)", "valor inválido sem mensagem");
    });

    await check("dias com janela Shopee real: ocupado, sem período integral, hoje fora", async () => {
      const dias = await cdp.evaluate("Array.from(document.querySelectorAll('#recDias [data-dia]')).map(b=>b.dataset.status)");
      assert.strictEqual(dias.length, 7);
      assert.strictEqual(dias[0], "hoje_livre");
      assert.strictEqual(dias[2], "ocupado");
      assert.strictEqual(dias[3], "sem_periodo");
      assert.ok(!dias.includes("proxima"), "sem API de recorrência nada pode parecer agendado de verdade");
    });

    await check("anúncios da base: nomes inteiros, miniatura, elegíveis e ignorados, sem alterar a base", async () => {
      const txt = await $t("#recAnuncios");
      assert.match(txt, /Panela 5 peças/);
      assert.match(txt, /Potes herméticos com tampa de bambu e trava lateral, kit com 10 unidades de tamanhos variados/);
      assert.match(txt, /189,90/);
      const cortado = await cdp.evaluate("Array.from(document.querySelectorAll('#recAnuncios .sfs-produto__nome')).some(n => n.scrollWidth > n.clientWidth + 1 || getComputedStyle(n).textOverflow === 'ellipsis')");
      assert.strictEqual(cortado, false, "nome de produto não pode ser cortado");
      assert.ok(await cdp.evaluate("Boolean(document.querySelector('#recAnuncios .sfs-thumb img[src*=\"tabua01\"]'))"), "miniatura no anúncio da base");
      await cdp.evaluate("document.querySelector('[data-previa-filtro=ign]').click()");
      await waitFor(cdp, "!/Tábua bambu/.test(document.getElementById('recAnuncios').textContent) || /Excluído/.test(document.getElementById('recAnuncios').textContent)", "filtro de ignoradas não aplicou");
      await cdp.evaluate("document.querySelector('[data-previa-filtro=todos]').click()");
      assert.ok(await cdp.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), "a aba de recorrência não pode rolar na horizontal");
    });

    await foto(cdp, "desktop-previa");
    const corpoDe = (re) => ESCRITAS.filter((e) => re.test(e.method + " " + e.path)).map((e) => e.body);
    const naoRecorrencia = () => ESCRITAS.filter((e) => !/\/recorrencia/.test(e.path));
    await check("salvar: PUT no formato do contrato, sem 'ativa', sem criar oferta; regra inválida não sai", async () => {
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnSalvarRec').disabled"), true, "regra inválida (0) não pode ser salva");
      await cdp.evaluate("(function(i){ i.value='40'; i.dispatchEvent(new Event('input',{bubbles:true})); })(document.getElementById('recRegraValor'))");
      await waitFor(cdp, "!document.getElementById('btnSalvarRec').disabled", "salvar deveria habilitar com regra válida");
      assert.match(await $t("#recServidor"), /não salv/i);
      await cdp.evaluate("document.getElementById('btnSalvarRec').click()");
      await waitFor(cdp, "/pausada/i.test(document.getElementById('recServidor').textContent)", "estado salvo/pausado não apareceu");
      const puts = corpoDe(/^PUT \/shopee\/live\/flash-sale\/contas\/48\/recorrencia$/);
      assert.deepStrictEqual(puts, [{ baseFlashSaleId: "901", regra: { modo: "fixo", valor: 40 }, excecoes: { 102: { modo: "excluir" } } }]);
      assert.deepStrictEqual(naoRecorrencia(), [], "salvar não pode criar/alterar oferta");
      assert.strictEqual(await cdp.evaluate("document.getElementById('recSwitch').disabled"), false);
      assert.strictEqual(await cdp.evaluate("document.getElementById('recSwitch').getAttribute('aria-checked')"), "false");
      assert.match(await $t("#painelRecorrencia"), /snapshot v1/);
    });

    await check("prévia do servidor (somente leitura): dias, totais e avisos do backend", async () => {
      await waitFor(cdp, "/somente leitura/i.test((document.getElementById('recPreviaServidor')||{}).textContent||'')", "prévia do servidor não apareceu");
      const prev = corpoDe(/^POST \/shopee\/live\/flash-sale\/contas\/48\/recorrencia\/previa$/);
      assert.deepStrictEqual(prev[prev.length - 1], { baseFlashSaleId: "901", regra: { modo: "fixo", valor: 40 }, excecoes: { 102: { modo: "excluir" } }, dias: 7 });
      const txt = await $t("#recPreviaServidor");
      assert.match(txt, /40 un/);
      assert.match(txt, /revalida por categoria/);
      const dias = await cdp.evaluate("Array.from(document.querySelectorAll('#recDias [data-dia]')).map(b=>b.dataset.status)");
      assert.deepStrictEqual(dias, ["hoje_livre", "pausado", "ocupado", "sem_periodo", "agendado", "planejado", "planejado"]);
      await cdp.evaluate("document.querySelector('#recDias [data-dia=\"4\"]').click()");
      await waitFor(cdp, "/4444/.test(document.getElementById('recCorpo').textContent)", "dia agendado deveria citar a oferta criada pela recorrência");
    });

    await check("ligar e pausar: só a rota de pausa, sem reenviar config nem cancelar ofertas", async () => {
      const conf0 = await cdp.evaluate("window.__confirms||0");
      await cdp.evaluate("document.getElementById('recSwitch').click()");
      await waitFor(cdp, "document.getElementById('recSwitch').getAttribute('aria-checked')==='true'", "não ligou");
      assert.ok((await cdp.evaluate("window.__confirms||0")) > conf0, "ligar pede confirmação");
      assert.match(await $t("#recServidor"), /execução automática está desligada no servidor/i);
      await cdp.evaluate("document.getElementById('recSwitch').click()");
      await waitFor(cdp, "document.getElementById('recSwitch').getAttribute('aria-checked')==='false'", "não pausou");
      assert.deepStrictEqual(corpoDe(/\/recorrencia\/pausa$/), [{ pausada: false }, { pausada: true }]);
      assert.strictEqual(corpoDe(/^PUT /).length, 1, "pausa não reenvia a configuração");
      assert.deepStrictEqual(naoRecorrencia(), [], "pausar/ligar não mexe em ofertas");
    });

    await check("histórico de execuções vem do servidor", async () => {
      await waitFor(cdp, "/Dia pulado/.test((document.getElementById('recHistorico')||{}).textContent||'')", "histórico não carregou");
      assert.ok(CHAMADAS.some((c) => /^GET \/shopee\/live\/flash-sale\/contas\/48\/recorrencia\/historico\?offset=0&limit=\d+$/.test(c)));
      const h = await $t("#recHistorico");
      assert.match(h, /Oferta e itens criados/);
      assert.match(h, /4444/);
      assert.match(h, /DIA_OCUPADO/);
    });

    await check("duplicar copia a OR pelas rotas existentes com o preço promocional da base", async () => {
      await cdp.evaluate("document.querySelector('#corpoOfertas tr[data-fs=\"901\"] [data-acao=duplicar]').click()");
      await waitFor(cdp, "!document.getElementById('cardDuplicar').hidden && /3 anúncios/.test(document.getElementById('cardDuplicar').textContent)", "card de duplicação não abriu com os itens");
      await cdp.evaluate("document.getElementById('btnDupHorarios').click()");
      await waitFor(cdp, "document.querySelectorAll('#dupHorarios [data-timeslot]').length > 0", "horários da duplicação não vieram");
      await cdp.evaluate("document.querySelector('#dupHorarios [data-timeslot=\"11\"]').click()");
      await waitFor(cdp, "/5555/.test(document.getElementById('avisoDuplicar').textContent)", "resultado da duplicação não apareceu");
      const criar = ESCRITAS.find((e) => e.path === "/shopee/live/flash-sale/contas/48/ofertas");
      assert.deepStrictEqual(criar.body, { timeslotId: 11 });
      const add = ESCRITAS.find((e) => e.path === "/shopee/live/flash-sale/contas/48/ofertas/5555/itens");
      assert.ok(add, "itens não foram adicionados");
      const panela = add.body.items.find((i) => i.item_id === 101);
      assert.deepStrictEqual(panela.models, [{ model_id: 1, input_promo_price: 189.9, stock: 10 }, { model_id: 2, input_promo_price: 189.9, stock: 5 }]);
      assert.strictEqual(ESCRITAS.filter((e) => /\/ofertas\/901/.test(e.path)).length, 0, "a oferta original não pode ser alterada");
    });

    await check("troca de loja: config isolada por conta e resposta antiga descartada", async () => {
      atrasoOfertas49 = 700;
      atrasoRec49 = 700;
      await cdp.evaluate("window.__setCtx(49)");
      await sleep(80);
      await cdp.evaluate("window.__setCtx(48)");
      await waitFor(cdp, "document.querySelectorAll('#corpoOfertas tr[data-fs]').length === 3", "conta 48 não recarregou");
      await sleep(900);
      assert.strictEqual(await cdp.evaluate("Boolean(document.querySelector('#corpoOfertas tr[data-fs=\"777\"]'))"), false, "resposta atrasada da conta 49 vazou");
      assert.doesNotMatch(await $t("#recServidor"), /NAO_CONFIGURADO/, "erro atrasado da recorrência da conta 49 vazou");
      atrasoOfertas49 = 0;
      atrasoRec49 = 0;
      await cdp.evaluate("window.__setCtx(49)");
      await waitFor(cdp, "Boolean(document.querySelector('#corpoOfertas tr[data-fs=\"777\"]'))", "troca direta 48 → 49 travou (conta 49 não carregou)");
      assert.match(await $t("#painelRecorrencia"), /Sem oferta-base/i, "base da conta 48 vazou para a 49");
      await waitFor(cdp, "/NAO_CONFIGURADO/.test(document.getElementById('recServidor').textContent)", "erro do servidor da conta 49 não apareceu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('recSwitch').disabled"), true, "conta 49 sem config não pode ligar");
      assert.strictEqual(await cdp.evaluate("Boolean(document.getElementById('recHistorico')) && /4444/.test(document.getElementById('recHistorico').textContent)"), false, "histórico da 48 vazou para a 49");
      await cdp.evaluate("window.__setCtx(48)");
      await waitFor(cdp, "(document.querySelector('#corpoOfertas tr[data-fs=\"901\"]')||{}).className === 'is-base' && /\\/ 20/.test((document.getElementById('recKpiAnuncios')||{}).textContent||'')", "a config (base 901) da conta 48 deveria voltar ao retornar");
      assert.strictEqual(await cdp.evaluate("document.getElementById('recRegraValor').value"), "40", "a regra da conta 48 deveria voltar igual");
      await waitFor(cdp, "!document.getElementById('recSwitch').disabled", "config salva da conta 48 deveria voltar");
    });

    await check("conta que não é Shopee ou sem grant: nada carrega", async () => {
      const antes = CHAMADAS.length;
      await cdp.evaluate("window.__setCtx(60, 'meli')");
      await waitFor(cdp, "document.getElementById('conteudoLoja').hidden", "conteúdo deveria sumir");
      assert.match(await $t("#avisoTopo"), /não é uma loja Shopee/);
      await cdp.evaluate("window.__setCtx(50)");
      await waitFor(cdp, "/sem grant ativo/.test(document.getElementById('avisoTopo').textContent)", "aviso de grant ausente");
      await sleep(200);
      assert.ok(!CHAMADAS.slice(antes).some((c) => /flash-sale\/contas\/(60|50)/.test(c)), "não pode chamar a API da conta sem autorização");
    });

    await check("duplicar em 2 lotes: 1º lote com failed_items para o envio (2º lote não sai)", async () => {
      await cdp.evaluate("window.__setCtx(49)");
      await waitFor(cdp, "Boolean(document.querySelector('#corpoOfertas tr[data-fs=\"777\"] [data-acao=duplicar]'))", "conta 49 não carregou");
      await cdp.evaluate("document.querySelector('#corpoOfertas tr[data-fs=\"777\"] [data-acao=duplicar]').click()");
      await waitFor(cdp, "/60 anúncios/.test(document.getElementById('dupResumo').textContent)", "origem com 60 anúncios não carregou");
      await cdp.evaluate("document.getElementById('btnDupHorarios').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#dupHorarios [data-timeslot=\"11\"]'))", "horários da duplicação (49) não vieram");
      await cdp.evaluate("document.querySelector('#dupHorarios [data-timeslot=\"11\"]').click()");
      await waitFor(cdp, "/NÃO foram enviados/.test(document.getElementById('avisoDuplicar').textContent)", "aviso de parada não apareceu");
      await sleep(300);
      const lotes = ESCRITAS.filter((e) => e.path === "/shopee/live/flash-sale/contas/49/ofertas/6666/itens");
      assert.strictEqual(lotes.length, 1, "com failed_items no 1º lote, o 2º não pode ser enviado (enviados: " + lotes.length + ")");
      assert.strictEqual(lotes[0].body.items.length, 50);
      const av = await $t("#avisoDuplicar");
      assert.match(av, /7003/);
      assert.match(av, /recusad/i);
      assert.match(av, /1 lote\(s\) seguinte/);
    });

    await check("persistência por loja: recarregar a página traz a config salva do servidor", async () => {
      await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/shopee-flash-sale.html` });
      await waitFor(cdp, "document.querySelectorAll('#corpoOfertas tr[data-fs]').length === 3", "recarga não listou ofertas");
      await waitFor(cdp, "(document.querySelector('#corpoOfertas tr[data-fs=\"901\"]')||{}).className === 'is-base' && !document.getElementById('recSwitch').disabled", "base salva (901) não foi restaurada do servidor");
      await waitFor(cdp, "document.getElementById('recRegraValor') && document.getElementById('recRegraValor').value === '40'", "regra salva não voltou");
      assert.strictEqual(await cdp.evaluate("document.querySelector('[data-acao=regra-fixo]').getAttribute('aria-pressed')"), "true");
      await waitFor(cdp, "(document.querySelector('[data-excecao=\"102\"]')||{}).value === 'excluir'", "exceção salva não voltou");
      assert.doesNotMatch(await $t("#recServidor"), /não salv/i, "config recém-carregada não é rascunho");
    });

    await check("responsivo: no estreito nada rola na horizontal (lista, recorrência, detalhe)", async () => {
      await cdp.evaluate("window.__setCtx(48)");
      await waitFor(cdp, "document.querySelectorAll('#corpoOfertas tr[data-fs]').length === 3", "conta 48 não voltou");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 820, height: 1000, deviceScaleFactor: 1, mobile: false });
      await sleep(150);
      const semRolagem = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && document.getElementById('cardOfertas').scrollWidth <= document.getElementById('cardOfertas').clientWidth + 1";
      await cdp.evaluate("document.getElementById('tabOfertas').click()");
      assert.ok(await cdp.evaluate(semRolagem), "lista rola na horizontal no estreito");
      await foto(cdp, "estreito");
      await cdp.evaluate("document.getElementById('tabRecorrencia').click()");
      await sleep(100);
      assert.ok(await cdp.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), "recorrência rola na horizontal no estreito");
      await foto(cdp, "estreito-recorrencia");
      await cdp.evaluate("document.getElementById('tabOfertas').click()");
      await cdp.evaluate("Array.from(document.querySelectorAll('#corpoOfertas tr[data-fs=\"901\"] button')).find(b=>b.textContent.trim()==='Detalhe').click()");
      await waitFor(cdp, "/Tábua bambu/.test(document.getElementById('corpoItens').textContent)", "detalhe não abriu no estreito");
      assert.ok(await cdp.evaluate("(function(b){return b.scrollWidth <= b.clientWidth + 1;})(document.querySelector('#cardDetalhe .vf-drawer__body'))"), "detalhe rola na horizontal no estreito");
      await sleep(450);
      await foto(cdp, "estreito-detalhe");
    });

    assert.deepStrictEqual(excecoes, [], "exceções no navegador: " + excecoes.join(" | "));
    console.log(`\n${checks} verificações ok — shopee-flash-sale-ui`);
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    server.close();
    try { fs.rmSync(perfil, { recursive: true, force: true }); } catch (_) { /* perfil ainda em uso */ }
  }
}

run().catch((e) => { console.error("FAIL", e && e.stack || e); process.exit(1); });
