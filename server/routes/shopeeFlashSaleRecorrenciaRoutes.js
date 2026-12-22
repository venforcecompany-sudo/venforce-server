// Rotas da recorrência diária Shopee. Prefixo: /shopee/live/flash-sale.
// Todas exigem papéis com acesso às automações (admin, user, membro) via
// requireAutomacoesAccess. Execução real NÃO tem rota: só o worker (flag default off).
const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

function createShopeeFlashSaleRecorrenciaRouter({ controller, auth = [authMiddleware, requireAutomacoesAccess] } = {}) {
  const ctrl = controller || require("../controllers/shopeeFlashSaleRecorrenciaController").createShopeeFlashSaleRecorrenciaController();
  const guardas = Array.isArray(auth) ? auth : [auth];
  const router = express.Router();

  router.get("/contas/:contaId/recorrencia", ...guardas, ctrl.obterConfig);
  router.put("/contas/:contaId/recorrencia", ...guardas, ctrl.salvarConfig);
  router.post("/contas/:contaId/recorrencia/pausa", ...guardas, ctrl.pausar);
  router.post("/contas/:contaId/recorrencia/previa", ...guardas, ctrl.previa);
  router.get("/contas/:contaId/recorrencia/historico", ...guardas, ctrl.historico);

  return router;
}

const router = createShopeeFlashSaleRecorrenciaRouter();
module.exports = router;
module.exports.createShopeeFlashSaleRecorrenciaRouter = createShopeeFlashSaleRecorrenciaRouter;
