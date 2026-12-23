/*
 * Seção "Comparativo de meses" no relatório público (payload.entrega.comparativo).
 * Chrome headless + CDP puro, servidor estático local e interceptação de rede.
 * Rodar no Windows com o chrome-shim:
 *   node -r <caminho>/chrome-shim.js Portal/relatorio-publico-comparativo.test.js
 */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const REPO_ROOT = path.resolve(PORTAL_DIR, "..");
const PROD_HOST = "venforce-server.onrender.com";

let ORIGINAL_JS = "";
try {
  ORIGINAL_JS = childProcess.execFileSync("git", ["show", "HEAD:Portal/relatorio-publico.js"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
} catch (err) {
  throw new Error("Não foi possível ler HEAD:Portal/relatorio-publico.js: " + err.message);
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/__relatorio-original.html") {
      fs.readFile(path.join(PORTAL_DIR, "relatorio-publico.html"), "utf8", (err, html) => {
        if (err) { res.writeHead(500).end("erro"); return; }
        const modificado = html.replace('<script src="relatorio-publico.js"></script>', '<script src="__relatorio-original.js"></script>');
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(modificado);
      });
      return;
    }
    if (u.pathname === "/__relatorio-original.js") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
      res.end(ORIGINAL_JS);
      return;
    }
    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) { res.writeHead(403).end("forbidden"); return; }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const ext = path.extname(target);
      const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
      res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function waitChrome(port) {
  for (let i = 0; i < 100; i++) {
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
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "Falha na avaliação do navegador");
    return result.result.value;
  }
  close() { this.socket.close(); }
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

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`ok ${checks} - ${name}`);
}

function norm(s) { return String(s == null ? "" : s).replace(/\u00a0/g, " "); }

function valoresNulos() {
  return { receitaBruta: null, receitaLiquida: null, lc: null, mc: null, ads: null, tacos: null, tacox: null, resultadoFinal: null };
}

function valoresCompletos(base) {
  return Object.assign({
    receitaBruta: 100000, receitaLiquida: 90000, lc: 20000, mc: 20.5,
    ads: 5000, tacos: 5, tacox: 7.5, resultadoFinal: 15000,
  }, base || {});
}

function mesCmp(periodo, rotulo, fechado, valores) {
  return {
    periodo,
    rotulo,
    fechado,
    valores: fechado ? valoresCompletos(valores) : Object.assign(valoresNulos(), valores || {}),
  };
}

const MESES_2026 = [
  ["2026-01", "Janeiro 2026"], ["2026-02", "Fevereiro 2026"], ["2026-03", "Março 2026"],
  ["2026-04", "Abril 2026"], ["2026-05", "Maio 2026"], ["2026-06", "Junho 2026"],
  ["2026-07", "Julho 2026"], ["2026-08", "Agosto 2026"], ["2026-09", "Setembro 2026"],
  ["2026-10", "Outubro 2026"], ["2026-11", "Novembro 2026"], ["2026-12", "Dezembro 2026"],
];

function retratoCompleto(n) {
  const base = MESES_2026.slice(0, n);
  const meses = base.map(([periodo, rotulo], idx) => mesCmp(periodo, rotulo, true, {
    receitaBruta: 10000 * (idx + 1),
    receitaLiquida: 9000 * (idx + 1),
    lc: 2000 * (idx + 1),
    mc: 12.34 + idx,
    ads: 500 * (idx + 1),
    tacos: 5 + idx,
    tacox: 7.5 + idx,
    resultadoFinal: 1500 * (idx + 1),
  }));
  return {
    versao: 1,
    marketplace: "meli",
    de: base[0][0],
    ate: base[base.length - 1][0],
    incluidoEm: "2026-12-20T12:00:00.000Z",
    meses,
    variacaoPeriodo: {
      de: base[0][0],
      ate: base[base.length - 1][0],
      valores: {
        receitaBruta: { absoluta: 250.5, percentual: 25.05 },
        receitaLiquida: { absoluta: -100, percentual: -10 },
        lc: { absoluta: 500, percentual: 20 },
        mc: { absoluta: 1.2, percentual: null },
        ads: { absoluta: 80, percentual: 12.5 },
        tacos: { absoluta: -0.75, percentual: null },
        tacox: { absoluta: 0.5, percentual: null },
        resultadoFinal: { absoluta: 300, percentual: 15 },
      },
    },
    produtos: {
      de: base[0][0],
      ate: base[base.length - 1][0],
      subiram: [
        { titulo: "Produto Alfa", delta: 40, situacao: "ambos" },
        { titulo: "Produto Beta", delta: 25.5, situacao: "novo" },
      ],
      cairam: [
        { titulo: "Produto Gama", delta: -32.1, situacao: "ambos" },
        { titulo: "Produto Delta", delta: -12, situacao: "saiu" },
      ],
    },
    notas: ["Os meses foram apurados de formas diferentes. Compare os valores com cautela."],
    textos: {
      resumo: "O período teve crescimento de receita e melhora do resultado final.",
      melhorou: ["Receita bruta cresceu no período.", "Margem de contribuição subiu."],
      piorou: ["Investimento em anúncios aumentou."],
      causas: ["Pode ter relação com a sazonalidade do período."],
      acoes: [
        { titulo: "Revisar custos", desc: "Conferir os custos dos produtos com menor margem.", prioridade: "alta" },
        { titulo: "Ajustar anúncios", desc: "Avaliar campanhas com maior investimento.", prioridade: "media" },
        { titulo: "Manter rotina", desc: "Seguir acompanhando os indicadores.", prioridade: "baixa" },
      ],
    },
  };
}

