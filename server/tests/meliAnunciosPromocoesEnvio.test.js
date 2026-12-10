// server/tests/meliAnunciosPromocoesEnvio.test.js
//
// "Enviar para promoção" (meliPromocoesEnvioService) — cópia do fluxo do Lucratto 360.
//
// Regras protegidas por este teste:
//  1. preço de vitrine terminado em ,90, nunca abaixo do necessário;
//  2. validação do corpo: só DEAL/SELLER_CAMPAIGN, margem 0–80%, MLBs;
//  3. prévia = um passo do core.proximoPrecoAlvo com comissão%/frete de hoje,
//     margem pelo core (computeMargin), faixa do ML (mínimo sobe, máximo =
//     DESCONTO_PEQUENO, igual/acima de hoje = NAO_CHEGA), sem custo = SEM_CUSTO;
//  4. preço cotado: a conta converge para o MENOR preço que fecha a meta com a
//     comissão e o frete daquele preço; abaixo do frete grátis pode descer;
//     cotação que falha = COTACAO_INDISPONIVEL (nunca estima);
//  5. prévia HTTP: só os anúncios da promoção entram, os outros viram contagem;
//     mudar a margem não relê o ML (cache);
//  6. job de preparo: um por cliente, progresso, prontos primeiro, motivos;
//     outro cliente não lê o envio;
//  7. envio: só os prontos (senão 400 e nada é escrito), um por vez, falha de um
//     não para os outros, log por escrita, "tentar de novo" só com as falhas;
//  8. rotas registradas antes de "/:itemId".

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";

const assert = require("assert");
const svc = require("../services/meliAnuncios/meliPromocoesEnvioService");
const { computeMargin } = require("../services/motorMargem/core/marginEngine");

let checks = 0;
function ok(msg) { checks += 1; console.log(`  ✓ ${msg}`); }

// ─── Fixtures ────────────────────────────────────────────────────────────────

const PROMO = { id: "C-DEZ", tipo: "SELLER_CAMPAIGN" };
const PROMOS_CONTA = [
  { id: "C-DEZ", type: "SELLER_CAMPAIGN", name: "Campanha Dezembro", status: "started", start_date: "2026-12-01T03:00:00Z", finish_date: "2027-01-01T02:59:00Z" },
  { id: "P-SMART", type: "SMART", name: "Smart", status: "started" },
];
// Faixa de cada anúncio na promoção (como o ML devolve em /promotions/{id}/items).
const ITENS_PROMO = [
  { id: "MLB1", status: "candidate", original_price: 200, min_discounted_price: 100, max_discounted_price: 190 },
  { id: "MLB2", status: "candidate", original_price: 200, min_discounted_price: 100, max_discounted_price: 190 }, // sem custo
  { id: "MLB3", status: "started", price: 180, original_price: 200, min_discounted_price: 100, max_discounted_price: 190 }, // já participa
  { id: "MLB4", status: "candidate", original_price: 60, min_discounted_price: 30, max_discounted_price: 57 }, // não chega
];
const ANUNCIOS = {
  MLB1: { item_id: "MLB1", titulo: "Garrafa térmica", thumbnail: null, status: "active", listing_type_id: "gold_special", category_id: "MLB1", logistic_type: "fulfillment", ml_user_id: "99" },
  MLB2: { item_id: "MLB2", titulo: "Copo sem custo", thumbnail: null, status: "active", listing_type_id: "gold_special", category_id: "MLB1", logistic_type: "fulfillment", ml_user_id: "99" },
  MLB3: { item_id: "MLB3", titulo: "Abridor", thumbnail: null, status: "active", listing_type_id: "gold_special", category_id: "MLB1", logistic_type: "fulfillment", ml_user_id: "99" },
  MLB4: { item_id: "MLB4", titulo: "Bolsa cara", thumbnail: null, status: "active", listing_type_id: "gold_special", category_id: "MLB1", logistic_type: "fulfillment", ml_user_id: "99" },
  MLB5: { item_id: "MLB5", titulo: "Fora da promo", thumbnail: null, status: "active", listing_type_id: "gold_special", category_id: "MLB1", logistic_type: "fulfillment", ml_user_id: "99" },
  MLB6: { item_id: "MLB6", titulo: "De outra conta", thumbnail: null, status: "active", listing_type_id: "gold_special", category_id: "MLB1", logistic_type: "fulfillment", ml_user_id: "77" },
};
// Insumos do Motor: preço 200, comissão 12% (24), frete 20, custo 80, imposto 10%, taxa fixa 2.
const MOTOR = {
  MLB1: { precoHoje: 200, custo: 80, aliquota: 0.1, taxaFixa: 2, comissao: 24, frete: 20, margemHojePct: 27 },
  MLB2: { precoHoje: 200, custo: null, aliquota: 0.1, taxaFixa: 2, comissao: 24, frete: 20, margemHojePct: null },
  MLB3: { precoHoje: 180, custo: 80, aliquota: 0.1, taxaFixa: 2, comissao: 21.6, frete: 20, margemHojePct: 20 },
  MLB4: { precoHoje: 60, custo: 50, aliquota: 0.1, taxaFixa: 2, comissao: 7.2, frete: 0, margemHojePct: -5 },
};

