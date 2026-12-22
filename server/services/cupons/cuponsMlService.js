const {
  ERROS,
  CuponsError,
  erroCupons,
  montarCupom,
  numeroOuNull,
  textoOuNull,
  resolverAudiencia,
} = require("./cuponsModelo");

const LIMITE_PAGINA_ML = 50;
const MAX_PAGINAS_ML = 40;
const AVISO_PAGINACAO_TRUNCADA = `lista de promoções do ML truncada após ${MAX_PAGINAS_ML} páginas; alguns cupons podem não aparecer`;
const TIPO_CUPOM_ML = "SELLER_COUPON_CAMPAIGN";
const REGEX_ID_CUPOM_ML = /^C-MLB\d{1,20}$/;
const CAMPOS_ANINHADOS_CUPOM = ["coupon_details", "couponDetails"];

const ALIAS_AUDIENCIA = ["audience_type", "audienceType", "audience"];
const ALIAS_APLICACAO = ["coupon_application_method", "couponApplicationMethod"];
const ALIAS_COUPON_CODE = ["coupon_code", "couponCode"];
const ALIAS_RECURRENT = ["recurrent"];
const ALIAS_ALL_ITEMS = ["all_items_coupon", "allItemsCoupon"];
const ALIAS_CAPABILITY = ["is_capability_coupon", "isCapabilityCoupon"];
const ALIAS_BUDGET = ["budget"];
const ALIAS_MIN_PURCHASE = ["min_purchase_amount", "minPurchaseAmount", "minPurchaseAmountValue", "min_purchase_amount_value"];
const ALIAS_MAX_PURCHASE = ["max_purchase_amount", "maxPurchaseAmount", "maxPurchaseAmountValue", "max_purchase_amount_value"];
const ALIAS_FIXED_AMOUNT = ["fixed_amount", "fixedAmount"];
const ALIAS_FIXED_PERCENTAGE = ["fixed_percentage", "fixedPercentage"];
const ALIAS_BENEFIT_VALUE = ["benefit_value", "benefitValue"];
const ALIAS_SUB_TYPE = ["sub_type", "subType", "promoSubType", "promo_sub_type"];
const ALIAS_REMAINING_BUDGET = ["remaining_budget", "remainingBudget"];
const ALIAS_USED_COUPONS = ["used_coupons", "usedCoupons"];
const ALIAS_NAME = ["name", "title"];
const ALIAS_START_DATE = ["start_date", "startDate"];
const ALIAS_FINISH_DATE = ["finish_date", "finishDate", "end_date", "endDate"];

const STATUS_EXIBICAO_ML = Object.freeze({
  pending: "agendado",
  started: "ativo",
  finished: "encerrado",
  deleted: "excluido",
});

const ESTADOS_DETALHAVEIS = new Set(["pending", "started"]);

function statusExibicaoMl(status) {
  const chave = String(status ?? "").trim().toLowerCase();
  return STATUS_EXIBICAO_ML[chave] || "desconhecido";
}

function ehTipoCupomMl(type) {
  return typeof type === "string" && type.toUpperCase().includes("COUPON");
}

function tokenSearchAfter(data) {
  const p = data && data.paging && typeof data.paging === "object" && !Array.isArray(data.paging) ? data.paging : {};
  const t = p.searchAfter ?? p.search_after ?? (data && (data.searchAfter ?? data.search_after));
  return t != null && String(t) !== "" ? String(t) : null;
}

function esperaDo429(resp) {
  const ra = numeroOuNull(resp && resp.retryAfter);
  if (ra !== null && ra >= 0) return Math.min(ra * 1000, 15000);
  return 1500;
}

function resolverTipo(subTypeRaw, fixedAmount, fixedPercentage) {
  const temAmount = fixedAmount !== undefined && fixedAmount !== null && fixedAmount !== "";
  const temPercent = fixedPercentage !== undefined && fixedPercentage !== null && fixedPercentage !== "";
  const sub = String(subTypeRaw || "").trim().toUpperCase();
  let tipo = sub === "FIXED_AMOUNT" ? "valor" : sub === "FIXED_PERCENTAGE" ? "percentual" : null;
  if (temPercent && !temAmount) tipo = "percentual";
  else if (temAmount && !temPercent) tipo = "valor";
  return tipo;
}

