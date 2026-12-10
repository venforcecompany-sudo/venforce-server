// Autorização unificada Shopee contra PostgreSQL REAL (persistência,
// concorrência, rollback, replay, restart). Fora do `npm test`: precisa de um
// PostgreSQL local descartável.
//
//   SHOPEE_JORNADA_TEST_DATABASE_URL=postgres://vf@127.0.0.1:57671/vf_shopee_jornada_test_1 \
//   DATABASE_URL=postgres://127.0.0.1:1/nunca node tests/shopeeAutorizacaoJornada.postgres.cjs
//
// Cria e apaga o próprio database. Só aceita host local e nome vf_shopee_jornada_test_*.
// A Shopee é FALSA (troca de code em memória). Nenhuma chamada externa.
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const url = process.env.SHOPEE_JORNADA_TEST_DATABASE_URL;
if (!url) {
  console.error("Defina SHOPEE_JORNADA_TEST_DATABASE_URL (PostgreSQL local descartável).");
  process.exit(2);
}
const parsed = new URL(url);
if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) || !/^\/vf_shopee_jornada_test_[a-z0-9_]+$/.test(parsed.pathname)) {
  console.error("LOCAL_ISOLATED_DATABASE_REQUIRED");
  process.exit(2);
}
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://127.0.0.1:1/nunca";

const realGrants = require("../services/shopee/shopeeGrantService");
const { decifrar } = require("../services/shopee/shopeeTokenCrypto");
const { ShopeeAuthError, CODES } = require("../services/shopee/shopeeTestAuth");
const { readLiveConfig } = require("../services/shopee/shopeeLiveConfig");
const { readTestConfig } = require("../services/shopee/shopeeTestConfig");
const { createStateStore } = require("../services/shopee/shopeeOAuthState");
const { createShopeeController } = require("../controllers/shopeeController");
const { createShopeeJornadaController, createRateLimiter } = require("../controllers/shopeeJornadaController");
const J = require("../services/shopee/shopeeAutorizacaoJornada");

const MIGS = ["20261029_shopee_grants.sql", "20261106_shopee_grants_refresh.sql", "20261210_shopee_autorizacao_jornadas.sql"]
  .map((f) => fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", f), "utf8"));
const CIFRA_HEX = crypto.randomBytes(32).toString("hex");
const KEYS = { marketing: "fake-key-mkt-jornada-111", erp: "fake-key-erp-jornada-222", produto: "fake-key-prd-jornada-333" };
const ENV_BASE = {
  SHOPEE_LIVE_MARKETING_PARTNER_ID: "2000001",
  SHOPEE_LIVE_MARKETING_PARTNER_KEY: KEYS.marketing,
  SHOPEE_LIVE_ERP_PARTNER_ID: "2000002",
  SHOPEE_LIVE_ERP_PARTNER_KEY: KEYS.erp,
  SHOPEE_LIVE_PRODUTO_PARTNER_ID: "2000003",
  SHOPEE_LIVE_PRODUTO_PARTNER_KEY: KEYS.produto,
  SHOPEE_LIVE_REDIRECT_URL: "https://api.example.com/shopee/callback",
  SHOPEE_LIVE_API_ORIGIN: "https://partner.shopeemobile.com",
  SHOPEE_TOKEN_ENCRYPTION_KEY: CIFRA_HEX,
  SHOPEE_LIVE_TRANSPORT: "gateway",
  SHOPEE_GATEWAY_URL: "https://gw.example.com",
  SHOPEE_GATEWAY_SECRET: "segredo-de-gateway-falso-jornada-0123456789abcdef",
  SHOPEE_JORNADA_ENABLED: "true",
  SHOPEE_TEST_MARKETING_PARTNER_ID: "1000001",
  SHOPEE_TEST_MARKETING_PARTNER_KEY: "fake-test-key-jornada-999",
  SHOPEE_TEST_REDIRECT_URL: "https://api.example.com/shopee/callback",
};
let ENV = { ...ENV_BASE };
const readLive = (app) => readLiveConfig(app, ENV);
const noop = async () => {};

// ── Shopee falsa: cada code vale uma vez e devolve tokens novos ──
const shopee = {
  trocas: [],
  falharProxima: null,
  segredos: [],
  async exchange(config, { code, shopId }) {
    shopee.trocas.push({ app: config.app, code, shopId });
    if (shopee.falharProxima) {
      shopee.falharProxima = null;
      throw new ShopeeAuthError(CODES.UPSTREAM_4XX, "recusado", { upstreamStatus: 403, shopeeError: "error_auth", shopeeRequestId: "rq-falha" });
    }
    const t = { accessToken: `AT-${config.app}-${shopId}-${crypto.randomBytes(6).toString("hex")}`, refreshToken: `RT-${config.app}-${shopId}-${crypto.randomBytes(6).toString("hex")}`, expireIn: 14400, shopeeRequestId: `rq-${shopId}` };
    shopee.segredos.push(t.accessToken, t.refreshToken, code);
    return t;
  },
};

const logs = [];
const logger = { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) };

function mkRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    status(c) { this.statusCode = c; return this; },
    set(h) { Object.assign(this.headers, h); return this; },
    type() { return this; },
    send(b) { this.body = b; return this; },
    json(b) { this.body = b; return this; },
  };
}
async function chamar(handler, { body = {}, query = {}, user = { id: 7 }, headers = {} } = {}) {
  const res = mkRes();
  await handler({ body, query, user, headers, ip: "127.0.0.1", socket: {} }, res);
  return res;
}
const stateDaUrl = (u) => new URL(new URL(u).searchParams.get("redirect")).searchParams.get("state");
const partnerDaUrl = (u) => new URL(u).searchParams.get("partner_id");
const appDaUrl = (u) => ({ 2000001: "marketing", 2000002: "erp", 2000003: "produto" })[partnerDaUrl(u)];
const botaoDe = (html) => {
  const m = /class="btn" href="([^"]+)"/.exec(String(html || ""));
  return m ? m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'") : null;
};
const tokenDoLink = (link) => /#t=([A-Za-z0-9_-]{43})$/.exec(link)[1];

