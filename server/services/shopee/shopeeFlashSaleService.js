// Shopee LIVE — ofertas relâmpago (ShopFlashSale).
//
// Uma função por endpoint. Cada função valida os parâmetros ANTES de qualquer
// acesso a banco/Shopee, resolve a credencial da Conta (grant + token cifrado)
// e delega a chamada ao shopeeBusinessClient. Zero SQL de escrita: os SELECTs
// são só leituras do grant. O access_token nunca sai do escopo da chamada.
//
// Defaults (db/client/readLive/validarConta/ensureSchema/decifrar) são
// resolvidos de forma PREGUIÇOSA, dentro da fábrica, para o módulo carregar
// mesmo sem shopeeBusinessClient.js e sem banco (os testes injetam tudo).

const PATHS = Object.freeze({
  listarOfertas: "/api/v2/shop_flash_sale/get_shop_flash_sale_list",
  obterOferta: "/api/v2/shop_flash_sale/get_shop_flash_sale",
  listarItensOferta: "/api/v2/shop_flash_sale/get_shop_flash_sale_items",
  listarHorarios: "/api/v2/shop_flash_sale/get_time_slot_id",
  obterCriteriosItens: "/api/v2/shop_flash_sale/get_item_criteria",
  criarOferta: "/api/v2/shop_flash_sale/create_shop_flash_sale",
  adicionarItens: "/api/v2/shop_flash_sale/add_shop_flash_sale_items",
  atualizarStatusOferta: "/api/v2/shop_flash_sale/update_shop_flash_sale",
  atualizarItens: "/api/v2/shop_flash_sale/update_shop_flash_sale_items",
  excluirOferta: "/api/v2/shop_flash_sale/delete_shop_flash_sale",
  excluirItens: "/api/v2/shop_flash_sale/delete_shop_flash_sale_items",
});

// HOTFIX 2026-12-08: a Shopee recusa get_time_slot_id com "start_time should be
// >= now" quando o start cai no segundo corrente (o relógio dela já avançou).
// Chamadas próximas de agora ganham esta margem; datas futuras não mudam.
const MARGEM_START_HORARIOS_SEGUNDOS = 30;

const ERROS_FLASH_SALE = Object.freeze({
  PARAMETRO_INVALIDO: [400, "Parâmetro inválido."],
  NAO_CONFIGURADO: [503, "App Shopee LIVE não configurado no servidor."],
  GRANT_NAO_ENCONTRADO: [404, "Esta Conta não tem grant Shopee LIVE."],
  GRANT_INATIVO: [409, "O grant Shopee desta Conta não está ativo. Autorize a loja de novo."],
  TOKEN_EXPIRADO: [409, "O access_token desta loja expirou. Rode o refresh manual em Shopee LIVE ou aguarde o refresh automático."],
  TOKEN_ILEGIVEL: [500, "O access_token gravado não pôde ser decifrado. Autorize a loja de novo."],
  SHOPEE_RECUSOU: [422, "A Shopee recusou a operação."],
  SHOPEE_INDISPONIVEL: [502, "A Shopee ou o gateway não respondeu como esperado."],
});

class ShopeeFlashSaleError extends Error {
  constructor(code, message, status, detalhe = null) {
    super(message);
    this.name = "ShopeeFlashSaleError";
    this.code = code;
    this.status = status;
    this.detalhe = detalhe;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, status: this.status, detalhe: this.detalhe };
  }
}

function invalido(mensagem) {
  const [status] = ERROS_FLASH_SALE.PARAMETRO_INVALIDO;
  return new ShopeeFlashSaleError("PARAMETRO_INVALIDO", mensagem, status);
}

function erroFlash(code, detalhe = null) {
  const [status, mensagem] = ERROS_FLASH_SALE[code];
  return new ShopeeFlashSaleError(code, mensagem, status, detalhe);
}

// id: number ou string só de dígitos, vira number, exige safe int > 0.
function idValido(valor) {
  let numero = null;
  if (typeof valor === "number") numero = valor;
  else if (typeof valor === "string" && /^[0-9]+$/.test(valor)) numero = Number(valor);
  return numero !== null && Number.isSafeInteger(numero) && numero > 0 ? numero : null;
}

