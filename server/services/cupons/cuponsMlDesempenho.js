// Cupons — desempenho por período (ADENDO 5 §C + ADENDO 6).
//
// Fonte: /orders/search ao vivo do Mercado Livre, lido por JANELAS DIÁRIAS
// (dia BRT), da mais recente para a mais antiga, cada uma paginada desde
// offset 0 com sort=date_desc. Teto global de 200 páginas e 25 s totais;
// timeout por chamada; cache curto em memória (5 min, 200 entradas, LRU
// simples). Falha não é cacheada. Diagnóstico (só admin) não usa nem grava
// cache.
//
// Desconto do pedido — PRIORIDADE sem dupla contagem:
//   1) se `order.coupon.amount` é número finito > 0, usa SÓ `order.coupon`
//      (chave = String(order.coupon.id)); pagamentos são ignorados nesse pedido;
//   2) senão, soma `payments[].coupon_amount` (número finito > 0) dos
//      pagamentos com status diferente de rejected/cancelled/refunded,
//      agrupando por `payments[].coupon_id` (pagamentos com coupon_id
//      diferentes somam em cada chave separadamente);
//   3) nunca soma `order.coupon` E `payments` no mesmo pedido.
// Pedido com desconto > 0 sem id de cupom entra só no total e no contador
// interno `sem_id` (exposto no diagnóstico como `com_desconto_sem_id`), não
// vira chave em `por_cupom`.
//
// Cobertura: uma janela só conta como coberta se foi lida até o fim; cobertura
// é o intervalo contíguo de dias completos a partir de `ate` para trás. Pedidos
// de janelas incompletas NÃO entram nos números (só dias completos). Se não
// cobrir o período todo: `parcial:true` + aviso "Valores parciais: cobre de
// DD/MM/AAAA a DD/MM/AAAA." (ou "Valores parciais: nenhum dia completo lido.").
// Se `parcial:true` e `por_cupom` vazio: total com três `null` (nunca 0 com
// parcial e nada achado).
//
// Regra de cancelados: pedidos `cancelled`/`invalid` são excluídos
// (`regra_cancelados: "exclui_cancelados"`). Devolução/reembolso parcial NÃO é
// descontado — aviso fixo. `null` nunca vira 0; valores são somados em
// centavos inteiros e arredondados a centavos.
//
// Mesmo caminho de token do cuponsMlService: resolve o contexto da conta com
// grant utilizável (resolveMarketplaceAccountContext) e delega o token ao
// mlFetch (grant; refresh serializado no token service — sem refresh paralelo).
const { CuponsError, ERROS, erroCupons } = require("./cuponsModelo");

const FUSO = "America/Sao_Paulo";
const OFFSET_BRT_MS = 3 * 60 * 60 * 1000;
const REGEX_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const DIA_MS = 24 * 60 * 60 * 1000;
const MAX_DIAS_INCLUSIVOS = 90;

const LIMITE_PAGINA = 50;
const MAX_PAGINAS = 200;
const MAX_DURACAO_MS = 25000;
const TIMEOUT_PADRAO_MS = 15000;
const TENTATIVAS_PADRAO = 4;
const STATUS_RETRYAVEIS = new Set([429, 500, 502, 503, 504]);
const RETRY_AFTER_MAX_MS = 30000;
const CODIGOS_REDE_TRANSITORIOS = new Set([
  "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "ECONNABORTED", "EPIPE", "EAI_AGAIN", "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
]);

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;

const STATUS_IGNORADOS = new Set(["cancelled", "invalid"]);
const STATUS_PAGAMENTO_IGNORADOS = new Set(["rejected", "cancelled", "refunded"]);
const AVISO_DEVOLUCAO = "Inclui pedidos com devolução ou reembolso parcial.";
const AVISO_SEM_DIA_COMPLETO = "Valores parciais: nenhum dia completo lido.";
const REGRA_CANCELADOS = "exclui_cancelados";

const MAX_AMOSTRAS_DIAGNOSTICO = 10;
const MAX_CHAVES_DIAGNOSTICO = 50;
const CHAVE_SENSIVEL_DIAGNOSTICO = /buyer|nickname|email|address|phone|payer|receiver|document|identification|telefone|endere[cç]o|comprador/i;

