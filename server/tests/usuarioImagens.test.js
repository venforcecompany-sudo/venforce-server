// server/tests/usuarioImagens.test.js
//
// Foto de perfil do usuário da VenForce.
//   1. Serviço: salva/troca/remove só pelo id recebido, valida a imagem
//      (mesma regra do avatar de cliente) e recusa id inválido.
//   2. Rotas: /me/avatar sem token → 401; com token, PUT/GET/DELETE agem
//      SEMPRE no usuário do token; /usuario-imagens é só para internos.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "venforce_secret_local";

const assert = require("assert");
const express = require("express");
const jwt = require("jsonwebtoken");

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

const PNG_1PX = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

class FakeDb {
  constructor() { this.linhas = new Map(); this.papeis = { 1: "admin", 5: "seller", 11: "membro", 12: "membro" }; }
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, " ").trim();
    if (q.startsWith("CREATE TABLE IF NOT EXISTS usuario_imagens")) return { rows: [] };
    if (q === "SELECT * FROM users WHERE id = $1") {
      const role = this.papeis[params[0]];
      return { rows: role ? [{ id: params[0], role, ativo: true }] : [] };
    }
    if (q.startsWith("SELECT user_id, imagem, atualizado_em FROM usuario_imagens WHERE user_id")) {
      const r = this.linhas.get(params[0]);
      return { rows: r ? [r] : [] };
    }
    if (q.startsWith("SELECT user_id, imagem, atualizado_em FROM usuario_imagens")) return { rows: [...this.linhas.values()] };
    if (q.startsWith("INSERT INTO usuario_imagens")) {
      const row = { user_id: params[0], imagem: params[1], atualizado_em: new Date() };
      this.linhas.set(params[0], row);
      return { rows: [row] };
    }
    if (q.startsWith("DELETE FROM usuario_imagens")) {
      const tinha = this.linhas.delete(params[0]);
      return { rowCount: tinha ? 1 : 0, rows: [] };
    }
    throw new Error(`Query não mapeada: ${q}`);
  }
}

async function run() {
  // O serviço usa o pool real como padrão; os testes de rota trocam o pool
  // pelo FakeDb antes de carregar os módulos.
  const fake = new FakeDb();
  const poolPath = require.resolve("../config/database");
  require.cache[poolPath] = { id: poolPath, filename: poolPath, loaded: true, exports: fake };

  const service = require("../services/usuarioImagens/usuarioImagemService");

  // ── 1. serviço ───────────────────────────────────────────────────────
  const db = new FakeDb();
  const salvo = await service.salvarImagem(7, PNG_1PX, db);
  ok("salva a foto do usuário", salvo.user_id === 7 && salvo.imagem === PNG_1PX);
  ok("obtém a foto salva", (await service.obterImagem(7, db)).imagem === PNG_1PX);
  ok("sem foto → null", (await service.obterImagem(8, db)) === null);
  ok("lista todas", (await service.listarImagens(db)).length === 1);
  ok("recusa imagem inválida (400)", await rejeita(() => service.salvarImagem(7, "data:image/png;base64,AAAA", db), 400));
  ok("recusa texto que não é data URL (400)", await rejeita(() => service.salvarImagem(7, "https://x/y.png", db), 400));
  ok("recusa id inválido (400)", await rejeita(() => service.salvarImagem("abc", PNG_1PX, db), 400));
  ok("remove", (await service.removerImagem(7, db)).removida === true);
  ok("remover de novo não acha nada", (await service.removerImagem(7, db)).removida === false);

  // ── 2. rotas ─────────────────────────────────────────────────────────
  const meRoutes = require("../routes/meRoutes");
  const listaRoutes = require("../routes/usuarioImagemRoutes");
  const app = express();
  app.use(express.json({ limit: "20mb" }));
  app.use("/me", meRoutes);
  app.use("/usuario-imagens", listaRoutes);
  const servidor = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${servidor.address().port}`;
  const token = (id, role) => jwt.sign({ id, role, email: `u${id}@x.com` }, process.env.JWT_SECRET);
  const h = (t) => ({ Authorization: `Bearer ${t}`, "Content-Type": "application/json" });
  try {
    ok("GET /me/avatar sem token → 401", (await fetch(`${base}/me/avatar`)).status === 401);
    ok("PUT /me/avatar sem token → 401", (await fetch(`${base}/me/avatar`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" })).status === 401);
    ok("GET /usuario-imagens sem token → 401", (await fetch(`${base}/usuario-imagens`)).status === 401);

    const tMembro = token(11, "membro");
    const put = await fetch(`${base}/me/avatar`, { method: "PUT", headers: h(tMembro), body: JSON.stringify({ imagem: PNG_1PX, userId: 99 }) });
    ok("PUT salva a foto do usuário do token", put.status === 200 && fake.linhas.has(11));
    ok("PUT ignora userId do corpo", !fake.linhas.has(99));

    const ruim = await fetch(`${base}/me/avatar`, { method: "PUT", headers: h(tMembro), body: JSON.stringify({ imagem: "x" }) });
    ok("PUT com imagem inválida → 400", ruim.status === 400);

    const get = await (await fetch(`${base}/me/avatar`, { headers: h(tMembro) })).json();
    ok("GET devolve a própria foto", get.ok && get.avatar && get.avatar.imagem === PNG_1PX);

    const outro = await (await fetch(`${base}/me/avatar`, { headers: h(token(12, "membro")) })).json();
    ok("outro usuário não vê foto alheia em /me/avatar", outro.ok && outro.avatar === null);

    const lista = await (await fetch(`${base}/usuario-imagens`, { headers: h(token(1, "admin")) })).json();
    ok("lista para interno traz userId + imagem", lista.ok && lista.imagens.some((i) => i.userId === 11 && i.imagem === PNG_1PX));
    ok("seller não lê a lista (403)", (await fetch(`${base}/usuario-imagens`, { headers: h(token(5, "seller")) })).status === 403);

    const del = await (await fetch(`${base}/me/avatar`, { method: "DELETE", headers: h(tMembro) })).json();
    ok("DELETE remove a própria foto", del.ok && del.removida === true && !fake.linhas.has(11));
  } finally {
    servidor.close();
  }

  console.log(`\n✓ usuarioImagens: ${checks} verificações`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
