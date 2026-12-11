// Fechamento Shopee via API (MVP): assinatura, extração com gateway falso,
// cálculo puro e Excel. Valores SINTÉTICOS; nenhuma rede, nenhum banco.
const assert = require("assert");
const { repoShopeeFechamentoMemoria } = require("./helpers/repoShopeeFechamentoMemoria");
const crypto = require("crypto");
const XLSX = require("xlsx");

const { signShop, createShopeeShopApi, PATHS, CODES, ShopeeApiError } = require("../services/shopee/fechamento/shopeeShopApi");
const { extrairFechamentoShopee, intervaloDaCompetencia, janelas } = require("../services/shopee/fechamento/extracaoFinanceiraShopee");
const { calcularFechamentoShopeeApi } = require("../services/shopee/fechamento/calculoFinanceiroShopee");
const { montarWorkbook } = require("../services/shopee/fechamento/exportarExcelShopee");
const { buildShopeeCostMap } = require("../services/fechamentoFinanceiro/shopeePerformanceService");
const { gerarFechamentoShopeeApi, obterStatusFechamentoShopeeApi, contaLiberada } = require("../services/shopee/fechamento/fechamentoShopeeApiService");
const { resolverPeriodo } = require("../services/shopee/fechamento/periodoShopee");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, label);
  checks += 1;
  console.log(`  ok  ${label}`);
}
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
const temPend = (r, codigo, pedido) => r.pendencias.some((p) => p.codigo === codigo && (pedido === undefined || p.pedido === pedido));

// ─── 1. assinatura shop-level ────────────────────────────────────────────────
{
  const esperado = crypto.createHmac("sha256", "chave").update("123/api/v2/payment/get_escrow_detail1700000000TOKEN999").digest("hex");
  eq("sign = HMAC(partner_id+path+timestamp+access_token+shop_id)",
    signShop({ partnerId: 123, partnerKey: "chave", path: "/api/v2/payment/get_escrow_detail", timestamp: 1700000000, accessToken: "TOKEN", shopId: 999 }),
    esperado);
}

// ─── 2. competência e janelas ────────────────────────────────────────────────
{
  const { inicio, fimExclusivo } = intervaloDaCompetencia("2026-11");
  eq("início = 01/11 00:00 em São Paulo", new Date(inicio * 1000).toISOString(), "2026-11-01T03:00:00.000Z");
  eq("fim exclusivo = 01/12 00:00 em São Paulo", new Date(fimExclusivo * 1000).toISOString(), "2026-12-01T03:00:00.000Z");
  const js = janelas(inicio, fimExclusivo);
  ok("janelas ≤ 15 dias", js.every((j) => j.ate - j.de < 15 * 86400));
  eq("janelas cobrem o mês sem buraco", js.map((j, i) => (i ? j.de - js[i - 1].ate : 1)).every((d) => d === 1), true);
  eq("última janela termina 1s antes do fim", js[js.length - 1].ate, fimExclusivo - 1);
}

// ─── fixtures ────────────────────────────────────────────────────────────────
function oi(campos) {
  return {
    commission_fee: 20, service_fee: 10, net_commission_fee: 18, net_service_fee: 9,
    seller_transaction_fee: 0, voucher_from_seller: 0, order_ams_commission_fee: 0,
    actual_shipping_fee: 0, total_adjustment_amount: 0,
    ...campos,
  };
}
function item(itemId, modelId, preco, qtd, extra = {}) {
  return { item_id: itemId, model_id: modelId, item_sku: `SKU${itemId}`, model_sku: modelId ? `SKU${itemId}-${modelId}` : "", item_name: `Produto ${itemId}`, model_name: "", discounted_price: preco, original_price: preco, quantity_purchased: qtd, ...extra };
}
function pedido(sn, status, escrow, extra = {}) {
  return { orderSn: sn, statusLista: status, detalhe: { order_sn: sn, order_status: status, currency: "BRL" }, escrow, escrowOrigem: escrow ? "batch" : null, ...extra };
}
const costMap = buildShopeeCostMap([
  { "id do item": "100", "id model": "1001", sku: "", custo: 30, imposto: 10 },
  { "id do item": "100", "id model": "1002", sku: "", custo: 50, imposto: 10 },
  { "id do item": "200", "id model": "", sku: "", custo: 20, imposto: 0 },
]);

