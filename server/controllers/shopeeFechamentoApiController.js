// Fechamento financeiro Shopee via API (MVP). Controller fino sobre
// services/shopee/fechamento/fechamentoShopeeApiService.js.
// Não aceita snapshot vindo do cliente: os números só saem da Shopee.
const {
  obterStatusFechamentoShopeeApi,
  gerarFechamentoShopeeApi,
} = require("../services/shopee/fechamento/fechamentoShopeeApiService");

function responderErro(res, err) {
  const status = Number.isFinite(Number(err && err.statusCode)) && Number(err.statusCode) >= 400 ? Number(err.statusCode) : 500;
  if (status >= 500) console.error("[shopee-fechamento-api]", err && err.code, err && err.message);
  const payload = { ok: false, error: (err && err.message) || "Erro interno." };
  if (err && err.code) payload.code = err.code;
  if (err && err.detalhe) payload.detalhe = err.detalhe;
  return res.status(status).json(payload);
}

function paramsPeriodo(src) {
  return { periodoRaw: src.periodo, deRaw: src.de, ateRaw: src.ate };
}

// GET /financeiro/:cliente/shopee/fechamento-api/status?conta=&periodo=YYYY-MM|ultimos30[&de=&ate=]
async function status(req, res) {
  try {
    const dados = await obterStatusFechamentoShopeeApi({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: req.query.conta,
      ...paramsPeriodo(req.query || {}),
    });
    return res.json({ ok: true, ...dados });
  } catch (err) {
    return responderErro(res, err);
  }
}

// POST /financeiro/:cliente/shopee/fechamento-api[?formato=json|xlsx|snapshot]
// { clienteContaId, periodo | de+ate, ads?, venforce?, affiliates?, fullCost?, amostra? }
// xlsx/snapshot: download autenticado direto na resposta — nada fica no disco
// (efêmero) do Render e não existe link público.
async function gerar(req, res) {
  try {
    const body = req.body || {};
    const formato = String((req.query && req.query.formato) || "json").toLowerCase();
    if (!["json", "xlsx", "snapshot"].includes(formato)) {
      return res.status(400).json({ ok: false, error: "formato: json, xlsx ou snapshot.", code: "FORMATO_INVALIDO" });
    }
    const dados = await gerarFechamentoShopeeApi({
      clienteSlugRaw: req.params.cliente,
      clienteContaIdRaw: body.clienteContaId,
      ...paramsPeriodo(body),
      ajustesRaw: body,
      incluirExcel: formato !== "snapshot" && body.excel !== false,
      incluirSnapshot: formato === "snapshot",
      limitePedidos: Number(body.amostra) > 0 ? Math.min(Number(body.amostra), 50) : null,
    });
    const nome = String(dados.excelFileName || "fechamento-shopee-api.xlsx").replace(/[^A-Za-z0-9_.-]/g, "_");
    res.set("Cache-Control", "no-store");
    if (formato === "xlsx") {
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", `attachment; filename="${nome}"`);
      return res.send(Buffer.from(dados.excelBase64, "base64"));
    }
    if (formato === "snapshot") {
      res.set("Content-Disposition", `attachment; filename="${nome.replace(/\.xlsx$/, "")}-snapshot.json"`);
      return res.json(dados.snapshot);
    }
    return res.json(dados);
  } catch (err) {
    return responderErro(res, err);
  }
}

module.exports = { status, gerar };
