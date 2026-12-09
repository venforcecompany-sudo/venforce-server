"use strict";

// Núcleo puro da recorrência / duplicação de ofertas relâmpago Shopee (V1 · painel integrado).
// Offline, sem DOM e sem rede: só regras sobre dados no formato real da Shopee
// (get_shop_flash_sale_items → item_info + models; get_time_slot_id; get_item_criteria).
// Rodar: node Portal/shopee-flash-sale-recorrencia.test.js

const assert = require("assert");
const R = require("./shopee-flash-sale-recorrencia.js");

let falhas = 0;
function t(nome, fn) {
  try { fn(); console.log("ok   " + nome); }
  catch (e) { falhas++; console.error("FAIL " + nome + "\n     " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join("\n     ") : e)); }
}

// Resposta real (formato da doc): item com variações + item sem variação.
const RESP_ITENS = {
  item_info: [
    { item_id: 101, item_name: "Panela 5 peças", purchase_limit: 2, status: null },
    { item_id: 102, item_name: "Tábua bambu", purchase_limit: 3, item_status: 1, original_price: 59.9, input_promotion_price: 44.9, stock: 120, campaign_stock: 30 },
  ],
  models: [
    { item_id: 101, model_id: 1, model_name: "Vermelho", status: 1, original_price: 259.9, input_promotion_price: 189.9, stock: 37, campaign_stock: 10 },
    { item_id: 101, model_id: 2, model_name: "Preto", status: 1, original_price: 259.9, input_promotion_price: 189.9, stock: 12, campaign_stock: 5 },
    { item_id: 101, model_id: 3, model_name: "Grafite", status: 1, original_price: 259.9, input_promotion_price: 189.9, stock: 0, campaign_stock: 2 },
  ],
  total_count: 2,
};

t("normalizarBase: item com variação vira anúncio com N variações; sem variação vira 1 variação model_id 0", () => {
  const base = R.normalizarBase(RESP_ITENS);
  assert.strictEqual(base.anuncios.length, 2);
  const a = base.anuncios[0];
  assert.strictEqual(a.itemId, 101);
  assert.strictEqual(a.comVariacao, true);
  assert.strictEqual(a.limite, 2);
  assert.deepStrictEqual(a.variacoes.map((v) => v.modelId), [1, 2, 3]);
  assert.strictEqual(a.variacoes[0].saldo, 37);
  assert.strictEqual(a.variacoes[0].precoPromo, 189.9);
  assert.strictEqual(a.variacoes[0].precoOriginal, 259.9);
  const b = base.anuncios[1];
  assert.strictEqual(b.comVariacao, false);
  assert.strictEqual(b.variacoes.length, 1);
  assert.strictEqual(b.variacoes[0].modelId, 0);
  assert.strictEqual(b.variacoes[0].saldo, 120);
  assert.strictEqual(b.variacoes[0].ativa, true);
});

t("normalizarBase: variação sem preço promocional ou com status ≠ 1 fica inativa (não é copiada)", () => {
  const base = R.normalizarBase({
    item_info: [{ item_id: 7, item_name: "X", purchase_limit: 0 }],
    models: [
      { item_id: 7, model_id: 1, status: 0, original_price: 10, input_promotion_price: 8, stock: 5 },
      { item_id: 7, model_id: 2, status: 1, original_price: 10, input_promotion_price: null, stock: 5 },
    ],
  });
  assert.deepStrictEqual(base.anuncios[0].variacoes.map((v) => v.ativa), [false, false]);
});

t("validarRegra: % inteiro 1..100; fixo inteiro 1..9999; texto/decimal inválidos", () => {
  assert.strictEqual(R.validarRegra({ modo: "pct", valor: "50" }).ok, true);
  assert.strictEqual(R.validarRegra({ modo: "pct", valor: "0" }).ok, false);
  assert.strictEqual(R.validarRegra({ modo: "pct", valor: "101" }).ok, false);
  assert.strictEqual(R.validarRegra({ modo: "pct", valor: "12.5" }).ok, false);
  assert.strictEqual(R.validarRegra({ modo: "fixo", valor: "9999" }).ok, true);
  assert.strictEqual(R.validarRegra({ modo: "fixo", valor: "10000" }).ok, false);
  assert.strictEqual(R.validarRegra({ modo: "outro", valor: "1" }).ok, false);
  assert.ok(R.validarRegra({ modo: "pct", valor: "abc" }).erro);
});

