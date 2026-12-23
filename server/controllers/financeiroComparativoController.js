// server/controllers/financeiroComparativoController.js
// GET /financeiro/:cliente/comparativo?conta=&periodo=AAAA-MM&meses=3|6|12
// Envelope de erro { ok:false, erro, code }; 5xx nunca vaza err.message.
const { obterComparativo } = require("../services/financeiro/comparativo/comparativoMesesService");

function responderErro(res, err) {
  const bruto = Number(err?.statusCode);
  const statusCode = Number.isFinite(bruto) && bruto >= 400 ? bruto : 500;
  if (statusCode >= 500) {
    console.error("[financeiro-comparativo]", err?.message);
    const payload = { ok: false, erro: "Erro interno do servidor" };
    if (err?.code) payload.code = err.code;
    return res.status(statusCode).json(payload);
  }
  const payload = { ok: false, erro: err?.message || "Erro interno do servidor" };
  if (err?.code) payload.code = err.code;
  return res.status(statusCode).json(payload);
}

async function comparativo(req, res) {
  try {
    const dados = await obterComparativo({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: req.query?.conta,
      periodoRaw: req.query?.periodo,
      mesesRaw: req.query?.meses,
    });
    return res.json({ ok: true, ...dados });
  } catch (err) {
    return responderErro(res, err);
  }
}

module.exports = { comparativo };
