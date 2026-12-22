// Serviço de desempenho por período (ADENDO 5 §C + ADENDO 6). Sem rede
// externa e sem banco: mlFetch/resolver/relógio são falsos e os
// tokens/mensagens abaixo são inventados para provar que não vazam.
// Rodar: cd server && node tests/cuponsMlDesempenho.test.js
const assert = require("assert");
const {
  createCuponsMlDesempenho,
  cuponsMlDesempenho,
  validarPeriodo,
  MAX_PAGINAS,
  AVISO_DEVOLUCAO,
  AVISO_SEM_DIA_COMPLETO,
} = require("../services/cupons/cuponsMlDesempenho");
const { CuponsError, ERROS } = require("../services/cupons/cuponsModelo");

const carregados = Object.keys(require.cache)
  .filter((chave) => /mlClient\.js$|clienteContaService\.js$|config[\\/]database\.js$/.test(chave));
assert.deepStrictEqual(carregados, [], "serviço carrega sem mlClient/clienteContaService/database");

const CONTA = Object.freeze({
  id: 11,
  clienteId: 7,
  clienteSlug: "cliente-teste",
  marketplace: "meli",
  externalAccountId: "123",
});
const CONTA_SHOPEE = Object.freeze({
  id: 12,
  clienteId: 7,
  clienteSlug: "cliente-teste",
  marketplace: "shopee",
  externalAccountId: "999",
});
const TOKEN_FALSO = "ACCESS-TOKEN-FALSO-desempenho-1234567890";
const MARCADOR = "CORPO-CRU-DO-ML-NAO-PODE-VAZAR-987654";
const AGORA = Date.UTC(2026, 11, 22, 15, 0, 0); // 22/12/2026 12:00 BRT
const PERIODO = Object.freeze({ de: "2026-12-01", ate: "2026-12-07" });
const PERIODO1 = Object.freeze({ de: "2026-12-07", ate: "2026-12-07" });
const PERIODO1B = Object.freeze({ de: "2026-12-06", ate: "2026-12-06" });

const ok = (rotulo) => console.log(`  ✓ ${rotulo}`);

function caminhoOrdersDia(seller, dia, offset) {
  return `/orders/search?seller=${seller}`
    + `&order.date_created.from=${dia}T00:00:00.000-03:00`
    + `&order.date_created.to=${dia}T23:59:59.999-03:00`
    + `&sort=date_desc&limit=50&offset=${offset}`;
}

function pagina(results, total) {
  return {
    ok: true,
    status: 200,
    data: {
      results,
      ...(total === undefined ? {} : { paging: { total } }),
    },
  };
}

function pedido(id, cupom, extra = {}) {
  return { id, status: "paid", coupon: cupom, ...extra };
}

function pedidosQtd(marca, qtd, idCupom, valor, extra = {}) {
  return Array.from({ length: qtd }, (_, i) => pedido(
    `${marca}-${i}`,
    { id: idCupom, amount: valor },
    { total_amount: 10, ...extra }
  ));
}

function criarRelogio(inicial = AGORA) {
  const relogio = { t: inicial, agora: () => relogio.t };
  return relogio;
}

function criarServico({ responder, relogio = criarRelogio(), resolver, deps = {} } = {}) {
  const registro = { resolver: [], chamadas: [], sleep: [] };
  const resolverPadrao = async (conta) => {
    registro.resolver.push(conta);
    if (resolver) return resolver(conta, registro);
    return { mlUserId: "123" };
  };
  const mlFetch = async (clienteId, path, opcoes) => {
    const chamada = { clienteId, path, opcoes };
    registro.chamadas.push(chamada);
    if (responder) return responder({ clienteId, path, opcoes, n: registro.chamadas.length, registro });
    return pagina([], 0);
  };
  const service = createCuponsMlDesempenho({
    mlFetch,
    resolverContextoMl: resolverPadrao,
    agora: () => relogio.t,
    sleep: async (ms) => { registro.sleep.push(ms); },
    random: () => 0,
    ...deps,
  });
  return { service, registro, relogio };
}

async function capturar(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
}

function conferirErro(err, code, rotulo) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.ok(err instanceof CuponsError, `${rotulo}: CuponsError`);
  assert.strictEqual(err.name, "CuponsError", `${rotulo}: name`);
  assert.strictEqual(err.code, code, `${rotulo}: code`);
  assert.strictEqual(err.status, ERROS[code][0], `${rotulo}: status`);
  assert.strictEqual(err.message, ERROS[code][1], `${rotulo}: mensagem padrão`);
  const json = JSON.stringify(err.toJSON ? err.toJSON() : err);
  assert.ok(!json.includes(TOKEN_FALSO), `${rotulo}: sem token`);
  assert.ok(!json.includes(MARCADOR), `${rotulo}: sem corpo cru`);
}

function capturarSync(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return null;
}

function conferirPeriodo(err, campo, rotulo) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.ok(err instanceof CuponsError, `${rotulo}: CuponsError`);
  assert.strictEqual(err.code, "PERIODO_INVALIDO", `${rotulo}: code`);
  assert.strictEqual(err.status, 400, `${rotulo}: status 400`);
  assert.strictEqual(err.campo, campo, `${rotulo}: campo`);
  assert.deepStrictEqual(err.toJSON(), {
    ok: false,
    code: "PERIODO_INVALIDO",
    erro: "Período inválido.",
    campo,
  }, `${rotulo}: corpo do erro`);
}

function respostaEsperada(over = {}) {
  return {
    ok: true,
    marketplace: "meli",
    disponivel: true,
    periodo: { de: PERIODO1.de, ate: PERIODO1.ate, fuso: "America/Sao_Paulo" },
    por_cupom: {},
    total: { desconto_periodo: 0, pedidos_periodo: 0, vendas_periodo: 0 },
    parcial: false,
    avisos: [AVISO_DEVOLUCAO],
    regra_cancelados: "exclui_cancelados",
    ...over,
  };
}

