// EXTRAÇÃO do fechamento Shopee via API. Não calcula nada: devolve um
// snapshot JSON com as respostas cruas (só os campos de cada endpoint) para o
// cálculo (calculoFinanceiroShopee.js) rodar de forma pura e reprodutível.
//
// Competência = pedidos CRIADOS no mês, no fuso de São Paulo (UTC−3, sem
// horário de verão desde 2019) — o mesmo recorte do Order.all exportado por
// data de criação.
//
// Endpoints (contratos em docs/shopee/CONTRATO_FINANCEIRO_API.md):
//   order.get_order_list      janelas ≤ 15 dias, cursor, page_size 100
//   order.get_order_detail    até 50 order_sn por chamada (string separada por vírgula)
//   payment.get_escrow_detail_batch  POST {order_sn_list} (até 50; usamos 20)
//       → fallback payment.get_escrow_detail (GET, 1 pedido) se o batch falhar
//   payment.get_escrow_list   liberações (release_time) — prova de repasse
const { PATHS, ShopeeApiError, CODES } = require("./shopeeShopApi");

const SNAPSHOT_VERSAO = "shopee-fechamento-api/v2";
const OFFSET_SP_SEGUNDOS = 3 * 3600;
const JANELA_MAX_SEGUNDOS = 15 * 86400;
const DETALHE_LOTE = 50;
const ESCROW_LOTE = 20;
const LIBERACAO_DIAS_APOS_FIM = 90;

const DETAIL_OPTIONAL_FIELDS = [
  "item_list",
  "pay_time",
  "total_amount",
  "payment_method",
  "cancel_by",
  "cancel_reason",
  "buyer_cancel_reason",
  "shipping_carrier",
  "actual_shipping_fee",
  "estimated_shipping_fee",
].join(",");

function intervaloDaCompetencia(competencia) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(competencia || ""));
  if (!m) throw new ShopeeApiError(CODES.PARAMETRO, "Competência inválida (use YYYY-MM).");
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  if (mes < 1 || mes > 12) throw new ShopeeApiError(CODES.PARAMETRO, "Competência inválida (use YYYY-MM).");
  const inicio = Date.UTC(ano, mes - 1, 1) / 1000 + OFFSET_SP_SEGUNDOS;
  const fimExclusivo = Date.UTC(ano, mes, 1) / 1000 + OFFSET_SP_SEGUNDOS;
  return { inicio, fimExclusivo };
}

function janelas(inicio, fimExclusivo, max = JANELA_MAX_SEGUNDOS) {
  const out = [];
  for (let de = inicio; de < fimExclusivo; de += max) {
    out.push({ de, ate: Math.min(de + max, fimExclusivo) - 1 });
  }
  return out;
}

function lotes(lista, n) {
  const out = [];
  for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
  return out;
}

function erroResumo(err) {
  if (err instanceof ShopeeApiError) return { code: err.code, shopeeError: err.shopeeError, requestId: err.requestId, path: err.path, message: err.message };
  return { code: "ERRO_INTERNO", message: String((err && err.message) || err).slice(0, 200) };
}

// Erros que tornam a extração inteira inválida (não adianta seguir pedido a pedido).
const FATAIS = new Set([CODES.TOKEN_INVALIDO, CODES.NAO_CONFIGURADO, CODES.GATEWAY_PATH, CODES.GATEWAY]);

async function listarPedidos(api, { inicio, fimExclusivo }) {
  const vistos = new Map();
  for (const j of janelas(inicio, fimExclusivo)) {
    let cursor = "";
    for (let pagina = 0; pagina < 1000; pagina += 1) {
      const data = await api.call(PATHS.ORDER_LIST, {
        query: {
          time_range_field: "create_time",
          time_from: j.de,
          time_to: j.ate,
          page_size: 100,
          cursor,
          response_optional_fields: "order_status",
        },
      });
      const r = data.response || {};
      for (const o of Array.isArray(r.order_list) ? r.order_list : []) {
        if (o && typeof o.order_sn === "string" && o.order_sn) vistos.set(o.order_sn, o.order_status || null);
      }
      if (!r.more) break;
      if (!r.next_cursor || r.next_cursor === cursor) {
        throw new ShopeeApiError(CODES.RESPOSTA_INVALIDA, "get_order_list indicou mais páginas sem cursor novo.", { path: PATHS.ORDER_LIST });
      }
      cursor = r.next_cursor;
    }
  }
  return vistos;
}

