// server/controllers/meliRascunhosController.js
// -----------------------------------------------------------------------------
// Rascunhos da tela de upagem de anúncios ML (/anuncios-meli/criacao/rascunhos).
//
// Mesmo acesso das demais rotas de criação (automações + carteira pelo
// clienteSlug, aplicados no router). Todo rascunho é lido/escrito sempre com
// o cliente_id resolvido do clienteSlug, então um id de outro cliente dá 404.
// -----------------------------------------------------------------------------

const anunciosService = require("../services/meliAnuncios/meliAnunciosService");
const criacaoService = require("../services/meliAnuncios/meliCriacaoService");
const rascunhos = require("../services/meliAnuncios/meliRascunhosService");
const { calcularPendencias } = require("../services/meliAnuncios/meliRascunhoPendencias");

function extrairClienteContaId(valor) {
  return /^\d+$/.test(String(valor || "")) ? Number(valor) : null;
}

// MESMA ordem do guard de carteira (carteiraMiddleware.extrairRef: query antes
// do body). Ler o body primeiro deixaria passar query=cliente autorizado e
// body=outro cliente.
function clienteSlugDe(req) {
  const q = req.query && String(req.query.clienteSlug ?? "").trim();
  if (q) return q;
  const b = req.body && String(req.body.clienteSlug ?? "").trim();
  return b || null;
}

function contaDe(req) {
  const bruto = (req.body && req.body.clienteContaId) ?? (req.query && req.query.clienteContaId);
  return extrairClienteContaId(bruto);
}

async function resolverClienteOu404(req, res) {
  const slug = clienteSlugDe(req);
  if (!slug) {
    res.status(400).json({ ok: false, codigo: "CLIENTE_OBRIGATORIO", motivo: "Informe o clienteSlug." });
    return null;
  }
  const cliente = await anunciosService.resolverCliente(slug);
  if (!cliente) {
    res.status(404).json({ ok: false, codigo: "CLIENTE_NAO_ENCONTRADO", motivo: "Cliente não encontrado." });
    return null;
  }
  return cliente;
}

function tratarErro(res, err, rotulo) {
  if (err && err.code === "MULTIPLE_MARKETPLACE_ACCOUNTS") {
    return res.status(409).json({ ok: false, code: err.code, motivo: err.message, contas: err.contas });
  }
  if (err && err.statusCode && err.codigo) {
    const corpo = { ok: false, codigo: err.codigo, motivo: err.message };
    if (err.versaoAtual != null) corpo.versaoAtual = err.versaoAtual;
    return res.status(err.statusCode).json(corpo);
  }
  console.error(`[anuncios-meli] ${rotulo}:`, err && err.message);
  return res.status(500).json({ ok: false, codigo: "ERRO_INTERNO", motivo: "Erro interno nos rascunhos de anúncio." });
}

// GET /criacao/rascunhos?clienteSlug&clienteContaId&status
async function listar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const lista = await rascunhos.listarRascunhos({
      clienteId: cliente.id,
      clienteContaId: contaDe(req),
      status: (req.query && req.query.status) || "rascunho",
      limit: req.query && req.query.limit,
    });
    return res.json({ ok: true, rascunhos: lista });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.listar");
  }
}

// POST /criacao/rascunhos { clienteSlug, clienteContaId, dados }
async function criar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const rascunho = await rascunhos.criarRascunho({
      clienteId: cliente.id,
      clienteSlug: cliente.slug,
      clienteContaId: contaDe(req),
      origem: "zero",
      dados: (req.body && req.body.dados) || {},
      userId: req.user && req.user.id,
    });
    return res.status(201).json({ ok: true, rascunho });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.criar");
  }
}

// POST /criacao/rascunhos/clonar { clienteSlug, clienteContaId, itemId }
// Lê o anúncio ao vivo com a conta de destino e abre um rascunho com ele.
async function clonar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const clienteContaId = contaDe(req);
    const contexto = await anunciosService.resolverContextoConta({
      clienteId: cliente.id, clienteContaId, requireUsableGrant: true,
    });
    if (!contexto || !contexto.mlUserId) {
      return res.status(400).json({ ok: false, codigo: "NO_TOKEN", motivo: "Cliente sem conta Mercado Livre conectada." });
    }
    const { itemId, dados } = await rascunhos.lerItemParaClonar({
      clienteId: cliente.id,
      mlUserId: contexto.mlUserId,
      itemId: req.body && req.body.itemId,
    });
    const rascunho = await rascunhos.criarRascunho({
      clienteId: cliente.id,
      clienteSlug: cliente.slug,
      clienteContaId: clienteContaId || contexto.contaId || null,
      origem: "clone",
      origemRef: itemId,
      dados,
      userId: req.user && req.user.id,
    });
    return res.status(201).json({ ok: true, rascunho });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.clonar");
  }
}

// GET /criacao/rascunhos/:id?clienteSlug
async function ler(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const rascunho = await rascunhos.lerRascunho({ id: req.params.id, clienteId: cliente.id });
    return res.json({ ok: true, rascunho });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.ler");
  }
}

// PUT /criacao/rascunhos/:id { clienteSlug, clienteContaId?, dados, versao }
async function salvar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const body = req.body || {};
    const rascunho = await rascunhos.atualizarRascunho({
      id: req.params.id,
      clienteId: cliente.id,
      dados: body.dados,
      versao: body.versao,
      clienteContaId: Object.prototype.hasOwnProperty.call(body, "clienteContaId") ? contaDe(req) : undefined,
      userId: req.user && req.user.id,
    });
    return res.json({ ok: true, rascunho });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.salvar");
  }
}

