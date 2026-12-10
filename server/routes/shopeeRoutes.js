const express = require("express");
const { authMiddleware, requireAdmin } = require("../middlewares/authMiddleware");
const {
  callbackShopeeController,
  iniciarAutorizacaoTestController,
  statusTestController,
  iniciarAutorizacaoLiveController,
  statusLiveController,
  gerarLinksLiveController,
  contasLiveController,
  refreshLiveController,
} = require("../controllers/shopeeController");
const jornada = require("../controllers/shopeeJornadaController");

const router = express.Router();

router.get("/callback", callbackShopeeController);
// OAuth Shopee de TESTE: só admin gera link de autorização e vê o status.
router.post("/test/autorizar", authMiddleware, requireAdmin, iniciarAutorizacaoTestController);
router.get("/test/status", authMiddleware, requireAdmin, statusTestController);
// OAuth Shopee LIVE (grant por Conta): só admin nesta fase.
router.post("/live/autorizar", authMiddleware, requireAdmin, iniciarAutorizacaoLiveController);
router.get("/live/status", authMiddleware, requireAdmin, statusLiveController);
// Operação LIVE: lista de Contas Shopee, links em lote (state novo por Conta) e
// refresh manual do grant. Nada disso devolve token.
router.get("/live/contas", authMiddleware, requireAdmin, contasLiveController);
router.post("/live/links", authMiddleware, requireAdmin, gerarLinksLiveController);
router.post("/live/refresh", authMiddleware, requireAdmin, refreshLiveController);
// Autorização unificada (link único por Conta para marketing + erp + produto).
// Admin: gerar/consultar/revogar. O link só aparece na resposta da geração.
router.get("/live/jornadas", authMiddleware, requireAdmin, jornada.resumoAdminController);
router.get("/live/jornada", authMiddleware, requireAdmin, jornada.statusAdminController);
router.post("/live/jornada", authMiddleware, requireAdmin, jornada.gerarAdminController);
router.post("/live/jornada/revogar", authMiddleware, requireAdmin, jornada.revogarAdminController);
// Público (lojista, sem login): token no #fragmento do link; rate limit e
// headers de segurança no controller.
router.get("/conectar", jornada.paginaPublicaController);
router.post("/conectar/estado", jornada.estadoPublicoController);
router.post("/conectar/continuar", jornada.continuarPublicoController);

module.exports = router;
