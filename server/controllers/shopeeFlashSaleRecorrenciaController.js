// HTTP da recorrência diária Shopee.
// Só converte params/query e delega ao service; o service valida tudo.
// Nunca devolve token/sign/partner_key nem stack.
const SERVICE_PATH = "../services/shopee/shopeeFlashSaleRecorrenciaService";
const CLIENT_PATH = "../services/shopee/shopeeBusinessClient";

function idDoPath(valor) {
  return typeof valor === "string" && /^\d+$/.test(valor) ? Number(valor) : valor;
}

function numeroDaQuery(valor) {
  if (valor === undefined || valor === null || valor === "") return undefined;
  return Number(valor);
}

function paraLog(valor, vazio = "-") {
  if (valor === undefined || valor === null || valor === "") return vazio;
  return String(valor).replace(/[\s\x00-\x1f\x7f]+/g, "_").slice(0, 64);
}

function createShopeeFlashSaleRecorrenciaController({ service, logger = console, diagnosticos } = {}) {
  let servico = service || null;
  let mapaDiagnosticos = diagnosticos || null;

  function serviceAtual() {
    if (!servico) {
      const { createShopeeFlashSaleRecorrenciaService } = require(SERVICE_PATH);
      servico = createShopeeFlashSaleRecorrenciaService();
    }
    return servico;
  }

  function diagnosticosAtuais() {
    if (!mapaDiagnosticos) {
      try {
        mapaDiagnosticos = require(CLIENT_PATH).DIAGNOSTICOS_NEGOCIO || {};
      } catch (_) {
        mapaDiagnosticos = {};
      }
    }
    return mapaDiagnosticos;
  }

  function emitir(nivel, linha) {
    const escrever = typeof logger[nivel] === "function" ? logger[nivel] : logger.log;
    if (typeof escrever === "function") escrever.call(logger, linha);
  }

  function contexto(req) {
    return {
      conta: paraLog(req.params && req.params.contaId, "?"),
      user: paraLog(req.user && req.user.id, "?"),
    };
  }

  function logarSucesso(op, req) {
    const c = contexto(req);
    emitir("log", `[Shopee Recorrencia] op=${op} conta=${c.conta} user=${c.user} resultado=ok`);
  }

  function logarErro(op, req, err) {
    const c = contexto(req);
    const detalhe = err && typeof err.detalhe === "object" && err.detalhe ? err.detalhe : {};
    emitir("error",
      `[Shopee Recorrencia] op=${op} conta=${c.conta} user=${c.user} resultado=erro`
      + ` code=${paraLog(err && err.code, "ERRO_INTERNO")}`
      + ` causa=${paraLog(detalhe.causa)} shopee_error=${paraLog(detalhe.shopeeError)}`
      + ` request_id=${paraLog(detalhe.shopeeRequestId)}`);
  }

  function responderErro(res, err) {
    if (err && err.name === "ShopeeFlashSaleRecorrenciaError") {
      const detalhe = err.detalhe && typeof err.detalhe === "object" ? err.detalhe : {};
      const corpo = { ok: false, code: err.code, erro: err.message };
      if (detalhe.causa !== undefined && detalhe.causa !== null) corpo.causa = detalhe.causa;
      if (detalhe.shopeeError !== undefined && detalhe.shopeeError !== null) corpo.shopeeError = detalhe.shopeeError;
      if (detalhe.shopeeMessage !== undefined && detalhe.shopeeMessage !== null) corpo.shopeeMensagem = detalhe.shopeeMessage;
      if (detalhe.shopeeRequestId !== undefined && detalhe.shopeeRequestId !== null) corpo.shopeeRequestId = detalhe.shopeeRequestId;
      if (detalhe.gatewayCode !== undefined && detalhe.gatewayCode !== null) corpo.gatewayCode = detalhe.gatewayCode;
      if (detalhe.faltando !== undefined && detalhe.faltando !== null) corpo.faltando = detalhe.faltando;
      return res.status(err.status || 500).json(corpo);
    }
    if (err && err.name === "ShopeeFlashSaleError") {
      const detalhe = err.detalhe && typeof err.detalhe === "object" ? err.detalhe : {};
      const corpo = { ok: false, code: err.code, erro: err.message };
      if (detalhe.causa !== undefined && detalhe.causa !== null) corpo.causa = detalhe.causa;
      if (detalhe.shopeeError !== undefined && detalhe.shopeeError !== null) corpo.shopeeError = detalhe.shopeeError;
      if (detalhe.shopeeMessage !== undefined && detalhe.shopeeMessage !== null) corpo.shopeeMensagem = detalhe.shopeeMessage;
      if (detalhe.shopeeRequestId !== undefined && detalhe.shopeeRequestId !== null) corpo.shopeeRequestId = detalhe.shopeeRequestId;
      if (detalhe.gatewayCode !== undefined && detalhe.gatewayCode !== null) corpo.gatewayCode = detalhe.gatewayCode;
      if (detalhe.faltando !== undefined && detalhe.faltando !== null) corpo.faltando = detalhe.faltando;
      const dica = detalhe.diagnostico ? diagnosticosAtuais()[detalhe.diagnostico] : null;
      if (dica) corpo.dica = dica;
      return res.status(err.status || 500).json(corpo);
    }
    if (err && err.name === "ShopeeGrantError") {
      return res.status(err.status || 500).json({ ok: false, code: err.code, erro: err.message });
    }
    return res.status(500).json({ ok: false, erro: "Erro interno." });
  }

  async function executar(req, res, op, escrita, acao) {
    try {
      const retorno = await acao();
      if (escrita) logarSucesso(op, req);
      return res.json({ ok: true, ...(retorno && typeof retorno === "object" ? retorno : {}) });
    } catch (err) {
      logarErro(op, req, err);
      return responderErro(res, err);
    }
  }

  async function obterConfig(req, res) {
    const contaId = idDoPath(req.params.contaId);
    return executar(req, res, "obter_config", false, () => serviceAtual().obterConfig(contaId));
  }

  async function salvarConfig(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const userId = req.user && req.user.id;
    return executar(req, res, "salvar_config", true, () => serviceAtual().salvarConfig(contaId, req.body || {}, { userId }));
  }

  async function pausar(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const userId = req.user && req.user.id;
    return executar(req, res, "pausar", true, () => serviceAtual().pausar(contaId, req.body || {}, { userId }));
  }

  async function previa(req, res) {
    const contaId = idDoPath(req.params.contaId);
    return executar(req, res, "previa", false, () => serviceAtual().previa(contaId, req.body || {}));
  }

  async function historico(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const query = req.query || {};
    return executar(req, res, "historico", false, () => serviceAtual().historico(contaId, {
      offset: numeroDaQuery(query.offset),
      limit: numeroDaQuery(query.limit),
    }));
  }

  return { obterConfig, salvarConfig, pausar, previa, historico };
}

module.exports = { createShopeeFlashSaleRecorrenciaController };
