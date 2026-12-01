// server/services/usuarioImagens/usuarioImagemService.js
//
// Foto de perfil do usuário da VenForce — cada pessoa troca a PRÓPRIA foto
// (rodapé da barra lateral do Portal) e ela aparece no lugar das iniciais
// ali e na lista de Pessoas. É só identificação visual.
//
// Mesmo formato do avatar de cliente (clienteImagemService): data URL de uma
// miniatura 256px gerada no Portal, validada pela assinatura real dos bytes,
// numa tabela própria e aditiva criada sob demanda — `usuario_imagens`, 1
// linha por usuário, que some junto com ele (ON DELETE CASCADE). Não toca
// `users`.
//
// Autorização fica nas rotas: PUT/DELETE só existem em /me/avatar, ou seja,
// o id vem sempre do token — ninguém troca a foto de outra pessoa.

const pool = require("../../config/database");
const { validarImagem } = require("../clienteImagens/clienteImagemService");

function httpError(statusCode, message, code) {
  return Object.assign(new Error(message), { statusCode, code });
}

function idValido(userId) {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, "Usuário inválido.");
  return id;
}

let ensurePromise = null;
const DDL = `
  CREATE TABLE IF NOT EXISTS usuario_imagens (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    imagem TEXT NOT NULL,
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`;

function ensureTabela(db = pool) {
  if (db !== pool) return db.query(DDL);
  if (!ensurePromise) {
    ensurePromise = pool.query(DDL).catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

async function obterImagem(userId, db = pool) {
  const id = idValido(userId);
  await ensureTabela(db);
  const { rows } = await db.query(
    "SELECT user_id, imagem, atualizado_em FROM usuario_imagens WHERE user_id = $1",
    [id]
  );
  return rows[0] || null;
}

// Fotos de todos os usuários — usado pela lista de Pessoas.
async function listarImagens(db = pool) {
  await ensureTabela(db);
  const { rows } = await db.query(
    "SELECT user_id, imagem, atualizado_em FROM usuario_imagens ORDER BY user_id"
  );
  return rows;
}

async function salvarImagem(userId, dataUrl, db = pool) {
  const id = idValido(userId);
  const { dataUrl: imagem } = validarImagem(dataUrl);
  await ensureTabela(db);
  const { rows } = await db.query(
    `INSERT INTO usuario_imagens (user_id, imagem, atualizado_em)
     VALUES ($1, $2, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       imagem = EXCLUDED.imagem,
       atualizado_em = NOW()
     RETURNING user_id, imagem, atualizado_em`,
    [id, imagem]
  );
  return rows[0];
}

async function removerImagem(userId, db = pool) {
  const id = idValido(userId);
  await ensureTabela(db);
  const { rowCount } = await db.query("DELETE FROM usuario_imagens WHERE user_id = $1", [id]);
  return { removida: rowCount > 0 };
}

module.exports = {
  ensureTabela,
  obterImagem,
  listarImagens,
  salvarImagem,
  removerImagem,
};
