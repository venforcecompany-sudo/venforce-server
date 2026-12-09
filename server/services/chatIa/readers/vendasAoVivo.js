// server/services/chatIa/readers/vendasAoVivo.js
//
// Leitura AO VIVO (somente leitura) dos pedidos do Mercado Livre para os dias
// que a Central de Vendas não cobre. Nunca escreve no ML nem no banco: usa a
// mesma paginação/retry/completude do sync da Central (`fetchAllOrders`), o
// mesmo filtro de dia LITERAL (`filtrarPorDataLiteral`) e a mesma normalização
// de pedido (`buildMotorFromOrders` + `buildPedidos`), para os números do chat
// baterem com os da Central.
//
// Honestidade de ausência: dia que não foi possível consultar NUNCA vira zero —
// vai para `semDado` com motivo curto em PT-BR; bloco incompleto nunca devolve
// os pedidos parciais que chegaram.

"use strict";

const { mlFetch } = require("../../../utils/mlClient");
const { comPrazo } = require("../../../utils/comPrazo");
const { createFullCache } = require("../../full/fullCache");
const {
  buildMotorFromOrders,
  fetchAllOrders,
  filtrarPorDataLiteral,
} = require("../../centralVendas/centralVendasSyncService");
const { buildPedidos } = require("../../centralVendas/centralVendasService");
const { hojeEmSaoPaulo } = require("../../inicioService");

const TTL_HOJE_MS = 3 * 60 * 1000;
const TTL_PASSADO_MS = 30 * 60 * 1000;

const MOTIVO_SEM_CONTA = "Cliente sem conta do Mercado Livre conectada.";
const MOTIVO_PRAZO = "O Mercado Livre não respondeu a tempo.";
const MOTIVO_CANCELADO = "consulta cancelada";
const MOTIVO_LIMITE = "limite de pedidos da consulta ao vivo";
const MOTIVO_GENERICO = "Não foi possível consultar os pedidos do Mercado Livre agora.";

// Cache em memória no nível do módulo (contrato da Fase 2): hoje dura 3 min
// (números parciais), dia passado dura 30 min. `_limparCache()` é só para os
// testes — cada chamada normal compartilha o mesmo cache entre requisições.
// O relógio dos caches padrão segue o `agora` injetado (produção = Date.now);
// assim um teste que só avança o `agora` também vê o TTL expirar.
let relogioCache = () => Date.now();
let cacheHojePadrao = createFullCache({ successTtlMs: TTL_HOJE_MS, nowFn: () => relogioCache() });
let cachePassadoPadrao = createFullCache({ successTtlMs: TTL_PASSADO_MS, nowFn: () => relogioCache() });

function _limparCache() {
  relogioCache = () => Date.now();
  cacheHojePadrao = createFullCache({ successTtlMs: TTL_HOJE_MS, nowFn: () => relogioCache() });
  cachePassadoPadrao = createFullCache({ successTtlMs: TTL_PASSADO_MS, nowFn: () => relogioCache() });
}

function somarDias(dia, dias) {
  const [ano, mes, d] = String(dia).split("-").map(Number);
  const data = new Date(Date.UTC(ano, mes - 1, d + dias));
  return data.toISOString().slice(0, 10);
}

function inteiroOuPadrao(valor, padrao, minimo) {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return padrao;
  return Math.max(minimo, Math.trunc(numero));
}

// O núcleo entrega a conta como { id, nome, externalAccountId, principal }
// (autorizacaoChat.listarContasMeli/autorizarConta). `external_account_id`
// fica só como fallback para chamadas antigas/testes.
function sellerIdDaConta(conta) {
  if (!conta) return null;
  const sellerId = conta.externalAccountId ?? conta.external_account_id;
  if (sellerId === null || sellerId === undefined || sellerId === "") return null;
  return String(sellerId);
}

// Cancelamento do bloco. Prefixo ML_ = NÃO transitório: o retry da Central
// (`isErroTransitorioDeRede`) não tenta de novo e o erro sobe direto.
function criarErroAbortado() {
  const erro = new Error("Consulta ao vivo cancelada.");
  erro.code = "ML_ABORTED";
  return erro;
}

function criarErroCancelado() {
  const erro = new Error("Consulta cancelada.");
  erro.code = "ML_CANCELADO";
  return erro;
}

