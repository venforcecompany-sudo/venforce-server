/* "Enviar para promoção" (window.AMEnvioPromocao) — teste de UI em Chrome headless via CDP.
   Página mínima própria (servida em memória) que carrega só o módulo e o CSS e chama
   abrir(ctx) com uma api falsa, no contrato de server/services/meliAnuncios/meliPromocoesEnvioService.js.
   Cobre: escolha enviar × transferir, promoções filtradas, prévia do servidor, margem com
   espera de digitação, busca, conferindo (job), confirmar antes → depois sem escrita, envio,
   falha + "Tentar de novo as falhas", aoTerminar, envio em andamento retomado, Esc/foco,
   XSS e modo escuro. Harness copiado de anuncios-meli-promocoes-rebate-ui.test.js. */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const USER_DATA_DIR = path.join(os.platform() === "win32" ? "C:\\tmp" : "/tmp", `vf-envio-promo-${process.pid}`);

// Servidor falso que vive DENTRO da página: o módulo só conversa com ctx.api.
const PAGINA = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>Teste — Enviar para promoção</title>
  <link rel="stylesheet" href="/css/vf-tokens-v2.css">
  <link rel="stylesheet" href="/css/vf-components-v2.css">
  <link rel="stylesheet" href="/css/pages/anuncios-meli-envio-promocao.css">
