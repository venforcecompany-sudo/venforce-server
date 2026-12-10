/* SEO em lote (anuncios-meli-seo-lote.js) — teste de UI no Chrome headless via CDP.
   Página mínima própria (a tela anuncios-meli.html está sendo reescrita): carrega
   tokens + componentes + o módulo e chama window.AMSeoLote.abrir(ctx) com uma `api`
   falsa no navegador, no contrato de POST /seo/titulos, POST /seo/descricao e
   PATCH /conteudo. Harness copiado de anuncios-meli-promocoes-rebate-ui.test.js. */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const USER_DATA_DIR = path.join(os.platform() === "win32" ? "C:\\tmp" : "/tmp", `vf-seo-lote-${process.pid}`);

const PAGINA = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>SEO em lote</title>
<link rel="stylesheet" href="css/vf-tokens-v2.css"><link rel="stylesheet" href="css/vf-components-v2.css">
<link rel="stylesheet" href="css/pages/anuncios-meli-seo-lote.css"></head>
<body><button id="abridor" type="button">SEO em lote</button>
<script src="anuncios-meli-seo-lote.js"></script>
<script>
(function () {
  var F = window.F = { chamadas: [], emVoo: 0, picoGerar: 0, picoEscrita: 0, toasts: [], terminou: 0, modo: "normal" };
  function anuncio(id, titulo, score, extra) {
    return Object.assign({ item_id: id, titulo: titulo, sku: "SKU-" + id, status: "active", score_venforce: score,
      catalog_listing: false, family_name: null }, extra || {});
  }
  F.anuncios = [
    anuncio("MLB1", "Garrafa térmica 1L", 85),
    anuncio("MLB2", "Copo inox 500ml", 40),
    anuncio("MLB3", '<img src=x onerror="window.__xss=1">Kit facas', 70),
    anuncio("MLB4", "Tábua de corte", null),
    anuncio("MLB5", "Pausado", 10, { status: "paused" }),
    anuncio("MLB6", "Fone catálogo", 50, { catalog_listing: true }),
    anuncio("MLB7", "Panela falha", 30),
  ];
  function espera(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  F.api = function (path, opts) {
    var m = path.match(/^\\/anuncios-meli\\/([^/]+)\\/(.+)$/);
    var id = decodeURIComponent(m[1]), rota = m[2];
    F.chamadas.push({ path: path, method: opts.method, body: opts.body });
    var escrita = rota === "conteudo";
    F.emVoo++;
    if (escrita) F.picoEscrita = Math.max(F.picoEscrita, F.emVoo); else F.picoGerar = Math.max(F.picoGerar, F.emVoo);
    return espera(escrita ? 30 : 60).then(function () {
      F.emVoo--;
      if (F.modo === "admin") return { status: 403, data: { ok: false, motivo: "Acesso restrito." } };
      if (rota === "seo/titulos") {
        if (id === "MLB7") return { status: 200, data: { ok: false, codigo: "AI_ERROR", motivo: "A IA não respondeu." } };
        if (id === "MLB6") return { status: 409, data: { ok: false, codigo: "TITULO_NAO_EDITAVEL", motivo: "x" } };
        return { status: 200, data: { ok: true, limite: 60, sugestoes: [
          { titulo: id + " título B", chars: 14, score: 70 },
          { titulo: id + " título A", chars: 14, score: 92 },
        ] } };
      }
      if (rota === "seo/descricao") return { status: 200, data: { ok: true, descricao: "Descrição nova de " + id, chars: 21, limite: 50000 } };
      if (rota === "conteudo") {
        var res = {};
        if (opts.body.titulo !== undefined) res.titulo = id === "MLB3" ? { ok: false, motivo: "Item com vendas não aceita troca de título." } : { ok: true };
        if (opts.body.descricao !== undefined) res.descricao = { ok: true };
        return { status: 200, data: { ok: true, resultados: res } };
      }
      return { status: 404, data: { ok: false } };
    });
  };
  F.ctx = function (extra) {
    return Object.assign({ api: F.api, clienteSlug: "n97", contaMlId: "42", mlbs: null, anuncios: F.anuncios,
      toast: function (m, t) { F.toasts.push([m, t]); }, aoTerminar: function () { F.terminou++; },
      abrirTransferencia: function () {} }, extra || {});
  };
  document.getElementById("abridor").addEventListener("click", function () { AMSeoLote.abrir(F.ctx(window.__extra)); });
})();
</script></body></html>`;

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/__seo-lote.html") { res.writeHead(200, { "Content-Type": "text/html" }); res.end(PAGINA); return; }
    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) { res.writeHead(403).end("forbidden"); return; }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
      res.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitChrome(port) {
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { /* ainda subindo */ }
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
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "Falha na avaliação do navegador");
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message, tentativas = 200) {
  for (let i = 0; i < tentativas; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try { await fn(); console.log(`ok ${checks} - ${name}`); }
  catch (err) { failures += 1; console.error(`not ok ${checks} - ${name}: ${err.message}`); }
}

const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const texto = (sel) => `((${q(sel)} || {}).textContent || "").replace(/\\s+/g, " ").trim()`;
const clicar = (cdp, sel) => cdp.evaluate(`${q(sel)}.click()`);
const linhas = `Array.from(document.querySelectorAll(".amsl-tabela tbody tr"))`;
const linha = (mlb) => `[data-amsl-mlb="${mlb}"]`;
const estado = (mlb) => `(${q(linha(mlb))} || {dataset:{}}).dataset.estado`;

async function foto(cdp, nome) {
  if (!process.env.VF_SHOTS) return;
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(process.env.VF_SHOTS, nome + ".png"), Buffer.from(r.data, "base64"));
}

async function abrirPagina(cdp, porta) {
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/__seo-lote.html` });
  await waitFor(cdp, "window.AMSeoLote && window.F", "módulo não carregou");
}
async function abrirAssistente(cdp, extra) {
  await cdp.evaluate(`window.__extra = ${extra || "null"}; document.getElementById("abridor").focus(); document.getElementById("abridor").click()`);
  await waitFor(cdp, q(".amsl-modal"), "modal não abriu");
}

