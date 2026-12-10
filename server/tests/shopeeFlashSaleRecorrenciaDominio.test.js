// Recorrência Shopee — núcleo puro (sem banco, sem rede).
// Prova as regras aprovadas do protótipo V1: % por saldo com floor, fixo por
// variação, exceções, limite de 20 anúncios, desconto nunca aumentado,
// janela integral 00:00–23:59 no fuso America/Sao_Paulo e plano de dias
// (ocupado, pausado, hoje livre, sem período).
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  MAX_ANUNCIOS,
  TZ_PADRAO,
  normalizarBase,
  fingerprintDaBase,
  validarRegra,
  validarExcecoes,
  regraDoAnuncio,
  descontosDosCriterios,
  simular,
  itensParaExecucao,
  janelaIntegral,
  janelaDoDia,
  inicioDoDiaLocalMs,
  diaLocal,
  planejarDias,
  selecionarDiaVigencia,
} = require("../services/shopee/shopeeFlashSaleRecorrenciaDominio");

const TZ = "America/Sao_Paulo";

function baseExemplo() {
  return {
    item_info: [
      { item_id: 101, item_name: "Anúncio A", status: 1, purchase_limit: 0 },
      { item_id: 202, item_name: "Anúncio B sem variação", status: 1, purchase_limit: 2, item_status: 1, original_price: 100, input_promotion_price: 50, stock: 8 },
    ],
    models: [
      { item_id: 101, model_id: 1001, model_name: "Azul", status: 1, original_price: 100, input_promotion_price: 50, stock: 9, campaign_stock: 20, purchase_limit: 0 },
      { item_id: 101, model_id: 1002, model_name: "Verde", status: 1, original_price: 80, input_promotion_price: 40, stock: 5, campaign_stock: 5, purchase_limit: 0 },
      { item_id: 101, model_id: 1003, model_name: "Sem saldo", status: 1, original_price: 70, input_promotion_price: 35, stock: 0, campaign_stock: 0, purchase_limit: 0 },
    ],
  };
}

function seg(iso) {
  return Math.floor(new Date(iso).getTime() / 1000);
}

test("normalizarBase agrupa modelos por anúncio e trata anúncio sem variação", () => {
  const base = normalizarBase(baseExemplo());
  assert.equal(base.anuncios.length, 2);
  assert.equal(base.anuncios[0].itemId, 101);
  assert.equal(base.anuncios[0].variacoes.length, 3);
  assert.equal(base.anuncios[0].variacoes[0].modelId, 1001);
  assert.equal(base.anuncios[0].variacoes[0].precoPromo, 50);
  assert.equal(base.anuncios[1].comVariacao, false);
  assert.equal(base.anuncios[1].variacoes[0].modelId, 0);
  assert.equal(base.anuncios[1].variacoes[0].saldo, 8);
});

test("fingerprint ignora saldo/nome e muda com preço ou limite", () => {
  const a = normalizarBase(baseExemplo());
  const b = normalizarBase(baseExemplo());
  b.anuncios[0].variacoes[0].saldo = 1;
  b.anuncios[0].variacoes[0].nome = "Outro nome";
  assert.equal(fingerprintDaBase(a), fingerprintDaBase(b));

  const c = normalizarBase(baseExemplo());
  c.anuncios[0].variacoes[0].precoPromo = 49.9;
  assert.notEqual(fingerprintDaBase(a), fingerprintDaBase(c));

  const d = normalizarBase(baseExemplo());
  d.anuncios[1].limite = 5;
  assert.notEqual(fingerprintDaBase(a), fingerprintDaBase(d));
});

