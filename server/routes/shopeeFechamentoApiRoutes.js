// Montado em server/index.js: app.use("/financeiro", shopeeFechamentoApiRoutes).
// Guardas, nesta ordem:
//   1. auth;
//   2. quem: admin sempre; gestor (role user/membro) SÓ com
//      SHOPEE_FECHAMENTO_API_GESTORES=true E a carteira aplicada
//      (SQUADS_ENFORCEMENT) — com a carteira desligada um interno veria
//      qualquer cliente, então o gestor fica de fora. Flag desligada =
//      admin-only, como antes;
//   3. requireAutomacoesAccess (mesmo gate de role do Financeiro);
//   4. carteira: o cliente da URL precisa estar na carteira do usuário;
//   5. no serviço: a Conta é do cliente, é Shopee, está ativa e está na
//      allowlist do piloto (SHOPEE_FECHAMENTO_API_CONTAS, sem curinga).
const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");
const { isEnforcementEnabled } = require("../config/squadsEnforcement");
const controllerPadrao = require("../controllers/shopeeFechamentoApiController");

function gestoresLiberados(env = process.env) {
  return String(env.SHOPEE_FECHAMENTO_API_GESTORES || "").trim().toLowerCase() === "true";
}

// Substitui o requireAdmin puro: o gestor só passa com a flag ligada, e mesmo
// assim continua sujeito à carteira (próxima guarda) e à allowlist (serviço).
function requireAcessoFechamentoShopeeApi(req, res, next, { env = process.env, carteiraAplicada = isEnforcementEnabled } = {}) {
  const role = String((req.user && req.user.role) || "").toLowerCase();
  if (role === "admin") return next();
  if (gestoresLiberados(env) && (role === "user" || role === "membro")) {
    if (carteiraAplicada()) return next();
    return res.status(403).json({
      ok: false,
      erro: "Fechamento Shopee via API para gestores exige a carteira aplicada (SQUADS_ENFORCEMENT).",
      code: "FECHAMENTO_API_CARTEIRA_DESLIGADA",
    });
  }
  return res.status(403).json({
    ok: false,
    erro: "Fechamento Shopee via API em homologação: restrito a administradores.",
    code: "FECHAMENTO_API_SO_ADMIN",
  });
}

// `autenticar`, `carteira` e `controller` só são trocados em teste.
function criarRouter({ env = process.env, carteiraAplicada = isEnforcementEnabled, autenticar = authMiddleware, carteira = requireClienteNaCarteira("cliente"), controller = controllerPadrao } = {}) {
  const router = express.Router();
  const guardas = [
    autenticar,
    function acessoFechamentoShopeeApi(req, res, next) { return requireAcessoFechamentoShopeeApi(req, res, next, { env, carteiraAplicada }); },
    requireAutomacoesAccess,
    carteira,
  ];
  router.get("/:cliente/shopee/fechamento-api/status", ...guardas, controller.status);
  router.post("/:cliente/shopee/fechamento-api/salvar", express.json({ limit: "64kb" }), ...guardas, controller.salvar);
  router.get("/:cliente/shopee/fechamento-api/calculos/:calculoId", ...guardas, controller.calculo);
  router.post("/:cliente/shopee/fechamento-api", express.json({ limit: "64kb" }), ...guardas, controller.gerar);
  return router;
}

module.exports = criarRouter();
module.exports.criarRouter = criarRouter;
module.exports.requireAcessoFechamentoShopeeApi = requireAcessoFechamentoShopeeApi;
module.exports.gestoresLiberados = gestoresLiberados;