t("simular %: por variação, floor, saldo 0 nunca entra, arredondar para 0 não entra", () => {
  const base = R.normalizarBase(RESP_ITENS);
  const sim = R.simular(base, { regra: { modo: "pct", valor: 50 }, excecoes: {} }, {});
  const v = sim.anuncios[0].variacoes;
  assert.deepStrictEqual(v.map((x) => x.qtd), [18, 6, 0]);
  assert.strictEqual(v[2].codigo, "saldo0");
  assert.strictEqual(sim.anuncios[1].variacoes[0].qtd, 60);
  const sim2 = R.simular(R.normalizarBase({ item_info: [{ item_id: 1, purchase_limit: 0, item_status: 1, original_price: 10, input_promotion_price: 8, stock: 1 }], models: [] }), { regra: { modo: "pct", valor: 50 }, excecoes: {} }, {});
  assert.strictEqual(sim2.anuncios[0].variacoes[0].codigo, "arred0");
  assert.strictEqual(sim2.anuncios[0].ok, false);
});

t("simular fixo: o valor entra inteiro em CADA variação elegível; nunca é distribuído", () => {
  const base = R.normalizarBase(RESP_ITENS);
  const sim = R.simular(base, { regra: { modo: "fixo", valor: 10 }, excecoes: {} }, {});
  const a = sim.anuncios[0];
  assert.deepStrictEqual(a.variacoes.map((x) => x.qtd), [10, 10, 0]);
  assert.strictEqual(a.qtd, 20);
  assert.strictEqual(a.variacoes[2].codigo, "saldo0");
});

t("simular fixo: saldo de todas as variações menor que o fixo → cada uma entra com todo o saldo", () => {
  const base = R.normalizarBase(RESP_ITENS);
  const sim = R.simular(base, { regra: { modo: "fixo", valor: 50 }, excecoes: {} }, {});
  const a = sim.anuncios[0];
  assert.strictEqual(a.ok, true);
  assert.strictEqual(a.qtd, 49);
  assert.deepStrictEqual(a.variacoes.map((x) => [x.qtd, x.codigo]), [[37, "ok"], [12, "ok"], [0, "saldo0"]]);
});

t("simular fixo: variação com saldo menor que o fixo entra com todo o saldo; as outras com o fixo", () => {
  const base = R.normalizarBase(RESP_ITENS);
  const sim = R.simular(base, { regra: { modo: "fixo", valor: 20 }, excecoes: {} }, {});
  assert.deepStrictEqual(sim.anuncios[0].variacoes.map((x) => [x.qtd, x.codigo]), [[20, "ok"], [12, "ok"], [0, "saldo0"]]);
  assert.strictEqual(sim.anuncios[0].qtd, 32);
});

t("exceções por anúncio: herdar / % próprio / fixo próprio / excluir", () => {
  const base = R.normalizarBase(RESP_ITENS);
  const sim = R.simular(base, { regra: { modo: "pct", valor: 50 }, excecoes: { 101: { modo: "fixo", valor: 5 }, 102: { modo: "excluir" } } }, {});
  assert.deepStrictEqual(sim.anuncios[0].variacoes.map((x) => x.qtd), [5, 5, 0]);
  assert.strictEqual(sim.anuncios[0].regra.herdada, false);
  assert.strictEqual(sim.anuncios[1].ok, false);
  assert.strictEqual(sim.anuncios[1].variacoes[0].codigo, "excluido");
  const sim2 = R.simular(base, { regra: { modo: "pct", valor: 50 }, excecoes: { 101: { modo: "herdar" } } }, {});
  assert.strictEqual(sim2.anuncios[0].regra.herdada, true);
});

t("desconto: preço promocional da base é mantido; abaixo do mínimo dos critérios → revalidar (nunca aumenta)", () => {
  const base = R.normalizarBase({
    item_info: [{ item_id: 5, purchase_limit: 1, item_status: 1, original_price: 69.9, input_promotion_price: 64.9, stock: 8 }],
    models: [],
  });
  const sim = R.simular(base, { regra: { modo: "pct", valor: 100 }, excecoes: {} }, { descontoMinimo: 0.10 });
  const v = sim.anuncios[0].variacoes[0];
  assert.strictEqual(v.codigo, "revalidar");
  assert.strictEqual(v.qtd, 0);
  assert.strictEqual(v.precoPromo, 64.9, "preço da base intacto");
  const ok = R.simular(base, { regra: { modo: "pct", valor: 100 }, excecoes: {} }, {});
  assert.strictEqual(ok.anuncios[0].variacoes[0].codigo, "ok", "sem critério conhecido não inventa mínimo");
});

