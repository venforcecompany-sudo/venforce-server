// server/tests/financeiroComparativoRotas.test.js
// Rota GET /financeiro/:cliente/comparativo: portões (401/403/403 conta),
// validações (400 conta/período/meses=5; 422 tiktok), 500 sem vazar err.message,
// e nenhum SQL executado com DDL/escrita.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste_de_assinatura_com_tamanho_suficiente_32";

const assert = require("assert");
const jwt = require("jsonwebtoken");
const pool = require("../config/database");
const { getJwtSecret } = require("../config/jwtSecret");
const router = require("../routes/financeiroComparativoRoutes");
const controller = require("../controllers/financeiroComparativoController");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `FALHOU: ${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

const USUARIO_INTERNO = { id: 1, nome: "Membro", role: "membro", ativo: true };
const CLIENTES = {
  "cli-3": { id: 3, slug: "cli-3", nome: "Cliente 3", ativo: true },
  "cli-7": { id: 7, slug: "cli-7", nome: "Cliente 7", ativo: true },
};
const CONTAS = {
  48: { id: 48, cliente_id: 3, nome: "Conta ML", marketplace: "meli", ativo: true, slug: "conta-ml", is_primary: true },
  60: { id: 60, cliente_id: 3, nome: "Conta TikTok", marketplace: "tiktok", ativo: true, slug: "conta-tt", is_primary: false },
  99: { id: 99, cliente_id: 7, nome: "Conta de outro cliente", marketplace: "meli", ativo: true, slug: "conta-outro", is_primary: true },
};

const sqlExecutado = [];
let forcarErroCliente = false;

function normalizarParametrosSql(q, params) {
  return params || [];
}

pool.query = async (sql, params = []) => {
  const q = String(sql).replace(/\s+/g, " ").trim();
  sqlExecutado.push(q);

  if (q.startsWith("SELECT * FROM users WHERE id = $1")) {
    return { rows: Number(params[0]) === USUARIO_INTERNO.id ? [{ ...USUARIO_INTERNO }] : [] };
  }
  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) {
    const c = CLIENTES[String(params[0])];
    return { rows: c ? [{ ...c }] : [] };
  }
  if (q.includes("authz:RESOLVE_CLIENTE_ID")) {
    const c = Object.values(CLIENTES).find((x) => x.id === Number(params[0]));
    return { rows: c ? [{ ...c }] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) {
    const [userId, clienteId] = normalizarParametrosSql(q, params);
    return { rows: Number(userId) === 1 && Number(clienteId) === 3 ? [{ "?column?": 1 }] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_ENFORCEMENT_OFF")) {
    const c = Object.values(CLIENTES).find((x) => x.id === Number(params[0]));
    return { rows: c ? [{ "?column?": 1 }] : [] };
  }
  if (q.startsWith("SELECT id, nome, slug, ativo FROM clientes WHERE slug = $1")) {
    if (forcarErroCliente) throw new Error("DETALHE_INTERNO_SECRETO_DO_BANCO");
    const c = CLIENTES[String(params[0])];
    return { rows: c ? [{ id: c.id, nome: c.nome, slug: c.slug, ativo: c.ativo }] : [] };
  }
  if (q.startsWith("SELECT id, nome, slug, ativo FROM clientes WHERE id = $1")) {
    const c = Object.values(CLIENTES).find((x) => x.id === Number(params[0]));
    return { rows: c ? [{ id: c.id, nome: c.nome, slug: c.slug, ativo: c.ativo }] : [] };
  }
  if (q.startsWith("SELECT * FROM cliente_contas WHERE id = $1")) {
    const c = CONTAS[Number(params[0])];
    return { rows: c ? [{ ...c }] : [] };
  }
  if (q.includes("token_publico IS NOT NULL AS teve_link")) {
    return { rows: [] };
  }
  return { rows: [] };
};

const camadaRota = router.stack.find(
  (l) => l.route && l.route.path === "/:cliente/comparativo" && l.route.methods.get
);

function executarHttp({ cliente, query = {}, token } = {}) {
  const camadas = camadaRota.route.stack.map((l) => l.handle);
  return new Promise((resolve) => {
    const req = {
      method: "GET",
      path: `/financeiro/${cliente}/comparativo`,
      params: { cliente },
      query,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    };
    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; resolve({ req, res: this }); return this; },
    };
    function despachar(indice) {
      if (indice >= camadas.length) return resolve({ req, res });
      let avancou = false;
      const next = () => {
        if (avancou) return;
        avancou = true;
        despachar(indice + 1);
      };
      try {
        const retorno = camadas[indice](req, res, next);
        if (retorno && typeof retorno.catch === "function") retorno.catch(() => resolve({ req, res }));
      } catch (_) {
        resolve({ req, res });
      }
    }
    despachar(0);
  });
}

const tokenValido = () => jwt.sign({ id: USUARIO_INTERNO.id }, getJwtSecret());

(async function main() {
  // Estrutura da rota: uma única rota, com os 3 portões + controller.
  ok("rota GET /:cliente/comparativo registrada", !!camadaRota);
  eq("só existe a rota do GET", router.stack.filter((l) => l.route).length, 1);
  const pilha = camadaRota.route.stack.map((l) => l.handle);
  eq("ordem dos handlers", pilha.length, 4);
  ok("authMiddleware primeiro", pilha[0] === authMiddleware);
  ok("requireAutomacoesAccess depois", pilha[1] === requireAutomacoesAccess);
  ok("carteiraClienteGuard depois do role", pilha[2].name === "carteiraClienteGuard");
  ok("controller.comparativo por último", pilha[3] === controller.comparativo);

  // 401 sem token (nem consulta o banco).
  {
    const antes = sqlExecutado.length;
    const { res } = await executarHttp({ cliente: "cli-3", query: { conta: "48", periodo: "2026-01" } });
    ok("401 sem token", res.statusCode === 401 && res.body.ok === false);
    ok("401 sem token não executa SQL", sqlExecutado.length === antes);
  }
  // Token inválido → 401.
  {
    const { res } = await executarHttp({ cliente: "cli-3", query: { conta: "48", periodo: "2026-01" }, token: "lixo" });
    ok("401 token inválido", res.statusCode === 401);
  }

  const token = tokenValido();

  // 403 fora da carteira (cliente cli-7 não é da carteira do membro 1).
  {
    const { res } = await executarHttp({ cliente: "cli-7", query: { conta: "99", periodo: "2026-01" }, token });
    ok("403 fora da carteira", res.statusCode === 403 && res.body.code === "CLIENTE_FORA_DA_CARTEIRA");
  }

  // 200 no caminho feliz (sem fechamentos salvos na janela).
  {
    const { res } = await executarHttp({ cliente: "cli-3", query: { conta: "48", periodo: "2026-01" }, token });
    ok("200 com conta da carteira", res.statusCode === 200 && res.body.ok === true);
    eq("contexto do cliente/conta", [res.body.contexto.clienteSlug, res.body.contexto.clienteContaId, res.body.contexto.marketplace, res.body.contexto.periodo, res.body.contexto.meses], ["cli-3", 48, "meli", "2026-01", 6]);
    ok("meses da janela com sem_fechamento", Array.isArray(res.body.meses) && res.body.meses.length === 6 && res.body.meses.every((m) => m.situacao === "sem_fechamento"));
    ok("retrato presente no GET", res.body.retrato && res.body.retrato.versao === 1 && res.body.retrato.ate === "2026-01");
    ok("texto e avisos presentes", typeof res.body.texto === "string" && Array.isArray(res.body.avisos));
  }

  // 403 conta de outro cliente (conta 99 é do cliente 7; requisição é do cliente 3).
  {
    const { res } = await executarHttp({ cliente: "cli-3", query: { conta: "99", periodo: "2026-01" }, token });
    ok("403 conta de outro cliente", res.statusCode === 403 && res.body.ok === false && res.body.erro === "Esta conta não pertence ao cliente informado.");
  }

  // 400 sem conta / sem período / meses=5.
  {
    const { res } = await executarHttp({ cliente: "cli-3", query: { periodo: "2026-01" }, token });
    ok("400 sem conta", res.statusCode === 400 && res.body.ok === false && /conta é obrigatória/i.test(res.body.erro));
  }
  {
    const { res } = await executarHttp({ cliente: "cli-3", query: { conta: "48" }, token });
    ok("400 sem período", res.statusCode === 400 && res.body.ok === false && /período|periodo/i.test(res.body.erro));
  }
  {
    const { res } = await executarHttp({ cliente: "cli-3", query: { conta: "48", periodo: "2026-01", meses: "5" }, token });
    ok("400 meses=5", res.statusCode === 400 && res.body.code === "MESES_INVALIDO");
  }

  // 422 tiktok.
  {
    const { res } = await executarHttp({ cliente: "cli-3", query: { conta: "60", periodo: "2026-01" }, token });
    ok("422 conta tiktok", res.statusCode === 422 && res.body.code === "MARKETPLACE_NAO_SUPORTADO");
  }

  // 500 sem vazar err.message.
  {
    forcarErroCliente = true;
    const originalError = console.error;
    let logado = "";
    console.error = (...args) => { logado += args.join(" "); };
    const { res } = await executarHttp({ cliente: "cli-3", query: { conta: "48", periodo: "2026-01" }, token });
    console.error = originalError;
    forcarErroCliente = false;
    ok("500 status e mensagem genérica", res.statusCode === 500 && res.body.ok === false && res.body.erro === "Erro interno do servidor");
    ok("500 não vaza err.message", !JSON.stringify(res.body).includes("DETALHE_INTERNO_SECRETO_DO_BANCO"));
    ok("500 não devolve code", !("code" in res.body));
    ok("500 loga o detalhe só no servidor", logado.includes("DETALHE_INTERNO_SECRETO_DO_BANCO"));
  }

  // Nenhum SQL executado contém DDL/escrita.
  ok("executou SQL de verdade (leitura)", sqlExecutado.length > 0);
  ok("nenhum SQL executado contém CREATE/ALTER/INSERT/UPDATE/DELETE", sqlExecutado.every((sql) => !/\b(CREATE|ALTER|INSERT|UPDATE|DELETE)\b/i.test(sql)));

  console.log(`\nfinanceiroComparativoRotas.test.js: ${checks} verificações passaram.`);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
