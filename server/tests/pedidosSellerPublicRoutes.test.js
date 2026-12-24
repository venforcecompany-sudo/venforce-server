// server/tests/pedidosSellerPublicRoutes.test.js
// Rotas públicas do link do seller: montagem sem login, limitador por IP
// (chamadas e 404 de token errado), limite de corpo e IP vindo do proxy.
const assert = require("assert");
const http = require("http");
const Module = require("module");
const express = require("express");

const chamadasCtrl = [];
const stubCtrl = {
  publicoLer: (req, res) => {
    chamadasCtrl.push(["ler", req.params.token]);
    if (req.params.token === "ruim") return res.status(404).json({ ok: false, codigo: "NAO_ENCONTRADO", motivo: "Link inválido ou expirado." });
    return res.json({ ok: true, pedido: { loja: "Loja" } });
  },
  publicoResponder: (req, res) => {
    chamadasCtrl.push(["responder", req.params.token, req.body]);
    return res.json({ ok: true });
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.endsWith("/meliPedidosSellerController")) return stubCtrl;
  return originalLoad.call(this, request, parent, isMain);
};
const router = require("../routes/pedidosSellerPublicRoutes");
Module._load = originalLoad;

// Mesma ordem do index.js: parser próprio (512 KB) do caminho público ANTES
// do express.json global de 20 MB.
const app = express();
app.use("/public/pedidos-seller", router.parserCorpo);
app.use(express.json({ limit: "20mb" }));
app.use("/", router);

function pedir(porta, metodo, caminho, { corpo, ip, xff, chunked } = {}) {
  return new Promise((resolve, reject) => {
    const dados = corpo == null ? null : Buffer.from(typeof corpo === "string" ? corpo : JSON.stringify(corpo));
    const headers = {};
    if (dados) { headers["content-type"] = "application/json"; if (!chunked) headers["content-length"] = dados.length; }
    if (ip) headers["true-client-ip"] = ip;
    if (xff) headers["x-forwarded-for"] = xff;
    const req = http.request({ host: "127.0.0.1", port: porta, method: metodo, path: caminho, headers }, (res) => {
      let txt = "";
      res.on("data", (c) => (txt += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, corpo: txt ? JSON.parse(txt) : null }));
    });
    req.on("error", reject);
    if (dados && chunked) {
      // Sem Content-Length: Transfer-Encoding chunked, em pedaços de 8 KB.
      for (let i = 0; i < dados.length; i += 8192) req.write(dados.subarray(i, i + 8192));
    } else if (dados) req.write(dados);
    req.end();
  });
}

let n = 0;
function ok(rotulo) { n += 1; console.log("ok — " + rotulo); }