t("descontoMinimoDosCriterios: menor min_discount (%) dos critérios; -1/ausente = desconhecido", () => {
  assert.strictEqual(R.descontoMinimoDosCriterios({ criteria: [{ min_discount: 10 }, { min_discount: 5 }] }), 0.05);
  assert.strictEqual(R.descontoMinimoDosCriterios({ criteria: [{ min_discount: -1 }] }), null);
  assert.strictEqual(R.descontoMinimoDosCriterios(null), null);
});

t("limite de 20 anúncios distintos: base com 21 não serve", () => {
  const info = [];
  for (let i = 1; i <= 21; i++) info.push({ item_id: i, purchase_limit: 0, item_status: 1, original_price: 10, input_promotion_price: 8, stock: 10 });
  const base = R.normalizarBase({ item_info: info, models: [] });
  const sim = R.simular(base, { regra: { modo: "pct", valor: 50 }, excecoes: {} }, {});
  assert.strictEqual(sim.bloqueio, "acima_de_20");
  assert.strictEqual(R.podeSerBase({ item_count: 21, status: 1 }).ok, false);
  assert.strictEqual(R.podeSerBase({ item_count: 20, status: 2 }).ok, true);
  assert.strictEqual(R.podeSerBase({ item_count: 0, status: 1 }).ok, false);
  assert.strictEqual(R.podeSerBase({ item_count: 3, status: 0 }).ok, false, "excluída não serve");
});

t("resumo: anúncios ok / variações ok / unidades / motivos", () => {
  const base = R.normalizarBase(RESP_ITENS);
  const sim = R.simular(base, { regra: { modo: "pct", valor: 50 }, excecoes: {} }, {});
  assert.strictEqual(sim.anunciosOk, 2);
  assert.strictEqual(sim.variacoesOk, 3);
  assert.strictEqual(sim.variacoesTotal, 4);
  assert.strictEqual(sim.unidades, 18 + 6 + 60);
  assert.deepStrictEqual(sim.porMotivo, { saldo0: 1 });
});

// ---------- Dias / janelas reais ----------
function seg(d) { return Math.floor(d.getTime() / 1000); }
const HOJE = new Date(2026, 11, 8, 10, 0, 0); // 08/12 10:00 local
function dia(off, h, m, s) { return new Date(2026, 11, 8 + off, h || 0, m || 0, s || 0); }

t("janelaIntegral: começa 00:00 e termina ≥ 23:59 do mesmo dia local", () => {
  assert.strictEqual(R.janelaIntegral({ start_time: seg(dia(1)), end_time: seg(dia(1, 23, 59, 0)) }), true);
  assert.strictEqual(R.janelaIntegral({ start_time: seg(dia(1)), end_time: seg(dia(1, 23, 59, 59)) }), true);
  assert.strictEqual(R.janelaIntegral({ start_time: seg(dia(1)), end_time: seg(dia(2)) }), true);
  assert.strictEqual(R.janelaIntegral({ start_time: seg(dia(1, 12)), end_time: seg(dia(1, 23, 59)) }), false);
  assert.strictEqual(R.janelaIntegral({ start_time: seg(dia(1)), end_time: seg(dia(1, 12)) }), false);
});

t("planejarDias: hoje fora da janela, dia ocupado, sem período integral, próxima e planejado", () => {
  const horarios = [
    { timeslot_id: 11, start_time: seg(dia(1)), end_time: seg(dia(1, 23, 59)) },
    { timeslot_id: 12, start_time: seg(dia(2)), end_time: seg(dia(2, 23, 59)) },
    { timeslot_id: 13, start_time: seg(dia(3, 12)), end_time: seg(dia(3, 23, 59)) }, // não integral
    { timeslot_id: 14, start_time: seg(dia(4)), end_time: seg(dia(4, 23, 59)) },
  ];
  const ofertas = [
    { flash_sale_id: 900, status: 1, start_time: seg(dia(2)), end_time: seg(dia(2, 23, 59)) },
    { flash_sale_id: 901, status: 0, start_time: seg(dia(4)), end_time: seg(dia(4, 23, 59)) }, // excluída não ocupa
  ];
  const plano = R.planejarDias({ agora: HOJE, dias: 5, ofertas, horarios, ligada: true, temItens: true });
  assert.deepStrictEqual(plano.map((d) => d.status), ["hoje_livre", "proxima", "ocupado", "sem_periodo", "planejado"]);
  assert.strictEqual(plano[1].timeslotId, 11);
  assert.strictEqual(plano[2].oferta.flash_sale_id, 900);
});

