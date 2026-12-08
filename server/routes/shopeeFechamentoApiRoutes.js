// Montado em server/index.js: app.use("/financeiro", shopeeFechamentoApiRoutes).
// Homologação: admin + carteira + Conta piloto (SHOPEE_FECHAMENTO_API_CONTAS no serviço).
const express = require("express");
const { authMiddleware, requireAdmin } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");
const controller = require("../controllers/shopeeFechamentoApiController");

const router = express.Router();
const guardas = [authMiddleware, requireAdmin, requireAutomacoesAccess, requireClienteNaCarteira("cliente")];

router.get("/:cliente/shopee/fechamento-api/status", ...guardas, controller.status);
router.post("/:cliente/shopee/fechamento-api", express.json({ limit: "64kb" }), ...guardas, controller.gerar);

module.exports = router;