function inteiroEntre(valor, min, max) {
  return typeof valor === "number" && Number.isSafeInteger(valor) && valor >= min && valor <= max;
}

function precoValido(valor) {
  return typeof valor === "number" && Number.isFinite(valor) && valor > 0;
}

function stockValido(valor) {
  return typeof valor === "number" && Number.isSafeInteger(valor) && valor >= 1;
}

function opcoesValidas(opcoes) {
  if (opcoes === null || typeof opcoes !== "object" || Array.isArray(opcoes)) throw invalido("opções inválidas.");
  return opcoes;
}

// ShopeeBusinessError → ShopeeFlashSaleError (por name, sem instanceof).
function mapearErroDeNegocio(err) {
  let code = "SHOPEE_INDISPONIVEL";
  if (err.code === "SHOPEE_API_RECUSOU") code = "SHOPEE_RECUSOU";
  else if (err.code === "SHOPEE_API_PARAMETRO_INVALIDO") code = "PARAMETRO_INVALIDO";
  else if (err.code === "SHOPEE_API_NAO_CONFIGURADO") code = "NAO_CONFIGURADO";
  return erroFlash(code, {
    causa: err.code ?? null,
    upstreamStatus: err.upstreamStatus ?? null,
    shopeeError: err.shopeeError ?? null,
    shopeeMessage: err.shopeeMessage ?? null,
    shopeeRequestId: err.shopeeRequestId ?? null,
    gatewayCode: err.gatewayCode ?? null,
    diagnostico: err.diagnostico ?? null,
  });
}

// SQLs do arquivo: somente leitura. Nunca escreve.
const SQL_GRANT = `SELECT shop_id, status, access_token_enc, access_token_expires_at
  FROM shopee_grants
 WHERE cliente_conta_id = $1 AND ambiente = 'live' AND app = 'marketing'`;

// Leitura de autorização sem tocar em token cifrado (nem decifrar).
const SQL_AUTORIZACAO = `SELECT shop_id, status, access_token_expires_at
  FROM shopee_grants
 WHERE cliente_conta_id = $1 AND ambiente = 'live' AND app = 'marketing'`;