t("planejarDias: desligada → pausado; sem itens elegíveis → sem_itens; sem base → sem_base", () => {
  const horarios = [{ timeslot_id: 11, start_time: seg(dia(1)), end_time: seg(dia(1, 23, 59)) }];
  assert.strictEqual(R.planejarDias({ agora: HOJE, dias: 2, ofertas: [], horarios, ligada: false, temItens: true })[1].status, "pausado");
  assert.strictEqual(R.planejarDias({ agora: HOJE, dias: 2, ofertas: [], horarios, ligada: true, temItens: false })[1].status, "sem_itens");
  assert.strictEqual(R.planejarDias({ agora: HOJE, dias: 2, ofertas: [], horarios, ligada: true, temItens: true, semBase: true })[1].status, "sem_base");
});

t("planejarDias: oferta que só toca o dia em parte também ocupa (não duplicar dia)", () => {
  const horarios = [{ timeslot_id: 11, start_time: seg(dia(1)), end_time: seg(dia(1, 23, 59)) }];
  const ofertas = [{ flash_sale_id: 1, status: 2, start_time: seg(dia(1, 18)), end_time: seg(dia(1, 21)) }];
  assert.strictEqual(R.planejarDias({ agora: HOJE, dias: 2, ofertas, horarios, ligada: true, temItens: true })[1].status, "ocupado");
});

// ---------- Duplicação (rotas existentes 6 + 7) ----------
t("itensParaDuplicar: copia preço promocional e estoque de campanha da base; limita ao saldo; ignora inativas e saldo 0", () => {
  const base = R.normalizarBase(RESP_ITENS);
  const r = R.itensParaDuplicar(base);
  assert.deepStrictEqual(r.items, [
    { item_id: 101, purchase_limit: 2, models: [
      { model_id: 1, input_promo_price: 189.9, stock: 10 },
      { model_id: 2, input_promo_price: 189.9, stock: 5 },
    ] },
    { item_id: 102, purchase_limit: 3, item_input_promo_price: 44.9, item_stock: 30 },
  ]);
  assert.deepStrictEqual(r.ignorados.map((x) => [x.itemId, x.modelId, x.motivo]), [[101, 3, "saldo0"]]);
});

t("itensParaDuplicar: estoque de campanha maior que o saldo atual vira o saldo; sem campaign_stock usa o saldo", () => {
  const base = R.normalizarBase({
    item_info: [{ item_id: 1, purchase_limit: 0, item_status: 1, original_price: 10, input_promotion_price: 8, stock: 3, campaign_stock: 9 }],
    models: [],
  });
  assert.strictEqual(R.itensParaDuplicar(base).items[0].item_stock, 3);
});

t("lotes: divide em blocos de até 50 itens", () => {
  const arr = Array.from({ length: 120 }, (_, i) => i);
  assert.deepStrictEqual(R.lotes(arr, 50).map((l) => l.length), [50, 50, 20]);
});

t("statusDoLote: lote aceito com failed_items não vazio é recusa parcial e para o envio", () => {
  assert.strictEqual(R.statusDoLote({ ok: true, dados: { failed_items: [] } }), "ok");
  assert.strictEqual(R.statusDoLote({ ok: true, dados: {} }), "ok");
  assert.strictEqual(R.statusDoLote({ ok: true, dados: { failed_items: [{ item_id: 1, err_msg: "x" }] } }), "recusados");
  assert.strictEqual(R.statusDoLote({ ok: false, erro: "x" }), "erro");
  assert.strictEqual(R.statusDoLote(null), "erro");
});

// ---------- Contrato do backend (RECORRENCIA-CONTRATO.md §1–§5) ----------
t("desconto máximo dos critérios: acima dele a variação fica fora como desconto_acima (preço nunca muda)", () => {
  assert.strictEqual(R.descontoMaximoDosCriterios({ criteria: [{ max_discount: 90 }, { max_discount: 60 }, { max_discount: 0 }] }), 0.6);
  assert.strictEqual(R.descontoMaximoDosCriterios({ criteria: [{ min_discount: 5 }] }), null);
  const base = R.normalizarBase(RESP_ITENS);
  // Panela: 1 - 189.9/259.9 ≈ 26,9%; Tábua: 1 - 44.9/59.9 ≈ 25,0%
  const sim = R.simular(base, { regra: { modo: "pct", valor: "50" }, excecoes: {} }, { descontoMaximo: 0.26 });
  const panela = sim.anuncios[0].variacoes;
  assert.deepStrictEqual(panela.map((v) => v.codigo), ["desconto_acima", "desconto_acima", "saldo0"]);
  assert.strictEqual(sim.anuncios[1].variacoes[0].codigo, "ok");
  assert.strictEqual(panela[0].precoPromo, 189.9);
});