// DELETE /criacao/rascunhos/:id?clienteSlug — arquiva (não apaga).
async function arquivar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const rascunho = await rascunhos.arquivarRascunho({
      id: req.params.id, clienteId: cliente.id, userId: req.user && req.user.id,
    });
    return res.json({ ok: true, rascunho });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.arquivar");
  }
}

// GET /criacao/rascunhos/:id/pendencias?clienteSlug
// "O que falta e quem resolve". Lê os atributos da categoria no ML; se o ML
// falhar, devolve as pendências sem a ficha técnica (fichaCarregada: false).
async function pendencias(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const rascunho = await rascunhos.lerRascunho({ id: req.params.id, clienteId: cliente.id });
    const dados = rascunho.dados || {};
    const status = await criacaoService.obterStatusConta(cliente.id, rascunho.clienteContaId);

    let atributosCategoria = null;
    if (status.ok && status.mlUserId && dados.category_id) {
      try {
        const r = await criacaoService.obterAtributosCategoria(cliente.id, dados.category_id, status.mlUserId);
        if (r && r.ok) atributosCategoria = r.atributos;
      } catch (_) {
        atributosCategoria = null;
      }
    }

    // Uma loja só: completarLojaOficial a preenche na publicação, não é pendência.
    const dadosConta = criacaoService.completarLojaOficial(dados, status);
    const resultado = calcularPendencias(dadosConta, {
      lojaOficialObrigatoria: !!status.contaMarca,
      atributosCategoria,
      modeloUserProducts: !!status.modeloUserProducts,
    });
    return res.json({
      ok: true,
      rascunhoId: rascunho.id,
      versao: rascunho.versao,
      modeloUserProducts: !!status.modeloUserProducts,
      ...resultado,
    });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.pendencias");
  }
}

// POST /criacao/rascunhos/:id/validar { clienteSlug }
// Pergunta ao ML (POST /items/validate) se aceitaria o rascunho. Não publica.
async function validar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const rascunho = await rascunhos.lerRascunho({ id: req.params.id, clienteId: cliente.id });
    const r = await criacaoService.validarNoMercadoLivre({
      clienteId: cliente.id,
      clienteContaId: rascunho.clienteContaId,
      dados: rascunho.dados,
    });
    if (!r.ok) {
      return res.status(r.http || 400).json({ ok: false, codigo: r.codigo, motivo: r.motivo, erros: r.erros || [] });
    }
    return res.json({
      ok: true,
      valido: !!r.valido,
      origem: r.origem || null,
      motivo: r.motivo || null,
      erros: r.erros || [],
      modeloUserProducts: !!r.modeloUserProducts,
    });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.validar");
  }
}

// POST /criacao/rascunhos/:id/publicar { clienteSlug }
// Publica os dados SALVOS do rascunho (o front salva antes). Falhou: o
// rascunho volta a ser editável e guarda o erro.
async function publicar(req, res) {
  let cliente = null;
  let reservado = null;
  try {
    cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    reservado = await rascunhos.reservarParaPublicar({ id: req.params.id, clienteId: cliente.id });
    const dados = reservado.dados_json || {};
    const resultado = await criacaoService.createMercadoLivreItem({
      clienteId: cliente.id,
      clienteSlug: cliente.slug,
      clienteContaId: reservado.cliente_conta_id,
      dados,
      createdBy: req.user && req.user.id,
    });

    if (!resultado.ok) {
      const erro = { codigo: resultado.codigo, motivo: resultado.motivo, erros: resultado.erros || [], em: new Date().toISOString() };
      await rascunhos.registrarFalhaPublicacao({ id: reservado.id, clienteId: cliente.id, erro, userId: req.user && req.user.id });
      return res.status(resultado.http || 400).json({ ok: false, ...erro, statusMl: resultado.statusMl || null });
    }

    const rascunho = await rascunhos.concluirPublicacao({
      id: reservado.id,
      clienteId: cliente.id,
      itemId: resultado.item_id,
      permalink: resultado.permalink,
      publicacaoId: resultado.publicacaoId || null,
      userId: req.user && req.user.id,
    });
    return res.status(201).json({
      ok: true,
      rascunho,
      item_id: resultado.item_id,
      permalink: resultado.permalink,
      status: resultado.status,
      descricaoSalva: resultado.descricaoSalva,
      descricaoErro: resultado.descricaoErro,
      precoAtacadoSolicitado: resultado.precoAtacadoSolicitado,
      precoAtacadoSalvo: resultado.precoAtacadoSalvo,
      precoAtacadoErro: resultado.precoAtacadoErro,
    });
  } catch (err) {
    if (reservado && cliente) {
      try {
        await rascunhos.registrarFalhaPublicacao({
          id: reservado.id, clienteId: cliente.id,
          erro: { codigo: "ERRO_INTERNO", motivo: "Falha interna ao publicar.", em: new Date().toISOString() },
        });
      } catch (_) { /* o rascunho fica "publicando" e é liberado em 10 min */ }
    }
    return tratarErro(res, err, "rascunhos.publicar");
  }
}

module.exports = {
  listar,
  criar,
  clonar,
  ler,
  salvar,
  arquivar,
  pendencias,
  validar,
  publicar,
};