// Corrida com a desconexão do SSE (`deps.signal`): no abort do sinal externo,
// aborta o controller do bloco e rejeita NA HORA — mesmo que o mlFetch
// injetado ignore o signal ou esteja pendurado. `limpar()` remove o listener.
function criarCancelamentoExterno(signalExterno, controller) {
  if (!signalExterno || typeof signalExterno.addEventListener !== "function") {
    return { promessa: null, limpar: () => {} };
  }
  let rejeitar = null;
  const promessa = new Promise((_, reject) => { rejeitar = reject; });
  promessa.catch(() => {}); // nunca vira unhandled se o bloco terminar antes
  const aoCancelar = () => {
    controller.abort();
    if (rejeitar) rejeitar(criarErroCancelado());
  };
  if (signalExterno.aborted) aoCancelar();
  else signalExterno.addEventListener("abort", aoCancelar, { once: true });
  return {
    promessa,
    limpar: () => { signalExterno.removeEventListener("abort", aoCancelar); },
  };
}

// Espera cancelável pelo MESMO signal do bloco: no abort limpa o timer e
// rejeita com ML_ABORTED. `.unref()` garante que uma espera pendurada nunca
// mantenha o processo vivo depois que o prazo total já devolveu a resposta.
function dormirComSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(criarErroAbortado());
      return;
    }
    let timer = null;
    const aoAbortar = () => {
      if (timer) clearTimeout(timer);
      reject(criarErroAbortado());
    };
    timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", aoAbortar);
      resolve();
    }, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
    if (signal) signal.addEventListener("abort", aoAbortar, { once: true });
  });
}

// Contrato de pedido idêntico ao da Central (`buildPedidos`), com
// `fonte: "ao_vivo"`. Agrupa por competência porque o motor é chamado por mês
// (mesma regra do sync), mas o `ordersContexto` continua sendo o lote inteiro
// para a detecção de envio compartilhado. ZERO queries de banco neste caminho.
function normalizarPedidosAoVivo(orders, { clienteSlug } = {}) {
  const lista = Array.isArray(orders) ? orders : [];
  const grupos = new Map();
  for (const order of lista) {
    const competencia = String(order?.date_created || "").slice(0, 7);
    if (!grupos.has(competencia)) grupos.set(competencia, []);
    grupos.get(competencia).push(order);
  }

  const pedidos = [];
  for (const competencia of [...grupos.keys()].sort()) {
    const motor = buildMotorFromOrders({
      orders: grupos.get(competencia),
      costMap: new Map(),
      clienteSlug,
      competencia,
      ordersContexto: lista,
    });
    const contratos = buildPedidos({
      pedidos: motor.pedidos,
      itens: motor.itens,
      componentes: motor.componentes,
    });
    for (const pedido of contratos) pedidos.push({ ...pedido, fonte: "ao_vivo" });
  }
  return pedidos;
}

// Motivo curto e amigável — nunca a mensagem interna do erro nem token.
function motivoAmigavel(erro) {
  const codigo = erro && erro.code;
  if (codigo === "ML_CANCELADO") return MOTIVO_CANCELADO;
  if (
    codigo === "PRAZO_EXCEDIDO" ||
    (erro && erro.name === "MlTimeoutError") ||
    codigo === "ML_TIMEOUT" ||
    codigo === "ML_DEADLINE_EXCEEDED" ||
    codigo === "ML_ABORTED"
  ) {
    return MOTIVO_PRAZO;
  }
  if (codigo === "ML_LIMITE_PAGINAS_CHAT" || codigo === "ML_CONSULTA_INCOMPLETA") return MOTIVO_LIMITE;
  if (codigo === "ORDERS_HTTP_ERROR") {
    const status = Number(erro.mlStatus);
    if (status === 400) return "O Mercado Livre não permite consultar pedidos tão antigos.";
    if (status === 401 || status === 403) return "Sem acesso aos pedidos do Mercado Livre.";
    return "Não foi possível carregar os pedidos do Mercado Livre.";
  }
  if (typeof codigo === "string" && codigo.startsWith("ML_")) {
    return "A conexão com o Mercado Livre precisa ser renovada.";
  }
  return MOTIVO_GENERICO;
}

