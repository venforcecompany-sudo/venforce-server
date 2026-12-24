// server/controllers/meliPedidosSellerController.js
// -----------------------------------------------------------------------------
// Pedido ao seller (/anuncios-meli/criacao/pedidos-seller) e as rotas
// publicas do link (sem login). O controller interno usa o clienteSlug da
// query antes do body, na mesma ordem do guard de carteira.
// -----------------------------------------------------------------------------

const anunciosService = require("../services/meliAnuncios/meliAnunciosService");
const criacaoService = require("../services/meliAnuncios/meliCriacaoService");
const rascunhosService = require("../services/meliAnuncios/meliRascunhosService");
const { calcularPendencias } = require("../services/meliAnuncios/meliRascunhoPendencias");
const pedidosService = require("../services/meliAnuncios/meliPedidosSellerService");

const MAX_RASCUNHOS_POR_PEDIDO = 50;
const MOTIVO_RASCUNHO_NAO_ENCONTRADO = "Rascunho não encontrado.";
const MOTIVO_RASCUNHO_NAO_EDITAVEL = "Rascunho não está em edição.";
const MOTIVO_SEM_CAMPOS_DO_SELLER = "Nenhum campo do seller pendente.";
const MOTIVO_SEM_CATEGORIA = "A ficha técnica não entrou: escolha a categoria do anúncio.";
const MOTIVO_FICHA_INDISPONIVEL =
  "A ficha técnica não entrou: não foi possível ler a categoria no Mercado Livre.";

function motivoCamposFora(nomes) {
  return `${nomes.length} campo(s) da ficha técnica não entraram no pedido: ${nomes
    .slice(0, 5)
    .join(", ")}.`;
}

function clienteSlugDe(req) {
  const q = req.query && String(req.query.clienteSlug ?? "").trim();
  if (q) return q;
  const b = req.body && String(req.body.clienteSlug ?? "").trim();
  return b || null;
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
    if (err.conflitos != null) corpo.conflitos = err.conflitos;
    return res.status(err.statusCode).json(corpo);
  }
  console.error(`[anuncios-meli] ${rotulo}:`, err && err.message);
  return res.status(500).json({ ok: false, codigo: "ERRO_INTERNO", motivo: "Erro interno nos pedidos ao seller." });
}

function tratarErroPublico(res, err, rotulo) {
  if (err && err.statusCode && err.codigo) {
    const corpo = { ok: false, codigo: err.codigo, motivo: err.message };
    if (Array.isArray(err.erros)) corpo.erros = err.erros;
    return res.status(err.statusCode).json(corpo);
  }
  console.error(`[anuncios-meli] ${rotulo}:`, err && err.message);
  return res.status(500).json({ ok: false, codigo: "ERRO_INTERNO", motivo: "Erro interno." });
}

function numeroId(v) {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v.trim());
  return null;
}

function normalizarRascunhoIds(bruto) {
  if (!Array.isArray(bruto)) return null;
  if (bruto.length === 0 || bruto.length > MAX_RASCUNHOS_POR_PEDIDO) return null;
  const out = [];
  const vistos = new Set();
  for (const item of bruto) {
    const n = numeroId(item);
    if (!Number.isInteger(n) || n <= 0) return null;
    if (vistos.has(n)) continue;
    vistos.add(n);
    out.push(n);
  }
  return out.length ? out : null;
}

async function pendenciasDoRascunho(clienteId, rascunho) {
  const dados = rascunho.dados || {};
  const status = await criacaoService.obterStatusConta(clienteId, rascunho.clienteContaId);
  const temCategoria = String(dados.category_id == null ? "" : dados.category_id).trim() !== "";
  let atributosCategoria = null;
  let avisoCodigo = null;
  if (!temCategoria) {
    avisoCodigo = "SEM_CATEGORIA";
  } else if (!status || !status.ok || !status.mlUserId) {
    avisoCodigo = "FICHA_INDISPONIVEL";
  } else {
    try {
      const r = await criacaoService.obterAtributosCategoria(clienteId, dados.category_id, status.mlUserId);
      if (r && r.ok) {
        atributosCategoria = Array.isArray(r.atributos) ? r.atributos : [];
      } else {
        avisoCodigo = "FICHA_INDISPONIVEL";
      }
    } catch (_) {
      atributosCategoria = null;
      avisoCodigo = "FICHA_INDISPONIVEL";
    }
  }
  const dadosConta = criacaoService.completarLojaOficial(dados, status);
  const pendencias = calcularPendencias(dadosConta, {
    lojaOficialObrigatoria: !!(status && status.contaMarca),
    atributosCategoria,
    modeloUserProducts: !!(status && status.modeloUserProducts),
  });
  return { pendencias, atributosCategoria, avisoCodigo };
}

