// HTTP das ofertas relâmpago (ShopFlashSale) da Shopee LIVE.
// O controller só converte param/query, exige confirmação nas exclusões e
// delega a validação de negócio ao service. O service e o mapa de diagnósticos
// são resolvidos de forma PREGUIÇOSA: este módulo (e o router) precisa carregar
// mesmo quando os arquivos dos agentes A/B ainda não existem.
const SERVICE_PATH = "../services/shopee/shopeeFlashSaleService";
const CLIENT_PATH = "../services/shopee/shopeeBusinessClient";

// Path param chega como string: vira number quando é só de dígitos.
function idDoPath(valor) {
  return typeof valor === "string" && /^\d+$/.test(valor) ? Number(valor) : valor;
}

// Query vazia ("?limit=") é ausência: fica undefined para o default do service.
// Presente vira number; a validação de faixa é do service.
function numeroDaQuery(valor) {
  if (valor === undefined || valor === null || valor === "") return undefined;
  return Number(valor);
}

// Valores de log em uma linha só, curtos e sem quebra.
function paraLog(valor, vazio = "-") {
  if (valor === undefined || valor === null || valor === "") return vazio;
  return String(valor).replace(/[\s\x00-\x1f\x7f]+/g, "_").slice(0, 64);
}

function createShopeeFlashSaleController({ service, logger = console, diagnosticos } = {}) {
  let servico = service || null;
  let mapaDiagnosticos = diagnosticos || null;

  function serviceAtual() {
    if (!servico) {
      const { createShopeeFlashSaleService } = require(SERVICE_PATH);
      servico = createShopeeFlashSaleService();
    }
    return servico;
  }

  function diagnosticosAtuais() {
    if (!mapaDiagnosticos) {
      try {
        mapaDiagnosticos = require(CLIENT_PATH).DIAGNOSTICOS_NEGOCIO || {};
      } catch (_) {
        // Sem o módulo do client: segue sem dica (não mascara o erro real).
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
    const params = req.params || {};
    return {
      conta: paraLog(params.contaId, "?"),
      flashSale: paraLog(params.flashSaleId, "-"),
      user: paraLog(req.user && req.user.id, "?"),
    };
  }

  function logarSucesso(op, req, retorno) {
    const c = contexto(req);
    emitir("log",
      `[Shopee FlashSale] op=${op} conta=${c.conta} shop=${paraLog(retorno && retorno.shopId, "?")}`
      + ` flash_sale=${c.flashSale} user=${c.user} resultado=ok`
      + ` request_id=${paraLog(retorno && retorno.shopeeRequestId, "-")}`);
  }

  // Só códigos e metadados: nunca body/itens/preços/token/stack.
  function logarErro(op, req, err) {
    const c = contexto(req);
    const detalhe = err && typeof err.detalhe === "object" && err.detalhe ? err.detalhe : {};
    emitir("error",
      `[Shopee FlashSale] op=${op} conta=${c.conta} shop=? flash_sale=${c.flashSale}`
      + ` user=${c.user} resultado=erro code=${paraLog(err && err.code, "ERRO_INTERNO")}`
      + ` causa=${paraLog(detalhe.causa)} shopee_error=${paraLog(detalhe.shopeeError)}`
      + ` request_id=${paraLog(detalhe.shopeeRequestId)}`);
  }

  function responderErro(res, err) {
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
      if (escrita) logarSucesso(op, req, retorno);
      const corpo = retorno && typeof retorno === "object" ? retorno : {};
      return res.json({ ok: true, ...corpo });
    } catch (err) {
      logarErro(op, req, err);
      return responderErro(res, err);
    }
  }

  function recusarSemConfirmacao(req, res, op) {
    logarErro(op, req, { code: "CONFIRMACAO_OBRIGATORIA" });
    return res.status(400).json({
      ok: false,
      code: "CONFIRMACAO_OBRIGATORIA",
      erro: "Confirme a exclusão (confirmar: true).",
    });
  }

  // 0. GET /contas/:contaId/autorizacao (metadados do grant LIVE, sem token)
  async function statusAutorizacao(req, res) {
    const contaId = idDoPath(req.params.contaId);
    return executar(req, res, "status_autorizacao", false, () => serviceAtual().statusAutorizacao(contaId));
  }

  // 1. GET /contas/:contaId/ofertas
  async function listarOfertas(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const query = req.query || {};
    return executar(req, res, "listar_ofertas", false, () => serviceAtual().listarOfertas(contaId, {
      type: numeroDaQuery(query.type),
      offset: numeroDaQuery(query.offset),
      limit: numeroDaQuery(query.limit),
      startTime: numeroDaQuery(query.startTime),
      endTime: numeroDaQuery(query.endTime),
    }));
  }

  // 2. GET /contas/:contaId/ofertas/:flashSaleId
  async function obterOferta(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const flashSaleId = idDoPath(req.params.flashSaleId);
    return executar(req, res, "obter_oferta", false, () => serviceAtual().obterOferta(contaId, flashSaleId));
  }

  // 3. GET /contas/:contaId/ofertas/:flashSaleId/itens
  async function listarItensOferta(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const flashSaleId = idDoPath(req.params.flashSaleId);
    const query = req.query || {};
    return executar(req, res, "listar_itens", false, () => serviceAtual().listarItensOferta(contaId, flashSaleId, {
      offset: numeroDaQuery(query.offset),
      limit: numeroDaQuery(query.limit),
    }));
  }

  // 4. GET /contas/:contaId/horarios
  async function listarHorarios(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const query = req.query || {};
    return executar(req, res, "listar_horarios", false, () => serviceAtual().listarHorarios(contaId, {
      startTime: numeroDaQuery(query.startTime),
      endTime: numeroDaQuery(query.endTime),
    }));
  }

  // 5. GET /contas/:contaId/criterios
  async function obterCriteriosItens(req, res) {
    const contaId = idDoPath(req.params.contaId);
    return executar(req, res, "criterios", false, () => serviceAtual().obterCriteriosItens(contaId));
  }

  // 6. POST /contas/:contaId/ofertas
  async function criarOferta(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const body = req.body || {};
    return executar(req, res, "criar_oferta", true, () => serviceAtual().criarOferta(contaId, {
      timeslotId: body.timeslotId,
    }));
  }

  // 7. POST /contas/:contaId/ofertas/:flashSaleId/itens
  async function adicionarItens(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const flashSaleId = idDoPath(req.params.flashSaleId);
    const body = req.body || {};
    return executar(req, res, "adicionar_itens", true, () => serviceAtual().adicionarItens(contaId, flashSaleId, body.items));
  }

  // 8. POST /contas/:contaId/ofertas/:flashSaleId/status
  async function atualizarStatusOferta(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const flashSaleId = idDoPath(req.params.flashSaleId);
    const body = req.body || {};
    return executar(req, res, "atualizar_status", true, () => serviceAtual().atualizarStatusOferta(contaId, flashSaleId, body.status));
  }

  // 9. POST /contas/:contaId/ofertas/:flashSaleId/itens/atualizar
  async function atualizarItens(req, res) {
    const contaId = idDoPath(req.params.contaId);
    const flashSaleId = idDoPath(req.params.flashSaleId);
    const body = req.body || {};
    return executar(req, res, "atualizar_itens", true, () => serviceAtual().atualizarItens(contaId, flashSaleId, body.items));
  }

  // 10. POST /contas/:contaId/ofertas/:flashSaleId/excluir
  async function excluirOferta(req, res) {
    if (!req.body || req.body.confirmar !== true) return recusarSemConfirmacao(req, res, "excluir_oferta");
    const contaId = idDoPath(req.params.contaId);
    const flashSaleId = idDoPath(req.params.flashSaleId);
    return executar(req, res, "excluir_oferta", true, () => serviceAtual().excluirOferta(contaId, flashSaleId));
  }

  // 11. POST /contas/:contaId/ofertas/:flashSaleId/itens/excluir
  async function excluirItens(req, res) {
    if (!req.body || req.body.confirmar !== true) return recusarSemConfirmacao(req, res, "excluir_itens");
    const contaId = idDoPath(req.params.contaId);
    const flashSaleId = idDoPath(req.params.flashSaleId);
    return executar(req, res, "excluir_itens", true, () => serviceAtual().excluirItens(contaId, flashSaleId, req.body.itemIds));
  }

  return {
    statusAutorizacao,
    listarOfertas,
    obterOferta,
    listarItensOferta,
    listarHorarios,
    obterCriteriosItens,
    criarOferta,
    adicionarItens,
    atualizarStatusOferta,
    atualizarItens,
    excluirOferta,
    excluirItens,
  };
}

module.exports = { createShopeeFlashSaleController };
