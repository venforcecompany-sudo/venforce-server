// Access token LIVE da Conta, decifrado só em memória, SOMENTE LEITURA.
//
// Não renova: o refresh tem dono (refreshGrantLive, com lock por loja e
// rotação do refresh_token). Aqui um token vencido vira erro claro, para quem
// opera rodar o refresh manual (POST /shopee/live/refresh) ou o worker.
// Não roda ensureSchema (nada de DDL num caminho de leitura).
const pool = require("../../../config/database");
const { decifrar } = require("../shopeeTokenCrypto");
const { ShopeeApiError, CODES } = require("./shopeeShopApi");

const MARGEM_MS = 2 * 60 * 1000;

// `app` é obrigatório: cada app tem o seu grant (o fechamento usa SÓ o erp).
async function lerGrantLive(clienteContaId, { app, db = pool } = {}) {
  if (!app) throw new TypeError("app obrigatório");
  const r = await db.query(
    `SELECT id, shop_id, status, access_token_enc, access_token_expires_at
       FROM shopee_grants
      WHERE cliente_conta_id = $1 AND ambiente = 'live' AND app = $2`,
    [clienteContaId, app]
  );
  return r.rows[0] || null;
}

// Devolve uma função tokenProvider para createShopeeShopApi. O grant é lido
// uma vez (cache) e conferido a cada uso contra o vencimento.
function criarTokenProvider(clienteContaId, { app, chaveCifra, db = pool, now = Date.now } = {}) {
  if (!app) throw new TypeError("app obrigatório");
  let cache = null;
  return async function tokenProvider() {
    if (!cache) {
      const g = await lerGrantLive(clienteContaId, { app, db });
      if (!g) throw new ShopeeApiError(CODES.TOKEN_INVALIDO, `Esta Conta não tem grant Shopee LIVE do app ${app}. Autorize a loja nesse app.`);
      if (g.status !== "active") throw new ShopeeApiError(CODES.TOKEN_INVALIDO, "O grant Shopee desta Conta não está ativo. Autorize a loja de novo.");
      if (!chaveCifra) throw new ShopeeApiError(CODES.NAO_CONFIGURADO, "Chave de cifra dos tokens Shopee não configurada.");
      const shopId = Number(g.shop_id);
      let accessToken;
      try {
        accessToken = decifrar(g.access_token_enc, { ambiente: "live", app, shopId, tipo: "access" }, chaveCifra);
      } catch {
        throw new ShopeeApiError(CODES.TOKEN_INVALIDO, "access_token gravado não pôde ser decifrado (chave trocada?).");
      }
      cache = { shopId, expiraEm: new Date(g.access_token_expires_at).getTime() };
      Object.defineProperty(cache, "accessToken", { value: accessToken, enumerable: false });
    }
    if (!(cache.expiraEm - MARGEM_MS > now())) {
      throw new ShopeeApiError(CODES.TOKEN_INVALIDO, "access_token Shopee vencido. Rode o refresh do grant (POST /shopee/live/refresh) e tente de novo.");
    }
    return { accessToken: cache.accessToken, shopId: cache.shopId, app };
  };
}

module.exports = { criarTokenProvider, lerGrantLive };