function valorPresente(v) {
  if (v === undefined || v === null) return false;
  if (typeof v === "string" && v.trim() === "") return false;
  return true;
}

function pegarCampo(obj, aliases) {
  if (!obj || typeof obj !== "object") return undefined;
  for (const alias of aliases) {
    const v = obj[alias];
    if (valorPresente(v)) return v;
  }
  for (const aninhado of CAMPOS_ANINHADOS_CUPOM) {
    const sub = obj[aninhado];
    if (!sub || typeof sub !== "object" || Array.isArray(sub)) continue;
    for (const alias of aliases) {
      const v = sub[alias];
      if (valorPresente(v)) return v;
    }
  }
  return undefined;
}

function lerCamposMl(obj) {
  return {
    audiencia: pegarCampo(obj, ALIAS_AUDIENCIA),
    aplicacao: pegarCampo(obj, ALIAS_APLICACAO),
    couponCode: pegarCampo(obj, ALIAS_COUPON_CODE),
    recurrent: pegarCampo(obj, ALIAS_RECURRENT),
    allItems: pegarCampo(obj, ALIAS_ALL_ITEMS),
    capability: pegarCampo(obj, ALIAS_CAPABILITY),
    budget: pegarCampo(obj, ALIAS_BUDGET),
    minPurchase: pegarCampo(obj, ALIAS_MIN_PURCHASE),
    maxPurchase: pegarCampo(obj, ALIAS_MAX_PURCHASE),
    fixedAmount: pegarCampo(obj, ALIAS_FIXED_AMOUNT),
    fixedPercentage: pegarCampo(obj, ALIAS_FIXED_PERCENTAGE),
    benefitValue: pegarCampo(obj, ALIAS_BENEFIT_VALUE),
    subType: pegarCampo(obj, ALIAS_SUB_TYPE),
    remainingBudget: pegarCampo(obj, ALIAS_REMAINING_BUDGET),
    usedCoupons: pegarCampo(obj, ALIAS_USED_COUPONS),
  };
}

function normalizarAplicacao(bruto, temCodigo) {
  if (valorPresente(bruto)) {
    const chave = String(bruto).trim().toLowerCase();
    if (chave === "automatic" || chave === "automatica") return "automatica";
    if (chave === "code" || chave === "manual" || chave === "codigo") return "codigo";
    return null;
  }
  return temCodigo ? "codigo" : null;
}