// ─── 3. cálculo ──────────────────────────────────────────────────────────────
{
  const snapshot = {
    competencia: "2026-11",
    extraidoEm: "2026-12-07T00:00:00.000Z",
    conta: { id: 7 },
    liberacoes: { disponivel: true, liberacoes: { LIQ1: { payoutAmount: 70, escrowReleaseTime: 1764000000 }, CENT: { payoutAmount: 7000, escrowReleaseTime: 1764000000 } } },
    erros: [],
    avisos: [],
    pedidos: [
      // liquidado: repasse 70 = escrow 70; 2 itens (1001 qtd1 100 + 200 qtd2 40)
      pedido("LIQ1", "COMPLETED", { order_sn: "LIQ1", order_income: oi({ escrow_amount: 70, escrow_amount_after_adjustment: 70, order_discounted_price: 140, items: [item(100, 1001, 100, 1), item(200, 0, 40, 2)] }) }),
      // previsto: sem liberação; AMS 5 já dentro do escrow
      pedido("PREV", "SHIPPED", { order_sn: "PREV", order_income: oi({ escrow_amount: 80, escrow_amount_after_adjustment: 80, order_ams_commission_fee: 5, items: [item(100, 1002, 120, 1)] }) }),
      // cancelado: fora da receita
      pedido("CANC", "CANCELLED", { order_sn: "CANC", order_income: oi({ escrow_amount: 0, items: [item(100, 1001, 99, 1)] }) }),
      // concluído sem escrow: pendência bloqueante, NUNCA zero
      pedido("SEMESC", "COMPLETED", null),
      // devolução total: escrow 0 com return list
      pedido("DEVT", "COMPLETED", { order_sn: "DEVT", return_order_sn_list: ["R1"], order_income: oi({ escrow_amount: 0, escrow_amount_after_adjustment: 0, items: [item(100, 1001, 60, 1)] }) }),
      // devolução parcial
      pedido("DEVP", "COMPLETED", { order_sn: "DEVP", return_order_sn_list: ["R2"], order_income: oi({ escrow_amount: 25, escrow_amount_after_adjustment: 25, items: [item(200, 0, 40, 2)] }) }),
      // sem custo na base (model 9999 é autoritativo: não cai no pai 100)
      pedido("SEMCUSTO", "COMPLETED", { order_sn: "SEMCUSTO", order_income: oi({ escrow_amount: 40, escrow_amount_after_adjustment: 40, items: [item(100, 9999, 50, 1)] }) }),
      // payout em centavos (suspeito): usa escrow como previsto
      pedido("CENT", "COMPLETED", { order_sn: "CENT", order_income: oi({ escrow_amount: 70, escrow_amount_after_adjustment: 70, items: [item(200, 0, 90, 1)] }) }),
    ],
  };

  const r = calcularFechamentoShopeeApi({ snapshot, costMap, ajustes: { ads: 10, affiliates: 3, venforce: 0, fullCost: 0 } });
  const s = r.summary;
  const linha = (sn, itemId) => r.detailedRows.find((x) => x["ID do pedido"] === sn && x["ID do item"] === String(itemId));

  // LIQ1: líquido 70 rateado por receita 100/40 → 50 / 20
  eq("LIQ1 rateio do líquido (item 100)", linha("LIQ1", 100)["Receita líquida"], 50);
  eq("LIQ1 rateio do líquido (item 200)", linha("LIQ1", 200)["Receita líquida"], 20);
  eq("LIQ1 CMV por model_id × qtd", linha("LIQ1", 100).CMV, 30);
  eq("LIQ1 imposto = 10% da receita bruta", linha("LIQ1", 100).Imposto, 10);
  eq("LIQ1 LC = líquido − CMV − imposto (taxas NÃO deduzidas de novo)", linha("LIQ1", 100).LC, 10);
  eq("LIQ1 item 200 CMV pelo item_id (model 0)", linha("LIQ1", 200).CMV, 40);
  eq("LIQ1 evidência liquidado", linha("LIQ1", 100)["Evidência do líquido"], "liquidado");
  eq("PREV evidência previsto (escrow não é repasse)", linha("PREV", 100)["Evidência do líquido"], "previsto");
  eq("PREV LC = 80 − 50 − 12", linha("PREV", 100).LC, 18);

  ok("cancelado fora da receita", !r.detailedRows.some((x) => x["ID do pedido"] === "CANC"));
  ok("cancelado na auditoria", r.auditRows.some((x) => x["ID do pedido"] === "CANC"));
  ok("sem escrow → pendência bloqueante", temPend(r, "ESCROW_AUSENTE", "SEMESC"));
  ok("sem escrow não vira linha com zero", !r.detailedRows.some((x) => x["ID do pedido"] === "SEMESC"));
  eq("devolução total fora da receita", s.returnRefundCount, 1);
  ok("devolução parcial sinalizada", temPend(r, "DEVOLUCAO_PARCIAL", "DEVP"));
  eq("sem custo: CMV null (não zero)", linha("SEMCUSTO", 100).CMV, null);
  eq("sem custo: LC null", linha("SEMCUSTO", 100).LC, null);
  ok("sem custo: pendência CUSTO_AUSENTE", temPend(r, "CUSTO_AUSENTE"));
  ok("payout em centavos sinalizado", temPend(r, "REPASSE_UNIDADE_SUSPEITA", "CENT"));
  eq("payout suspeito não vira liquidado", linha("CENT", 200)["Evidência do líquido"], "previsto");

  // 2.0: SHIPPED (PREV) é "em andamento": fora do LC principal, previsto à parte.
  eq("receita concluída = LIQ1 140 + DEVP 40 + SEMCUSTO 50 + CENT 90", s.grossRevenueTotal, 320);
  eq("repasse das concluídas = 70 + 25 + 40 + 70", s.paidRevenueTotal, 205);
  // LC: LIQ1 (10 + (20−40)= −20) → −10; DEVP 25−40 = −15; CENT 70−20 = 50
  eq("LC só das concluídas calculáveis", s.contributionProfitTotal, 25);
  eq("em andamento: LC previsto à parte (80 − 50 − 12)", s.shopee.emAndamento.lc, 18);
  eq("bruto comercial = todos os pedidos com escrow (inclui cancelado e devolução)", s.shopee.faturamentoBrutoComercial.antesCupons, 140 + 120 + 99 + 60 + 40 + 50 + 90);
  eq("classes", [s.completedCount, s.inProgressCount, s.cancelledCount, s.returnRefundCount], [5, 1, 1, 1]);
  eq("receita sem custo = SEMCUSTO 50", s.revenueWithoutCost, 50);
  eq("confiança do líquido = prevista (há escrow não liberado + ausente → nao_conciliada)", s.netRevenueConfidence, "nao_conciliada");
  eq("afiliados manuais NÃO abatidos com AMS no escrow", s.affiliatesTotal, 0);
  ok("afiliados duplicados sinalizados", temPend(r, "AFILIADOS_JA_NO_ESCROW"));
  eq("resultado final = LC − ADS (Venforce e FULL informados como 0)", s.finalResult, 15);
  eq("taxas como evidência (líquidas de rebate), só concluídas", s.marketplaceFeesTotal, -(27 * 4));
  ok("pendências bloqueantes contadas", s.pendenciasBloqueantes >= 1);

  // Excel real
  const wb = montarWorkbook(r, { conta: { id: 7, nome: "Loja", cliente: "Cliente" } });
  eq("abas do Excel", wb.SheetNames, ["01 Fechamento", "02 Composição", "03 Todos os pedidos", "04 Itens", "05 Produtos", "06 Componentes da API", "07 Regras de cobrança", "08 Cancelamentos", "09 Devoluções", "10 Repasses", "11 Custos ausentes", "12 Pendências", "13 Cobertura", "14 Metodologia"]);
  eq("repasse liquidado separado do previsto (concluídas)", [s.repasseLiquidadoTotal, s.repassePrevistoTotal], [70, 135]);
  eq("todos os pedidos no Excel, com classe", XLSX.utils.sheet_to_json(wb.Sheets["03 Todos os pedidos"]).length, snapshot.pedidos.length);
  eq("pendência bloqueante ⇒ resultado PROVISÓRIO, conciliação pendente", [s.statusResultado, s.conciliacaoRendaOficial], ["provisorio", "pendente"]);
  ok("aba Produtos agrega por item/model", r.productRows.some((p) => p["ID do item"] === "100" && p["ID do model"] === "1001"));
  const det = XLSX.utils.sheet_to_json(wb.Sheets["04 Itens"]);
  eq("Detalhamento tem todas as linhas", det.length, r.detailedRows.length);
}

