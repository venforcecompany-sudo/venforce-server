// Cliente de NEGÓCIO Shopee LIVE. Sem rede e sem banco: config LIVE falsa e
// gateway falso que só registra o envelope. Chaves, tokens e segredos FALSOS.
const assert = require("assert");
const crypto = require("crypto");
const { readLiveConfig } = require("../services/shopee/shopeeLiveConfig");
const { signPublic } = require("../services/shopee/shopeeTestAuth");
const {
  createShopeeBusinessClient,
  shopeeBusinessClient,
  signShop,
  ShopeeBusinessError,
  CODES,
  DIAGNOSTICOS_NEGOCIO,
  diagnosticarNegocio,
} = require("../services/shopee/shopeeBusinessClient");

const LIVE_KEY = "fake-live-partner-key-business-tests-55555";
const CIFRA_HEX = crypto.createHash("sha256").update("cifra-falsa-business").digest("hex");
const ACCESS = "ACCESS-FALSO-business-0123456789abcdefghij";
const GW_SECRET = "segredo-de-gateway-falso-business-0123456789abcdef";
const ENV_LIVE = {
  SHOPEE_LIVE_MARKETING_PARTNER_ID: "2000002",
  SHOPEE_LIVE_MARKETING_PARTNER_KEY: LIVE_KEY,
  SHOPEE_LIVE_REDIRECT_URL: "https://api.example.com/shopee/callback",
  SHOPEE_LIVE_API_ORIGIN: "https://partner.shopeemobile.com",
  SHOPEE_TOKEN_ENCRYPTION_KEY: CIFRA_HEX,
  SHOPEE_LIVE_TRANSPORT: "gateway",
  SHOPEE_GATEWAY_URL: "https://gw.example.com",
  SHOPEE_GATEWAY_SECRET: GW_SECRET,
};
const SEGREDOS = [LIVE_KEY, ACCESS, CIFRA_HEX, GW_SECRET];
const live = (extra = {}) => readLiveConfig("marketing", { ...ENV_LIVE, ...extra });
const forjada = (extra = {}) => {
  const c = { ...live(), ...extra };
  Object.defineProperty(c, "partnerKey", { value: LIVE_KEY, enumerable: false });
  return c;
};
function semSegredo(texto, label) {
  for (const s of SEGREDOS) assert.ok(!String(texto).includes(s), `${label}: vazou ${s.slice(0, 10)}…`);
}

const AGORA = 1_800_000_000_123;
const TS = Math.floor(AGORA / 1000);
const PATH_GET = "/api/v2/shop_flash_sale/get_shop_flash_sale";
const PATH_POST = "/api/v2/shop_flash_sale/update_shop_flash_sale";
const okBody = (extra = {}) => JSON.stringify({ request_id: "rq-ok", error: "", response: { flash_sale_id: 1 }, ...extra });

function gatewayFalso(responder) {
  const chamadas = [];
  return {
    chamadas,
    async forward(envelope, opts) {
      chamadas.push({ envelope, opts });
      return responder(envelope, opts);
    },
  };
}

