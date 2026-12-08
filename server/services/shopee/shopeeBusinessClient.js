// Cliente de NEGÓCIO da Shopee v2 (api_type=Shop) para o app LIVE "marketing".
// Só existe caminho pelo gateway de IPv4 fixo: a assinatura Shopee vai pronta
// na query e o access_token nunca sai do escopo da chamada.
//
// Assinatura: sign = hex(HMAC-SHA256(partner_key, partner_id+api_path+timestamp
// +access_token+shop_id)). GET: negócio vai na query; POST: negócio vai no body.
// Sem retry e sem console: nada de token, sign, query, body ou resposta vaza.
const crypto = require("crypto");
const { shopeeGatewayClient } = require("./shopeeGatewayClient");

const CODES = Object.freeze({
  NAO_CONFIGURADO: "SHOPEE_API_NAO_CONFIGURADO",
  PARAMETRO_INVALIDO: "SHOPEE_API_PARAMETRO_INVALIDO",
  TIMEOUT: "SHOPEE_API_TIMEOUT",
  REDIRECT_BLOQUEADO: "SHOPEE_API_REDIRECT_BLOQUEADO",
  GATEWAY: "SHOPEE_API_GATEWAY",
  UPSTREAM_5XX: "SHOPEE_API_UPSTREAM_5XX",
  RESPOSTA_INVALIDA: "SHOPEE_API_RESPOSTA_INVALIDA",
  SHOPEE_RECUSOU: "SHOPEE_API_RECUSOU",
});

const DIAGNOSTICOS_NEGOCIO = Object.freeze({
  PATH_FORA_DA_ALLOWLIST: "O gateway de IP fixo não libera este endpoint: incluir o path em SHOPEE_ALLOWED_PATHS no gateway.",
  IP_NAO_PERMITIDO: "IP de saída recusado pela Shopee: confira a allowlist de IP do app no Open Platform.",
  ASSINATURA_RECUSADA: "Assinatura recusada: confira Partner ID/Key do app LIVE e o host da API.",
  TIMESTAMP_RECUSADO: "Timestamp recusado: relógio do servidor fora do horário.",
  TOKEN_RECUSADO: "access_token recusado: rode o refresh manual da Conta em Shopee LIVE ou autorize a loja de novo.",
  SEM_PERMISSAO: "O app ou a loja não tem permissão para este recurso (módulo Marketing/ShopFlashSale).",
  LIMITE_DE_CHAMADAS: "Limite de chamadas da Shopee atingido: tente mais tarde.",
  LOJA_EM_FERIAS: "A loja está em modo férias na Shopee.",
  LOJA_INATIVA: "A loja está inativa ou bloqueada na Shopee.",
});

const COMUNS = new Set(["partner_id", "timestamp", "access_token", "shop_id", "sign"]);
const SAFE = /^[A-Za-z0-9_.:-]{1,64}$/;
const SAFE_GATEWAY = /^[A-Z0-9_]{1,64}$/;
const PATH_VALIDO = /^\/api\/v2\/[a-z_]+\/[a-z_]+$/;

const safe = (v) => (typeof v === "string" && SAFE.test(v) ? v : null);

