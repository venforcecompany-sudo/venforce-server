// Central de Integrações (/integracoes). Convive com /integracoes/matriz/status.
// Ordem das guardas: sessão → flag → papel/carteira (no serviço). Com
// CENTRAL_INTEGRACOES_ENABLED desligada só /config responde, dizendo que está
// desligada; as demais rotas respondem 404 como se não existissem.
const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { centralIntegracoesHabilitada } = require("../config/centralIntegracoes");
const { podeUsarPainel } = require("../services/painelContas/painelContasAcesso");
const { ehAdmin } = require("../services/squads/authorizationService");
const { criarServico, ErroCentral } = require("../services/integracoesCentral/service");
const { extrairIp } = require("../services/activityLogService");

function servicoPadrao() {
  return criarServico({
    db: require("../config/database"),
    jornada: require("../controllers/shopeeJornadaController"),
    renovar: require("../controllers/shopeeController").refreshLiveController,
    jornadaRepo: require("../services/shopee/shopeeAutorizacaoJornada").createJornadaRepository(),
  });
}

function createRouter({ servico = servicoPadrao(), authenticate = authMiddleware, habilitada = centralIntegracoesHabilitada, logger = console } = {}) {
  const router = express.Router();
  const semCache = (req, res, next) => { res.set("Cache-Control", "no-store"); next(); };
  const flag = (req, res, next) => (habilitada() ? next() : res.status(404).json({ ok: false, code: "INTEGRACOES_DESABILITADA", erro: "Rota não encontrada." }));
  const responder = (fn) => async (req, res) => {
    try {
      res.json({ ok: true, ...(await fn(req)) });
    } catch (e) {
      if (e instanceof ErroCentral) return res.status(e.statusCode).json({ ok: false, code: e.code, erro: e.message });
      logger.error(`[central-integracoes] ${req.method} ${req.route?.path}: ${e.code || e.name || "ERRO"}`);
      return res.status(500).json({ ok: false, code: "ERRO_INTERNO", erro: "Não foi possível consultar as integrações agora." });
    }
  };
  const guardas = [semCache, authenticate, flag];
  const corpo = express.json({ limit: "8kb" });
  const agir = (fn) => responder((req) => fn({ body: req.body, user: req.user, headers: req.headers, socket: req.socket, ip: extrairIp(req) }, req.params.contaId, req.params.app));

  router.get("/config", semCache, authenticate, (req, res) => {
    const acesso = habilitada() && podeUsarPainel(req.user);
    res.json({ ok: true, habilitada: acesso, perfil: acesso ? (ehAdmin(req.user) ? "admin" : "gestor") : null });
  });
  router.get("/estados", ...guardas, responder((req) => servico.estadosCadastro(req.user)));
  router.get("/contas", ...guardas, responder((req) => servico.listarContas(req.user, req.query)));
  router.get("/contas/:contaId", ...guardas, responder((req) => servico.obterConta(req.user, req.params.contaId)));
  router.get("/contas/:contaId/historico", ...guardas, responder((req) => servico.historico(req.user, req.params.contaId)));
  router.get("/pendencias", ...guardas, responder((req) => servico.listarPendencias(req.user, req.query)));
  router.get("/resumo", ...guardas, responder((req) => servico.resumo(req.user, req.query)));
  router.get("/historico", ...guardas, responder((req) => servico.historico(req.user)));
  router.post("/contas/:contaId/loja/validar", ...guardas, corpo, agir(servico.validarLoja));
  router.post("/contas/:contaId/solicitacao", ...guardas, corpo, agir(servico.solicitarAutorizacao));
  // Ações administrativas: o serviço exige admin antes de ler a conta.
  router.post("/contas/:contaId/autorizacao", ...guardas, corpo, agir(servico.gerarAutorizacao));
  router.post("/contas/:contaId/autorizacao/revogar", ...guardas, corpo, agir(servico.revogarAutorizacao));
  router.post("/contas/:contaId/identidade/confirmar", ...guardas, corpo, agir(servico.confirmarIdentidade));
  router.post("/contas/:contaId/apps/:app/renovar", ...guardas, corpo, agir(servico.renovarApp));
  return router;
}

module.exports = { createRouter };