// Comissão 12% (+ 6,25 abaixo de R$ 79); frete 20 a partir de R$ 79, 0 abaixo.
function cotacaoFalsa(preco) {
  const comissao = Math.round((preco * 0.12 + (preco < 79 ? 6.25 : 0)) * 100) / 100;
  return { comissaoValor: comissao, fretePrevisto: preco >= 79 ? 20 : 0 };
}

function criarDeps(extra = {}) {
  const chamadas = { ml: [], motor: [], escritas: [], logs: [], agendados: [], cotacoes: [] };
  const deps = {
    sleep: async () => {},
    logger: { error: () => {} },
    now: () => new Date("2026-12-10T15:00:00Z"),
    store: svc.criarStoreMemoria(),
    cachePrevia: new Map(),
    novoId: (() => { let n = 0; return () => `envio-${++n}`; })(),
    agendar: (fn) => { chamadas.agendados.push(fn); },
    paginarSellerPromotions: async (_d, { caminho }) => {
      chamadas.ml.push(caminho);
      if (caminho.startsWith("/seller-promotions/users/")) return { ok: true, status: 200, resultados: PROMOS_CONTA };
      if (caminho.startsWith("/seller-promotions/promotions/C-DEZ/items")) return { ok: true, status: 200, resultados: ITENS_PROMO };
      return { ok: false, status: 404, resultados: [] };
    },
    carregarAnuncios: async (_clienteId, ids) => new Map(ids.filter((id) => ANUNCIOS[id]).map((id) => [id, ANUNCIOS[id]])),
    criarCarregadorMotor: () => async (ids) => {
      chamadas.motor.push(ids.slice());
      return new Map(ids.filter((id) => MOTOR[id]).map((id) => [id, MOTOR[id]]));
    },
    buscarComissaoEFrete: async (p) => { chamadas.cotacoes.push(p.precoEfetivo); return cotacaoFalsa(p.precoEfetivo); },
    mlFetch: async () => ({ ok: true, status: 200, data: {} }),
    aplicarPromocao: async (a) => {
      chamadas.escritas.push(a);
      if (extra.falhar && extra.falhar.has(a.itemId)) return { ok: false, codigo: "PROMOCAO_NAO_ENCONTRADA", motivo: "Esta promoção não está mais disponível." };
      return { ok: true, metodo: a.alterarParticipacao ? "PUT" : "POST", precoConfirmado: a.precoNovo };
    },
    registrarLog: async (l) => { chamadas.logs.push(l); },
  };
  return { deps, chamadas };
}

const CLIENTE = { id: 1, slug: "n97" };
const CONTEXTO = { mlUserId: "99", contaId: 42 };

async function rodarAgendados(chamadas) {
  while (chamadas.agendados.length) await chamadas.agendados.shift()();
}

function margemPct(preco, ins, comissao, frete) {
  const r = computeMargin({ price: preco, cost: ins.custo, taxRate: ins.aliquota, fixedFee: ins.taxaFixa, commission: comissao, freight: frete });
  return r.margin * 100;
}