// ─── 4. liberações indisponíveis: tudo previsto ─────────────────────────────
{
  const r = calcularFechamentoShopeeApi({
    snapshot: { competencia: "2026-11", pedidos: [pedido("A", "COMPLETED", { order_sn: "A", order_income: oi({ escrow_amount: 10, items: [item(200, 0, 30, 1)] }) })], liberacoes: { disponivel: false, liberacoes: {}, erro: { code: CODES.SEM_PERMISSAO } }, erros: [], avisos: [] },
    costMap,
  });
  ok("sem get_escrow_list → pendência", temPend(r, "LIBERACOES_INDISPONIVEIS"));
  eq("sem get_escrow_list → confiança prevista", r.summary.netRevenueConfidence, "prevista");
  eq("escrow sem after_adjustment usa escrow_amount", r.summary.paidRevenueTotal, 10);
}

// ─── 5. extração com gateway falso ──────────────────────────────────────────
async function testarExtracao() {
  const chamadas = [];
  const sns = Array.from({ length: 23 }, (_, i) => `SN${String(i).padStart(2, "0")}`);
  const gateway = {
    async forward({ method, path, query, body }) {
      chamadas.push({ method, path, query, body });
      assert.ok(query.sign && query.access_token === "TK" && query.shop_id === "55", "query assinada");
      const resp = (response) => ({ status: 200, body: JSON.stringify({ error: "", message: "", request_id: "rq", response }) });
      if (path === PATHS.ORDER_LIST) {
        // só a 1ª janela tem pedidos; 2 páginas por cursor
        const primeira = Number(query.time_from) === intervaloDaCompetencia("2026-11").inicio;
        if (!primeira) return resp({ more: false, next_cursor: "", order_list: [] });
        if (!query.cursor) return resp({ more: true, next_cursor: "c2", order_list: sns.slice(0, 12).map((s) => ({ order_sn: s, order_status: "COMPLETED" })) });
        return resp({ more: false, next_cursor: "", order_list: sns.slice(12).map((s) => ({ order_sn: s, order_status: "COMPLETED" })) });
      }
      if (path === PATHS.ORDER_DETAIL) {
        return resp({ order_list: query.order_sn_list.split(",").map((s) => ({ order_sn: s, order_status: "COMPLETED", currency: "BRL", buyer_username: "fulano", recipient_address: { name: "Fulano" } })) });
      }
      if (path === PATHS.ESCROW_DETAIL_BATCH) {
        // simula batch recusado (método/permissão) → fallback individual
        return { status: 400, body: JSON.stringify({ error: "error_param", message: "wrong method", request_id: "rq" }) };
      }
      if (path === PATHS.ESCROW_DETAIL) {
        if (query.order_sn === "SN05") return { status: 200, body: JSON.stringify({ error: "order_not_found", message: "x", request_id: "rq" }) };
        return resp({ order_sn: query.order_sn, buyer_user_name: "fulano", order_income: oi({ escrow_amount: 10, items: [item(200, 0, 30, 1)] }) });
      }
      if (path === PATHS.ESCROW_LIST) {
        if (Number(query.page_no) === 1 && Number(query.release_time_from) === intervaloDaCompetencia("2026-11").inicio) {
          return resp({ more: false, escrow_list: [{ order_sn: "SN01", payout_amount: 10, escrow_release_time: 1764000000 }] });
        }
        return resp({ more: false, escrow_list: [] });
      }
      throw new Error("path inesperado " + path);
    },
  };
  const config = { app: "erp", configured: true, partnerKey: "k", partnerId: 1, ambiente: "live", transport: "gateway", timeoutMs: 1000 };
  const api = createShopeeShopApi({ config, gateway, tokenProvider: async () => ({ accessToken: "TK", shopId: 55, app: "erp" }), esperar: async () => {} });
  const now = () => Date.parse("2026-12-07T12:00:00Z");
  const periodoNov = resolverPeriodo({ periodo: "2026-11" }, now());
  const snap = await extrairFechamentoShopee({ api, periodo: periodoNov, conta: { id: 7 }, app: "erp", now });

  eq("23 pedidos listados via cursor", snap.pedidos.length, 23);
  ok("snapshot sem dados pessoais (comprador/endereço)", !JSON.stringify(snap).includes("fulano") && !JSON.stringify(snap).includes("Fulano"));
  ok("snapshot sem token/assinatura", !JSON.stringify(snap).includes("TK") && !/"sign"/.test(JSON.stringify(snap)));
  eq("order_detail em lotes de 50 (1 chamada)", chamadas.filter((c) => c.path === PATHS.ORDER_DETAIL).length, 1);
  eq("batch POST tentado 1x e abandonado", chamadas.filter((c) => c.path === PATHS.ESCROW_DETAIL_BATCH).length, 1);
  eq("batch enviado como POST com body", chamadas.find((c) => c.path === PATHS.ESCROW_DETAIL_BATCH).method, "POST");
  eq("fallback individual para os 23", chamadas.filter((c) => c.path === PATHS.ESCROW_DETAIL).length, 23);
  ok("aviso do fallback registrado", snap.avisos.some((a) => a.etapa === "escrow_detail_batch"));
  ok("pedido não encontrado vira erro, não escrow zerado", snap.erros.some((e) => e.orderSn === "SN05" && e.code === CODES.PEDIDO_NAO_ENCONTRADO) && !snap.pedidos.find((p) => p.orderSn === "SN05").escrow);
  eq("liberação capturada", snap.liberacoes.liberacoes.SN01.payoutAmount, 10);
  eq("cobertura: listados/escrow/erros", [snap.cobertura.pedidosListados, snap.cobertura.comEscrow, snap.cobertura.pedidosComErro], [23, 22, ["SN05"]]);
  eq("snapshot identifica app e período", [snap.app, snap.periodo.chave], ["erp", "2026-11"]);
  ok("snapshot sem token/assinatura", !/"TK"|sign|access_token/.test(JSON.stringify(snap)));
  // retomada: só o pedido incompleto volta à Shopee
  const antes = chamadas.length;
  const snap2 = await extrairFechamentoShopee({ api, periodo: periodoNov, conta: { id: 7 }, app: "erp", now, snapshotAnterior: snap });
  const novas = chamadas.slice(antes);
  eq("retomada: escrow só do incompleto", novas.filter((c) => c.path === PATHS.ESCROW_DETAIL).map((c) => c.query.order_sn), ["SN05"]);
  eq("retomada: 22 reaproveitados", snap2.cobertura.reaproveitados, 22);
  await assert.rejects(() => extrairFechamentoShopee({ api, periodo: resolverPeriodo({ periodo: "2026-10" }, now()), conta: { id: 7 }, app: "erp", now, snapshotAnterior: snap }), (e) => e.code === CODES.PARAMETRO);
  checks += 1;
  console.log("  ok  retomada de outro período recusada");
  ok("janelas do order_list ≤ 15 dias", chamadas.filter((c) => c.path === PATHS.ORDER_LIST).every((c) => Number(c.query.time_to) - Number(c.query.time_from) < 15 * 86400));

  // token inválido é fatal
  const apiRuim = createShopeeShopApi({ config, gateway: { async forward() { return { status: 403, body: JSON.stringify({ error: "invalid_acceess_token", message: "Invalid access_token", request_id: "r" }) }; } }, tokenProvider: async () => ({ accessToken: "TK", shopId: 55, app: "erp" }) });
  await assert.rejects(() => extrairFechamentoShopee({ api: apiRuim, periodo: periodoNov, now }), (e) => e instanceof ShopeeApiError && e.code === CODES.TOKEN_INVALIDO);
  checks += 1;
  console.log("  ok  token inválido aborta a extração");

  // retry só em limite
  let n = 0;
  const apiLimite = createShopeeShopApi({ config, esperar: async () => {}, tokenProvider: async () => ({ accessToken: "TK", shopId: 55, app: "erp" }), gateway: { async forward() { n += 1; return n < 3 ? { status: 429, body: JSON.stringify({ error: "error_rate_limit", message: "", request_id: "r" }) } : { status: 200, body: JSON.stringify({ error: "", response: { ok: 1 } }) }; } } });
  const d = await apiLimite.call(PATHS.ESCROW_LIST, { query: {} });
  eq("retry em error_rate_limit", [n, d.response.ok], [3, 1]);

  // gateway sem o path na allowlist
  const apiPath = createShopeeShopApi({ config, tokenProvider: async () => ({ accessToken: "TK", shopId: 55, app: "erp" }), gateway: { async forward() { const e = new Error("x"); e.code = "PATH_NOT_ALLOWED"; throw e; } } });
  await assert.rejects(() => apiPath.call(PATHS.ESCROW_LIST), (e) => e.code === CODES.GATEWAY_PATH);
  checks += 1;
  console.log("  ok  path fora da allowlist do gateway vira erro claro");

  // ─── 6. serviço com deps falsas ──────────────────────────────────────────
  const appsLidos = [];
  const tokenApps = [];
  const baseDeps = {
    db: {},
    resolverClientePorIdOuSlug: async () => ({ id: 1, slug: "cli", nome: "Cliente" }),
    obterConta: async (id) => ({ id, cliente_id: 1, nome: "Loja", ativo: true, marketplace: id === 9 ? "meli" : "shopee", external_account_id: "55" }),
    buildCostRowsFromBase: async () => ({ base: { id: 3, slug: "b", nome: "Base" }, costRows: [{ "id do item": "200", "id model": "", sku: "", custo: 5, imposto: 0 }] }),
    readLiveConfig: (app) => { appsLidos.push(app); return { ...config, app }; },
    criarTokenProvider: (contaId, o) => { tokenApps.push(o.app); return async () => ({ accessToken: "TK", shopId: 55, app: o.app }); },
    createShopeeShopApi: (o) => createShopeeShopApi({ ...o, gateway, esperar: async () => {} }),
    lerGrantLive: async () => ({ status: "active", shop_id: 55, access_token_expires_at: new Date(now() + 3600e3) }),
    contaLiberada: () => true,
    repo: repoShopeeFechamentoMemoria(),
    now,
  };
  await assert.rejects(() => gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 9, periodoRaw: "2026-11" }, baseDeps), (e) => e.code === "FECHAMENTO_API_SO_SHOPEE");
  checks += 1;
  console.log("  ok  conta não Shopee recusada");
  await assert.rejects(() => gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11", ajustesRaw: { ads: "1,234,5" } }, baseDeps), (e) => e.code === "AJUSTE_INVALIDO");
  checks += 1;
  console.log("  ok  ajuste ambíguo recusado");
  const st = await obterStatusFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" }, baseDeps);
  eq("status pronto", st.pronto, true);
  await assert.rejects(() => gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" }, { ...baseDeps, contaLiberada: () => false }), (e) => e.code === "FECHAMENTO_API_FORA_DO_PILOTO");
  checks += 1;
  console.log("  ok  conta fora do piloto recusada");
  eq("piloto: env ausente = ninguém; lista; \"*\" NÃO é curinga", [contaLiberada(7, {}), contaLiberada(7, { SHOPEE_FECHAMENTO_API_CONTAS: "3, 7" }), contaLiberada(9, { SHOPEE_FECHAMENTO_API_CONTAS: "3,7" }), contaLiberada(9, { SHOPEE_FECHAMENTO_API_CONTAS: "*" })], [false, true, false, false]);
  const out = await gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" }, baseDeps);
  eq("serviço: 22 pedidos com escrow calculados", out.detailedRows.length, 22);
  ok("serviço: Excel gerado", typeof out.excelBase64 === "string" && out.excelBase64.length > 100);
  eq("serviço: custo da base vinculada aplicado", out.detailedRows[0].CMV, 5);
  eq("ADS vazio ⇒ resultado final NÃO calculado", [out.summary.adsStatus, out.summary.finalResult, out.summary.adsTotal], ["nao_informado", null, null]);
  ok("ADS vazio ⇒ pendência", out.pendencias.some((p) => p.codigo === "ADS_NAO_INFORMADO"));
  const out30 = await gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "ultimos30", ajustesRaw: { ads: "0" }, incluirExcel: false, incluirSnapshot: true }, baseDeps);
  eq("últimos 30 dias completos até ontem", [out30.periodo.de, out30.periodo.ate], ["2026-11-07", "2026-12-06"]);
  eq("ADS 0 explícito ⇒ informado", out30.summary.adsStatus, "informado");
  ok("serviço: falha de 1 pedido é bloqueante", out.pendencias.some((p) => p.codigo === "EXTRACAO_ESCROW_DETAIL" && p.severidade === "bloqueante"));
  {
    let liberar;
    const lento = { ...baseDeps, extrair: () => new Promise((r) => { liberar = r; }) };
    const p1 = gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11", incluirExcel: false }, lento);
    await new Promise((r) => setImmediate(r));
    await assert.rejects(() => gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" }, lento), (e) => e.code === "EXTRACAO_EM_ANDAMENTO");
    liberar({ competencia: "2026-11", pedidos: [], liberacoes: { disponivel: true, liberacoes: {} }, erros: [], avisos: [] });
    await p1;
    ok("uma extração por conta por vez (segunda recusada, primeira conclui)", true);
  }
  eq("fechamento lê SÓ a config do app erp", [...new Set(appsLidos)], ["erp"]);
  eq("fechamento pede SÓ o grant erp", [...new Set(tokenApps)], ["erp"]);
  ok("status do fechamento consulta o grant erp", (await obterStatusFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" },
    { ...baseDeps, lerGrantLive: async (id, o) => (o.app === "erp" ? { status: "active", shop_id: 55, access_token_expires_at: new Date(now() + 3600e3) } : null) })).pronto === true);
  const statusSemErp = await obterStatusFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" },
    { ...baseDeps, lerGrantLive: async (id, o) => (o.app === "marketing" ? { status: "active", shop_id: 55, access_token_expires_at: new Date(now() + 3600e3) } : null) });
  eq("só grant marketing ⇒ fechamento NÃO fica pronto", [statusSemErp.pronto, statusSemErp.grant], [false, null]);
  // grant marketing com config erp: recusado antes de qualquer chamada
  let chamou = false;
  const apiMistura = createShopeeShopApi({ config, tokenProvider: async () => ({ accessToken: "TK", shopId: 55, app: "marketing" }), gateway: { async forward() { chamou = true; return { status: 200, body: "{}" }; } } });
  await assert.rejects(() => apiMistura.call(PATHS.ORDER_LIST), (e) => e.code === CODES.NAO_CONFIGURADO);
  eq("token marketing com config erp não sai para a Shopee", chamou, false);
  await assert.rejects(
    () => gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11", snapshot: { competencia: "2026-10", pedidos: [] } }, baseDeps),
    (e) => e.code === "SNAPSHOT_INCOMPATIVEL"
  );
  checks += 1;
  console.log("  ok  snapshot de outra competência recusado");
  const semBase = await gerarFechamentoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11", incluirExcel: false },
    { ...baseDeps, buildCostRowsFromBase: async () => { const e = new Error("sem base"); e.code = "X"; throw e; } });
  ok("sem base: pendência bloqueante e LC nulo", semBase.pendencias[0].codigo === "BASE_NAO_RESOLVIDA" && semBase.detailedRows.every((x) => x.LC === null));
}

testarExtracao()
  .then(() => console.log(`\n${checks} verificações ok`))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