function payloadAntigo() {
  return {
    ok: true,
    marketplace: "meli",
    periodo: "2026-08",
    metadados: {
      geradoEm: "2026-09-02T12:00:00.000Z",
      marketplace: "meli",
      ads: 1200.5,
      venforce: 300,
      affiliates: 150.25,
    },
    summary: {
      grossRevenueTotal: 41280.5,
      paidRevenueTotal: 37120.1,
      contributionProfitTotal: 6125.4,
      averageContributionMargin: 0.1484,
      contributionMarginCalculated: 0.1484,
      finalResult: 2140.2,
      tacos: 0.0291,
      tacox: 0.0412,
      adsTotal: 1200.5,
      refundsCount: 2,
      refundsTotal: -320.1,
      lostRevenueTotal: 320.1,
      cancelledCount: 1,
      cancelledLostRevenue: 120,
      unpaidCount: 1,
      unpaidLostRevenue: 200,
    },
    detailedRows: [
      {
        "# de anúncio": "MLB1001", "Título do anúncio": "Produto Teste A", Unidades: 2,
        "Venda Total": 250, "Total (BRL)": 220, "Preço de custo": 80, Imposto: 10, LC: 120.5, MC: 48.2,
      },
      {
        "# de anúncio": "MLB1002", "Título do anúncio": "Produto Teste B", Unidades: 1,
        "Venda Total": 130, "Total (BRL)": 120, "Preço de custo": 50, Imposto: 10, LC: 60.2, MC: 46.3,
      },
    ],
    unmatchedIds: [],
    entrega: {
      destaques: ["Atendimento rápido"],
      atencoes: ["Margem apertada em alguns itens"],
      prioridades: {
        alta: [{ titulo: "Revisar custos", desc: "Conferir base", data: "" }],
        media: [],
        baixa: [],
      },
    },
  };
}

function payloadCom(comparativo) {
  const p = payloadAntigo();
  p.entrega = p.entrega || {};
  p.entrega.comparativo = comparativo;
  return p;
}

let currentPayload = payloadAntigo();
let apiRequests = [];
let externalRequests = [];
let consoleErrors = [];
let pageExceptions = [];

function wireFetchInterception(cdp) {
  const respond = async (method, params) => {
    try { await cdp.send(method, params); } catch (err) {
      if (!/Invalid InterceptionId/.test(err.message || "")) throw err;
    }
  };
  cdp.onEvent = async (method, params) => {
    if (method === "Runtime.consoleAPICalled" && params.type === "error") {
      consoleErrors.push((params.args || []).map((a) => (a.value !== undefined ? a.value : a.description || "")).join(" "));
    }
    if (method === "Runtime.exceptionThrown") {
      const d = params.exceptionDetails || {};
      pageExceptions.push((d.exception && d.exception.description) || d.text || "exceção");
    }
    if (method !== "Fetch.requestPaused") return;
    const url = params.request.url;
    let u;
    try { u = new URL(url); } catch (_) { await respond("Fetch.continueRequest", { requestId: params.requestId }); return; }

    if (u.hostname === "127.0.0.1") {
      await respond("Fetch.continueRequest", { requestId: params.requestId });
      return;
    }

    if (u.hostname === PROD_HOST) {
      apiRequests.push({ url, method: params.request.method });
      const cors = [
        { name: "access-control-allow-origin", value: "*" },
        { name: "access-control-allow-headers", value: "authorization,content-type" },
        { name: "access-control-allow-methods", value: "GET,POST,OPTIONS" },
      ];
      if (params.request.method === "OPTIONS") {
        await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 204, responseHeaders: cors });
        return;
      }
      if (params.request.method === "GET" && /^\/public\/entregas\/[^/]+$/.test(u.pathname)) {
        const body = Buffer.from(JSON.stringify({ ok: true, entrega: { payload_json: currentPayload } })).toString("base64");
        await respond("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [...cors, { name: "content-type", value: "application/json" }],
          body,
        });
        return;
      }
      await respond("Fetch.failRequest", { requestId: params.requestId, errorReason: "ConnectionRefused" });
      return;
    }

    externalRequests.push(url);
    if (u.hostname === "cdn.jsdelivr.net") {
      const body = Buffer.from("window.Chart = function () { this.destroy = function () {}; };").toString("base64");
      await respond("Fetch.fulfillRequest", {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: "content-type", value: "text/javascript" }],
        body,
      });
      return;
    }
    if (u.hostname === "fonts.googleapis.com" || u.hostname === "fonts.gstatic.com") {
      const body = Buffer.from(u.hostname === "fonts.googleapis.com" ? "/* fonte local */" : "").toString("base64");
      await respond("Fetch.fulfillRequest", {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: "content-type", value: u.hostname === "fonts.googleapis.com" ? "text/css" : "font/woff2" }],
        body,
      });
      return;
    }
    await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 204, body: "" });
  };
}

function limparLogs() {
  apiRequests = [];
  externalRequests = [];
  consoleErrors = [];
  pageExceptions = [];
}

