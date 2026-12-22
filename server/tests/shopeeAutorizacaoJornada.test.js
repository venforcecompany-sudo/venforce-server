// Autorização unificada Shopee — partes sem banco: classificação dos apps,
// config, rate limit, página pública, validações dos endpoints e delegação do
// callback. O fluxo completo (18 cenários, PostgreSQL real) está em
// tests/shopeeAutorizacaoJornada.postgres.cjs. Nada aqui chama a Shopee.
const assert = require("assert");
const J = require("../services/shopee/shopeeAutorizacaoJornada");
const { createShopeeJornadaController, createRateLimiter, renderPaginaEtapa } = require("../controllers/shopeeJornadaController");
const { createShopeeController } = require("../controllers/shopeeController");
const { createStateStore } = require("../services/shopee/shopeeOAuthState");

const DIA = 24 * 60 * 60 * 1000;
const AGORA = Date.parse("2026-12-10T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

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
async function chamar(fn, req) {
  const res = mkRes();
  await fn({ body: {}, query: {}, headers: {}, ip: "10.0.0.1", ...req }, res);
  return res;
}

(async () => {
  // ── classificação ──
  {
    const c = (grant, configurado = true) => J.classificarApp({ configurado, grant, now: AGORA }).estado;
    const base = { status: "active", refreshTokenPresente: true, expirado: false, autorizadoEm: iso(AGORA - DIA), ultimoRefreshEm: null, ultimoErroRefresh: null };
    assert.strictEqual(c(null, false), "indisponivel");
    assert.strictEqual(c(base, false), "indisponivel", "sem config = indisponível mesmo com grant");
    assert.strictEqual(c(null), "pendente");
    assert.strictEqual(c(base), "conectado");
    assert.strictEqual(c({ ...base, expirado: true }), "renovavel");
    assert.strictEqual(c({ ...base, status: "revoked" }), "reautorizar");
    assert.strictEqual(c({ ...base, refreshTokenPresente: false }), "reautorizar");
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "SHOPEE_UPSTREAM_4XX:error_auth" }), "reautorizar");
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "TOKEN_ILEGIVEL" }), "reautorizar");
    // Loja desligou o app na própria Shopee: só o lojista religa.
    const m = (grant) => J.classificarApp({ configurado: true, grant, now: AGORA }).motivo;
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "SHOPEE_UPSTREAM_4XX:shop_no_linked" }), "reautorizar", "loja desvinculada volta a ser pedida");
    assert.strictEqual(m({ ...base, ultimoErroRefresh: "SHOPEE_UPSTREAM_4XX:shop_no_linked" }), "LOJA_DESVINCULADA");
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "REFRESH_FALHOU:shop_no_linked", expirado: true }), "reautorizar");
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "GATEWAY_TIMEOUT" }), "conectado", "rede não é desvínculo");
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "SHOPEE_UPSTREAM_5XX:error_server", expirado: true }), "renovavel");
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "SHOPEE_UPSTREAM_4XX:shop_no_linked_x" }), "conectado", "só o código exato");
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "GATEWAY_TIMEOUT", expirado: true }), "renovavel", "falha transitória não exige o lojista");
    assert.strictEqual(c({ ...base, ultimoErroRefresh: "SHOPEE_UPSTREAM_5XX:error_server" }), "conectado");
    assert.strictEqual(c({ ...base, autorizadoEm: iso(AGORA - 31 * DIA) }), "reautorizar", "refresh_token > 30 dias");
    assert.strictEqual(c({ ...base, autorizadoEm: iso(AGORA - 60 * DIA), ultimoRefreshEm: iso(AGORA - 2 * DIA) }), "conectado", "refresh recente renova a janela");
    // Fronteira da janela de 30 dias do refresh_token.
    assert.strictEqual(c({ ...base, autorizadoEm: iso(AGORA - 30 * DIA + 60000) }), "conectado", "30d - 1min ainda vale");
    assert.strictEqual(c({ ...base, autorizadoEm: iso(AGORA - 30 * DIA - 60000) }), "reautorizar", "30d + 1min venceu");
    assert.strictEqual(c({ ...base, autorizadoEm: iso(AGORA - 29 * DIA), expirado: true }), "renovavel", "access vencido + refresh no prazo");
    assert.strictEqual(c({ ...base, autorizadoEm: iso(AGORA - 31 * DIA), expirado: true }), "reautorizar", "access vencido + refresh vencido");
    assert.strictEqual(c({ ...base, autorizadoEm: iso(AGORA - 40 * DIA), ultimoRefreshEm: iso(AGORA - 31 * DIA) }), "reautorizar", "último refresh também fora da janela");
    assert.strictEqual(c({ ...base, autorizadoEm: null, ultimoRefreshEm: null }), "conectado", "sem data não inventa vencimento");
    console.log("  ✓ classificação: conectado / renovável / reautorizar / pendente / indisponível");

    const r = J.resumirApps({
      apps: ["marketing", "erp", "produto"],
      grants: [{ app: "marketing", ...base }],
      configurado: (a) => a !== "produto",
      now: AGORA,
    });
    assert.deepStrictEqual(r.apps.map((a) => a.app), ["erp", "marketing", "produto"], "ERP primeiro");
    assert.strictEqual(r.conectados, 1);
    assert.strictEqual(r.total, 3);
    assert.strictEqual(r.completo, false);
    assert.strictEqual(r.proximoApp, "erp");
    assert.deepStrictEqual(r.indisponiveis, ["produto"]);
    const so = J.resumirApps({ apps: ["marketing"], grants: [{ app: "marketing", ...base }], configurado: () => true, now: AGORA });
    assert.strictEqual(so.completo, true);
    assert.strictEqual(so.proximoApp, null);
    const pend = J.resumirApps({ apps: ["marketing", "erp"], grants: [{ app: "erp", ...base }], configurado: () => true, now: AGORA });
    assert.strictEqual(pend.proximoApp, "marketing", "um só pendente também funciona");
    console.log("  ✓ resumo: prioridade ERP, X/N, indisponível não conta como completo, um só pendente");
  }

  // ── config ──
  {
    const c = J.lerConfigJornada({ SHOPEE_LIVE_REDIRECT_URL: "https://api.example.com/shopee/callback" });
    assert.strictEqual(c.ttlHoras, 72);
    assert.strictEqual(c.linkBase, "https://api.example.com/shopee/conectar");
    assert.strictEqual(c.autoAvancar, false);
    assert.strictEqual(J.lerConfigJornada({ SHOPEE_JORNADA_TTL_HORAS: "24" }).ttlHoras, 24);
    assert.strictEqual(J.lerConfigJornada({ SHOPEE_JORNADA_TTL_HORAS: "999" }).ttlHoras, 72, "fora do limite → padrão");
    assert.strictEqual(J.lerConfigJornada({ SHOPEE_JORNADA_LINK_BASE: "http://x.example.com/c" }).linkBase, "", "só https");
    assert.strictEqual(J.lerConfigJornada({ SHOPEE_JORNADA_LINK_BASE: "https://x.example.com/c?a=1" }).linkBase, "", "sem query");
    assert.strictEqual(J.lerConfigJornada({ SHOPEE_JORNADA_LINK_BASE: "https://x.example.com/c", SHOPEE_LIVE_REDIRECT_URL: "https://a.example.com/shopee/callback" }).linkBase, "https://x.example.com/c");
    assert.strictEqual(J.lerConfigJornada({ SHOPEE_JORNADA_AUTO_AVANCAR: "true" }).autoAvancar, true);
    assert.strictEqual(J.jornadaHabilitada({}), false, "flag ausente = desligada");
    assert.strictEqual(J.jornadaHabilitada({ SHOPEE_JORNADA_ENABLED: "TRUE " }), true);
    assert.strictEqual(J.jornadaHabilitada({ SHOPEE_JORNADA_ENABLED: "1" }), false, "só 'true' liga");
    assert.strictEqual(J.lerHeaderIp({}), "true-client-ip");
    assert.strictEqual(J.lerHeaderIp({ SHOPEE_JORNADA_CLIENT_IP_HEADER: "none" }), null);
    assert.strictEqual(J.lerHeaderIp({ SHOPEE_JORNADA_CLIENT_IP_HEADER: "X-Forwarded-For" }), "true-client-ip", "XFF nunca é aceito");
    assert.strictEqual(J.lerHeaderIp({ SHOPEE_JORNADA_CLIENT_IP_HEADER: "CF-Connecting-IP" }), "cf-connecting-ip");
    assert.ok(J.segredoValido(J.gerarSegredo()));
    assert.notStrictEqual(J.gerarSegredo(), J.gerarSegredo());
    assert.strictEqual(J.shopIdValido(""), null);
    assert.strictEqual(J.shopIdValido("12a"), undefined);
    assert.strictEqual(J.shopIdValido("123"), 123);
    console.log("  ✓ config: validade 72h (1..168), link base https derivada do redirect, auto-avanço desligado");
  }

  // ── rate limiter ──
  {
    let t = 0;
    const rl = createRateLimiter({ janelaMs: 1000, max: 2, now: () => t });
    assert.deepStrictEqual([rl("a"), rl("a"), rl("a"), rl("b")], [true, true, false, true]);
    t = 1001;
    assert.strictEqual(rl("a"), true, "nova janela");
    console.log("  ✓ rate limiter de janela fixa");
  }

  // ── página do callback escapa conteúdo ──
  {
    const html = renderPaginaEtapa({ nonce: "n1", titulo: "<script>x</script>", loja: "Loja \"A\" & <b>", mensagem: "ok" });
    assert.ok(!html.includes("<script>x</script>"));
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("Loja &quot;A&quot; &amp; &lt;b&gt;"));
    console.log("  ✓ página da etapa escapa nome da loja e textos");
  }

  // ── endpoints com repositório falso ──
  {
    const logs = [];
    const logger = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };
    const repo = {
      buscarPorToken: async () => null,
      consumirState: async () => null,
      listarAtivas: async () => [],
    };
    const grants = { statusGrantsLive: async () => [], listarContasShopee: async () => [] };
    const LIGADA = { SHOPEE_JORNADA_ENABLED: "true" };
    const ctl = createShopeeJornadaController({ repo, grants, readLive: () => ({ configured: false }), env: LIGADA, logger });

    const semToken = await chamar(ctl.estadoPublicoController, { body: {} });
    assert.strictEqual(semToken.statusCode, 404);
    assert.strictEqual(semToken.body.code, "LINK_INVALIDO");
    const curto = await chamar(ctl.continuarPublicoController, { body: { token: "abc" } });
    assert.strictEqual(curto.body.code, "LINK_INVALIDO");
    const desconhecido = await chamar(ctl.estadoPublicoController, { body: { token: J.gerarSegredo() } });
    assert.strictEqual(desconhecido.statusCode, 404);
    assert.strictEqual(desconhecido.headers["Cache-Control"], "no-store");
    assert.strictEqual(desconhecido.headers["Referrer-Policy"], "no-referrer");

    const semBase = await chamar(ctl.gerarAdminController, { body: { clienteContaId: 1 }, user: { id: 1 } });
    assert.strictEqual(semBase.statusCode, 503, "sem redirect/link base não gera link");
    const ctl2 = createShopeeJornadaController({ repo, grants: { ...grants, validarContaShopee: async () => { throw new Error("não deveria chegar"); } }, readLive: () => ({ configured: false }), env: { ...LIGADA, SHOPEE_LIVE_REDIRECT_URL: "https://api.example.com/shopee/callback" }, logger });
    assert.strictEqual((await chamar(ctl2.gerarAdminController, { body: { clienteContaId: 1, validadeHoras: 500 } })).body.code, "VALIDADE_INVALIDA");
    assert.strictEqual((await chamar(ctl2.gerarAdminController, { body: { clienteContaId: 1, apps: ["ads"] } })).body.code, "APP_INVALIDO");
    assert.strictEqual((await chamar(ctl2.gerarAdminController, { body: { clienteContaId: 1, shopIdEsperado: "x1" } })).body.code, "SHOP_ID_INVALIDO");
    assert.strictEqual((await chamar(ctl.statusAdminController, { query: { clienteContaId: "abc" } })).body.code, "CONTA_INVALIDA");
    assert.strictEqual((await chamar(ctl.revogarAdminController, { body: {} })).body.code, "CONTA_INVALIDA");

    const pg = await chamar(ctl.paginaPublicaController, {});
    assert.strictEqual(pg.statusCode, 200);
    assert.ok(pg.body.includes("Conecte sua loja Shopee"));
    const nonce = /script-src 'nonce-([^']+)'/.exec(pg.headers["Content-Security-Policy"])[1];
    assert.ok(pg.body.includes(`<script nonce="${nonce}">`), "script com o nonce do CSP");
    assert.ok(!/\son\w+=/.test(pg.body), "sem handler inline");
    assert.ok(pg.body.includes("location.hash"), "token lido do fragmento");
    console.log("  ✓ endpoints: token inválido/desconhecido, validações do admin, página pública com CSP por nonce");

    // Flag global desligada: gerar/abrir/continuar param; nada por conta.
    const off = createShopeeJornadaController({ repo, grants, readLive: () => ({ configured: false }), env: { SHOPEE_LIVE_REDIRECT_URL: "https://api.example.com/shopee/callback" }, logger });
    assert.strictEqual((await chamar(off.gerarAdminController, { body: { clienteContaId: 1 } })).body.code, "JORNADA_DESLIGADA");
    assert.strictEqual((await chamar(off.estadoPublicoController, { body: { token: J.gerarSegredo() } })).statusCode, 503);
    assert.strictEqual((await chamar(off.continuarPublicoController, { body: { token: J.gerarSegredo() } })).body.code, "JORNADA_DESLIGADA");
    console.log("  ✓ flag global desligada: gerar, estado e continuar devolvem JORNADA_DESLIGADA");

    // Rate limit por IP ignora X-Forwarded-For forjado.
    const vistos = [];
    const espiao = (chave) => { vistos.push(chave); return true; };
    const ip = createShopeeJornadaController({ repo, grants, env: LIGADA, logger, limiteIp: espiao });
    await chamar(ip.estadoPublicoController, { body: {}, headers: { "x-forwarded-for": "1.2.3.4" }, socket: { remoteAddress: "10.9.9.9" } });
    await chamar(ip.estadoPublicoController, { body: {}, headers: { "x-forwarded-for": "5.6.7.8", "true-client-ip": "200.1.2.3" }, socket: { remoteAddress: "10.9.9.9" } });
    await chamar(ip.estadoPublicoController, { body: {}, headers: { "true-client-ip": "<script>" }, socket: { remoteAddress: "10.9.9.9" } });
    assert.deepStrictEqual(vistos, ["ip:10.9.9.9", "ip:200.1.2.3", "ip:10.9.9.9"], "XFF ignorado; True-Client-IP validado");
    const semIp = createShopeeJornadaController({ repo, grants, env: { ...LIGADA, SHOPEE_JORNADA_CLIENT_IP_HEADER: "none" }, logger, limiteIp: () => false });
    assert.strictEqual((await chamar(semIp.estadoPublicoController, { body: {} })).statusCode, 404, "limite por IP desligável");
    console.log("  ✓ IP do rate limit: X-Forwarded-For ignorado, True-Client-IP validado, socket como reserva");

    // Callback: state que não é de jornada → false (controller segue a resposta antiga).
    const res = mkRes();
    assert.strictEqual(await ctl.callbackJornada({}, res, { state: J.gerarSegredo(), code: "c", shopIdRaw: "1" }), false);
    assert.strictEqual(res.body, undefined, "não respondeu nada");
    // Banco fora: falha fechada, sem cair no fluxo individual.
    const ctlFora = createShopeeJornadaController({ repo: { consumirState: async () => { throw Object.assign(new Error("x"), { code: "ECONNREFUSED" }); } }, grants, logger, env: LIGADA });
    const r2 = mkRes();
    assert.strictEqual(await ctlFora.callbackJornada({}, r2, { state: J.gerarSegredo() }), true);
    assert.strictEqual(r2.statusCode, 503);
  }

  // ── controller principal: delegação só para state desconhecido ──
  {
    const chamadas = [];
    const mem = createStateStore();
    const main = createShopeeController({
      stateStore: mem,
      logger: { log() {}, warn() {}, error() {} },
      jornadaCallback: async (req, res, ctx) => { chamadas.push(ctx); return false; },
    });
    const r = await chamar(main.callbackShopeeController, { query: { state: J.gerarSegredo(), code: "c", shop_id: "1" } });
    assert.strictEqual(chamadas.length, 1, "state desconhecido consulta a jornada");
    assert.strictEqual(r.statusCode, 400, "não é de jornada → resposta antiga");
    assert.ok(r.body.includes("State inválido"));
    const { state } = mem.emitir({ app: "marketing", ambiente: "test", userId: 1, clienteContaId: null });
    await chamar(main.callbackShopeeController, { query: { state, code: "c", shop_id: "1" } });
    assert.strictEqual(chamadas.length, 1, "state do fluxo individual nunca vai para a jornada");
    const semJornada = createShopeeController({ stateStore: createStateStore(), logger: { log() {}, warn() {}, error() {} } });
    const r3 = await chamar(semJornada.callbackShopeeController, { query: { state: J.gerarSegredo(), code: "c", shop_id: "1" } });
    assert.strictEqual(r3.statusCode, 400, "sem jornadaCallback: comportamento antigo");
    console.log("  ✓ callback: só state desconhecido consulta a jornada; banco fora = falha fechada");
  }

  console.log("\n✓ shopeeAutorizacaoJornada: todos os testes passaram");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
