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