// items de adicionarItens: reconstrói SÓ os campos da doc (whitelist).
function validarItemsAdicionar(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
    throw invalido("items deve ter de 1 a 50 itens.");
  }
  const itemIds = new Set();
  return items.map((item, indice) => {
    const prefixo = `items[${indice}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) throw invalido(`${prefixo} inválido.`);
    const itemId = idValido(item.item_id);
    if (!itemId) throw invalido(`${prefixo}.item_id inválido.`);
    if (itemIds.has(itemId)) throw invalido(`${prefixo}.item_id repetido.`);
    itemIds.add(itemId);
    if (!Number.isSafeInteger(item.purchase_limit) || item.purchase_limit < 0) {
      throw invalido(`${prefixo}.purchase_limit deve ser inteiro >= 0.`);
    }

    const comVariacao = item.models !== undefined && item.models !== null;
    const camposDeItem = item.item_input_promo_price !== undefined || item.item_stock !== undefined;
    if (comVariacao && camposDeItem) {
      throw invalido(`${prefixo} não pode combinar models com item_input_promo_price/item_stock.`);
    }

    if (comVariacao) {
      if (!Array.isArray(item.models) || item.models.length < 1 || item.models.length > 50) {
        throw invalido(`${prefixo}.models deve ter de 1 a 50 itens.`);
      }
      const modelIds = new Set();
      const models = item.models.map((model, i) => {
        const p = `${prefixo}.models[${i}]`;
        if (!model || typeof model !== "object" || Array.isArray(model)) throw invalido(`${p} inválido.`);
        const modelId = idValido(model.model_id);
        if (!modelId) throw invalido(`${p}.model_id inválido.`);
        if (modelIds.has(modelId)) throw invalido(`${p}.model_id repetido.`);
        modelIds.add(modelId);
        if (!precoValido(model.input_promo_price)) {
          throw invalido(`${p}.input_promo_price deve ser número finito > 0.`);
        }
        if (!stockValido(model.stock)) throw invalido(`${p}.stock deve ser inteiro >= 1.`);
        return { model_id: modelId, input_promo_price: model.input_promo_price, stock: model.stock };
      });
      return { item_id: itemId, purchase_limit: item.purchase_limit, models };
    }

    if (!precoValido(item.item_input_promo_price)) {
      throw invalido(`${prefixo}.item_input_promo_price deve ser número finito > 0.`);
    }
    if (!stockValido(item.item_stock)) throw invalido(`${prefixo}.item_stock deve ser inteiro >= 1.`);
    return {
      item_id: itemId,
      purchase_limit: item.purchase_limit,
      item_input_promo_price: item.item_input_promo_price,
      item_stock: item.item_stock,
    };
  });
}

// items de atualizarItens: reconstrói SÓ os campos da doc (whitelist).
function validarItemsAtualizar(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
    throw invalido("items deve ter de 1 a 50 itens.");
  }
  const itemIds = new Set();
  return items.map((item, indice) => {
    const prefixo = `items[${indice}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) throw invalido(`${prefixo} inválido.`);
    const itemId = idValido(item.item_id);
    if (!itemId) throw invalido(`${prefixo}.item_id inválido.`);
    if (itemIds.has(itemId)) throw invalido(`${prefixo}.item_id repetido.`);
    itemIds.add(itemId);

    const temPurchaseLimit = item.purchase_limit !== undefined && item.purchase_limit !== null;
    if (temPurchaseLimit && (!Number.isSafeInteger(item.purchase_limit) || item.purchase_limit < 0)) {
      throw invalido(`${prefixo}.purchase_limit deve ser inteiro >= 0.`);
    }

    const comVariacao = item.models !== undefined && item.models !== null;
    const camposDeItem = item.item_status !== undefined
      || item.item_input_promo_price !== undefined || item.item_stock !== undefined;
    if (comVariacao && camposDeItem) {
      throw invalido(`${prefixo} não pode combinar models com campos item_*.`);
    }

    const base = { item_id: itemId };
    if (temPurchaseLimit) base.purchase_limit = item.purchase_limit;

    if (comVariacao) {
      if (!Array.isArray(item.models) || item.models.length < 1 || item.models.length > 50) {
        throw invalido(`${prefixo}.models deve ter de 1 a 50 itens.`);
      }
      const modelIds = new Set();
      const models = item.models.map((model, i) => {
        const p = `${prefixo}.models[${i}]`;
        if (!model || typeof model !== "object" || Array.isArray(model)) throw invalido(`${p} inválido.`);
        const modelId = idValido(model.model_id);
        if (!modelId) throw invalido(`${p}.model_id inválido.`);
        if (modelIds.has(modelId)) throw invalido(`${p}.model_id repetido.`);
        modelIds.add(modelId);
        if (model.status !== 0 && model.status !== 1) throw invalido(`${p}.status deve ser 0 ou 1.`);
        const temPreco = model.input_promo_price !== undefined && model.input_promo_price !== null;
        const temStock = model.stock !== undefined && model.stock !== null;
        if ((temPreco || temStock) && model.status !== 1) {
          throw invalido(`${p}.status deve ser 1 para alterar input_promo_price/stock.`);
        }
        const limpo = { model_id: modelId, status: model.status };
        if (temPreco) {
          if (!precoValido(model.input_promo_price)) {
            throw invalido(`${p}.input_promo_price deve ser número finito > 0.`);
          }
          limpo.input_promo_price = model.input_promo_price;
        }
        if (temStock) {
          if (!stockValido(model.stock)) throw invalido(`${p}.stock deve ser inteiro >= 1.`);
          limpo.stock = model.stock;
        }
        return limpo;
      });
      return { ...base, models };
    }

    if (item.item_status !== 0 && item.item_status !== 1) throw invalido(`${prefixo}.item_status deve ser 0 ou 1.`);
    const temPreco = item.item_input_promo_price !== undefined && item.item_input_promo_price !== null;
    const temStock = item.item_stock !== undefined && item.item_stock !== null;
    if ((temPreco || temStock) && item.item_status !== 1) {
      throw invalido(`${prefixo}.item_status deve ser 1 para alterar item_input_promo_price/item_stock.`);
    }
    const limpo = { ...base, item_status: item.item_status };
    if (temPreco) {
      if (!precoValido(item.item_input_promo_price)) {
        throw invalido(`${prefixo}.item_input_promo_price deve ser número finito > 0.`);
      }
      limpo.item_input_promo_price = item.item_input_promo_price;
    }
    if (temStock) {
      if (!stockValido(item.item_stock)) throw invalido(`${prefixo}.item_stock deve ser inteiro >= 1.`);
      limpo.item_stock = item.item_stock;
    }
    return limpo;
  });
}

