// server/tests/clienteImagens.test.js
//
// Imagem (avatar) do Cliente — tela Clientes e Contas.
//   1. validarImagem: só PNG/JPG/WebP de verdade (assinatura dos bytes), com
//      teto de tamanho.
//   2. listarImagens: admin vê todas; interno só as da própria carteira.
//   3. Rotas: auth por rota, gate de role ANTES do seam de carteira em
//      PUT/DELETE, e 401 sem token.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "venforce_secret_local";

const assert = require("assert");
const express = require("express");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
async function rejeita(fn, status) {
  try { await fn(); } catch (err) { return err.statusCode === status; }
  return false;
}

const service = require("../services/clienteImagens/clienteImagemService");

const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const JPEG_HDR = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
const WEBP_HDR = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ")]).toString("base64");

class FakeDb {
  constructor() { this.linhas = new Map(); this.sqls = []; }
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, " ").trim();
    this.sqls.push(q);
    if (q.startsWith("CREATE TABLE IF NOT EXISTS cliente_imagens")) return { rows: [] };
    if (q.includes("authz:PORTFOLIO_ADMIN_ALL")) return { rows: [] };
    if (q === "SELECT id FROM clientes") return { rows: [1, 2, 3, 4].map((id) => ({ id })) };
    if (q.startsWith("SELECT cliente_id, imagem, atualizado_em FROM cliente_imagens WHERE cliente_id = ANY")) {
      const ids = params[0];
      return { rows: [...this.linhas.values()].filter((r) => ids.includes(r.cliente_id)) };
    }
    if (q.startsWith("SELECT cliente_id, imagem, atualizado_em FROM cliente_imagens")) return { rows: [...this.linhas.values()] };
    if (q.startsWith("INSERT INTO cliente_imagens")) {
      const row = { cliente_id: params[0], imagem: params[1], atualizado_em: new Date() };
      this.linhas.set(params[0], row);
      return { rows: [row] };
    }
    if (q.startsWith("DELETE FROM cliente_imagens")) {
      const tinha = this.linhas.delete(params[0]);
      return { rowCount: tinha ? 1 : 0, rows: [] };
    }
    throw new Error(`Query não mapeada: ${q}`);
  }
}

