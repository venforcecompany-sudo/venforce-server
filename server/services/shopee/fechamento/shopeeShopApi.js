// Chamadas Shopee Open Platform v2 de NÍVEL LOJA (shop-level), só LIVE e só
// pelo gateway de IPv4 fixo (mesma regra do OAuth LIVE: o IP do Render não
// está na allowlist da Shopee).
//
// Assinatura shop-level (Open Platform v2):
//   sign = hex(HMAC-SHA256(partner_key, `${partner_id}${path}${timestamp}${access_token}${shop_id}`))
//   query comum: partner_id, timestamp, access_token, shop_id, sign
//
// Somente leitura. Nunca loga partner_key, sign nem access_token. Cada
// tentativa é assinada de novo (timestamp vale ~5 min). Retry só para limite
// de taxa, 5xx e timeout — erros de permissão/token/parâmetro sobem direto.
const crypto = require("crypto");
const { shopeeGatewayClient } = require("../shopeeGatewayClient");

class ShopeeApiError extends Error {
  constructor(code, message, { path = null, shopeeError = null, requestId = null, upstreamStatus = null, retryable = false } = {}) {
    super(message);
    this.name = "ShopeeApiError";
    this.code = code;
    this.path = path;
    this.shopeeError = shopeeError;
    this.requestId = requestId;
    this.upstreamStatus = upstreamStatus;
    this.retryable = retryable;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, path: this.path, shopeeError: this.shopeeError, requestId: this.requestId, upstreamStatus: this.upstreamStatus };
  }
}

const CODES = Object.freeze({
  NAO_CONFIGURADO: "SHOPEE_API_NAO_CONFIGURADO",
  SEM_PERMISSAO: "SHOPEE_API_SEM_PERMISSAO",
  TOKEN_INVALIDO: "SHOPEE_API_TOKEN_INVALIDO",
  LIMITE: "SHOPEE_API_LIMITE",
  PARAMETRO: "SHOPEE_API_PARAMETRO_INVALIDO",
  PEDIDO_NAO_ENCONTRADO: "SHOPEE_API_PEDIDO_NAO_ENCONTRADO",
  GATEWAY_PATH: "SHOPEE_API_PATH_FORA_DA_ALLOWLIST",
  GATEWAY: "SHOPEE_API_GATEWAY",
  UPSTREAM_5XX: "SHOPEE_API_5XX",
  TIMEOUT: "SHOPEE_API_TIMEOUT",
  RESPOSTA_INVALIDA: "SHOPEE_API_RESPOSTA_INVALIDA",
  ERRO_SHOPEE: "SHOPEE_API_ERRO",
});

// Paths usados pelo fechamento. Todos precisam estar em SHOPEE_ALLOWED_PATHS
// do gateway (lista exata, sem curinga).
const PATHS = Object.freeze({
  ORDER_LIST: "/api/v2/order/get_order_list",
  ORDER_DETAIL: "/api/v2/order/get_order_detail",
  ESCROW_DETAIL: "/api/v2/payment/get_escrow_detail",
  ESCROW_DETAIL_BATCH: "/api/v2/payment/get_escrow_detail_batch",
  ESCROW_LIST: "/api/v2/payment/get_escrow_list",
  INCOME_DETAIL: "/api/v2/payment/get_income_detail",
});

const SAFE = /^[A-Za-z0-9_.:-]{1,80}$/;
const safe = (v) => (typeof v === "string" && SAFE.test(v) ? v : null);

function signShop({ partnerId, partnerKey, path, timestamp, accessToken, shopId }) {
  return crypto
    .createHmac("sha256", partnerKey)
    .update(`${partnerId}${path}${timestamp}${accessToken}${shopId}`, "utf8")
    .digest("hex");
}

// Erro curto da Shopee → código interno. A Shopee responde 200/4xx com
// { error, message, request_id }; error "" = sucesso.
function classificarErroShopee(shopeeError, message) {
  const e = String(shopeeError || "").toLowerCase();
  const m = String(message || "").toLowerCase();
  if (/permission|no permission|api_permission|kyc|ashop/.test(e) || /no permission/.test(m)) return CODES.SEM_PERMISSAO;
  if (/access_token|invalid_acceess_token|invalid_access_token|token/.test(e) || /access[_ ]token/.test(m)) return CODES.TOKEN_INVALIDO;
  if (/rate_limit|error_limit|too_many/.test(e)) return CODES.LIMITE;
  if (/order_not_found|not_found/.test(e)) return CODES.PEDIDO_NAO_ENCONTRADO;
  if (/error_auth/.test(e)) return CODES.SEM_PERMISSAO;
  if (/param|invalid/.test(e)) return CODES.PARAMETRO;
  return CODES.ERRO_SHOPEE;
}

