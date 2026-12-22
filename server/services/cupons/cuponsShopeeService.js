// Cupons — leitura de vouchers da Shopee (módulo voucher v2, app LIVE marketing).
//
// Somente LEITURA: os únicos endpoints usados são get_voucher_list e get_voucher,
// ambos GET pelo gateway de IP fixo (shopeeBusinessClient). Zero SQL de escrita:
// o único SELECT é o do grant. O access_token nunca sai do escopo da chamada.
//
// Defaults (db/client/readLive/validarConta/ensureSchema/decifrar) são resolvidos
// de forma PREGUIÇOSA, dentro da fábrica, para o módulo carregar mesmo sem
// shopeeBusinessClient.js e sem banco (os testes injetam tudo).
//
// Regra do commit 5244560: grant.shop_id tem de ser a loja atual da Conta
// (cliente_contas.external_account_id); nulo ou diferente →
// SHOPEE_LOJA_DIVERGENTE ANTES de decifrar o token ou chamar a Shopee.
//
// Desenho: C:/Users/vicap/venforce-cupons/DESENHO-CUPONS.md §1–§3, §6, §8.

const { erroCupons, montarCupom, numeroOuNull, normalizarAudiencia } = require("./cuponsModelo");

const PATHS = Object.freeze({
  listar: "/api/v2/voucher/get_voucher_list",
  detalhe: "/api/v2/voucher/get_voucher",
});

const TIMEOUT_MS = 15000;
const MAX_PAGINAS = 10;
const TAMANHO_PAGINA = 100;
const DICA_VOUCHER_NAO_LIBERADO = "O gateway de IP fixo ainda não libera o módulo voucher.";
const AVISO_MOEDAS = "cupons de moedas exibidos sem valor";
const AVISO_TRUNCADO = `Lista limitada a ${MAX_PAGINAS} páginas; há mais cupons na Shopee.`;

// ShopeeGrantError.code (validarContaShopee) → código do cuponsModelo.ERROS.
const ERROS_GRANT_PARA_CUPONS = Object.freeze({
  MARKETPLACE_INCORRETO: "MARKETPLACE_INCORRETO",
  CONTA_INATIVA: "CONTA_INATIVA",
  CLIENTE_INATIVO: "CLIENTE_INATIVO",
  CONTA_NAO_ENCONTRADA: "CONTA_NAO_ENCONTRADA",
});

// Único SQL do arquivo (leitura). Nunca escreve.
const SQL_GRANT = `SELECT shop_id, status, access_token_enc, access_token_expires_at
  FROM shopee_grants
 WHERE cliente_conta_id = $1 AND ambiente = 'live' AND app = 'marketing'`;

function ehCuponsError(err) {
  return Boolean(err) && err.name === "CuponsError";
}

function erroIndisponivel() {
  return erroCupons("MARKETPLACE_INDISPONIVEL");
}

function textoDeErroShopee(err) {
  return String((err && err.shopeeError) || "").toLowerCase();
}

// ShopeeBusinessError → CuponsError. Nunca repassa shopeeMessage nem corpo cru.
function traduzirErroShopee(err) {
  if (!err || err.name !== "ShopeeBusinessError") return erroIndisponivel();
  if (err.gatewayCode === "PATH_NOT_ALLOWED" || err.diagnostico === "PATH_FORA_DA_ALLOWLIST") {
    return erroCupons("SHOPEE_VOUCHER_NAO_LIBERADO", { dica: DICA_VOUCHER_NAO_LIBERADO });
  }
  if (err.diagnostico === "SEM_PERMISSAO" || textoDeErroShopee(err).includes("permission")) {
    return erroCupons("SHOPEE_SEM_PERMISSAO_VOUCHER");
  }
  if (err.diagnostico === "TOKEN_RECUSADO") return erroCupons("SHOPEE_TOKEN_EXPIRADO");
  if (err.code === "SHOPEE_API_NAO_CONFIGURADO") return erroCupons("SHOPEE_NAO_CONFIGURADO");
  if (err.code === "SHOPEE_API_RECUSOU") return erroCupons("SHOPEE_RECUSOU");
  return erroIndisponivel();
}