// Plano em ordem crescente: dias que já estão em cache entram como unidades
// "cache"; dias sem cache são agrupados em blocos contíguos de até
// `diasPorBloco` dias. Assim um bloco que falha não invalida dias já prontos.
function montarPlano({ segmentos, hoje, contaId, cacheHoje, cachePassado, diasPorBloco }) {
  const plano = [];
  for (const segmento of segmentos || []) {
    const de = String(segmento?.de || "");
    const ate = String(segmento?.ate || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) continue;

    let corrida = [];
    const fecharCorrida = () => {
      if (!corrida.length) return;
      plano.push({ tipo: "bloco", de: corrida[0], ate: corrida[corrida.length - 1], dias: corrida });
      corrida = [];
    };

    for (let dia = de; dia <= ate; dia = somarDias(dia, 1)) {
      const cache = dia === hoje ? cacheHoje : cachePassado;
      const snap = cache.snapshot(`${contaId}:${dia}`);
      if (snap.hit && !snap.stale && snap.value) {
        fecharCorrida();
        plano.push({
          tipo: "cache",
          dia,
          pedidos: Array.isArray(snap.value.pedidos) ? snap.value.pedidos : [],
          consultadoEm: snap.value.consultadoEm || null,
        });
      } else {
        corrida.push(dia);
        if (corrida.length >= diasPorBloco) fecharCorrida();
      }
    }
    fecharCorrida();
  }
  return plano;
}