async function lerRascunhosDoPedido(pedido, clienteId) {
  const lista = [];
  const ids = Array.isArray(pedido.rascunhoIds) ? pedido.rascunhoIds : [];
  for (const rid of ids) {
    try {
      const r = await rascunhosService.lerRascunho({ id: rid, clienteId });
      if (r) lista.push(r);
    } catch (err) {
      if (!(err && err.statusCode === 404)) throw err;
    }
  }
  return lista;
}

// POST /criacao/pedidos-seller { clienteSlug, rascunhoIds }
async function criar(req, res) {
  let avisosFicha = [];
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const rascunhoIds = normalizarRascunhoIds(req.body && req.body.rascunhoIds);
    if (!rascunhoIds) {
      return res.status(400).json({
        ok: false,
        codigo: "RASCUNHOS_OBRIGATORIOS",
        motivo: "Informe de 1 a 50 rascunhos válidos.",
      });
    }
    const entradas = [];
    const ignorados = [];
    for (const rascunhoId of rascunhoIds) {
      let rascunho;
      try {
        rascunho = await rascunhosService.lerRascunho({ id: rascunhoId, clienteId: cliente.id });
      } catch (err) {
        if (err && err.statusCode === 404) {
          ignorados.push({ rascunhoId, motivo: MOTIVO_RASCUNHO_NAO_ENCONTRADO });
          continue;
        }
        throw err;
      }
      if (!rascunho || rascunho.status !== "rascunho") {
        ignorados.push({ rascunhoId, motivo: MOTIVO_RASCUNHO_NAO_EDITAVEL });
        continue;
      }
      const { pendencias, atributosCategoria, avisoCodigo } = await pendenciasDoRascunho(
        cliente.id,
        rascunho
      );
      const camposPendencia = pedidosService.camposDasPendencias(rascunhoId, pendencias.itens || []);
      const camposFicha = [];
      if (atributosCategoria) {
        const ficha = pedidosService.camposDaFicha(
          rascunhoId,
          rascunho.dados || {},
          atributosCategoria
        );
        for (const c of ficha.campos || []) camposFicha.push(c);
        if (ficha.fora && ficha.fora.length) {
          avisosFicha.push({
            rascunhoId,
            codigo: "CAMPOS_FORA",
            motivo: motivoCamposFora(ficha.fora),
          });
        }
      } else if (avisoCodigo === "SEM_CATEGORIA") {
        avisosFicha.push({ rascunhoId, codigo: "SEM_CATEGORIA", motivo: MOTIVO_SEM_CATEGORIA });
      } else if (avisoCodigo === "FICHA_INDISPONIVEL") {
        avisosFicha.push({ rascunhoId, codigo: "FICHA_INDISPONIVEL", motivo: MOTIVO_FICHA_INDISPONIVEL });
      }
      const ids = new Set(camposPendencia.map((c) => c.id));
      const campos = camposPendencia.concat(camposFicha.filter((c) => !ids.has(c.id)));
      if (!campos.length) {
        ignorados.push({ rascunhoId, motivo: MOTIVO_SEM_CAMPOS_DO_SELLER });
        continue;
      }
      entradas.push({ rascunhoId, campos });
    }
    if (!entradas.length) {
      return res.status(400).json({
        ok: false,
        codigo: "SEM_CAMPOS_DO_SELLER",
        motivo: "Nenhum dos rascunhos tem campos para o seller.",
        avisosFicha,
      });
    }
    const resultado = await pedidosService.criarOuAmpliarPedido({
      clienteId: cliente.id,
      clienteSlug: cliente.slug,
      entradas,
      userId: req.user && req.user.id,
    });
    return res.status(resultado.criado ? 201 : 200).json({
      ok: true,
      criado: !!resultado.criado,
      pedido: resultado.pedido,
      incluidos: resultado.incluidos || [],
      ignorados,
      avisosFicha,
    });
  } catch (err) {
    if (err && err.statusCode === 400 && err.codigo === "SEM_CAMPOS_DO_SELLER") {
      return res.status(400).json({
        ok: false,
        codigo: err.codigo,
        motivo: err.message,
        avisosFicha,
      });
    }
    return tratarErro(res, err, "pedidosSeller.criar");
  }
}

