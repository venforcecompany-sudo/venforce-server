// server/tests/financeiroComparativoIndicadores.test.js
// Módulo puro de indicadores do comparativo: summary + metadados → 9 valores,
// fonte, metodologia, marcas de aviso e variação (moeda × percentual).
// Regra de ouro: lacuna é null, nunca 0.

const assert = require("assert");
const {
  INDICADORES,
  num,
  extrairIndicadores,
  calcularVariacao,
  valoresVazios,
} = require("../services/financeiro/comparativo/comparativoIndicadores");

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

const CHAVES = [
  "receitaBruta",
  "receitaLiquida",
  "lc",
  "mc",
  "ads",
  "tacos",
  "tacox",
  "resultadoFinal",
  "cobertura",
];

function run() {
  // Catálogo fixo: 9 indicadores, tipos e "melhor".
  eq("catálogo tem os 9 ids na ordem do contrato", INDICADORES.map((i) => i.id), CHAVES);
  eq("tipos e melhor", INDICADORES.map((i) => `${i.id}:${i.tipo}:${i.melhor}`), [
    "receitaBruta:moeda:maior",
    "receitaLiquida:moeda:maior",
    "lc:moeda:maior",
    "mc:percentual:maior",
    "ads:moeda:null",
    "tacos:percentual:menor",
    "tacox:percentual:menor",
    "resultadoFinal:moeda:maior",
    "cobertura:percentual:maior",
  ]);

  // num(): null nunca vira 0.
  eq("num aceita número e texto numérico", [num(1), num("2.5")], [1, 2.5]);
  eq(
    "num rejeita lacunas e booleanos",
    [num(null), num(undefined), num(""), num("   "), num(true), num(false), num(NaN), num(Infinity), num("abc")],
    [null, null, null, null, null, null, null, null, null]
  );
  eq("valoresVazios tem 9 nulls", Object.keys(valoresVazios()), CHAVES);
  ok("valoresVazios são todos null", Object.values(valoresVazios()).every((v) => v === null));

  // Summary completo de planilha ML.
  {
    const r = extrairIndicadores(
      {
        calculationMode: "real_meli_vendas",
        grossRevenueTotal: 1000,
        paidRevenueTotal: 900,
        contributionProfitTotal: 200,
        contributionMarginCalculated: 0.2,
        averageContributionMargin: 0.18,
        adsTotal: 50,
        tacos: 0.05,
        tacox: 0.08,
        finalResult: 150,
        calculatedCoveragePercent: 98.5,
        revenueCalculable: 900,
        revenueWithCost: 1000,
      },
      { fonteVendas: "planilha", ads: 50 }
    );
    eq("valores do mês fechado", r.valores, {
      receitaBruta: 1000,
      receitaLiquida: 900,
      lc: 200,
      mc: 20,
      ads: 50,
      tacos: 5,
      tacox: 8,
      resultadoFinal: 150,
      cobertura: 98.5,
    });
    eq("fonte planilha", r.fonteVendas, "planilha");
    eq("metodologia = calculationMode", r.metodologia, "real_meli_vendas");
    eq("sem marcas de aviso", r.marcas, {
      semCustoCalculavel: false,
      adsNaoInformado: false,
      resultadoProvisorio: false,
      financeiroPendente: false,
    });
  }

  // MC usa contributionMarginCalculated; sem ele, averageContributionMargin.
  {
    const r = extrairIndicadores(
      { grossRevenueTotal: 100, contributionProfitTotal: 10, averageContributionMargin: 0.1234, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 5, revenueCalculable: 100 },
      { ads: "0" }
    );
    eq("MC cai para averageContributionMargin×100 (arredondado)", r.valores.mc, 12.34);
  }

  // Receita líquida: API ML com paidRevenueTotal null e Performance (cópia da bruta).
  {
    const apiMl = extrairIndicadores({ calculationMode: "real_meli_vendas", grossRevenueTotal: 1000, paidRevenueTotal: null, contributionProfitTotal: 100, averageContributionMargin: 0.1, adsTotal: 20, tacos: 0.02, tacox: 0.02, finalResult: 80, calculatedCoveragePercent: 90, revenueCalculable: 800 }, { fonteVendas: "api", ads: 20 });
    ok("API ML: paidRevenueTotal null → receitaLiquida null, não 0", apiMl.valores.receitaLiquida === null);
    eq("API ML: fonte api e metodologia", [apiMl.fonteVendas, apiMl.metodologia], ["api", "real_meli_vendas"]);

    const perf = extrairIndicadores({ calculationMode: "estimated_performance", grossRevenueTotal: 500, paidRevenueTotal: 500, contributionProfitTotal: 50, contributionMarginCalculated: 0.1, adsTotal: 10, tacos: 0.02, tacox: 0.02, finalResult: 40, calculatedCoveragePercent: 80, revenueWithCost: 400 }, { fonteVendas: "planilha", ads: 10 });
    ok("Performance: receitaLiquida é null (cópia da bruta)", perf.valores.receitaLiquida === null);
  }

  // Meta Shopee API: summary.fonteVendas = api; visaoFinanceira entra na metodologia.
  {
    const r = extrairIndicadores({ calculationMode: "real_financial_api", visaoFinanceira: "vendas_validas", fonteVendas: "api", grossRevenueTotal: 100, paidRevenueTotal: 100, contributionProfitTotal: 10, contributionMarginCalculated: 0.1, adsTotal: 0, adsStatus: "informado", tacos: 0, tacox: 0, finalResult: 5, calculatedCoveragePercent: 100, revenueWithCost: 100 }, {});
    eq("metodologia com visaoFinanceira", r.metodologia, "real_financial_api:vendas_validas");
    eq("fonte via summary.fonteVendas === api", r.fonteVendas, "api");
    ok("API Shopee adsStatus=informado: 0 é zero mesmo", r.valores.ads === 0 && r.valores.tacos === 0 && r.marcas.adsNaoInformado === false);
  }
  {
    const r = extrairIndicadores({ calculationMode: "real_financial_api", adsTotal: null, adsStatus: "nao_informado", grossRevenueTotal: 100, paidRevenueTotal: 100, contributionProfitTotal: 10, contributionMarginCalculated: 0.1, tacos: null, tacox: null, finalResult: 5, calculatedCoveragePercent: 100, revenueWithCost: 100 }, { fonteVendas: "api-shopee" });
    eq("API Shopee: ads null → ads/tacos/tacox null", [r.valores.ads, r.valores.tacos, r.valores.tacox], [null, null, null]);
    ok("API Shopee: adsNaInformado marca aviso", r.marcas.adsNaoInformado === true);
    eq("api-shopee normaliza para api", r.fonteVendas, "api");
  }

  // ADS: vazio no metadados (motor gravou 0 falso) → null + marcas; "0" digitado → zero real.
  {
    const r = extrairIndicadores(
      { calculationMode: "real_meli_vendas", grossRevenueTotal: 1000, paidRevenueTotal: 1000, contributionProfitTotal: 200, averageContributionMargin: 0.2, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 150, calculatedCoveragePercent: 100, revenueCalculable: 1000 },
      { fonteVendas: "planilha", ads: "" }
    );
    eq("ADS vazio → ads/tacos/tacox null", [r.valores.ads, r.valores.tacos, r.valores.tacox], [null, null, null]);
    eq("resultado final continua o gravado", r.valores.resultadoFinal, 150);
    ok("marca ADS não informado", r.marcas.adsNaoInformado === true);

    const semKey = extrairIndicadores({ calculationMode: "real_meli_vendas", grossRevenueTotal: 1000, paidRevenueTotal: 1000, contributionProfitTotal: 200, averageContributionMargin: 0.2, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 150, calculatedCoveragePercent: 100, revenueCalculable: 1000 }, { fonteVendas: "planilha" });
    ok("metadados.ads ausente → null e aviso", semKey.valores.ads === null && semKey.marcas.adsNaoInformado === true);

    const zero = extrairIndicadores(
      { calculationMode: "real_meli_vendas", grossRevenueTotal: 1000, paidRevenueTotal: 1000, contributionProfitTotal: 200, averageContributionMargin: 0.2, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 150, calculatedCoveragePercent: 100, revenueCalculable: 1000 },
      { fonteVendas: "planilha", ads: "0" }
    );
    ok("ADS '0' digitado → zero real (sem aviso)", zero.valores.ads === 0 && zero.valores.tacos === 0 && zero.marcas.adsNaoInformado === false);
    const zeroNum = extrairIndicadores(
      { grossRevenueTotal: 1000, paidRevenueTotal: 1000, contributionProfitTotal: 200, averageContributionMargin: 0.2, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 150, calculatedCoveragePercent: 100, revenueCalculable: 1000 },
      { ads: 0 }
    );
    ok("metadados.ads numérico 0 → zero real", zeroNum.valores.ads === 0 && zeroNum.marcas.adsNaoInformado === false);
  }

  // Summary antigo sem as chaves novas → null (nunca 0 inventado).
  {
    const r = extrairIndicadores({ grossRevenueTotal: 500, contributionProfitTotal: 50, finalResult: 30 }, {});
    eq("summary sem chaves novas → lacunas null", [r.valores.receitaLiquida, r.valores.mc, r.valores.ads, r.valores.tacos, r.valores.tacox, r.valores.cobertura], [null, null, null, null, null, null]);
    ok("marca ADS não informado também no summary antigo", r.marcas.adsNaoInformado === true);
  }

  // Base 0 com receita > 0 → lc/mc/resultadoFinal null + SEM_CUSTO_CALCULAVEL.
  {
    const r = extrairIndicadores(
      { calculationMode: "real_meli_vendas", grossRevenueTotal: 1000, paidRevenueTotal: 1000, contributionProfitTotal: 0, averageContributionMargin: 0, adsTotal: 10, tacos: 0.01, tacox: 0.01, finalResult: 0, calculatedCoveragePercent: 0, revenueCalculable: 0, revenueWithCost: 0 },
      { ads: 10 }
    );
    eq("base 0: lc, mc e resultadoFinal null; cobertura fica 0", [r.valores.lc, r.valores.mc, r.valores.resultadoFinal, r.valores.cobertura], [null, null, null, 0]);
    ok("marca SEM_CUSTO_CALCULAVEL", r.marcas.semCustoCalculavel === true);
  }
  // Base ausente (summary antigo) mas cobertura 0 e receita > 0 → mesma proteção.
  {
    const r = extrairIndicadores({ grossRevenueTotal: 1000, paidRevenueTotal: 1000, contributionProfitTotal: 0, averageContributionMargin: 0, adsTotal: 0, finalResult: 0, calculatedCoveragePercent: 0 }, { ads: 0 });
    eq("cobertura 0 sem chaves de base → lc/mc/resultadoFinal null", [r.valores.lc, r.valores.mc, r.valores.resultadoFinal], [null, null, null]);
    ok("marca SEM_CUSTO_CALCULAVEL (cobertura 0)", r.marcas.semCustoCalculavel === true);
  }
  // Base > 0 não dispara marca mesmo com cobertura baixa.
  {
    const r = extrairIndicadores({ grossRevenueTotal: 1000, contributionProfitTotal: 50, averageContributionMargin: 0.05, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 40, calculatedCoveragePercent: 50, revenueCalculable: 1000 }, { ads: 0 });
    ok("cobertura 50 com base > 0 não marca SEM_CUSTO", r.marcas.semCustoCalculavel === false && r.valores.lc === 50 && r.valores.mc === 5);
  }

  // Receita bruta 0 → mc, tacos, tacox null.
  {
    const r = extrairIndicadores({ grossRevenueTotal: 0, paidRevenueTotal: 0, contributionProfitTotal: 0, averageContributionMargin: 0, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 0, calculatedCoveragePercent: null, revenueCalculable: 0 }, { ads: 0 });
    eq("receita 0 → mc/tacos/tacox null", [r.valores.mc, r.valores.tacos, r.valores.tacox], [null, null, null]);
  }
  // lc null → mc null.
  {
    const r = extrairIndicadores({ grossRevenueTotal: 100, contributionProfitTotal: null, contributionMarginCalculated: 0.2, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 5, calculatedCoveragePercent: 100, revenueCalculable: 100 }, { ads: 0 });
    ok("lc null → mc null (mesmo com margem gravada)", r.valores.mc === null && r.valores.lc === null);
  }

  // Marcas de status: resultado provisório e financeiro pendente.
  {
    const r = extrairIndicadores({ grossRevenueTotal: 100, contributionProfitTotal: 10, averageContributionMargin: 0.1, adsTotal: 0, tacos: 0, tacox: 0, finalResult: 9, calculatedCoveragePercent: 100, revenueCalculable: 100, statusResultado: "provisorio", pendingFinancialWarning: "Há financeiro pendente." }, { ads: 0 });
    ok("marcas resultadoProvisorio e financeiroPendente", r.marcas.resultadoProvisorio === true && r.marcas.financeiroPendente === true);
  }

  // Variação: moeda, base 0, base negativa, percentual em pontos.
  {
    eq("moeda: absoluta e percentual", calcularVariacao("moeda", 100, 125.5), { absoluta: 25.5, percentual: 25.5 });
    eq("moeda: base 0 → percentual null e absoluta calculada", calcularVariacao("moeda", 0, 50), { absoluta: 50, percentual: null });
    eq("moeda: base negativa usa |a|", calcularVariacao("moeda", -100, -50), { absoluta: 50, percentual: 50 });
    eq("moeda: piora de -100 para -150 = -50%", calcularVariacao("moeda", -100, -150), { absoluta: -50, percentual: -50 });
    eq("percentual: absoluta em pontos, percentual null", calcularVariacao("percentual", 20, 21.2), { absoluta: 1.2, percentual: null });
    eq("algum lado null → variação null", [calcularVariacao("moeda", null, 10), calcularVariacao("moeda", 10, null), calcularVariacao("percentual", null, null)], [null, null, null]);
  }

  console.log(`\nfinanceiroComparativoIndicadores.test.js: ${checks} verificações passaram.`);
}

run();