function montarDoMl(base, detalhe) {
  const completo = Boolean(detalhe && typeof detalhe === "object" && !Array.isArray(detalhe));
  const fonte = completo ? detalhe : null;
  const valorDe = (campo) => {
    if (fonte && fonte[campo] !== undefined) return fonte[campo];
    return base ? base[campo] : undefined;
  };
  const camposBase = lerCamposMl(base);
  const camposDetalhe = completo ? lerCamposMl(detalhe) : {};
  const campo = (nome) => (camposDetalhe[nome] !== undefined ? camposDetalhe[nome] : camposBase[nome]);
  const pegarMesclado = (aliases) => {
    if (completo) {
      const vDetalhe = pegarCampo(detalhe, aliases);
      if (vDetalhe !== undefined) return vDetalhe;
    }
    return pegarCampo(base, aliases);
  };

  const id = valorDe("id");
  const nome = pegarMesclado(ALIAS_NAME);
  const status = pegarMesclado(["status"]);
  const codigo = textoOuNull(campo("couponCode"));
  const audienciaInfo = resolverAudiencia({ bruto: campo("audiencia"), nome });
  const aplicacao = normalizarAplicacao(campo("aplicacao"), codigo !== null);
  const fixedAmount = campo("fixedAmount");
  const fixedPercentage = campo("fixedPercentage");
  const tipo = resolverTipo(campo("subType"), fixedAmount, fixedPercentage);
  const benefitValue = campo("benefitValue");
  let valor = null;
  let descontoMaximo = null;
  if (tipo === "percentual") {
    valor = numeroOuNull(fixedPercentage !== undefined ? fixedPercentage : benefitValue);
    descontoMaximo = numeroOuNull(campo("maxPurchase"));
  } else if (tipo === "valor") {
    valor = numeroOuNull(fixedAmount !== undefined ? fixedAmount : benefitValue);
  }
  const exclusivo = campo("capability") === true ? true : undefined;

  return {
    marketplace: "meli",
    id,
    nome,
    codigo,
    publico: codigo ? "com_codigo" : completo ? "todos" : null,
    escopo: "itens",
    tipo,
    valor,
    desconto_maximo: descontoMaximo,
    valor_minimo: numeroOuNull(campo("minPurchase")),
    orcamento: numeroOuNull(campo("budget")),
    saldo: numeroOuNull(campo("remainingBudget")),
    usos: numeroOuNull(campo("usedCoupons")),
    limite_usos: null,
    inicio: pegarMesclado(ALIAS_START_DATE),
    fim: pegarMesclado(ALIAS_FINISH_DATE),
    status_origem: status,
    status_exibicao: statusExibicaoMl(status),
    criado_pela_plataforma: false,
    ...audienciaInfo,
    exclusivo_minha_pagina: exclusivo,
    aplicacao,
    renovacao_automatica: campo("recurrent"),
    todos_anuncios: campo("allItems"),
    itens_total: null,
    detalhe_completo: completo,
  };
}

function detalheConfere(item, data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (String(data.id ?? "") !== String(item.id ?? "")) return false;
  if (String(data.type ?? "").trim() !== TIPO_CUPOM_ML) return false;
  return true;
}

async function mapComConcorrencia(itens, limite, fn) {
  const resultados = new Array(itens.length);
  let proximo = 0;
  const trabalhadores = Array.from({ length: Math.min(limite, itens.length) }, async () => {
    while (proximo < itens.length) {
      const i = proximo++;
      resultados[i] = await fn(itens[i], i);
    }
  });
  await Promise.all(trabalhadores);
  return resultados;
}