t("payloadConfig: body do PUT no formato do contrato, sem 'ativa', valores inteiros", () => {
  const r = R.payloadConfig({
    baseId: 802063533822541,
    regra: { modo: "fixo", valor: "40" },
    excecoes: { 102: { modo: "excluir" }, 103: { modo: "pct", valor: "30" } },
  });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.body, {
    baseFlashSaleId: "802063533822541",
    regra: { modo: "fixo", valor: 40 },
    excecoes: { 102: { modo: "excluir" }, 103: { modo: "pct", valor: 30 } },
  });
  assert.ok(!("ativa" in r.body));
});

t("payloadConfig: recusa sem base, regra inválida ou exceção inválida (nada vai ao servidor)", () => {
  assert.match(R.payloadConfig({ baseId: null, regra: { modo: "pct", valor: "50" }, excecoes: {} }).erro, /oferta-base/);
  assert.match(R.payloadConfig({ baseId: 1, regra: { modo: "pct", valor: "0" }, excecoes: {} }).erro, /inteiro de 1 a 100/);
  const e = R.payloadConfig({ baseId: 1, regra: { modo: "pct", valor: "50" }, excecoes: { 7: { modo: "fixo", valor: "x" } } });
  assert.strictEqual(e.ok, false);
  assert.match(e.erro, /item 7/);
});

t("payloadPrevia: mesmo corpo da configuração + dias", () => {
  const r = R.payloadPrevia({ baseId: 5, regra: { modo: "pct", valor: "50" }, excecoes: {} }, 7);
  assert.deepStrictEqual(r.body, { baseFlashSaleId: "5", regra: { modo: "pct", valor: 50 }, excecoes: {}, dias: 7 });
});

t("configDoServidor: hidrata o rascunho a partir do GET (valores como texto dos campos)", () => {
  assert.strictEqual(R.configDoServidor(null), null);
  const c = R.configDoServidor({
    id: 12, ativa: true,
    regra: { modo: "fixo", valor: 10 },
    excecoes: { 3744624265: { modo: "excluir" }, 3744623870: { modo: "pct", valor: 25 } },
    base: { flashSaleId: "802063533822541", snapshotVersao: 3 },
  });
  assert.strictEqual(c.baseId, 802063533822541);
  assert.deepStrictEqual(c.regra, { modo: "fixo", valor: "10" });
  assert.deepStrictEqual(c.rascunhos, { pct: "50", fixo: "10" });
  assert.deepStrictEqual(c.excecoes, { 3744624265: { modo: "excluir" }, 3744623870: { modo: "pct", valor: "25" } });
});

t("diasDoServidor: converte os dias da prévia (data local, oferta existente, status do servidor)", () => {
  const d = R.diasDoServidor([
    { data: "2026-12-09", indice: 1, status: "agendado", timeslotId: "11", ofertaExistente: { flashSaleId: "555", status: 1, origem: "recorrencia", startTime: 10, endTime: 20 } },
    { data: "2026-12-10", indice: 2, status: "sem_periodo", timeslotId: null, ofertaExistente: null },
  ]);
  assert.strictEqual(d.length, 2);
  assert.strictEqual(d[0].off, 1);
  assert.strictEqual(d[0].status, "agendado");
  assert.strictEqual(d[0].data.getFullYear(), 2026);
  assert.strictEqual(d[0].data.getMonth(), 11);
  assert.strictEqual(d[0].data.getDate(), 9);
  assert.deepStrictEqual(d[0].oferta, { flash_sale_id: "555", start_time: 10, end_time: 20, origem: "recorrencia" });
  assert.strictEqual(d[0].timeslotId, "11");
  assert.strictEqual(d[1].oferta, null);
});

if (falhas) { console.error("\n" + falhas + " teste(s) falharam"); process.exit(1); }
console.log("\nshopee-flash-sale-recorrencia: todos os testes passaram");
