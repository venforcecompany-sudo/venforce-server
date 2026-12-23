// server/routes/financeiroComparativoRoutes.js
// Montado pelo orquestrador em server/index.js: app.use("/financeiro", ...).
// Só a leitura do comparativo de meses; a análise por IA tem rota própria.
const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");
const controller = require("../controllers/financeiroComparativoController");

const router = express.Router();

router.get(
  "/:cliente/comparativo",
  authMiddleware,
  requireAutomacoesAccess,
  requireClienteNaCarteira("cliente"),
  controller.comparativo
);

module.exports = router;