test("validarRegra aceita pct 1..100 e fixo 1..9999, recusa o resto", () => {
  assert.deepEqual(validarRegra({ modo: "pct", valor: 50 }), { ok: true, valor: 50 });
  assert.deepEqual(validarRegra({ modo: "fixo", valor: 1 }), { ok: true, valor: 1 });
  assert.deepEqual(validarRegra({ modo: "fixo", valor: 9999 }), { ok: true, valor: 9999 });
  for (const r of [
    { modo: "pct", valor: 0 }, { modo: "pct", valor: 101 }, { modo: "pct", valor: 10.5 },
    { modo: "fixo", valor: 0 }, { modo: "fixo", valor: 10000 }, { modo: "x", valor: 1 },
    { modo: "pct", valor: "10" }, null,
  ]) {
    assert.equal(validarRegra(r).ok, false, JSON.stringify(r));
  }
});

test("validarExcecoes recusa item fora da base e modo/valor inválidos", () => {
  const ids = new Set([101, 202]);
  assert.equal(validarExcecoes({ 101: { modo: "excluir" } }, ids).ok, true);
  assert.equal(validarExcecoes({ 101: { modo: "pct", valor: 10 } }, ids).ok, true);
  assert.equal(validarExcecoes({ 999: { modo: "excluir" } }, ids).ok, false);
  assert.equal(validarExcecoes({ 101: { modo: "pct", valor: 0 } }, ids).ok, false);
  assert.equal(validarExcecoes({ 101: { modo: "outro" } }, ids).ok, false);
});

test("pct usa saldo da variação com floor; saldo 0 e floor 0 não entram", () => {
  const base = normalizarBase(baseExemplo());
  const sim = simular(base, { regra: { modo: "pct", valor: 50 } });
  const a = sim.anuncios.find((x) => x.itemId === 101);
  const azul = a.variacoes.find((x) => x.modelId === 1001);
  const verde = a.variacoes.find((x) => x.modelId === 1002);
  const semSaldo = a.variacoes.find((x) => x.modelId === 1003);
  assert.equal(azul.codigo, "ok");
  assert.equal(azul.qtd, 4); // floor(9 * 0.5)
  assert.equal(verde.qtd, 2); // floor(5 * 0.5)
  assert.equal(semSaldo.codigo, "saldo0");
  assert.equal(semSaldo.qtd, 0);
  assert.equal(a.qtd, 6);
  assert.equal(a.variacoesOk, 2);

  const umaUnidade = normalizarBase({
    item_info: [{ item_id: 1, item_name: "x", status: 1, purchase_limit: 0 }],
    models: [{ item_id: 1, model_id: 2, status: 1, original_price: 10, input_promotion_price: 5, stock: 1 }],
  });
  const s2 = simular(umaUnidade, { regra: { modo: "pct", valor: 50 } });
  assert.equal(s2.anuncios[0].variacoes[0].codigo, "arred0");
  assert.equal(s2.variacoesOk, 0);
});

test("fixo vale por variação (nunca distribui); saldo menor entra com todo o saldo", () => {
  const base = normalizarBase(baseExemplo());
  const sim0 = simular(base, { regra: { modo: "fixo", valor: 4 } });
  const a0 = sim0.anuncios.find((x) => x.itemId === 101);
  assert.equal(a0.variacoes.find((x) => x.modelId === 1001).qtd, 4);
  assert.equal(a0.variacoes.find((x) => x.modelId === 1002).qtd, 4);
  assert.equal(a0.qtd, 8);

  const sim = simular(base, { regra: { modo: "fixo", valor: 6 } });
  const a = sim.anuncios.find((x) => x.itemId === 101);
  assert.equal(a.variacoes.find((x) => x.modelId === 1001).qtd, 6);
  assert.equal(a.variacoes.find((x) => x.modelId === 1002).qtd, 5); // saldo 5 < 6 → todo o saldo
  assert.equal(a.variacoes.find((x) => x.modelId === 1002).codigo, "ok");
  assert.equal(a.qtd, 11);

  const sim2 = simular(base, { regra: { modo: "fixo", valor: 21 } });
  const a2 = sim2.anuncios.find((x) => x.itemId === 101);
  assert.equal(a2.variacoesOk, 2);
  assert.equal(a2.qtd, 14); // 9 + 5, sem passar do saldo
  assert.equal(a2.variacoes.find((x) => x.modelId === 1003).codigo, "saldo0");
});

