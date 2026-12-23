// server/routes/financeiroComparativoAnaliseRoutes.js
//
// POST /financeiro/:cliente/comparativo/analise — análise por IA do comparativo
// de meses (somente leitura; nenhuma escrita no banco). Montado em
// /financeiro no server/index.js. A rota GET do comparativo fica no router do
// OC-dados; aqui só existe o POST de análise.
//
// Portões (ordem): authMiddleware → requireAutomacoesAccess →
// requireClienteNaCarteira("cliente") → limitador em memória por usuário.
// Limite: 6 análises por 10 minutos e UMA em andamento por usuário.

const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");
const controller = require("../controllers/financeiroComparativoAnaliseController");

const router = express.Router();

const JANELA_MS = 10 * 60 * 1000;
const MAX_ANALISES_JANELA = 6;
const PRAZO_ANALISE_MS = 75000;
const TRAVA_MAX_MS = 3 * 60 * 1000;

// Mapas em memória (por processo): cota da janela e análise em andamento.
const analisesPorUsuario = new Map();
const analisesEmAndamento = new Map();

function limparExpirados(agora) {
  for (const [id, entrada] of analisesPorUsuario) {
    if (!entrada || entrada.expira <= agora) analisesPorUsuario.delete(id);
  }
  for (const [id, entrada] of analisesEmAndamento) {
    if (!entrada || agora - entrada.iniciadaEm > TRAVA_MAX_MS) analisesEmAndamento.delete(id);
  }
}

function limitarAnalises(req, res, next) {
  const agora = Date.now();
  limparExpirados(agora);
  const id = String(req.user && req.user.id);

  const emAndamento = analisesEmAndamento.get(id);
  if (emAndamento) {
    const resta = Math.max(1, Math.ceil((PRAZO_ANALISE_MS - (agora - emAndamento.iniciadaEm)) / 1000));
    res.set("Retry-After", String(resta));
    return res.status(429).json({
      ok: false,
      code: "LIMITE_ANALISES",
      erro: "Já existe uma análise em andamento. Aguarde ela terminar.",
    });
  }

  let entrada = analisesPorUsuario.get(id);
  if (!entrada || entrada.expira <= agora) entrada = { quantidade: 0, expira: agora + JANELA_MS };
  if (entrada.quantidade >= MAX_ANALISES_JANELA) {
    analisesPorUsuario.set(id, entrada);
    res.set("Retry-After", String(Math.max(1, Math.ceil((entrada.expira - agora) / 1000))));
    return res.status(429).json({
      ok: false,
      code: "LIMITE_ANALISES",
      erro: "Limite de análises por IA atingido. Aguarde alguns minutos e tente novamente.",
    });
  }

  entrada.quantidade += 1;
  analisesPorUsuario.set(id, entrada);
  analisesEmAndamento.set(id, { iniciadaEm: agora });
  let liberado = false;
  const liberar = () => {
    if (liberado) return;
    liberado = true;
    analisesEmAndamento.delete(id);
  };
  res.once("close", liberar);
  res.once("finish", liberar);
  return next();
}

router.post(
  "/:cliente/comparativo/analise",
  authMiddleware,
  requireAutomacoesAccess,
  requireClienteNaCarteira("cliente"),
  limitarAnalises,
  controller.analise
);

router._limitarAnalises = limitarAnalises;
router._analisesPorUsuario = analisesPorUsuario;
router._analisesEmAndamento = analisesEmAndamento;

module.exports = router;