// GET /criacao/pedidos-seller?clienteSlug[&status]
async function listar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const pedidos = await pedidosService.listarPedidos({
      clienteId: cliente.id,
      status: req.query && req.query.status,
    });
    return res.json({ ok: true, pedidos });
  } catch (err) {
    return tratarErro(res, err, "pedidosSeller.listar");
  }
}

// GET /criacao/pedidos-seller/:id?clienteSlug
async function ler(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const pedido = await pedidosService.lerPedido({ id: req.params.id, clienteId: cliente.id });
    const rascunhos = await lerRascunhosDoPedido(pedido, cliente.id);
    const revisao = pedidosService.montarRevisao(pedido, rascunhos);
    return res.json({ ok: true, pedido, revisao });
  } catch (err) {
    return tratarErro(res, err, "pedidosSeller.ler");
  }
}

// POST /criacao/pedidos-seller/:id/cancelar { clienteSlug }
async function cancelar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const pedido = await pedidosService.cancelarPedido({ id: req.params.id, clienteId: cliente.id });
    return res.json({ ok: true, pedido });
  } catch (err) {
    return tratarErro(res, err, "pedidosSeller.cancelar");
  }
}

// POST /criacao/pedidos-seller/:id/aplicar { clienteSlug, versoes }
async function aplicar(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const body = req.body || {};
    const resultado = await pedidosService.aplicarPedido({
      id: req.params.id,
      clienteId: cliente.id,
      versoes: body.versoes,
      userId: req.user && req.user.id,
    });
    return res.json({
      ok: true,
      pedido: resultado.pedido,
      aplicados: resultado.aplicados || [],
      ignorados: resultado.ignorados || [],
    });
  } catch (err) {
    return tratarErro(res, err, "pedidosSeller.aplicar");
  }
}

// GET /criacao/pedidos-seller/:id/mensagem?clienteSlug&base
async function mensagem(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const pedido = await pedidosService.lerPedido({ id: req.params.id, clienteId: cliente.id });
    const rascunhos = await lerRascunhosDoPedido(pedido, cliente.id);
    const r = pedidosService.montarMensagem({
      pedido,
      rascunhos,
      base: req.query && req.query.base,
    });
    return res.json({ ok: true, link: r.link, mensagem: r.mensagem });
  } catch (err) {
    return tratarErro(res, err, "pedidosSeller.mensagem");
  }
}

// GET /public/pedidos-seller/:token
async function publicoLer(req, res) {
  try {
    const pedido = await pedidosService.lerPublico(req.params && req.params.token);
    return res.json({ ok: true, pedido });
  } catch (err) {
    return tratarErroPublico(res, err, "pedidosSeller.publicoLer");
  }
}

// POST /public/pedidos-seller/:token/responder { respostas, enviar }
async function publicoResponder(req, res) {
  try {
    const body = req.body || {};
    const pedido = await pedidosService.responderPublico(req.params && req.params.token, {
      respostas: body.respostas,
      enviar: body.enviar,
    });
    return res.json({ ok: true, pedido });
  } catch (err) {
    return tratarErroPublico(res, err, "pedidosSeller.publicoResponder");
  }
}

module.exports = {
  criar,
  listar,
  ler,
  cancelar,
  aplicar,
  mensagem,
  publicoLer,
  publicoResponder,
};