async function carregarPedidosAoVivo({ cliente, conta, segmentos, hoje }, deps = {}) {
  const mlFetchDep = deps.mlFetch || mlFetch;
  const buscarPedidos = deps.fetchAllOrders || fetchAllOrders;
  const relogio = typeof deps.agora === "function" ? deps.agora : () => Date.now();
  if (typeof deps.agora === "function") relogioCache = () => Number(deps.agora());
  // O sleepFn injetado é responsabilidade de quem injeta; sem ele, a espera de
  // backoff é criada por bloco para morrer junto com o signal (ver abaixo).
  const dormirInjetado = typeof deps.sleepFn === "function" ? deps.sleepFn : null;
  const cacheHoje = deps.cacheHoje || cacheHojePadrao;
  const cachePassado = deps.cachePassado || cachePassadoPadrao;
  const maxPaginas = inteiroOuPadrao(deps.maxPaginas, 60, 0);
  const prazoMs = inteiroOuPadrao(deps.prazoMs, 25000, 0);
  const diasPorBloco = inteiroOuPadrao(deps.diasPorBloco, 7, 1);
  const hojeDia = hoje || hojeEmSaoPaulo(new Date(Number(relogio())));
  const listaSegmentos = Array.isArray(segmentos) ? segmentos : [];
  // AbortSignal da desconexão do SSE (opcional): cancelamento COOPERATIVO de
  // toda a consulta ao vivo, independente do prazo interno.
  const signalExterno = deps.signal && typeof deps.signal === "object" && typeof deps.signal.addEventListener === "function"
    ? deps.signal
    : null;
  const canceladoExternamente = () => !!signalExterno && signalExterno.aborted === true;

  const resultado = {
    pedidos: [],
    diasCobertos: [],
    semDado: [],
    incompleto: false,
    motivoIncompleto: null,
    consultadoEm: null,
    paginas: 0,
  };

  const sellerId = sellerIdDaConta(conta);
  if (!conta || !sellerId) {
    for (const segmento of listaSegmentos) {
      const de = String(segmento?.de || "");
      const ate = String(segmento?.ate || "");
      if (!de || !ate || de > ate) continue;
      resultado.semDado.push({ de, ate, motivo: MOTIVO_SEM_CONTA });
    }
    return resultado;
  }

  const plano = montarPlano({
    segmentos: listaSegmentos,
    hoje: hojeDia,
    contaId: conta.id,
    cacheHoje,
    cachePassado,
    diasPorBloco,
  });

  const dias = new Set();
  const consultas = [];
  for (const unidade of plano) {
    if (unidade.tipo !== "cache") continue;
    for (const pedido of unidade.pedidos) resultado.pedidos.push(pedido);
    dias.add(unidade.dia);
    if (unidade.consultadoEm) consultas.push(unidade.consultadoEm);
  }

  const inicio = Number(relogio());

  for (let i = 0; i < plano.length; i += 1) {
    const unidade = plano[i];
    if (unidade.tipo !== "bloco") continue;

    // Desconexão do SSE: não começa outro bloco; os dias ainda sem dado vão
    // para `semDado` com motivo próprio.
    if (canceladoExternamente()) {
      for (let j = i; j < plano.length; j += 1) {
        if (plano[j].tipo === "bloco") {
          resultado.semDado.push({ de: plano[j].de, ate: plano[j].ate, motivo: MOTIVO_CANCELADO });
        }
      }
      resultado.incompleto = true;
      resultado.motivoIncompleto = MOTIVO_CANCELADO;
      break;
    }

    const restante = prazoMs - (Number(relogio()) - inicio);
    if (!(restante > 0)) {
      for (let j = i; j < plano.length; j += 1) {
        if (plano[j].tipo === "bloco") {
          resultado.semDado.push({ de: plano[j].de, ate: plano[j].ate, motivo: MOTIVO_PRAZO });
        }
      }
      resultado.incompleto = true;
      resultado.motivoIncompleto = MOTIVO_PRAZO;
      break;
    }

    const controller = new AbortController();
    const signal = controller.signal;
    const dormir = dormirInjetado || ((ms) => dormirComSignal(ms, signal));

    // Invólucro do mlFetch DESTE bloco: recusa nova chamada depois do abort
    // (antes de contar página), conta as páginas da execução e aplica o
    // teto/tempo. SÓ GET (nunca repassa `method`).
    const mlFetchContado = async (clienteId, path, options = {}) => {
      if (signal.aborted) throw criarErroAbortado();
      if (resultado.paginas >= maxPaginas) {
        const erro = new Error("Limite de páginas da consulta ao vivo atingido.");
        erro.code = "ML_LIMITE_PAGINAS_CHAT";
        throw erro;
      }
      resultado.paginas += 1;
      const restanteAgora = prazoMs - (Number(relogio()) - inicio);
      const timeoutMs = Math.max(1, Math.min(restanteAgora, 10000));
      return mlFetchDep(clienteId, path, { ...options, timeoutMs });
    };

    const consultadoEm = new Date(Number(relogio())).toISOString();
    const cancelamento = criarCancelamentoExterno(signalExterno, controller);
    try {
      const promessaBloco = buscarPedidos(cliente.id, sellerId, unidade.de, unidade.ate, {
        mlFetchFn: mlFetchContado,
        sleepFn: dormir,
        signal: controller.signal,
      });
      const resposta = await comPrazo(
        cancelamento.promessa ? Promise.race([promessaBloco, cancelamento.promessa]) : promessaBloco,
        restante,
        { onTimeout: () => controller.abort() }
      );

      if (!resposta || !resposta.completeness || resposta.completeness.complete !== true) {
        const erro = new Error("Consulta ao vivo incompleta.");
        erro.code = "ML_CONSULTA_INCOMPLETA";
        throw erro;
      }

      // Desconexão entre a resposta e a gravação: o bloco conta como abortado
      // e NADA dele (pedidos ou cache) pode ser aproveitado.
      if (canceladoExternamente()) throw criarErroCancelado();

      const filtro = filtrarPorDataLiteral(
        Array.isArray(resposta.data) ? resposta.data : [],
        unidade.de,
        unidade.ate
      );
      const normalizados = normalizarPedidosAoVivo(filtro.orders, { clienteSlug: cliente.slug });
      for (const pedido of normalizados) resultado.pedidos.push(pedido);

      // Só dia de bloco COMPLETO entra no cache.
      for (const dia of unidade.dias) {
        dias.add(dia);
        const cache = dia === hojeDia ? cacheHoje : cachePassado;
        const doDia = normalizados.filter((pedido) => pedido.data === dia);
        await cache.getOrLoad(`${conta.id}:${dia}`, async () => ({
          value: { pedidos: doDia, consultadoEm },
        }));
      }
      consultas.push(consultadoEm);
    } catch (erro) {
      const motivo = canceladoExternamente() ? MOTIVO_CANCELADO : motivoAmigavel(erro);
      // O bloco que falhou e TODOS os seguintes ficam sem dado; os anteriores
      // completos (cache ou blocos já lidos) continuam valendo.
      for (let j = i; j < plano.length; j += 1) {
        if (plano[j].tipo === "bloco") {
          resultado.semDado.push({ de: plano[j].de, ate: plano[j].ate, motivo });
        }
      }
      resultado.incompleto = true;
      resultado.motivoIncompleto = motivo;
      break;
    } finally {
      cancelamento.limpar();
    }
  }

  resultado.diasCobertos = [...dias].sort();
  resultado.pedidos.sort((a, b) => {
    const dataA = String(a.data || "");
    const dataB = String(b.data || "");
    if (dataA !== dataB) return dataA < dataB ? -1 : 1;
    const idA = String(a.id || "");
    const idB = String(b.id || "");
    if (idA === idB) return 0;
    return idA < idB ? -1 : 1;
  });

  for (const iso of consultas) {
    if (iso && (resultado.consultadoEm === null || iso < resultado.consultadoEm)) {
      resultado.consultadoEm = iso;
    }
  }

  return resultado;
}

module.exports = {
  carregarPedidosAoVivo,
  normalizarPedidosAoVivo,
  _limparCache,
};
