// server/controllers/meController.js
// GET /me/context e GET /me/portfolio — ver services/meService.js.
const meService = require("../services/meService");
const bcrypt = require("bcrypt");
const pool = require("../config/database");

async function perfil(req, res) {
  const u = req.user || {};
  return res.json({ ok: true, perfil: { nome: u.nome, email: u.email } });
}

async function atualizarPerfil(req, res) {
  const nome = typeof req.body?.nome === "string" ? req.body.nome.trim() : "";
  if (!nome || Array.from(nome).length > 120) {
    return res.status(422).json({ ok: false, erro: "Informe um nome válido (até 120 caracteres)." });
  }
  try {
    const result = await pool.query(
      "UPDATE users SET nome = $1 WHERE id = $2 AND ativo = TRUE RETURNING nome, email",
      [nome, req.user.id]
    );
    if (!result.rows[0]) return res.status(403).json({ ok: false, erro: "Usuário indisponível." });
    return res.json({ ok: true, perfil: { nome: result.rows[0].nome, email: result.rows[0].email } });
  } catch (_) {
    console.error("[me] falha ao atualizar perfil");
    return res.status(500).json({ ok: false, erro: "Não foi possível atualizar o perfil." });
  }
}

async function atualizarSenha(req, res) {
  const senhaAtual = req.body?.senhaAtual;
  const novaSenha = req.body?.novaSenha;
  if (typeof senhaAtual !== "string" || senhaAtual.length === 0 || typeof novaSenha !== "string" ||
      Array.from(novaSenha).length < 12 || Buffer.byteLength(novaSenha, "utf8") > 72) {
    return res.status(422).json({ ok: false, code: "VALIDACAO_SENHA", erro: "Informe a senha atual e uma nova senha com no mínimo 12 caracteres e no máximo 72 bytes UTF-8." });
  }
  try {
    const hashAnterior = req.user?.password;
    if (!hashAnterior || !(await bcrypt.compare(senhaAtual, hashAnterior))) {
      return res.status(422).json({ ok: false, code: "SENHA_ATUAL_INCORRETA", erro: "Senha atual incorreta." });
    }
    if (await bcrypt.compare(novaSenha, hashAnterior)) {
      return res.status(422).json({ ok: false, code: "SENHA_REUTILIZADA", erro: "A nova senha deve ser diferente da senha atual." });
    }
    const hashNovo = await bcrypt.hash(novaSenha, 10);
    const salvo = await pool.query(
      "UPDATE users SET password = $1 WHERE id = $2 AND password = $3 AND ativo = TRUE RETURNING id",
      [hashNovo, req.user.id, hashAnterior]
    );
    if (salvo.rowCount !== 1) return res.status(422).json({ ok: false, code: "CONCORRENCIA_SENHA", erro: "A senha foi alterada em outra solicitação. Atualize a sessão e tente novamente." });
    return res.json({ ok: true });
  } catch (_) {
    console.error("[me] falha ao trocar senha");
    return res.status(500).json({ ok: false, erro: "Não foi possível trocar a senha." });
  }
}

async function contexto(req, res) {
  try {
    const dados = await meService.obterContexto(req.user || {});
    return res.json({ ok: true, ...dados });
  } catch (err) {
    console.error("[me] contexto:", err.message);
    return res.status(500).json({ ok: false, erro: "Erro ao montar o contexto do usuário." });
  }
}

async function portfolio(req, res) {
  try {
    const dados = await meService.obterPortfolio(req.user || {});
    return res.json({ ok: true, ...dados });
  } catch (err) {
    console.error("[me] portfolio:", err.message);
    return res.status(500).json({ ok: false, erro: "Erro ao montar a carteira do usuário." });
  }
}

module.exports = { contexto, portfolio, perfil, atualizarPerfil, atualizarSenha };
