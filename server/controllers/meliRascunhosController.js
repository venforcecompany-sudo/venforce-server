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
const extras = require("../services/meliAnuncios/meliCriacaoExtrasService");

function numero(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Imposto do rascunho vem em % (10 = 10%); a Base e o Motor usam fração.
function aliquotaDe(dados) {
  const pct = numero(dados && dados.imposto_pct);
  return pct === null ? null : pct / 100;
}

async function mlUserIdDa(cliente, clienteContaId) {
  const contexto = await anunciosService.resolverContextoConta({
    clienteId: cliente.id, clienteContaId, requireUsableGrant: true,
  });
  return contexto && contexto.mlUserId ? String(contexto.mlUserId) : null;
}

// Depois de publicar: custo de cada MLB novo na Base e, se pedida, a entrada
// na promoção. Nada aqui desfaz a publicação; o resultado vai para pos_json.
async function posPublicacao({ cliente, clienteContaId, dados, itens, mlUserId, anterior = null }) {
  const pos = { ...(anterior || {}), em: new Date().toISOString() };
  const novos = (itens || []).filter((i) => i && i.item_id);
  if (!pos.custo || !pos.custo.salvo) {
    try {
      pos.custo = await extras.salvarCustoNaBase({
        clienteSlug: cliente.slug, clienteContaId, itens: novos, custo: dados.custo,
        aliquota: aliquotaDe(dados), taxaFixa: dados.taxa_fixa, nome: dados.family_name || dados.title,
      });
    } catch (err) {
      pos.custo = { ok: false, salvo: false, motivo: "erro" };
    }
  }
  const promo = dados.promocao;
  if (promo && promo.id && numero(promo.preco) > 0 && mlUserId) {
    const jaOk = new Set(((pos.promocao && pos.promocao.itens) || []).filter((r) => r.status === "ok").map((r) => r.item_id));
    const faltam = novos.filter((i) => !jaOk.has(i.item_id));
    const resultados = await extras.aplicarPromocaoNosItens({
      clienteId: cliente.id, mlUserId, promocao: promo,
      itens: faltam.map((i) => ({ item_id: i.item_id, preco: i.preco })), precoBase: dados.price,
    });
    const antes = ((pos.promocao && pos.promocao.itens) || []).filter((r) => jaOk.has(r.item_id));
    pos.promocao = { id: promo.id, tipo: promo.tipo || null, nome: promo.nome || null, itens: [...antes, ...resultados] };
  }
  return pos;
}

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
    const resultado = await criacaoService.publicarAnuncio({
      clienteId: cliente.id,
      clienteSlug: cliente.slug,
      clienteContaId: reservado.cliente_conta_id,
      dados,
      createdBy: req.user && req.user.id,
      jaPublicados: Array.isArray(reservado.itens_json) ? reservado.itens_json : [],
    });

    if (!resultado.ok) {
      const itens = Array.isArray(resultado.itens) ? resultado.itens : [];
      const erro = {
        codigo: resultado.codigo, motivo: resultado.motivo, erros: resultado.erros || [], em: new Date().toISOString(),
        ...(itens.length ? { publicados: itens.length } : {}),
      };
      const salvo = await rascunhos.registrarFalhaPublicacao({ id: reservado.id, clienteId: cliente.id, erro, userId: req.user && req.user.id, itens });
      return res.status(resultado.http || 400).json({ ok: false, ...erro, itens: (salvo && salvo.itens) || itens, statusMl: resultado.statusMl || null });
    }

    let rascunho = await rascunhos.concluirPublicacao({
      id: reservado.id,
      clienteId: cliente.id,
      itemId: resultado.item_id,
      permalink: resultado.permalink,
      publicacaoId: resultado.publicacaoId || null,
      userId: req.user && req.user.id,
      itens: resultado.itens || null,
    });
    let pos = null;
    try {
      pos = await posPublicacao({
        cliente, clienteContaId: reservado.cliente_conta_id, dados, itens: resultado.itens || [], mlUserId: resultado.mlUserId,
      });
      rascunho = (await rascunhos.registrarPosPublicacao({ id: reservado.id, clienteId: cliente.id, pos })) || rascunho;
    } catch (err) {
      console.error("[anuncios-meli] rascunhos.posPublicacao:", err && err.message);
    }
    return res.status(201).json({
      ok: true,
      rascunho,
      itens: resultado.itens || [],
      pos,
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

// POST /criacao/rascunhos/:id/promocao { clienteSlug }
// Tenta de novo a promoção dos anúncios publicados que ainda não entraram.
async function tentarPromocao(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const rascunho = await rascunhos.lerRascunho({ id: req.params.id, clienteId: cliente.id });
    if (rascunho.status !== "publicado") {
      return res.status(409).json({ ok: false, codigo: "NAO_PUBLICADO", motivo: "Publique o anúncio antes de enviar para a promoção." });
    }
    const dados = rascunho.dados || {};
    if (!dados.promocao || !dados.promocao.id) {
      return res.status(400).json({ ok: false, codigo: "SEM_PROMOCAO", motivo: "Nenhuma promoção escolhida neste rascunho." });
    }
    const itens = rascunho.itens && rascunho.itens.length
      ? rascunho.itens
      : [{ item_id: rascunho.itemId, preco: dados.price }];
    const mlUserId = await mlUserIdDa(cliente, rascunho.clienteContaId);
    const pos = await posPublicacao({
      cliente, clienteContaId: rascunho.clienteContaId, dados, itens, mlUserId, anterior: rascunho.pos,
    });
    const atualizado = await rascunhos.registrarPosPublicacao({ id: rascunho.id, clienteId: cliente.id, pos });
    return res.json({ ok: true, pos, rascunho: atualizado });
  } catch (err) {
    return tratarErro(res, err, "rascunhos.tentarPromocao");
  }
}

// GET /criacao/custos-padrao?clienteSlug&clienteContaId
// Imposto e taxa fixa mais comuns da Base vinculada (padrão dos campos).
async function custosPadrao(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const r = await extras.custosPadrao({ clienteSlug: cliente.slug, clienteContaId: contaDe(req) });
    return res.json({
      ok: true,
      base: r.base ? { slug: r.base.slug, nome: r.base.nome } : null,
      imposto_pct: r.aliquota !== null ? Math.round(r.aliquota * 10000) / 100 : null,
      taxa_fixa: r.taxaFixa,
    });
  } catch (err) {
    return tratarErro(res, err, "criacao.custosPadrao");
  }
}

// POST /criacao/margem { clienteSlug, clienteContaId, category_id, listing_type_id,
//   frete, condition, attributes, custo, imposto_pct, taxa_fixa, precos[] }
// Só leitura: comissão e frete cotados no ML em cada preço.
async function margem(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const b = req.body || {};
    const mlUserId = await mlUserIdDa(cliente, contaDe(req));
    const r = await extras.cotarMargem({
      clienteId: cliente.id,
      mlUserId,
      categoryId: b.category_id,
      listingTypeId: b.listing_type_id,
      frete: b.frete,
      condicao: b.condition,
      atributos: b.attributes,
      custo: b.custo,
      aliquota: aliquotaDe(b),
      taxaFixa: b.taxa_fixa,
      precos: b.precos,
    });
    return res.json(r);
  } catch (err) {
    return tratarErro(res, err, "criacao.margem");
  }
}

// GET /criacao/promocoes?clienteSlug&clienteContaId
// Promoções em que o vendedor define o preço (para entrar logo após publicar).
async function promocoes(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const mlUserId = await mlUserIdDa(cliente, contaDe(req));
    if (!mlUserId) {
      return res.status(400).json({ ok: false, codigo: "NO_TOKEN", motivo: "Cliente sem conta Mercado Livre conectada." });
    }
    const r = await extras.promocoesDaConta({ clienteId: cliente.id, mlUserId });
    if (!r.ok) return res.status(502).json(r);
    return res.json(r);
  } catch (err) {
    return tratarErro(res, err, "criacao.promocoes");
  }
}

module.exports = {
  tentarPromocao,
  custosPadrao,
  margem,
  promocoes,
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