async function detalharPedidos(api, orderSns, erros) {
  const detalhes = new Map();
  for (const lote of lotes(orderSns, DETALHE_LOTE)) {
    try {
      const data = await api.call(PATHS.ORDER_DETAIL, {
        query: { order_sn_list: lote.join(","), response_optional_fields: DETAIL_OPTIONAL_FIELDS },
      });
      const lista = (data.response && data.response.order_list) || [];
      for (const o of lista) if (o && o.order_sn) detalhes.set(o.order_sn, o);
    } catch (err) {
      if (FATAIS.has(err && err.code)) throw err;
      for (const sn of lote) erros.push({ etapa: "order_detail", orderSn: sn, ...erroResumo(err) });
    }
  }
  return detalhes;
}

function escrowDoItemBatch(item) {
  // Cada elemento: { escrow_detail: {...mesmo formato do get_escrow_detail...} }
  // ou falha por pedido (fail_error/fail_message). Aceita as duas formas.
  if (!item || typeof item !== "object") return null;
  if (item.escrow_detail && typeof item.escrow_detail === "object") return item.escrow_detail;
  if (item.order_sn && item.order_income) return item;
  return null;
}

async function buscarEscrows(api, orderSns, erros, avisos) {
  const escrows = new Map();
  let batchDisponivel = true;
  const pendentesIndividuais = [];

  for (const lote of lotes(orderSns, ESCROW_LOTE)) {
    if (!batchDisponivel) {
      pendentesIndividuais.push(...lote);
      continue;
    }
    try {
      const data = await api.call(PATHS.ESCROW_DETAIL_BATCH, { method: "POST", body: { order_sn_list: lote } });
      const lista = Array.isArray(data.response) ? data.response : [];
      const achados = new Set();
      for (const item of lista) {
        const ed = escrowDoItemBatch(item);
        if (ed && ed.order_sn) {
          escrows.set(ed.order_sn, { origem: "batch", detalhe: ed });
          achados.add(ed.order_sn);
        }
      }
      for (const sn of lote) if (!achados.has(sn)) pendentesIndividuais.push(sn);
    } catch (err) {
      if (err && [CODES.TOKEN_INVALIDO, CODES.NAO_CONFIGURADO].includes(err.code)) throw err;
      // Batch fora da allowlist, sem permissão, ou método diferente do
      // documentado (GET no espelho da doc × POST no SDK): segue 1 a 1.
      batchDisponivel = false;
      avisos.push({ etapa: "escrow_detail_batch", ...erroResumo(err), acao: "fallback para get_escrow_detail por pedido" });
      pendentesIndividuais.push(...lote);
    }
  }

  for (const sn of pendentesIndividuais) {
    try {
      const data = await api.call(PATHS.ESCROW_DETAIL, { query: { order_sn: sn } });
      const ed = data.response || null;
      if (ed && ed.order_income) escrows.set(sn, { origem: "individual", detalhe: { order_sn: sn, ...ed } });
      else erros.push({ etapa: "escrow_detail", orderSn: sn, code: CODES.RESPOSTA_INVALIDA, message: "Escrow sem order_income." });
    } catch (err) {
      if (FATAIS.has(err && err.code)) throw err;
      erros.push({ etapa: "escrow_detail", orderSn: sn, ...erroResumo(err) });
    }
  }
  return escrows;
}

// Liberações (repasse efetivo) de release_time_from = início da competência
// até agora (no máximo fim + 90 dias). Sem permissão/erro: disponivel=false —
// todo escrow fica "previsto", nunca "liquidado".
async function buscarLiberacoes(api, { inicio, fimExclusivo }, agoraSeg) {
  const ate = Math.min(agoraSeg, fimExclusivo + LIBERACAO_DIAS_APOS_FIM * 86400);
  const liberacoes = {};
  if (ate <= inicio) return { disponivel: true, consultadoAte: ate, liberacoes };
  try {
    for (const j of janelas(inicio, ate + 1)) {
      for (let pagina = 1; pagina <= 10000; pagina += 1) {
        const data = await api.call(PATHS.ESCROW_LIST, {
          query: { release_time_from: j.de, release_time_to: j.ate, page_size: 100, page_no: pagina },
        });
        const r = data.response || {};
        for (const e of Array.isArray(r.escrow_list) ? r.escrow_list : []) {
          if (!e || !e.order_sn) continue;
          // Mesma liberação pode aparecer em janelas vizinhas: guarda a 1ª.
          if (!liberacoes[e.order_sn]) {
            liberacoes[e.order_sn] = { payoutAmount: e.payout_amount ?? null, escrowReleaseTime: e.escrow_release_time ?? null };
          }
        }
        if (!r.more) break;
      }
    }
    return { disponivel: true, consultadoAte: ate, liberacoes };
  } catch (err) {
    if ([CODES.TOKEN_INVALIDO, CODES.NAO_CONFIGURADO].includes(err && err.code)) throw err;
    return { disponivel: false, consultadoAte: ate, erro: erroResumo(err), liberacoes: {} };
  }
}