(async () => {
  // ── 1. validarPeriodo ──
  console.log("\n▸ 1. validarPeriodo (BRT, formato estrito, data real, limites)");
  {
    const valido = validarPeriodo({ de: "2026-12-01", ate: "2026-12-07" }, AGORA);
    assert.deepStrictEqual(valido, { de: "2026-12-01", ate: "2026-12-07", fuso: "America/Sao_Paulo" });
    console.log("  ✓ período válido devolve {de, ate, fuso}");

    const formatosRuins = [
      ["2026-12-1", "2026-12-07", "de"],
      ["2026-12-01", "2026-12-7", "ate"],
      ["01/12/2026", "2026-12-07", "de"],
      ["2026-12-01", "07/12/2026", "ate"],
      ["2026/12/01", "2026-12-07", "de"],
      ["2026-12-01T00:00:00Z", "2026-12-07", "de"],
      ["", "2026-12-07", "de"],
      ["2026-12-01", "", "ate"],
      [undefined, "2026-12-07", "de"],
      ["2026-12-01", undefined, "ate"],
      [null, "2026-12-07", "de"],
      ["2026-12-01", null, "ate"],
      [20261201, "2026-12-07", "de"],
      [["2026-12-01"], "2026-12-07", "de"],
      ["2026-12-01", ["2026-12-07"], "ate"],
    ];
    for (const [de, ate, campo] of formatosRuins) {
      conferirPeriodo(capturarSync(() => validarPeriodo({ de, ate }, AGORA)), campo, `formato ${String(de)}/${String(ate)}`);
    }
    conferirPeriodo(capturarSync(() => validarPeriodo(null, AGORA)), "de", "objeto nulo");
    console.log(`  ✓ ${formatosRuins.length + 1} formatos errados → PERIODO_INVALIDO com campo`);

    const datasInexistentes = [
      ["2026-02-30", "2026-03-01", "de"],
      ["2026-02-28", "2026-02-29", "ate"],
      ["2026-13-01", "2026-13-02", "de"],
      ["2026-00-10", "2026-01-10", "de"],
      ["2026-04-31", "2026-05-01", "de"],
      ["0000-01-01", "2026-01-01", "de"],
    ];
    for (const [de, ate, campo] of datasInexistentes) {
      conferirPeriodo(capturarSync(() => validarPeriodo({ de, ate }, AGORA)), campo, `data inexistente ${de}/${ate}`);
    }
    assert.deepStrictEqual(
      validarPeriodo({ de: "2024-02-29", ate: "2024-02-29" }, Date.UTC(2026, 11, 22, 15, 0, 0)),
      { de: "2024-02-29", ate: "2024-02-29", fuso: "America/Sao_Paulo" },
      "29/02 bissexto é data real"
    );
    console.log("  ✓ datas inexistentes → PERIODO_INVALIDO (29/02 de ano bissexto é real)");

    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-12-10", ate: "2026-12-09" }, AGORA)), "de", "de > ate");
    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-12-23", ate: "2026-12-22" }, AGORA)), "de", "de > ate invertido");
    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-12-01", ate: "2026-12-23" }, AGORA)), "ate", "ate > hoje");
    console.log("  ✓ de > ate e ate > hoje BRT → PERIODO_INVALIDO com campo");

    const agora2330Brt = Date.UTC(2026, 11, 23, 2, 30, 0);
    assert.deepStrictEqual(
      validarPeriodo({ de: "2026-12-22", ate: "2026-12-22" }, agora2330Brt),
      { de: "2026-12-22", ate: "2026-12-22", fuso: "America/Sao_Paulo" },
      "23:30 BRT ainda é 22/12"
    );
    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-12-22", ate: "2026-12-23" }, agora2330Brt)), "ate", "ate 23/12 às 23:30 BRT do 22");
    const agora0000Brt = Date.UTC(2026, 11, 23, 3, 0, 0);
    assert.deepStrictEqual(
      validarPeriodo({ de: "2026-12-23", ate: "2026-12-23" }, agora0000Brt),
      { de: "2026-12-23", ate: "2026-12-23", fuso: "America/Sao_Paulo" },
      "00:00 BRT do 23 já é 23/12"
    );
    console.log("  ✓ fronteira 23:30 BRT = dia seguinte UTC respeitada");

    conferirPeriodo(capturarSync(() => validarPeriodo({ de: "2026-09-23", ate: "2026-12-22" }, AGORA)), "ate", "91 dias inclusivos");
    assert.deepStrictEqual(
      validarPeriodo({ de: "2026-09-24", ate: "2026-12-22" }, AGORA),
      { de: "2026-09-24", ate: "2026-12-22", fuso: "America/Sao_Paulo" },
      "90 dias inclusivos ok"
    );
    assert.deepStrictEqual(
      validarPeriodo({ de: "2026-12-22", ate: "2026-12-22" }, AGORA),
      { de: "2026-12-22", ate: "2026-12-22", fuso: "America/Sao_Paulo" },
      "1 dia ok"
    );
    console.log("  ✓ 91 dias → PERIODO_INVALIDO; 90 dias inclusivos e 1 dia ok");
  }

  // ── 2. Desconto do pedido (order.coupon > payments[]) ──
  console.log("\n▸ 2. desconto do pedido: order.coupon tem prioridade, payments[] sem dupla contagem, status, sem id e centavos");
  {
    const pedidos = [
      { id: 1, status: "paid", coupon: { id: 111, amount: 10 }, total_amount: 100.5 },
      { id: 2, status: "paid", coupon: { id: "111", amount: 5.25 }, total_amount: 50 },
      { id: 3, status: "cancelled", coupon: { id: 111, amount: 99 }, total_amount: 1000 },
      { id: 4, status: "invalid", coupon: { id: 222, amount: 50 }, total_amount: 1000 },
      { id: 5, status: "paid", coupon: { id: 111, amount: 0 }, total_amount: 10 },
      { id: 6, status: "paid", coupon: { id: 111, amount: null }, total_amount: 10 },
      { id: 7, status: "paid", coupon: { id: 111, amount: "abc" }, total_amount: 10 },
      { id: 8, status: "paid", coupon: { id: 111, amount: "10" }, total_amount: 10 },
      { id: 9, status: "paid", coupon: { id: null, amount: 10 }, total_amount: 10 },
      { id: 10, status: "partially_refunded", coupon: { id: 222, amount: 7.5 } },
      { id: 11, status: "paid", coupon: { id: 333, amount: 1 }, total_amount: 1.1 },
    ];
    const { service, registro } = criarServico({
      responder: () => pagina(pedidos, pedidos.length),
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.deepStrictEqual(r, respostaEsperada({
      por_cupom: {
        111: { desconto_periodo: 15.25, pedidos_periodo: 2, vendas_periodo: 150.5 },
        222: { desconto_periodo: 7.5, pedidos_periodo: 1, vendas_periodo: null },
        333: { desconto_periodo: 1, pedidos_periodo: 1, vendas_periodo: 1.1 },
      },
      total: { desconto_periodo: 33.75, pedidos_periodo: 5, vendas_periodo: 161.6 },
    }), "agregação completa");
    assert.strictEqual(registro.chamadas.length, 1, "1 janela de 1 dia com 1 página");
    assert.strictEqual(registro.chamadas[0].path, caminhoOrdersDia("123", "2026-12-07", 0), "path diário");
    ok("2 ids (111 número/string), canceled/invalid ignorados, amount inválido ignorado, valor sem id só no total (33,75/5 pedidos/161,60)");
  }

  {
    const pedidos = [
      {
        id: 21, status: "paid", coupon: { id: "C1", amount: 10 }, total_amount: 100,
        payments: [{ status: "approved", coupon_id: "P1", coupon_amount: 10 }],
      },
      {
        id: 22, status: "paid", coupon: { id: "C2", amount: 7 },
        payments: [{ status: "approved", coupon_id: "P2", coupon_amount: 7 }],
      },
      {
        id: 23, status: "paid", coupon: { id: null, amount: 4 }, total_amount: 10,
        payments: [{ status: "approved", coupon_id: "P3", coupon_amount: 4 }],
      },
    ];
    const { service } = criarServico({ responder: () => pagina(pedidos, pedidos.length) });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.deepStrictEqual(Object.keys(r.por_cupom).sort(), ["C1", "C2"], "pagamentos NÃO entram quando order.coupon.amount > 0");
    assert.deepStrictEqual(r.por_cupom.C1, { desconto_periodo: 10, pedidos_periodo: 1, vendas_periodo: 100 });
    assert.deepStrictEqual(r.por_cupom.C2, { desconto_periodo: 7, pedidos_periodo: 1, vendas_periodo: null });
    assert.deepStrictEqual(r.total, { desconto_periodo: 21, pedidos_periodo: 3, vendas_periodo: 110 });
    ok("order.coupon.amount>0 tem prioridade e NUNCA soma payments junto (mesmo desconto conta 1 vez; sem id no coupon não usa payment)");
  }

  {
    const pedidos = [
      {
        id: 31, status: "paid", coupon: null, total_amount: 55,
        payments: [{ status: "approved", coupon_id: "7001", coupon_amount: 5.5 }],
      },
      {
        id: 32, status: "paid", total_amount: 20,
        payments: [
          { status: "approved", coupon_id: "7001", coupon_amount: 2.25 },
          { status: "approved", coupon_id: "7001", coupon_amount: 1.25 },
        ],
      },
      {
        id: 33, status: "paid",
        payments: [
          { status: "rejected", coupon_id: "7002", coupon_amount: 99 },
          { status: "approved", coupon_id: "7002", coupon_amount: 3 },
        ],
      },
      {
        id: 34, status: "paid",
        payments: [
          { status: "cancelled", coupon_id: "7003", coupon_amount: 4 },
          { status: "refunded", coupon_id: "7003", coupon_amount: 5 },
        ],
      },
      {
        id: 35, status: "paid",
        payments: [
          { status: "approved", coupon_id: "A1", coupon_amount: 4 },
          { status: "approved", coupon_id: "B2", coupon_amount: 6 },
        ],
      },
      {
        id: 36, status: "paid",
        payments: [{ status: "approved", coupon_id: null, coupon_amount: 1.75 }],
      },
    ];
    const { service } = criarServico({ responder: () => pagina(pedidos, pedidos.length) });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.deepStrictEqual(Object.keys(r.por_cupom).sort(), ["7001", "7002", "A1", "B2"]);
    assert.deepStrictEqual(r.por_cupom["7001"], { desconto_periodo: 9, pedidos_periodo: 2, vendas_periodo: 75 });
    assert.deepStrictEqual(r.por_cupom["7002"], { desconto_periodo: 3, pedidos_periodo: 1, vendas_periodo: null });
    assert.deepStrictEqual(r.por_cupom.A1, { desconto_periodo: 4, pedidos_periodo: 1, vendas_periodo: null });
    assert.deepStrictEqual(r.por_cupom.B2, { desconto_periodo: 6, pedidos_periodo: 1, vendas_periodo: null });
    assert.deepStrictEqual(r.total, { desconto_periodo: 23.75, pedidos_periodo: 5, vendas_periodo: 75 });
    ok("payments[].coupon_id/coupon_amount: 2 pagamentos somam, rejected/cancelled/refunded ignorados, ids diferentes em chaves separadas, valor sem id só no total");
  }

  {
    const { service } = criarServico({
      responder: () => pagina([pedido(1, { id: "77", amount: 2 })], 1),
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.deepStrictEqual(r.por_cupom, {
      77: { desconto_periodo: 2, pedidos_periodo: 1, vendas_periodo: null },
    });
    assert.deepStrictEqual(r.total, { desconto_periodo: 2, pedidos_periodo: 1, vendas_periodo: null });
    ok("total_amount ausente em todos os pedidos → vendas_periodo null (nenhum numérico)");
  }

  {
    const { service } = criarServico({
      responder: () => pagina([
        pedido(1, { id: 9, amount: 0.1 }),
        pedido(2, { id: 9, amount: 0.2 }),
      ], 2),
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(r.por_cupom["9"].desconto_periodo, 0.3, "bucket em centavos");
    assert.strictEqual(r.total.desconto_periodo, 0.3, "total em centavos");
    assert.notStrictEqual(r.total.desconto_periodo, 0.1 + 0.2, "não é a soma float ingênua");
    assert.deepStrictEqual(r.por_cupom["9"], { desconto_periodo: 0.3, pedidos_periodo: 2, vendas_periodo: null });
    ok("centavos: 0.1 + 0.2 = 0.3 exato");
  }

  {
    const { service, registro } = criarServico({ responder: () => pagina([], 0) });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.deepStrictEqual(r, respostaEsperada());
    assert.strictEqual(registro.chamadas.length, 1);
    ok("sem pedidos com cupom em dia completo → por_cupom {} e totais 0 (fato medido), parcial:false");
  }

  // ── 3. Janelas diárias / paginação / prazo ──
  console.log("\n▸ 3. janelas diárias: ordem mais recente→mais antiga, query do dia (-03:00), offset reinicia, teto global, prazo de 25s");
  {
    const de = "2026-12-05";
    const ate = "2026-12-07";
    const { service, registro } = criarServico({
      responder: ({ path }) => {
        if (path === caminhoOrdersDia("123", "2026-12-07", 0)) return pagina(pedidosQtd("d7p1", 50, "700", 1), 60);
        if (path === caminhoOrdersDia("123", "2026-12-07", 50)) return pagina(pedidosQtd("d7p2", 10, "700", 1), 60);
        if (path === caminhoOrdersDia("123", "2026-12-06", 0)) return pagina(pedidosQtd("d6p1", 3, "600", 2), 3);
        if (path === caminhoOrdersDia("123", "2026-12-05", 0)) return pagina([], 0);
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const r = await service.desempenho(CONTA, { de, ate });
    assert.deepStrictEqual(registro.chamadas.map((c) => c.path), [
      caminhoOrdersDia("123", "2026-12-07", 0),
      caminhoOrdersDia("123", "2026-12-07", 50),
      caminhoOrdersDia("123", "2026-12-06", 0),
      caminhoOrdersDia("123", "2026-12-05", 0),
    ], "ordem: mais recente→mais antiga; offset 0/50 na 1ª janela e REINICIA em 0 na 2ª");
    for (const chamada of registro.chamadas) {
      assert.strictEqual(chamada.clienteId, 7, "clienteId");
      assert.deepStrictEqual(Object.keys(chamada.opcoes).sort(), ["mlUserId", "timeoutMs"], "opções mlUserId/timeoutMs");
      assert.strictEqual(chamada.opcoes.mlUserId, "123", "mlUserId");
      assert.strictEqual(chamada.opcoes.timeoutMs, 15000, "timeout padrão 15s");
    }
    assert.strictEqual(r.parcial, false, "3 dias lidos até o fim");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO], "sem aviso de parcial");
    assert.deepStrictEqual(r.periodo, { de, ate, fuso: "America/Sao_Paulo" });
    assert.deepStrictEqual(r.por_cupom["700"], { desconto_periodo: 60, pedidos_periodo: 60, vendas_periodo: 600 });
    assert.deepStrictEqual(r.por_cupom["600"], { desconto_periodo: 6, pedidos_periodo: 3, vendas_periodo: 30 });
    assert.deepStrictEqual(r.total, { desconto_periodo: 66, pedidos_periodo: 63, vendas_periodo: 630 });
    ok("3 dias: query from/to do DIA com -03:00 e sort=date_desc, offset reinicia por janela, todas completas → parcial:false");
  }

  {
    const de = "2026-12-05";
    const ate = "2026-12-07";
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: ({ path }) => {
        if (path === caminhoOrdersDia("123", "2026-12-07", 0)) {
          relogio.t += 10000;
          return pagina([pedido("d7-0", { id: "D7", amount: 5 }, { total_amount: 50 })], 1);
        }
        if (path === caminhoOrdersDia("123", "2026-12-06", 0)) {
          relogio.t += 10000;
          return pagina(pedidosQtd("d6p1", 50, "D6", 3), 120);
        }
        if (path === caminhoOrdersDia("123", "2026-12-06", 50)) {
          relogio.t += 6000;
          return pagina(pedidosQtd("d6p2", 50, "D6", 3), 120);
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const r = await service.desempenho(CONTA, { de, ate });
    assert.deepStrictEqual(registro.chamadas.map((c) => c.path), [
      caminhoOrdersDia("123", "2026-12-07", 0),
      caminhoOrdersDia("123", "2026-12-06", 0),
      caminhoOrdersDia("123", "2026-12-06", 50),
    ], "parou no dia 06 após 3ª página (prazo esgotado antes do offset 100)");
    assert.strictEqual(r.parcial, true, "prazo no meio do 2º dia → parcial");
    assert.deepStrictEqual(r.por_cupom, {
      D7: { desconto_periodo: 5, pedidos_periodo: 1, vendas_periodo: 50 },
    }, "só o dia COMPLETO (07/12) entra nos números");
    assert.deepStrictEqual(r.total, { desconto_periodo: 5, pedidos_periodo: 1, vendas_periodo: 50 });
    assert.deepStrictEqual(r.avisos, [
      AVISO_DEVOLUCAO,
      "Valores parciais: cobre de 07/12/2026 a 07/12/2026.",
    ]);
    assert.ok(relogio.t - AGORA >= 25000, "estourou o prazo de 25 s");
    assert.strictEqual(relogio.t - AGORA, 26000, "não foi além do que a simulação avançou");
    ok("prazo esgota no meio do 2º dia → números só do dia completo + aviso 'cobre de 07/12/2026 a 07/12/2026'");
  }

  {
    const de = "2026-12-05";
    const ate = "2026-12-07";
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: ({ path }) => {
        if (path === caminhoOrdersDia("123", "2026-12-07", 0)) {
          relogio.t += 12000;
          return pagina([pedido("d7-0", { id: "D7", amount: 5 }, { total_amount: 50 })], 1);
        }
        if (path === caminhoOrdersDia("123", "2026-12-06", 0)) {
          relogio.t += 12000;
          return pagina([pedido("d6-0", { id: "D6", amount: 2 }, { total_amount: 20 })], 1);
        }
        if (path === caminhoOrdersDia("123", "2026-12-05", 0)) {
          relogio.t += 2000;
          return pagina(pedidosQtd("d5p1", 50, "D5", 1), 120);
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const r = await service.desempenho(CONTA, { de, ate });
    assert.strictEqual(registro.chamadas.length, 3, "não tentou a 2ª página do dia 05");
    assert.strictEqual(r.parcial, true);
    assert.deepStrictEqual(Object.keys(r.por_cupom).sort(), ["D6", "D7"], "dias 07 e 06 completos entram; 05 incompleto não");
    assert.deepStrictEqual(r.total, { desconto_periodo: 7, pedidos_periodo: 2, vendas_periodo: 70 });
    assert.deepStrictEqual(r.avisos, [
      AVISO_DEVOLUCAO,
      "Valores parciais: cobre de 06/12/2026 a 07/12/2026.",
    ]);
    ok("2 dias completos e o 3º incompleto → aviso 'cobre de 06/12/2026 a 07/12/2026' com intervalo contíguo a partir de ate");
  }

  {
    const { service, registro } = criarServico({
      deps: { maxPaginas: 1 },
      responder: () => pagina(pedidosQtd("d7p1", 50, "X", 1), 120),
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 1, "teto global de 1 página");
    assert.deepStrictEqual(r, respostaEsperada({
      parcial: true,
      por_cupom: {},
      total: { desconto_periodo: null, pedidos_periodo: null, vendas_periodo: null },
      avisos: [AVISO_DEVOLUCAO, AVISO_SEM_DIA_COMPLETO],
    }), "parcial sem dia completo → total null e aviso exato");
    ok("nenhum dia completo (teto de páginas no 1º dia) → parcial:true, total null, aviso 'nenhum dia completo lido'");
  }

  {
    const de = "2026-12-06";
    const ate = "2026-12-07";
    const { service, registro } = criarServico({
      deps: { maxPaginas: 2 },
      responder: ({ path }) => {
        if (path === caminhoOrdersDia("123", "2026-12-07", 0)) {
          return pagina([pedido("d7-0", { id: "K7", amount: 10 }, { total_amount: 100 })], 1);
        }
        if (path === caminhoOrdersDia("123", "2026-12-06", 0)) {
          return pagina(pedidosQtd("d6p1", 50, "K6", 1), 120);
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const r = await service.desempenho(CONTA, { de, ate });
    assert.strictEqual(registro.chamadas.length, 2);
    assert.strictEqual(r.parcial, true);
    assert.deepStrictEqual(Object.keys(r.por_cupom), ["K7"], "só dia completo");
    assert.deepStrictEqual(r.por_cupom.K7, { desconto_periodo: 10, pedidos_periodo: 1, vendas_periodo: 100 });
    assert.deepStrictEqual(r.total, { desconto_periodo: 10, pedidos_periodo: 1, vendas_periodo: 100 }, "parcial com por_cupom cheio → total numérico");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO, "Valores parciais: cobre de 07/12/2026 a 07/12/2026."]);
    ok("parcial com por_cupom cheio → total numérico (não null)");
  }

  {
    assert.strictEqual(MAX_PAGINAS, 200, "teto global padrão de 200 páginas");
    let chamadas = 0;
    const { service } = criarServico({
      responder: () => {
        chamadas += 1;
        return pagina(pedidosQtd(`cap-${chamadas}`, 50, "CAP", 1), 100000);
      },
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(chamadas, 200, "para no teto global de 200 páginas");
    assert.strictEqual(r.parcial, true);
    assert.deepStrictEqual(r.por_cupom, {});
    assert.deepStrictEqual(r.total, { desconto_periodo: null, pedidos_periodo: null, vendas_periodo: null });
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO, AVISO_SEM_DIA_COMPLETO]);
    ok("teto global padrão de 200 páginas → parcial:true, janela incompleta não entra, total null");
  }

  {
    const de = "2026-12-07";
    const ate = "2026-12-07";
    const { service, registro } = criarServico({
      responder: ({ path }) => {
        if (path === caminhoOrdersDia("123", de, 0)) return pagina(pedidosQtd("p1", 50, 55, 1), 120);
        if (path === caminhoOrdersDia("123", de, 50)) return pagina(pedidosQtd("p2", 50, 55, 1), 120);
        if (path === caminhoOrdersDia("123", de, 100)) return pagina(pedidosQtd("p3", 20, 55, 1), 120);
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const r = await service.desempenho(CONTA, { de, ate });
    assert.strictEqual(registro.chamadas.length, 3, "3 páginas param pelo paging.total");
    assert.deepStrictEqual(registro.chamadas.map((c) => c.path), [
      caminhoOrdersDia("123", de, 0),
      caminhoOrdersDia("123", de, 50),
      caminhoOrdersDia("123", de, 100),
    ], "query string exata do dia (from/to -03:00, sort=date_desc, limit 50, offset)");
    assert.strictEqual(r.parcial, false, "3 páginas completas fecham o total");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO], "só aviso fixo");
    assert.deepStrictEqual(r.por_cupom["55"], { desconto_periodo: 120, pedidos_periodo: 120, vendas_periodo: 1200 });
    assert.strictEqual(r.total.desconto_periodo, 120, "todas as páginas somadas");
    assert.strictEqual(r.total.pedidos_periodo, 120);
    assert.strictEqual(r.total.vendas_periodo, 1200);
    ok("3 páginas param pelo paging.total; query string exata da janela; opções mlUserId/timeoutMs");
  }

  {
    const { service, registro } = criarServico({
      deps: { maxPaginas: 3 },
      responder: ({ path }) => {
        if (path === caminhoOrdersDia("123", "2026-12-07", 0)) return pagina(pedidosQtd("p1", 50, 55, 1), 150);
        if (path === caminhoOrdersDia("123", "2026-12-07", 50)) return pagina(pedidosQtd("p2", 50, 55, 1), 150);
        if (path === caminhoOrdersDia("123", "2026-12-07", 100)) return pagina(pedidosQtd("p3", 50, 55, 1), 150);
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 3, "exatamente o teto de 3 páginas");
    assert.strictEqual(r.parcial, false, "a última página fechou o paging.total → não parcial");
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO], "sem aviso de parcial");
    assert.strictEqual(r.total.pedidos_periodo, 150);
    assert.strictEqual(r.total.desconto_periodo, 150);
    ok("teto injetado fechando o paging.total na última página → parcial:false");
  }

  {
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: ({ n }) => {
        if (n === 1) {
          relogio.t += 20000;
          return { ok: false, status: 503, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
        }
        relogio.t += 4000;
        return { ok: false, status: 503, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
      },
      deps: {
        sleep: async (ms) => {
          registro.sleep.push(ms);
          relogio.t += ms;
        },
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "deadline dentro do retry sem página lida");
    assert.strictEqual(registro.chamadas.length, 2, "parou no deadline antes de nova tentativa");
    assert.deepStrictEqual(
      registro.chamadas.map((c) => c.opcoes.timeoutMs),
      [15000, 4000],
      "timeout por tentativa = min(15 s, tempo restante até o deadline)"
    );
    assert.deepStrictEqual(registro.sleep, [1000], "só dormiu o backoff que cabia no deadline");
    assert.strictEqual(relogio.t - AGORA, 25000, "nenhum tempo gasto além dos 25 s");
    ok("deadline dentro do retry (sem página lida): 15 s + backoff 1 s + tentativa limitada a 4 s → erro padronizado");
  }

  {
    const relogio = criarRelogio();
    let chamada = 0;
    const { service, registro } = criarServico({
      relogio,
      responder: () => {
        chamada += 1;
        if (chamada === 1) {
          relogio.t += 10000;
          return pagina([pedido("p-1", { id: 99, amount: 5 }, { total_amount: 50 })], 1000);
        }
        relogio.t += 14500;
        return { ok: false, status: 503, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
      },
      deps: {
        sleep: async (ms) => {
          registro.sleep.push(ms);
          relogio.t += ms;
        },
      },
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 2, "página 2 tentou 1x e parou no deadline");
    assert.deepStrictEqual(registro.chamadas.map((c) => c.opcoes.timeoutMs), [15000, 15000], "1ª e 2ª tentativas com 15 s");
    assert.deepStrictEqual(registro.sleep, [], "backoff de 1 s não cabe nos 500 ms restantes: para antes de dormir");
    assert.strictEqual(r.parcial, true, "deadline com página lida → parcial");
    assert.deepStrictEqual(r.por_cupom, {}, "janela incompleta não entra nos números");
    assert.deepStrictEqual(r.total, { desconto_periodo: null, pedidos_periodo: null, vendas_periodo: null });
    assert.deepStrictEqual(r.avisos, [AVISO_DEVOLUCAO, AVISO_SEM_DIA_COMPLETO]);
    assert.ok(relogio.t - AGORA <= 25000, "relógio não passou dos 25 s");
    ok("deadline com página lida só na janela incompleta → parcial:true, total null, aviso nenhum dia completo, sem dormir além do prazo");
  }

  {
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      resolver: async () => {
        relogio.t += 25000;
        return { mlUserId: "123" };
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "deadline estourado antes da 1ª tentativa");
    assert.strictEqual(registro.chamadas.length, 0, "nenhuma chamada ao ML depois do deadline");
    ok("deadline estourado antes da 1ª tentativa e sem página → erro padronizado sem chamar o ML");
  }

  // ── 4. Cache ──
  console.log("\n▸ 4. cache 5 min / 200 entradas (LRU), por (clienteId, conta.id, de, ate), falha não cacheia, diagnóstico ignora cache");
  {
    const { service, registro } = criarServico({ responder: () => pagina([], 0) });
    const r1 = await service.desempenho(CONTA, PERIODO1);
    const r2 = await service.desempenho(CONTA, PERIODO1);
    assert.deepStrictEqual(r2, r1, "2ª chamada devolve o mesmo resultado");
    assert.strictEqual(registro.chamadas.length, 1, "2ª chamada igual NÃO chama mlFetch");
    assert.strictEqual(registro.resolver.length, 1, "2ª chamada igual nem resolve a conta");
    await service.desempenho(CONTA, PERIODO1B);
    assert.strictEqual(registro.chamadas.length, 2, "período diferente chama mlFetch");
    await service.desempenho({ ...CONTA, id: 12 }, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 3, "conta diferente chama mlFetch");
    await service.desempenho({ ...CONTA, clienteId: 8 }, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 4, "clienteId diferente chama mlFetch (clienteId+conta.id na chave)");
    ok("cache por (clienteId, conta.id, de, ate); 2ª igual não chama; período/conta/cliente diferentes chamam");
  }

  {
    const relogio = criarRelogio();
    let falhar = true;
    const { service, registro } = criarServico({
      relogio,
      responder: () => {
        if (falhar) return { ok: false, status: 400, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
        return pagina([], 0);
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "ML_RECUSOU", "falha 400");
    assert.strictEqual(registro.chamadas.length, 1, "400 não retenta");
    falhar = false;
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(r.ok, true, "depois da falha, sucesso");
    assert.strictEqual(registro.chamadas.length, 2, "falha não foi cacheada");
    ok("erro (400) não é cacheado");
  }

  {
    const relogio = criarRelogio();
    const { service, registro } = criarServico({
      relogio,
      responder: () => pagina([], 0),
    });
    await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 1);
    relogio.t = AGORA + 5 * 60 * 1000 - 1;
    await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 1, "ainda válido antes de 5 min");
    relogio.t = AGORA + 5 * 60 * 1000;
    await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 2, "expira após 5 min (relógio injetado)");
    ok("cache expira aos 5 min (fronteira exata)");
  }

  {
    const { service, registro } = criarServico({ responder: () => pagina([], 0) });
    for (let i = 1; i <= 200; i += 1) {
      await service.desempenho({ ...CONTA, id: i }, PERIODO1);
    }
    assert.strictEqual(registro.chamadas.length, 200, "200 entradas distintas");
    await service.desempenho({ ...CONTA, id: 1 }, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 200, "id 1 ainda em cache (hit toca LRU)");
    await service.desempenho({ ...CONTA, id: 201 }, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 201, "201ª entrada nova");
    await service.desempenho({ ...CONTA, id: 1 }, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 201, "id 1 foi tocado e ficou (MRU)");
    await service.desempenho({ ...CONTA, id: 2 }, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 202, "id 2 foi o mais antigo e saiu (LRU)");
    await service.desempenho({ ...CONTA, id: 201 }, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 202, "id 201 continua em cache");
    ok("limite 200 entradas com LRU simples");
  }

  {
    const { service, registro } = criarServico({
      deps: { maxPaginas: 1 },
      responder: () => pagina(pedidosQtd("p", 50, "K", 1), 120),
    });
    const r1 = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(r1.parcial, true, "parcial");
    const r2 = await service.desempenho(CONTA, PERIODO1);
    assert.deepStrictEqual(r2, r1, "parcial cacheada devolve igual");
    assert.strictEqual(registro.chamadas.length, 1, "resposta parcial É cacheada");
    ok("resposta parcial é cacheada (como hoje)");
  }

  {
    const { service, registro } = criarServico({ responder: () => pagina([], 0) });
    const diag1 = await service.desempenho(CONTA, { ...PERIODO1, diagnostico: true });
    assert.ok(diag1 && diag1.diagnostico && typeof diag1.diagnostico === "object", "diagnóstico presente");
    assert.strictEqual(registro.chamadas.length, 1, "diagnóstico lê ao vivo (1 chamada)");
    const normal = await service.desempenho(CONTA, PERIODO1);
    assert.ok(!("diagnostico" in normal), "diagnóstico não gravou cache para a resposta normal");
    assert.strictEqual(registro.chamadas.length, 2, "resposta normal leu de novo (diagnóstico não gravou cache)");
    const normalCache = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(registro.chamadas.length, 2, "normal agora em cache");
    assert.deepStrictEqual(normalCache, normal);
    const diag2 = await service.desempenho(CONTA, { ...PERIODO1, diagnostico: true });
    assert.ok(diag2 && diag2.diagnostico, "diagnóstico sempre presente");
    assert.strictEqual(registro.chamadas.length, 3, "diagnóstico NÃO lê cache (leu ao vivo de novo)");
    ok("diagnóstico NÃO lê nem grava cache (normal usa cache, diagnóstico sempre ao vivo)");
  }

  // ── 5. Diagnóstico ──
  console.log("\n▸ 5. diagnóstico: contadores, chaves só nomes, amostras ≤10, sem PII/ids e não-admin sem o campo");
  {
    const ordens = [];
    for (let i = 0; i < 10; i += 1) {
      const idCupom = String(55000001 + i);
      ordens.push({
        id: 9000001 + i,
        status: "paid",
        date_created: `2026-12-07T10:0${i}:00.000-03:00`,
        buyer: { nickname: `COMPRADOR-SIGILOSO-${i}`, email: `sigilo${i}@exemplo.invalid`, phone: "11999990000", address: "RUA-SECRETA-" + i },
        nickname: "APELIDO-NAO-VAZAR",
        email: "ORDENADOR@EXEMPLO.INVALID",
        address: "ENDERECO-NAO-VAZAR",
        phone: "00000000000",
        order_items: [{ item: { id: "MLB-ITEM-NAO-VAZAR" }, quantity: 1 }],
        coupon: { id: idCupom, amount: 10 + i },
        payments: [{
          id: 8800001 + i,
          status: "approved",
          coupon_id: idCupom,
          coupon_amount: 10 + i,
          buyer: "COMPRADOR-PAYMENT-NAO-VAZAR",
          email: "p@x.invalid",
          phone: "123456",
          address: "RUA-PAYMENT-NAO-VAZAR",
        }],
        total_amount: 100 + i,
      });
    }
    ordens.push({
      id: 9000011, status: "paid", date_created: "2026-12-07T11:00:00.000-03:00",
      coupon: { id: null, amount: 3 }, payments: [],
    });
    ordens.push({
      id: 9000012, status: "paid", date_created: "2026-12-07T11:05:00.000-03:00",
      coupon: null,
      payments: [{ id: 8800012, status: "approved", coupon_id: "PAYONLY1", coupon_amount: 2 }],
    });
    ordens.push({
      id: 9000013, status: "cancelled", date_created: "2026-12-07T11:10:00.000-03:00",
      coupon: { id: "5513", amount: 9 },
    });
    ordens.push({
      id: 9000014, status: "invalid", date_created: "2026-12-07T11:15:00.000-03:00",
      coupon: { id: "5514", amount: 8 },
    });
    const { service, registro } = criarServico({
      responder: () => pagina(ordens, ordens.length),
    });
    const r = await service.desempenho(CONTA, { ...PERIODO1, diagnostico: true });
    assert.deepStrictEqual(Object.keys(r), [
      "ok", "marketplace", "disponivel", "periodo", "por_cupom", "total",
      "parcial", "avisos", "regra_cancelados", "diagnostico",
    ], "resposta ganha diagnostico no fim");
    assert.strictEqual(registro.chamadas.length, 1);
    const diag = r.diagnostico;
    assert.deepStrictEqual(Object.keys(diag), [
      "pedidos_lidos", "paginas", "janelas", "primeiro_date_created", "ultimo_date_created",
      "com_order_coupon", "com_payment_coupon", "com_desconto_sem_id", "ignorados_status",
      "chaves_coupon", "chaves_payment0", "amostras",
    ], "campos exatos do diagnóstico");
    assert.strictEqual(diag.pedidos_lidos, 14, "pedidos distintos lidos");
    assert.strictEqual(diag.paginas, 1, "páginas");
    assert.deepStrictEqual(diag.janelas, { lidas: 1, completas: 1, incompletas: 0 }, "janelas");
    assert.strictEqual(diag.primeiro_date_created, "2026-12-07T10:00:00.000-03:00", "primeiro date_created (data/hora, sem id)");
    assert.strictEqual(diag.ultimo_date_created, "2026-12-07T11:15:00.000-03:00", "último date_created (data/hora, sem id)");
    assert.strictEqual(diag.com_order_coupon, 13, "orders com coupon não-nulo (10 + sem_id + cancelled + invalid)");
    assert.strictEqual(diag.com_payment_coupon, 11, "orders com payments[].coupon_id/coupon_amount (10 + pagamento sozinho)");
    assert.strictEqual(diag.com_desconto_sem_id, 1, "orders com desconto sem id (id11)");
    assert.strictEqual(diag.ignorados_status, 2, "cancelled + invalid");
    assert.deepStrictEqual(diag.chaves_coupon, ["amount", "id"], "só nomes dos campos de order.coupon");
    assert.deepStrictEqual(diag.chaves_payment0, ["coupon_amount", "coupon_id", "id", "status"], "só nomes dos campos de payments[0], sem buyer/email/phone/address");
    assert.strictEqual(diag.amostras.length, 10, "no máximo 10 amostras");
    for (const amostra of diag.amostras) {
      assert.deepStrictEqual(Object.keys(amostra).sort(), ["coupon_amount", "coupon_id", "payment_coupon_amount", "payment_coupon_id"], "amostra só com os 4 campos");
    }
    assert.deepStrictEqual(diag.amostras[0], {
      coupon_id: "55000001", coupon_amount: 10, payment_coupon_id: "55000001", payment_coupon_amount: 10,
    });
    assert.deepStrictEqual(diag.amostras[9], {
      coupon_id: "55000010", coupon_amount: 19, payment_coupon_id: "55000010", payment_coupon_amount: 19,
    });

    const texto = JSON.stringify(diag);
    assert.ok(!/buyer|nickname|email|address|phone/i.test(texto), "diagnóstico sem PII (buyer/nickname/email/address/phone): " + texto);
    for (let i = 1; i <= 14; i += 1) {
      assert.ok(!texto.includes(String(9000000 + i)), `diagnóstico não pode conter id de pedido 90000${i}`);
    }
    for (let i = 1; i <= 12; i += 1) {
      assert.ok(!texto.includes(String(8800000 + i)), `diagnóstico não pode conter id de pagamento 88000${i}`);
    }
    assert.ok(!texto.includes("COMPRADOR-SIGILOSO") && !texto.includes("RUA-SECRETA") && !texto.includes("APELIDO-NAO-VAZAR") && !texto.includes("MLB-ITEM-NAO-VAZAR"), "sem valores de comprador/endereço/itens");
    assert.ok(!texto.includes("COMPRADOR-PAYMENT-NAO-VAZAR") && !texto.includes("RUA-PAYMENT-NAO-VAZAR"), "sem valores PII de payments");

    const normal = await service.desempenho(CONTA, PERIODO1);
    assert.ok(!("diagnostico" in normal), "sem ?diagnostico, campo ausente");
    assert.strictEqual(normal.total.desconto_periodo, 150, "números: 145 (10..19) + 3 + 2");
    assert.strictEqual(normal.total.pedidos_periodo, 12, "10 + sem_id + payment-only");
    assert.strictEqual(Object.keys(normal.por_cupom).length, 11, "10 ids + PAYONLY1 (sem_id não vira chave)");
    ok("diagnóstico: contadores exatos, janelas, chaves só nomes, amostras ≤10 com 4 campos e zero PII/ids de pedido/pagamento");
  }

  // ── 6. Erros ──
  console.log("\n▸ 6. erros: 401 → ML_SEM_GRANT; 5xx/timeout → MARKETPLACE_INDISPONIVEL; sem corpo cru/token");
  {
    const { service, registro } = criarServico({
      responder: () => ({ ok: false, status: 401, data: { message: MARCADOR, access_token: TOKEN_FALSO } }),
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "ML_SEM_GRANT", "401");
    assert.strictEqual(registro.chamadas.length, 1, "401 não retenta");
    assert.ok(!String(err.stack || "").includes(TOKEN_FALSO), "stack sem token");
    ok("401 → ML_SEM_GRANT (424) em 1 chamada, sem token/corpo cru");
  }

  {
    const { service, registro } = criarServico({
      responder: () => ({ ok: false, status: 503, data: { message: MARCADOR, access_token: TOKEN_FALSO } }),
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "503");
    assert.strictEqual(registro.chamadas.length, 4, "5xx tenta 4 vezes");
    assert.deepStrictEqual(registro.sleep, [1000, 2000, 4000], "backoff 1s/2s/4s com jitter 0");
    assert.ok(!String(err.stack || "").includes(MARCADOR), "stack sem corpo cru");
    ok("5xx → 4 tentativas com backoff e MARKETPLACE_INDISPONIVEL sem vazar corpo/token");
  }

  {
    function fakeTimeout() {
      return Object.assign(new Error(`timeout ${MARCADOR} ${TOKEN_FALSO}`), { name: "MlTimeoutError", code: "ML_TIMEOUT" });
    }
    const { service, registro } = criarServico({
      responder: () => { throw fakeTimeout(); },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "timeout");
    assert.strictEqual(registro.chamadas.length, 4, "timeout transitório tenta 4 vezes");
    assert.deepStrictEqual(registro.sleep, [1000, 2000, 4000]);
    assert.ok(!String(err.stack || "").includes(MARCADOR), "stack sem mensagem original");
    ok("timeout (MlTimeoutError) → retry limitado e MARKETPLACE_INDISPONIVEL sem vazar token");
  }

  {
    let penduradas = 0;
    const mlFetch = () => { penduradas += 1; return new Promise(() => {}); };
    const service = createCuponsMlDesempenho({
      mlFetch,
      resolverContextoMl: async () => ({ mlUserId: "123" }),
      agora: () => AGORA,
      timeoutMs: 15,
      tentativasMax: 2,
      sleep: async () => {},
    });
    const inicio = Date.now();
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    const decorrido = Date.now() - inicio;
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "timeout por chamada");
    assert.strictEqual(penduradas, 2, "2 tentativas, cada uma cortada pelo timeoutMs");
    assert.ok(decorrido < 2000, `timeout por chamada corta rápido (${decorrido}ms)`);
    ok("timeout por chamada corta mlFetch pendurado (não pendura a requisição)");
  }

  {
    const { service, registro } = criarServico({
      responder: () => ({ ok: false, status: 403, data: { message: MARCADOR } }),
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "ML_RECUSOU", "403");
    assert.strictEqual(registro.chamadas.length, 1, "4xx (não 401) não retenta");
    ok("403/4xx (≠401) → ML_RECUSOU em 1 chamada");
  }

  {
    let tentativa = 0;
    const { service, registro } = criarServico({
      responder: () => {
        tentativa += 1;
        if (tentativa === 1) return { ok: false, status: 429, data: null, retryAfter: 2 };
        return pagina([], 0);
      },
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(registro.chamadas.length, 2, "429 tenta de novo 1x");
    assert.deepStrictEqual(registro.sleep, [2000], "respeita retryAfter");
    ok("429 respeita retryAfter e tenta de novo (limitado)");
  }

  {
    const { service, registro } = criarServico({
      resolver: async () => {
        throw Object.assign(new Error(`grant ${MARCADOR} ${TOKEN_FALSO}`), { code: "ML_GRANT_REVOKED", status: 424 });
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "ML_SEM_GRANT", "resolver grant revogado");
    assert.strictEqual(registro.chamadas.length, 0, "sem chamar mlFetch sem grant");
    ok("grant revogado/ausente no resolvedor → ML_SEM_GRANT sem chamar ML");
  }

  {
    const { service, registro } = criarServico({ resolver: async () => ({}) });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "ML_SEM_GRANT", "resolver sem mlUserId");
    assert.strictEqual(registro.chamadas.length, 0);
    ok("resolvedor sem mlUserId → ML_SEM_GRANT");
  }

  {
    const { service, registro } = criarServico({
      resolver: async () => {
        throw new CuponsError("ERRO_INTERNO", { message: `vazou ${MARCADOR} ${TOKEN_FALSO}`, status: 500 });
      },
    });
    const err = await capturar(() => service.desempenho(CONTA, PERIODO1));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "resolver CuponsError com texto cru");
    assert.strictEqual(registro.chamadas.length, 0);
    assert.ok(!String(err.message).includes(MARCADOR), "mensagem padronizada, nunca a do erro original");
    ok("erro inesperado do resolvedor é traduzido sem texto cru/token");
  }

  {
    const { service, registro } = criarServico();
    const err = await capturar(() => service.desempenho(CONTA_SHOPEE, PERIODO1));
    conferirErro(err, "MARKETPLACE_INCORRETO", "conta shopee");
    assert.strictEqual(registro.resolver.length, 0);
    assert.strictEqual(registro.chamadas.length, 0);
    ok("conta não-ML → MARKETPLACE_INCORRETO sem chamadas");
  }

  {
    const { service, registro } = criarServico();
    const err = await capturar(() => service.desempenho(CONTA, { de: "2026-02-30", ate: "2026-12-07" }));
    conferirPeriodo(err, "de", "serviço valida período");
    assert.strictEqual(registro.resolver.length, 0, "período inválido não resolve conta");
    assert.strictEqual(registro.chamadas.length, 0, "período inválido não chama ML");
    ok("serviço valida o período antes de qualquer chamada");
  }

  {
    const registro = { chamadas: [] };
    const service = createCuponsMlDesempenho({
      mlFetch: async (clienteId, path, opcoes) => {
        registro.chamadas.push({ clienteId, path, opcoes });
        return pagina([], 0);
      },
      obterToken: async () => ({ mlUserId: "123", accessToken: TOKEN_FALSO }),
      agora: () => AGORA,
    });
    const r = await service.desempenho(CONTA, PERIODO1);
    assert.strictEqual(r.ok, true, "obterToken como alias do resolvedor");
    assert.strictEqual(registro.chamadas.length, 1);
    assert.ok(!JSON.stringify(r).includes(TOKEN_FALSO), "resposta sem token");
    assert.strictEqual(typeof cuponsMlDesempenho.desempenho, "function", "instância padrão preguiçosa exportada");
    ok("obterToken injetável + instância padrão exportada; resposta sem token");
  }

  console.log("\n✓ cuponsMlDesempenho: todos os testes passaram");
})().catch((err) => {
  console.error("\nFALHOU:", (err && err.stack) || err);
  process.exit(1);
});
