// Rotas de cupons (Mercado Livre + Shopee): leitura + escrita em dois passos.
// Prefixo de montagem: /api/cupons (feito em server/index.js pelo orquestrador).
// Papel: admin|user|membro (requireAutomacoesAccess). SEM guard de carteira
// (ADENDO D2: qualquer membro em qualquer carteira — decisão do Vitor).
// O body JSON vem do express.json() global do index.js (antes deste router).
const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

function createCuponsRouter({ controller, auth = [authMiddleware, requireAutomacoesAccess] } = {}) {
  // Controller padrão é preguiçoso por dentro (conta/serviços/adaptadores
  // resolvidos só na 1ª requisição), então este módulo carrega sem os serviços
  // de marketplace.
  const ctrl = controller || require("../controllers/cuponsController").createCuponsController();
  const guardas = Array.isArray(auth) ? auth : [auth];
  const router = express.Router();

  router.get("/contas/:clienteContaId/status", ...guardas, ctrl.status);
  router.get("/contas/:clienteContaId/desempenho", ...guardas, ctrl.desempenho);
  router.get("/contas/:clienteContaId/cupons", ...guardas, ctrl.listar);
  router.get("/contas/:clienteContaId/cupons/:cupomId", ...guardas, ctrl.detalhe);
  router.post("/contas/:clienteContaId/preparar", ...guardas, ctrl.preparar);
  router.post("/contas/:clienteContaId/executar", ...guardas, ctrl.executar);

  return router;
}

const router = createCuponsRouter();
module.exports = router;
module.exports.createCuponsRouter = createCuponsRouter;
