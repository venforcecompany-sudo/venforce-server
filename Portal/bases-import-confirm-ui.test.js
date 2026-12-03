/* Real browser regression for import confirmation. All API requests are
 * intercepted; Chrome also cannot resolve external hosts. No real account,
 * token, configured database, or running VenForce backend is used.
 * Run: node Portal/bases-import-confirm-ui.test.js [--baseline]
 * --baseline serves the committed HTML/JS to verify the regression fails.
 */
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { spawn, execFileSync } = require("node:child_process");

const baseline = process.argv.includes("--baseline");
const singleConfirm = process.argv.includes("--single-confirm");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cli = { id: 1, nome: "Cliente Sintético", slug: "sintetico", ativo: true };
const conta = { id: 22, marketplace: "shopee", nome: "Loja Sintética", external_account_id: "900000001", ativo: true };
const createdBase = { id: 101, slug: "base_sintetica", nome: "Base Sintética", marketplace: "shopee", ativo: true, total_skus: 2, skus_com_custo: 2, updated_at: new Date().toISOString() };
const vinculo = { cliente_id: 1, cliente_slug: cli.slug, cliente_nome: cli.nome, cliente_conta_id: 22, conta_nome: conta.nome, marketplace: "shopee" };
const cases = [
  { status: 409, json: { ok: false, code: "BASE_SLUG_ALREADY_EXISTS", erro: "Slug sintético existente." }, message: "Já existe uma base" },
  { status: 422, json: { ok: false, code: "CONTA_INATIVA", erro: "Conta sintética inativa." }, message: "Conta sintética inativa" },
  { status: 500, json: { ok: false, erro: "Falha sintética ao salvar." }, message: "Falha sintética ao salvar" },
];

class Cdp {
  constructor(url) { this.socket = new WebSocket(url); this.nextId = 1; this.pending = new Map(); }
  async open() {
    await new Promise((resolve, reject) => { this.socket.addEventListener("open", resolve, { once: true }); this.socket.addEventListener("error", reject, { once: true }); });
    this.socket.addEventListener("message", ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.id) {
        const task = this.pending.get(msg.id);
        if (!task) return;
        this.pending.delete(msg.id);
        clearTimeout(task.timer);
        if (msg.error) task.reject(new Error(msg.error.message)); else task.resolve(msg.result);
      } else if (this.onEvent) this.onEvent(msg.method, msg.params).catch((e) => this.errors.push(e.message));
    });
    this.errors = [];
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  close() { for (const task of this.pending.values()) clearTimeout(task.timer); this.socket.close(); }
}
async function waitFor(fn, label) {
  for (let i = 0; i < 150; i++) { if (await fn()) return; await sleep(50); }
  throw new Error(`Timeout: ${label}`);
}