(async () => {
  console.log("Enviar para promoção");

  // 1. ,90
  assert.strictEqual(svc.precoComFinal90(53.04), 53.9);
  assert.strictEqual(svc.precoComFinal90(52.9), 52.9);
  assert.strictEqual(svc.precoComFinal90(29.98), 30.9);
  assert.strictEqual(svc.precoComFinal90(110), 110.9);
  assert.strictEqual(svc.precoComFinal90(52.91), 53.9);
  ok("preço de vitrine termina em ,90 e nunca fica abaixo do necessário");

  // 2. validação
  assert.strictEqual(svc.lerPromocao({ id: "P-SMART", tipo: "SMART" }).codigo, "TIPO_SEM_PRECO");
  assert.strictEqual(svc.lerPromocao({ id: "", tipo: "DEAL" }).codigo, "PROMOCAO_INVALIDA");
  assert.deepStrictEqual(svc.lerPromocao({ id: "D1", tipo: "deal" }).promocao, { id: "D1", tipo: "DEAL" });
  assert.strictEqual(svc.lerMeta(81).ok, false);
  assert.strictEqual(svc.lerMeta(-1).ok, false);
  assert.strictEqual(svc.lerMeta("12,5").metaPct, 12.5);
  assert.strictEqual(svc.lerItemIds([]).ok, false);
  assert.strictEqual(svc.lerItemIds(["MLB1", "xpto"]).ok, false);
  assert.deepStrictEqual(svc.lerItemIds(["mlb1", "MLB1", "MLB2"]).itemIds, ["MLB1", "MLB2"]);
  assert.strictEqual(svc.lerItemIds(Array.from({ length: svc.MAX_ITENS + 1 }, (_, i) => `MLB${i}`)).ok, false);
  ok("corpo: só promoções de preço do vendedor, margem 0–80%, MLBs sem repetição");

  // 3. prévia pura
  {
    const np = { situacao: "candidato", precoCheio: 200, minimo: 100, maximo: 190 };
    const r = svc.estimarPrevia({ ins: MOTOR.MLB1, naPromocao: np, metaPct: 10 });
    // (80 + 2 + 20) / (1 − 0,10 − 0,12 − 0,10) = 150 → 150,90
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.preco, 150.9);
    const esperado = margemPct(150.9, MOTOR.MLB1, 0.12 * 150.9, 20);
    assert.ok(Math.abs(r.margemPct - esperado) < 0.01, `margem ${r.margemPct} ≠ ${esperado}`);
    assert.ok(r.margemPct >= 10);

    // mínimo do ML acima do preço: sobe para o mínimo
    assert.strictEqual(svc.estimarPrevia({ ins: MOTOR.MLB1, naPromocao: { ...np, minimo: 160 }, metaPct: 10 }).preco, 160);
    // máximo abaixo do preço: desconto pequeno
    assert.strictEqual(svc.estimarPrevia({ ins: MOTOR.MLB1, naPromocao: { ...np, maximo: 140 }, metaPct: 10 }).motivo, "DESCONTO_PEQUENO");
    // margem alta demais: preço ≥ hoje
    assert.strictEqual(svc.estimarPrevia({ ins: MOTOR.MLB1, naPromocao: np, metaPct: 40 }).motivo, "NAO_CHEGA");
    // meta inviável (imposto + comissão + meta ≥ 100%)
    assert.strictEqual(svc.estimarPrevia({ ins: MOTOR.MLB1, naPromocao: np, metaPct: 79 }).motivo, "NAO_CHEGA");
    // já participa: o limite é o cheio, não o preço de hoje
    const participa = svc.estimarPrevia({ ins: { ...MOTOR.MLB1, precoHoje: 140, comissao: 16.8 }, naPromocao: { ...np, situacao: "participa" }, metaPct: 10 });
    assert.strictEqual(participa.ok, true);
    assert.strictEqual(participa.preco, 150.9);
    assert.strictEqual(svc.estimarPrevia({ ins: MOTOR.MLB2, naPromocao: np, metaPct: 10 }).motivo, "SEM_CUSTO");
    assert.strictEqual(svc.estimarPrevia({ ins: { ...MOTOR.MLB1, comissao: null }, naPromocao: np, metaPct: 10 }).motivo, "COTACAO_INDISPONIVEL");
    // logística sem frete previsto: frete ausente vale 0 (declarado), não bloqueia
    assert.strictEqual(svc.estimarPrevia({ ins: { ...MOTOR.MLB1, frete: null }, naPromocao: np, metaPct: 10, freteAplicavel: false }).ok, true);
  }
  ok("prévia: preço alvo do core com comissão% e frete de hoje, faixa do ML e motivos");

  // 4. preço cotado
  {
    const rebate = require("../services/meliAnuncios/meliPromocoesRebateService");
    const cotar = async (preco) => {
      const c = cotacaoFalsa(preco);
      return { preco, comissao: c.comissaoValor, frete: c.fretePrevisto, frete_aplicavel: true, motivos: { comissao: null, frete: null } };
    };
    const r = await svc.precoParaMeta({ cotar, margemNoPreco: rebate.margemNoPreco, ins: MOTOR.MLB1, metaPct: 10, minimo: 100, inicial: 150.9 });
    assert.strictEqual(r.ok, true);
    assert.ok(r.margemPct >= 10, `margem ${r.margemPct}`);
    assert.strictEqual(String(r.preco.toFixed(2)).slice(-3), ".90");
    // um ,90 abaixo já não fecha
    const abaixo = r.preco - 1;
    const c = cotacaoFalsa(abaixo);
    assert.ok(margemPct(abaixo, MOTOR.MLB1, c.comissaoValor, c.fretePrevisto) < 10, "existe preço menor que fecha");

    // Barato: acima de 79 paga frete; abaixo de 79 não paga — a busca desce.
    const barato = { precoHoje: 120, custo: 30, aliquota: 0.1, taxaFixa: 0, comissao: 14.4, frete: 20 };
    const rb = await svc.precoParaMeta({ cotar, margemNoPreco: rebate.margemNoPreco, ins: barato, metaPct: 20, minimo: null, inicial: 88.9 });
    assert.strictEqual(rb.ok, true);
    assert.ok(rb.preco < 79, `deveria descer abaixo do frete grátis, ficou em ${rb.preco}`);

    const semCot = await svc.precoParaMeta({
      cotar: async (preco) => ({ preco, comissao: null, frete: null, frete_aplicavel: true, motivos: { comissao: "ml_rate_limit", frete: "ml_rate_limit" } }),
      margemNoPreco: rebate.margemNoPreco, ins: MOTOR.MLB1, metaPct: 10, minimo: null, inicial: 150.9,
    });
    assert.deepStrictEqual(semCot, { ok: false, motivo: "COTACAO_INDISPONIVEL", detalhe: "ml_rate_limit" });
  }
  ok("preço cotado: menor preço que fecha a meta, desce abaixo do frete grátis, sem cotação não estima");

  // 5. prévia HTTP
  {
    const { deps, chamadas } = criarDeps();
    const body = { promocao: PROMO, metaPct: 10, itemIds: ["MLB1", "MLB2", "MLB3", "MLB4", "MLB5", "MLB6", "MLB999"] };
    const r = await svc.previa({ cliente: CLIENTE, contexto: CONTEXTO, body }, deps);
    assert.strictEqual(r.ok, true, r.motivo);
    assert.strictEqual(r.promocao.nome, "Campanha Dezembro");
    assert.deepStrictEqual(r.anuncios.map((a) => a.itemId).sort(), ["MLB1", "MLB2", "MLB3", "MLB4"]);
    assert.strictEqual(r.foraDaPromocao, 3, "fora da promo, de outra conta e não sincronizado");
    const porId = Object.fromEntries(r.anuncios.map((a) => [a.itemId, a]));
    assert.strictEqual(porId.MLB1.previa.preco, 150.9);
    assert.strictEqual(porId.MLB1.situacao, "candidato");
    assert.strictEqual(porId.MLB2.previa.motivo, "SEM_CUSTO");
    assert.strictEqual(porId.MLB3.situacao, "participa");
    assert.strictEqual(porId.MLB3.precoNaPromocao, 180);
    assert.strictEqual(porId.MLB4.previa.motivo, "NAO_CHEGA");
    assert.deepStrictEqual(chamadas.motor[0].sort(), ["MLB1", "MLB2", "MLB3", "MLB4"], "o Motor só lê quem pode entrar");
    const leituras = chamadas.ml.length;

    const r2 = await svc.previa({ cliente: CLIENTE, contexto: CONTEXTO, body: { ...body, metaPct: 15 } }, deps);
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(chamadas.ml.length, leituras, "mudar a margem não relê o ML");
    assert.ok(r2.anuncios.find((a) => a.itemId === "MLB1").previa.preco > 150.9);

    const naoAchou = await svc.previa({ cliente: CLIENTE, contexto: CONTEXTO, body: { ...body, promocao: { id: "C-OUTRA", tipo: "DEAL" } } }, deps);
    assert.strictEqual(naoAchou.codigo, "PROMOCAO_NAO_ENCONTRADA");
    const invalida = await svc.previa({ cliente: CLIENTE, contexto: CONTEXTO, body: { ...body, metaPct: 90 } }, deps);
    assert.strictEqual(invalida.httpStatus, 400);
    assert.strictEqual(chamadas.escritas.length, 0);
  }
  ok("prévia: só os anúncios da promoção, o resto vira contagem; margem nova sem reler o ML");

  // 6. preparo
  const { deps, chamadas } = criarDeps({ falhar: new Set(["MLB3"]) });
  let envioId;
  {
    const body = { promocao: PROMO, metaPct: 10, itemIds: ["MLB1", "MLB2", "MLB3", "MLB4", "MLB5"] };
    const r = await svc.iniciarPreparo({ cliente: CLIENTE, contexto: CONTEXTO, body, user: { id: 12 } }, deps);
    assert.strictEqual(r.ok, true, r.motivo);
    envioId = r.envioId;

    const dup = await svc.iniciarPreparo({ cliente: CLIENTE, contexto: CONTEXTO, body, user: { id: 12 } }, deps);
    assert.strictEqual(dup.codigo, "ENVIO_EM_ANDAMENTO");
    assert.strictEqual(dup.envioId, envioId);

    const antes = await svc.lerEnvio({ envioId, cliente: CLIENTE, mlUserId: "99" }, deps);
    assert.strictEqual(antes.envio.status, "processando");
    assert.strictEqual(antes.envio.progresso.total, 5);

    await rodarAgendados(chamadas);
    const lido = await svc.lerEnvio({ envioId, cliente: CLIENTE, mlUserId: "99" }, deps);
    const e = lido.envio;
    assert.strictEqual(e.status, "concluido");
    assert.strictEqual(e.fase, "preparo");
    assert.strictEqual(e.progresso.processados, 5);
    const porId = Object.fromEntries(e.itens.map((i) => [i.itemId, i]));
    assert.strictEqual(porId.MLB1.status, "pronto");
    assert.ok(porId.MLB1.margemPct >= 10);
    assert.strictEqual(porId.MLB3.status, "pronto");
    assert.strictEqual(porId.MLB2.motivo, "SEM_CUSTO");
    assert.strictEqual(porId.MLB4.motivo, "NAO_CHEGA");
    assert.strictEqual(porId.MLB5.motivo, "FORA_DA_PROMOCAO");
    assert.deepStrictEqual(e.itens.slice(0, 2).map((i) => i.status), ["pronto", "pronto"], "prontos primeiro");
    assert.ok(chamadas.cotacoes.length > 0, "cotou no ML");
    assert.strictEqual(chamadas.escritas.length, 0, "o preparo nunca escreve");

    const outro = await svc.lerEnvio({ envioId, cliente: { id: 2, slug: "x" }, mlUserId: "99" }, deps);
    assert.strictEqual(outro.httpStatus, 404);
    const outraConta = await svc.lerEnvio({ envioId, cliente: CLIENTE, mlUserId: "55" }, deps);
    assert.strictEqual(outraConta.httpStatus, 404);
  }
  ok("preparo: um por cliente, progresso, preços cotados, prontos primeiro e motivos; outro cliente não lê");

  // 7. envio
  {
    const invalido = await svc.iniciarExecucao({ envioId, cliente: CLIENTE, mlUserId: "99", body: { itemIds: ["MLB1", "MLB2"] } }, deps);
    assert.strictEqual(invalido.httpStatus, 400);
    assert.strictEqual(invalido.codigo, "ITEM_NAO_PRONTO");
    assert.strictEqual(chamadas.agendados.length, 0);
    assert.strictEqual(chamadas.escritas.length, 0, "nada escrito quando a lista é inválida");

    const r = await svc.iniciarExecucao({ envioId, cliente: CLIENTE, mlUserId: "99", body: { itemIds: ["MLB1", "MLB3"] }, user: { id: 12, email: "a@b" }, ip: "1.1.1.1" }, deps);
    assert.strictEqual(r.ok, true, r.motivo);
    const meio = (await svc.lerEnvio({ envioId, cliente: CLIENTE, mlUserId: "99" }, deps)).envio;
    assert.strictEqual(meio.fase, "envio");
    assert.strictEqual(meio.status, "processando");
    assert.deepStrictEqual(meio.execucao.itens.map((x) => x.status), ["pendente", "pendente"]);
    await rodarAgendados(chamadas);

    const fim = (await svc.lerEnvio({ envioId, cliente: CLIENTE, mlUserId: "99" }, deps)).envio;
    assert.strictEqual(fim.status, "concluido");
    const ex = Object.fromEntries(fim.execucao.itens.map((x) => [x.itemId, x]));
    assert.strictEqual(ex.MLB1.status, "ok");
    assert.strictEqual(ex.MLB3.status, "falha");
    assert.match(ex.MLB3.motivo, /não está mais disponível/);
    const precoMlb1 = fim.itens.find((i) => i.itemId === "MLB1").preco;
    assert.strictEqual(ex.MLB1.precoConfirmado, precoMlb1);
    assert.deepStrictEqual(chamadas.escritas.map((w) => [w.itemId, w.promotionId, w.alterarParticipacao]), [["MLB1", "C-DEZ", false], ["MLB3", "C-DEZ", true]]);
    assert.strictEqual(chamadas.escritas[0].precoNovo, precoMlb1);
    assert.strictEqual(chamadas.logs.length, 2);
    assert.strictEqual(chamadas.logs[0].acao, "anuncios_meli.promocoes_envio.aplicar");
    assert.strictEqual(chamadas.logs[1].status, "erro");

    // Tentar de novo só as falhas: a execução nova traz só elas.
    const retry = await svc.iniciarExecucao({ envioId, cliente: CLIENTE, mlUserId: "99", body: { itemIds: ["MLB3"] } }, deps);
    assert.strictEqual(retry.ok, true);
    await rodarAgendados(chamadas);
    const depois = (await svc.lerEnvio({ envioId, cliente: CLIENTE, mlUserId: "99" }, deps)).envio;
    assert.deepStrictEqual(depois.execucao.itens.map((x) => x.itemId), ["MLB3"]);
    assert.strictEqual(chamadas.escritas.length, 3);
  }
  ok("envio: só prontos, um por vez, falha de um não para o lote, log por escrita, retry só das falhas");

  // 7b. job órfão vira erro e a execução pendente sai como interrompida
  {
    const { deps: d2, chamadas: c2 } = criarDeps();
    let agora = new Date("2026-12-10T15:00:00Z").getTime();
    d2.now = () => new Date(agora);
    const r = await svc.iniciarPreparo({ cliente: CLIENTE, contexto: CONTEXTO, body: { promocao: PROMO, metaPct: 10, itemIds: ["MLB1"] } }, d2);
    agora += svc.JOB_ORFAO_MS + 1000;
    const lido = await svc.lerEnvio({ envioId: r.envioId, cliente: CLIENTE, mlUserId: "99" }, d2);
    assert.strictEqual(lido.envio.status, "erro");
    assert.match(lido.envio.erro, /Interrompido/);
    assert.strictEqual(c2.escritas.length, 0);
    const novo = await svc.iniciarPreparo({ cliente: CLIENTE, contexto: CONTEXTO, body: { promocao: PROMO, metaPct: 10, itemIds: ["MLB1"] } }, d2);
    assert.strictEqual(novo.ok, true, "órfão não segura o cliente");
  }
  ok("job parado há mais de 10 min vira erro e libera o cliente");

  // 8. rotas antes de "/:itemId"
  {
    const router = require("../routes/meliAnunciosRoutes");
    const caminhos = router.stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
    const generica = caminhos.indexOf("get /:itemId");
    const primeiraDinamica = caminhos.findIndex((p) => p.includes("/:itemId"));
    for (const rota of ["post /promocoes-envio/previa", "post /promocoes-envio/envios", "get /promocoes-envio/envios/:envioId", "post /promocoes-envio/envios/:envioId/enviar"]) {
      const i = caminhos.indexOf(rota);
      assert.ok(i >= 0, `${rota} não registrada`);
      assert.ok(i < generica && i < primeiraDinamica, `${rota} depois de "/:itemId"`);
    }
  }
  ok("rotas registradas antes de \"/:itemId\"");

  console.log(`\n${checks} verificações passaram.`);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