function createCuponsMlService({
  mlFetch,
  resolverContextoMl,
  now = Date.now,
  timeoutMs = 15000,
  concorrencia = 4,
  limiteDetalhes = 100,
  sleep,
} = {}) {
  let _mlFetch = mlFetch;
  const obterMlFetch = () => {
    if (_mlFetch === undefined) _mlFetch = require("../../utils/mlClient").mlFetch;
    return _mlFetch;
  };

  let _resolverContextoMl = resolverContextoMl;
  const obterResolverContextoMl = () => {
    if (_resolverContextoMl === undefined) {
      const { resolveMarketplaceAccountContext } = require("../clienteContas/clienteContaService");
      _resolverContextoMl = (conta) => resolveMarketplaceAccountContext({
        clienteId: conta.clienteId,
        marketplace: "meli",
        clienteContaId: conta.id,
        requireUsableGrant: true,
      });
    }
    return _resolverContextoMl;
  };

  let _sleep = sleep;
  const obterSleep = () => {
    if (_sleep === undefined) _sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    return _sleep;
  };

  const concorrenciaSegura = Number.isSafeInteger(concorrencia) && concorrencia > 0 ? concorrencia : 4;
  const limiteDetalhesSeguro = Number.isSafeInteger(limiteDetalhes) && limiteDetalhes >= 0 ? limiteDetalhes : 100;
  const timeoutMsSeguro = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 15000;

  async function resolverMl(conta) {
    if (!conta || typeof conta !== "object" || conta.marketplace !== "meli") {
      throw erroCupons("MARKETPLACE_INCORRETO");
    }
    let contexto;
    try {
      contexto = await obterResolverContextoMl()(conta);
    } catch (err) {
      const code = err && err.code ? String(err.code) : "";
      const statusHttp = err && err.status !== undefined && err.status !== null ? Number(err.status) : null;
      if (code.startsWith("ML_GRANT") || statusHttp === 424) throw erroCupons("ML_SEM_GRANT");
      if (code === "CONTA_INATIVA") throw erroCupons("CONTA_INATIVA");
      if (code === "MARKETPLACE_INCOMPATIVEL") throw erroCupons("MARKETPLACE_INCORRETO");
      if (code === "CONTA_NAO_ENCONTRADA") throw erroCupons("CONTA_NAO_ENCONTRADA");
      if (code === "CLIENTE_INATIVO") throw erroCupons("CLIENTE_INATIVO");
      if (code === "CONTA_NAO_PERTENCE_AO_CLIENTE") throw erroCupons("CONTA_NAO_ENCONTRADA");
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    const mlUserId = contexto && contexto.mlUserId != null ? String(contexto.mlUserId).trim() : "";
    if (!mlUserId) throw erroCupons("ML_SEM_GRANT");
    return { mlUserId };
  }

  async function getMl(clienteId, mlUserId, caminho, { ehDetalhe = false } = {}) {
    const opcoes = { mlUserId, timeoutMs: timeoutMsSeguro };
    const fetchMl = obterMlFetch();
    let resp;
    try {
      resp = await fetchMl(clienteId, caminho, opcoes);
      if (resp && resp.status === 429) {
        await obterSleep()(esperaDo429(resp));
        resp = await fetchMl(clienteId, caminho, opcoes);
      }
    } catch (_err) {
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    if (!resp || typeof resp !== "object") throw erroCupons("MARKETPLACE_INDISPONIVEL");
    if (resp.ok) return resp;
    const status = Number(resp.status);
    if (status === 401) throw erroCupons("ML_SEM_GRANT");
    if (ehDetalhe && status === 404) throw erroCupons("CUPOM_NAO_ENCONTRADO");
    if (status === 429 || status >= 500) throw erroCupons("MARKETPLACE_INDISPONIVEL");
    if (status >= 400 && status < 500) throw erroCupons("ML_RECUSOU");
    throw erroCupons("MARKETPLACE_INDISPONIVEL");
  }

  async function paginar(clienteId, mlUserId, caminho) {
    const resultados = [];
    const sep = caminho.includes("?") ? "&" : "?";
    let searchAfter = null;
    let offset = 0;
    let truncada = false;
    for (let pagina = 0; pagina < MAX_PAGINAS_ML; pagina += 1) {
      let url = `${caminho}${sep}limit=${LIMITE_PAGINA_ML}`;
      if (searchAfter) url += `&search_after=${encodeURIComponent(searchAfter)}`;
      else if (offset > 0) url += `&offset=${offset}`;
      const resp = await getMl(clienteId, mlUserId, url);
      const data = resp.data || {};
      const lote = Array.isArray(data) ? data : Array.isArray(data.results) ? data.results : [];
      resultados.push(...lote.filter((x) => x && typeof x === "object"));
      const token = tokenSearchAfter(data);
      const continuarPorCursor = Boolean(token && lote.length);
      const paging = data.paging && typeof data.paging === "object" && !Array.isArray(data.paging) ? data.paging : null;
      const total = paging ? numeroOuNull(paging.total) : null;
      const continuarPorOffset = !searchAfter && total !== null && lote.length && offset + lote.length < total;
      if (continuarPorCursor || continuarPorOffset) {
        if (pagina === MAX_PAGINAS_ML - 1) {
          truncada = true;
          break;
        }
        if (continuarPorCursor) searchAfter = token;
        else offset += lote.length;
        continue;
      }
      break;
    }
    return { resultados, truncada };
  }

  function caminhoDetalhe(cupomId) {
    return `/seller-promotions/promotions/${encodeURIComponent(cupomId)}?promotion_type=${TIPO_CUPOM_ML}&app_version=v2`;
  }

  async function status(conta) {
    try {
      await resolverMl(conta);
      return { marketplace: "meli", suportado: true, pronto: true, code: null, mensagem: null, dica: null };
    } catch (err) {
      if (err instanceof CuponsError && err.code !== "MARKETPLACE_INDISPONIVEL" && ERROS[err.code]) {
        return {
          marketplace: "meli",
          suportado: true,
          pronto: false,
          code: err.code,
          mensagem: ERROS[err.code][1],
          dica: err.dica || null,
        };
      }
      if (err instanceof CuponsError) throw err;
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
  }

  async function listar(conta) {
    const { mlUserId } = await resolverMl(conta);
    const clienteId = conta.clienteId;
    const caminhoBase = `/seller-promotions/users/${encodeURIComponent(mlUserId)}?app_version=v2`;
    const { resultados, truncada: paginacaoTruncada } = await paginar(clienteId, mlUserId, caminhoBase);
    const cuponsMl = resultados.filter((x) => (
      x
      && typeof x === "object"
      && ehTipoCupomMl(x.type)
      && x.id !== undefined
      && x.id !== null
      && String(x.id).trim() !== ""
    ));

    const indicesDetalhaveis = [];
    cuponsMl.forEach((item, indice) => {
      const statusItem = String(item.status ?? "").trim().toLowerCase();
      if (item.type === TIPO_CUPOM_ML && ESTADOS_DETALHAVEIS.has(statusItem)) indicesDetalhaveis.push(indice);
    });
    const paraDetalhar = indicesDetalhaveis.slice(0, limiteDetalhesSeguro);
    const excedentes = Math.max(0, indicesDetalhaveis.length - paraDetalhar.length);

    const detalhes = new Map();
    let falhas = 0;
    if (paraDetalhar.length) {
      const respostas = await mapComConcorrencia(paraDetalhar, concorrenciaSegura, async (indice) => {
        const item = cuponsMl[indice];
        try {
          const resp = await getMl(clienteId, mlUserId, caminhoDetalhe(String(item.id).trim()), { ehDetalhe: true });
          const data = resp && resp.data;
          if (!detalheConfere(item, data)) return null;
          return data;
        } catch (_err) {
          return null;
        }
      });
      respostas.forEach((data, i) => {
        if (data) detalhes.set(paraDetalhar[i], data);
        else falhas += 1;
      });
    }

    const cupons = cuponsMl.map((item, indice) => montarCupom(montarDoMl(item, detalhes.get(indice) || null)));
    const avisos = [];
    if (excedentes > 0) avisos.push(`${excedentes} ${excedentes === 1 ? "cupom" : "cupons"} sem detalhe`);
    if (falhas > 0) avisos.push(`${falhas} ${falhas === 1 ? "cupom" : "cupons"} sem detalhe`);
    if (paginacaoTruncada) avisos.push(AVISO_PAGINACAO_TRUNCADA);
    return { cupons, avisos, truncado: excedentes > 0 || paginacaoTruncada };
  }

  async function detalhe(conta, cupomId) {
    if (typeof cupomId !== "string" || !REGEX_ID_CUPOM_ML.test(cupomId)) {
      throw erroCupons("PARAMETRO_INVALIDO", { campo: "cupomId" });
    }
    const { mlUserId } = await resolverMl(conta);
    const resp = await getMl(conta.clienteId, mlUserId, caminhoDetalhe(cupomId), { ehDetalhe: true });
    const data = resp && resp.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    if (String(data.id ?? "") !== cupomId || String(data.type ?? "").trim() !== TIPO_CUPOM_ML) {
      throw erroCupons("CUPOM_NAO_ENCONTRADO");
    }
    return { cupom: montarCupom(montarDoMl(null, data)) };
  }

  return { status, listar, detalhe };
}

const cuponsMlService = createCuponsMlService();

module.exports = { createCuponsMlService, cuponsMlService };
