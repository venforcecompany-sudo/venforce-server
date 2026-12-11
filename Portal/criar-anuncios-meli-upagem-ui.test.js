/* Upagem de anúncios ML (criar-anuncios-meli.html, layout B) — teste de UI no
   Chrome headless via CDP. Serve a página real sem o shell (vf-shell.js) e com
   um fetch falso no navegador, no contrato das rotas
   /anuncios-meli/criacao/rascunhos* (criar, clonar, salvar com versão,
   pendências, validar, publicar, descartar). Harness copiado de
   anuncios-meli-seo-lote-ui.test.js. */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const USER_DATA_DIR = path.join(os.platform() === "win32" ? "C:\\tmp" : "/tmp", `vf-upagem-${process.pid}`);

// Backend falso. F.db guarda os rascunhos; F.chamadas registra tudo.
const FAKE = `<script>
(function () {
  localStorage.setItem("vf-token", "tk");
  var F = window.F = { chamadas: [], up: sessionStorage.getItem("up") === "1", lojas: JSON.parse(sessionStorage.getItem("lojas") || "null"), conflito: false, validarErros: null, seq: 2, db: {} };
  F.db[1] = { id: 1, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null, titulo: "Garrafa térmica",
    status: "rascunho", versao: 3, temErro: true, ultimoErro: { motivo: "Atributo inválido", erros: [] },
    atualizadoEm: new Date(Date.now() - 3600e3).toISOString(),
    dados: { title: "Garrafa térmica", category_id: "MLB1", category_name: "Garrafas", condition: "new", listing_type_id: "gold_pro",
      price: 50, available_quantity: 3, pictures: [{ source: "https://img.test/g.jpg" }], attributes: [{ id: "BRAND", value_name: "Stanley" }] } };
  var ATRIBUTOS = [
    { id: "BRAND", name: "Marca", required: true, value_type: "string" },
    { id: "MODEL", name: "Modelo", required: true, value_type: "string" },
    { id: "COLOR", name: "Cor", value_type: "string", variationAttribute: true, values: [{ id: "52049", name: "Preto" }, { id: "52028", name: "Azul" }] },
    { id: "SIZE", name: "Tamanho", value_type: "string", variationAttribute: true },
  ];
  function resumo(r) { var o = Object.assign({}, r); delete o.dados; return o; }
  function pendencias(d) {
    var itens = [];
    var attrs = {}; (d.attributes || []).forEach(function (a) { if (a.value_name || a.value_id) attrs[a.id] = 1; });
    if (!(d.title || d.family_name)) itens.push({ id: "titulo", secao: "produto", campo: "title", rotulo: "Título", quem: "operacao", bloqueia: true });
    if (d.category_id) ["BRAND", "MODEL"].forEach(function (id) {
      if (!attrs[id]) itens.push({ id: "atributo:" + id, secao: "ficha", campo: "attributes", atributoId: id, rotulo: id === "BRAND" ? "Marca" : "Modelo", quem: "operacao", bloqueia: true });
    });
    if (!(d.price > 0)) itens.push({ id: "preco", secao: "preco", campo: "price", rotulo: "Preço de venda", quem: "operacao", bloqueia: true });
    if (!(d.available_quantity > 0)) itens.push({ id: "estoque", secao: "preco", campo: "available_quantity", rotulo: "Estoque disponível", quem: "seller", bloqueia: true });
    if (!(d.custo > 0)) itens.push({ id: "custo", secao: "preco", campo: "custo", rotulo: "Custo do produto", quem: "seller", detalhe: "Sem custo não há margem." });
    var bloq = itens.filter(function (i) { return i.bloqueia; }).length;
    return { ok: true, itens: itens, total: itens.length, bloqueantes: bloq, porQuem: {}, opcionaisVazios: 1, fichaCarregada: true, progresso: Math.round(100 * (6 - bloq) / 6) };
  }
  function rota(metodo, url, corpo) {
    var u = new URL(url);
    var p = u.pathname, qs = u.searchParams;
    if (p === "/anuncios-meli/clientes") return [200, { ok: true, clientes: [{ slug: "loja", nome: "Loja <b>X</b>", mlConectado: true }] }];
    if (p === "/clientes/loja/contas") return [200, { contas: [{ id: 7, nome: "Conta 7" }] }];
    if (p === "/anuncios-meli/criacao/status") return [200, { ok: true, mlConectado: true, tokenValido: true, podePublicar: true, nickname: "LOJAX", mlUserId: "99", contaId: 7, precoAtacadoElegivel: false, modeloUserProducts: F.up, contaMarca: !!F.lojas, lojasOficiais: F.lojas || [] }];
    if (p === "/anuncios-meli/criacao/listing-types") return [200, { ok: true, listingTypes: [{ id: "free", name: "Grátis" }, { id: "gold_special", name: "Clássico" }, { id: "gold_pro", name: "Premium" }] }];
    if (p === "/anuncios-meli/criacao/custos-padrao") return [200, { ok: true, base: { slug: "base-loja", nome: "Base Loja" }, imposto_pct: 8.5, taxa_fixa: 2 }];
    if (p === "/anuncios-meli/criacao/promocoes") return [200, { ok: true, promocoes: [{ id: "P1", tipo: "SELLER_CAMPAIGN", nome: "Black Friday", status: "started" }] }];
    if (p === "/anuncios-meli/criacao/margem") {
      return [200, { ok: true, faltando: corpo.custo > 0 ? [] : ["custo"], resultados: (corpo.precos || []).map(function (preco) {
        var com = Math.round(preco * 0.14 * 100) / 100;
        var frete = corpo.frete === "gratis" || preco >= 79 ? 20 : 0;
        var imp = Math.round(preco * (corpo.imposto_pct || 0) / 100 * 100) / 100;
        var lucro = corpo.custo > 0 ? Math.round((preco - com - frete - imp - corpo.custo - (corpo.taxa_fixa || 0)) * 100) / 100 : null;
        return { preco: preco, freteGratis: frete > 0, freteObrigatorio: preco >= 79, comissao: com, comissaoPct: 14, frete: frete, imposto: imp, custo: corpo.custo || null,
          taxaFixa: corpo.taxa_fixa || 0, lucro: lucro, margemPct: lucro == null ? null : Math.round(lucro / preco * 10000) / 100, motivos: [] };
      }) }];
    }
    if (p === "/anuncios-meli/criacao/categorias") return [200, { ok: true, categorias: [{ category_id: "MLB2", category_name: "Fones", domain_name: "Fones" }] }];
    if (/\\/atributos$/.test(p)) return [200, { ok: true, atributos: ATRIBUTOS }];
    if (/\\/sale-terms$/.test(p)) return [200, { ok: true, saleTerms: [
      { id: "WARRANTY_TYPE", name: "Tipo de garantia", values: [{ id: "2230280", name: "Garantia do vendedor" }, { id: "2230279", name: "Garantia de fábrica" }] },
      { id: "WARRANTY_TIME", name: "Tempo de garantia" }] }];
    if (p === "/anuncios-meli/criacao/rascunhos" && metodo === "GET") {
      return [200, { ok: true, rascunhos: Object.keys(F.db).map(function (k) { return F.db[k]; }).filter(function (r) { return r.status === "rascunho"; }).map(resumo) }];
    }
    if (p === "/anuncios-meli/criacao/rascunhos" && metodo === "POST") {
      var id = F.seq++;
      F.db[id] = { id: id, clienteSlug: "loja", clienteContaId: corpo.clienteContaId ? Number(corpo.clienteContaId) : 7, origem: "zero", status: "rascunho", versao: 1, dados: corpo.dados, atualizadoEm: new Date().toISOString() };
      return [201, { ok: true, rascunho: F.db[id] }];
    }
    if (p === "/anuncios-meli/criacao/rascunhos/clonar") {
      if (!/MLB-?\\d{6,}/.test(String(corpo.itemId).toUpperCase())) return [400, { ok: false, codigo: "MLB_INVALIDO", motivo: "Informe um código MLB ou o link do anúncio." }];
      var cid = F.seq++;
      F.db[cid] = { id: cid, clienteSlug: "loja", clienteContaId: 7, origem: "clone", origemRef: "MLB1234567", status: "rascunho", versao: 1, atualizadoEm: new Date().toISOString(),
        dados: { title: "Fone JBL Tune 520BT Preto", category_id: "MLB2", category_name: "Fones", condition: "new", listing_type_id: "gold_pro", currency_id: "BRL", buying_mode: "buy_it_now",
          price: 199.9, pictures: [{ source: "https://img.test/a.jpg" }, { source: "https://img.test/b.jpg" }],
          attributes: [{ id: "BRAND", value_name: "JBL" }], sale_terms: [{ id: "WARRANTY_TYPE", value_id: "2230279", value_name: "Garantia de fábrica" }, { id: "WARRANTY_TIME", value_name: "12 meses" }],
          description: "Fone sem fio." } };
      return [201, { ok: true, rascunho: F.db[cid] }];
    }
    var m = p.match(/^\\/anuncios-meli\\/criacao\\/rascunhos\\/(\\d+)(?:\\/(\\w+))?$/);
    if (m) {
      var r = F.db[m[1]];
      if (!r) return [404, { ok: false, codigo: "RASCUNHO_NAO_ENCONTRADO", motivo: "Rascunho não encontrado." }];
      var acao = m[2];
      if (!acao && metodo === "GET") return [200, { ok: true, rascunho: r }];
      if (!acao && metodo === "PUT") {
        if (F.conflito || corpo.versao !== r.versao) return [409, { ok: false, codigo: "CONFLITO_VERSAO", motivo: "x", versaoAtual: r.versao }];
        r.dados = corpo.dados; r.versao += 1; r.titulo = corpo.dados.family_name || corpo.dados.title || null; r.atualizadoEm = new Date().toISOString();
        return [200, { ok: true, rascunho: r }];
      }
      if (!acao && metodo === "DELETE") { r.status = "arquivado"; return [200, { ok: true, rascunho: resumo(r) }]; }
      if (acao === "pendencias") return [200, Object.assign({ rascunhoId: r.id, versao: r.versao }, pendencias(r.dados || {}))];
      if (acao === "validar") {
        if (F.validarErros) return [400, { ok: false, codigo: "ML_VALIDATION", motivo: F.validarMotivo || "O ML recusou.", erros: F.validarErros }];
        return [200, { ok: true, valido: true, erros: [] }];
      }
      if (acao === "publicar") {
        r.status = "publicado"; r.itemId = "MLB777"; r.permalink = "https://produto.test/MLB777";
        var vars = (r.dados && r.dados.variations) || [];
        if (vars.length) {
          r.itens = vars.map(function (v, i) { return { chave: v.id, rotulo: v.attribute_combinations.map(function (c) { return c.value_name; }).join(" · "), item_id: "MLB77" + (7 + i), permalink: "https://produto.test/MLB77" + (7 + i), preco: v.price || r.dados.price }; });
          r.pos = r.dados.promocao ? { custo: { salvo: true, base: { nome: "Base Loja" } }, promocao: { id: "P1", nome: "Black Friday", itens: r.itens.map(function (it, i) { return { item_id: it.item_id, preco: 179.9, status: i ? "aguardando" : "ok", motivo: i ? "Ainda não liberado." : null }; }) } } : null;
          return [201, { ok: true, rascunho: r, itens: r.itens, pos: r.pos, item_id: r.itens[0].item_id, permalink: r.itens[0].permalink, status: "active", descricaoSalva: true }];
        }
        return [201, { ok: true, rascunho: r, item_id: "MLB777", permalink: r.permalink, status: "active", descricaoSalva: true }];
      }
      if (acao === "promocao") {
        r.pos = { custo: r.pos.custo, promocao: { id: "P1", nome: "Black Friday", itens: r.pos.promocao.itens.map(function (x) { return Object.assign({}, x, { status: "ok", motivo: null }); }) } };
        return [200, { ok: true, pos: r.pos, rascunho: r }];
      }
    }
    return [404, { ok: false, motivo: "rota falsa ausente: " + metodo + " " + p }];
  }
  window.fetch = function (url, opts) {
    var o = opts || {};
    var metodo = o.method || "GET";
    var corpo = o.body ? JSON.parse(o.body) : null;
    F.chamadas.push({ metodo: metodo, url: String(url).replace(/^https?:\\/\\/[^/]+/, ""), corpo: corpo });
    var r = rota(metodo, url, corpo);
    return new Promise(function (res) {
      setTimeout(function () { res(new Response(JSON.stringify(r[1]), { status: r[0], headers: { "Content-Type": "application/json" } })); }, 20);
    });
  };
})();
</script>`;

