// Rotas das ofertas relâmpago (ShopFlashSale) da Shopee LIVE.
// Prefixo de montagem: /shopee/live/flash-sale. Todas exigem papéis com acesso
// às automações (admin, user, membro) via requireAutomacoesAccess.
const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

function createShopeeFlashSaleRouter({ controller, auth = [authMiddleware, requireAutomacoesAccess] } = {}) {
  // Controller padrão também é preguiçoso por dentro (service criado na 1ª
  // requisição), então este módulo carrega sem os arquivos dos agentes A/B.
  const ctrl = controller || require("../controllers/shopeeFlashSaleController").createShopeeFlashSaleController();
  const guardas = Array.isArray(auth) ? auth : [auth];
  const router = express.Router();

  router.get("/contas/:contaId/autorizacao", ...guardas, ctrl.statusAutorizacao);
  router.get("/contas/:contaId/ofertas", ...guardas, ctrl.listarOfertas);
  router.get("/contas/:contaId/ofertas/:flashSaleId", ...guardas, ctrl.obterOferta);
  router.get("/contas/:contaId/ofertas/:flashSaleId/itens", ...guardas, ctrl.listarItensOferta);
  router.get("/contas/:contaId/horarios", ...guardas, ctrl.listarHorarios);
  router.get("/contas/:contaId/criterios", ...guardas, ctrl.obterCriteriosItens);
  router.post("/contas/:contaId/ofertas", ...guardas, ctrl.criarOferta);
  router.post("/contas/:contaId/ofertas/:flashSaleId/itens", ...guardas, ctrl.adicionarItens);
  router.post("/contas/:contaId/ofertas/:flashSaleId/status", ...guardas, ctrl.atualizarStatusOferta);
  router.post("/contas/:contaId/ofertas/:flashSaleId/itens/atualizar", ...guardas, ctrl.atualizarItens);
  router.post("/contas/:contaId/ofertas/:flashSaleId/excluir", ...guardas, ctrl.excluirOferta);
  router.post("/contas/:contaId/ofertas/:flashSaleId/itens/excluir", ...guardas, ctrl.excluirItens);

  return router;
}

const router = createShopeeFlashSaleRouter();
module.exports = router;
module.exports.createShopeeFlashSaleRouter = createShopeeFlashSaleRouter;