(async () => {
  // ── 1. assinatura ──
  {
    const timestamp = 1700000000;
    const partnerId = 2000002;
    const esperado = crypto
      .createHmac("sha256", LIVE_KEY)
      .update(`${partnerId}${PATH_GET}${timestamp}${ACCESS}555`, "utf8")
      .digest("hex");
    const assinatura = signShop({ partnerId, partnerKey: LIVE_KEY, path: PATH_GET, timestamp, accessToken: ACCESS, shopId: 555 });
    assert.strictEqual(assinatura, esperado);
    assert.ok(/^[0-9a-f]{64}$/.test(assinatura));
    const publica = signPublic({ partnerId, partnerKey: LIVE_KEY, path: PATH_GET, timestamp });
    assert.notStrictEqual(assinatura, publica, "signShop acrescenta access_token e shop_id");
    console.log("  ✓ signShop: HMAC de partner_id+path+timestamp+access_token+shop_id; difere de signPublic");
  }

  // ── 2. GET ──
  {
    const config = live();
    const gateway = gatewayFalso(() => ({ status: 200, body: okBody() }));
    const client = createShopeeBusinessClient({ gateway, now: () => AGORA });
    const r = await client.call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET, params: { flash_sale_id: 123, ativo: true, vazio: undefined } });
    assert.strictEqual(gateway.chamadas.length, 1);
    const { envelope, opts } = gateway.chamadas[0];
    assert.strictEqual(envelope.method, "GET");
    assert.strictEqual(envelope.path, PATH_GET);
    assert.ok(!Object.prototype.hasOwnProperty.call(envelope, "body"), "GET não leva body");
    assert.deepStrictEqual(envelope.query, {
      partner_id: "2000002",
      timestamp: String(TS),
      access_token: ACCESS,
      shop_id: "555",
      sign: signShop({ partnerId: 2000002, partnerKey: LIVE_KEY, path: PATH_GET, timestamp: TS, accessToken: ACCESS, shopId: 555 }),
      flash_sale_id: "123",
      ativo: "true",
    });
    assert.deepStrictEqual(opts, { timeoutMs: config.timeoutMs });
    assert.deepStrictEqual(r.response, { flash_sale_id: 1 });
    console.log("  ✓ GET: query comum + params string (undefined omitido), sem body, sign correta, timeout da config");
  }

  // ── 3. POST ──
  {
    const config = live();
    const gateway = gatewayFalso(() => ({ status: 200, body: okBody() }));
    const client = createShopeeBusinessClient({ gateway, now: () => AGORA });
    const params = { flash_sale_id: 123, status: 1, items: [{ item_id: 9 }] };
    await client.call(config, { shopId: 555, accessToken: ACCESS }, { method: "POST", path: PATH_POST, params });
    assert.strictEqual(gateway.chamadas.length, 1);
    const { envelope } = gateway.chamadas[0];
    assert.deepStrictEqual(Object.keys(envelope.query).sort(), ["access_token", "partner_id", "shop_id", "sign", "timestamp"]);
    assert.deepStrictEqual(envelope.body, params);
    assert.strictEqual(envelope.method, "POST");
    assert.strictEqual(envelope.path, PATH_POST);
    console.log("  ✓ POST: só os 5 comuns na query e params inteiros no body");
  }

  // ── 4. sucesso ──
  {
    const config = live();
    const gateway = gatewayFalso(() => ({ status: 200, body: JSON.stringify({ request_id: "rq-4", error: "", warning: "estoque baixo", response: { total_count: 2 } }) }));
    const client = createShopeeBusinessClient({ gateway, now: () => AGORA });
    const r = await client.call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET });
    assert.deepStrictEqual(r, { response: { total_count: 2 }, shopeeRequestId: "rq-4", aviso: "estoque baixo" });

    const sem = await createShopeeBusinessClient({ gateway: gatewayFalso(() => ({ status: 200, body: JSON.stringify({ request_id: "rq-5", error: "" }) })) })
      .call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET });
    assert.strictEqual(sem.response, null, "response null quando ausente");
    assert.strictEqual(sem.shopeeRequestId, "rq-5");
    assert.strictEqual(sem.aviso, null);
    console.log("  ✓ sucesso: { response, shopeeRequestId, aviso }; response null quando ausente e warning vira aviso");
  }

  // ── 5. recusa com HTTP 200 ──
  {
    const config = live();
    const gateway = gatewayFalso(() => ({ status: 200, body: JSON.stringify({ request_id: "rq-recusa", error: "error_param", message: `campo inválido com ${ACCESS} no corpo` }) }));
    const client = createShopeeBusinessClient({ gateway, now: () => AGORA });
    const err = await client.call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET }).then(() => null, (e) => e);
    assert.ok(err instanceof ShopeeBusinessError);
    assert.strictEqual(err.name, "ShopeeBusinessError");
    assert.strictEqual(err.code, CODES.SHOPEE_RECUSOU);
    assert.strictEqual(err.upstreamStatus, 200);
    assert.strictEqual(err.shopeeError, "error_param");
    assert.ok(err.shopeeMessage && err.shopeeMessage.length > 0, "shopeeMessage preenchido");
    assert.strictEqual(err.shopeeRequestId, "rq-recusa");
    assert.ok(!err.shopeeMessage.includes(ACCESS), "sem access_token em shopeeMessage");
    const json = JSON.stringify(err);
    assert.ok(!json.includes(ACCESS), "sem access_token em JSON.stringify(err)");
    assert.strictEqual(JSON.parse(json).shopeeMessage, err.shopeeMessage, "shopeeMessage é enumerável");
    assert.ok(err.message.includes("error_param"));
    console.log("  ✓ error não vazio com HTTP 200 → SHOPEE_API_RECUSOU com metadados e access_token removido");
  }

  // ── 6. upstream 403 com error_auth ──
  {
    const config = live();
    const gateway = gatewayFalso(() => {
      const e = new Error("upstream 403");
      e.upstreamStatus = 403;
      e.upstreamBody = JSON.stringify({ error: "error_auth", message: `Invalid access_token ${ACCESS}`, request_id: "rq-403" });
      throw e;
    });
    const client = createShopeeBusinessClient({ gateway, now: () => AGORA });
    const err = await client.call(config, { shopId: 555, accessToken: ACCESS }, { method: "POST", path: PATH_POST, params: {} }).then(() => null, (e) => e);
    assert.ok(err instanceof ShopeeBusinessError);
    assert.strictEqual(err.code, CODES.SHOPEE_RECUSOU);
    assert.strictEqual(err.upstreamStatus, 403);
    assert.strictEqual(err.diagnostico, "TOKEN_RECUSADO");
    assert.strictEqual(err.shopeeError, "error_auth");
    assert.strictEqual(err.shopeeRequestId, "rq-403");
    assert.ok(!JSON.stringify(err).includes(ACCESS), "corpo da Shopee não vaza token");
    console.log("  ✓ upstream 403 com error_auth/Invalid access_token → SHOPEE_API_RECUSOU + TOKEN_RECUSADO");
  }

  // ── 7. upstream 5xx e corpo não-JSON ──
  {
    const config = live();
    const gw502 = gatewayFalso(() => {
      const e = new Error("upstream 502");
      e.upstreamStatus = 502;
      e.upstreamBody = "<html>bad gateway</html>";
      throw e;
    });
    const err5 = await createShopeeBusinessClient({ gateway: gw502 }).call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET }).then(() => null, (e) => e);
    assert.strictEqual(err5.code, CODES.UPSTREAM_5XX);
    assert.strictEqual(err5.upstreamStatus, 502);

    const gwHtml = gatewayFalso(() => ({ status: 200, body: "<html>ok</html>" }));
    const errHtml = await createShopeeBusinessClient({ gateway: gwHtml }).call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET }).then(() => null, (e) => e);
    assert.strictEqual(errHtml.code, CODES.RESPOSTA_INVALIDA);
    console.log("  ✓ upstream 502 → SHOPEE_API_UPSTREAM_5XX; corpo não-JSON com 200 → SHOPEE_API_RESPOSTA_INVALIDA");
  }

  // ── 8. erros do gateway ──
  {
    const config = live();
    const gwPath = gatewayFalso(() => {
      const e = new Error("path");
      e.code = "PATH_NOT_ALLOWED";
      throw e;
    });
    const errPath = await createShopeeBusinessClient({ gateway: gwPath }).call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET }).then(() => null, (e) => e);
    assert.strictEqual(errPath.code, CODES.GATEWAY);
    assert.strictEqual(errPath.gatewayCode, "PATH_NOT_ALLOWED");
    assert.strictEqual(errPath.diagnostico, "PATH_FORA_DA_ALLOWLIST");

    const gwTimeout = gatewayFalso(() => {
      const e = new Error("timeout");
      e.code = "SHOPEE_GATEWAY_TIMEOUT";
      throw e;
    });
    const errTimeout = await createShopeeBusinessClient({ gateway: gwTimeout }).call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET }).then(() => null, (e) => e);
    assert.strictEqual(errTimeout.code, CODES.TIMEOUT);
    console.log("  ✓ gateway: PATH_NOT_ALLOWED → SHOPEE_API_GATEWAY + PATH_FORA_DA_ALLOWLIST; TIMEOUT → SHOPEE_API_TIMEOUT");
  }

  // ── 9. config inválida não chama o gateway ──
  {
    const gateway = gatewayFalso(() => ({ status: 200, body: okBody() }));
    const client = createShopeeBusinessClient({ gateway, now: () => AGORA });
    const cred = { shopId: 555, accessToken: ACCESS };
    const req = { method: "GET", path: PATH_GET };
    const casos = [
      ["sem config", readLiveConfig("marketing", {})],
      ["config nula", null],
      ["ambiente teste", forjada({ ambiente: "test" })],
      ["transport direct", forjada({ transport: "direct" })],
      ["sem partnerKey", (() => { const c = { ...live() }; Object.defineProperty(c, "partnerKey", { value: "", enumerable: false }); return c; })()],
    ];
    for (const [label, config] of casos) {
      const err = await client.call(config, cred, req).then(() => null, (e) => e);
      assert.ok(err instanceof ShopeeBusinessError, label);
      assert.strictEqual(err.code, CODES.NAO_CONFIGURADO, label);
    }
    assert.strictEqual(gateway.chamadas.length, 0, "gateway NÃO foi chamado");
    console.log("  ✓ config não configurada / ambiente ≠ live / transport ≠ gateway → SHOPEE_API_NAO_CONFIGURADO sem chamar o gateway");
  }

  // ── 10. parâmetros inválidos ──
  {
    const config = live();
    const gateway = gatewayFalso(() => ({ status: 200, body: okBody() }));
    const client = createShopeeBusinessClient({ gateway, now: () => AGORA });
    const cred = { shopId: 555, accessToken: ACCESS };
    const casos = [
      ["path sem / inicial", cred, { method: "GET", path: "api/v2/shop_flash_sale/x" }],
      ["path com maiúscula", cred, { method: "GET", path: "/api/v2/ShopFlashSale/x" }],
      ["path com 3 segmentos", cred, { method: "GET", path: "/api/v2/shop_flash_sale/x/y" }],
      ["shopId 0", { shopId: 0, accessToken: ACCESS }, { method: "GET", path: PATH_GET }],
      ["accessToken vazio", { shopId: 555, accessToken: "" }, { method: "GET", path: PATH_GET }],
      ["GET com objeto", cred, { method: "GET", path: PATH_GET, params: { flash_sale_id: {} } }],
      ["GET com array", cred, { method: "GET", path: PATH_GET, params: { ids: [1] } }],
      ["GET com chave sign", cred, { method: "GET", path: PATH_GET, params: { sign: "x" } }],
    ];
    for (const [label, c, r] of casos) {
      const err = await client.call(config, c, r).then(() => null, (e) => e);
      assert.ok(err instanceof ShopeeBusinessError, label);
      assert.strictEqual(err.code, CODES.PARAMETRO_INVALIDO, label);
    }
    assert.strictEqual(gateway.chamadas.length, 0, "gateway NÃO foi chamado");
    console.log("  ✓ path/shopId/accessToken/valor de GET/chave reservada inválidos → SHOPEE_API_PARAMETRO_INVALIDO sem chamar o gateway");
  }

  // ── 11. diagnósticos ──
  {
    const casos = [
      [null, null, "PATH_NOT_ALLOWED", "PATH_FORA_DA_ALLOWLIST"],
      ["error_auth", "source_ip blocked", null, "IP_NAO_PERMITIDO"],
      ["error_sign", null, null, "ASSINATURA_RECUSADA"],
      ["error_timestamp", null, null, "TIMESTAMP_RECUSADO"],
      ["error_auth", "Invalid access_token", null, "TOKEN_RECUSADO"],
      ["error_api_permission", null, null, "SEM_PERMISSAO"],
      ["error_rate_limit", null, null, "LIMITE_DE_CHAMADAS"],
      [null, "shop on holiday", null, "LOJA_EM_FERIAS"],
      ["shop_banned", null, null, "LOJA_INATIVA"],
      [null, null, null, null],
      ["error_param", "outra coisa", "OUTRO_GATEWAY", null],
    ];
    for (const [shopeeError, shopeeMessage, gatewayCode, esperado] of casos) {
      const label = `${shopeeError || "-"} / ${shopeeMessage || "-"} / ${gatewayCode || "-"}`;
      assert.strictEqual(diagnosticarNegocio(shopeeError, shopeeMessage, gatewayCode), esperado, label);
    }
    for (const chave of Object.keys(DIAGNOSTICOS_NEGOCIO)) {
      assert.ok(typeof DIAGNOSTICOS_NEGOCIO[chave] === "string" && DIAGNOSTICOS_NEGOCIO[chave].length > 0, chave);
    }
    assert.ok(Object.isFrozen(DIAGNOSTICOS_NEGOCIO));
    console.log("  ✓ diagnosticarNegocio: uma regra por caso (mais null) e textos constantes");
  }

  // ── 12. nenhum segredo serializa ──
  {
    const config = live();
    assert.ok(shopeeBusinessClient && typeof shopeeBusinessClient.call === "function", "instância padrão exportada");
    const artefatos = [];
    for (const responder of [
      () => ({ status: 200, body: JSON.stringify({ request_id: "rq-s", error: "", warning: "estoque baixo", response: { ok: true } }) }),
      () => ({ status: 200, body: JSON.stringify({ request_id: "rq-e", error: "error_auth", message: `token ${ACCESS} recusado` }) }),
    ]) {
      const r = await createShopeeBusinessClient({ gateway: gatewayFalso(responder), now: () => AGORA })
        .call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET })
        .then((v) => v, (e) => e);
      artefatos.push(r);
    }
    const gwErro = gatewayFalso(() => {
      const e = new Error("x");
      e.upstreamStatus = 403;
      e.upstreamBody = JSON.stringify({ error: "error_auth", message: `Invalid access_token ${ACCESS}` });
      throw e;
    });
    artefatos.push(await createShopeeBusinessClient({ gateway: gwErro })
      .call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET })
      .then((v) => v, (e) => e));
    for (const artefato of artefatos) semSegredo(JSON.stringify(artefato), "resultado/erro serializado");
    const configJson = JSON.stringify({ ...config });
    semSegredo(configJson, "config espalhada");
    assert.ok(!configJson.includes("partnerKey") && !configJson.includes("chaveCifra"), "segredos da config não são enumeráveis");

    const gwOk = gatewayFalso(() => ({ status: 200, body: okBody() }));
    await createShopeeBusinessClient({ gateway: gwOk, now: () => AGORA }).call(config, { shopId: 555, accessToken: ACCESS }, { method: "GET", path: PATH_GET });
    assert.strictEqual(gwOk.chamadas[0].envelope.query.access_token, ACCESS, "token só no envelope obrigatório ao gateway");
    console.log("  ✓ nenhum segredo em resultados/erros/config (access_token só no envelope obrigatório)");
  }

  console.log("\n✓ shopeeBusinessClient: todos os testes passaram");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