test("exceções por anúncio sobrepõem a regra geral ou excluem", () => {
  const base = normalizarBase(baseExemplo());
  const config = {
    regra: { modo: "pct", valor: 50 },
    excecoes: {
      101: { modo: "fixo", valor: 3 },
      202: { modo: "excluir" },
    },
  };
  const sim = simular(base, config);
  const a = sim.anuncios.find((x) => x.itemId === 101);
  assert.equal(a.regra.modo, "fixo");
  assert.equal(a.regra.herdada, false);
  assert.equal(a.qtd, 6); // 3 em Azul + 3 em Verde
  const b = sim.anuncios.find((x) => x.itemId === 202);
  assert.equal(b.regra.modo, "excluir");
  assert.equal(b.ok, false);
});

test("desconto abaixo do mínimo vira revalidar e acima do máximo é excluído; preço nunca muda", () => {
  const base = normalizarBase(baseExemplo());
  const crit = descontosDosCriterios({
    criteria: [
      { criteria_id: 1, min_discount: 40, max_discount: 100 },
      { criteria_id: 2, min_discount: 60, max_discount: 70 },
    ],
  });
  assert.equal(crit.minimo, 0.4);
  assert.equal(crit.maximo, 0.7);

  const sim = simular(base, { regra: { modo: "pct", valor: 50 } }, { descontoMinimo: 0.6, descontoMaximo: 0.7 });
  const azul = sim.anuncios[0].variacoes.find((x) => x.modelId === 1001);
  // 50% < mínimo 60%: fica fora para revalidar (nunca aumenta o desconto).
  assert.equal(azul.codigo, "revalidar");
  assert.equal(azul.qtd, 0);
  assert.equal(azul.precoPromo, 50);

  const acima = simular(
    normalizarBase({ item_info: [{ item_id: 9, item_name: "x", status: 1, purchase_limit: 0 }], models: [{ item_id: 9, model_id: 90, status: 1, original_price: 100, input_promotion_price: 10, stock: 10 }] }),
    { regra: { modo: "pct", valor: 50 } },
    { descontoMinimo: 0.1, descontoMaximo: 0.5 }
  );
  assert.equal(acima.anuncios[0].variacoes[0].codigo, "desconto_acima");
});

test("base acima de 20 anúncios bloqueia e não gera itens", () => {
  const itens = [];
  const models = [];
  for (let i = 1; i <= MAX_ANUNCIOS + 1; i++) {
    itens.push({ item_id: i, item_name: `item ${i}`, status: 1, purchase_limit: 0 });
    models.push({ item_id: i, model_id: i * 10, status: 1, original_price: 10, input_promotion_price: 5, stock: 10 });
  }
  const sim = simular(normalizarBase({ item_info: itens, models }), { regra: { modo: "pct", valor: 50 } });
  assert.equal(sim.bloqueio, "acima_de_20");
  assert.equal(itensParaExecucao(sim), null);
});

test("itensParaExecucao monta payload exato (com e sem variação) e nunca acima do saldo", () => {
  const base = normalizarBase(baseExemplo());
  const sim = simular(base, {
    regra: { modo: "pct", valor: 50 },
    excecoes: { 202: { modo: "fixo", valor: 3 } },
  });
  const items = itensParaExecucao(sim);
  assert.ok(Array.isArray(items));
  const a = items.find((x) => x.item_id === 101);
  assert.deepEqual(a, {
    item_id: 101,
    purchase_limit: 0,
    models: [
      { model_id: 1001, input_promo_price: 50, stock: 4 },
      { model_id: 1002, input_promo_price: 40, stock: 2 },
    ],
  });
  const b = items.find((x) => x.item_id === 202);
  assert.deepEqual(b, { item_id: 202, purchase_limit: 2, item_input_promo_price: 50, item_stock: 3 });
  for (const item of items) {
    if (item.models) for (const m of item.models) assert.ok(m.stock >= 1 && m.stock <= 9);
    if (!item.models) assert.ok(item.item_stock >= 1 && item.item_stock <= 8);
  }
});

