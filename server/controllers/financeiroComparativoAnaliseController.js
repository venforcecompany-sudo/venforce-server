// server/controllers/financeiroComparativoAnaliseController.js
// POST /financeiro/:cliente/comparativo/analise — análise por IA do comparativo
// de meses. O serviço recalcula tudo e devolve { contexto, analise,
// trechosRetirados, geradoEm }; o controller só transporta o envelope.
//
// Erros: { ok:false, erro, code } (mesmo padrão de financeiroVisaoController).
// 500 sai sempre com mensagem genérica; o detalhe fica no log (só código).

const { gerarAnalise } = require("../services/financeiro/comparativo/comparativoAnaliseService");

function codigoSeguro(v) {
  return /^[A-Za-z0-9_]{1,40}$/.test(String(v || "")) ? String(v) : "ERRO";
}

function responderErro(res, err) {
  const statusBruto = Number(err && err.statusCode);
  const statusCode = Number.isFinite(statusBruto) && statusBruto >= 400 && statusBruto <= 599 ? statusBruto : 500;
  if (statusCode >= 500) {
    console.error(`[financeiro-comparativo-analise] erro status=${statusCode} codigo=${codigoSeguro(err && err.code)}`);
  }
  const podeExpor = statusCode < 500 || (err && err.exporMensagem === true);
  const payload = { ok: false, erro: podeExpor ? (err && err.message) || "Erro na requisição." : "Erro interno." };
  if (err && err.code) payload.code = err.code;
  return res.status(statusCode).json(payload);
}

async function analise(req, res) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const dados = await gerarAnalise({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: body.clienteContaId,
      periodoRaw: body.periodo,
      mesesRaw: body.meses,
      focoRaw: body.foco,
    });
    return res.json({ ok: true, ...dados });
  } catch (err) {
    return responderErro(res, err);
  }
}

module.exports = { analise, responderErro };