</head>
<body>
  <button id="abrir-barra" type="button">Enviar para promoção</button>
  <button id="abrir-selecao" type="button">Enviar selecionados</button>
  <script src="/anuncios-meli-envio-promocao.js"></script>
  <script>
  (function () {
    var XSS = '<img src=x onerror="window.__xss=1">Kit Facas';
    var S = window.__srv = {
      chamadas: [], previas: [], inicios: [], envios: [], aoTerminar: 0, transferencia: 0, toasts: [],
      jobs: {}, proximo: 1, emAndamento: null, falhar: { MLB3: "Esta promoção não está mais disponível para este anúncio." },
    };
    var PROMOS = [
      { id: "C-NOV", tipo: "SELLER_CAMPAIGN", tipoLabel: "Campanha própria", nome: "Campanha Novembro", status: "pending", inicio: "2026-12-20T03:00:00Z", fim: "2027-01-10T02:59:00Z" },
      { id: "P-SMART", tipo: "SMART", tipoLabel: "Co-participação", nome: "Smart", status: "started", inicio: "2026-12-01T03:00:00Z", fim: null },
      { id: "C-DEZ", tipo: "SELLER_CAMPAIGN", tipoLabel: "Campanha própria", nome: "Campanha Dezembro", status: "started", inicio: "2026-12-01T03:00:00Z", fim: "2027-01-01T02:59:00Z" },
      { id: "D-1", tipo: "DEAL", tipoLabel: "Oferta do dia", nome: "Oferta antiga", status: "finished", inicio: null, fim: null },
    ];
    var ANUNCIOS = {
      MLB1: { titulo: "Garrafa térmica 1L", hoje: 200, margemHoje: 27, situacao: "candidato" },
      MLB2: { titulo: XSS, hoje: 120, margemHoje: 18, situacao: "candidato" },
      MLB3: { titulo: "Abridor de vinho", hoje: 180, margemHoje: 20, situacao: "participa", naPromo: 180 },
      MLB4: { titulo: "Bolsa cara", hoje: 60, margemHoje: -5, situacao: "candidato", motivo: "NAO_CHEGA" },
      MLB5: { titulo: "Copo sem custo", hoje: 50, margemHoje: null, situacao: "candidato", motivo: "SEM_CUSTO" },
    };
    function previa(body) {
      var meta = typeof body.metaPct === "number" ? body.metaPct : 10;
      var anuncios = [];
      var fora = 0;
      body.itemIds.forEach(function (id) {
        var a = ANUNCIOS[id];
        if (!a) { fora += 1; return; }
        var pv = a.motivo ? { ok: false, motivo: a.motivo, motivoTexto: "Texto " + a.motivo }
          : { ok: true, preco: Math.round((a.hoje * (0.7 + meta / 100)) * 100) / 100, margemPct: meta + 0.4, lucro: 10 };
        anuncios.push({ itemId: id, titulo: a.titulo, thumbnail: id === "MLB2" ? "javascript:alert(1)" : null, situacao: a.situacao,
          precoHoje: a.hoje, margemHojePct: a.margemHoje, precoCheio: 200, precoNaPromocao: a.naPromo || null, minimo: 10, maximo: 190, previa: pv });
      });
      return { ok: true, promocao: { id: body.promocao.id, tipo: body.promocao.tipo, nome: "x" }, metaPct: meta, metaPadraoPct: 12, anuncios: anuncios, foraDaPromocao: fora };
    }
    function jobJson(j) {
      j.polls += 1;
      var base = { id: j.id, erro: null, promocao: { id: j.promo.id, tipo: j.promo.tipo, nome: "Campanha Dezembro", fim: "2027-01-01T02:59:00Z" }, metaPct: j.meta };
      var itens = j.itemIds.map(function (id) {
        var a = ANUNCIOS[id];
        var pronto = id !== "MLB2";
        return { itemId: id, titulo: a.titulo, thumbnail: null, situacao: a.situacao, status: pronto ? "pronto" : "fora",
          motivo: pronto ? null : "COTACAO_INDISPONIVEL", motivoTexto: pronto ? null : "O Mercado Livre não devolveu comissão e frete para esse preço agora.",
          precoHoje: a.hoje, margemHojePct: a.margemHoje, preco: pronto ? 149.9 : null, margemPct: pronto ? 10.2 : null, lucro: pronto ? 15 : null };
      });
      if (!j.exec) {
        if (j.polls <= 2) return Object.assign(base, { fase: "preparo", status: "processando", progresso: { total: j.itemIds.length, processados: j.polls - 1 }, itens: null, execucao: null });
        return Object.assign(base, { fase: "preparo", status: "concluido", progresso: { total: j.itemIds.length, processados: j.itemIds.length }, itens: itens, execucao: null });
      }
      j.exec.polls += 1;
      var fim = j.exec.polls > 2;
      var ex = j.exec.ids.map(function (id, i) {
        if (!fim && i > 0) return { itemId: id, status: "pendente", codigo: null, motivo: null, precoConfirmado: null };
        var m = j.exec.falhas[id];
        return m ? { itemId: id, status: "falha", codigo: "PROMOCAO_NAO_ENCONTRADA", motivo: m, precoConfirmado: null }
          : { itemId: id, status: "ok", codigo: null, motivo: null, precoConfirmado: 149.9 };
      });
      return Object.assign(base, { fase: "envio", status: fim ? "concluido" : "processando", progresso: { total: j.itemIds.length, processados: j.itemIds.length },
        itens: itens, execucao: { total: ex.length, processados: ex.filter(function (x) { return x.status !== "pendente"; }).length, itens: ex } });
    }
    function rota(p, opts) {
      var u = new URL(p, "http://x");
      var metodo = (opts && opts.method) || "GET";
      var body = opts && opts.body;
      S.chamadas.push(metodo + " " + u.pathname);
      if (u.pathname === "/anuncios-meli/promocoes-transferir/promocoes") {
        S.ultimaQuery = u.search;
        return { status: 200, data: { ok: true, padraoId: "C-NOV", referencias: PROMOS } };
      }
      if (u.pathname === "/anuncios-meli/promocoes-envio/previa") { S.previas.push(body); return { status: 200, data: previa(body) }; }
      if (u.pathname === "/anuncios-meli/promocoes-envio/envios" && metodo === "POST") {
        S.inicios.push(body);
        if (S.emAndamento) return { status: 200, data: { ok: false, codigo: "ENVIO_EM_ANDAMENTO", motivo: "Já há um envio.", envioId: S.emAndamento } };
        var id = "env-" + S.proximo++;
        S.jobs[id] = { id: id, promo: body.promocao, meta: body.metaPct, itemIds: body.itemIds, polls: 0, exec: null };
        return { status: 200, data: { ok: true, envioId: id } };
      }
      var m = u.pathname.match(/^\\/anuncios-meli\\/promocoes-envio\\/envios\\/([^/]+)(\\/enviar)?$/);
      if (m && m[2] && metodo === "POST") {
        var j = S.jobs[decodeURIComponent(m[1])];
        S.envios.push(body);
        var falhas = S.falhar; S.falhar = {};
        j.exec = { ids: body.itemIds, polls: 0, falhas: falhas };
        return { status: 200, data: { ok: true } };
      }
      if (m) {
        var job = S.jobs[decodeURIComponent(m[1])];
        if (!job) return { status: 404, data: { ok: false, motivo: "Envio não encontrado." } };
        return { status: 200, data: { ok: true, envio: jobJson(job) } };
      }
      return { status: 404, data: { ok: false, motivo: "rota desconhecida " + u.pathname } };
    }
    window.__ctx = function (mlbs) {
      return {
        api: function (p, opts) { return new Promise(function (res) { setTimeout(function () { res(rota(p, opts)); }, 15); }); },
        clienteSlug: "n97", contaMlId: "42", mlbs: mlbs,
        anuncios: [{ item_id: "MLB1" }, { item_id: "MLB2" }, { item_id: "MLB3" }, { item_id: "MLB4" }, { item_id: "MLB5" }, { item_id: "MLB9" }, { tipo: "familia", family_id: "F1" }],
        toast: function (msg, tipo) { S.toasts.push([msg, tipo]); },
        aoTerminar: function () { S.aoTerminar += 1; },
        abrirTransferencia: function () { S.transferencia += 1; },
      };
    };
    document.getElementById("abrir-barra").addEventListener("click", function () { window.AMEnvioPromocao.abrir(window.__ctx(null)); });
    document.getElementById("abrir-selecao").addEventListener("click", function () { window.AMEnvioPromocao.abrir(window.__ctx(["MLB1", "MLB3"])); });
  })();
  </script>