(async () => {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const porta = server.address().port;
  const lim = router._limitador;
  try {
    // 1) Rotas montadas, sem login, chegam ao controller.
    {
      lim.limpar();
      const r = await pedir(porta, "GET", "/public/pedidos-seller/abc", { ip: "1.1.1.1" });
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(chamadasCtrl.pop(), ["ler", "abc"]);
      const p = await pedir(porta, "POST", "/public/pedidos-seller/abc/responder", { ip: "1.1.1.1", corpo: { respostas: { p1: { estoque: 3 } }, enviar: false } });
      assert.strictEqual(p.status, 200);
      assert.deepStrictEqual(chamadasCtrl.pop(), ["responder", "abc", { respostas: { p1: { estoque: 3 } }, enviar: false }]);
      ok("GET e POST públicos montados sem authMiddleware");
    }

    // 2) IP: True-Client-IP (a borda Cloudflare do Render sobrescreve), depois
    // CF-Connecting-IP; X-Forwarded-For NUNCA (o cliente forja a esquerda e o
    // Render só acrescenta). Sem cabeçalho confiável: socket, com teto maior.
    {
      assert.deepStrictEqual(lim.chaveDe({ headers: { "true-client-ip": "9.9.9.9", "x-forwarded-for": "6.6.6.6" } }), { ip: "9.9.9.9", confiavel: true });
      assert.deepStrictEqual(lim.chaveDe({ headers: { "cf-connecting-ip": "2001:db8::1" } }), { ip: "2001:db8::1", confiavel: true });
      assert.deepStrictEqual(lim.chaveDe({ headers: { "x-forwarded-for": "6.6.6.6, 9.9.9.9" }, socket: { remoteAddress: "10.0.0.1" } }), { ip: "10.0.0.1", confiavel: false });
      assert.deepStrictEqual(lim.chaveDe({ headers: { "true-client-ip": "<script>" }, socket: { remoteAddress: "10.0.0.1" } }), { ip: "10.0.0.1", confiavel: false });
      ok("IP vem de True-Client-IP/CF-Connecting-IP; X-Forwarded-For ignorado; valor inválido cai no socket");
    }

    // 2b) XFF forjado não escapa do limite: mesmo True-Client-IP, XFF variando.
    {
      lim.limpar();
      for (let i = 0; i < lim.MAX_CHAMADAS; i += 1) {
        const r = await pedir(porta, "GET", "/public/pedidos-seller/abc", { ip: "8.8.8.8", xff: `1.2.3.${i % 250}` });
        assert.strictEqual(r.status, 200);
      }
      const r = await pedir(porta, "GET", "/public/pedidos-seller/abc", { ip: "8.8.8.8", xff: "200.200.200.200" });
      assert.strictEqual(r.status, 429, "trocar o X-Forwarded-For não zera o limite");
      ok("X-Forwarded-For forjado não contorna o limitador");
    }

    // 2c) Sem cabeçalho confiável (todos atrás do mesmo socket do proxy): teto
    // maior para não travar sellers diferentes entre si.
    {
      lim.limpar();
      for (let i = 0; i < lim.MAX_CHAMADAS + 5; i += 1) {
        const r = await pedir(porta, "GET", "/public/pedidos-seller/abc", { xff: "6.6.6.6" });
        assert.strictEqual(r.status, 200, `socket compartilhado, chamada ${i + 1}`);
      }
      assert.ok(lim.MAX_CHAMADAS_SOCKET > lim.MAX_CHAMADAS);
      ok("sem cabeçalho confiável usa o socket com teto maior");
    }

    // 3) Limite de chamadas por IP → 429 com Retry-After; outro IP segue livre.
    {
      lim.limpar();
      for (let i = 0; i < lim.MAX_CHAMADAS; i += 1) {
        const r = await pedir(porta, "GET", "/public/pedidos-seller/abc", { ip: "2.2.2.2" });
        assert.strictEqual(r.status, 200, `chamada ${i + 1}`);
      }
      const antes = chamadasCtrl.length;
      const r = await pedir(porta, "POST", "/public/pedidos-seller/abc/responder", { ip: "2.2.2.2", corpo: { respostas: {} } });
      assert.strictEqual(r.status, 429);
      assert.deepStrictEqual(r.corpo, { ok: false, codigo: "LIMITE_TENTATIVAS", motivo: "Muitas tentativas. Tente novamente em alguns minutos." });
      assert.ok(Number(r.headers["retry-after"]) > 0, "Retry-After");
      assert.strictEqual(chamadasCtrl.length, antes, "não chega ao controller");
      const outro = await pedir(porta, "GET", "/public/pedidos-seller/abc", { ip: "3.3.3.3" });
      assert.strictEqual(outro.status, 200);
      ok("limite de chamadas por IP (429 + Retry-After), outro IP livre");
    }

    // 4) 404 repetido (adivinhar token) trava o IP antes do limite geral.
    {
      lim.limpar();
      for (let i = 0; i < lim.MAX_NAO_ENCONTRADOS; i += 1) {
        const r = await pedir(porta, "GET", "/public/pedidos-seller/ruim", { ip: "4.4.4.4" });
        assert.strictEqual(r.status, 404);
      }
      const r = await pedir(porta, "GET", "/public/pedidos-seller/abc", { ip: "4.4.4.4" });
      assert.strictEqual(r.status, 429, "token válido também bloqueado depois de 20 erros");
      const outro = await pedir(porta, "GET", "/public/pedidos-seller/abc", { ip: "5.5.5.5" });
      assert.strictEqual(outro.status, 200);
      ok("20 respostas 404 por IP → 429");
    }

    // 5) Corpo acima de 512 KB → 413 sem chegar ao controller.
    {
      lim.limpar();
      const antes = chamadasCtrl.length;
      const grande = { respostas: { p1: { custo: "x".repeat(lim.MAX_CORPO_BYTES + 10) } } };
      const r = await pedir(porta, "POST", "/public/pedidos-seller/abc/responder", { ip: "7.7.7.7", corpo: grande });
      assert.strictEqual(r.status, 413);
      assert.strictEqual(r.corpo.codigo, "CORPO_GRANDE");
      assert.strictEqual(chamadasCtrl.length, antes);
      ok("corpo acima de 512 KB → 413");
    }

    // 5b) Mesmo sem Content-Length (chunked): 413 JSON uniforme, sem chegar ao controller.
    {
      lim.limpar();
      const antes = chamadasCtrl.length;
      const grande = { respostas: { p1: { custo: "x".repeat(lim.MAX_CORPO_BYTES + 10) } } };
      const r = await pedir(porta, "POST", "/public/pedidos-seller/abc/responder", { ip: "7.7.7.8", corpo: grande, chunked: true });
      assert.strictEqual(r.status, 413);
      assert.deepStrictEqual(r.corpo, { ok: false, codigo: "CORPO_GRANDE", motivo: "Respostas grandes demais." });
      assert.strictEqual(chamadasCtrl.length, antes);
      const pequeno = await pedir(porta, "POST", "/public/pedidos-seller/abc/responder", { ip: "7.7.7.8", corpo: { respostas: {}, enviar: false }, chunked: true });
      assert.strictEqual(pequeno.status, 200, "chunked pequeno passa");
      ok("chunked acima de 512 KB → 413 JSON; pequeno passa");
    }

    // 5c) JSON malformado → 400 JSON (não a página de erro do Express).
    {
      lim.limpar();
      const r = await pedir(porta, "POST", "/public/pedidos-seller/abc/responder", { ip: "7.7.7.9", corpo: "{nao json" });
      assert.strictEqual(r.status, 400);
      assert.deepStrictEqual(r.corpo, { ok: false, codigo: "RESPOSTA_INVALIDA", motivo: "Respostas inválidas." });
      ok("JSON malformado → 400 JSON");
    }

    // 6) index.js monta o router público.
    {
      const fs = require("fs");
      const path = require("path");
      const idx = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
      assert.ok(idx.includes('require("./routes/pedidosSellerPublicRoutes")'), "require no index.js");
      assert.ok(/app\.use\("\/", pedidosSellerPublicRoutes\)/.test(idx), "app.use no index.js");
      const iParser = idx.indexOf('app.use("/public/pedidos-seller", pedidosSellerPublicRoutes.parserCorpo)');
      const iGlobal = idx.indexOf('app.use(express.json({ limit: "20mb" }))');
      assert.ok(iParser > 0 && iGlobal > 0 && iParser < iGlobal, "parser de 512 KB montado antes do express.json global");
      ok("router público montado no index.js");
    }
  } finally {
    server.close();
  }
  console.log(`\nTodos os ${n} testes de pedidosSellerPublicRoutes passaram.`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

// 7) Rotas internas: montadas no router de anúncios, que aplica
// authMiddleware + requireAutomacoesAccess + carteira por router.use antes
// delas (mesmas travas dos rascunhos).
(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
  const r = require("../routes/meliAnunciosRoutes");
  const pilha = r.stack;
  const idx = (pred) => pilha.findIndex(pred);
  const rota = (m, p) => idx((l) => l.route && l.route.path === p && l.route.methods[m]);
  const esperadas = [
    ["post", "/criacao/pedidos-seller"], ["get", "/criacao/pedidos-seller"], ["get", "/criacao/pedidos-seller/:id"],
    ["post", "/criacao/pedidos-seller/:id/cancelar"], ["post", "/criacao/pedidos-seller/:id/aplicar"],
    ["get", "/criacao/pedidos-seller/:id/mensagem"],
  ];
  const guardaCarteira = idx((l) => !l.route && /carteira/i.test(l.handle && l.handle.name || ""));
  const guardaAuth = idx((l) => !l.route && (l.handle && l.handle.name) === "authMiddleware");
  for (const [m, p] of esperadas) {
    const i = rota(m, p);
    assert.ok(i >= 0, `rota ${m.toUpperCase()} ${p} montada`);
    assert.ok(guardaAuth >= 0 && guardaAuth < i, `authMiddleware antes de ${p}`);
    assert.ok(guardaCarteira >= 0 && guardaCarteira < i, `guard de carteira antes de ${p}`);
  }
  console.log("ok — rotas internas de pedidos-seller atrás de auth + carteira");
})();