function paginaComFake() {
  const html = fs.readFileSync(path.join(PORTAL_DIR, "criar-anuncios-meli.html"), "utf8");
  return html
    .replace(/<script type="module" src="vf-shell.js"><\/script>/, "")
    .replace("<head>", "<head>" + FAKE);
}

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/criar-anuncios-meli.html") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(paginaComFake()); return; }
    if (/fonts\.googleapis/.test(req.url)) { res.writeHead(204).end(); return; }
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
const visivel = (sel) => `(${q(sel)} && !${q(sel)}.closest("[hidden]"))`;
// Digita num campo como o usuário: valor + evento input que borbulha.
const digitar = (cdp, sel, valor) => cdp.evaluate(`(function(){ var e = ${q(sel)}; e.value = ${JSON.stringify(valor)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
const puts = `F.chamadas.filter(c => c.metodo === "PUT")`;

async function foto(cdp, nome) {
  if (!process.env.VF_SHOTS) return;
  const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  fs.writeFileSync(path.join(process.env.VF_SHOTS, nome + ".png"), Buffer.from(r.data, "base64"));
}

async function abrir(cdp, porta, qs) {
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/criar-anuncios-meli.html${qs || ""}` });
  await waitFor(cdp, "window.F && document.querySelector('#cam-cliente option[value=loja]')", "página não carregou");
}