// ERROS.PERIODO_INVALIDO ainda não existe em cuponsModelo (arquivo de outro
// agente): se existir, usa a mensagem/status dele; senão, 400 padronizado.
function erroPeriodo(campo) {
  const padrao = ERROS.PERIODO_INVALIDO;
  const status = Array.isArray(padrao) ? padrao[0] : 400;
  const message = Array.isArray(padrao) ? padrao[1] : "Período inválido.";
  return new CuponsError("PERIODO_INVALIDO", { status, message, campo });
}

function diaUtcNumero(ano, mes, dia) {
  const dt = new Date(0);
  dt.setUTCHours(0, 0, 0, 0);
  dt.setUTCFullYear(ano, mes - 1, dia);
  if (dt.getUTCFullYear() !== ano || dt.getUTCMonth() !== mes - 1 || dt.getUTCDate() !== dia) return null;
  return Math.round(dt.getTime() / DIA_MS);
}

function lerDiaIso(valor, campo) {
  if (typeof valor !== "string") throw erroPeriodo(campo);
  const m = REGEX_DATA_ISO.exec(valor);
  if (!m) throw erroPeriodo(campo);
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  if (ano < 1) throw erroPeriodo(campo);
  const numero = diaUtcNumero(ano, mes, dia);
  if (numero === null) throw erroPeriodo(campo);
  return { valor, numero };
}

