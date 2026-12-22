// server/controllers/meliSugestoesController.js
// -----------------------------------------------------------------------------
// Sugestões por histórico de campos (GET /anuncios-meli/criacao/sugestoes).
//
// Mesma ordem do guard de carteira (query antes do body) e sempre filtrando
// pelo cliente.id resolvido do slug. Só leitura, sem rede ao ML.
// -----------------------------------------------------------------------------

const anunciosService = require("../services/meliAnuncios/meliAnunciosService");
const sugestoesService = require("../services/meliAnuncios/meliSugestoesService");

const RE_CATEGORIA = /^MLB\d{1,12}$/;
const MAX_INT32 = 2147483647;

// MESMA ordem do guard de carteira (carteiraMiddleware.extrairRef: query antes
// do body). Ler o body primeiro deixaria passar query=cliente autorizado e
// body=outro cliente.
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
    return res.status(err.statusCode).json(corpo);
  }
  console.error(`[anuncios-meli] ${rotulo}:`, err && err.message);
  return res.status(500).json({ ok: false, codigo: "ERRO_INTERNO", motivo: "Erro interno nas sugestões de anúncio." });
}

function categoriaDe(req) {
  const bruto = req.query && req.query.category_id;
  const categoryId = bruto == null ? "" : String(bruto).trim();
  return RE_CATEGORIA.test(categoryId) ? categoryId : null;
}

function rascunhoDe(req) {
  const bruto = req.query && req.query.rascunho;
  if (bruto == null) return { ok: true, valor: null };
  const s = String(bruto).trim();
  if (!s) return { ok: true, valor: null };
  if (!/^\d+$/.test(s)) return { ok: false };
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0 || n > MAX_INT32) return { ok: false };
  return { ok: true, valor: n };
}

// GET /criacao/sugestoes?clienteSlug=<slug>&category_id=<MLB…>&rascunho=<id>
async function sugerir(req, res) {
  try {
    const cliente = await resolverClienteOu404(req, res);
    if (!cliente) return;
    const categoryId = categoriaDe(req);
    if (!categoryId) {
      return res.status(400).json({
        ok: false,
        codigo: "CATEGORIA_INVALIDA",
        motivo: "Informe uma categoria MLB válida (ex.: MLB1234).",
      });
    }
    const rascunho = rascunhoDe(req);
    if (!rascunho.ok) {
      return res.status(400).json({
        ok: false,
        codigo: "RASCUNHO_INVALIDO",
        motivo: "Informe um rascunho válido.",
      });
    }
    const resultado = await sugestoesService.sugerirParaCategoria({
      clienteId: cliente.id,
      categoryId,
      excluirRascunhoId: rascunho.valor,
    });
    return res.json({
      ok: true,
      categoria: resultado.categoria,
      base: resultado.base,
      campos: resultado.campos || {},
    });
  } catch (err) {
    return tratarErro(res, err, "sugestoes.sugerir");
  }
}

module.exports = {
  sugerir,
};
