process.env.JWT_SECRET = process.env.JWT_SECRET || "venforce_secret_local";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";

const assert = require("assert");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const express = require("express");
const pool = require("../config/database");
const meController = require("../controllers/meController");

async function run() {
  const originalQuery = pool.query;
  const oldConsoleError = console.error;
  const senhaInicial = "senha inicial bem segura 2026!";
  const user = { id: 42, nome: "Nome Original", email: "conta@example.com", ativo: true, role: "user", password: await bcrypt.hash(senhaInicial, 10) };
  const sqls = [];
  let perderCas = false;
  pool.query = async (sql, params) => {
    sqls.push({ sql: String(sql).replace(/\s+/g, " ").trim(), params });
    if (/SELECT \* FROM users WHERE id/i.test(sql)) return { rows: [user] };
    if (/UPDATE users SET nome/i.test(sql)) {
      if (params[1] !== user.id) throw new Error("unexpected identity");
      user.nome = params[0];
      return { rows: [{ nome: user.nome, email: user.email }] };
    }
    if (/UPDATE users SET password/i.test(sql)) {
      const [hashNovo, id, hashAnterior] = params;
      if (!perderCas && id === user.id && hashAnterior === user.password && user.ativo) {
        user.password = hashNovo;
        return { rowCount: 1, rows: [{ id }] };
      }
      return { rowCount: 0, rows: [] };
    }
    throw new Error("Query inesperada no pool fake");
  };
  console.error = () => {};
  let server;
  try {
    const app = express();
    app.use(express.json());
    app.use("/me", require("../routes/meRoutes"));
    server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const auth = { Authorization: `Bearer ${jwt.sign({ id: user.id }, process.env.JWT_SECRET)}`, "Content-Type": "application/json" };
    const check = (cond, label) => assert.ok(cond, label);

    for (const [path, method] of [["/me/perfil", "GET"], ["/me/perfil", "PATCH"], ["/me/senha", "PUT"]]) {
      const semToken = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" ? undefined : "{}" });
      check(semToken.status === 401, `${method} ${path} exige token`);
    }

    let res = await fetch(`${base}/me/perfil`, { headers: auth });
    let body = await res.json().catch(() => null);
    check(res.status === 200 && JSON.stringify(body) === JSON.stringify({ ok: true, perfil: { nome: user.nome, email: user.email } }), "GET perfil usa DTO de conta autenticada");

    res = await fetch(`${base}/me/perfil`, { method: "PATCH", headers: auth, body: JSON.stringify({ nome: "  Ana 🐬  ", email: "atacante@example.com", id: 999 }) });
    body = await res.json();
    check(res.status === 200 && body.ok === true && body.perfil.nome === "Ana 🐬" && body.perfil.email === user.email && user.id === 42, "PATCH atualiza somente nome autenticado");
    for (const nome of ["  ", "a".repeat(121), 123]) {
      res = await fetch(`${base}/me/perfil`, { method: "PATCH", headers: auth, body: JSON.stringify({ nome }) });
      check(res.status === 422, `nome inválido rejeitado: ${String(nome).slice(0, 12)}`);
    }

    const tentativa = async (senhaAtual, novaSenha) => {
      const r = await fetch(`${base}/me/senha`, { method: "PUT", headers: auth, body: JSON.stringify({ senhaAtual, novaSenha }) });
      return { status: r.status, headers: r.headers, body: await r.json() };
    };
    let result = await tentativa("errada", "uma nova senha segura 2026!");
    check(result.status === 422 && result.body.code === "SENHA_ATUAL_INCORRETA", "senha atual incorreta retorna código próprio");
    result = await tentativa("", "uma nova senha segura 2026!");
    check(result.status === 422 && result.body.code === "VALIDACAO_SENHA", "senha atual vazia é inválida");
    result = await tentativa(senhaInicial, senhaInicial);
    check(result.status === 422 && result.body.code === "SENHA_REUTILIZADA", "reuso recusado com código próprio");
    result = await tentativa(senhaInicial, "12345678901");
    check(result.status === 422 && result.body.code === "VALIDACAO_SENHA", "valida??o retorna c?digo pr?prio");
    const senhaComEspacos = "  senha unicode nova 🐬  ";
    result = await tentativa(senhaInicial, senhaComEspacos);
    check(result.status === 200 && JSON.stringify(result.body) === JSON.stringify({ ok: true }), "senha preserva espaços e Unicode e retorna contrato exato");
    check(await bcrypt.compare(senhaComEspacos, user.password), "hash bcrypt corresponde à senha sem trim");
    result = await tentativa(senhaComEspacos, "outra senha de tamanho válido 123");
    check(result.status === 429 && result.body.code === "LIMITE_TENTATIVAS_SENHA" && Number(result.headers.get("retry-after")) > 0, "limite inclui chamadas e informa Retry-After");
    check(!sqls.some((x) => /SELECT password FROM users/i.test(x.sql)), "não faz SELECT de senha extra");
    const originalPassword = user.password;
    user.password = await bcrypt.hash("senha concorrente", 10);
    perderCas = true;
    const controllerResult = { statusCode: 200, body: null, status(n) { this.statusCode = n; return this; }, json(b) { this.body = b; return this; } };
    await meController.atualizarSenha({ user, body: { senhaAtual: "senha concorrente", novaSenha: "outra senha válida 2026!" } }, controllerResult);
    check(controllerResult.statusCode === 422 && controllerResult.body.code === "CONCORRENCIA_SENHA", "CAS que perde corrida retorna código próprio");
    perderCas = false;
    user.password = originalPassword;
    const updateSenha = sqls.find((x) => /UPDATE users SET password/i.test(x.sql));
    check(updateSenha && /WHERE id = \$2 AND password = \$3 AND ativo/i.test(updateSenha.sql), "troca usa compare-and-set por usuário, hash anterior e ativo");
    check(sqls.every((x) => !/UPDATE users SET/i.test(x.sql) || x.sql.includes("$")), "updates usam SQL parametrizado");
    console.log("✓ mePerfilSenha: contratos de perfil, validação de senha, bcrypt e CAS");
  } finally {
    pool.query = originalQuery;
    console.error = oldConsoleError;
    if (server) await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((err) => { console.error(err); process.exitCode = 1; });