async function escolherCliente(cdp) {
  await cdp.evaluate(`(function(){ var s = ${q("#cam-cliente")}; s.value = "loja"; s.dispatchEvent(new Event("change")); })()`);
  await waitFor(cdp, `!${q("#cam-zero-go")}.disabled && ${q(".cam-rasc-abrir")}`, "cliente não carregou");
}

async function run() {
  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 24000 + Math.floor(Math.random() * 900);
  const chrome = childProcess.spawn("google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=1440,900", `--remote-debugging-port=${debugPort}`,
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
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await abrir(cdp, porta);

    await check("I1 — início: conta conectada, ações liberadas e rascunhos listados com a situação", async () => {
      assert.strictEqual(await cdp.evaluate(`${q("#cam-zero-go")}.disabled`), true, "liberou sem cliente");
      await escolherCliente(cdp);
      assert.match(await cdp.evaluate(texto("#cam-ml-status")), /Conectado como LOJAX/);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-conta-ml-wrap")}.hidden`), true, "seletor de conta com 1 conta");
      assert.match(await cdp.evaluate(texto(".cam-rascunhos-table tbody")), /Garrafa térmica.*Do zero.*há 1 h.*ML recusou/);
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector("#cam-cliente b")`), false, "nome do cliente virou HTML");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-editor")}.hidden`), true);
      await foto(cdp, "upagem-inicio");
    });

    await check("C1 — clonar: MLB inválido avisa; válido abre o editor preenchido (ficha, garantia, fotos, prévia)", async () => {
      await digitar(cdp, "#cam-clone-ref", "abc");
      await clicar(cdp, "#cam-clone-go");
      await waitFor(cdp, `F.chamadas.some(c => /clonar/.test(c.url))`);
      await sleep(100);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-editor")}.hidden`), true, "abriu com MLB inválido");
      await digitar(cdp, "#cam-clone-ref", "https://produto.mercadolivre.com.br/MLB-1234567-fone");
      await clicar(cdp, "#cam-clone-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-BRAND")}`, "editor não abriu");
      const corpo = await cdp.evaluate(`F.chamadas.filter(c => /clonar/.test(c.url)).pop().corpo`);
      assert.deepStrictEqual(corpo, { clienteSlug: "loja", itemId: "https://produto.mercadolivre.com.br/MLB-1234567-fone" });
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.value`), "Fone JBL Tune 520BT Preto");
      assert.strictEqual(await cdp.evaluate(texto("#cam-ed-title")), "Fone JBL Tune 520BT Preto");
      assert.match(await cdp.evaluate(texto("#cam-ed-eyebrow")), /Clonado de MLB1234567 · Loja <b>X<\/b> · LOJAX/);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-attr-BRAND")}.value`), "JBL");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-st-WARRANTY_TYPE")}.value`), "2230279");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-st-WARRANTY_TIME")}.value`), "12 meses");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-lt-gold_pro")}.checked`), true);
      assert.match(await cdp.evaluate(texto("#cam-category-selected")), /Fones \(MLB2\)/);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-pv-img img")}.getAttribute("src")`), "https://img.test/a.jpg");
      assert.match(await cdp.evaluate(texto("#cam-pv-price")), /199,90/);
      assert.match(await cdp.evaluate(texto("#cam-pv-meta")), /Parcelado sem juros · Frete grátis · 2 fotos/);
      assert.match(await cdp.evaluate("location.search"), /cliente=loja&rascunho=\d+/);
    });

    await check("C2 — ao abrir, os padrões da tela entram no rascunho (requiredAttributeIds) num único PUT", async () => {
      await waitFor(cdp, `${puts}.length >= 1`, "não salvou os padrões");
      await sleep(300);
      const ps = await cdp.evaluate(puts);
      assert.strictEqual(ps.length, 1);
      assert.deepStrictEqual(ps[0].corpo.dados.requiredAttributeIds, ["BRAND", "MODEL"]);
      assert.strictEqual(ps[0].corpo.versao, 1);
      assert.strictEqual(ps[0].corpo.dados.description, "Fone sem fio.");
    });

    await check("P1 — pendências agrupadas por quem resolve, com selos na navegação e Publicar travado", async () => {
      await waitFor(cdp, `/bloqueiam/.test(${texto("#cam-pend-resumo")})`, "pendências não chegaram");
      assert.match(await cdp.evaluate(texto("#cam-pend-resumo")), /2 bloqueiam/);
      assert.match(await cdp.evaluate(texto("#cam-pend-list")), /A operação resolve 1.*Modelo.*Só o seller sabe 2.*Estoque disponível.*Custo do produto.*Sem custo não há margem/);
      assert.strictEqual(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="ficha"] .cam-nav-badge')), "1");
      assert.strictEqual(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="produto"] .cam-nav-badge')), "✓");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true);
      await foto(cdp, "upagem-editor");
    });

    await check("P2 — clicar na pendência leva o foco ao campo", async () => {
      await cdp.evaluate(`Array.from(document.querySelectorAll(".cam-pend-ir")).find(b => /Modelo/.test(b.textContent)).click()`);
      await waitFor(cdp, `document.activeElement && document.activeElement.id === "cam-attr-MODEL"`, "foco não foi ao Modelo");
    });

    await check("S1 — salvar sozinho: várias edições viram um PUT com a versão lida; prévia muda na hora", async () => {
      const antes = await cdp.evaluate(`${puts}.length`);
      await digitar(cdp, "#cam-attr-MODEL", "Tune 520BT");
      await digitar(cdp, "#cam-qty", "30");
      await digitar(cdp, "#cam-price", "210");
      assert.match(await cdp.evaluate(texto("#cam-pv-price")), /210,00/);
      assert.match(await cdp.evaluate(texto("#cam-save-state")), /não salvas/);
      await waitFor(cdp, `${puts}.length === ${antes + 1}`, "não salvou");
      await sleep(400);
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), antes + 1, "mais de um PUT");
      const ultimo = await cdp.evaluate(`${puts}.pop().corpo`);
      assert.strictEqual(ultimo.versao, 2);
      assert.strictEqual(ultimo.dados.price, 210);
      assert.strictEqual(ultimo.dados.available_quantity, 30);
      assert.ok(ultimo.dados.attributes.some((a) => a.id === "MODEL" && a.value_name === "Tune 520BT"));
      assert.strictEqual(ultimo.clienteSlug, "loja");
      await waitFor(cdp, `/Salvo agora/.test(${texto("#cam-save-state")})`, "estado de salvo");
    });

    await check("S2 — pendências recalculadas depois do salvamento liberam Publicar", async () => {
      await waitFor(cdp, `/recomenda/.test(${texto("#cam-pend-resumo")})`, "pendências não atualizaram");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), false);
      assert.strictEqual(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="ficha"] .cam-nav-badge')), "✓");
    });

    await check("V1 — validar no ML: salva antes e mostra os erros do ML", async () => {
      await cdp.evaluate(`F.validarErros = [{ campo: "attributes", mensagem: "Cor inválida", codigo: "item.attributes.invalid" }]`);
      await digitar(cdp, "#cam-custo", "80");
      const antes = await cdp.evaluate(`${puts}.length`);
      await clicar(cdp, "#cam-validate");
      await waitFor(cdp, visivel("#cam-errors .cam-api-error"), "erro não apareceu");
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), antes + 1, "não salvou antes de validar");
      const ordem = await cdp.evaluate(`F.chamadas.map(c => c.metodo + " " + c.url.split("?")[0]).filter(s => /PUT|validar/.test(s)).slice(-2)`);
      assert.match(ordem[0], /^PUT /);
      assert.match(ordem[1], /\/validar$/);
      assert.match(await cdp.evaluate(texto("#cam-errors")), /O Mercado Livre recusaria.*Cor inválida/);
      // Motivo igual à mensagem do erro (como o ML manda): a frase sai uma vez só.
      await cdp.evaluate(`F.validarMotivo = "Cor inválida"`);
      await clicar(cdp, "#cam-validate");
      await waitFor(cdp, `!${q("#cam-validate")}.disabled`);
      assert.strictEqual(await cdp.evaluate(`(${texto("#cam-errors")}.match(/Cor inválida/g) || []).length`), 1, "erro repetido");
      await cdp.evaluate(`F.validarMotivo = null`);
      await waitFor(cdp, `!${q("#cam-validate")}.disabled`);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true, "Publicar liberado após recusa do ML");
      assert.match(await cdp.evaluate(`${q("#cam-publish")}.title`), /recusou/);
      await cdp.evaluate(`F.validarErros = null`);
      await clicar(cdp, "#cam-validate");
      await waitFor(cdp, `/aceitaria/.test(${texto("#cam-validacao")})`, "aceite não apareceu");
      await waitFor(cdp, `!${q("#cam-publish")}.disabled`, "Publicar não voltou depois do aceite");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-errors")}.hidden`), true);
    });

    await check("U1 — publicar: salva o pendente, publica e trava o formulário", async () => {
      await digitar(cdp, "#cam-description", "Fone sem fio, 57 h de bateria.");
      await clicar(cdp, "#cam-publish");
      await waitFor(cdp, visivel("#cam-success"), "sucesso não apareceu");
      const ordem = await cdp.evaluate(`F.chamadas.map(c => c.metodo + " " + c.url.split("?")[0]).filter(s => /PUT|publicar/.test(s)).slice(-2)`);
      assert.match(ordem[0], /^PUT /);
      assert.match(ordem[1], /\/publicar$/);
      const db = await cdp.evaluate(`F.db[${await cdp.evaluate("F.seq - 1")}].dados.description`);
      assert.strictEqual(db, "Fone sem fio, 57 h de bateria.");
      assert.strictEqual(await cdp.evaluate(texto("#cam-success-id")), "MLB777");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-open-link")}.getAttribute("href")`), "https://produto.test/MLB777");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.disabled`), true);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true);
      assert.strictEqual(await cdp.evaluate(texto("#cam-save-state")), "Publicado");
      assert.match(await cdp.evaluate(texto("#cam-ed-eyebrow")), /^Publicado ·/, "cabeçalho ainda diz Rascunho");
      assert.strictEqual(await cdp.evaluate(visivel("#cam-pend-list")), false, "Pronto para publicar? continua visível");
      assert.strictEqual(await cdp.evaluate(visivel("#cam-publish")), false, "botão Publicar continua visível");
      await foto(cdp, "upagem-publicado");
    });

    await check("Z1 — do zero: abre vazio, editável, com Clássico marcado e conta salva no rascunho", async () => {
      await clicar(cdp, "#cam-new-listing");
      await waitFor(cdp, `!${q("#cam-inicio")}.hidden && !${q("#cam-zero-go")}.disabled`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-lt-gold_special")}`, "editor não abriu");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.disabled`), false, "ficou travado do publicado");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.value`), "");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-lt-gold_special")}.checked`), true);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-success")}.hidden`), true);
      const criar = await cdp.evaluate(`F.chamadas.filter(c => c.metodo === "POST" && /rascunhos$/.test(c.url)).pop().corpo`);
      assert.deepStrictEqual(criar.dados, { condition: "new", currency_id: "BRL", buying_mode: "buy_it_now" });
      await waitFor(cdp, `${puts}.length && ${puts}.pop().corpo.dados.listing_type_id === "gold_special"`, "padrão não salvo");
      assert.match(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="produto"] .cam-nav-badge')), /^\d+$/);
    });

    await check("Z2 — categoria buscada carrega ficha e garantia e entra no rascunho", async () => {
      await digitar(cdp, "#cam-category-q", "fone");
      await clicar(cdp, "#cam-category-search");
      await waitFor(cdp, q(".cam-cat-item"), "sem resultados");
      await clicar(cdp, ".cam-cat-item");
      await waitFor(cdp, `${q("#cam-attr-MODEL")} && ${q("#cam-st-WARRANTY_TYPE")}`, "ficha não carregou");
      await waitFor(cdp, `${puts}.pop().corpo.dados.category_id === "MLB2"`, "categoria não salva");
      const d = await cdp.evaluate(`${puts}.pop().corpo.dados`);
      assert.strictEqual(d.category_name, "Fones");
      assert.strictEqual(await cdp.evaluate(`F.chamadas.filter(c => c.metodo === "PUT").some(c => c.corpo.dados.clienteSlug)`), false);
    });

    await check("K1 — conflito de versão: avisa, para de salvar e trava Publicar/Validar", async () => {
      await cdp.evaluate("F.conflito = true");
      await digitar(cdp, "#cam-title", "Outro título");
      await waitFor(cdp, visivel("#cam-conflict"), "aviso de conflito ausente");
      assert.match(await cdp.evaluate(texto("#cam-save-state")), /outra aba/);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-validate")}.disabled`), true);
      const n = await cdp.evaluate(`${puts}.length`);
      await digitar(cdp, "#cam-title", "Mais um");
      await sleep(1600);
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), n, "continuou salvando em conflito");
      await cdp.evaluate("F.conflito = false");
      await clicar(cdp, "#cam-conflict-reload");
      await waitFor(cdp, `${q("#cam-conflict")}.hidden && !${q("#cam-validate")}.disabled`, "não recarregou");
    });

    await check("R1 — F5 com ?cliente&rascunho reabre o rascunho, com o último erro do ML", async () => {
      await abrir(cdp, porta, "?cliente=loja&rascunho=1");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-BRAND")}`, "não reabriu");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.value`), "Garrafa térmica");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-attr-BRAND")}.value`), "Stanley");
      assert.match(await cdp.evaluate(texto("#cam-errors")), /Na última tentativa o Mercado Livre recusou: Atributo inválido/);
    });

    await check("X1 — voltar e descartar um rascunho da lista (com confirmação)", async () => {
      await clicar(cdp, "#cam-ed-back");
      await waitFor(cdp, `!${q("#cam-inicio")}.hidden && ${q(".cam-rasc-descartar")}`);
      assert.doesNotMatch(await cdp.evaluate("location.search"), /rascunho=/);
      await cdp.evaluate(`VF.confirm = function () { return Promise.resolve(true); }`);
      await cdp.evaluate(`document.querySelector('.cam-rasc-descartar[data-id="1"]').click()`);
      await waitFor(cdp, `F.chamadas.some(c => c.metodo === "DELETE")`, "não descartou");
      await waitFor(cdp, `!document.querySelector('.cam-rasc-descartar[data-id="1"]')`, "continuou na lista");
    });

    await check("M1 — conta no modelo novo do ML: nome do produto, sem variações, family_name salvo", async () => {
      await cdp.evaluate(`sessionStorage.setItem("up", "1")`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`);
      assert.match(await cdp.evaluate(texto("#cam-ml-status")), /modelo novo/);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`);
      assert.strictEqual(await cdp.evaluate(texto("#cam-title-label")), "Nome do produto");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-var-add")}.hidden`), true);
      await digitar(cdp, "#cam-title", "Fone JBL Tune 520BT");
      await waitFor(cdp, `${puts}.length && ${puts}.pop().corpo.dados.family_name === "Fone JBL Tune 520BT"`, "family_name não salvo");
      await waitFor(cdp, `/bloqueiam/.test(${texto("#cam-pend-resumo")})`);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true, "Publicar liberado com bloqueio");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-validate")}.disabled`), false, "Validar travado");
      await cdp.evaluate(`sessionStorage.removeItem("up"); F.up = false`);
    });

    await check("V2 — modelo novo: variações por cor viram uma família, com margem, frete, imposto da Base e promoção", async () => {
      await cdp.evaluate(`sessionStorage.setItem("up", "1")`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-clone-go")}.disabled`);
      await digitar(cdp, "#cam-clone-ref", "MLB1234567");
      await cdp.evaluate(`${q("#cam-clone-form")}.requestSubmit()`);
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${visivel("#cam-var-add")} && ${q("#cam-lt-gold_pro")} && document.querySelector(".cam-attr, #cam-attrs input")`, "editor/variações não abriram");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll('input[name="cam-listing-type"]').length`), 2, "só Clássico e Premium");
      // Imposto e outros custos vêm da Base.
      await waitFor(cdp, `${q("#cam-imposto")}.value === "8.5"`, "imposto padrão não veio");
      assert.match(await cdp.evaluate(texto("#cam-imposto-hint")), /Base Loja/);
      await digitar(cdp, "#cam-qty", "5");
      await digitar(cdp, "#cam-custo", "80");
      await digitar(cdp, "#cam-attr-MODEL", "Tune 520BT");
      // Duas variações: Preto (preço do anúncio) e Azul (219,90).
      await clicar(cdp, "#cam-var-add");
      await clicar(cdp, "#cam-var-add");
      await waitFor(cdp, `document.querySelectorAll(".cam-var-card").length === 2`);
      assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-eixo-input[value="COLOR"]').checked`), true, "Cor não veio marcada");
      await digitar(cdp, '.cam-var-attr[data-idx="0"]', "preto");
      await digitar(cdp, '.cam-var-attr[data-idx="1"]', "Azul");
      await digitar(cdp, "#cam-var-price-1", "219.9");
      await waitFor(cdp, `(function(){ var p = ${puts}.pop(); var v = p && p.corpo.dados.variations; return v && v.length === 2 && v[1].price === 219.9; })()`, "variações não salvas");
      const vars = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
      assert.deepStrictEqual(vars[0].attribute_combinations, [{ id: "COLOR", name: "Cor", value_name: "Preto", value_id: "52049" }], "valor da lista do ML com id");
      assert.ok(vars[0].id && vars[1].id && vars[0].id !== vars[1].id, "cada variação tem id estável");
      assert.strictEqual(await cdp.evaluate(`${puts}.pop().corpo.dados.imposto_pct`), 8.5);
      // Margem: composição do preço principal e linha da variação com outro preço.
      await waitFor(cdp, `/Margem no preço de venda/.test(${texto("#cam-margem")}) && /Variação 2/.test(${texto("#cam-margem")})`, "margem não apareceu");
      assert.match(await cdp.evaluate(texto("#cam-margem")), /Comissão do ML \(14,0%\)/);
      assert.match(await cdp.evaluate(texto("#cam-pv-margem")), /^Margem \d/);
      // Frete grátis entra no corpo da margem e no rascunho.
      await clicar(cdp, "#cam-frete-gratis");
      await waitFor(cdp, `${puts}.length && ${puts}.pop().corpo.dados.frete === "gratis"`, "frete não salvo");
      await waitFor(cdp, `F.chamadas.filter(c => /criacao\\/margem/.test(c.url)).pop().corpo.frete === "gratis"`, "margem sem o frete");
      // Promoção depois de publicar.
      await clicar(cdp, "#cam-promo-enabled");
      await waitFor(cdp, `${q("#cam-promo-id")}.options.length === 2`, "promoções não carregaram");
      await cdp.evaluate(`(function(){ var s = ${q("#cam-promo-id")}; s.value = "P1"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await digitar(cdp, "#cam-promo-preco", "179.9");
      await waitFor(cdp, `(function(){ var p = ${puts}.pop(); return p && p.corpo.dados.promocao && p.corpo.dados.promocao.id === "P1" && p.corpo.dados.promocao.preco === 179.9; })()`, "promoção não salva");
      await waitFor(cdp, `/Margem na promoção/.test(${texto("#cam-promo-margem")})`, "margem da promoção não apareceu");
      // Publicar: dois MLBs na família, promoção com um aguardando e "tentar de novo".
      await cdp.evaluate("F.chamadas.length = 0");
      await waitFor(cdp, `!${q("#cam-publish")}.disabled`, "Publicar travado");
      await clicar(cdp, "#cam-publish");
      await waitFor(cdp, visivel("#cam-success-itens"), "lista de anúncios da família não apareceu");
      assert.match(await cdp.evaluate(texto("#cam-success-itens")), /2 anúncios na mesma família.*MLB777 · Preto.*MLB778 · Azul/);
      assert.match(await cdp.evaluate(texto("#cam-success-pos")), /Custo salvo na base de custos \(Base Loja\)/);
      assert.match(await cdp.evaluate(texto("#cam-success-pos")), /aguardando o ML/);
      await clicar(cdp, "#cam-promo-retry");
      await waitFor(cdp, `!/aguardando/.test(${texto("#cam-success-pos")}) && !${q("#cam-promo-retry")}`, "tentar de novo não atualizou");
      await foto(cdp, "upagem-familia-publicada");
      await cdp.evaluate(`sessionStorage.removeItem("up"); F.up = false`);
    });

    await check("B1 — conta de marca: escolher a loja oficial (uma só já vem marcada) e ela entra no rascunho", async () => {
      await cdp.evaluate(`sessionStorage.setItem("lojas", JSON.stringify([{ id: 3555, nome: "Flamengo" }, { id: 447884, nome: "Rikam" }]))`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`);
      assert.strictEqual(await cdp.evaluate(visivel("#cam-loja")), true, "seletor de loja escondido");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-loja")}.options.length`), 3);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-loja")}.value`), "", "com duas lojas não escolhe sozinho");
      await cdp.evaluate(`(function(){ var s = ${q("#cam-loja")}; s.value = "447884"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await waitFor(cdp, `${puts}.length && ${puts}.pop().corpo.dados.official_store_id === 447884`, "loja não salva");
      await cdp.evaluate(`sessionStorage.setItem("lojas", JSON.stringify([{ id: 447884, nome: "Rikam" }]))`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-loja")}.value`), "447884", "loja única não veio marcada");
      await cdp.evaluate(`sessionStorage.removeItem("lojas")`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`);
      assert.strictEqual(await cdp.evaluate(visivel("#cam-loja")), false, "seletor aparece em conta comum");
    });

    await check("E1 — modo escuro troca as superfícies pelos tokens", async () => {
      const claro = await cdp.evaluate(`getComputedStyle(${q(".cam-ed-bar")}).backgroundColor`);
      await cdp.evaluate(`document.documentElement.setAttribute("data-theme", "dark")`);
      await sleep(800);
      const escuro = await cdp.evaluate(`getComputedStyle(${q(".cam-ed-bar")}).backgroundColor`);
      assert.notStrictEqual(claro, escuro);
      await foto(cdp, "upagem-escuro");
      await cdp.evaluate(`document.documentElement.removeAttribute("data-theme")`);
    });

    await check("L1 — notebook (1024px): uma coluna para o formulário, navegação em linha e nada vaza na horizontal", async () => {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 800, deviceScaleFactor: 1, mobile: false });
      await sleep(150);
      assert.ok(await cdp.evaluate(`document.documentElement.scrollWidth <= 1024`), "rolagem horizontal");
      const navTopo = await cdp.evaluate(`${q(".cam-ed-nav")}.getBoundingClientRect().top < ${q(".cam-ed-main")}.getBoundingClientRect().top`);
      assert.ok(navTopo, "navegação não foi para cima");
      await foto(cdp, "upagem-1024");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await sleep(150);
      assert.ok(await cdp.evaluate(`document.documentElement.scrollWidth <= 390`), "rolagem horizontal no celular");
      await foto(cdp, "upagem-390");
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