async function main() {
  const chromePath = process.env.CHROME_BIN || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome", "/usr/bin/chromium",
  ].find((p) => fs.existsSync(p));
  assert(chromePath, "Set CHROME_BIN to an installed Chrome/Chromium binary.");
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = path.resolve(__dirname, "." + pathname);
    if (!file.startsWith(__dirname + path.sep)) { res.writeHead(403).end(); return; }
    try {
      const data = baseline && ["/bases.js", "/bases.html"].includes(pathname)
        ? execFileSync("git", ["show", `HEAD:Portal${pathname}`], { cwd: __dirname, windowsHide: true })
        : fs.readFileSync(file);
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
      res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(data);
    } catch (_) { res.writeHead(404).end(); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const debugPort = 25000 + Math.floor(Math.random() * 1000);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "vf-import-regression-"));
  const chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", "--disable-background-networking", "--disable-component-update", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", windowsHide: true });
  let cdp, confirmRequests = [], basesReads = 0, saved = false, response = cases[0];
  const exceptions = [];
  try {
    await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok; } catch (_) { return false; } }, "Chrome start");
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl); await cdp.open();
    cdp.onEvent = async (method, params) => {
      if (method === "Runtime.exceptionThrown") exceptions.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
      if (method !== "Fetch.requestPaused") return;
      const { requestId, request } = params;
      if (request.url.startsWith(origin + "/")) { await cdp.send("Fetch.continueRequest", { requestId }); return; }
      const headers = [{ name: "access-control-allow-origin", value: "*" }, { name: "access-control-allow-headers", value: "authorization,content-type" }, { name: "access-control-allow-methods", value: "GET,POST,OPTIONS" }, { name: "content-type", value: "application/json" }];
      const reply = (json, status = 200) => cdp.send("Fetch.fulfillRequest", { requestId, responseCode: status, responseHeaders: headers, body: Buffer.from(JSON.stringify(json)).toString("base64") });
      if (request.method === "OPTIONS") return reply({}, 204);
      const p = new URL(request.url).pathname;
      if (p === "/me/context") return reply({ ok: true, user: { id: 9, nome: "Operador Sintético", role: "admin" }, squads: [], clientes: [cli], permissoes: { podeAdministrar: true } });
      if (p === "/me/portfolio") return reply({ ok: true, squads: [], clientes: [{ ...cli, contas: [{ ...conta, baseVinculada: saved ? { id: 101 } : null }] }] });
      if (p === "/bases") { basesReads++; return reply({ ok: true, bases: saved ? [createdBase] : [] }); }
      if (p === "/base-vinculos") return reply({ ok: true, bases: saved ? [{ ...createdBase, vinculo }] : [] });
      if (p === "/base-vinculos/clientes") return reply({ ok: true, clientes: [cli] });
      if (p === "/clientes/1/contas") return reply({ ok: true, contas: [conta] });
      if (p === "/importar-base") {
        if (!request.postData?.includes('name="confirmar"')) return reply({ ok: true, marketplace: "shopee", total: 2, idsDetectados: 2, preview: [{ id: "1001", id_model: "2001", custo_produto: 10, imposto_percentual: 0.1 }, { id: "1001", id_model: "2002", custo_produto: 20, imposto_percentual: 0.1 }] });
        confirmRequests.push(request.postData);
        await sleep(200); // Keep the request pending to exercise rapid re-entry.
        if (response.status === 200) saved = true;
        return reply(response.json, response.status);
      }
      if (p === "/bases/base_sintetica") return reply({ ok: true, total: 2, marketplace: "shopee", dados: { "1001::model:2001": { produto_id: "1001", id_model: "2001", custo_produto: 10 }, "1001::model:2002": { produto_id: "1001", id_model: "2002", custo_produto: 20 } } });
      // Every other external request (fonts, analytics, images) is fulfilled
      // locally too; it is never continued to the remote host.
      return reply({ ok: true, imagens: [], itens: [], clientes: [], contas: [] });
    };
    await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem('vf-token','synthetic-token');localStorage.setItem('vf-user',JSON.stringify({id:9,nome:'Synthetic',role:'admin'}));` });
    let checks = 0;
    for (const viewport of [{ width: 1018, height: 602 }, { width: 1440, height: 1000 }]) {
      saved = false;
      await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1, mobile: false });
      await cdp.send("Page.navigate", { url: origin + "/bases.html" });
      await waitFor(() => cdp.evaluate("!!document.querySelector('[data-import-conta]')"), "Shopee card");
      await cdp.evaluate("document.querySelector('[data-import-conta]').click()");
      await waitFor(() => cdp.evaluate("document.getElementById('import-conta').value === '22'"), "selected account");
      await cdp.evaluate(`(() => { const input=document.getElementById('import-arquivo');const dt=new DataTransfer();dt.items.add(new File(['ID,ID Model,Custo,Imposto\\n1001,2001,10,0.1\\n1001,2002,20,0.1'], 'sintetica.csv', {type:'text/csv'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('import-nome').value='Base Sintética';window.originalImportFile=input.files[0]; })()`);
      for (const testCase of [...cases, { status: 200, json: { ok: true, mensagem: "Base criada", total: 2, base: "base_sintetica", vinculo } }]) {
        response = testCase;
        await cdp.evaluate("document.getElementById('btn-importar').click()");
        await waitFor(() => cdp.evaluate("document.getElementById('preview-overlay').style.display === 'flex'"), "preview");
        const before = confirmRequests.length, readsBefore = basesReads;
        await cdp.evaluate(`(() => { const b=document.getElementById('preview-confirm');b.click();if (!${singleConfirm}) { b.dispatchEvent(new MouseEvent('click',{bubbles:true}));b.dispatchEvent(new MouseEvent('click',{bubbles:true})); } })()`);
        await waitFor(() => cdp.evaluate("!document.getElementById('preview-confirm').disabled"), "confirmation completed");
        assert.equal(confirmRequests.length - before, 1, "rapid re-entry must issue exactly one confirmation POST");
        for (const [name, value] of Object.entries({ confirmar: "true", marketplace: "shopee", cliente_id: "1", cliente_conta_id: "22", nomeBase: "Base Sintética" })) {
          assert(confirmRequests.at(-1).includes(`name="${name}"\r\n\r\n${value}`), `multipart ${name} preserved`);
        }
        if (testCase.status !== 200) {
          const state = await cdp.evaluate(`(() => { const e=document.getElementById('import-status'),r=e.getBoundingClientRect(),body=e.closest('.vf-modal__body').getBoundingClientRect();return {text:e.textContent,focused:document.activeElement===e,role:e.getAttribute('role'),tabindex:e.getAttribute('tabindex'),visible:r.height>0&&r.top>=body.top&&r.bottom<=body.bottom&&r.top>=0&&r.bottom<=innerHeight,file:document.getElementById('import-arquivo').files[0]===window.originalImportFile,client:document.getElementById('import-cliente').value,account:document.getElementById('import-conta').value,name:document.getElementById('import-nome').value,mp:document.getElementById('import-marketplace').value,modal:document.getElementById('bases-import-backdrop').classList.contains('is-open')}; })()`);
          assert(state.text.includes(testCase.message), state.text);
          assert.equal(state.focused, true, "error must receive focus");
          assert.equal(state.role, "alert", "error must be announced accessibly");
          assert.equal(state.tabindex, "-1");
          assert.equal(state.visible, true, "entire error must be visible inside the scrolling modal");
          assert.equal(state.file, true, "original File object must survive failure");
          assert.equal(state.client, "1"); assert.equal(state.account, "22"); assert.equal(state.name, "Base Sintética"); assert.equal(state.mp, "shopee"); assert.equal(state.modal, true);
        } else {
          await waitFor(() => cdp.evaluate("!!document.querySelector('.vf-bases-conta:not(.is-vazia)')"), "saved account card refresh");
          assert(basesReads > readsBefore, "success must reload bases");
          assert.equal(await cdp.evaluate("document.getElementById('bases-import-backdrop').classList.contains('is-open')"), false);
          assert.equal(await cdp.evaluate("document.getElementById('import-arquivo').files.length"), 0);
          assert.equal(await cdp.evaluate("document.getElementById('import-nome').value"), "");
          assert.equal(await cdp.evaluate("document.getElementById('import-cliente').value"), "");
          assert.equal(await cdp.evaluate("document.getElementById('import-conta').value"), "");
          assert.equal(await cdp.evaluate("document.getElementById('import-status').textContent"), "");
        }
        checks++;
        console.log(`PASS ${viewport.width}x${viewport.height} HTTP ${testCase.status}: single POST, payload, ${testCase.status === 200 ? "reset and refresh" : "visible accessible error, preserved form and manual retry"}`);
        if (process.env.VF_SHOTS) {
          const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
          fs.writeFileSync(path.join(process.env.VF_SHOTS, `import-${viewport.width}-${testCase.status}.png`), Buffer.from(shot.data, "base64"));
        }
      }
    }
    assert.deepEqual(exceptions, [], "no unhandled UI exceptions"); assert.deepEqual(cdp.errors, [], "no interception errors");
    console.log(`GREEN: ${checks}/8 browser scenarios; all external requests intercepted, no backend/database loaded.`);
  } finally {
    if (cdp) cdp.close();
    await new Promise((resolve) => { if (chrome.exitCode !== null) return resolve(); chrome.once("exit", resolve); chrome.kill(); });
    await new Promise((resolve) => server.close(resolve));
    const absoluteProfile = path.resolve(profile);
    assert(absoluteProfile.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(absoluteProfile).startsWith("vf-import-regression-"));
    try { fs.rmSync(absoluteProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) { /* Chrome may briefly hold its disposable profile. */ }
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