test("janelaIntegral exige 00:00–23:59 no fuso America/Sao_Paulo", () => {
  const cheia = { start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") };
  assert.equal(janelaIntegral(cheia, TZ), true);
  const parcial = { start_time: seg("2026-12-09T15:00:00Z"), end_time: seg("2026-12-09T18:00:00Z") };
  assert.equal(janelaIntegral(parcial, TZ), false);
  const terminaCedo = { start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T01:00:00Z") };
  assert.equal(janelaIntegral(terminaCedo, TZ), false);
  const slot = janelaDoDia("2026-12-09", TZ);
  assert.equal(slot.inicio, seg("2026-12-09T03:00:00Z"));
  assert.equal(slot.fim, seg("2026-12-10T02:59:59Z"));
});

test("diaLocal/inicioDoDiaLocalMs respeitam o fuso mesmo em instante UTC de outro dia", () => {
  const instante = Date.parse("2026-12-09T02:30:00Z"); // 2026-12-08 23:30 BRT
  assert.equal(diaLocal(instante, TZ), "2026-12-08");
  assert.equal(inicioDoDiaLocalMs(instante, TZ), Date.parse("2026-12-08T03:00:00Z"));
  assert.equal(TZ_PADRAO, "America/Sao_Paulo");
});

test("planejarDias: hoje livre, ocupado, sem período, pausado, próxima e agendado", () => {
  const agora = Date.parse("2026-12-08T11:00:00Z"); // 08:00 BRT
  const slots = [
    { timeslot_id: 1, start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") },
    { timeslot_id: 2, start_time: seg("2026-12-10T03:00:00Z"), end_time: seg("2026-12-11T02:59:59Z") },
    { timeslot_id: 3, start_time: seg("2026-12-11T15:00:00Z"), end_time: seg("2026-12-11T18:00:00Z") },
    { timeslot_id: 4, start_time: seg("2026-12-12T03:00:00Z"), end_time: seg("2026-12-13T02:59:59Z") },
  ];
  const ofertas = [
    { flash_sale_id: 900, status: 1, start_time: seg("2026-12-10T15:00:00Z"), end_time: seg("2026-12-10T18:00:00Z") },
  ];
  const plano = planejarDias({
    agoraMs: agora, dias: 5, timeZone: TZ, horarios: slots, ofertas,
    execucoes: [], ativa: true, temBase: true, temItens: true,
  });
  assert.equal(plano[0].status, "hoje_livre");
  assert.equal(plano[1].status, "proxima"); // 12/09 livre e integral
  assert.equal(plano[1].timeslotId, "1");
  assert.equal(plano[2].status, "ocupado"); // 12/10 oferta manual
  assert.equal(plano[2].ofertaExistente.flashSaleId, "900");
  assert.equal(plano[2].ofertaExistente.origem, "manual");
  assert.equal(plano[3].status, "sem_periodo"); // 12/11 apenas parcial
  assert.equal(plano[4].status, "planejado"); // 12/12 integral e livre

  const pausado = planejarDias({
    agoraMs: agora, dias: 3, timeZone: TZ, horarios: slots, ofertas,
    execucoes: [], ativa: false, temBase: true, temItens: true,
  });
  assert.equal(pausado[1].status, "pausado");
  assert.equal(pausado[2].status, "ocupado"); // ocupado tem precedência sobre pausado
});

test("planejarDias: cobertura integral ativa confirma; desabilitada só reserva o dia", () => {
  const agora = Date.parse("2026-12-08T11:00:00Z");
  const slots = [
    { timeslot_id: 1, start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") },
    { timeslot_id: 2, start_time: seg("2026-12-10T03:00:00Z"), end_time: seg("2026-12-11T02:59:59Z") },
  ];
  const integral = { flash_sale_id: 900, status: 1, start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") };
  const ativa = planejarDias({
    agoraMs: agora, dias: 3, timeZone: TZ, horarios: slots, ofertas: [integral],
    execucoes: [], ativa: true, temBase: true, temItens: true,
  });
  assert.equal(ativa[1].status, "agendado");
  assert.equal(ativa[1].confirmadaAoVivo, true);
  assert.equal(ativa[1].ofertaExistente.origem, "manual");
  assert.equal(ativa[2].status, "planejado", "cobertura confirmada é teto para a diária");

  const desabilitada = planejarDias({
    agoraMs: agora, dias: 3, timeZone: TZ, horarios: slots,
    ofertas: [{ ...integral, status: 2 }],
    execucoes: [], ativa: true, temBase: true, temItens: true,
  });
  assert.equal(desabilitada[1].status, "ocupado");
  assert.equal(desabilitada[1].confirmadaAoVivo, false);
  assert.equal(desabilitada[1].motivoCodigo, "OFERTA_NAO_ATIVA");
});

test("planejarDias: execução da recorrência vira agendado e o dia seguinte é a próxima", () => {
  const agora = Date.parse("2026-12-08T11:00:00Z");
  const slots = [
    { timeslot_id: 1, start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") },
    { timeslot_id: 2, start_time: seg("2026-12-10T03:00:00Z"), end_time: seg("2026-12-11T02:59:59Z") },
  ];
  const plano = planejarDias({
    agoraMs: agora, dias: 3, timeZone: TZ, horarios: slots, ofertas: [],
    execucoes: [{ dia: "2026-12-09", status: "criada", flash_sale_id: 777, flashSaleId: "777" }],
    ativa: true, temBase: true, temItens: true,
  });
  assert.equal(plano[1].status, "agendado");
  assert.equal(plano[1].ofertaExistente.origem, "recorrencia");
  assert.equal(plano[1].confirmadaAoVivo, false, "histórico nunca confirma");
  assert.equal(plano[1].motivoCodigo, "NAO_CONFIRMADA_AO_VIVO");
  assert.equal(plano[2].status, "planejado", "guarda histórica não autoriza pré-agendar depois");

  const pulado = planejarDias({
    agoraMs: agora, dias: 3, timeZone: TZ, horarios: slots, ofertas: [],
    execucoes: [{ dia: "2026-12-09", status: "pulada", erro_codigo: "DIA_OCUPADO", erroCodigo: "DIA_OCUPADO" }],
    ativa: true, temBase: true, temItens: true,
  });
  assert.equal(pulado[1].status, "pulada");
  assert.equal(pulado[1].motivoCodigo, "DIA_OCUPADO");
  assert.equal(pulado[2].status, "proxima");
});

test("selecionarDiaVigencia suspende quando D+1 some da listagem, mesmo com D+2 livre", () => {
  const agora = Date.parse("2026-12-08T11:00:00Z");
  const slots = [
    { timeslot_id: 2, start_time: seg("2026-12-10T03:00:00Z"), end_time: seg("2026-12-11T02:59:59Z") },
  ];
  const sel = selecionarDiaVigencia({
    agoraMs: agora, dias: 4, timeZone: TZ, horarios: slots, ofertas: [], execucoes: [],
  });
  assert.equal(sel.alvo, null);
  assert.equal(sel.suspenso, true);
  assert.equal(sel.motivo, "LEITURA_INCOMPLETA");
  assert.equal(sel.diaSuspenso, "2026-12-09");
});

test("selecionarDiaVigencia só aceita cobertura ativa/integral como teto confirmado", () => {
  const agora = Date.parse("2026-12-08T11:00:00Z");
  const slots = [
    { timeslot_id: 1, start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") },
    { timeslot_id: 2, start_time: seg("2026-12-10T03:00:00Z"), end_time: seg("2026-12-11T02:59:59Z") },
  ];
  const integralDesabilitada = {
    flash_sale_id: 900, status: 2,
    start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z"),
  };
  const sel = selecionarDiaVigencia({
    agoraMs: agora, dias: 4, timeZone: TZ, horarios: slots,
    ofertas: [integralDesabilitada], execucoes: [],
  });
  assert.equal(sel.alvo && sel.alvo.data, "2026-12-10", "dia reservado pela desabilitada é pulado");
  assert.equal(sel.teto, null);
  assert.equal(sel.tetoConfirmado, false);
  assert.deepEqual(sel.pulados[0], { dia: "2026-12-09", motivo: "DIA_OCUPADO" });
});

test("planejarDias acha integral ativa mesmo depois de uma parcial na lista", () => {
  const agora = Date.parse("2026-12-08T11:00:00Z");
  const slots = [
    { timeslot_id: 1, start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") },
  ];
  const parcial = { flash_sale_id: 800, status: 1, start_time: seg("2026-12-09T15:00:00Z"), end_time: seg("2026-12-09T18:00:00Z") };
  const integral = { flash_sale_id: 900, status: 1, start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") };
  const plano = planejarDias({
    agoraMs: agora, dias: 2, timeZone: TZ, horarios: slots,
    ofertas: [parcial, integral], execucoes: [], ativa: true, temBase: true, temItens: true,
  });
  assert.equal(plano[1].status, "agendado");
  assert.equal(plano[1].confirmadaAoVivo, true);
  assert.equal(plano[1].ofertaExistente.flashSaleId, "900");
});

test("planejarDias: horários ausentes viram pendente/LEITURA_INCOMPLETA, nunca sem_periodo", () => {
  const agora = Date.parse("2026-12-08T11:00:00Z");
  const vazio = planejarDias({
    agoraMs: agora, dias: 3, timeZone: TZ, horarios: [], ofertas: [],
    execucoes: [], ativa: true, temBase: true, temItens: true,
  });
  assert.equal(vazio[1].status, "pendente");
  assert.equal(vazio[1].motivoCodigo, "LEITURA_INCOMPLETA");
  assert.equal(vazio[1].confirmadaAoVivo, false);
  assert.equal(vazio[2].status, "pendente");

  const integral = {
    flash_sale_id: 900, status: 1,
    start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z"),
  };
  const coberto = planejarDias({
    agoraMs: agora, dias: 2, timeZone: TZ, horarios: [], ofertas: [integral],
    execucoes: [], ativa: true, temBase: true, temItens: true,
  });
  assert.equal(coberto[1].status, "agendado");
  assert.equal(coberto[1].confirmadaAoVivo, true, "cobertura upstream visível continua confirmável sem slots");
});

test("domínio/prévia tratam excluida como terminal que não cobre o dia", () => {
  const agora = Date.parse("2026-12-08T11:00:00Z");
  const slots = [
    { timeslot_id: 1, start_time: seg("2026-12-09T03:00:00Z"), end_time: seg("2026-12-10T02:59:59Z") },
  ];
  const plano = planejarDias({
    agoraMs: agora, dias: 2, timeZone: TZ, horarios: slots, ofertas: [],
    execucoes: [
      { id: 1, dia: "2026-12-09", status: "criada", flashSaleId: "535257984221257", flash_sale_id: 535257984221257 },
      { id: 2, dia: "2026-12-09", status: "excluida", flashSaleId: "535257984221257", flash_sale_id: 535257984221257 },
    ],
    ativa: true, temBase: true, temItens: true,
  });
  assert.equal(plano[1].status, "proxima");
  assert.equal(plano[1].confirmadaAoVivo, false);

  const sel = selecionarDiaVigencia({
    agoraMs: agora, dias: 2, timeZone: TZ, horarios: slots, ofertas: [],
    execucoes: [{ id: 2, dia: "2026-12-09", status: "excluida", flash_sale_id: 535257984221257 }],
  });
  assert.equal(sel.alvo && sel.alvo.data, "2026-12-09");
  assert.equal(sel.teto, null);
});