function parseJson(raw) {
  try {
    const d = JSON.parse(raw);
    return d && typeof d === "object" ? d : null;
  } catch {
    return null;
  }
}

function interpretar(path, status, raw) {
  const data = parseJson(raw);
  const meta = {
    path,
    upstreamStatus: status,
    shopeeError: safe(data && data.error),
    requestId: safe(data && data.request_id),
  };
  if (status >= 500) throw new ShopeeApiError(CODES.UPSTREAM_5XX, `Shopee falhou (${status}) em ${path}.`, { ...meta, retryable: true });
  if (!data) throw new ShopeeApiError(CODES.RESPOSTA_INVALIDA, `Resposta inesperada da Shopee em ${path}.`, meta);
  if (status >= 400 || (typeof data.error === "string" && data.error !== "")) {
    const code = classificarErroShopee(data.error, data.message);
    throw new ShopeeApiError(code, `Shopee recusou ${path}${meta.shopeeError ? ` (${meta.shopeeError})` : ""}.`, { ...meta, retryable: code === CODES.LIMITE });
  }
  return { data, requestId: meta.requestId };
}

// tokenProvider(): Promise<{ accessToken, shopId }> — lido do grant da Conta.
function createShopeeShopApi({ config, tokenProvider, gateway = shopeeGatewayClient, now = Date.now, esperar = null, maxTentativas = 3 } = {}) {
  if (!config || !config.configured || !config.partnerKey || config.ambiente !== "live" || config.transport !== "gateway") {
    throw new ShopeeApiError(CODES.NAO_CONFIGURADO, "App Shopee LIVE não configurado (ou transporte não é o gateway).");
  }
  if (typeof tokenProvider !== "function") throw new TypeError("tokenProvider obrigatório");
  const dormir = esperar || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const chamadas = [];

  async function tentar(method, path, query, body) {
    const { accessToken, shopId, app } = await tokenProvider();
    // Token de um app nunca é assinado com o Partner Key de outro.
    if (!app || app !== config.app) {
      throw new ShopeeApiError(CODES.NAO_CONFIGURADO, `Grant do app "${app || "?"}" não pode ser usado com a config do app "${config.app}".`);
    }
    const timestamp = Math.floor(now() / 1000);
    const q = {
      ...query,
      partner_id: String(config.partnerId),
      timestamp: String(timestamp),
      access_token: accessToken,
      shop_id: String(shopId),
      sign: signShop({ partnerId: config.partnerId, partnerKey: config.partnerKey, path, timestamp, accessToken, shopId }),
    };
    let status;
    let raw;
    try {
      const r = await gateway.forward({ method, path, query: q, body: method === "POST" ? body : undefined }, { timeoutMs: config.timeoutMs });
      status = r.status;
      raw = r.body;
    } catch (err) {
      if (err && Number.isInteger(err.upstreamStatus)) {
        status = err.upstreamStatus;
        raw = err.upstreamBody || "";
      } else {
        const gw = safe(err && err.code) || "ERRO";
        if (/PATH_NOT_ALLOWED/.test(gw)) throw new ShopeeApiError(CODES.GATEWAY_PATH, `Gateway não libera ${path} (incluir em SHOPEE_ALLOWED_PATHS).`, { path });
        if (/TIMEOUT/.test(gw)) throw new ShopeeApiError(CODES.TIMEOUT, `Gateway/Shopee não respondeu em ${path}.`, { path, retryable: true });
        throw new ShopeeApiError(CODES.GATEWAY, `Falha no gateway Shopee (${gw}) em ${path}.`, { path });
      }
    }
    return interpretar(path, status, raw);
  }

  async function call(path, { method = "GET", query = {}, body } = {}) {
    let ultimo;
    for (let tentativa = 1; tentativa <= maxTentativas; tentativa += 1) {
      const inicio = Date.now();
      try {
        const r = await tentar(method, path, query, body);
        chamadas.push({ path, method, ok: true, tentativa, ms: Date.now() - inicio, requestId: r.requestId });
        return r.data;
      } catch (err) {
        ultimo = err;
        chamadas.push({ path, method, ok: false, tentativa, ms: Date.now() - inicio, code: err && err.code, shopeeError: err && err.shopeeError, requestId: err && err.requestId });
        if (!(err instanceof ShopeeApiError) || !err.retryable || tentativa === maxTentativas) throw err;
        await dormir(1000 * 2 ** (tentativa - 1));
      }
    }
    throw ultimo;
  }

  return { call, chamadas };
}

module.exports = { createShopeeShopApi, signShop, classificarErroShopee, interpretar, ShopeeApiError, CODES, PATHS };