// Copia a config (preserva propriedades NÃO enumeráveis, como partnerKey e
// chaveCifra) e garante timeoutMs >= 15000 sem mutar o objeto original.
function configComTimeout(config) {
  const atual = Number(config && config.timeoutMs);
  const timeoutMs = Math.max(Number.isFinite(atual) ? atual : 0, TIMEOUT_MS);
  const descritores = Object.getOwnPropertyDescriptors(config);
  delete descritores.timeoutMs;
  const copia = Object.create(Object.getPrototypeOf(config), descritores);
  Object.defineProperty(copia, "timeoutMs", {
    value: timeoutMs,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return copia;
}

function segundosParaMs(valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n * 1000 : null;
}

function descontoMaximoDoDetalhe(bruto) {
  if (bruto.max_price === null || bruto.max_price === undefined || bruto.max_price === "") return null;
  const n = Number(bruto.max_price);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// ── ADENDO 2: audiência e somente leitura ──────────────────────────────────
// Códigos oficiais (open.shopee.com, v2.voucher.get_voucher e get_voucher_list):
// voucher_purpose: 0 normal, 1 welcome, 2 referral, 3 shop_follow, 4 shop_game,
//   5 free_gift, 6 membership, 7 Ads.
// usecase (get_voucher): 1 shop voucher, 2 product voucher, 3 new buyer,
//   4 repeat buyer, 5 private, 6 live, 7 video, 8 campaign, 9 follow prize,
//   10 membership, 11 game prize, 12 sample.
// target_voucher: 1 new user, 2 repeat buyer (1 pedido), 3 repeat buyer (2 pedidos).
// Comum (ausente/0 em purpose/target, 1/2 em usecase) → "todos". Os demais viram
// bruto textual para normalizarAudiencia(): conhecidos viram a audiência do
// modelo; não conhecidos viram "desconhecida" + bruto sanitizado (somente
// leitura), nunca descartando o cupom. [NÃO CONFIRMADO] o retorno real desses
// campos na API pública BR; a leitura é tolerante (número ou texto).
const USECASE_COMUM = new Set([0, 1, 2]);
const USECASE_COMUM_TEXTO = new Set(["shop_voucher", "product_voucher"]);
const PURPOSE_COMUM_TEXTO = new Set(["normal"]);
const TARGET_COMUM_TEXTO = new Set(["normal"]);
const AUDIENCIA_POR_USECASE = Object.freeze({
  3: "new_buyer",
  4: "repeat_buyers",
  5: "private",
  6: "live",
  7: "video",
  8: "campaign",
  9: "followers",
  10: "membership",
  11: "game_prize",
  12: "sample",
});
const AUDIENCIA_POR_PURPOSE = Object.freeze({
  1: "welcome",
  2: "referral",
  3: "followers",
  4: "shop_game",
  5: "free_gift",
  6: "membership",
  7: "ads",
});
const AUDIENCIA_POR_TARGET = Object.freeze({
  1: "new_user",
  2: "repeat_buyers",
  3: "repeat_buyers",
});

function codigoNumerico(valor) {
  if (typeof valor === "number" && Number.isInteger(valor)) return valor;
  if (typeof valor === "string" && /^\d+$/.test(valor.trim())) return Number(valor.trim());
  return null;
}

function textoNaoComum(valor, comuns) {
  if (typeof valor !== "string") return null;
  const texto = valor.trim();
  if (!texto) return null;
  const chave = texto.toLowerCase().replace(/[\s-]+/g, "_");
  return comuns.has(chave) ? null : texto;
}

function brutoDaAudiencia(bruto) {
  const usecase = codigoNumerico(bruto.usecase);
  if (usecase !== null) {
    if (!USECASE_COMUM.has(usecase)) {
      return AUDIENCIA_POR_USECASE[usecase] || `usecase_${usecase}`;
    }
  } else {
    const texto = textoNaoComum(bruto.usecase, USECASE_COMUM_TEXTO);
    if (texto) return texto;
  }

  const purpose = codigoNumerico(bruto.voucher_purpose);
  if (purpose !== null) {
    if (purpose !== 0) return AUDIENCIA_POR_PURPOSE[purpose] || `voucher_purpose_${purpose}`;
  } else {
    const texto = textoNaoComum(bruto.voucher_purpose, PURPOSE_COMUM_TEXTO);
    if (texto) return texto;
  }

  const target = codigoNumerico(bruto.target_voucher);
  if (target !== null) {
    if (target !== 0) return AUDIENCIA_POR_TARGET[target] || `target_voucher_${target}`;
  } else {
    const texto = textoNaoComum(bruto.target_voucher, TARGET_COMUM_TEXTO);
    if (texto) return texto;
  }
  return null;
}

function audienciaDoVoucher(bruto) {
  const texto = brutoDaAudiencia(bruto);
  if (texto === null) return { audiencia: "todos", audiencia_bruta: null };
  return normalizarAudiencia(texto);
}

// Status derivado (a API não devolve status no item): start/end em segundos.
// Fronteiras: now == start e now == end são "ativo".
function derivarStatus(bruto, agoraMs) {
  const inicioMs = segundosParaMs(bruto.start_time);
  const fimMs = segundosParaMs(bruto.end_time);
  if (inicioMs === null || fimMs === null) {
    return { status_exibicao: "desconhecido", status_origem: null };
  }
  if (agoraMs < inicioMs) return { status_exibicao: "agendado", status_origem: "upcoming" };
  if (agoraMs > fimMs) return { status_exibicao: "encerrado", status_origem: "expired" };
  return { status_exibicao: "ativo", status_origem: "ongoing" };
}

function recompensaDe(bruto) {
  if (bruto.reward_type === 1) {
    return { tipo: "valor", valor: numeroOuNull(bruto.discount_amount), moedas: false };
  }
  if (bruto.reward_type === 2) {
    return { tipo: "percentual", valor: numeroOuNull(bruto.percentage), moedas: false };
  }
  if (bruto.reward_type === 3) return { tipo: null, valor: null, moedas: true };
  return { tipo: null, valor: null, moedas: false };
}

function escopoDe(bruto) {
  if (bruto.voucher_type === 1) return "loja";
  if (bruto.voucher_type === 2) return "produtos";
  return null;
}

function mapearCupom(bruto, { completo, agoraMs }) {
  const status = derivarStatus(bruto, agoraMs);
  const recompensa = recompensaDe(bruto);
  const audiencia = audienciaDoVoucher(bruto);
  const id = bruto.voucher_id === null || bruto.voucher_id === undefined ? null : String(bruto.voucher_id);
  const cupom = montarCupom({
    marketplace: "shopee",
    id,
    nome: bruto.voucher_name,
    codigo: bruto.voucher_code,
    publico: null,
    escopo: escopoDe(bruto),
    tipo: recompensa.tipo,
    valor: recompensa.valor,
    desconto_maximo: completo ? descontoMaximoDoDetalhe(bruto) : null,
    valor_minimo: completo ? numeroOuNull(bruto.min_basket_price) : null,
    orcamento: null,
    saldo: null,
    usos: bruto.current_usage,
    limite_usos: bruto.usage_quantity,
    inicio: segundosParaMs(bruto.start_time),
    fim: segundosParaMs(bruto.end_time),
    status_origem: status.status_origem,
    status_exibicao: status.status_exibicao,
    criado_pela_plataforma: bruto.is_admin === true,
    audiencia: audiencia.audiencia,
    audiencia_origem: "campo",
    audiencia_bruta: audiencia.audiencia_bruta,
    aplicacao: "codigo",
    renovacao_automatica: null,
    todos_anuncios: bruto.voucher_type === 1 ? true : bruto.voucher_type === 2 ? false : null,
    itens_total: completo && bruto.voucher_type === 2 && Array.isArray(bruto.item_id_list)
      ? bruto.item_id_list.length
      : null,
    detalhe_completo: completo === true,
  });
  return { cupom, moedas: recompensa.moedas };
}

// cupomId: ^\d{1,20}$ e no máximo Number.MAX_SAFE_INTEGER; senão PARAMETRO_INVALIDO.
function validarIdCupom(cupomId) {
  let texto = null;
  if (typeof cupomId === "string") texto = cupomId;
  else if (typeof cupomId === "number" && Number.isSafeInteger(cupomId)) texto = String(cupomId);
  if (texto === null || !/^\d{1,20}$/.test(texto)) {
    throw erroCupons("PARAMETRO_INVALIDO", { campo: "cupomId" });
  }
  const numero = Number(texto);
  if (!Number.isSafeInteger(numero) || numero > Number.MAX_SAFE_INTEGER) {
    throw erroCupons("PARAMETRO_INVALIDO", { campo: "cupomId" });
  }
  return numero;
}

function respostaVazia(dados) {
  if (dados === null || dados === undefined) return true;
  if (typeof dados === "string") return dados.trim() === "";
  if (typeof dados !== "object" || Array.isArray(dados)) return true;
  return Object.keys(dados).length === 0;
}

function createCuponsShopeeService({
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
    if (_client === undefined) _client = require("../shopee/shopeeBusinessClient").shopeeBusinessClient;
    return _client;
  };
  let _readLive = readLive;
  const obterReadLive = () => {
    if (_readLive === undefined) _readLive = require("../shopee/shopeeLiveConfig").readLiveConfig;
    return _readLive;
  };
  let _validarConta = validarConta;
  const obterValidarConta = () => {
    if (_validarConta === undefined) _validarConta = require("../shopee/shopeeGrantService").validarContaShopee;
    return _validarConta;
  };
  let _ensureSchema = ensureSchema;
  const obterEnsureSchema = () => {
    if (_ensureSchema === undefined) _ensureSchema = require("../schema/schemaEnsure").ensureShopeeGrantsSchema;
    return _ensureSchema;
  };
  let _decifrar = decifrar;
  const obterDecifrar = () => {
    if (_decifrar === undefined) _decifrar = require("../shopee/shopeeTokenCrypto").decifrar;
    return _decifrar;
  };

  // Credencial da Conta: validarConta → config → SELECT do grant → loja atual
  // → decifra. Ordem fixa: loja divergente é recusada ANTES de decifrar.
  async function resolverCredencial(conta) {
    if (!conta || conta.marketplace !== "shopee") throw erroCupons("MARKETPLACE_INCORRETO");

    const database = obterDb();
    try {
      await obterValidarConta()(conta.id, database);
    } catch (err) {
      if (ehCuponsError(err)) throw err;
      if (err && err.name === "ShopeeGrantError") {
        const mapeado = ERROS_GRANT_PARA_CUPONS[err.code];
        if (mapeado) throw erroCupons(mapeado);
        if (err.code === "CONTA_INVALIDA") throw erroCupons("PARAMETRO_INVALIDO", { campo: "contaId" });
      }
      throw erroIndisponivel();
    }

    const contaId = Number(conta.id);
    if (!Number.isSafeInteger(contaId) || contaId <= 0) {
      throw erroCupons("PARAMETRO_INVALIDO", { campo: "contaId" });
    }

    const config = obterReadLive()("marketing");
    if (!config || config.configured !== true) {
      throw erroCupons("SHOPEE_NAO_CONFIGURADO", { faltando: (config && config.faltando) || [] });
    }

    await obterEnsureSchema()(database);
    const resultado = await database.query(SQL_GRANT, [contaId]);
    const linha = resultado && resultado.rows ? resultado.rows[0] : null;
    if (!linha) throw erroCupons("SHOPEE_SEM_GRANT");
    if (linha.status !== "active") throw erroCupons("SHOPEE_GRANT_INATIVO");

    const expiraEm = linha.access_token_expires_at == null
      ? null
      : new Date(linha.access_token_expires_at).getTime();
    if (expiraEm === null || Number.isNaN(expiraEm) || expiraEm <= now()) {
      throw erroCupons("SHOPEE_TOKEN_EXPIRADO");
    }

    if (conta.externalAccountId === null || conta.externalAccountId === undefined
      || linha.shop_id === null || linha.shop_id === undefined
      || String(linha.shop_id) !== String(conta.externalAccountId)) {
      throw erroCupons("SHOPEE_LOJA_DIVERGENTE");
    }

    const shopId = Number(linha.shop_id);
    let accessToken;
    try {
      accessToken = obterDecifrar()(
        linha.access_token_enc,
        { ambiente: "live", app: "marketing", shopId, tipo: "access" },
        config.chaveCifra
      );
    } catch (_) {
      throw erroCupons("SHOPEE_TOKEN_ILEGIVEL");
    }
    return { contaId, shopId, accessToken, config };
  }

  async function chamarClient(credencial, requisicao) {
    return obterClient().call(
      configComTimeout(credencial.config),
      { shopId: credencial.shopId, accessToken: credencial.accessToken },
      requisicao
    );
  }

  async function chamarShopee(credencial, requisicao) {
    try {
      return await chamarClient(credencial, requisicao);
    } catch (err) {
      throw traduzirErroShopee(err);
    }
  }

  async function listarInterno(conta) {
    const credencial = await resolverCredencial(conta);
    const agoraMs = now();
    const cupons = [];
    const avisos = [];
    let avisouMoedas = false;
    let truncado = false;
    let pagina = 1;

    while (pagina <= MAX_PAGINAS) {
      const resposta = await chamarShopee(credencial, {
        method: "GET",
        path: PATHS.listar,
        params: { status: "all", page_no: pagina, page_size: TAMANHO_PAGINA },
      });
      const dados = resposta && resposta.response;
      if (!dados || typeof dados !== "object" || Array.isArray(dados)) throw erroIndisponivel();

      const lista = Array.isArray(dados.voucher_list) ? dados.voucher_list : [];
      for (const bruto of lista) {
        if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) continue;
        if (bruto.voucher_id === null || bruto.voucher_id === undefined || String(bruto.voucher_id).trim() === "") continue;
        const { cupom, moedas } = mapearCupom(bruto, { completo: false, agoraMs });
        cupons.push(cupom);
        if (moedas && !avisouMoedas) {
          avisouMoedas = true;
          avisos.push(AVISO_MOEDAS);
        }
      }

      if (dados.more !== true) break;
      if (pagina === MAX_PAGINAS) {
        truncado = true;
        avisos.push(AVISO_TRUNCADO);
        break;
      }
      pagina += 1;
    }

    return { cupons, avisos, truncado };
  }

  async function listar(conta) {
    try {
      return await listarInterno(conta);
    } catch (err) {
      if (ehCuponsError(err)) throw err;
      throw erroIndisponivel();
    }
  }

  async function detalheInterno(conta, cupomId) {
    const id = validarIdCupom(cupomId);
    const credencial = await resolverCredencial(conta);
    let resposta;
    try {
      resposta = await chamarClient(credencial, {
        method: "GET",
        path: PATHS.detalhe,
        params: { voucher_id: id },
      });
    } catch (err) {
      if (err && err.name === "ShopeeBusinessError"
        && /not_exist|not_found|voucher_not_exist/.test(textoDeErroShopee(err))) {
        throw erroCupons("CUPOM_NAO_ENCONTRADO");
      }
      throw traduzirErroShopee(err);
    }

    const dados = resposta && resposta.response;
    if (respostaVazia(dados)
      || dados.voucher_id === null || dados.voucher_id === undefined
      || String(dados.voucher_id) !== String(id)) {
      throw erroCupons("CUPOM_NAO_ENCONTRADO");
    }

    const { cupom } = mapearCupom(dados, { completo: true, agoraMs: now() });
    return { cupom };
  }

  async function detalhe(conta, cupomId) {
    try {
      return await detalheInterno(conta, cupomId);
    } catch (err) {
      if (ehCuponsError(err)) throw err;
      throw erroIndisponivel();
    }
  }

  async function status(conta) {
    try {
      const credencial = await resolverCredencial(conta);
      await chamarShopee(credencial, {
        method: "GET",
        path: PATHS.listar,
        params: { status: "upcoming", page_no: 1, page_size: 1 },
      });
      return { marketplace: "shopee", suportado: true, pronto: true, code: null, mensagem: null, dica: null };
    } catch (err) {
      if (ehCuponsError(err)) {
        if (err.code === "MARKETPLACE_INDISPONIVEL") throw err;
        return {
          marketplace: "shopee",
          suportado: true,
          pronto: false,
          code: err.code,
          mensagem: err.message,
          dica: err.dica || null,
        };
      }
      throw erroIndisponivel();
    }
  }

  // Onda 3 (aditivo): o adaptador de escrita (cuponsShopeeEscrita) reutiliza a
  // MESMA resolução de credencial/loja e a chamada crua (sem tradução de leitura).
  return {
    status,
    listar,
    detalhe,
    _interno: { resolverCredencial, chamarClient },
  };
}

const cuponsShopeeService = createCuponsShopeeService();

module.exports = {
  createCuponsShopeeService,
  cuponsShopeeService,
  traduzirErroShopee,
  PATHS,
};
