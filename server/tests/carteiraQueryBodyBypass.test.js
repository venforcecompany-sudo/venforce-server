// server/tests/carteiraQueryBodyBypass.test.js
//
// requireClienteNaCarteira com várias fontes ({ query, body }) confere TODAS
// as referências informadas. Antes só a primeira não-vazia (query) era
// conferida: ?clienteSlug=<da carteira> + body.clienteSlug=<de fora> passava,
// e o controller que lê só o body agia no cliente de fora.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");
const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

// cli-1 (id 1) está na carteira do user 7; cli-2 (id 2) existe mas está fora.
const CLIENTES = {
  "cli-1": { id: 1, slug: "cli-1", nome: "Cli 1", ativo: true },
  "cli-2": { id: 2, slug: "cli-2", nome: "Cli 2", ativo: true },
};
pool.query = async (sql, params = []) => {
  const q = String(sql).replace(/\s+/g, " ");
  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) {
    const c = CLIENTES[String(params[0])];
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) {
    return { rows: params.map(Number).includes(1) ? [{ ok: 1 }] : [] };
  }
  return { rows: [] };
};
console.warn = () => {};

function fakeRes() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}
function fakeReq(over = {}) {
  return {
    method: "POST",
    user: { id: 7, role: "user" },
    params: {}, query: {}, body: {},
    path: "/anuncios-meli/criacao/publicar",
    baseUrl: "/anuncios-meli",
    ...over,
  };
}
async function rodar(req) {
  const res = fakeRes();
  let passou = false;
  await requireClienteNaCarteira({ query: "clienteSlug", body: "clienteSlug" })(req, res, () => { passou = true; });
  return { res, passou, req };
}

(async () => {
  let r = await rodar(fakeReq({ query: { clienteSlug: "cli-1" }, body: { clienteSlug: "cli-2" } }));
  ok("query da carteira + body de fora → 403", !r.passou && r.res.statusCode === 403);

  r = await rodar(fakeReq({ query: { clienteSlug: "cli-2" }, body: { clienteSlug: "cli-1" } }));
  ok("query de fora + body da carteira → 403", !r.passou && r.res.statusCode === 403);

  r = await rodar(fakeReq({ query: { clienteSlug: "cli-1" }, body: { clienteSlug: "cli-1" } }));
  ok("mesmo cliente nas duas fontes → passa", r.passou && r.req.clienteAutorizado?.id === 1);

  r = await rodar(fakeReq({ body: { clienteSlug: "cli-1" } }));
  ok("só body, da carteira → passa", r.passou && r.req.clienteAutorizado?.slug === "cli-1");

  r = await rodar(fakeReq({ query: { clienteSlug: "cli-1" } }));
  ok("só query, da carteira → passa", r.passou);

  r = await rodar(fakeReq({ body: { clienteSlug: "cli-2" } }));
  ok("só body, de fora → 403", !r.passou && r.res.statusCode === 403);

  r = await rodar(fakeReq({ query: { clienteSlug: "cli-1" }, body: { clienteSlug: "nao-existe" } }));
  ok("body inexistente → 404", !r.passou && r.res.statusCode === 404);

  r = await rodar(fakeReq());
  ok("nada informado → pass-through", r.passou && !r.req.clienteAutorizado);

  console.log(`\n${checks} checks ok`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