function createShopeeFlashSaleService({
  db,
  client,
  readLive,
  validarConta,
  ensureSchema,
  decifrar,
  now = Date.now,
} = {}) {
  // require preguiçoso: só quando o default é realmente necessário.
  let _db = db;
  const obterDb = () => {
    if (_db === undefined) _db = require("../../config/database");
    return _db;
  };
  let _client = client;
  const obterClient = () => {
    if (_client === undefined) _client = require("./shopeeBusinessClient").shopeeBusinessClient;
    return _client;
  };
  let _readLive = readLive;
  const obterReadLive = () => {
    if (_readLive === undefined) _readLive = require("./shopeeLiveConfig").readLiveConfig;
    return _readLive;
  };
  let _validarConta = validarConta;
  const obterValidarConta = () => {
    if (_validarConta === undefined) _validarConta = require("./shopeeGrantService").validarContaShopee;
    return _validarConta;
  };
  let _ensureSchema = ensureSchema;
  const obterEnsureSchema = () => {
    if (_ensureSchema === undefined) _ensureSchema = require("../schema/schemaEnsure").ensureShopeeGrantsSchema;
    return _ensureSchema;
  };
  let _decifrar = decifrar;
  const obterDecifrar = () => {
    if (_decifrar === undefined) _decifrar = require("./shopeeTokenCrypto").decifrar;
    return _decifrar;
  };

  // Credencial da Conta: validarConta → config → SELECT do grant → decifra.
  async function resolverCredencial(clienteContaId) {
    await obterValidarConta()(clienteContaId, obterDb());
    const contaId = Number(clienteContaId);
    if (!Number.isSafeInteger(contaId) || contaId <= 0) throw invalido("clienteContaId inválido.");

    const config = obterReadLive()("marketing");
    if (!config || config.configured !== true) {
      throw erroFlash("NAO_CONFIGURADO", { faltando: (config && config.faltando) || [] });
    }

    const database = obterDb();
    await obterEnsureSchema()(database);
    const resultado = await database.query(SQL_GRANT, [contaId]);
    const linha = resultado && resultado.rows ? resultado.rows[0] : null;
    if (!linha) throw erroFlash("GRANT_NAO_ENCONTRADO");
    if (linha.status !== "active") throw erroFlash("GRANT_INATIVO");

    const expiraEm = linha.access_token_expires_at == null
      ? null
      : new Date(linha.access_token_expires_at).getTime();
    if (expiraEm === null || Number.isNaN(expiraEm) || expiraEm <= now()) throw erroFlash("TOKEN_EXPIRADO");

    const shopId = Number(linha.shop_id);
    let accessToken;
    try {
      accessToken = obterDecifrar()(
        linha.access_token_enc,
        { ambiente: "live", app: "marketing", shopId, tipo: "access" },
        config.chaveCifra
      );
    } catch (_) {
      throw erroFlash("TOKEN_ILEGIVEL");
    }
    return { clienteContaId: contaId, shopId, accessToken, config };
  }

  async function executar(clienteContaId, requisicao) {
    const credencial = await resolverCredencial(clienteContaId);
    let resposta;
    try {
      resposta = await obterClient().call(
        credencial.config,
        { shopId: credencial.shopId, accessToken: credencial.accessToken },
        requisicao
      );
    } catch (err) {
      if (err && err.name === "ShopeeBusinessError") throw mapearErroDeNegocio(err);
      throw err;
    }
    return {
      clienteContaId: credencial.clienteContaId,
      shopId: String(credencial.shopId),
      shopeeRequestId: resposta && resposta.shopeeRequestId != null ? resposta.shopeeRequestId : null,
      aviso: resposta && resposta.aviso != null ? resposta.aviso : null,
      dados: resposta && resposta.response !== undefined ? resposta.response : null,
    };
  }

  // Autorização da Conta: valida a conta e lê só metadados do grant (sem
  // access_token_enc, sem decifrar, sem chamar a Shopee).
  async function statusAutorizacao(clienteContaId) {
    await obterValidarConta()(clienteContaId, obterDb());
    const contaId = Number(clienteContaId);
    if (!Number.isSafeInteger(contaId) || contaId <= 0) throw invalido("clienteContaId inválido.");

    const database = obterDb();
    const resultado = await database.query(SQL_AUTORIZACAO, [contaId]);
    const linha = resultado && resultado.rows ? resultado.rows[0] : null;

    let grantStatus = null;
    let expirada = false;
    if (linha) {
      grantStatus = linha.status === "active" ? "active" : "revoked";
      const expiraEm = linha.access_token_expires_at == null
        ? null
        : new Date(linha.access_token_expires_at).getTime();
      expirada = expiraEm === null || Number.isNaN(expiraEm) || expiraEm <= now();
    }

    return {
      clienteContaId: contaId,
      autorizada: grantStatus === "active" && !expirada,
      grantStatus,
      expirada,
    };
  }

  async function listarOfertas(clienteContaId, opcoes = {}) {
    const { type = 0, offset = 0, limit = 20, startTime, endTime } = opcoesValidas(opcoes);
    if (type !== 0 && type !== 1 && type !== 2 && type !== 3) throw invalido("type deve ser 0, 1, 2 ou 3.");
    if (!inteiroEntre(offset, 0, 1000)) throw invalido("offset deve ser inteiro entre 0 e 1000.");
    if (!inteiroEntre(limit, 1, 100)) throw invalido("limit deve ser inteiro entre 1 e 100.");
    const params = { type, offset, limit };
    const temInicio = startTime !== undefined && startTime !== null;
    const temFim = endTime !== undefined && endTime !== null;
    if (temInicio !== temFim) throw invalido("startTime e endTime devem ser informados juntos.");
    if (temInicio) {
      if (!Number.isSafeInteger(startTime) || startTime <= 0) throw invalido("startTime inválido.");
      if (!Number.isSafeInteger(endTime) || endTime <= 0) throw invalido("endTime inválido.");
      if (startTime >= endTime) throw invalido("startTime deve ser menor que endTime.");
      params.start_time = startTime;
      params.end_time = endTime;
    }
    return executar(clienteContaId, { method: "GET", path: PATHS.listarOfertas, params });
  }

  async function obterOferta(clienteContaId, flashSaleId) {
    const id = idValido(flashSaleId);
    if (!id) throw invalido("flash_sale_id inválido.");
    return executar(clienteContaId, { method: "GET", path: PATHS.obterOferta, params: { flash_sale_id: id } });
  }

  async function listarItensOferta(clienteContaId, flashSaleId, opcoes = {}) {
    const id = idValido(flashSaleId);
    if (!id) throw invalido("flash_sale_id inválido.");
    const { offset = 0, limit = 50 } = opcoesValidas(opcoes);
    if (!inteiroEntre(offset, 0, 1000)) throw invalido("offset deve ser inteiro entre 0 e 1000.");
    if (!inteiroEntre(limit, 1, 100)) throw invalido("limit deve ser inteiro entre 1 e 100.");
    return executar(clienteContaId, {
      method: "GET",
      path: PATHS.listarItensOferta,
      params: { flash_sale_id: id, offset, limit },
    });
  }

  async function listarHorarios(clienteContaId, opcoes = {}) {
    const { startTime, endTime } = opcoesValidas(opcoes);
    if (startTime === undefined || startTime === null || endTime === undefined || endTime === null) {
      throw invalido("start_time e end_time são obrigatórios.");
    }
    if (!Number.isSafeInteger(startTime) || startTime <= 0) throw invalido("start_time inválido.");
    if (!Number.isSafeInteger(endTime) || endTime <= 0) throw invalido("end_time inválido.");
    if (startTime >= endTime) throw invalido("start_time deve ser menor que end_time.");
    const agoraSegundos = Math.floor(now() / 1000);
    if (startTime < agoraSegundos - 60) throw invalido("start_time não pode estar no passado.");
    if (endTime > 2145887999) throw invalido("end_time excede o máximo permitido.");

    // Só aproxima para a margem quando o start pedido está dentro dela; um
    // start já futuro (ex.: amanhã) chega à Shopee sem deslocamento.
    const startTimeEfetivo = Math.max(startTime, agoraSegundos + MARGEM_START_HORARIOS_SEGUNDOS);
    if (startTimeEfetivo >= endTime) {
      throw invalido(`start_time com margem de ${MARGEM_START_HORARIOS_SEGUNDOS}s deve ser menor que end_time.`);
    }

    return executar(clienteContaId, {
      method: "GET",
      path: PATHS.listarHorarios,
      params: { start_time: startTimeEfetivo, end_time: endTime },
    });
  }

  async function obterCriteriosItens(clienteContaId) {
    return executar(clienteContaId, { method: "GET", path: PATHS.obterCriteriosItens, params: {} });
  }

  async function criarOferta(clienteContaId, opcoes = {}) {
    const { timeslotId } = opcoesValidas(opcoes);
    const id = idValido(timeslotId);
    if (!id) throw invalido("timeslot_id inválido.");
    return executar(clienteContaId, { method: "POST", path: PATHS.criarOferta, params: { timeslot_id: id } });
  }

  async function adicionarItens(clienteContaId, flashSaleId, items) {
    const id = idValido(flashSaleId);
    if (!id) throw invalido("flash_sale_id inválido.");
    const limpos = validarItemsAdicionar(items);
    return executar(clienteContaId, {
      method: "POST",
      path: PATHS.adicionarItens,
      params: { flash_sale_id: id, items: limpos },
    });
  }

  async function atualizarStatusOferta(clienteContaId, flashSaleId, status) {
    const id = idValido(flashSaleId);
    if (!id) throw invalido("flash_sale_id inválido.");
    if (status !== 1 && status !== 2) throw invalido("status deve ser 1 ou 2.");
    return executar(clienteContaId, {
      method: "POST",
      path: PATHS.atualizarStatusOferta,
      params: { flash_sale_id: id, status },
    });
  }

  async function atualizarItens(clienteContaId, flashSaleId, items) {
    const id = idValido(flashSaleId);
    if (!id) throw invalido("flash_sale_id inválido.");
    const limpos = validarItemsAtualizar(items);
    return executar(clienteContaId, {
      method: "POST",
      path: PATHS.atualizarItens,
      params: { flash_sale_id: id, items: limpos },
    });
  }

  async function excluirOferta(clienteContaId, flashSaleId) {
    const id = idValido(flashSaleId);
    if (!id) throw invalido("flash_sale_id inválido.");
    return executar(clienteContaId, { method: "POST", path: PATHS.excluirOferta, params: { flash_sale_id: id } });
  }

  async function excluirItens(clienteContaId, flashSaleId, itemIds) {
    const id = idValido(flashSaleId);
    if (!id) throw invalido("flash_sale_id inválido.");
    if (!Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 50) {
      throw invalido("item_ids deve ter de 1 a 50 ids.");
    }
    const ids = [];
    const vistos = new Set();
    itemIds.forEach((valor, indice) => {
      const itemId = idValido(valor);
      if (!itemId) throw invalido(`item_ids[${indice}] inválido.`);
      if (vistos.has(itemId)) throw invalido(`item_ids[${indice}] repetido.`);
      vistos.add(itemId);
      ids.push(itemId);
    });
    return executar(clienteContaId, {
      method: "POST",
      path: PATHS.excluirItens,
      params: { flash_sale_id: id, item_ids: ids },
    });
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

module.exports = {
  createShopeeFlashSaleService,
  ShopeeFlashSaleError,
  ERROS_FLASH_SALE,
  PATHS,
};
