// server/tests/financeiroComparativoProdutos.test.js
// Ranking de produtos (variação de LC) a partir de linhas de DOIS meses.
// Cobre os 4 formatos reais, família diferente, null que não vira zero,
// novo/saiu, parcial, empate por chave e os 5 maiores/menores.

const assert = require("assert");
const { compararProdutos, formatoDaLinha, familiaDoFormato } = require("../services/financeiro/comparativo/comparativoProdutos");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `FALHOU: ${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

// Linhas no formato REAL de cada motor.
const meli = (id, titulo, lc) => ({
  "# de anúncio": id,
  "Título do anúncio": titulo,
  Unidades: 1,
  "Venda Total": 100,
  "Total (BRL)": 80,
  "Preço de custo total": 30,
  LC: lc,
  MC: 20,
});

const apiShopee = (item, model, produto, lc, classificacao = "Concluída") => ({
  Marketplace: "Shopee",
  "ID do pedido": "P1",
  Classificação: classificacao,
  Produto: produto,
  Variação: "Azul",
  "ID do item": item,
  "ID do model": model,
  SKU: "SKU-1",
  Quantidade: 1,
  "Receita bruta": 100,
  "Receita após cupons": 95,
  "Receita líquida": 90,
  CMV: lc === null ? null : 40,
  Imposto: lc === null ? null : 5,
  "Match de custo": "direct_sku",
  LC: lc,
  MC: 20,
  "Cobertura de custo": lc === null ? "sem custo" : "com custo",
});

const orderAll = (sku, produto, lc, pedido = "P1") => ({
  Marketplace: "Shopee",
  "ID do pedido": pedido,
  Produto: produto,
  SKU: sku,
  Quantidade: 1,
  "Receita bruta": 100,
  "Receita líquida": 90,
  CMV: lc === null ? null : 40,
  Imposto: 5,
  "Match de custo": "direct_sku",
  LC: lc,
  MC: lc === null ? null : 20,
});

const performance = (id, model, produto, lcAnuncio, lcUnitario = 99999) => ({
  Marketplace: "Shopee",
  Produto: produto,
  ID: id,
  "ID Model": model,
  "Vendas (Pedido pago) (BRL)": 100,
  "Unidades (Pedido pago)": 2,
  Ticket: 50,
  Custo: 20,
  Imposto: 5,
  "Comissão %": 10,
  "Taxa Fixa": 2,
  LC: lcUnitario,
  MC: 20,
  "LC POR ANÚNCIO": lcAnuncio,
  "Cobertura de custo": "com custo",
});

function rodar(extra) {
  return compararProdutos({
    de: "2026-06",
    ate: "2026-07",
    linhasDe: [],
    linhasAte: [],
    ...extra,
  });
}

function run() {
  // Detecção de formato respeita a ordem de produtos.js.
  eq("formato API Shopee antes de Order.all (linha tem os dois)", formatoDaLinha(apiShopee("I1", "M1", "P", 10)), "shopee_api");
  eq("formato Order.all", formatoDaLinha(orderAll("S1", "P", 10)), "shopee_orderall");
  eq("formato Performance", formatoDaLinha(performance("1", "M1", "P", 10)), "shopee_performance");
  eq("formato MELI", formatoDaLinha(meli("MLB1", "P", 10)), "meli");
  eq("famílias", ["shopee_api", "shopee_orderall", "shopee_performance", "meli"].map(familiaDoFormato), ["item", "sku", "item", "mlb"]);

  // 1) MELI: sobe/cai, novo, saiu, delta e títulos.
  {
    const de = [meli("MLB1", "Produto A", 100), meli("MLB2", "Produto B", 80), meli("MLB3", "Produto C", 20)];
    const ate = [meli("MLB1", "Produto A", 150), meli("MLB2", "Produto B", 50), meli("MLB4", "Produto D", 30)];
    const r = rodar({ linhasDe: de, linhasAte: ate });
    ok("MELI disponível", r.disponivel === true && r.de === "2026-06" && r.ate === "2026-07");
    eq("MELI subiu: MLB1 +50", r.subiram[0], { chave: "MLB1", titulo: "Produto A", lcDe: 100, lcAte: 150, delta: 50, situacao: "ambos", parcial: false });
    eq("MELI caiu: MLB2 -30", r.cairam[0], { chave: "MLB2", titulo: "Produto B", lcDe: 80, lcAte: 50, delta: -30, situacao: "ambos", parcial: false });
    ok("MELI novo aparece em subiram com lcDe null", r.subiram.some((x) => x.chave === "MLB4" && x.situacao === "novo" && x.lcDe === null && x.lcAte === 30 && x.delta === 30));
    ok("MELI saiu aparece em cairam com lcAte null", r.cairam.some((x) => x.chave === "MLB3" && x.situacao === "saiu" && x.lcAte === null && x.lcDe === 20 && x.delta === -20));
  }

  // 2) Order.all: SKU vazio cai para titulo normalizado; SKU agrupa linhas.
  {
    const de = [orderAll("SKU-1", "Produto", 10, "P1"), orderAll("SKU-1", "Produto", 15, "P2"), orderAll("", "Camiseta Azul", 20, "P3"), orderAll("", "camiseta  azul", 5, "P4")];
    const ate = [orderAll("SKU-1", "Produto", 40, "P5"), orderAll("", "Camiseta Azul", 30, "P6")];
    const r = rodar({ linhasDe: de, linhasAte: ate });
    ok("Order.all disponível", r.disponivel === true);
    const sku = r.subiram.find((x) => x.chave === "SKU-1");
    eq("Order.all soma LC por SKU (10+15)", [sku.lcDe, sku.lcAte, sku.delta], [25, 40, 15]);
    const titulo = r.subiram.find((x) => x.chave === "titulo:camiseta azul");
    eq("Order.all sem SKU agrupa por título normalizado (20+5 → 30)", [titulo.lcDe, titulo.lcAte, titulo.delta], [25, 30, 5]);
  }

  // 3) Performance: usa LC POR ANÚNCIO, nunca a coluna LC (unitária).
  {
    const de = [performance("A1", "M1", "Anúncio", 100, 1)];
    const ate = [performance("A1", "M1", "Anúncio", 140, 2)];
    const r = rodar({ linhasDe: de, linhasAte: ate });
    eq("Performance usa LC POR ANÚNCIO (100→140), não LC unitário", r.subiram[0] && [r.subiram[0].lcDe, r.subiram[0].lcAte, r.subiram[0].delta], [100, 140, 40]);
  }

  // 4) API Shopee: sem visaoFinanceira só Concluída; com visaoFinanceira inclui Em andamento.
  {
    const de = [apiShopee("I1", "M1", "Item 1", 10, "Concluída"), apiShopee("I2", "M2", "Item 2", 50, "Concluída")];
    const ate = [
      apiShopee("I1", "M1", "Item 1", 25, "Concluída"),
      apiShopee("I2", "M2", "Item 2", 90, "Em andamento"),
      apiShopee("I3", "M3", "Item 3", 70, "Em andamento"),
    ];
    const semVisao = rodar({ linhasDe: de, linhasAte: ate, visaoFinanceiraDe: false, visaoFinanceiraAte: false });
    ok("API Shopee sem visão ignora linha Em andamento", semVisao.subiram.some((x) => x.chave === "I1" && x.lcAte === 25) && !semVisao.subiram.some((x) => x.chave === "I2" && x.lcAte === 90));
    ok("API Shopee: item só em Em andamento no mês não vira novo", !semVisao.subiram.some((x) => x.chave === "I3"));
    ok("API Shopee: item concluído antes e em andamento depois sai do LC", semVisao.cairam.some((x) => x.chave === "I2" && x.situacao === "saiu" && x.delta === -50));
    const comVisao = rodar({ linhasDe: de, linhasAte: ate, visaoFinanceiraDe: true, visaoFinanceiraAte: true });
    ok("API Shopee com visão inclui Em andamento", comVisao.subiram.some((x) => x.chave === "I2" && x.lcDe === 50 && x.lcAte === 90 && x.delta === 40) && comVisao.subiram.some((x) => x.chave === "I3" && x.situacao === "novo" && x.delta === 70));
  }

  // 5) Null não vira 0: todas null → lc null → fora e conta semLcCalculado.
  {
    const de = [meli("MLB1", "P1", 10), meli("MLB2", "P2", null), meli("MLB3", "P3", null)];
    const ate = [meli("MLB1", "P1", 10), meli("MLB2", "P2", 5), meli("MLB3", "P3", null)];
    const r = rodar({ linhasDe: de, linhasAte: ate });
    ok("LC null em um dos meses → fora do ranking", !r.subiram.concat(r.cairam).some((x) => x.chave === "MLB2" || x.chave === "MLB3"));
    eq("semLcCalculado conta MLB2 e MLB3", r.semLcCalculado, 2);
  }
  // 6) Parcial: algumas linhas do produto sem LC → soma as demais e marca parcial.
  {
    const de = [orderAll("SKU-1", "P", 10), orderAll("SKU-1", "P", null)];
    const ate = [orderAll("SKU-1", "P", 30)];
    const r = rodar({ linhasDe: de, linhasAte: ate });
    const item = r.subiram.find((x) => x.chave === "SKU-1");
    ok("parcial: soma só linhas com LC e marca parcial", item && item.lcDe === 10 && item.lcAte === 30 && item.parcial === true);
    const parcialAte = rodar({ linhasDe: [orderAll("SKU-1", "P", 10)], linhasAte: [orderAll("SKU-1", "P", 30), orderAll("SKU-1", "P", null)] });
    ok("parcial no mês ate também marca", parcialAte.subiram[0].parcial === true);
  }

  // 7) Famílias diferentes → indisponível com motivo.
  {
    const r = rodar({ linhasDe: [meli("MLB1", "P", 10)], linhasAte: [apiShopee("I1", "M1", "P", 20)] });
    ok("famílias diferentes → indisponível", r.disponivel === false && /formatos/i.test(r.motivo));
    ok("indisponível mantém de/ate e listas vazias", r.de === "2026-06" && r.ate === "2026-07" && r.subiram.length === 0 && r.cairam.length === 0);
    const r2 = rodar({ linhasDe: [orderAll("S", "P", 10)], linhasAte: [performance("1", "M", "P", 20)] });
    ok("sku × item → indisponível", r2.disponivel === false);
  }

  // 8) Top 5: só 5 maiores altas e 5 menores quedas; empate desempata por chave.
  {
    const de = [];
    const ate = [];
    for (let i = 1; i <= 7; i += 1) {
      de.push(meli(`MLB${i}`, `P${i}`, 10));
      ate.push(meli(`MLB${i}`, `P${i}`, 10 + i));
    }
    const r = rodar({ linhasDe: de, linhasAte: ate });
    eq("subiram tem 5", r.subiram.length, 5);
    eq("subiram traz os 5 maiores deltas em ordem", r.subiram.map((x) => x.delta), [7, 6, 5, 4, 3]);
    eq("cairam vazio", r.cairam, []);

    const empate = rodar({
      linhasDe: [meli("MLB9", "P", 10), meli("MLB1", "P", 10)],
      linhasAte: [meli("MLB9", "P", 20), meli("MLB1", "P", 20)],
    });
    eq("empate por chave", empate.subiram.map((x) => x.chave), ["MLB1", "MLB9"]);

    const queda = rodar({
      linhasDe: [meli("B", "P", 10), meli("A", "P", 10)],
      linhasAte: [meli("B", "P", 5), meli("A", "P", 5)],
    });
    eq("empate em queda também por chave", queda.cairam.map((x) => x.chave), ["A", "B"]);
  }

  // 9) Ignorados: ML sem id/SEM_ID e linha desconhecida; mesesFora passa adiante.
  {
    const r = rodar({
      linhasDe: [meli("", "Sem id", 10), meli("SEM_ID", "Sem id 2", 10), meli("MLB1", "P1", 10), { foo: 1 }],
      linhasAte: [meli("MLB1", "P1", 20), { foo: 1 }],
      mesesFora: [{ periodo: "2026-08", motivo: "O detalhe salvo não está completo." }],
    });
    ok("ids vazios/SEM_ID ignorados", r.subiram.length === 1 && r.subiram[0].chave === "MLB1");
    eq("mesesFora preservado", r.mesesFora, [{ periodo: "2026-08", motivo: "O detalhe salvo não está completo." }]);
  }

  // 10) Menos de dois meses (linhas ausentes) → indisponível com motivo.
  {
    const r = compararProdutos({ de: null, ate: null, linhasDe: null, linhasAte: null, mesesFora: [] });
    ok("menos de dois meses → indisponível", r.disponivel === false && /dois meses/i.test(r.motivo) && r.de === null);
  }

  // 11) Ambos vazios → disponível sem ranking (detalhe completo sem vendas).
  {
    const r = rodar({ linhasDe: [], linhasAte: [] });
    ok("dois meses vazios → disponível com listas vazias", r.disponivel === true && r.subiram.length === 0 && r.cairam.length === 0 && r.semLcCalculado === 0);
  }

  console.log(`\nfinanceiroComparativoProdutos.test.js: ${checks} verificações passaram.`);
}

run();
