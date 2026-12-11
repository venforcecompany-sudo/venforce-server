// server/tests/meliCriacaoExtrasService.test.js
// Margem, promoção e custo na Base da tela de upagem (sem rede / sem PG).
const assert = require("assert");
const extras = require("../services/meliAnuncios/meliCriacaoExtrasService");

const ATRIBUTOS_CAIXA = [
  { id: "SELLER_PACKAGE_HEIGHT", value_name: "10 cm" },
  { id: "SELLER_PACKAGE_WIDTH", value_name: "20 cm" },
  { id: "SELLER_PACKAGE_LENGTH", value_name: "30 cm" },
  { id: "SELLER_PACKAGE_WEIGHT", value_name: "0,5 kg" },
];

function fakeDb(rows) {
  return { query: async () => ({ rows }) };
}

(async () => {
  // 1) Medidas da embalagem em cm/g.
  assert.strictEqual(extras.dimensoesDaEmbalagem(ATRIBUTOS_CAIXA), "10x20x30,500");
  assert.strictEqual(extras.dimensoesDaEmbalagem(ATRIBUTOS_CAIXA.slice(1)), null);
  console.log("ok — medidas da embalagem");

  // 2) Margem: comissão e frete cotados em cada preço; comprador paga abaixo de 79.
  {
    const urls = [];
    const mlFetch = async (_c, url) => {
      urls.push(url);
      if (url.startsWith("/sites/MLB/listing_prices")) {
        const preco = Number(new URL("http://x" + url).searchParams.get("price"));
        return { ok: true, status: 200, data: { sale_fee_amount: Math.round(preco * 0.14 * 100) / 100 + (preco < 79 ? 6.75 : 0), sale_fee_details: { percentage_fee: 14, fixed_fee: preco < 79 ? 6.75 : 0 } } };
      }
      if (url.includes("/shipping_options/free")) {
        return { ok: true, status: 200, data: { coverage: { all_country: { list_cost: 22.5 } } } };
      }
      throw new Error("inesperado " + url);
    };
    const r = await extras.cotarMargem({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", listingTypeId: "gold_special", frete: "comprador",
      atributos: ATRIBUTOS_CAIXA, custo: 20, aliquota: 0.1, taxaFixa: 1, precos: [50, 100, 100],
    }, { mlFetch, db: fakeDb([{ logistic_type: "fulfillment" }, { logistic_type: "xd_drop_off" }]) });
    assert.deepStrictEqual(r.faltando, []);
    assert.strictEqual(r.resultados.length, 2, "preço repetido cotado uma vez");
    const [a, b] = r.resultados;
    assert.strictEqual(a.frete, 0, "abaixo de 79 com comprador pagando: sem frete");
    assert.strictEqual(a.freteGratis, false);
    // 50 - 5 (imposto) - 13.75 (comissão) - 0 - 1 - 20 = 10.25
    assert.strictEqual(a.lucro, 10.25);
    assert.strictEqual(a.margemPct, 20.5);
    assert.strictEqual(b.freteGratis, true, "a partir de 79 o frete grátis é obrigatório");
    assert.strictEqual(b.frete, 22.5);
    // 100 - 10 - 14 - 22.5 - 1 - 20 = 32.5
    assert.strictEqual(b.lucro, 32.5);
    assert.ok(urls.some((u) => u.includes("logistic_type=xd_drop_off")), "logística da conta, fora Full");
    assert.ok(!urls.some((u) => u.includes("item_price=50")), "não cota frete quando o comprador paga");
    console.log("ok — margem com comissão e frete do ML");
  }

  // 3) Frete grátis sem medidas: diz o que falta, sem inventar número.
  {
    const mlFetch = async (_c, url) => {
      if (url.startsWith("/sites/MLB/listing_prices")) return { ok: true, status: 200, data: { sale_fee_amount: 7 } };
      throw new Error("não devia cotar frete");
    };
    const r = await extras.cotarMargem({
      clienteId: 1, mlUserId: "99", categoryId: "MLB1", listingTypeId: "gold_pro", frete: "gratis",
      atributos: [], custo: 20, aliquota: 0.1, precos: [60],
    }, { mlFetch, db: fakeDb([]) });
    assert.ok(r.faltando.includes("medidas_embalagem"));
    assert.strictEqual(r.resultados[0].comissao, 7);
    assert.strictEqual(r.resultados[0].frete, null);
    assert.strictEqual(r.resultados[0].margemPct, null);
    // Tipo fora de Clássico/Premium nem cota.
    const outro = await extras.cotarMargem({ clienteId: 1, mlUserId: "99", categoryId: "MLB1", listingTypeId: "free", precos: [60] }, { mlFetch, db: fakeDb([]) });
    assert.ok(outro.faltando.includes("tipo_anuncio"));
    assert.strictEqual(outro.resultados.length, 0);
    console.log("ok — margem sem medidas não inventa frete");
  }

  // 4) Promoções: só as de preço do vendedor, rodando ou agendadas.
  {
    const r = await extras.promocoesDaConta({ clienteId: 1, mlUserId: "99" }, {
      paginarSellerPromotions: async () => ({ ok: true, resultados: [
        { id: "A", type: "SELLER_CAMPAIGN", status: "started", name: "Campanha" },
        { id: "B", type: "DEAL", status: "pending" },
        { id: "C", type: "DEAL", status: "finished" },
        { id: "D", type: "MARKETPLACE_CAMPAIGN", status: "started" },
      ] }),
    });
    assert.deepStrictEqual(r.promocoes.map((p) => p.id), ["A", "B"]);
    console.log("ok — promoções da conta");
  }

  // 5) Promoção depois de publicar: mesmo desconto % nas variações; anúncio
  //    novo que ainda não é candidato fica "aguardando".
  {
    assert.strictEqual(extras.precoPromocaoDoItem({ preco: 90 }, 100, 100), 90);
    assert.strictEqual(extras.precoPromocaoDoItem({ preco: 90 }, 120, 100), 108);
    const chamadas = [];
    const r = await extras.aplicarPromocaoNosItens({
      clienteId: 1, mlUserId: "99", promocao: { id: "P1", preco: 90 }, precoBase: 100,
      itens: [{ item_id: "MLB1", preco: 100 }, { item_id: "MLB2", preco: 120 }, { item_id: "MLB3", preco: 80 }],
    }, {
      aplicarPromocao: async (a) => {
        chamadas.push([a.itemId, a.precoNovo]);
        if (a.itemId === "MLB2") return { ok: false, codigo: "PROMOCAO_NAO_ENCONTRADA", motivo: "x" };
        return { ok: true };
      },
    });
    assert.deepStrictEqual(chamadas, [["MLB1", 90], ["MLB2", 108], ["MLB3", 72]]);
    assert.deepStrictEqual(r.map((x) => x.status), ["ok", "aguardando", "ok"]);
    console.log("ok — promoção após publicar");
  }

  // 6) Custo na Base: um upsert por MLB novo; sem Base ou sem custo, nada.
  {
    const ups = [];
    const baseCustos = {
      resolverBaseVinculada: async () => ({ id: 5, slug: "base-x", nome: "Base X" }),
      upsertCustoBase: async (a) => { ups.push(a); return { acao: "criado" }; },
    };
    const r = await extras.salvarCustoNaBase({
      clienteSlug: "loja", itens: [{ item_id: "mlb1" }, { item_id: "MLB2", rotulo: "Azul" }], custo: 30, aliquota: 0.1, taxaFixa: 2, nome: "Camiseta",
    }, { baseCustos });
    assert.strictEqual(r.salvo, true);
    assert.deepStrictEqual(ups.map((u) => u.produtoIdNorm), ["MLB1", "MLB2"]);
    assert.deepStrictEqual(ups[0].impostoPercentualOpt, { tem: true, numero: 0.1 });
    assert.strictEqual(ups[0].marketplace, "meli");
    assert.strictEqual(ups[1].variacaoNome, "Azul");
    const semBase = await extras.salvarCustoNaBase({ clienteSlug: "loja", itens: [{ item_id: "MLB1" }], custo: 30 }, {
      baseCustos: { resolverBaseVinculada: async () => null, upsertCustoBase: async () => { throw new Error("não"); } },
    });
    assert.strictEqual(semBase.motivo, "sem_base");
    const semCusto = await extras.salvarCustoNaBase({ clienteSlug: "loja", itens: [{ item_id: "MLB1" }] }, { baseCustos });
    assert.strictEqual(semCusto.motivo, "sem_custo");
    console.log("ok — custo dos anúncios novos na Base");
  }

  console.log("\nTodos os testes de meliCriacaoExtrasService passaram.");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
