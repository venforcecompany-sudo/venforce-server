// server/routes/usuarioImagemRoutes.js
// Montado em server/index.js: app.use("/usuario-imagens", usuarioImagemRoutes).
//
//   GET /usuario-imagens   fotos de perfil de todos os usuários (lista de Pessoas)
//
// Só leitura e só para usuários internos. Trocar/remover a foto é sempre da
// própria conta, em /me/avatar (meRoutes). authMiddleware por rota.

const express = require("express");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const service = require("../services/usuarioImagens/usuarioImagemService");

const router = express.Router();

router.get("/", authMiddleware, requireAutomacoesAccess, async (req, res) => {
  try {
    const rows = await service.listarImagens();
    return res.json({
      ok: true,
      imagens: rows.map((r) => ({ userId: Number(r.user_id), imagem: r.imagem, atualizadoEm: r.atualizado_em })),
    });
  } catch (err) {
    console.error("[usuario-imagens]", err);
    return res.status(500).json({ ok: false, erro: "Não foi possível carregar as fotos de perfil." });
  }
});

module.exports = router;