async function run() {
  // ── 1. validação ─────────────────────────────────────────────────────
  ok("PNG válido passa", service.validarImagem(`data:image/png;base64,${PNG_1PX}`).mime === "image/png");
  ok("JPEG válido passa", service.validarImagem(`data:image/jpeg;base64,${JPEG_HDR}`).mime === "image/jpeg");
  ok("WebP válido passa", service.validarImagem(`data:image/webp;base64,${WEBP_HDR}`).mime === "image/webp");
  ok("SVG recusado (pode carregar script)", await rejeita(() => service.validarImagem("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), 400));
  ok("mime declarado ≠ bytes reais recusado", await rejeita(() => service.validarImagem(`data:image/jpeg;base64,${PNG_1PX}`), 400));
  ok("texto qualquer recusado", await rejeita(() => service.validarImagem("https://exemplo.com/logo.png"), 400));
  ok("vazio recusado", await rejeita(() => service.validarImagem(""), 400));
  const grande = Buffer.concat([Buffer.from(PNG_1PX, "base64"), Buffer.alloc(service.MAX_BYTES)]).toString("base64");
  ok("acima de 300 KB → 413", await rejeita(() => service.validarImagem(`data:image/png;base64,${grande}`), 413));

  // ── 2. persistência + carteira ───────────────────────────────────────
  const db = new FakeDb();
  await service.salvarImagem(1, `data:image/png;base64,${PNG_1PX}`, 7, db);
  await service.salvarImagem(2, `data:image/png;base64,${PNG_1PX}`, 7, db);
  ok("salvar cria a tabela sob demanda (aditivo)", db.sqls.some((q) => q.startsWith("CREATE TABLE IF NOT EXISTS cliente_imagens")));
  ok("DDL apaga a imagem junto com o cliente", db.sqls.find((q) => q.startsWith("CREATE TABLE")).includes("ON DELETE CASCADE"));
  ok("salvar é upsert (trocar não duplica)", db.sqls.some((q) => q.includes("ON CONFLICT (cliente_id) DO UPDATE")));
  ok("cliente inválido → 400", await rejeita(() => service.salvarImagem("abc", `data:image/png;base64,${PNG_1PX}`, 7, db), 400));
  ok("imagem inválida não chega ao banco", await rejeita(() => service.salvarImagem(3, "data:image/gif;base64,R0lGOD", 7, db), 400) && !db.linhas.has(3));

  // Foto do ML fica fora daqui (fake sem fotos) — coberta na seção 2b.
  const semFotosMl = { mlFotoService: { fotosMlPorCliente: async () => new Map(), revalidarEmSegundoPlano: () => {} } };
  const admin = await service.listarImagens({ id: 1, role: "admin" }, db, semFotosMl);
  ok("admin lista todas as imagens", admin.length === 2);

  // Interno: a carteira vem de resolvePortfolioClientes. Com enforcement OFF
  // ele enxerga os clientes ativos — o mock devolve só o cliente 2.
  const auth = require("../services/squads/authorizationService");
  const original = auth.resolvePortfolioClientes;
  auth.resolvePortfolioClientes = async () => [{ id: 2, slug: "b", nome: "B" }];
  const interno = await service.listarImagens({ id: 9, role: "user" }, db, semFotosMl);
  ok("interno só recebe imagens da própria carteira", interno.length === 1 && interno[0].cliente_id === 2);
  auth.resolvePortfolioClientes = async () => [];
  ok("carteira vazia → nenhuma imagem", (await service.listarImagens({ id: 9, role: "user" }, db, semFotosMl)).length === 0);
  auth.resolvePortfolioClientes = original;

  // ── 2b. foto de perfil do Mercado Livre como padrão ─────────────────
  const chamadasRevalidar = [];
  const comFotosMl = {
    mlFotoService: {
      fotosMlPorCliente: async (ids) => new Map(ids.filter((id) => id === 2 || id === 3)
        .map((id) => [id, { url: `https://http2.mlstatic.com/foto-${id}-O.jpg`, verificadoEm: new Date() }])),
      revalidarEmSegundoPlano: (ids) => { chamadasRevalidar.push(ids); },
    },
  };
  const mescladas = await service.listarImagens({ id: 1, role: "admin" }, db, comFotosMl);
  const por = new Map(mescladas.map((r) => [Number(r.cliente_id), r]));
  ok("cliente com imagem própria mantém a manual (vence o ML)", por.get(2).origem === "manual" && por.get(2).imagem.startsWith("data:image/png"));
  ok("cliente sem imagem própria recebe a foto do ML", por.get(3).origem === "mercado_livre" && por.get(3).imagem.includes("mlstatic.com"));
  ok("cliente sem nenhuma das duas fica de fora (sigla)", !por.has(4));
  ok("só pede foto do ML para quem não tem manual", chamadasRevalidar.length === 1 && !chamadasRevalidar[0].includes(1) && !chamadasRevalidar[0].includes(2));
  const mlQuebrado = { mlFotoService: { fotosMlPorCliente: async () => { throw new Error("tabela"); }, revalidarEmSegundoPlano: () => {} } };
  const errOrig = console.error; console.error = () => {};
  const semMl = await service.listarImagens({ id: 1, role: "admin" }, db, mlQuebrado);
  console.error = errOrig;
  ok("falha na foto do ML não derruba a listagem", semMl.length === 2 && semMl.every((r) => r.origem === "manual"));

  const ml = require("../services/clienteImagens/mlFotoService");
  ok("extrai picture_url e força https",
    ml.extrairFotoUsuario({ thumbnail: { picture_url: "http://mla-s2-p.mlstatic.com/1-O.jpg" } }) === "https://mla-s2-p.mlstatic.com/1-O.jpg");
  ok("sem thumbnail → null", ml.extrairFotoUsuario({ id: 1, logo: null }) === null);
  ok("URL fora da CDN do ML é recusada", ml.extrairFotoUsuario({ thumbnail: { picture_url: "https://evil.example/x.jpg" } }) === null);
  ok("javascript: é recusado", ml.extrairFotoUsuario({ thumbnail: { picture_url: "javascript:alert(1)" } }) === null);

  const gravados = [];
  const dbFoto = { async query(sql, params) { if (/INSERT INTO ml_usuario_fotos/.test(sql)) gravados.push(params); return { rows: [{}] }; } };
  await ml.registrarFotoUsuario(48, { id: 123, nickname: "LOJA", thumbnail: undefined }, dbFoto);
  ok("conta sem foto também é registrada (evita reconsultar o ML)", gravados[0][0] === "123" && gravados[0][2] === null);

  const consultas = [];
  const dbReval = {
    async query(sql, params) {
      if (/FROM ml_tokens t\s+LEFT JOIN ml_usuario_fotos/.test(sql)) return { rows: [{ cliente_id: 5, ml_user_id: "900" }, { cliente_id: 6, ml_user_id: "901" }] };
      if (/INSERT INTO ml_usuario_fotos/.test(sql)) consultas.push(["grava", params[0], params[2]]);
      return { rows: [] };
    },
  };
  const mlFetchFake = async (cid, path, opts) => {
    consultas.push(["ml", cid, path, opts.mlUserId]);
    if (opts.mlUserId === "901") throw new Error("grant expirado");
    return { ok: true, data: { id: 900, thumbnail: { picture_url: "https://http2.mlstatic.com/900-O.jpg" } } };
  };
  console.error = () => {};
  await ml.revalidarEmSegundoPlano([5, 6], { db: dbReval, mlFetch: mlFetchFake });
  console.error = errOrig;
  ok("revalidação consulta /users/me da conta certa", consultas.some((c) => c[0] === "ml" && c[2] === "/users/me" && c[3] === "900"));
  ok("revalidação grava a foto e segue mesmo com erro numa conta",
    consultas.some((c) => c[0] === "grava" && c[1] === "900" && c[2] === "https://http2.mlstatic.com/900-O.jpg") &&
    consultas.some((c) => c[0] === "ml" && c[3] === "901"));

  ok("remover apaga", (await service.removerImagem(1, db)).removida === true && !db.linhas.has(1));
  ok("remover o que não existe não quebra", (await service.removerImagem(1, db)).removida === false);

  // ── 3. rotas ─────────────────────────────────────────────────────────
  const router = require("../routes/clienteImagemRoutes");
  const handlers = (method, path) => {
    const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
    return layer ? layer.route.stack.map((s) => s.handle.name || "(anon)") : null;
  };
  const get = handlers("get", "/");
  const put = handlers("put", "/:cliente");
  const del = handlers("delete", "/:cliente");
  ok("router NÃO usa authMiddleware global (router.use)", !router.stack.some((l) => !l.route && l.handle.name === "authMiddleware"));
  ok("GET exige login + role interna", get && get[0] === "authMiddleware" && get.includes("requireAutomacoesAccess"));
  for (const [nome, h] of [["PUT", put], ["DELETE", del]]) {
    ok(`${nome} exige login`, h && h[0] === "authMiddleware");
    ok(`${nome} passa pelo seam de carteira DEPOIS do gate de role`,
      h.indexOf("requireAutomacoesAccess") > -1 && h.indexOf("requireAutomacoesAccess") < h.indexOf("carteiraClienteGuard"));
  }

  const app = express();
  app.use(express.json({ limit: "20mb" }));
  app.use("/cliente-imagens", router);
  const servidor = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const base = `http://127.0.0.1:${servidor.address().port}/cliente-imagens`;
    ok("GET sem token → 401", (await fetch(base)).status === 401);
    ok("PUT sem token → 401", (await fetch(`${base}/x`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" })).status === 401);
    ok("DELETE sem token → 401", (await fetch(`${base}/x`, { method: "DELETE" })).status === 401);
  } finally {
    servidor.closeAllConnections?.();
    await new Promise((r) => servidor.close(r));
  }

  const index = require("fs").readFileSync(require("path").join(__dirname, "..", "index.js"), "utf8");
  ok("index.js monta /cliente-imagens", /app\.use\("\/cliente-imagens", clienteImagemRoutes\)/.test(index));

  console.log(`\nclienteImagens.test.js: ${checks} verificações passaram.`);
}

run().catch((err) => { console.error(err); process.exitCode = 1; });