// Campos pessoais que o fechamento não usa: removidos ANTES de guardar.
const PESSOAIS_PEDIDO = ["buyer_user_id", "buyer_username", "recipient_address", "buyer_cpf_id", "message_to_seller", "note", "invoice_data", "dropshipper", "dropshipper_phone"];
const PESSOAIS_ESCROW = ["buyer_user_name"];
function sem(obj, campos) {
  if (!obj || typeof obj !== "object") return obj;
  const out = { ...obj };
  for (const c of campos) delete out[c];
  return out;
}

// Pedido "completo" = tem detalhe e escrow. Na retomada só os incompletos
// voltam à Shopee; os completos são reaproveitados do snapshot anterior.
function completo(p) {
  return !!(p && p.detalhe && p.escrow);
}

// periodo: resultado de resolverPeriodo (periodoShopee.js).
// snapshotAnterior: retomada — mesmo período/conta/app; reaproveita pedidos completos.
async function extrairFechamentoShopee({ api, periodo, conta = null, app = null, now = Date.now, limitePedidos = null, snapshotAnterior = null }) {
  if (!periodo || !Number.isFinite(periodo.inicio)) throw new ShopeeApiError(CODES.PARAMETRO, "Período não resolvido.");
  const intervalo = { inicio: periodo.inicio, fimExclusivo: periodo.fimExclusivo };
  const agoraSeg = Math.floor(now() / 1000);
  const erros = [];
  const avisos = [];

  const reaproveitar = new Map();
  if (snapshotAnterior) {
    if (snapshotAnterior.periodo?.chave !== periodo.chave || (conta && snapshotAnterior.conta && Number(snapshotAnterior.conta.id) !== Number(conta.id)) || (app && snapshotAnterior.app && snapshotAnterior.app !== app)) {
      throw new ShopeeApiError(CODES.PARAMETRO, "Snapshot anterior é de outro período, conta ou app.");
    }
    for (const p of snapshotAnterior.pedidos || []) if (completo(p)) reaproveitar.set(p.orderSn, p);
  }

  const statusDaLista = await listarPedidos(api, intervalo);
  const todos = [...statusDaLista.keys()].sort();
  // limitePedidos: só para sonda de contrato (amostra); fechamento real usa todos.
  const orderSns = Number(limitePedidos) > 0 ? todos.slice(0, Number(limitePedidos)) : todos;
  const buscar = orderSns.filter((sn) => !reaproveitar.has(sn));
  const detalhes = await detalharPedidos(api, buscar, erros);
  const escrows = await buscarEscrows(api, buscar, erros, avisos);
  const liberacoes = await buscarLiberacoes(api, intervalo, agoraSeg);

  const pedidos = orderSns.map((sn) => {
    if (reaproveitar.has(sn)) return { ...reaproveitar.get(sn), statusLista: statusDaLista.get(sn) || reaproveitar.get(sn).statusLista, reaproveitado: true };
    return {
      orderSn: sn,
      statusLista: statusDaLista.get(sn) || null,
      detalhe: sem(detalhes.get(sn) || null, PESSOAIS_PEDIDO),
      escrow: escrows.has(sn) ? sem(escrows.get(sn).detalhe, PESSOAIS_ESCROW) : null,
      escrowOrigem: escrows.has(sn) ? escrows.get(sn).origem : null,
    };
  });

  return {
    versao: SNAPSHOT_VERSAO,
    extraidoEm: new Date(agoraSeg * 1000).toISOString(),
    competencia: periodo.chave,
    periodo,
    fuso: "America/Sao_Paulo (UTC-3)",
    recorte: "create_time",
    intervalo,
    conta,
    app,
    amostra: orderSns.length < todos.length ? { usados: orderSns.length, listados: todos.length } : null,
    cobertura: {
      pedidosListados: todos.length,
      pedidosNoSnapshot: pedidos.length,
      comDetalhe: pedidos.filter((p) => p.detalhe).length,
      comEscrow: pedidos.filter((p) => p.escrow).length,
      reaproveitados: pedidos.filter((p) => p.reaproveitado).length,
      pedidosComErro: [...new Set(erros.map((e) => e.orderSn).filter(Boolean))],
      liberacoesDisponiveis: liberacoes.disponivel,
      liberacoesConsultadasAte: new Date(liberacoes.consultadoAte * 1000).toISOString(),
      chamadasApi: Array.isArray(api.chamadas) ? api.chamadas.length : null,
      falhasApi: Array.isArray(api.chamadas) ? api.chamadas.filter((c) => !c.ok).length : null,
    },
    pedidos,
    liberacoes,
    erros,
    avisos,
  };
}

module.exports = {
  extrairFechamentoShopee,
  intervaloDaCompetencia,
  janelas,
  SNAPSHOT_VERSAO,
  DETAIL_OPTIONAL_FIELDS,
};
