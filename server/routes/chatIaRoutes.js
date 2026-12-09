// server/routes/chatIaRoutes.js
// Chat de IA interno (somente leitura). Montado em /chat-ia no server/index.js.
// Gate de papel = requireAutomacoesAccess (admin|user|membro); a carteira é
// aplicada por cliente dentro do executor de tools (services/chatIa).

const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const controller = require("../controllers/chatIaController");

const router = express.Router();

// Limite por processo (não compartilhado entre instâncias), em memória, no
// molde de limitarTrocaSenha (meRoutes.js). Conta toda mensagem na janela.
const mensagensPorUsuario = new Map();
const JANELA_MS = 60 * 1000;
const MAX_MENSAGENS_JANELA = 10;
const MAX_CONTAS_LIMITER = 10000;

function limitarMensagensChat(req, res, next) {
  const agora = Date.now();
  for (const [id, entrada] of mensagensPorUsuario) {
    if (entrada.expira <= agora) mensagensPorUsuario.delete(id);
  }
  const id = String(req.user.id);
  let entrada = mensagensPorUsuario.get(id);
  if (!entrada || entrada.expira <= agora) entrada = { quantidade: 0, expira: agora + JANELA_MS };
  if (entrada.quantidade >= MAX_MENSAGENS_JANELA) {
    mensagensPorUsuario.set(id, entrada);
    res.set("Retry-After", String(Math.max(1, Math.ceil((entrada.expira - agora) / 1000))));
    return res.status(429).json({ ok: false, code: "LIMITE_MENSAGENS_CHAT", erro: "Muitas mensagens em pouco tempo. Aguarde um pouco." });
  }
  if (!entrada.quantidade && !mensagensPorUsuario.has(id) && mensagensPorUsuario.size >= MAX_CONTAS_LIMITER) {
    res.set("Retry-After", "60");
    return res.status(503).json({ ok: false, code: "CAPACIDADE_LIMITADOR_CHAT", erro: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
  }
  entrada.quantidade += 1;
  mensagensPorUsuario.set(id, entrada);
  return next();
}

router.get("/status", authMiddleware, requireAutomacoesAccess, controller.status);

router.post("/mensagens", authMiddleware, requireAutomacoesAccess, limitarMensagensChat, controller.mensagens);

router._limitarMensagensChat = limitarMensagensChat;
router._mensagensPorUsuario = mensagensPorUsuario;

module.exports = router;