(async () => {
  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
  const dbName = parsed.pathname.slice(1);
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  const pool = new Pool({ connectionString: url, max: 10 });
  const opts = { db: pool, ensureSchema: noop };
  // grantService real, apontado para o banco de teste.
  const grants = {
    ...realGrants,
    validarContaShopee: (id) => realGrants.validarContaShopee(id, pool),
    salvarGrantLive: (a) => (grants.falharSalvar ? Promise.reject(new realGrants.ShopeeGrantError("GRANT_NAO_PERSISTIDO", "x", 500)) : realGrants.salvarGrantLive(a, opts)),
    // `leituraVelhaDe`: simula a checagem prévia lendo um estado antigo (corrida).
    statusGrantsLive: (a) => (a && grants.leituraVelhaDe && Number(a.clienteContaId) === grants.leituraVelhaDe
      ? Promise.resolve([]) : realGrants.statusGrantsLive(a, opts)),
    leituraVelhaDe: null,
    listarContasShopee: (a) => realGrants.listarContasShopee(a, opts),
    falharSalvar: false,
  };
  let memoria = createStateStore();
  let repo;
  let jctl;
  let main;
  function subir() {
    // "Processo novo": memória zerada, repositório e controllers novos (mesmo PG).
    memoria = createStateStore();
    repo = J.createJornadaRepository({ db: pool, ensureSchema: noop });
    jctl = createShopeeJornadaController({ repo, grants, readLive, exchange: shopee.exchange, env: ENV, logger });
    main = createShopeeController({
      stateStore: memoria, readLive, readConfig: (app) => readTestConfig(app, ENV), grants, exchange: shopee.exchange, logger,
      jornadaCallback: (req, res, ctx) => jctl.callbackJornada(req, res, ctx),
    });
  }
  subir();

  async function gerar(contaId, extra = {}) {
    return chamar(jctl.gerarAdminController, { body: { clienteContaId: contaId, ...extra } });
  }
  async function estado(token) { return chamar(jctl.estadoPublicoController, { body: { token } }); }
  async function continuar(token, confirmarLoja = false) { return chamar(jctl.continuarPublicoController, { body: { token, confirmarLoja } }); }
  async function callback(shopeeUrl, { shopId, semCode = false, codeFixo = null } = {}) {
    const state = stateDaUrl(shopeeUrl);
    const query = { state };
    if (!semCode) query.code = codeFixo || `code-${crypto.randomBytes(5).toString("hex")}`;
    if (shopId !== undefined) query.shop_id = String(shopId);
    const res = await chamar(main.callbackShopeeController, { query, user: undefined });
    return { res, query };
  }
  async function grantDe(contaId, app) {
    return (await pool.query("SELECT * FROM shopee_grants WHERE cliente_conta_id = $1 AND app = $2", [contaId, app])).rows[0] || null;
  }
  async function inserirGrant(contaId, app, shopId, extra = "") {
    await pool.query(
      `INSERT INTO shopee_grants (cliente_conta_id, ambiente, app, shop_id, access_token_enc, refresh_token_enc, access_token_expires_at, authorized_at ${extra ? ", " + extra.split("=")[0] : ""})
       VALUES ($1, 'live', $2, $3, 'enc-a', 'enc-r', NOW() + INTERVAL '3 hours', NOW() ${extra ? ", " + extra.split("=")[1] : ""})`,
      [contaId, app, shopId]
    );
  }

  try {
    await pool.query(`
      CREATE TABLE clientes (id SERIAL PRIMARY KEY, nome TEXT NOT NULL, ativo BOOLEAN NOT NULL DEFAULT true);
      CREATE TABLE cliente_contas (
        id SERIAL PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
        marketplace TEXT NOT NULL, nome TEXT NOT NULL, external_account_id TEXT,
        ativo BOOLEAN NOT NULL DEFAULT true, updated_at TIMESTAMP DEFAULT NOW());
      INSERT INTO clientes (id, nome) SELECT g, 'Cliente ' || g FROM generate_series(1, 20) g;
      INSERT INTO cliente_contas (id, cliente_id, marketplace, nome, external_account_id) VALUES
        (101, 1, 'shopee', 'Loja Sem Grant', NULL),
        (102, 2, 'shopee', 'Loja Mkt', '5002'),
        (103, 3, 'shopee', 'Loja Duas', '5003'),
        (104, 4, 'shopee', 'Loja Completa', '5004'),
        (105, 5, 'shopee', 'Loja Sem Product', '5005'),
        (106, 6, 'shopee', 'Loja Renovavel', '5006'),
        (107, 7, 'shopee', 'Loja Reautorizar', '5007'),
        (108, 8, 'shopee', 'Loja Cancela', '5008'),
        (109, 9, 'shopee', 'Loja Revogada', '5009'),
        (110, 10, 'shopee', 'Loja Replay', '5010'),
        (111, 11, 'shopee', 'Loja Divergente', '5011'),
        (112, 12, 'shopee', 'Loja Nova', NULL),
        (113, 13, 'shopee', 'Loja Falha Troca', '5013'),
        (114, 14, 'shopee', 'Loja Falha Grava', NULL),
        (115, 15, 'shopee', 'Loja Restart', '5015'),
        (116, 16, 'shopee', 'Loja Concorrente', '5016'),
        (117, 17, 'shopee', 'Loja Individual', NULL),
        (118, 18, 'shopee', 'Loja Inativa', '5018'),
        (119, 19, 'meli', 'Conta ML', NULL),
        (120, 20, 'shopee', 'Loja Nova Dois', NULL),
        (121, 20, 'shopee', 'Loja Corrida', '5021'),
        (122, 20, 'shopee', 'Loja Paralela', NULL),
        (123, 20, 'shopee', 'Loja Flag', '5023');
      UPDATE cliente_contas SET ativo = false WHERE id = 118;
    `);
    for (const m of MIGS) await pool.query(m);
    await pool.query(MIGS[2]); // idempotente
    console.log("  ✓ migration nova aditiva e idempotente (2x) sobre shopee_grants existente");

    // CHECKs do banco: só LIVE, só apps conhecidos, hash hex.
    await assert.rejects(pool.query(`INSERT INTO shopee_autorizacao_jornadas (token_hash, cliente_conta_id, ambiente, apps, expira_em)
      VALUES (repeat('a', 64), 101, 'test', ARRAY['erp'], NOW())`), (e) => e.code === "23514");
    await assert.rejects(pool.query(`INSERT INTO shopee_autorizacao_jornadas (token_hash, cliente_conta_id, ambiente, apps, expira_em)
      VALUES (repeat('a', 64), 101, 'live', ARRAY['ads'], NOW())`), (e) => e.code === "23514");
    console.log("  ✓ #18 banco recusa jornada TEST e app desconhecido (CHECK)");

    // ── #1 conta sem grant, sem loja vinculada: 0/3 → ERP → Marketing → Product → 3/3 ──
    {
      const g = await gerar(101);
      assert.strictEqual(g.statusCode, 200, JSON.stringify(g.body));
      assert.ok(g.body.link.startsWith("https://api.example.com/shopee/conectar#t="));
      assert.strictEqual(g.body.conectados, 0);
      assert.strictEqual(g.body.total, 3);
      const token = tokenDoLink(g.body.link);
      const linha = (await pool.query("SELECT * FROM shopee_autorizacao_jornadas WHERE id = $1", [g.body.jornada.id])).rows[0];
      assert.strictEqual(linha.token_hash, J.hashSegredo(token), "só o hash é gravado");
      assert.ok(!JSON.stringify(linha).includes(token), "token cru nunca no banco");
      const horas = (new Date(linha.expira_em) - new Date(linha.criado_em)) / 3600000;
      assert.ok(Math.abs(horas - 72) < 0.01, "validade padrão 72h");

      const e0 = await estado(token);
      assert.strictEqual(e0.statusCode, 200);
      assert.strictEqual(e0.body.conectados, 0);
      assert.strictEqual(e0.body.proximo.rotulo, "ERP", "ERP primeiro");
      assert.strictEqual(e0.body.exigeConfirmacaoLoja, true);
      assert.ok(!("clienteContaId" in e0.body) && !JSON.stringify(e0.body).includes("5001"), "público sem ids internos");

      const semConf = await continuar(token, false);
      assert.strictEqual(semConf.statusCode, 409);
      assert.strictEqual(semConf.body.code, "CONFIRMACAO_LOJA");
      const c1 = await continuar(token, true);
      assert.strictEqual(c1.statusCode, 200, JSON.stringify(c1.body));
      assert.strictEqual(appDaUrl(c1.body.url), "erp");

      const r1 = await callback(c1.body.url, { shopId: 5001 });
      assert.strictEqual(r1.res.statusCode, 200, r1.res.body);
      assert.ok(await grantDe(101, "erp"), "grant ERP salvo");
      assert.strictEqual((await pool.query("SELECT external_account_id FROM cliente_contas WHERE id = 101")).rows[0].external_account_id, "5001");
      const prox1 = botaoDe(r1.res.body);
      assert.ok(prox1, "callback oferece a próxima etapa");
      assert.strictEqual(appDaUrl(prox1), "marketing");
      assert.ok(String(r1.res.headers["Content-Security-Policy"]).includes("frame-ancestors 'none'"));

      const r2 = await callback(prox1, { shopId: 5001 });
      assert.strictEqual(r2.res.statusCode, 200);
      const prox2 = botaoDe(r2.res.body);
      assert.strictEqual(appDaUrl(prox2), "produto");
      const r3 = await callback(prox2, { shopId: 5001 });
      assert.strictEqual(r3.res.statusCode, 200);
      assert.ok(r3.res.body.includes("Tudo certo"), "tela de sucesso");
      assert.strictEqual(botaoDe(r3.res.body), null);
      const g3 = await grantDe(101, "produto");
      assert.strictEqual(decifrar(g3.refresh_token_enc, { ambiente: "live", app: "produto", shopId: 5001, tipo: "refresh" }, readLive("produto").chaveCifra).startsWith("RT-produto-5001"), true);
      assert.strictEqual((await pool.query("SELECT status FROM shopee_autorizacao_jornadas WHERE id = $1", [g.body.jornada.id])).rows[0].status, "concluida");
      const depois = await continuar(token, true);
      assert.strictEqual(depois.statusCode, 409, "link concluído não reautoriza");
      assert.strictEqual(depois.body.code, "LINK_CONCLUIDO");
      const eFim = await estado(token);
      assert.strictEqual(eFim.body.completo, true);
      assert.strictEqual(eFim.body.proximo, null);
      console.log("  ✓ #1 sem grant: confirmação da loja, ERP → Marketing → Product, sucesso, link concluído não reautoriza");
    }

    // ── #2 só Marketing; #3 dois apps ──
    {
      await inserirGrant(102, "marketing", 5002);
      const g = await gerar(102);
      assert.strictEqual(g.body.conectados, 1);
      const e = await estado(tokenDoLink(g.body.link));
      assert.strictEqual(e.body.proximo.rotulo, "ERP");
      assert.strictEqual(e.body.exigeConfirmacaoLoja, false, "loja já vinculada dispensa confirmação");
      assert.strictEqual(e.body.apps.find((a) => a.rotulo === "Marketing").estado, "conectado");
      // ERP fica válido por OUTRO caminho entre emitir a etapa e o callback:
      // o callback não troca o code nem sobrescreve o grant válido.
      const cErp = await continuar(tokenDoLink(g.body.link));
      assert.strictEqual(appDaUrl(cErp.body.url), "erp");
      await inserirGrant(102, "erp", 5002);
      const antesErp = await grantDe(102, "erp");
      const trocas = shopee.trocas.length;
      const rErp = await callback(cErp.body.url, { shopId: 5002 });
      assert.strictEqual(rErp.res.statusCode, 200);
      assert.ok(rErp.res.body.includes("já estava conectado"));
      assert.strictEqual(shopee.trocas.length, trocas, "grant válido: code nem é trocado");
      assert.strictEqual((await grantDe(102, "erp")).refresh_token_enc, antesErp.refresh_token_enc, "grant válido intacto");
      await pool.query("DELETE FROM shopee_grants WHERE cliente_conta_id = 102 AND app = 'erp'");

      await inserirGrant(103, "marketing", 5003);
      await inserirGrant(103, "erp", 5003);
      const g3 = await gerar(103);
      assert.strictEqual(g3.body.conectados, 2);
      const c = await continuar(tokenDoLink(g3.body.link));
      assert.strictEqual(appDaUrl(c.body.url), "produto", "só o pendente é pedido");
      console.log("  ✓ #2 Marketing autorizado → 1/3, próximo ERP; #3 dois apps → 2/3, só Product");
    }

    // ── #4 totalmente integrada ──
    {
      for (const a of ["marketing", "erp", "produto"]) await inserirGrant(104, a, 5004);
      const g = await gerar(104);
      assert.strictEqual(g.statusCode, 409);
      assert.strictEqual(g.body.code, "JA_INTEGRADA");
      assert.strictEqual(g.body.conectados, 3);
      console.log("  ✓ #4 conta 3/3: não gera link (JA_INTEGRADA)");
    }

    // ── #5 Product sem configuração LIVE ──
    {
      ENV = { ...ENV_BASE, SHOPEE_LIVE_PRODUTO_PARTNER_ID: "", SHOPEE_LIVE_PRODUTO_PARTNER_KEY: "" };
      subir();
      const g = await gerar(105);
      assert.strictEqual(g.statusCode, 200);
      const token = tokenDoLink(g.body.link);
      const c1 = await continuar(token);
      assert.strictEqual(appDaUrl(c1.body.url), "erp");
      const r1 = await callback(c1.body.url, { shopId: 5005 });
      const r2 = await callback(botaoDe(r1.res.body), { shopId: 5005 });
      assert.strictEqual(r2.res.statusCode, 200);
      assert.strictEqual(botaoDe(r2.res.body), null, "sem próxima etapa disponível");
      assert.ok(!r2.res.body.includes("Tudo certo"), "não declara integração completa");
      assert.ok(r2.res.body.includes("ainda não estão disponíveis"));
      const e = await estado(token);
      assert.strictEqual(e.body.completo, false);
      assert.strictEqual(e.body.conectados, 2);
      assert.strictEqual(e.body.apps.find((a) => a.rotulo === "Product").estado, "indisponivel");
      assert.strictEqual(e.body.proximo, null);
      const c3 = await continuar(token);
      assert.strictEqual(c3.body.code, "SEM_ETAPA_DISPONIVEL");
      assert.strictEqual((await pool.query("SELECT status FROM shopee_autorizacao_jornadas WHERE id = $1", [g.body.jornada.id])).rows[0].status, "ativa");
      ENV = { ...ENV_BASE };
      subir();
      const c4 = await continuar(token);
      assert.strictEqual(appDaUrl(c4.body.url), "produto", "Product liberado depois: o mesmo link segue");
      console.log("  ✓ #5 Product sem config: indisponível, demais autorizam, não declara completo; liberado depois, o link segue");
    }

    // ── #6 renovável; #7 reautorização ──
    {
      await inserirGrant(106, "erp", 5006);
      await pool.query("UPDATE shopee_grants SET access_token_expires_at = NOW() - INTERVAL '2 hours' WHERE cliente_conta_id = 106");
      const s6 = await chamar(jctl.statusAdminController, { query: { clienteContaId: "106" } });
      assert.strictEqual(s6.body.apps.find((a) => a.app === "erp").estado, "renovavel");
      assert.strictEqual(s6.body.conectados, 1, "renovável conta como conectado");
      const g6 = await gerar(106);
      const c6 = await continuar(tokenDoLink(g6.body.link));
      assert.notStrictEqual(appDaUrl(c6.body.url), "erp", "ERP renovável não é pedido de novo");

      await inserirGrant(107, "erp", 5007);
      await pool.query("UPDATE shopee_grants SET last_refresh_error = 'SHOPEE_UPSTREAM_REJEITOU:error_auth', last_refresh_attempt_at = NOW() WHERE cliente_conta_id = 107");
      await inserirGrant(107, "marketing", 5007);
      await pool.query("UPDATE shopee_grants SET authorized_at = NOW() - INTERVAL '40 days' WHERE cliente_conta_id = 107 AND app = 'marketing'");
      const s7 = await chamar(jctl.statusAdminController, { query: { clienteContaId: "107" } });
      assert.strictEqual(s7.body.apps.find((a) => a.app === "erp").estado, "reautorizar");
      assert.strictEqual(s7.body.apps.find((a) => a.app === "marketing").estado, "reautorizar", "refresh_token > 30 dias");
      const g7 = await gerar(107);
      const c7 = await continuar(tokenDoLink(g7.body.link));
      assert.strictEqual(appDaUrl(c7.body.url), "erp");
      const antes = await grantDe(107, "erp");
      const r7 = await callback(c7.body.url, { shopId: 5007 });
      assert.strictEqual(r7.res.statusCode, 200);
      const depois = await grantDe(107, "erp");
      assert.notStrictEqual(depois.refresh_token_enc, antes.refresh_token_enc, "grant que exigia reautorização foi substituído");
      assert.strictEqual(depois.last_refresh_error, null);
      console.log("  ✓ #6 access vencido + refresh válido = renovável (não pede de novo); #7 error_auth / refresh > 30d = reautorizar e substitui");
    }

    // ── #8 cancela a 2ª autorização e retoma depois ──
    {
      const g = await gerar(108);
      const token = tokenDoLink(g.body.link);
      const c1 = await continuar(token);
      const r1 = await callback(c1.body.url, { shopId: 5008 });
      const segunda = botaoDe(r1.res.body);
      const trocasAntes = shopee.trocas.length;
      const cancel = await callback(segunda, { shopId: undefined, semCode: true });
      assert.strictEqual(cancel.res.statusCode, 200);
      assert.ok(cancel.res.body.includes("não foi concluída"));
      assert.ok(!cancel.res.body.includes("Tudo certo"));
      assert.strictEqual(shopee.trocas.length, trocasAntes, "cancelamento não troca code");
      assert.ok(await grantDe(108, "erp"), "ERP concluído preservado");
      assert.strictEqual(await grantDe(108, "marketing"), null);
      // Retomada depois (navegador fechado): abre o link de novo.
      const e = await estado(token);
      assert.strictEqual(e.body.conectados, 1);
      const c2 = await continuar(token);
      assert.strictEqual(appDaUrl(c2.body.url), "marketing");
      const r2 = await callback(c2.body.url, { shopId: 5008 });
      assert.strictEqual(r2.res.statusCode, 200);
      assert.ok(await grantDe(108, "marketing"));
      console.log("  ✓ #8 cancelou a 2ª: ERP preservado, sem troca de code; retomada pelo mesmo link conclui Marketing");
    }

    // ── #9 link revogado / expirado ──
    {
      const g = await gerar(109);
      const token = tokenDoLink(g.body.link);
      const c = await continuar(token);
      const rv = await chamar(jctl.revogarAdminController, { body: { clienteContaId: 109 } });
      assert.strictEqual(rv.body.revogadas, 1);
      const e = await estado(token);
      assert.strictEqual(e.statusCode, 410);
      assert.strictEqual(e.body.code, "LINK_REVOGADO");
      const trocas = shopee.trocas.length;
      const r = await callback(c.body.url, { shopId: 5009 });
      assert.strictEqual(r.res.statusCode, 400, "state da jornada revogada foi invalidado");
      assert.strictEqual(shopee.trocas.length, trocas);
      assert.strictEqual(await grantDe(109, "erp"), null);

      const g2 = await gerar(109);
      const t2 = tokenDoLink(g2.body.link);
      const c2 = await continuar(t2);
      await pool.query("UPDATE shopee_autorizacao_jornadas SET expira_em = NOW() - INTERVAL '1 minute' WHERE id = $1", [g2.body.jornada.id]);
      const e2 = await estado(t2);
      assert.strictEqual(e2.body.code, "LINK_EXPIRADO");
      assert.strictEqual((await continuar(t2)).body.code, "LINK_EXPIRADO");
      const r2 = await callback(c2.body.url, { shopId: 5009 });
      assert.strictEqual(r2.res.statusCode, 410, "link expirou com o lojista na Shopee: nada é salvo");
      assert.strictEqual(shopee.trocas.length, trocas);
      assert.strictEqual(await grantDe(109, "erp"), null);
      const inv = await estado("A".repeat(43));
      assert.strictEqual(inv.body.code, "LINK_INVALIDO");
      console.log("  ✓ #9 revogado/expirado: 410 no link, callback em andamento não troca code nem salva");
    }

    // ── #10 replay do callback ──
    {
      const g = await gerar(110);
      const c = await continuar(tokenDoLink(g.body.link));
      const r1 = await callback(c.body.url, { shopId: 5010, codeFixo: "code-replay-1" });
      assert.strictEqual(r1.res.statusCode, 200);
      const trocas = shopee.trocas.length;
      const grant1 = await grantDe(110, "erp");
      const r2 = await chamar(main.callbackShopeeController, { query: r1.query, user: undefined });
      assert.strictEqual(r2.statusCode, 400);
      assert.ok(r2.body.includes("já foi processada"));
      assert.strictEqual(shopee.trocas.length, trocas, "replay não troca code");
      assert.strictEqual((await grantDe(110, "erp")).refresh_token_enc, grant1.refresh_token_enc, "replay não regrava");
      // Callbacks simultâneos com o mesmo state: só um consome.
      const c2 = await continuar(tokenDoLink(g.body.link));
      const st = stateDaUrl(c2.body.url);
      const [a, b] = await Promise.all([repo.consumirState(st), repo.consumirState(st)]);
      assert.strictEqual([a, b].filter((x) => x && x.ok).length, 1, "consumo atômico");
      console.log("  ✓ #10 replay: 2º callback recusado sem troca/gravação; consumo simultâneo = 1 vencedor");
    }

    // ── #11 shop_id incorreto ──
    {
      const g = await gerar(111);
      const c = await continuar(tokenDoLink(g.body.link));
      const trocas = shopee.trocas.length;
      const r = await callback(c.body.url, { shopId: 9999 });
      assert.strictEqual(r.res.statusCode, 409);
      assert.ok(r.res.body.includes("não é a desta integração"));
      assert.strictEqual(shopee.trocas.length, trocas, "loja divergente não troca code");
      assert.strictEqual(await grantDe(111, "erp"), null);
      const retry = botaoDe(r.res.body);
      assert.ok(retry, "pode tentar de novo com a loja certa");
      const ok = await callback(retry, { shopId: 5011 });
      assert.strictEqual(ok.res.statusCode, 200);
      // Admin declara loja divergente da vinculada.
      const bad = await gerar(111, { shopIdEsperado: "1234" });
      assert.strictEqual(bad.body.code, "SHOPEE_ACCOUNT_MISMATCH");
      console.log("  ✓ #11 shop_id divergente: recusado antes da troca; retry com a loja certa conclui");
    }

    // ── #12 loja de outra Conta ──
    {
      const bad = await gerar(112, { shopIdEsperado: "5002" });
      assert.strictEqual(bad.statusCode, 409);
      assert.strictEqual(bad.body.code, "SHOP_EM_OUTRA_CONTA");
      const g = await gerar(112);
      const c = await continuar(tokenDoLink(g.body.link), true);
      const trocas = shopee.trocas.length;
      const r = await callback(c.body.url, { shopId: 5002 });
      assert.strictEqual(r.res.statusCode, 409);
      assert.strictEqual(shopee.trocas.length, trocas);
      assert.strictEqual(await grantDe(112, "erp"), null);
      assert.strictEqual((await pool.query("SELECT external_account_id FROM cliente_contas WHERE id = 112")).rows[0].external_account_id, null);
      assert.strictEqual(botaoDe(r.res.body), null, "sem retry automático para loja de outra Conta");
      console.log("  ✓ #12 loja de outra Conta: recusada no gerar e no callback, sem troca nem vínculo");
    }

    // ── #13 falha na troca de token ──
    {
      const g = await gerar(113);
      const c = await continuar(tokenDoLink(g.body.link));
      shopee.falharProxima = true;
      const r = await callback(c.body.url, { shopId: 5013 });
      assert.strictEqual(r.res.statusCode, 502);
      assert.strictEqual(await grantDe(113, "erp"), null);
      const retry = botaoDe(r.res.body);
      assert.strictEqual(appDaUrl(retry), "erp");
      const ok = await callback(retry, { shopId: 5013 });
      assert.strictEqual(ok.res.statusCode, 200);
      assert.ok(await grantDe(113, "erp"));
      const res = (await pool.query("SELECT resultado FROM shopee_autorizacao_jornada_states WHERE jornada_id = $1 ORDER BY id", [g.body.jornada.id])).rows.map((x) => x.resultado);
      assert.ok(res[0].startsWith("TROCA_FALHOU:"), res[0]);
      console.log("  ✓ #13 falha na troca: 502, nada salvo, retry conclui; resultado auditado no state");
    }

    // ── #14 falha na persistência (rollback real) ──
    {
      const g = await gerar(114);
      const c = await continuar(tokenDoLink(g.body.link), true);
      // Falha DENTRO da transação do salvarGrantLive (depois do INSERT): rollback real.
      await pool.query(`CREATE FUNCTION vf_falha_grant() RETURNS trigger AS $$ BEGIN
        IF NEW.shop_id = 5014 THEN RAISE EXCEPTION 'falha simulada'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql;
        CREATE TRIGGER tg_falha_grant AFTER INSERT ON shopee_grants FOR EACH ROW EXECUTE FUNCTION vf_falha_grant();`);
      const r = await callback(c.body.url, { shopId: 5014 });
      assert.strictEqual(r.res.statusCode, 500);
      assert.ok(r.res.body.includes("não pôde ser salva"));
      assert.strictEqual(await grantDe(114, "erp"), null, "rollback: nenhuma linha");
      assert.strictEqual((await pool.query("SELECT external_account_id FROM cliente_contas WHERE id = 114")).rows[0].external_account_id, null, "rollback: Conta não vinculada");
      assert.strictEqual((await pool.query("SELECT shop_id_esperado FROM shopee_autorizacao_jornadas WHERE id = $1", [g.body.jornada.id])).rows[0].shop_id_esperado, null);
      await pool.query("DROP TRIGGER tg_falha_grant ON shopee_grants; DROP FUNCTION vf_falha_grant();");
      const retry = botaoDe(r.res.body);
      const ok = await callback(retry, { shopId: 5014 });
      assert.strictEqual(ok.res.statusCode, 200);
      assert.ok(await grantDe(114, "erp"));
      console.log("  ✓ #14 falha na gravação: 500, rollback real (sem grant, sem vínculo), retry conclui");
    }

    // ── #15 restart durante a jornada ──
    {
      const g = await gerar(115);
      const token = tokenDoLink(g.body.link);
      const c = await continuar(token);
      subir(); // processo novo: memória do state individual zerada
      const r = await callback(c.body.url, { shopId: 5015 });
      assert.strictEqual(r.res.statusCode, 200, "state persistido sobrevive ao restart");
      assert.ok(await grantDe(115, "erp"));
      subir();
      const e = await estado(token);
      assert.strictEqual(e.body.conectados, 1);
      console.log("  ✓ #15 restart entre emitir e callback: etapa conclui; progresso preservado");
    }

    // ── #16 jornadas concorrentes na mesma Conta ──
    {
      const g1 = await gerar(116);
      const t1 = tokenDoLink(g1.body.link);
      const c1 = await continuar(t1);
      const g2 = await gerar(116);
      assert.strictEqual(g2.body.revogouAnteriores, 1);
      assert.strictEqual((await estado(t1)).body.code, "LINK_REVOGADO");
      const r = await callback(c1.body.url, { shopId: 5016 });
      assert.strictEqual(r.res.statusCode, 400, "etapa da jornada substituída não vale");
      assert.strictEqual(await grantDe(116, "erp"), null);
      const pares = await Promise.all([gerar(116), gerar(116), gerar(116)]);
      assert.ok(pares.every((p) => p.statusCode === 200), "geração serializada pelo lock da Conta");
      const ativas = (await pool.query("SELECT count(*)::int AS n FROM shopee_autorizacao_jornadas WHERE cliente_conta_id = 116 AND status = 'ativa'")).rows[0].n;
      assert.strictEqual(ativas, 1, "uma ativa por Conta");
      // Duas etapas do mesmo app na mesma jornada: só a última vale.
      const ultimaAtiva = (await pool.query("SELECT id FROM shopee_autorizacao_jornadas WHERE cliente_conta_id = 116 AND status = 'ativa'")).rows[0].id;
      const tAtivo = pares.map((p) => ({ t: tokenDoLink(p.body.link), id: p.body.jornada.id })).find((x) => String(x.id) === String(ultimaAtiva)).t;
      const a1 = await continuar(tAtivo);
      const a2 = await continuar(tAtivo);
      const velho = await callback(a1.body.url, { shopId: 5016 });
      assert.strictEqual(velho.res.statusCode, 400, "etapa substituída (2º clique) não vale");
      const novo = await callback(a2.body.url, { shopId: 5016 });
      assert.strictEqual(novo.res.statusCode, 200);
      // Banco garante a unicidade mesmo sem o lock.
      await assert.rejects(pool.query(`INSERT INTO shopee_autorizacao_jornadas (token_hash, cliente_conta_id, ambiente, apps, expira_em)
        VALUES (repeat('b', 64), 116, 'live', ARRAY['erp'], NOW() + INTERVAL '1 hour')`), (e) => e.code === "23505");
      console.log("  ✓ #16 concorrência: gerar revoga a anterior, 3 gerações paralelas = 1 ativa, só a última etapa do app vale");
    }

    // ── Flag global de desligamento ──
    {
      const g = await gerar(123);
      const token = tokenDoLink(g.body.link);
      const c = await continuar(token);
      ENV = { ...ENV_BASE, SHOPEE_JORNADA_ENABLED: "false" };
      subir();
      const trocas = shopee.trocas.length;
      const r = await callback(c.body.url, { shopId: 5023 });
      assert.strictEqual(r.res.statusCode, 503, "etapa em andamento não conclui com a flag desligada");
      assert.strictEqual(shopee.trocas.length, trocas, "nem troca o code");
      assert.strictEqual(await grantDe(123, "erp"), null);
      assert.strictEqual((await estado(token)).body.code, "JORNADA_DESLIGADA");
      assert.strictEqual((await gerar(102)).body.code, "JORNADA_DESLIGADA");
      assert.strictEqual((await chamar(jctl.revogarAdminController, { body: { clienteContaId: 123 } })).body.revogadas, 1, "revogar segue funcionando");
      const s123 = await chamar(jctl.statusAdminController, { query: { clienteContaId: "123" } });
      assert.strictEqual(s123.body.habilitada, false);
      const ind = await chamar(main.iniciarAutorizacaoLiveController, { body: { clienteContaId: 123, app: "erp" } });
      assert.strictEqual(ind.statusCode, 200, "fluxo individual não depende da flag");
      ENV = { ...ENV_BASE };
      subir();
      console.log("  ✓ flag global off: etapa em andamento não conclui, link e geração param, revogar/consultar/individual seguem");
    }

    // ── #5b concorrência transacional: grant válido nunca é sobrescrito ──
    {
      // (a) checagem prévia leu estado velho; outro fluxo gravou grant válido.
      const g = await gerar(121);
      const c = await continuar(tokenDoLink(g.body.link));
      await inserirGrant(121, "erp", 5021);
      const antes = await grantDe(121, "erp");
      grants.leituraVelhaDe = 121;
      const r = await callback(c.body.url, { shopId: 5021 });
      grants.leituraVelhaDe = null;
      assert.strictEqual(r.res.statusCode, 200);
      assert.ok(r.res.body.includes("já estava conectado"));
      assert.strictEqual((await grantDe(121, "erp")).refresh_token_enc, antes.refresh_token_enc, "a transação recusou sobrescrever");
      // (b) duas gravações simultâneas do mesmo app numa conta sem grant: uma vence.
      const cfg = readLive("marketing");
      const salvar = (n) => realGrants.salvarGrantLive({ clienteContaId: 122, app: "marketing", shopId: 5022, accessToken: `AT-par-${n}`, refreshToken: `RT-par-${n}`, expireIn: 14400, chaveCifra: cfg.chaveCifra, somenteSeGrantInvalido: true }, opts);
      const res = await Promise.allSettled([salvar(1), salvar(2), salvar(3)]);
      assert.strictEqual(res.filter((x) => x.status === "fulfilled").length, 1, "só uma grava");
      assert.ok(res.filter((x) => x.status === "rejected").every((x) => x.reason.code === "GRANT_JA_VALIDO"));
      // (c) grant que exige reautorização É substituído com a opção.
      await pool.query("UPDATE shopee_grants SET status = 'revoked' WHERE cliente_conta_id = 122 AND app = 'marketing'");
      const re = await salvar(4);
      assert.strictEqual(re.reautorizacao, true);
      // (d) fluxo individual (sem a opção) mantém o comportamento: reautoriza grant válido.
      const ind = await realGrants.salvarGrantLive({ clienteContaId: 122, app: "marketing", shopId: 5022, accessToken: "AT-ind", refreshToken: "RT-ind", expireIn: 14400, chaveCifra: cfg.chaveCifra }, opts);
      assert.strictEqual(ind.reautorizacao, true);
      console.log("  ✓ concorrência transacional: leitura velha não sobrescreve, 3 gravações paralelas = 1, inválido é substituído, individual inalterado");
    }

    // ── Conta nova sem shop_id: identidade fixada no 1º grant ──
    {
      const g = await gerar(120);
      const token = tokenDoLink(g.body.link);
      assert.strictEqual((await estado(token)).body.exigeConfirmacaoLoja, true);
      const c1 = await continuar(token, true);
      const r1 = await callback(c1.body.url, { shopId: 5120 });
      assert.strictEqual(r1.res.statusCode, 200);
      assert.strictEqual((await pool.query("SELECT shop_id_esperado FROM shopee_autorizacao_jornadas WHERE id = $1", [g.body.jornada.id])).rows[0].shop_id_esperado, "5120");
      const trocas = shopee.trocas.length;
      const r2 = await callback(botaoDe(r1.res.body), { shopId: 5999 });
      assert.strictEqual(r2.res.statusCode, 409, "2º app com outra loja é recusado");
      assert.strictEqual(shopee.trocas.length, trocas);
      assert.strictEqual(await grantDe(120, "marketing"), null);
      assert.strictEqual((await estado(token)).body.exigeConfirmacaoLoja, false, "depois do vínculo não pede confirmação");
      console.log("  ✓ conta nova: confirmação explícita, loja fixada no 1º grant, outra loja recusada antes da troca");
    }

    // ── #17 regressão: fluxo individual intacto com a jornada ligada ──
    {
      const link = await chamar(main.iniciarAutorizacaoLiveController, { body: { clienteContaId: 117, app: "marketing" } });
      assert.strictEqual(link.statusCode, 200);
      const r = await callback(link.body.url, { shopId: 5017 });
      assert.strictEqual(r.res.statusCode, 200);
      assert.ok(r.res.body.includes("Autorização Shopee concluída"), "página do fluxo individual");
      assert.ok(await grantDe(117, "marketing"));
      const desconhecido = await chamar(main.callbackShopeeController, { query: { state: crypto.randomBytes(32).toString("base64url"), code: "x", shop_id: "1" } });
      assert.strictEqual(desconhecido.statusCode, 400);
      assert.ok(desconhecido.body.includes("State inválido ou já utilizado"), "state desconhecido = resposta antiga");
      const lote = await chamar(main.gerarLinksLiveController, { body: { clienteContaIds: [102, 103], app: "erp" } });
      assert.strictEqual(lote.body.links.length, 2);
      // Conta inativa / outro marketplace: jornada recusada.
      assert.strictEqual((await gerar(118)).body.code, "CONTA_INATIVA");
      assert.strictEqual((await gerar(119)).body.code, "MARKETPLACE_INCORRETO");
      console.log("  ✓ #17 fluxo individual (link, lote, callback) inalterado; state desconhecido mantém a resposta antiga");
    }

    // ── #18 TEST × LIVE ──
    {
      const t = await chamar(main.iniciarAutorizacaoTestController, { body: { app: "marketing" } });
      assert.strictEqual(t.statusCode, 200);
      const st = stateDaUrl(t.body.url);
      assert.strictEqual(await repo.consumirState(st), null, "state TEST não existe na tabela de jornadas");
      const r = await callback(t.body.url, { shopId: 777 });
      assert.strictEqual(r.res.statusCode, 200);
      assert.ok(r.res.body.includes("de teste"));
      assert.strictEqual((await pool.query("SELECT count(*)::int AS n FROM shopee_grants WHERE shop_id = 777")).rows[0].n, 0, "TEST não persiste");
      // Etapa de jornada nunca é aceita pelo state em memória (e vice-versa).
      const g = await gerar(102);
      const c = await continuar(tokenDoLink(g.body.link));
      assert.strictEqual(memoria.consumir(stateDaUrl(c.body.url)).ok, false);
      // Só ENV de TEST: nenhum app LIVE disponível ⇒ nada é autorizável.
      ENV = { SHOPEE_JORNADA_ENABLED: "true", SHOPEE_TEST_MARKETING_PARTNER_ID: "1000001", SHOPEE_TEST_MARKETING_PARTNER_KEY: "k", SHOPEE_TEST_REDIRECT_URL: "https://api.example.com/shopee/callback" };
      subir();
      const e = await estado(tokenDoLink(g.body.link));
      assert.ok(e.body.apps.every((a) => a.estado === "indisponivel" || a.estado === "conectado"));
      assert.strictEqual(e.body.proximo, null);
      ENV = { ...ENV_BASE };
      subir();
      console.log("  ✓ #18 TEST × LIVE: state TEST só na memória e não persiste; ENV TEST não habilita etapa LIVE");
    }

    // ── Rate limit público ──
    {
      const rl = createShopeeJornadaController({ repo, grants, readLive, exchange: shopee.exchange, env: ENV, logger, limiteToken: createRateLimiter({ max: 2 }) });
      const g = await gerar(102);
      const tk = tokenDoLink(g.body.link);
      const rs = [];
      for (let i = 0; i < 3; i += 1) rs.push(await chamar(rl.estadoPublicoController, { body: { token: tk } }));
      assert.deepStrictEqual(rs.map((x) => x.statusCode), [200, 200, 429]);
      const pg = await chamar(jctl.paginaPublicaController);
      assert.strictEqual(pg.statusCode, 200);
      assert.ok(/script-src 'nonce-[^']+'/.test(pg.headers["Content-Security-Policy"]));
      assert.strictEqual(pg.headers["X-Frame-Options"], "DENY");
      console.log("  ✓ rate limit por token (429) e headers de segurança na página pública");
    }

    // ── Nada sensível em logs/respostas ──
    {
      const tudo = logs.join("\n");
      for (const s of [...Object.values(KEYS), CIFRA_HEX, ...shopee.segredos]) {
        assert.ok(!tudo.includes(s), `log vazou ${s.slice(0, 10)}…`);
      }
      const estados = (await pool.query("SELECT state_hash FROM shopee_autorizacao_jornada_states")).rows;
      assert.ok(estados.every((x) => /^[0-9a-f]{64}$/.test(x.state_hash)), "states só como hash");
      const colunas = (await pool.query(`SELECT column_name FROM information_schema.columns
        WHERE table_name IN ('shopee_autorizacao_jornadas', 'shopee_autorizacao_jornada_states')`)).rows.map((x) => x.column_name);
      assert.ok(!colunas.some((c) => /access|refresh|partner|code$/.test(c)), "sem coluna de token Shopee");
      console.log(`  ✓ logs (${logs.length} linhas) sem token, code, Partner Key ou chave; tabelas sem token Shopee`);
    }

    console.log("\n✓ shopeeAutorizacaoJornada.postgres: todos os cenários passaram");
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    await admin.end();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