function numeroDiaHojeBrt(agoraMs) {
  const bruto = Number(agoraMs);
  const ms = Number.isFinite(bruto) ? bruto : Date.now();
  const dt = new Date(ms - OFFSET_BRT_MS);
  return diaUtcNumero(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function doisDigitos(valor) {
  return valor < 10 ? `0${valor}` : String(valor);
}

function isoDeDiaNumero(numero) {
  const dt = new Date(numero * DIA_MS);
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${doisDigitos(dt.getUTCMonth() + 1)}-${doisDigitos(dt.getUTCDate())}`;
}

function dataBrDeIso(iso) {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

// Dias do período em ordem do MAIS RECENTE para o mais antigo (ate → de).
function diasDoPeriodo(de, ate) {
  const inicio = lerDiaIso(de, "de").numero;
  const fim = lerDiaIso(ate, "ate").numero;
  const dias = [];
  for (let dia = fim; dia >= inicio; dia -= 1) dias.push(isoDeDiaNumero(dia));
  return dias;
}

// Validação pura do período (America/Sao_Paulo = UTC-03:00, sem DST desde 2019).
// Formato estrito YYYY-MM-DD, data real, de <= ate <= hoje(BRT) e no máximo
// 90 dias inclusivos. Erro: 400 PERIODO_INVALIDO com `campo`.
function validarPeriodo(periodo, agoraMs = Date.now()) {
  const p = periodo && typeof periodo === "object" && !Array.isArray(periodo) ? periodo : {};
  if (p.de === undefined || p.de === null) throw erroPeriodo("de");
  if (p.ate === undefined || p.ate === null) throw erroPeriodo("ate");
  const de = lerDiaIso(p.de, "de");
  const ate = lerDiaIso(p.ate, "ate");
  if (de.numero > ate.numero) throw erroPeriodo("de");
  const hojeNum = numeroDiaHojeBrt(agoraMs);
  if (ate.numero > hojeNum) throw erroPeriodo("ate");
  if (ate.numero - de.numero + 1 > MAX_DIAS_INCLUSIVOS) throw erroPeriodo("ate");
  return { de: de.valor, ate: ate.valor, fuso: FUSO };
}

function caminhoOrdersDia(sellerId, dia, offset) {
  return `/orders/search?seller=${encodeURIComponent(sellerId)}`
    + `&order.date_created.from=${dia}T00:00:00.000-03:00`
    + `&order.date_created.to=${dia}T23:59:59.999-03:00`
    + `&sort=date_desc&limit=${LIMITE_PAGINA}&offset=${offset}`;
}

function ehErroTransitorioRede(err) {
  if (!err) return false;
  if (err.name === "MlTimeoutError") return err.code === "ML_TIMEOUT";
  if (err.statusCode) return false;
  if (typeof err.code === "string" && err.code.startsWith("ML_")) return false;
  if (err.name === "AbortError" || err.name === "TimeoutError") return true;
  const code = err.code || (err.cause && err.cause.code);
  if (code && CODIGOS_REDE_TRANSITORIOS.has(code)) return true;
  return err.name === "TypeError" && /fetch failed/i.test(String(err.message || ""));
}

class PrazoTotalEsgotadoError extends Error {
  constructor() {
    super("Prazo total da coleta esgotado.");
    this.name = "PrazoTotalEsgotadoError";
  }
}

function centavosDe(valor) {
  return Math.round(valor * 100);
}

function reaisDe(centavos) {
  return centavos / 100;
}

function idCupomNormalizado(valor) {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim();
  return texto === "" ? null : texto;
}

function statusNormalizado(valor) {
  return String(valor ?? "").trim().toLowerCase();
}

// Extrai o desconto de cupom de UM pedido seguindo a prioridade documentada no
// topo (order.coupon OU payments, nunca os dois). Retorna as chaves já em
// centavos e separa o desconto sem id.
function extrairDescontoPedido(order) {
  const resultado = {
    ignorado: false,
    porChave: new Map(),
    semCent: 0,
    somaCent: 0,
  };
  if (STATUS_IGNORADOS.has(statusNormalizado(order.status))) {
    resultado.ignorado = true;
    return resultado;
  }

  const coupon = order.coupon;
  if (coupon && typeof coupon === "object" && !Array.isArray(coupon)) {
    const amount = coupon.amount;
    if (typeof amount === "number" && Number.isFinite(amount) && amount > 0) {
      const cent = centavosDe(amount);
      const chave = idCupomNormalizado(coupon.id);
      if (chave !== null) resultado.porChave.set(chave, cent);
      else resultado.semCent = cent;
      resultado.somaCent = cent;
      return resultado;
    }
  }

  if (Array.isArray(order.payments)) {
    for (const pagamento of order.payments) {
      if (!pagamento || typeof pagamento !== "object" || Array.isArray(pagamento)) continue;
      if (STATUS_PAGAMENTO_IGNORADOS.has(statusNormalizado(pagamento.status))) continue;
      const amount = pagamento.coupon_amount;
      if (typeof amount !== "number" || !Number.isFinite(amount) || !(amount > 0)) continue;
      const cent = centavosDe(amount);
      const chave = idCupomNormalizado(pagamento.coupon_id);
      if (chave !== null) {
        resultado.porChave.set(chave, (resultado.porChave.get(chave) || 0) + cent);
      } else {
        resultado.semCent += cent;
      }
      resultado.somaCent += cent;
    }
  }

  return resultado;
}

// Agrega os pedidos de dias completos. Ignora pedidos cancelled/invalid;
// desconto segue extrairDescontoPedido; chave = String(coupon.id/coupon_id).
function agregarDesempenho(pedidos) {
  const porCupom = new Map();
  let totalDescontoCent = 0;
  let totalPedidos = 0;
  let totalVendasCent = 0;
  let temVendaGlobal = false;
  let semId = 0;

  for (const order of pedidos) {
    if (!order || typeof order !== "object" || Array.isArray(order)) continue;
    const extraido = extrairDescontoPedido(order);
    if (extraido.ignorado) continue;
    if (!(extraido.somaCent > 0)) continue;

    totalDescontoCent += extraido.somaCent;
    totalPedidos += 1;
    if (extraido.semCent > 0) semId += 1;

    const totalAmount = order.total_amount;
    const temVenda = typeof totalAmount === "number" && Number.isFinite(totalAmount);
    const vendaCent = temVenda ? centavosDe(totalAmount) : 0;
    if (temVenda) {
      totalVendasCent += vendaCent;
      temVendaGlobal = true;
    }

    for (const [chave, cent] of extraido.porChave) {
      let bucket = porCupom.get(chave);
      if (!bucket) {
        bucket = { descontoCent: 0, pedidos: 0, vendasCent: 0, temVenda: false };
        porCupom.set(chave, bucket);
      }
      bucket.descontoCent += cent;
      bucket.pedidos += 1;
      if (temVenda) {
        bucket.vendasCent += vendaCent;
        bucket.temVenda = true;
      }
    }
  }

  const por_cupom = Object.fromEntries([...porCupom].map(([chave, b]) => [chave, {
    desconto_periodo: reaisDe(b.descontoCent),
    pedidos_periodo: b.pedidos,
    vendas_periodo: b.temVenda ? reaisDe(b.vendasCent) : null,
  }]));

  // Sem pedidos com cupom: zero é FATO medido. Com pedidos e nenhum
  // total_amount numérico: null (ausente nunca vira 0).
  let vendasPeriodo = 0;
  if (totalPedidos === 0) vendasPeriodo = 0;
  else if (temVendaGlobal) vendasPeriodo = reaisDe(totalVendasCent);
  else vendasPeriodo = null;

  return {
    por_cupom,
    total: {
      desconto_periodo: reaisDe(totalDescontoCent),
      pedidos_periodo: totalPedidos,
      vendas_periodo: vendasPeriodo,
    },
    semId,
  };
}

function chavesSeguras(objeto, destino) {
  if (!objeto || typeof objeto !== "object" || Array.isArray(objeto)) return;
  for (const chave of Object.keys(objeto)) {
    if (destino.size >= MAX_CHAVES_DIAGNOSTICO) return;
    if (!CHAVE_SENSIVEL_DIAGNOSTICO.test(chave)) destino.add(chave);
  }
}

function valorAmostraSeguro(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : null;
  if (typeof valor === "boolean") return valor;
  if (typeof valor === "string") return valor.slice(0, 80);
  return null;
}

function construirDiagnostico({ lidos, paginas, janelas }) {
  let comOrderCoupon = 0;
  let comPaymentCoupon = 0;
  let comDescontoSemId = 0;
  let ignoradosStatus = 0;
  let primeiroMs = null;
  let ultimoMs = null;
  let primeiro = null;
  let ultimo = null;
  const chavesCoupon = new Set();
  const chavesPayment0 = new Set();
  const amostras = [];

  for (const order of lidos) {
    if (!order || typeof order !== "object" || Array.isArray(order)) continue;

    const dateCreated = order.date_created;
    if (typeof dateCreated === "string" && dateCreated.trim() !== "") {
      const ms = Date.parse(dateCreated);
      if (Number.isFinite(ms)) {
        if (primeiroMs === null || ms < primeiroMs) {
          primeiroMs = ms;
          primeiro = dateCreated;
        }
        if (ultimoMs === null || ms > ultimoMs) {
          ultimoMs = ms;
          ultimo = dateCreated;
        }
      }
    }

    const status = statusNormalizado(order.status);
    const ignorado = STATUS_IGNORADOS.has(status);
    if (ignorado) ignoradosStatus += 1;

    const coupon = order.coupon;
    const couponObj = coupon && typeof coupon === "object" && !Array.isArray(coupon) ? coupon : null;
    const temOrderCoupon = coupon !== null && coupon !== undefined;
    if (temOrderCoupon) comOrderCoupon += 1;
    chavesSeguras(couponObj, chavesCoupon);

    const payments = Array.isArray(order.payments) ? order.payments : [];
    const p0 = payments.length > 0 && payments[0] && typeof payments[0] === "object" && !Array.isArray(payments[0])
      ? payments[0]
      : null;
    chavesSeguras(p0, chavesPayment0);

    let temPaymentCoupon = false;
    let pagamentoComCupom = null;
    for (const pagamento of payments) {
      if (!pagamento || typeof pagamento !== "object" || Array.isArray(pagamento)) continue;
      const temId = idCupomNormalizado(pagamento.coupon_id) !== null;
      const amount = pagamento.coupon_amount;
      const temValor = typeof amount === "number" && Number.isFinite(amount) && amount > 0;
      if (temId || temValor) {
        temPaymentCoupon = true;
        if (!pagamentoComCupom) pagamentoComCupom = pagamento;
      }
    }
    if (temPaymentCoupon) comPaymentCoupon += 1;

    if (!ignorado) {
      const extraido = extrairDescontoPedido(order);
      if (extraido.semCent > 0) comDescontoSemId += 1;
    }

    if (amostras.length < MAX_AMOSTRAS_DIAGNOSTICO && (temOrderCoupon || temPaymentCoupon)) {
      const pagamento = pagamentoComCupom || p0;
      amostras.push({
        coupon_id: couponObj ? valorAmostraSeguro(couponObj.id) : null,
        coupon_amount: couponObj ? valorAmostraSeguro(couponObj.amount) : null,
        payment_coupon_id: pagamento ? valorAmostraSeguro(pagamento.coupon_id) : null,
        payment_coupon_amount: pagamento ? valorAmostraSeguro(pagamento.coupon_amount) : null,
      });
    }
  }

  return {
    pedidos_lidos: lidos.length,
    paginas,
    janelas: {
      lidas: janelas.lidas,
      completas: janelas.completas,
      incompletas: janelas.incompletas,
    },
    primeiro_date_created: primeiro,
    ultimo_date_created: ultimo,
    com_order_coupon: comOrderCoupon,
    com_payment_coupon: comPaymentCoupon,
    com_desconto_sem_id: comDescontoSemId,
    ignorados_status: ignoradosStatus,
    chaves_coupon: [...chavesCoupon].sort(),
    chaves_payment0: [...chavesPayment0].sort(),
    amostras,
  };
}

function createCuponsMlDesempenho({
  mlFetch,
  resolverContextoMl,
  obterToken,
  agora,
  now,
  timeoutMs = TIMEOUT_PADRAO_MS,
  maxPaginas = MAX_PAGINAS,
  maxDuracaoMs = MAX_DURACAO_MS,
  cacheTtlMs = CACHE_TTL_MS,
  cacheMax = CACHE_MAX,
  tentativasMax = TENTATIVAS_PADRAO,
  sleep,
  random,
} = {}) {
  let _mlFetch = mlFetch;
  const obterMlFetch = () => {
    if (_mlFetch === undefined) _mlFetch = require("../../utils/mlClient").mlFetch;
    return _mlFetch;
  };

  // obterToken é aceito como alias de resolverContextoMl (mesma assinatura:
  // função(conta) → contexto com mlUserId/grant, como no cuponsMlService).
  let _resolver = resolverContextoMl !== undefined ? resolverContextoMl : obterToken;
  const obterResolver = () => {
    if (_resolver === undefined || _resolver === null) {
      const { resolveMarketplaceAccountContext } = require("../clienteContas/clienteContaService");
      _resolver = (conta) => resolveMarketplaceAccountContext({
        clienteId: conta.clienteId,
        marketplace: "meli",
        clienteContaId: conta.id,
        requireUsableGrant: true,
      });
    }
    return _resolver;
  };

  let _sleep = sleep;
  const dormir = (ms) => {
    if (_sleep === undefined) _sleep = (espera) => new Promise((resolve) => setTimeout(resolve, espera));
    return _sleep(ms);
  };
  const randomSeguro = typeof random === "function" ? random : Math.random;
  const relogioBase = typeof agora === "function" ? agora : typeof now === "function" ? now : Date.now;
  const nowMs = () => {
    const v = Number(relogioBase());
    return Number.isFinite(v) ? v : Date.now();
  };

  const timeoutSeguro = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : TIMEOUT_PADRAO_MS;
  const maxPaginasSeguro = Number.isSafeInteger(maxPaginas) && maxPaginas > 0 ? maxPaginas : MAX_PAGINAS;
  const maxDuracaoSegura = Number.isFinite(Number(maxDuracaoMs)) && Number(maxDuracaoMs) > 0 ? Number(maxDuracaoMs) : MAX_DURACAO_MS;
  const ttlSeguro = Number.isFinite(Number(cacheTtlMs)) && Number(cacheTtlMs) > 0 ? Number(cacheTtlMs) : CACHE_TTL_MS;
  const cacheMaxSeguro = Number.isSafeInteger(cacheMax) && cacheMax > 0 ? cacheMax : CACHE_MAX;
  const tentativasSeguras = Number.isSafeInteger(tentativasMax) && tentativasMax > 0 ? tentativasMax : TENTATIVAS_PADRAO;

  const cache = new Map();
  function cacheLer(chave, agoraMs) {
    const item = cache.get(chave);
    if (!item) return null;
    if (agoraMs >= item.expiraEm) {
      cache.delete(chave);
      return null;
    }
    cache.delete(chave);
    cache.set(chave, item);
    return item.valor;
  }
  function cacheGravar(chave, valor, agoraMs) {
    if (cache.has(chave)) cache.delete(chave);
    cache.set(chave, { valor, expiraEm: agoraMs + ttlSeguro });
    while (cache.size > cacheMaxSeguro) {
      const maisAntigo = cache.keys().next().value;
      cache.delete(maisAntigo);
    }
  }

  function extrairMlUserId(valor, conta) {
    if (valor && typeof valor === "object") {
      const candidatos = [
        valor.mlUserId,
        valor.ml_user_id,
        valor.sellerId,
        valor.seller_id,
        valor.externalAccountId,
        valor.external_account_id,
        valor.grant && valor.grant.ml_user_id,
        valor.conta && valor.conta.external_account_id,
      ];
      for (const c of candidatos) {
        if (c !== undefined && c !== null && String(c).trim() !== "") return String(c).trim();
      }
      return null;
    }
    if (valor !== undefined && valor !== null && String(valor).trim() !== "") {
      const texto = String(valor).trim();
      if (/^\d+$/.test(texto)) return texto;
    }
    if (conta && conta.externalAccountId !== undefined && conta.externalAccountId !== null && String(conta.externalAccountId).trim() !== "") {
      return String(conta.externalAccountId).trim();
    }
    return null;
  }

  async function resolverMl(conta) {
    if (!conta || typeof conta !== "object" || conta.marketplace !== "meli") {
      throw erroCupons("MARKETPLACE_INCORRETO");
    }
    let contexto;
    try {
      contexto = await obterResolver()(conta);
    } catch (err) {
      const code = err && err.code ? String(err.code) : "";
      const statusHttp = err && err.status !== undefined && err.status !== null ? Number(err.status) : null;
      if (code.startsWith("ML_GRANT") || code === "ML_TOKEN_EXPIRED" || statusHttp === 424) throw erroCupons("ML_SEM_GRANT");
      if (code === "CONTA_INATIVA") throw erroCupons("CONTA_INATIVA");
      if (code === "MARKETPLACE_INCOMPATIVEL") throw erroCupons("MARKETPLACE_INCORRETO");
      if (code === "CONTA_NAO_ENCONTRADA") throw erroCupons("CONTA_NAO_ENCONTRADA");
      if (code === "CLIENTE_INATIVO") throw erroCupons("CLIENTE_INATIVO");
      if (code === "CONTA_NAO_PERTENCE_AO_CLIENTE") throw erroCupons("CONTA_NAO_ENCONTRADA");
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    const mlUserId = extrairMlUserId(contexto, conta);
    if (!mlUserId) throw erroCupons("ML_SEM_GRANT");
    return { mlUserId };
  }

  function executarComTimeout(fn, limiteMs) {
    if (!(limiteMs > 0)) return Promise.resolve().then(fn);
    let timer = null;
    const esgotou = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error("Tempo esgotado aguardando o Mercado Livre.");
        err.name = "MlTimeoutError";
        err.code = "ML_TIMEOUT";
        reject(err);
      }, limiteMs);
    });
    return Promise.race([Promise.resolve().then(fn), esgotou]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  function traduzirErroFetch(err) {
    const code = err && err.code ? String(err.code) : "";
    const status = err && err.status !== undefined && err.status !== null ? Number(err.status) : null;
    if (code.startsWith("ML_GRANT") || code === "ML_TOKEN_EXPIRED" || status === 424) return erroCupons("ML_SEM_GRANT");
    return erroCupons("MARKETPLACE_INDISPONIVEL");
  }

  function esperaRetry(tentativa, retryAfterSegundos) {
    const ra = Number(retryAfterSegundos);
    if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, RETRY_AFTER_MAX_MS);
    const base = 1000 * 2 ** (tentativa - 1);
    const jitter = Math.floor(randomSeguro() * 250);
    return Math.min(base + jitter, 8000);
  }

  async function lerPaginaComRetry(clienteId, mlUserId, caminho, inicio) {
    const fetchMl = obterMlFetch();
    const deadline = inicio + maxDuracaoSegura;
    const restanteAteDeadline = () => deadline - nowMs();
    // Antes de cada sleep de backoff: se o deadline já estourou ou o sleep
    // passaria dele, para aqui (o prazo total de 25s é efetivo também no retry).
    const aguardarOuParar = async (esperaMs) => {
      const restante = restanteAteDeadline();
      if (!(restante > 0)) throw new PrazoTotalEsgotadoError();
      if (esperaMs >= restante) throw new PrazoTotalEsgotadoError();
      await dormir(esperaMs);
      if (!(restanteAteDeadline() > 0)) throw new PrazoTotalEsgotadoError();
    };
    for (let tentativa = 1; tentativa <= tentativasSeguras; tentativa += 1) {
      const restante = restanteAteDeadline();
      if (!(restante > 0)) throw new PrazoTotalEsgotadoError();
      const limiteTentativa = Math.min(timeoutSeguro, restante);
      let resp;
      try {
        resp = await executarComTimeout(
          () => fetchMl(clienteId, caminho, { mlUserId, timeoutMs: limiteTentativa }),
          limiteTentativa
        );
      } catch (err) {
        if (err instanceof PrazoTotalEsgotadoError) throw err;
        if (ehErroTransitorioRede(err) && tentativa < tentativasSeguras) {
          await aguardarOuParar(esperaRetry(tentativa, null));
          continue;
        }
        throw traduzirErroFetch(err);
      }
      if (!resp || typeof resp !== "object") throw erroCupons("MARKETPLACE_INDISPONIVEL");
      if (resp.ok) return resp;
      const status = Number(resp.status);
      if (STATUS_RETRYAVEIS.has(status) && tentativa < tentativasSeguras) {
        await aguardarOuParar(esperaRetry(tentativa, resp.retryAfter));
        continue;
      }
      if (status === 401) throw erroCupons("ML_SEM_GRANT");
      if (status === 429 || status >= 500) throw erroCupons("MARKETPLACE_INDISPONIVEL");
      if (status >= 400 && status < 500) throw erroCupons("ML_RECUSOU");
      throw erroCupons("MARKETPLACE_INDISPONIVEL");
    }
    throw erroCupons("MARKETPLACE_INDISPONIVEL");
  }

  async function coletarPedidos({ clienteId, mlUserId, de, ate, inicio }) {
    const dias = diasDoPeriodo(de, ate);
    const vistos = new Set();
    const pedidosCompletos = [];
    const pedidosLidos = [];
    const janelas = { lidas: 0, completas: 0, incompletas: 0 };
    const diasCompletos = [];
    let parcial = false;
    let parar = false;
    let paginas = 0;

    for (const dia of dias) {
      if (parar) break;
      let offset = 0;
      let leuAlguma = false;
      let completa = false;
      const pedidosDaJanela = [];

      for (;;) {
        if (paginas >= maxPaginasSeguro) {
          parcial = true;
          parar = true;
          break;
        }
        const caminho = caminhoOrdersDia(mlUserId, dia, offset);
        let resp;
        try {
          resp = await lerPaginaComRetry(clienteId, mlUserId, caminho, inicio);
        } catch (err) {
          if (err instanceof PrazoTotalEsgotadoError) {
            if (paginas > 0) {
              parcial = true;
              parar = true;
              break;
            }
            throw erroCupons("MARKETPLACE_INDISPONIVEL");
          }
          throw err;
        }
        paginas += 1;
        leuAlguma = true;
        const data = resp.data && typeof resp.data === "object" && !Array.isArray(resp.data) ? resp.data : {};
        const results = Array.isArray(data.results) ? data.results : [];
        for (const order of results) {
          if (!order || typeof order !== "object" || Array.isArray(order)) continue;
          if (order.id !== undefined && order.id !== null) {
            const chaveOrdem = String(order.id);
            if (vistos.has(chaveOrdem)) continue;
            vistos.add(chaveOrdem);
          }
          pedidosLidos.push(order);
          pedidosDaJanela.push(order);
        }
        if (!results.length) {
          completa = true;
          break;
        }
        const paging = data.paging && typeof data.paging === "object" && !Array.isArray(data.paging) ? data.paging : null;
        const totalBruto = paging ? paging.total : undefined;
        const total = totalBruto !== null && totalBruto !== undefined && totalBruto !== "" && Number.isFinite(Number(totalBruto))
          ? Number(totalBruto)
          : null;
        offset += LIMITE_PAGINA;
        const acabou = total !== null ? offset >= total : results.length < LIMITE_PAGINA;
        if (acabou) {
          completa = true;
          break;
        }
      }

      if (leuAlguma) janelas.lidas += 1;
      if (completa) {
        janelas.completas += 1;
        diasCompletos.push(dia);
        for (const order of pedidosDaJanela) pedidosCompletos.push(order);
      } else {
        if (leuAlguma) janelas.incompletas += 1;
        parcial = true;
        parar = true;
      }
    }

    return { pedidos: pedidosCompletos, lidos: pedidosLidos, parcial, paginas, janelas, diasCompletos };
  }

  function avisoParcial(diasCompletos) {
    if (!diasCompletos.length) return AVISO_SEM_DIA_COMPLETO;
    const maisAntigo = diasCompletos[diasCompletos.length - 1];
    const maisRecente = diasCompletos[0];
    return `Valores parciais: cobre de ${dataBrDeIso(maisAntigo)} a ${dataBrDeIso(maisRecente)}.`;
  }

  async function desempenho(conta, pedidoPeriodo = {}) {
    const agoraInicial = nowMs();
    const periodo = validarPeriodo(pedidoPeriodo, agoraInicial);
    if (!conta || typeof conta !== "object" || conta.marketplace !== "meli") {
      throw erroCupons("MARKETPLACE_INCORRETO");
    }
    const querDiagnostico = Boolean(pedidoPeriodo && typeof pedidoPeriodo === "object" && pedidoPeriodo.diagnostico === true);
    const idCliente = conta.clienteId !== undefined && conta.clienteId !== null ? String(conta.clienteId) : "";
    const idConta = conta.id !== undefined && conta.id !== null ? String(conta.id) : "";
    const chaveCache = `${idCliente}|${idConta}|${periodo.de}|${periodo.ate}`;
    if (!querDiagnostico) {
      const emCache = cacheLer(chaveCache, agoraInicial);
      if (emCache) return emCache;
    }

    const { mlUserId } = await resolverMl(conta);
    const coleta = await coletarPedidos({
      clienteId: conta.clienteId,
      mlUserId,
      de: periodo.de,
      ate: periodo.ate,
      inicio: agoraInicial,
    });
    const agregado = agregarDesempenho(coleta.pedidos);
    const parcial = coleta.parcial;
    const por_cupom = agregado.por_cupom;
    const temCupom = Object.keys(por_cupom).length > 0;
    // Nunca 0 com parcial e nada achado: total com nulls.
    const total = parcial && !temCupom
      ? { desconto_periodo: null, pedidos_periodo: null, vendas_periodo: null }
      : agregado.total;
    const avisos = [AVISO_DEVOLUCAO];
    if (parcial) avisos.push(avisoParcial(coleta.diasCompletos));
    const resposta = {
      ok: true,
      marketplace: "meli",
      disponivel: true,
      periodo,
      por_cupom,
      total,
      parcial,
      avisos,
      regra_cancelados: REGRA_CANCELADOS,
    };
    if (querDiagnostico) {
      resposta.diagnostico = construirDiagnostico({
        lidos: coleta.lidos,
        paginas: coleta.paginas,
        janelas: coleta.janelas,
      });
    } else {
      cacheGravar(chaveCache, resposta, agoraInicial);
    }
    return resposta;
  }

  return { desempenho };
}

const cuponsMlDesempenho = createCuponsMlDesempenho();

module.exports = {
  createCuponsMlDesempenho,
  cuponsMlDesempenho,
  validarPeriodo,
  FUSO,
  MAX_DIAS_INCLUSIVOS,
  MAX_PAGINAS,
  AVISO_DEVOLUCAO,
  AVISO_SEM_DIA_COMPLETO,
  REGRA_CANCELADOS,
};