</body>
</html>`;

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/__envio-teste.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(PAGINA);
      return;
    }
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
const srv = (cdp, expr) => cdp.evaluate(`JSON.parse(JSON.stringify(window.__srv.${expr}))`);

async function tecla(cdp, key, shift = false) {
  await cdp.evaluate(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, shiftKey: ${shift}, bubbles: true, cancelable: true }))`);
}

async function foto(cdp, nome) {
  if (!process.env.VF_SHOTS) return;
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(process.env.VF_SHOTS, nome + ".png"), Buffer.from(r.data, "base64"));
}

async function digitar(cdp, sel, valor) {
  await cdp.evaluate(`(() => { const i = ${q(sel)}; i.focus(); i.value = ${JSON.stringify(valor)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
}

async function abrirAteEscolher(cdp, botao) {
  await clicar(cdp, botao);
  await waitFor(cdp, q('[data-amep-acao="enviar"]'), "passo de ação não abriu");
  await clicar(cdp, '[data-amep-acao="enviar"]');
  await waitFor(cdp, `document.querySelectorAll(".amep-tabela tbody tr[data-amep-item]").length > 0`, "prévia não renderizou");
}

async function run() {
  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 25000 + Math.floor(Math.random() * 900);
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
      if (method === "Runtime.exceptionThrown") excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
    };
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/__envio-teste.html` });
    await waitFor(cdp, "window.AMEnvioPromocao && window.__srv", "página de teste não carregou");

    await check("E1 — global AMEnvioPromocao.abrir; abre no passo de escolha com as duas ações", async () => {
      assert.strictEqual(await cdp.evaluate("typeof window.AMEnvioPromocao.abrir"), "function");
      await cdp.evaluate(`document.getElementById("abrir-barra").focus()`);
      await clicar(cdp, "#abrir-barra");
      await waitFor(cdp, q(".amep-overlay"), "modal não abriu");
      assert.strictEqual(await cdp.evaluate(`${q(".amep-box")}.getAttribute("role")`), "dialog");
      assert.strictEqual(await cdp.evaluate(`${q(".amep-box")}.getAttribute("aria-modal")`), "true");
      assert.strictEqual(await cdp.evaluate(texto("#amep-titulo")), "Promoções");
      assert.match(await cdp.evaluate(texto('[data-amep-acao="enviar"]')), /Enviar para uma promoção.*6 anúncios desta página/);
      assert.match(await cdp.evaluate(texto('[data-amep-acao="transferir"]')), /Transferir de uma promoção para outra/);
      assert.strictEqual(await cdp.evaluate(`document.body.style.overflow`), "hidden");
      assert.strictEqual(await cdp.evaluate(`document.activeElement.dataset.amepAcao`), "enviar", "foco vai para dentro do modal");
      assert.deepStrictEqual(await srv(cdp, "chamadas"), [], "nada é lido antes de escolher");
    });
    await foto(cdp, "envio-00-acao");

    await check("E2 — 'Transferir' fecha este modal e chama ctx.abrirTransferencia()", async () => {
      await clicar(cdp, '[data-amep-acao="transferir"]');
      await waitFor(cdp, `!${q(".amep-overlay")}`, "não fechou");
      assert.strictEqual(await srv(cdp, "transferencia"), 1);
      assert.strictEqual(await cdp.evaluate(`document.body.style.overflow`), "");
    });

    await check("E3 — 'Enviar': promoções só de preço do vendedor (rodando primeiro) e prévia do servidor com os anúncios da página", async () => {
      await abrirAteEscolher(cdp, "#abrir-barra");
      assert.strictEqual(await srv(cdp, "ultimaQuery"), "?clienteSlug=n97&clienteContaId=42");
      const opcoes = await cdp.evaluate(`Array.from(document.querySelectorAll("#amep-promo option")).map(o => [o.value, o.textContent])`);
      assert.deepStrictEqual(opcoes.map((o) => o[0]), ["C-DEZ::SELLER_CAMPAIGN", "C-NOV::SELLER_CAMPAIGN"], "SMART e encerrada ficam de fora; rodando primeiro");
      assert.match(opcoes[1][1], /Campanha Novembro · Campanha própria · agendada · até 09\/01\/2027/);
      const previa = (await srv(cdp, "previas"))[0];
      assert.deepStrictEqual(previa, {
        clienteSlug: "n97", clienteContaId: "42", promocao: { id: "C-DEZ", tipo: "SELLER_CAMPAIGN" },
        itemIds: ["MLB1", "MLB2", "MLB3", "MLB4", "MLB5", "MLB9"],
      }, "sem metaPct: o servidor usa a meta padrão");
      await waitFor(cdp, `${q("#amep-meta")}.value === "12"`, "meta padrão do servidor não apareceu");
      const linhas = await cdp.evaluate(`Array.from(document.querySelectorAll(".amep-tabela tbody tr[data-amep-item]")).map(tr => tr.dataset.amepItem)`);
      assert.deepStrictEqual(linhas.sort(), ["MLB1", "MLB2", "MLB3", "MLB4", "MLB5"]);
      assert.match(await cdp.evaluate(texto('tr[data-amep-item="MLB4"]')), /Não chega na margem/);
      assert.match(await cdp.evaluate(texto('tr[data-amep-item="MLB5"]')), /Sem custo cadastrado/);
      assert.strictEqual(await cdp.evaluate(`${q('tr[data-amep-item="MLB4"] input')}.disabled`), true);
      assert.match(await cdp.evaluate(texto('tr[data-amep-item="MLB3"]')), /já está, por R\$\s?180,00/);
      assert.strictEqual(await cdp.evaluate(`${q('tr[data-amep-item="MLB3"] input')}.checked`), false, "quem já participa começa desmarcado");
      assert.strictEqual(await cdp.evaluate(`${q('tr[data-amep-item="MLB1"] input')}.checked`), true);
      assert.match(await cdp.evaluate(texto("[data-amep-rodape-info]")), /^2 selecionados$/);
      assert.match(await cdp.evaluate(texto("[data-amep-nota]")), /1 dos anúncios não pode entrar nesta promoção/);
      assert.strictEqual(await cdp.evaluate("window.__xss"), undefined, "título com HTML não executa");
      assert.match(await cdp.evaluate(texto('tr[data-amep-item="MLB2"] .amep-titulo')), /<img src=x/);
      assert.strictEqual(await cdp.evaluate(`!!${q('tr[data-amep-item="MLB2"] img')}`), false, "thumbnail javascript: não vira <img>");
    });
    await foto(cdp, "envio-01-escolher");

    await check("E4 — margem digitada pede nova prévia (com espera) sem perder o foco do campo", async () => {
      const antes = (await srv(cdp, "previas")).length;
      await digitar(cdp, "#amep-meta", "1");
      await digitar(cdp, "#amep-meta", "15,5");
      await waitFor(cdp, `window.__srv.previas.length === ${antes + 1}`, "prévia nova não foi pedida");
      await sleep(400);
      assert.strictEqual((await srv(cdp, "previas")).length, antes + 1, "espera de digitação: uma chamada só");
      assert.strictEqual((await srv(cdp, "previas"))[antes].metaPct, 15.5);
      await waitFor(cdp, `/R\\$\\s?171,00/.test(${texto('tr[data-amep-item="MLB1"]')})`, "preço novo não apareceu");
      assert.strictEqual(await cdp.evaluate(`document.activeElement.id`), "amep-meta");
      await digitar(cdp, "#amep-meta", "90");
      await waitFor(cdp, `${q("[data-amep-continuar]")}.disabled`, "margem inválida não bloqueou");
      assert.strictEqual(await cdp.evaluate(`${q("#amep-meta")}.getAttribute("aria-invalid")`), "true");
      await digitar(cdp, "#amep-meta", "10");
      await waitFor(cdp, `!${q("[data-amep-continuar]")}.disabled`, "não liberou");
    });

    await check("E5 — busca filtra por título ou MLB e marcar/desmarcar atualiza o total", async () => {
      await digitar(cdp, "#amep-busca", "garrafa");
      await waitFor(cdp, `document.querySelectorAll(".amep-tabela tbody tr[data-amep-item]").length === 1`, "busca não filtrou");
      await digitar(cdp, "#amep-busca", "mlb3");
      await waitFor(cdp, `document.querySelectorAll(".amep-tabela tbody tr[data-amep-item]").length === 1 && ${q('tr[data-amep-item="MLB3"]')}`);
      await digitar(cdp, "#amep-busca", "");
      await clicar(cdp, 'tr[data-amep-item="MLB3"] input');
      await waitFor(cdp, `/^3 selecionados$/.test(${texto("[data-amep-rodape-info]")})`, "não contou o marcado");
    });

    await check("E6 — Continuar começa a conferência (job) e mostra o progresso; nada é escrito", async () => {
      await clicar(cdp, "[data-amep-continuar]");
      await waitFor(cdp, q("[data-amep-progresso]"), "progresso não apareceu");
      const inicio = (await srv(cdp, "inicios"))[0];
      assert.deepStrictEqual(inicio, { clienteSlug: "n97", clienteContaId: "42", promocao: { id: "C-DEZ", tipo: "SELLER_CAMPAIGN" }, metaPct: 10, itemIds: ["MLB1", "MLB2", "MLB3"] });
      assert.match(await cdp.evaluate(texto(".amep-corpo")), /Conferindo os preços no Mercado Livre/);
      await foto(cdp, "envio-02-conferindo");
    });

    await check("E7 — Confirmar: antes → depois, o que ficou de fora com o motivo, e ainda nenhuma escrita", async () => {
      await waitFor(cdp, q("[data-amep-enviar]"), "confirmar não apareceu", 300);
      assert.strictEqual(await cdp.evaluate(texto("#amep-titulo")), "Enviar 2 anúncios para Campanha Dezembro?");
      assert.match(await cdp.evaluate(texto('tr[data-amep-item="MLB1"]')), /R\$\s?200,00\s?→\s?R\$\s?149,90/);
      assert.match(await cdp.evaluate(texto(".amep-intro")), /Volta ao normal quando a promoção acabar, em 31\/12\/2026/);
      assert.match(await cdp.evaluate(texto(".amep-fora summary")), /1 ficou de fora/);
      assert.match(await cdp.evaluate(texto('[data-amep-fora="MLB2"]')), /comissão e frete/);
      assert.deepStrictEqual(await srv(cdp, "envios"), [], "nenhuma escrita antes do clique em Enviar");
      assert.strictEqual(await srv(cdp, "aoTerminar"), 0);
      await foto(cdp, "envio-03-confirmar");
    });

    await check("E8 — Enviar escreve só os prontos; resultado um por um com a falha e aoTerminar uma vez", async () => {
      await clicar(cdp, "[data-amep-enviar]");
      await waitFor(cdp, q(".amep-resultado"), "resultado não apareceu");
      assert.deepStrictEqual((await srv(cdp, "envios"))[0], { clienteSlug: "n97", clienteContaId: "42", itemIds: ["MLB1", "MLB3"] });
      await waitFor(cdp, `/1 de 2 entraram na Campanha Dezembro/.test(${texto("#amep-titulo")})`, "resultado final não apareceu", 300);
      assert.match(await cdp.evaluate(texto('[data-amep-res="MLB3"]')), /não está mais disponível/);
      assert.match(await cdp.evaluate(texto('[data-amep-res="MLB1"]')), /R\$\s?149,90/);
      assert.match(await cdp.evaluate(texto("[data-amep-retry]")), /Tentar de novo as falhas \(1\)/);
      assert.strictEqual(await srv(cdp, "aoTerminar"), 1);
      await foto(cdp, "envio-04-resultado");
    });

    await check("E9 — Tentar de novo manda só as falhas", async () => {
      await clicar(cdp, "[data-amep-retry]");
      await waitFor(cdp, `window.__srv.envios.length === 2`, "retry não enviou");
      assert.deepStrictEqual((await srv(cdp, "envios"))[1].itemIds, ["MLB3"]);
      await waitFor(cdp, `/1 de 1 entraram/.test(${texto("#amep-titulo")})`, "retry não terminou", 300);
      assert.strictEqual(await cdp.evaluate(`!!${q("[data-amep-retry]")}`), false);
      assert.strictEqual(await srv(cdp, "aoTerminar"), 2);
    });

    await check("E10 — Esc fecha e devolve o foco ao botão que abriu", async () => {
      await cdp.evaluate(`${q(".amep-fechar")}.focus()`);
      await tecla(cdp, "Escape");
      await waitFor(cdp, `!${q(".amep-overlay")}`, "Esc não fechou");
      assert.strictEqual(await cdp.evaluate("document.activeElement.id"), "abrir-barra");
    });

    await check("E11 — foco preso: Tab no último volta ao primeiro, Shift+Tab no primeiro vai ao último", async () => {
      await clicar(cdp, "#abrir-selecao");
      await waitFor(cdp, q('[data-amep-acao="enviar"]'));
      assert.match(await cdp.evaluate(texto('[data-amep-acao="enviar"]')), /2 anúncios selecionados/);
      await cdp.evaluate(`(() => { const b = document.querySelectorAll(".amep-rodape button"); b[b.length - 1].focus(); })()`);
      await tecla(cdp, "Tab");
      assert.ok(await cdp.evaluate(`document.activeElement.classList.contains("amep-fechar")`), "Tab não voltou ao início");
      await tecla(cdp, "Tab", true);
      assert.strictEqual(await cdp.evaluate("document.activeElement.textContent.trim()"), "Cancelar");
    });

    await check("E12 — seleção: só os MLBs selecionados vão para a prévia", async () => {
      await clicar(cdp, '[data-amep-acao="enviar"]');
      await waitFor(cdp, `document.querySelectorAll(".amep-tabela tbody tr[data-amep-item]").length === 2`, "prévia da seleção não renderizou");
      const ultima = (await srv(cdp, "previas")).pop();
      assert.deepStrictEqual(ultima.itemIds, ["MLB1", "MLB3"]);
    });

    await check("E13 — envio em andamento no cliente: acompanha o que já está lá", async () => {
      await cdp.evaluate(`window.__srv.emAndamento = "env-1"`);
      await waitFor(cdp, `!${q("[data-amep-continuar]")}.disabled`);
      await clicar(cdp, "[data-amep-continuar]");
      await waitFor(cdp, q(".amep-resultado"), "não retomou o envio existente", 300);
      await cdp.evaluate(`window.__srv.emAndamento = null`);
    });

    await check("E14 — modo escuro: o modal usa os tokens do tema", async () => {
      const claro = await cdp.evaluate(`getComputedStyle(${q(".amep-box")}).backgroundColor`);
      await cdp.evaluate(`document.documentElement.setAttribute("data-theme", "dark")`);
      const escuro = await cdp.evaluate(`getComputedStyle(${q(".amep-box")}).backgroundColor`);
      const token = await cdp.evaluate(`(() => { const s = document.createElement("div"); s.style.background = "var(--vf-surface)"; document.body.appendChild(s); const c = getComputedStyle(s).backgroundColor; s.remove(); return c; })()`);
      assert.notStrictEqual(claro, escuro, "fundo não mudou no escuro");
      assert.strictEqual(escuro, token);
      await foto(cdp, "envio-05-escuro");
      await cdp.evaluate(`document.documentElement.removeAttribute("data-theme")`);
      await clicar(cdp, ".amep-fechar");
      await waitFor(cdp, `!${q(".amep-overlay")}`);
    });

    await check("E15 — nenhuma exceção no console", async () => {
      assert.deepStrictEqual(excecoes, []);
    });
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    server.close();
    await sleep(300);
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch (_) { /* Chrome ainda segura arquivos */ }
  }
  console.log(`\n${checks - failures}/${checks} verificações passaram.`);
  process.exit(failures ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