// Reduz a mensagem livre da Shopee ao que pode ir ao operador: sem o
// access_token da chamada, sem runs longos (possíveis tokens), só caracteres
// comuns e no máximo 200. Sem `token`, ainda aplica a redução genérica.
function mensagemSegura(mensagem, accessToken) {
  if (typeof mensagem !== "string" || !mensagem) return null;
  let m = mensagem.slice(0, 300);
  if (typeof accessToken === "string" && accessToken) m = m.split(accessToken).join("[redacted]");
  m = m.replace(/[A-Za-z0-9_-]{24,}/g, "[redacted]");
  m = m.replace(/[^\w .,:;'()\/\[\]{}=<>%+\-À-ÿ]/g, "");
  m = m.slice(0, 200).trim();
  return m || null;
}

// Regras em ordem; casa com a seção 1.5 do CONTRATOS.md.
function diagnosticarNegocio(shopeeError, shopeeMessage, gatewayCode) {
  if (gatewayCode === "PATH_NOT_ALLOWED") return "PATH_FORA_DA_ALLOWLIST";
  const texto = `${shopeeError || ""} ${shopeeMessage || ""}`;
  if (/source_ip|\bip\b|whitelist|allowlist/i.test(texto)) return "IP_NAO_PERMITIDO";
  if (/error_sign|wrong sign/i.test(texto)) return "ASSINATURA_RECUSADA";
  if (/timestamp/i.test(texto)) return "TIMESTAMP_RECUSADO";
  if (/access_token|acceess_token|invalid_acceess_token/i.test(texto)) return "TOKEN_RECUSADO";
  if (/permission|premission|error_api_permission|shop_no_linked|partner_shop_no_link/i.test(texto)) return "SEM_PERMISSAO";
  if (/error_rate_limit|error_limit|too many/i.test(texto)) return "LIMITE_DE_CHAMADAS";
  if (/holiday/i.test(texto)) return "LOJA_EM_FERIAS";
  if (/shop_inactive|shop_banned/i.test(texto)) return "LOJA_INATIVA";
  return null;
}

// `shopeeMessage` chega já reduzido pelo chamador (que conhece o access_token);
// o construtor aplica a redução genérica de novo como defesa em profundidade.
class ShopeeBusinessError extends Error {
  constructor(code, message, { upstreamStatus = null, shopeeError = null, shopeeMessage = null, shopeeRequestId = null, gatewayCode = null } = {}) {
    super(message);
    this.name = "ShopeeBusinessError";
    this.code = code;
    this.upstreamStatus = Number.isInteger(upstreamStatus) ? upstreamStatus : null;
    this.shopeeError = safe(shopeeError);
    this.shopeeMessage = mensagemSegura(shopeeMessage);
    this.shopeeRequestId = safe(shopeeRequestId);
    this.gatewayCode = safe(gatewayCode);
    this.diagnostico = diagnosticarNegocio(this.shopeeError, this.shopeeMessage, this.gatewayCode);
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      upstreamStatus: this.upstreamStatus,
      shopeeError: this.shopeeError,
      shopeeMessage: this.shopeeMessage,
      shopeeRequestId: this.shopeeRequestId,
      gatewayCode: this.gatewayCode,
      diagnostico: this.diagnostico,
    };
  }
}

function signShop({ partnerId, partnerKey, path, timestamp, accessToken, shopId }) {
  return crypto.createHmac("sha256", partnerKey).update(`${partnerId}${path}${timestamp}${accessToken}${shopId}`, "utf8").digest("hex");
}

function parseJson(raw) {
  try {
    const data = JSON.parse(raw);
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function ehObjetoSimples(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function createShopeeBusinessClient({ gateway = shopeeGatewayClient, now = Date.now } = {}) {
  async function call(config, credencial, requisicao) {
    if (!config || config.configured !== true || config.ambiente !== "live" || config.transport !== "gateway" || !config.partnerKey) {
      throw new ShopeeBusinessError(CODES.NAO_CONFIGURADO, "Chamada de negócio Shopee exige app LIVE via gateway.");
    }

    const shopId = credencial && credencial.shopId;
    const accessToken = credencial && credencial.accessToken;
    if (!Number.isSafeInteger(shopId) || shopId <= 0 || typeof accessToken !== "string" || !accessToken) {
      throw new ShopeeBusinessError(CODES.PARAMETRO_INVALIDO, "Credencial Shopee inválida.");
    }

    const req = requisicao && typeof requisicao === "object" ? requisicao : {};
    const method = req.method;
    const path = req.path;
    if (method !== "GET" && method !== "POST") {
      throw new ShopeeBusinessError(CODES.PARAMETRO_INVALIDO, "Método deve ser GET ou POST.");
    }
    if (typeof path !== "string" || !PATH_VALIDO.test(path)) {
      throw new ShopeeBusinessError(CODES.PARAMETRO_INVALIDO, "Path fora do padrão /api/v2/<modulo>/<endpoint>.");
    }
    const params = req.params === undefined ? {} : req.params;
    if (!ehObjetoSimples(params)) {
      throw new ShopeeBusinessError(CODES.PARAMETRO_INVALIDO, "params deve ser um objeto simples.");
    }
    if (method === "GET") {
      for (const [chave, valor] of Object.entries(params)) {
        if (COMUNS.has(chave)) {
          throw new ShopeeBusinessError(CODES.PARAMETRO_INVALIDO, "Chave de negócio não pode sobrescrever parâmetro comum.");
        }
        if (valor === undefined) continue;
        const tipo = typeof valor;
        if (tipo !== "string" && tipo !== "boolean" && !(tipo === "number" && Number.isFinite(valor))) {
          throw new ShopeeBusinessError(CODES.PARAMETRO_INVALIDO, "Valor de GET deve ser string, boolean ou número finito.");
        }
      }
    }

    const timestamp = Math.floor(now() / 1000);
    const sign = signShop({ partnerId: config.partnerId, partnerKey: config.partnerKey, path, timestamp, accessToken, shopId });
    const query = {
      partner_id: String(config.partnerId),
      timestamp: String(timestamp),
      access_token: accessToken,
      shop_id: String(shopId),
      sign,
    };
    if (method === "GET") {
      for (const [chave, valor] of Object.entries(params)) {
        if (valor !== undefined) query[chave] = String(valor);
      }
    }
    const envelope = { method, path, query };
    if (method === "POST") envelope.body = params;

    let status;
    let raw;
    try {
      const r = await gateway.forward(envelope, { timeoutMs: config.timeoutMs });
      status = r && r.status;
      raw = r && r.body;
    } catch (err) {
      if (err && Number.isInteger(err.upstreamStatus)) {
        status = err.upstreamStatus;
        raw = err.upstreamBody || "";
      } else {
        const gatewayCode = err && typeof err.code === "string" && SAFE_GATEWAY.test(err.code) ? err.code : null;
        if (gatewayCode && /TIMEOUT/.test(gatewayCode)) {
          throw new ShopeeBusinessError(CODES.TIMEOUT, `Gateway/Shopee não respondeu (${gatewayCode}).`);
        }
        if (gatewayCode && /REDIRECT/.test(gatewayCode)) {
          throw new ShopeeBusinessError(CODES.REDIRECT_BLOQUEADO, "Redirecionamento bloqueado na chamada Shopee.");
        }
        if (gatewayCode === "SHOPEE_GATEWAY_NAO_CONFIGURADO") {
          throw new ShopeeBusinessError(CODES.NAO_CONFIGURADO, "Gateway Shopee não configurado.");
        }
        throw new ShopeeBusinessError(CODES.GATEWAY, `Falha no gateway Shopee${gatewayCode ? ` (${gatewayCode})` : ""}.`, { gatewayCode });
      }
    }

    if (!Number.isInteger(status)) {
      throw new ShopeeBusinessError(CODES.RESPOSTA_INVALIDA, "Gateway devolveu status inesperado.");
    }
    if (status >= 500) {
      throw new ShopeeBusinessError(CODES.UPSTREAM_5XX, `Shopee falhou (${status}).`, { upstreamStatus: status });
    }
    const data = parseJson(raw);
    if (!data) {
      throw new ShopeeBusinessError(CODES.RESPOSTA_INVALIDA, `Shopee devolveu resposta inválida (${status}).`, { upstreamStatus: status });
    }

    const shopeeError = data.error;
    const shopeeMessage = mensagemSegura(data.message, accessToken);
    const shopeeRequestId = safe(data.request_id);
    if ((typeof data.error === "string" && data.error !== "") || status >= 400) {
      throw new ShopeeBusinessError(
        CODES.SHOPEE_RECUSOU,
        `Shopee recusou a chamada (${safe(shopeeError) || "erro"}).`,
        { upstreamStatus: status, shopeeError, shopeeMessage, shopeeRequestId },
      );
    }
    if (status < 200 || status >= 300) {
      throw new ShopeeBusinessError(CODES.RESPOSTA_INVALIDA, `Status inesperado da Shopee (${status}).`, {
        upstreamStatus: status,
        shopeeError,
        shopeeMessage,
        shopeeRequestId,
      });
    }

    return {
      response: data.response === undefined ? null : data.response,
      shopeeRequestId,
      aviso: typeof data.warning === "string" && data.warning ? mensagemSegura(data.warning, accessToken) : null,
    };
  }

  return { call };
}

const shopeeBusinessClient = createShopeeBusinessClient();

module.exports = {
  createShopeeBusinessClient,
  shopeeBusinessClient,
  signShop,
  ShopeeBusinessError,
  CODES,
  DIAGNOSTICOS_NEGOCIO,
  diagnosticarNegocio,
};