async function run() {
  const server = await startStaticServer();
  const serverPort = server.address().port;
  const debugPort = 21000 + Math.floor(Math.random() * 1000);
  const chrome = childProcess.spawn("google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=1280,1000",
    `--remote-debugging-port=${debugPort}`, `/tmp/vf-relatorio-publico-cmp-${process.pid}`, "about:blank",
  ], { stdio: "ignore" });

  let cdp;
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    wireFetchInterception(cdp);
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(function () {
        window.__fetchCalls = [];
        window.__xhrCalls = [];
        var origFetch = window.fetch;
        window.fetch = function (input, init) {
          try {
            var url = typeof input === "string" ? input : (input && input.url) || "";
            var method = (init && init.method) || (input && input.method) || "GET";
            window.__fetchCalls.push({ url: String(url), method: String(method).toUpperCase() });
          } catch (e) {}
          return origFetch.apply(this, arguments);
        };
        var origOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, url) {
          try { window.__xhrCalls.push({ url: String(url), method: String(method).toUpperCase() }); } catch (e) {}
          return origOpen.apply(this, arguments);
        };
      })();`,
    });

    async function abrirPayload(payload, token, caminho = "/relatorio-publico.html", espera = null) {
      currentPayload = payload;
      limparLogs();
      await cdp.send("Page.navigate", { url: "about:blank" });
      await waitFor(cdp, "location.href === 'about:blank' && document.readyState === 'complete'", "about:blank não carregou");
      await sleep(30);
      await cdp.send("Page.navigate", { url: `http://127.0.0.1:${serverPort}${caminho}?token=${encodeURIComponent(token)}` });
      await waitFor(cdp, "!!(document.querySelector('#rp-root .rp-report-title') || document.querySelector('#rp-root .rp-error'))", "relatório não renderizou");
      if (espera) await waitFor(cdp, espera, `espera falhou: ${espera}`);
      await sleep(60);
    }

    /* 1. Payload antigo: HTML idêntico ao da versão original */
    await check("payload antigo: HTML idêntico ao gerado pela versão original (HEAD)", async () => {
      const p = payloadAntigo();
      const espera = "document.getElementById('rp-tfoot') && document.getElementById('rp-tfoot').textContent.indexOf('produto') >= 0";
      await abrirPayload(p, "antigo", "/__relatorio-original.html", espera);
      const htmlOriginal = await cdp.evaluate("document.getElementById('rp-root').innerHTML");
      await abrirPayload(p, "antigo", "/relatorio-publico.html", espera);
      const htmlNovo = await cdp.evaluate("document.getElementById('rp-root').innerHTML");
      assert.strictEqual(htmlNovo, htmlOriginal, "HTML sem comparativo deveria ser idêntico ao original");
      assert.strictEqual(await cdp.evaluate("!!document.querySelector('#rp-comparativo')"), false);
      assert.ok(htmlNovo.includes("Relatório de fechamento financeiro"));
    });

    /* 2. 3, 6 e 12 meses */
    let payload12Meses = null;
    for (const n of [3, 6, 12]) {
      await check(`comparativo com ${n} mes(es): tabela com uma coluna por mês e 8 indicadores`, async () => {
        const c = retratoCompleto(n);
        const p = payloadCom(c);
        if (n === 12) payload12Meses = p;
        await abrirPayload(p, `meses-${n}`, "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo')");
        const info = await cdp.evaluate(`(function () {
          var sec = document.querySelector('#rp-comparativo');
          var ths = Array.prototype.slice.call(sec.querySelectorAll('.rp-cmp-table thead th'));
          var linhas = Array.prototype.slice.call(sec.querySelectorAll('.rp-cmp-table tbody tr'));
          return {
            ths: ths.map(function (x) { return x.textContent.trim(); }),
            linhas: linhas.length,
            texto: sec.textContent,
            periodo: sec.querySelector('.rp-section-sub') ? sec.querySelector('.rp-section-sub').textContent : ''
          };
        })()`);
        assert.strictEqual(info.ths.length, n + 1);
        assert.strictEqual(info.ths[0], "Indicador");
        for (let i = 0; i < n; i++) assert.strictEqual(info.ths[i + 1], c.meses[i].rotulo);
        assert.strictEqual(info.linhas, 8);
        for (const rotulo of [
          "Receita bruta", "Receita líquida", "Lucro de contribuição", "Margem de contribuição",
          "Investimento em anúncios", "Anúncios sobre a receita (TACoS)",
          "Custos de venda e mídia sobre a receita (TACoX)", "Resultado final",
        ]) {
          assert.ok(info.texto.includes(rotulo), `rótulo ausente: ${rotulo}`);
        }
        assert.ok(info.texto.includes("Comparativo de meses"));
        assert.ok(info.texto.includes("Resumo"));
        assert.ok(info.texto.includes("Variação no período"));
        assert.ok(info.texto.includes("O que melhorou"));
        assert.ok(info.texto.includes("O que piorou"));
        assert.ok(info.texto.includes("Possíveis causas"));
        assert.ok(info.texto.includes("São hipóteses"));
        assert.ok(info.texto.includes("Próximas ações"));
        assert.ok(info.texto.includes("Produtos que mais influenciaram o resultado"));
        assert.ok(info.texto.includes("Notas"));
        assert.ok(info.periodo.includes("Período:"));
        assert.ok(!/undefined|NaN|\[object Object\]/.test(info.texto), "texto com valor inválido");
      });
    }

    /* 3. null, mês sem fechamento e percentual em pontos */
    await check("null = —, sem fechamento = Sem fechamento, nunca R$ 0,00; percentual já em pontos", async () => {
      const c = {
        de: "2026-01",
        ate: "2026-03",
        meses: [
          mesCmp("2026-01", "Janeiro 2026", true, {
            receitaBruta: 1234.56, receitaLiquida: null, lc: null, mc: 12.34,
            ads: null, tacos: null, tacox: null, resultadoFinal: null,
          }),
          mesCmp("2026-02", "Fevereiro 2026", false, {
            receitaBruta: 0, receitaLiquida: 0, lc: 0, mc: 0, ads: 0, tacos: 0, tacox: 0, resultadoFinal: 0,
          }),
          mesCmp("2026-03", "Março 2026", true, {
            receitaBruta: 2000, receitaLiquida: 1800, lc: null, mc: null,
            ads: null, tacos: null, tacox: null, resultadoFinal: 800,
          }),
        ],
        variacaoPeriodo: {
          de: "2026-01",
          ate: "2026-03",
          valores: {
            receitaBruta: { absoluta: 250.5, percentual: 25.05 },
            mc: { absoluta: 1.2, percentual: null },
          },
        },
        produtos: null,
        notas: ["Observação"],
        textos: { resumo: "", melhorou: [], piorou: [], causas: [], acoes: [] },
      };
      await abrirPayload(payloadCom(c), "nulos", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo')");
      const r = await cdp.evaluate(`(function () {
        var sec = document.querySelector('#rp-comparativo');
        var linhas = {};
        Array.prototype.forEach.call(sec.querySelectorAll('.rp-cmp-table tbody tr'), function (tr) {
          var th = tr.querySelector('th');
          var tds = Array.prototype.slice.call(tr.querySelectorAll('td'));
          linhas[th ? th.textContent.trim() : '?'] = tds.map(function (td) { return td.textContent.trim(); });
        });
        return {
          texto: sec.innerText,
          linhas: linhas,
          ths: Array.prototype.slice.call(sec.querySelectorAll('.rp-cmp-table thead th')).map(function (x) { return x.textContent.trim(); })
        };
      })()`);
      const texto = norm(r.texto);
      assert.ok(!texto.includes("R$ 0,00"), "valor nulo ou mês sem fechamento virou R$ 0,00");
      assert.ok(r.linhas["Receita bruta"][0].includes("1.234,56"));
      assert.strictEqual(r.linhas["Receita bruta"][1], "Sem fechamento");
      assert.ok(r.linhas["Receita bruta"][2].includes("2.000,00"));
      assert.strictEqual(r.linhas["Receita líquida"][0], "—");
      assert.ok(r.linhas["Receita líquida"][2].includes("1.800,00"));
      assert.strictEqual(r.linhas["Margem de contribuição"][0], "12,34%");
      assert.strictEqual(r.linhas["Margem de contribuição"][2], "—");
      assert.strictEqual(r.linhas["Resultado final"][0], "—");
      assert.ok(r.linhas["Resultado final"][2].includes("800,00"));
      assert.ok(!r.linhas["Custos de venda e mídia sobre a receita (TACoX)"], "indicador null em todos os meses não deveria aparecer");
      assert.ok(!r.ths.includes("Custos de venda e mídia sobre a receita (TACoX)"));
      assert.ok(texto.includes("Alta: +R$ 250,50 · +25,05%"), "variação de moeda inesperada: " + texto.slice(0, 400));
      assert.ok(texto.includes("Alta: +1,20 p.p."), "variação percentual deveria ser em p.p.");
    });

    /* 4. XSS em todos os textos, rótulos, produtos e notas */
    const XSS_IMG = '<img src=x onerror="window.__xss=1">';
    const XSS_SCRIPT = '"><script>window.__xss=2</script>';
    await check("textos maliciosos em todos os campos aparecem como texto e nada executa", async () => {
      const c = retratoCompleto(3);
      c.de = XSS_IMG;
      c.ate = XSS_SCRIPT;
      c.meses[0].rotulo = XSS_IMG + " " + XSS_SCRIPT;
      c.meses[1].rotulo = "Fevereiro " + XSS_SCRIPT;
      c.variacaoPeriodo.de = XSS_IMG;
      c.variacaoPeriodo.ate = XSS_SCRIPT;
      c.textos.resumo = XSS_IMG;
      c.textos.melhorou = [XSS_IMG, XSS_SCRIPT];
      c.textos.piorou = [XSS_SCRIPT];
      c.textos.causas = [XSS_IMG];
      c.textos.acoes = [
        { titulo: XSS_IMG, desc: XSS_SCRIPT, prioridade: "alta" },
        { titulo: XSS_SCRIPT, desc: XSS_IMG, prioridade: XSS_IMG },
      ];
      c.produtos.de = XSS_IMG;
      c.produtos.ate = XSS_SCRIPT;
      c.produtos.subiram = [{ titulo: XSS_IMG, delta: 40, situacao: "novo" }];
      c.produtos.cairam = [{ titulo: XSS_SCRIPT, delta: -30, situacao: "saiu" }];
      c.notas = [XSS_IMG, XSS_SCRIPT];
      await abrirPayload(payloadCom(c), "xss", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo')");
      const r = await cdp.evaluate(`(function () {
        var sec = document.querySelector('#rp-comparativo');
        return {
          xss: window.__xss,
          imgs: sec.querySelectorAll('img, script').length,
          onerror: document.querySelectorAll('[onerror]').length,
          texto: sec.textContent,
          html: sec.innerHTML,
          classes: Array.prototype.slice.call(sec.querySelectorAll('.rp-cmp-acao')).map(function (x) { return x.className; }).join('|')
        };
      })()`);
      assert.strictEqual(r.xss, undefined, "script malicioso executou");
      assert.strictEqual(r.imgs, 0, "tag maliciosa virou elemento");
      assert.strictEqual(r.onerror, 0, "atributo onerror apareceu no DOM");
      assert.ok(r.texto.includes(XSS_IMG), "texto com img não apareceu como texto");
      assert.ok(r.texto.includes(XSS_SCRIPT), "texto com script não apareceu como texto");
      assert.ok(!r.html.includes("<img src=x"), "HTML contém tag img crua");
      assert.ok(!r.html.includes("<script>window.__xss"), "HTML contém script cru");
      assert.ok(!r.classes.includes("onerror"), "valor de prioridade virou classe");
    });

    /* 5. Prioridade: mapa fixo alta/media/baixa e inválida sem classe do payload */
    await check("prioridade válida usa mapa fixo; inválida não entra em classe nem atributo", async () => {
      const c = retratoCompleto(3);
      c.textos.acoes = [
        { titulo: "A1", desc: "D1", prioridade: "alta" },
        { titulo: "A2", desc: "D2", prioridade: "media" },
        { titulo: "A3", desc: "D3", prioridade: "baixa" },
        { titulo: "A4", desc: "D4", prioridade: "urgente" },
        { titulo: "A5", desc: "D5", prioridade: 'alta" onclick="window.__xss=9' },
      ];
      await abrirPayload(payloadCom(c), "prio", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo')");
      const r = await cdp.evaluate(`(function () {
        var sec = document.querySelector('#rp-comparativo');
        return {
          acoes: Array.prototype.slice.call(sec.querySelectorAll('.rp-cmp-acao')).map(function (x) {
            return { texto: x.textContent, classe: x.className, onclick: x.getAttribute('onclick') };
          }),
          xss: window.__xss
        };
      })()`);
      assert.strictEqual(r.acoes.length, 5);
      assert.ok(r.acoes[0].texto.includes("Alta prioridade"));
      assert.ok(r.acoes[1].texto.includes("Média prioridade"));
      assert.ok(r.acoes[2].texto.includes("Baixa prioridade"));
      assert.ok(r.acoes[3].texto.includes("Prioridade não informada"));
      assert.ok(r.acoes[4].texto.includes("Prioridade não informada"));
      for (const a of r.acoes) {
        assert.ok(/^rp-cmp-acao rp-cmp-acao--(alta|media|baixa|outra)$/.test(a.classe), `classe inesperada: ${a.classe}`);
        assert.strictEqual(a.onclick, null);
      }
      assert.strictEqual(r.xss, undefined);
    });

    /* 6. comparativo em formato inesperado não quebra */
    for (const [rotulo, valor] of [["string", "texto"], ["array", []], ["número", 42], ["objeto vazio", {}], ["null", null]]) {
      await check(`comparativo como ${rotulo} não quebra e não cria a seção`, async () => {
        const p = payloadAntigo();
        p.entrega.comparativo = valor;
        const espera = "document.getElementById('rp-tfoot') && document.getElementById('rp-tfoot').textContent.indexOf('produto') >= 0";
        await abrirPayload(p, `mal-${rotulo}`, "/relatorio-publico.html", espera);
        const r = await cdp.evaluate(`(function () {
          return {
            sec: !!document.querySelector('#rp-comparativo'),
            erro: !!document.querySelector('#rp-root .rp-error'),
            titulo: !!document.querySelector('#rp-root .rp-report-title'),
            texto: document.getElementById('rp-root').textContent
          };
        })()`);
        assert.strictEqual(r.sec, false);
        assert.strictEqual(r.erro, false);
        assert.strictEqual(r.titulo, true);
        assert.ok(r.texto.includes("Relatório de fechamento financeiro"));
      });
    }

    /* 7. chaves extras nunca vão ao DOM */
    await check("chaves extras (foco, avisos, clienteContaId, cobertura, chave) ficam fora do DOM", async () => {
      const sentinelas = [
        "SENTINELA_FOCO_1", "SENTINELA_AVISO_2", "SENTINELA_CONTA_3",
        "SENTINELA_EXTRA_4", "SENTINELA_COBERTURA_5", "SENTINELA_CHAVE_6",
      ];
      const p = payloadCom(retratoCompleto(3));
      p.foco = sentinelas[0];
      p.avisos = [{ codigo: sentinelas[1], mensagem: sentinelas[1] }];
      p.clienteContaId = sentinelas[2];
      p.entrega.foco = sentinelas[0];
      p.entrega.avisos = [sentinelas[1]];
      p.entrega.clienteContaId = sentinelas[2];
      const c = p.entrega.comparativo;
      c.foco = sentinelas[0];
      c.avisos = [{ codigo: sentinelas[1], mensagem: sentinelas[1] }];
      c.clienteContaId = sentinelas[2];
      c.textos.foco = sentinelas[0];
      c.textos.avisos = [sentinelas[1]];
      c.meses[0].extra = sentinelas[3];
      c.meses[0].valores.cobertura = sentinelas[4];
      c.meses[0].valores.extra = sentinelas[3];
      c.variacaoPeriodo.valores.cobertura = { absoluta: 1, percentual: 2 };
      c.produtos.subiram[0].chave = sentinelas[5];
      c.produtos.extra = sentinelas[3];
      c.notasExtra = [sentinelas[4]];
      await abrirPayload(p, "extras", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo')");
      const r = await cdp.evaluate("({ html: document.documentElement.outerHTML, texto: document.body.innerText })");
      for (const s of sentinelas) {
        assert.ok(!r.html.includes(s), `sentinela vazou no HTML: ${s}`);
        assert.ok(!r.texto.includes(s), `sentinela vazou no texto: ${s}`);
      }
      assert.ok(!r.texto.includes("Cobertura de custo"));
      assert.ok(!r.texto.includes("99,9"));
    });

    /* 8. nenhum pedido de rede além do GET da entrega */
    await check("nenhum pedido de rede além do GET da entrega", async () => {
      await abrirPayload(payloadCom(retratoCompleto(12)), "rede", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo')");
      const chamadas = await cdp.evaluate("({ fetch: window.__fetchCalls || [], xhr: window.__xhrCalls || [] })");
      assert.strictEqual(chamadas.fetch.length, 1, "fetch inesperado: " + JSON.stringify(chamadas.fetch));
      assert.strictEqual(chamadas.fetch[0].method, "GET");
      assert.ok(/\/public\/entregas\/rede$/.test(chamadas.fetch[0].url), `url inesperada: ${chamadas.fetch[0].url}`);
      assert.strictEqual(chamadas.xhr.length, 0, "XHR inesperado: " + JSON.stringify(chamadas.xhr));
      assert.strictEqual(apiRequests.length, 1, "pedido à API além do GET: " + JSON.stringify(apiRequests));
      assert.strictEqual(apiRequests[0].method, "GET");
      assert.ok(/\/public\/entregas\/rede$/.test(apiRequests[0].url));
      assert.ok(
        externalRequests.every((u) => /fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net/.test(u)),
        "host externo inesperado: " + JSON.stringify(externalRequests)
      );
    });

    /* 9. 360px sem rolagem horizontal da página; tabela rola com primeira coluna fixa */
    await check("360px: página sem rolagem horizontal; tabela rola com primeira coluna fixa", async () => {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
      try {
        await abrirPayload(payloadCom(retratoCompleto(12)), "mobile", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo')");
        const r = await cdp.evaluate(`(function () {
          var doc = document.documentElement;
          var sec = document.querySelector('#rp-comparativo');
          var scroll = sec.querySelector('.rp-cmp-scroll');
          var primeira = sec.querySelector('.rp-cmp-table tbody th.rp-cmp-indicador');
          var caixa = scroll.getBoundingClientRect();
          var antes = primeira.getBoundingClientRect().left;
          scroll.scrollLeft = 180;
          var depois = primeira.getBoundingClientRect().left;
          var estouros = [];
          Array.prototype.forEach.call(sec.querySelectorAll('.rp-card, .rp-cmp-listas, .rp-cmp-notas, .rp-cmp-acoes-bloco'), function (el) {
            var b = el.getBoundingClientRect();
            if (b.right > window.innerWidth + 1 || b.left < -1) estouros.push(el.className + ':' + Math.round(b.left) + ',' + Math.round(b.right));
          });
          return {
            scrollWidth: doc.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            innerWidth: window.innerWidth,
            overflowX: getComputedStyle(scroll).overflowX,
            clientWidth: scroll.clientWidth,
            conteudoWidth: scroll.scrollWidth,
            antes: antes,
            depois: depois,
            caixaLeft: caixa.left,
            posicao: getComputedStyle(primeira).position,
            estouros: estouros
          };
        })()`);
        assert.ok(r.scrollWidth <= r.innerWidth + 1, `página rola horizontal: ${r.scrollWidth} > ${r.innerWidth}`);
        assert.ok(r.bodyScrollWidth <= r.innerWidth + 1, `body rola horizontal: ${r.bodyScrollWidth} > ${r.innerWidth}`);
        assert.ok(r.conteudoWidth > r.clientWidth, "tabela de 12 meses deveria rolar dentro do quadro");
        assert.ok(r.overflowX === "auto" || r.overflowX === "scroll");
        assert.strictEqual(r.posicao, "sticky");
        assert.ok(Math.abs(r.antes - r.caixaLeft) <= 2, `primeira coluna fora do lugar: ${r.antes} vs ${r.caixaLeft}`);
        assert.ok(Math.abs(r.depois - r.caixaLeft) <= 2, `primeira coluna não ficou fixa: ${r.depois} vs ${r.caixaLeft}`);
        assert.deepStrictEqual(r.estouros, []);
      } finally {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
      }
    });

    /* 10. Impressão/PDF: tabela inteira visível no A4 com 12 meses */
    await check("impressão A4 com 12 meses: tudo visível, sem corte por overflow, cabeçalho repetido e quebras evitadas", async () => {
      await abrirPayload(payload12Meses || payloadCom(retratoCompleto(12)), "print", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo')");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 703, height: 1032, deviceScaleFactor: 1, mobile: false });
      await cdp.send("Emulation.setEmulatedMedia", { media: "print" });
      await sleep(120);
      try {
        const r = await cdp.evaluate(`(function () {
          var sec = document.querySelector('#rp-comparativo');
          var scroll = sec.querySelector('.rp-cmp-scroll');
          var table = sec.querySelector('.rp-cmp-table');
          var ths = Array.prototype.slice.call(sec.querySelectorAll('.rp-cmp-table thead th'));
          var tr = sec.querySelector('.rp-cmp-table tbody tr');
          var card = sec.querySelector('.rp-card');
          var visiveis = ths.every(function (th) {
            var b = th.getBoundingClientRect();
            var cs = getComputedStyle(th);
            return b.width > 0 && b.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && b.left >= -1 && b.right <= window.innerWidth + 1;
          });
          var tabelaBox = table.getBoundingClientRect();
          var scrollBox = scroll.getBoundingClientRect();
          var celulas = Array.prototype.slice.call(sec.querySelectorAll('.rp-cmp-table th, .rp-cmp-table td')).map(function (c) {
            var b = c.getBoundingClientRect();
            return { w: b.width, h: b.height, left: b.left, right: b.right };
          });
          return {
            print: window.matchMedia('print').matches,
            innerWidth: window.innerWidth,
            topbar: getComputedStyle(document.querySelector('.rp-topbar')).display,
            ths: ths.length,
            visiveis: visiveis,
            theadDisplay: getComputedStyle(sec.querySelector('.rp-cmp-table thead')).display,
            trBreak: getComputedStyle(tr).breakInside,
            cardBreak: getComputedStyle(card).breakInside,
            scrollOverflowX: getComputedStyle(scroll).overflowX,
            estouroScroll: scroll.scrollWidth > scroll.clientWidth + 1,
            tableLeft: tabelaBox.left,
            tableRight: tabelaBox.right,
            scrollLeft: scrollBox.left,
            scrollRight: scrollBox.right,
            docScrollWidth: document.documentElement.scrollWidth,
            celulas: celulas
          };
        })()`);
        assert.strictEqual(r.print, true, "mídia print não aplicada");
        assert.strictEqual(r.topbar, "none", "barra superior deveria sumir na impressão");
        assert.strictEqual(r.ths, 13, "cabeçalhos dos meses ausentes");
        assert.strictEqual(r.visiveis, true, "cabeçalhos dos 12 meses não estão visíveis dentro do A4");
        assert.strictEqual(r.theadDisplay, "table-header-group", "cabeçalho da tabela não repete");
        assert.strictEqual(r.trBreak, "avoid", "linha da tabela deve evitar quebra");
        assert.strictEqual(r.cardBreak, "avoid", "cartão deve evitar quebra");
        assert.strictEqual(r.scrollOverflowX, "visible", "tabela não pode ser cortada por overflow na impressão");
        assert.strictEqual(r.estouroScroll, false, "tabela cortada por overflow na impressão");
        assert.ok(r.tableLeft >= -1 && r.tableRight <= r.innerWidth + 1, `tabela fora da largura A4: ${r.tableLeft}..${r.tableRight} de ${r.innerWidth}`);
        assert.ok(r.scrollLeft >= -1 && r.scrollRight <= r.innerWidth + 1);
        assert.ok(r.docScrollWidth <= r.innerWidth + 1, "documento estourou a largura A4");
        for (const c of r.celulas) {
          assert.ok(c.w > 0 && c.h > 0, "célula sem dimensão na impressão");
          assert.ok(c.left >= -1 && c.right <= r.innerWidth + 1, `célula fora do A4: ${c.left}..${c.right}`);
        }
        const pdf = await cdp.send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
        const pdfBuf = Buffer.from(pdf.data, "base64");
        assert.strictEqual(pdfBuf.slice(0, 4).toString("latin1"), "%PDF", "PDF inválido");
        assert.ok(pdfBuf.length > 5000, "PDF vazio demais");
      } finally {
        await cdp.send("Emulation.setEmulatedMedia", { media: "" });
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
      }
    });

    /* 11. Correção 1: etiqueta "Evolução" e espaçamento Resumo → tabela igual ao dos demais blocos */
    await check("etiqueta 'Evolução' e cartão Resumo separado da tabela pelo mesmo espaço dos outros blocos (tela, celular e impressão)", async () => {
      const medir = () => cdp.evaluate(`(function () {
        var sec = document.querySelector('#rp-comparativo');
        var resumo = sec.querySelector('.rp-cmp-resumo');
        var tabela = sec.querySelector('.rp-cmp-table-card');
        var variacao = sec.querySelector('.rp-cmp-variacao');
        var rR = resumo.getBoundingClientRect();
        var rT = tabela.getBoundingClientRect();
        var rV = variacao.getBoundingClientRect();
        return {
          badge: sec.querySelector('.rp-section-badge').textContent.trim(),
          titulo: sec.querySelector('.rp-section-title').textContent.trim(),
          gapResumo: Math.round((rT.top - rR.bottom) * 100) / 100,
          gapSeguinte: Math.round((rV.top - rT.bottom) * 100) / 100,
          marginTopTabela: getComputedStyle(tabela).marginTop,
          marginTopVariacao: getComputedStyle(variacao).marginTop
        };
      })()`);
      const conferir = (m, contexto) => {
        assert.strictEqual(m.badge, "Evolução", `${contexto}: etiqueta deveria ser Evolução`);
        assert.strictEqual(m.titulo, "Comparativo de meses", `${contexto}: título deveria ser Comparativo de meses`);
        assert.ok(m.gapResumo > 4, `${contexto}: Resumo colado na tabela (gap=${m.gapResumo})`);
        assert.ok(Math.abs(m.gapResumo - m.gapSeguinte) <= 1, `${contexto}: espaço Resumo→tabela (${m.gapResumo}) difere do espaço tabela→próximo bloco (${m.gapSeguinte})`);
        assert.strictEqual(m.marginTopTabela, m.marginTopVariacao, `${contexto}: margin-top da tabela difere do bloco seguinte`);
      };

      const p = payload12Meses || payloadCom(retratoCompleto(12));
      await abrirPayload(p, "espaco-desktop", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo .rp-cmp-table-card')");
      conferir(await medir(), "desktop");

      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
      try {
        await abrirPayload(p, "espaco-mobile", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo .rp-cmp-table-card')");
        conferir(await medir(), "celular");
      } finally {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 703, height: 1032, deviceScaleFactor: 1, mobile: false });
      }

      await cdp.send("Emulation.setEmulatedMedia", { media: "print" });
      try {
        await abrirPayload(p, "espaco-print", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo .rp-cmp-table-card')");
        conferir(await medir(), "impressão");
      } finally {
        await cdp.send("Emulation.setEmulatedMedia", { media: "" });
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
      }
    });

    /* 12. Correção 3: impressão com 12 meses e vários sem fechamento; vazio no mesmo tamanho e sem palavra partida */
    await check("impressão A4 com 12 meses e vários sem fechamento: 'Sem fechamento'/'—' no mesmo tamanho dos números e sem palavra partida", async () => {
      const c = retratoCompleto(12);
      const semFechamento = new Set([2, 5, 8, 10]);
      c.meses.forEach((m, idx) => {
        if (semFechamento.has(idx)) {
          m.fechado = false;
          m.valores = { receitaBruta: null, receitaLiquida: null, lc: null, mc: null, ads: null, tacos: null, tacox: null, resultadoFinal: null };
        } else if (idx > 0) {
          m.valores.ads = null; // gera células "—" na linha de ADS, que segue visível pelo primeiro mês
        }
      });
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 703, height: 1032, deviceScaleFactor: 1, mobile: false });
      await cdp.send("Emulation.setEmulatedMedia", { media: "print" });
      try {
        await abrirPayload(payloadCom(c), "print-falhas", "/relatorio-publico.html", "!!document.querySelector('#rp-comparativo .rp-cmp-table')");
        const r = await cdp.evaluate(`(function () {
          var sec = document.querySelector('#rp-comparativo');
          var scroll = sec.querySelector('.rp-cmp-scroll');
          var table = sec.querySelector('.rp-cmp-table');
          var cells = Array.prototype.slice.call(sec.querySelectorAll('.rp-cmp-table th, .rp-cmp-table td'));
          var vazios = cells.filter(function (c) { return c.classList.contains('rp-cmp-vazio'); });
          var semFech = vazios.filter(function (c) { return c.textContent.trim() === 'Sem fechamento'; });
          var tracos = vazios.filter(function (c) { return c.textContent.trim() === '—'; });
          var normal = cells.find(function (c) { return c.tagName === 'TD' && c.classList.contains('rp-cmp-val') && !c.classList.contains('rp-cmp-vazio') && c.textContent.trim() !== ''; });
          function palavrasPartidas(cell) {
            var walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, null);
            var bad = [];
            var node;
            while ((node = walker.nextNode())) {
              var text = node.nodeValue || '';
              var re = /[^\\s]+/g;
              var m;
              while ((m = re.exec(text))) {
                var range = document.createRange();
                range.setStart(node, m.index);
                range.setEnd(node, m.index + m[0].length);
                var rects = Array.prototype.filter.call(range.getClientRects(), function (x) { return x.width > 0 && x.height > 0; });
                if (rects.length > 1) bad.push(m[0]);
              }
            }
            return bad;
          }
          var partidas = [];
          var estouros = [];
          cells.forEach(function (cell) {
            var b = cell.getBoundingClientRect();
            var sw = cell.scrollWidth;
            var cw = cell.clientWidth;
            if (sw > cw + 1) estouros.push(cell.textContent.trim().slice(0, 40) + ' (' + sw + '>' + cw + ')');
            var bad = palavrasPartidas(cell);
            if (bad.length) partidas.push(cell.textContent.trim().slice(0, 40) + ': ' + bad.join(','));
            if (b.right > window.innerWidth + 1 || b.left < -1) estouros.push('fora do A4: ' + cell.textContent.trim().slice(0, 30));
          });
          return {
            innerWidth: window.innerWidth,
            ths: sec.querySelectorAll('.rp-cmp-table thead th').length,
            semFechCount: semFech.length,
            tracosCount: tracos.length,
            fontVazio: vazios[0] ? getComputedStyle(vazios[0]).fontSize : null,
            fontNormal: normal ? getComputedStyle(normal).fontSize : null,
            fontSemFech: semFech[0] ? getComputedStyle(semFech[0]).fontSize : null,
            fontTraco: tracos[0] ? getComputedStyle(tracos[0]).fontSize : null,
            partidas: partidas,
            estouros: estouros,
            estouroScroll: scroll.scrollWidth > scroll.clientWidth + 1,
            scrollWidth: scroll.scrollWidth,
            clientWidth: scroll.clientWidth,
            tableRight: table.getBoundingClientRect().right
          };
        })()`);
        assert.strictEqual(r.ths, 13, "tabela de 12 meses deveria ter 13 colunas");
        assert.ok(r.semFechCount >= 24, `esperava várias células 'Sem fechamento', veio ${r.semFechCount}`);
        assert.ok(r.tracosCount > 0, "esperava células '—' na linha de ADS");
        assert.ok(parseFloat(r.fontVazio) > 0, "célula vazia sem font-size");
        assert.strictEqual(r.fontVazio, r.fontNormal, "célula vazia com tamanho diferente do número");
        assert.strictEqual(r.fontSemFech, r.fontNormal, "'Sem fechamento' com tamanho diferente do número");
        assert.strictEqual(r.fontTraco, r.fontNormal, "'—' com tamanho diferente do número");
        assert.deepStrictEqual(r.partidas, [], "palavra partida no meio na impressão");
        assert.deepStrictEqual(r.estouros, [], "célula estourando/fora do A4 na impressão");
        assert.strictEqual(r.estouroScroll, false, "tabela cortada por overflow na impressão");
        assert.ok(r.tableRight <= r.innerWidth + 1, `tabela passa da largura A4: ${r.tableRight} > ${r.innerWidth}`);
      } finally {
        await cdp.send("Emulation.setEmulatedMedia", { media: "" });
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
      }
    });

    await check("nenhum erro de console ou exceção durante os cenários", async () => {
      const relevantes = consoleErrors.filter((m) => !/favicon/i.test(m));
      assert.strictEqual(relevantes.length, 0, "erros de console: " + JSON.stringify(relevantes));
      assert.strictEqual(pageExceptions.length, 0, "exceções: " + JSON.stringify(pageExceptions));
    });

    console.log(`\n${checks} verificações do Comparativo de meses concluídas`);
  } finally {
    if (cdp) { try { await cdp.send("Fetch.disable"); } catch (_) { /* já fechado */ } cdp.close(); }
    chrome.kill("SIGTERM");
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
