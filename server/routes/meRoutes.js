// server/routes/meRoutes.js
// VenForce V3 — GET /me/context (boot de toda página) e GET /me/portfolio
// (Carteira). Auth: qualquer usuário autenticado — o payload é dele mesmo;
// nunca 403 por falta de carteira (usuário sem clientes recebe `clientes: []`,
// que é NO_PORTFOLIO no frontend, não erro). Ver Master Spec §18.2.
//
// /me/avatar — foto de perfil do PRÓPRIO usuário (id sempre do token):
//   GET    /me/avatar   { avatar: { imagem, atualizadoEm } | null }
//   PUT    /me/avatar   salva/troca  { imagem: "data:image/...;base64,..." }
//   DELETE /me/avatar   remove (volta às iniciais)
const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const controller = require("../controllers/meController");
const usuarioImagens = require("../services/usuarioImagens/usuarioImagemService");

const router = express.Router();

router.use(authMiddleware);

router.get("/context", controller.contexto);
router.get("/portfolio", controller.portfolio);
router.get("/perfil", controller.perfil);
router.patch("/perfil", controller.atualizarPerfil);

// Limite por processo (não compartilhado entre workers/instâncias), em memória.
// Conta TODAS as chamadas dentro da janela, inclusive válidas, para limitar bcrypt.
// Entradas vivas nunca são expulsas: ao atingir capacidade, recusa novas contas.
const tentativasSenha = new Map();
const JANELA_SENHA_MS = 15 * 60 * 1000;
const MAX_TENTATIVAS_SENHA = 5;
const MAX_CONTAS_LIMITER = 10000;
function limitarTrocaSenha(req, res, next) {
  const agora = Date.now();
  for (const [id, entrada] of tentativasSenha) {
    if (entrada.expira <= agora) tentativasSenha.delete(id);
  }
  const id = String(req.user.id);
  let entrada = tentativasSenha.get(id);
  if (!entrada || entrada.expira <= agora) entrada = { quantidade: 0, expira: agora + JANELA_SENHA_MS };
  if (entrada.quantidade >= MAX_TENTATIVAS_SENHA) {
    tentativasSenha.set(id, entrada);
    res.set("Retry-After", String(Math.max(1, Math.ceil((entrada.expira - agora) / 1000))));
    return res.status(429).json({ ok: false, code: "LIMITE_TENTATIVAS_SENHA", erro: "Limite de tentativas atingido. Tente novamente mais tarde." });
  }
  if (!entrada.quantidade && !tentativasSenha.has(id) && tentativasSenha.size >= MAX_CONTAS_LIMITER) {
    const proximaVagaMs = Math.min(...Array.from(tentativasSenha.values(), (item) => item.expira - agora));
    res.set("Retry-After", String(Math.max(1, Math.ceil(proximaVagaMs / 1000))));
    return res.status(503).json({ ok: false, code: "CAPACIDADE_LIMITADOR_SENHA", erro: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
  }
  entrada.quantidade += 1;
  tentativasSenha.set(id, entrada);
  return next();
}
router.put("/senha", limitarTrocaSenha, controller.atualizarSenha);

function erroAvatar(res, err) {
  const status = err.statusCode || 500;
  if (status >= 500) console.error("[me/avatar]", err);
  return res.status(status).json({
    ok: false,
    erro: status >= 500 ? "Não foi possível concluir a operação com a foto." : err.message,
    code: err.code,
  });
}

function avatarDto(row) {
  return row ? { imagem: row.imagem, atualizadoEm: row.atualizado_em } : null;
}

router.get("/avatar", async (req, res) => {
  try {
    return res.json({ ok: true, avatar: avatarDto(await usuarioImagens.obterImagem(req.user?.id)) });
  } catch (err) {
    return erroAvatar(res, err);
  }
});

router.put("/avatar", async (req, res) => {
  try {
    const row = await usuarioImagens.salvarImagem(req.user?.id, req.body?.imagem);
    return res.json({ ok: true, avatar: avatarDto(row) });
  } catch (err) {
    return erroAvatar(res, err);
  }
});

router.delete("/avatar", async (req, res) => {
  try {
    return res.json({ ok: true, ...(await usuarioImagens.removerImagem(req.user?.id)) });
  } catch (err) {
    return erroAvatar(res, err);
  }
});

module.exports = router;