async function run() {
  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 24000 + Math.floor(Math.random() * 900);
  const chrome = childProcess.spawn("google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=1400,900", `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${USER_DATA_DIR}`, "about:blank",
  ], { stdio: "ignore" });
  let cdp;
  const excecoes = [];
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    cdp.onEvent = (method, params) => {
      if (method === "Runtime.exceptionThrown") {
        excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
      }
    };
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
    await abrirPagina(cdp, porta);

    // ── Seleção pela página ──────────────────────────────────────────────────
    await check("S1 — sem seleção: só ativos da página, do menor score ao maior, com o catálogo travado", async () => {
      await abrirAssistente(cdp);
      assert.strictEqual(await cdp.evaluate(`document.querySelector(".amsl-modal").getAttribute("role")`), "dialog");
      assert.strictEqual(await cdp.evaluate(`document.querySelector(".amsl-modal").getAttribute("aria-modal")`), "true");
      const ordem = await cdp.evaluate(`${linhas}.map(tr => tr.querySelector(".amsl-anuncio small").textContent.split(" ")[0])`);
      assert.deepStrictEqual(ordem, ["MLB7", "MLB2", "MLB6", "MLB3", "MLB1", "MLB4"], "ordem por score, pausado fora");
      // Começa marcando abaixo de 80 (sem score também), e o catálogo fica desabilitado sem a descrição.
      const marcados = await cdp.evaluate(`Array.from(document.querySelectorAll('[data-campo="marcar"]:checked')).length`);
      assert.strictEqual(marcados, 4);
      assert.strictEqual(await cdp.evaluate(`${q('[data-campo="marcar"][data-i="2"]')}.disabled`), true);
      assert.match(await cdp.evaluate(texto('[data-acao="gerar"]')), /Gerar SEO de 4 anúncios/);
      assert.strictEqual(await cdp.evaluate("window.__xss"), undefined, "título com HTML foi interpretado");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === ${q('[data-acao="gerar"]')}`), true, "foco inicial no botão principal");
    });
    await check("S2 — atalhos de faixa e a opção de descrição liberam o catálogo", async () => {
      await clicar(cdp, '[data-faixa="baixo"]');
      assert.match(await cdp.evaluate(texto('[data-acao="gerar"]')), /Gerar SEO de 2 anúncios/); // MLB7 e MLB2 (catálogo travado)
      await clicar(cdp, '[data-faixa="todos"]');
      assert.match(await cdp.evaluate(texto('[data-acao="gerar"]')), /Gerar SEO de 5 anúncios/);
      await clicar(cdp, '[data-campo="incluir-descricao"]');
      assert.match(await cdp.evaluate(texto('[data-acao="gerar"]')), /Gerar SEO de 6 anúncios/);
      assert.match(await cdp.evaluate(texto("tbody tr:nth-child(3)")), /só a descrição/);
      await clicar(cdp, '[data-campo="incluir-descricao"]');
      await clicar(cdp, '[data-faixa="abaixo"]');
      assert.match(await cdp.evaluate(texto('[data-acao="gerar"]')), /Gerar SEO de 4 anúncios/);
    });
    await check("S3 — Tab e Shift+Tab ficam presos no modal", async () => {
      await cdp.evaluate(`${q('[data-acao="fechar"]')}.focus()`);
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
      assert.strictEqual(await cdp.evaluate(`!!document.activeElement.closest(".amsl-modal")`), true);
    });

    // ── Geração ──────────────────────────────────────────────────────────────
    await check("G1 — gera poucos em paralelo, com status por linha, sem escrever no ML", async () => {
      await clicar(cdp, '[data-acao="gerar"]');
      await waitFor(cdp, `${estado("MLB7")} === "gerando" || ${estado("MLB7")} === "falhou"`, "linha não começou");
      assert.match(await cdp.evaluate(texto(".amsl-progresso")), /^Gerando: \d+ de 4/);
      assert.ok(await cdp.evaluate(`${linhas}.some(tr => /Na fila/.test(tr.textContent))`), "faltou 'Na fila'");
      await waitFor(cdp, `/Lote concluído/.test(${texto(".amsl-progresso")})`, "lote não terminou", 300);
      assert.strictEqual(await cdp.evaluate("F.picoGerar"), 2, "paralelismo diferente de 2");
      assert.strictEqual(await cdp.evaluate(`F.chamadas.filter(c => c.method !== "POST").length`), 0, "escreveu durante a geração");
      const corpo = await cdp.evaluate("F.chamadas[0].body");
      assert.deepStrictEqual(corpo, { clienteSlug: "n97", clienteContaId: "42" });
      assert.strictEqual(await cdp.evaluate(`F.chamadas.some(c => /descricao/.test(c.path))`), false, "gerou descrição sem pedir");
      assert.match(await cdp.evaluate(texto(".amsl-progresso")), /3 de 4 prontos/);
      assert.strictEqual(await cdp.evaluate(estado("MLB7")), "falhou");
      assert.match(await cdp.evaluate(texto(linha("MLB7"))), /Falhou: A IA não respondeu\./);
      await foto(cdp, "seo-lote-resultados");
    });
    await check("G2 — títulos do maior score para o menor, o melhor já escolhido, com opção de manter o atual", async () => {
      const ops = await cdp.evaluate(`Array.from(document.querySelectorAll('${linha("MLB2")} .amsl-sug li')).map(li => li.textContent.replace(/\\s+/g, " ").trim())`);
      assert.deepStrictEqual(ops, ["92MLB2 título A14/60", "70MLB2 título B14/60", "Manter o título atual"]);
      assert.strictEqual(await cdp.evaluate(`${q(`${linha("MLB2")} input[type=radio]:checked`)}.dataset.j`), "0");
      assert.match(await cdp.evaluate(texto('[data-acao="revisar"]')), /Aplicar no Mercado Livre \(3\)/);
    });
    await check("G3 — 'Manter o título atual' tira o anúncio da aplicação, e o foco fica no controle", async () => {
      await clicar(cdp, `${linha("MLB4")} input[data-j="-1"]`);
      assert.match(await cdp.evaluate(texto('[data-acao="revisar"]')), /\(2\)/);
      assert.match(await cdp.evaluate(texto(linha("MLB4"))), /Nada a trocar/);
      await cdp.evaluate(`${q(`${linha("MLB4")} input[data-j="1"]`)}.focus(); ${q(`${linha("MLB4")} input[data-j="1"]`)}.click()`);
      assert.strictEqual(await cdp.evaluate(`document.activeElement.dataset.k`), "t-5-1");
      assert.match(await cdp.evaluate(texto('[data-acao="revisar"]')), /\(3\)/);
      await clicar(cdp, `${linha("MLB2")} [data-campo="aplicar"]`);
      assert.match(await cdp.evaluate(texto('[data-acao="revisar"]')), /\(2\)/);
    });

    // ── Confirmação e escrita ────────────────────────────────────────────────
    await check("C1 — confirmação mostra antes → depois e só escreve no Confirmar", async () => {
      await clicar(cdp, '[data-acao="revisar"]');
      await waitFor(cdp, q(".amsl-confirmacao"), "confirmação não abriu");
      assert.match(await cdp.evaluate(texto(".amsl-confirmacao h2")), /Aplicar SEO em 2 anúncios/);
      const corpo = await cdp.evaluate(texto(".amsl-tabela--confirma tbody"));
      assert.match(corpo, /MLB3.*Kit facas.*MLB3 título A/);
      assert.match(corpo, /MLB4\s*Tábua de corte\s*MLB4 título B/);
      assert.strictEqual(await cdp.evaluate(`F.chamadas.filter(c => c.method === "PATCH").length`), 0);
      await clicar(cdp, '[data-acao="cancelar-envio"]');
      await waitFor(cdp, q('[data-acao="revisar"]'), "não voltou aos resultados");
      await clicar(cdp, '[data-acao="revisar"]');
      await waitFor(cdp, q('[data-acao="confirmar"]'));
    });
    await check("C2 — escreve um por vez pelo PATCH /conteudo, mostra o resultado e chama aoTerminar uma vez", async () => {
      await clicar(cdp, '[data-acao="confirmar"]');
      await waitFor(cdp, `/Enviando \\d de 2/.test(${texto(".amsl-andamento")})`, "andamento não apareceu");
      // Esc não fecha enquanto envia.
      await cdp.evaluate(`${q(".amsl-modal")}.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      assert.ok(await cdp.evaluate(q(".amsl-modal")), "fechou durante o envio");
      await waitFor(cdp, q('[data-acao="revisar"]'), "não voltou aos resultados", 300);
      const patches = await cdp.evaluate(`F.chamadas.filter(c => c.method === "PATCH").map(c => [c.path, c.body])`);
      assert.deepStrictEqual(patches, [
        ["/anuncios-meli/MLB3/conteudo", { clienteSlug: "n97", clienteContaId: "42", titulo: "MLB3 título A" }],
        ["/anuncios-meli/MLB4/conteudo", { clienteSlug: "n97", clienteContaId: "42", titulo: "MLB4 título B" }],
      ]);
      assert.strictEqual(await cdp.evaluate("F.picoEscrita"), 1, "escreveu em paralelo");
      assert.strictEqual(await cdp.evaluate("F.terminou"), 1);
      assert.match(await cdp.evaluate(texto(linha("MLB3"))), /Recusado: Título: Item com vendas não aceita troca de título\./);
      assert.match(await cdp.evaluate(texto(linha("MLB4"))), /Aplicado no Mercado Livre/);
      assert.match(await cdp.evaluate(texto(".amsl-acoes .amsl-nota--erro")), /1 de 2 aplicados/);
      // O aplicado sai da conta; o recusado pode ser reenviado.
      assert.match(await cdp.evaluate(texto('[data-acao="revisar"]')), /\(1\)/);
      assert.match(await cdp.evaluate(`(F.toasts[F.toasts.length - 1] || [])[1]`), /is-warning/);
    });
    await check("C3 — Esc fecha e devolve o foco a quem abriu", async () => {
      await cdp.evaluate(`${q(".amsl-modal")}.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await waitFor(cdp, `!${q(".amsl-overlay")}`, "não fechou");
      assert.strictEqual(await cdp.evaluate(`document.activeElement.id`), "abridor");
    });

    // ── Seleção da lista, catálogo + descrição ───────────────────────────────
    await check("D1 — seleção da lista: entra como veio; catálogo só gera e aplica a descrição", async () => {
      await cdp.evaluate("F.chamadas = []; F.terminou = 0");
      await abrirAssistente(cdp, `{ mlbs: ["MLB6", "MLB1"] }`);
      assert.match(await cdp.evaluate(texto(".amsl-cabecalho p")), /selecionados/);
      assert.match(await cdp.evaluate(texto('[data-acao="gerar"]')), /Gerar SEO de 1 anúncio$/);
      await clicar(cdp, '[data-campo="incluir-descricao"]');
      await clicar(cdp, '[data-acao="gerar"]');
      await waitFor(cdp, `/Lote concluído/.test(${texto(".amsl-progresso")})`, "lote não terminou", 300);
      const paths = await cdp.evaluate(`F.chamadas.map(c => c.path).sort()`);
      assert.deepStrictEqual(paths, ["/anuncios-meli/MLB1/seo/descricao", "/anuncios-meli/MLB1/seo/titulos", "/anuncios-meli/MLB6/seo/descricao"]);
      assert.match(await cdp.evaluate(texto(linha("MLB6"))), /Título definido pelo Mercado Livre/);
      assert.strictEqual(await cdp.evaluate(`!!${q(`${linha("MLB6")} .amsl-sug`)}`), false);
      await clicar(cdp, `${linha("MLB6")} [data-acao="ver-descricao"]`);
      assert.match(await cdp.evaluate(texto(`${linha("MLB6")} .amsl-texto`)), /Descrição nova de MLB6/);
      await clicar(cdp, '[data-acao="revisar"]');
      await waitFor(cdp, q('[data-acao="confirmar"]'));
      await clicar(cdp, '[data-acao="confirmar"]');
      await waitFor(cdp, q('[data-acao="revisar"]'), "envio não terminou", 300);
      const corpos = await cdp.evaluate(`F.chamadas.filter(c => c.method === "PATCH").map(c => c.body)`);
      const mlb6 = corpos.find((c) => c.descricao === "Descrição nova de MLB6");
      assert.ok(mlb6 && mlb6.titulo === undefined, "catálogo mandou título");
      assert.ok(corpos.some((c) => c.titulo === "MLB1 título A" && c.descricao === "Descrição nova de MLB1"));
      assert.strictEqual(await cdp.evaluate("F.terminou"), 1);
      await cdp.evaluate("AMSeoLote.fechar()");
    });
    await check("D2 — catálogo sem a descrição é pulado (vem do servidor também: 409 TITULO_NAO_EDITAVEL)", async () => {
      await cdp.evaluate("F.chamadas = []");
      // Linha sem os dados da página: só o servidor sabe que é catálogo.
      await abrirAssistente(cdp, `{ mlbs: ["MLB6"], anuncios: [] }`);
      await clicar(cdp, '[data-acao="gerar"]');
      await waitFor(cdp, `${estado("MLB6")} === "pulado"`, "não pulou", 300);
      assert.match(await cdp.evaluate(texto(linha("MLB6"))), /Pulado: Título definido pelo Mercado Livre/);
      assert.strictEqual(await cdp.evaluate(`${q('[data-acao="revisar"]')}.disabled`), true);
      await cdp.evaluate("AMSeoLote.fechar()");
    });

    // ── Teto e restrição de administrador ────────────────────────────────────
    await check("T1 — seleção acima do teto: só os 50 primeiros, com aviso", async () => {
      await abrirAssistente(cdp, `{ mlbs: Array.from({ length: 60 }, (_, i) => "MLBX" + i), anuncios: [] }`);
      assert.strictEqual(await cdp.evaluate(`${linhas}.length`), 50);
      assert.match(await cdp.evaluate(texto(".amsl-nota--aviso")), /10 anúncios ficaram de fora: o lote vai até 50/);
      await cdp.evaluate("AMSeoLote.fechar()");
    });
    await check("A1 — 403 sem código (não é admin): para o lote e explica", async () => {
      await cdp.evaluate(`F.modo = "admin"; F.chamadas = []`);
      await abrirAssistente(cdp);
      await clicar(cdp, '[data-acao="gerar"]');
      await waitFor(cdp, `/restrita a administradores/.test(${texto(".amsl-erro")})`, "aviso de admin ausente", 300);
      await waitFor(cdp, `/Lote concluído/.test(${texto(".amsl-progresso")})`, "lote não parou", 300);
      assert.ok(await cdp.evaluate(`F.chamadas.length <= 2`), "continuou chamando depois do 403");
      assert.ok(await cdp.evaluate(`${linhas}.some(tr => tr.dataset.estado === "parado" && /Não gerado/.test(tr.textContent))`));
      assert.strictEqual(await cdp.evaluate(`${q(".amsl-erro")}.getAttribute("role")`), "alert");
      await cdp.evaluate(`F.modo = "normal"; AMSeoLote.fechar()`);
    });

    // ── Modo escuro ──────────────────────────────────────────────────────────
    await check("E1 — modo escuro troca a superfície do modal pelos tokens", async () => {
      await abrirAssistente(cdp);
      const claro = await cdp.evaluate(`getComputedStyle(${q(".amsl-modal")}).backgroundColor`);
      await cdp.evaluate(`document.documentElement.setAttribute("data-theme", "dark")`);
      const escuro = await cdp.evaluate(`getComputedStyle(${q(".amsl-modal")}).backgroundColor`);
      assert.notStrictEqual(claro, escuro);
      await foto(cdp, "seo-lote-escuro");
      await cdp.evaluate(`document.documentElement.removeAttribute("data-theme"); AMSeoLote.fechar()`);
    });

    await check("Z — nenhuma exceção de JavaScript durante os fluxos", async () => {
      assert.deepStrictEqual(excecoes, []);
    });

    console.log(`\n${failures ? "RED" : "GREEN"}: ${checks - failures}/${checks} checks passaram; ${failures} falharam.`);
    if (failures) process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    server.close();
    await sleep(500);
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch (_) { /* Chrome ainda segurando arquivos */ }
  }
}
run().catch((err) => { console.error(err); process.exitCode = 1; });
