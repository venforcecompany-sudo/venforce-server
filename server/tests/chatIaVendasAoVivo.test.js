// server/tests/chatIaVendasAoVivo.test.js
//
// Reader de pedidos AO VIVO do Mercado Livre para as tools de vendas do Chat de
// IA. Sem rede e sem Postgres: `mlFetch`/`fetchAllOrders` são fakes e o pool é
// sabotado para provar que o caminho ao vivo não toca o banco.
//
// Cobre: paginação/completude, recorte pelo dia LITERAL, paridade com a
// normalização da Central, teto de páginas, prazo, 403/429, cache por dia
// (hoje 3 min × passado 30 min), cliente sem conta e blocos de 7 dias.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";

const assert = require("assert");
const pool = require("../config/database");
const { createFullCache } = require("../services/full/fullCache");
const {
  carregarPedidosAoVivo,
  normalizarPedidosAoVivo,
  _limparCache,
} = require("../services/chatIa/readers/vendasAoVivo");
const { buildMotorFromOrders } = require("../services/centralVendas/centralVendasSyncService");
const { buildPayloadFromRange } = require("../services/centralVendas/centralVendasService");
const { totaisDoPeriodo } = require("../services/inicioService");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

const CLIENTE = { id: 1, slug: "cli-1" };
// Formato REAL entregue pelo núcleo (autorizacaoChat.listarContasMeli).
const CONTA = { id: 101, nome: "Loja Um", externalAccountId: "555", principal: true };

function item({ mlb = "MLB1", titulo = "Produto", quantidade = 1, preco = 10, tarifa = 1 } = {}) {
  return {
    item: { id: mlb, title: titulo, seller_sku: `SKU-${mlb}` },
    quantity: quantidade,
    unit_price: preco,
    sale_fee: tarifa,
  };
}

function pedido({ id, data, status = "paid", itens = null }) {
  return {
    id,
    date_created: data,
    status,
    order_items: itens || [item()],
  };
}

// Fake de /orders/search: pagina o dataset e respeita a janela pedida (com a
// folga de ±3h que o sync da Central usa), como o ML real faria.
function criarMlPaginas(orders, { respostaForcada = null } = {}) {
  const chamadas = [];
  async function fake(clienteId, path, options = {}) {
    chamadas.push({ clienteId, path, options });
    if (respostaForcada) return respostaForcada(chamadas.length);
    assert.ok(String(path).startsWith("/orders/search?"), `esperava /orders/search, veio ${path}`);
    const qs = new URLSearchParams(String(path).split("?")[1]);
    const de = Date.parse(qs.get("order.date_created.from"));
    const ate = Date.parse(qs.get("order.date_created.to"));
    const offset = Number(qs.get("offset") || 0);
    const limite = Number(qs.get("limit") || 50);
    const naJanela = orders.filter((o) => {
      const t = Date.parse(o.date_created);
      return Number.isFinite(t) && t >= de && t <= ate;
    });
    return {
      ok: true,
      status: 200,
      data: { paging: { total: naJanela.length }, results: naJanela.slice(offset, offset + limite) },
    };
  }
  return { fake, chamadas };
}

function criarRelogio(inicialIso) {
  let agora = Date.parse(inicialIso);
  return {
    agora: () => agora,
    avancarMs: (ms) => { agora += ms; },
  };
}

function cachesDoRelogio(relogio) {
  return {
    cacheHoje: createFullCache({ successTtlMs: 3 * 60 * 1000, nowFn: () => relogio.agora() }),
    cachePassado: createFullCache({ successTtlMs: 30 * 60 * 1000, nowFn: () => relogio.agora() }),
  };
}

function semMs(relogio) {
  return { agora: relogio.agora, sleepFn: async () => {} };
}

async function run() {
  const original = pool.query;
  // Qualquer query no caminho ao vivo é bug: o reader não usa banco.
  pool.query = async () => { throw new Error("o caminho ao vivo não deve consultar o banco"); };

  try {
    _limparCache();

    // ── 1. 3 dias, 120 pedidos, 3 páginas ───────────────────────────────────
    {
      const dias = ["2026-12-01", "2026-12-02", "2026-12-03"];
      const orders = [];
      let n = 0;
      for (const dia of dias) {
        for (let i = 0; i < 40; i += 1) {
          orders.push(pedido({ id: `P${(n += 1)}`, data: `${dia}T12:00:00.000-03:00` }));
        }
      }
      const { fake, chamadas } = criarMlPaginas(orders);
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: dias[0], ate: dias[2] }], hoje: "2026-12-03" },
        { mlFetch: fake, ...semMs(relogio), ...cachesDoRelogio(relogio) }
      );
      ok("1: 120 pedidos em 3 páginas = 3 chamadas", chamadas.length === 3);
      ok("1: paginas conta só as chamadas reais", r.paginas === 3);
      ok("1: diasCobertos = 3 dias", JSON.stringify(r.diasCobertos) === JSON.stringify(dias));
      ok("1: incompleto false", r.incompleto === false && r.motivoIncompleto === null);
      ok("1: todos os 120 pedidos normalizados", r.pedidos.length === 120);
      ok("1: semDado vazio", r.semDado.length === 0);
      ok("1: consultadoEm em ISO", /^\d{4}-\d{2}-\d{2}T/.test(String(r.consultadoEm)));
    }

    // ── 2. Recorte pelo dia LITERAL de date_created ─────────────────────────
    {
      const orders = [
        pedido({ id: "A", data: "2026-12-02T23:30:00.000-04:00" }), // literal 02/12
        pedido({ id: "D", data: "2026-12-02T10:00:00.000-03:00" }), // literal 02/12
        pedido({ id: "B", data: "2026-12-03T01:00:00.000-03:00" }), // folga, literal 03/12
        pedido({ id: "C", data: "2026-12-01T22:00:00.000-03:00" }), // folga, literal 01/12
      ];
      const { fake } = criarMlPaginas(orders);
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-12-02", ate: "2026-12-02" }], hoje: "2026-12-03" },
        { mlFetch: fake, ...semMs(relogio), ...cachesDoRelogio(relogio) }
      );
      ok("2: só os 2 pedidos do dia literal", r.pedidos.map((p) => p.id).join(",") === "A,D");
      ok("2: 02/12 23:30-04:00 continua em 02/12", r.pedidos.every((p) => p.data === "2026-12-02"));
      ok("2: pedidos da folga foram descartados", !r.pedidos.some((p) => p.id === "B" || p.id === "C"));
      ok("2: dia coberto é só o do segmento", JSON.stringify(r.diasCobertos) === '["2026-12-02"]');
    }

    // ── 3. PARIDADE com o caminho da Central ────────────────────────────────
    {
      const orders = [
        pedido({
          id: "P1",
          data: "2026-12-01T10:00:00.000-03:00",
          itens: [
            item({ mlb: "MLB1", quantidade: 3, preco: 10, tarifa: 1 }),
            item({ mlb: "MLB2", quantidade: 1, preco: 20, tarifa: 2 }),
          ],
        }),
        pedido({ id: "P2", data: "2026-12-01T11:00:00.000-03:00", status: "cancelled" }),
        pedido({ id: "P3", data: "2026-12-02T09:00:00.000-03:00", itens: [item({ mlb: "MLB3", preco: 10, tarifa: 1 })] }),
      ];

      const aoVivo = normalizarPedidosAoVivo(orders, { clienteSlug: CLIENTE.slug });
      const tAoVivo = totaisDoPeriodo(aoVivo);

      const motor = buildMotorFromOrders({
        orders,
        costMap: new Map(),
        clienteSlug: CLIENTE.slug,
        competencia: "2026-12",
        ordersContexto: orders,
      });
      const payload = buildPayloadFromRange(
        CLIENTE,
        { dateFrom: "2026-12-01", dateTo: "2026-12-02" },
        { importacao: {}, pedidos: motor.pedidos, itens: motor.itens, componentes: motor.componentes }
      );
      const tCentral = totaisDoPeriodo(payload.pedidos);

      ok("3: normalização marca fonte ao_vivo", aoVivo.every((p) => p.fonte === "ao_vivo"));
      ok("3: pedido com 2 itens preservado", aoVivo.find((p) => p.id === "P1").itens.length === 2);
      ok("3: paridade faturamento", tAoVivo.faturamento === tCentral.faturamento && tAoVivo.faturamento === 60);
      ok("3: paridade vendas", tAoVivo.vendas === tCentral.vendas && tAoVivo.vendas === 2);
      ok("3: paridade unidades (qtd 3 incluída)", tAoVivo.unidades === tCentral.unidades && tAoVivo.unidades === 5);
      ok("3: paridade canceladas", tAoVivo.canceladas === tCentral.canceladas && tAoVivo.canceladas === 1);
      ok("3: paridade faturamentoCalculado", tAoVivo.faturamentoCalculado === tCentral.faturamentoCalculado);
    }

    // ── 4. Teto de páginas ──────────────────────────────────────────────────
    {
      const diasBloco1 = ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"];
      const diasBloco2 = ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"];
      const diasBloco3 = ["2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
      const orders = [];
      for (let i = 0; i < 60; i += 1) {
        orders.push(pedido({ id: `B1-${i}`, data: `${diasBloco1[i % 7]}T12:00:00.000-03:00` }));
      }
      // 250 pedidos = 5 páginas do bloco 2, se o teto deixasse.
      for (let i = 0; i < 250; i += 1) {
        orders.push(pedido({ id: `B2-${i}`, data: `${diasBloco2[i % 7]}T12:00:00.000-03:00` }));
      }
      for (let i = 0; i < 10; i += 1) {
        orders.push(pedido({ id: `B3-${i}`, data: `${diasBloco3[i % 7]}T12:00:00.000-03:00` }));
      }
      const { fake, chamadas } = criarMlPaginas(orders);
      const relogio = criarRelogio("2026-12-10T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-11-20", ate: "2026-12-10" }], hoje: "2026-12-10" },
        { mlFetch: fake, maxPaginas: 2, ...semMs(relogio), ...cachesDoRelogio(relogio) }
      );
      ok("4: parou no teto de 2 chamadas", chamadas.length === 2 && r.paginas === 2);
      ok("4: incompleto true", r.incompleto === true);
      ok("4: motivo do limite", r.motivoIncompleto === "limite de pedidos da consulta ao vivo");
      ok("4: bloco anterior completo continua valendo", JSON.stringify(r.diasCobertos) === JSON.stringify(diasBloco1));
      ok("4: pedidos só do bloco completo", r.pedidos.length === 60 && r.pedidos.every((p) => p.id.startsWith("B1-")));
      ok("4: bloco que falhou e os seguintes em semDado", JSON.stringify(r.semDado) === JSON.stringify([
        { de: "2026-11-27", ate: "2026-12-03", motivo: "limite de pedidos da consulta ao vivo" },
        { de: "2026-12-04", ate: "2026-12-10", motivo: "limite de pedidos da consulta ao vivo" },
      ]));
      ok("4: nenhum pedido do bloco incompleto", !r.pedidos.some((p) => p.id.startsWith("B2-") || p.id.startsWith("B3-")));
    }

    // ── 5. Prazo total ──────────────────────────────────────────────────────
    {
      const fake = () => new Promise(() => {});
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const inicioReal = Date.now();
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-12-03", ate: "2026-12-03" }], hoje: "2026-12-03" },
        { mlFetch: fake, prazoMs: 50, ...semMs(relogio), ...cachesDoRelogio(relogio) }
      );
      const decorrido = Date.now() - inicioReal;
      ok("5: prazo estourado sem travar", decorrido < 2000);
      ok("5: incompleto true por prazo", r.incompleto === true && /não respondeu a tempo/i.test(r.motivoIncompleto));
      ok("5: dia em semDado", r.semDado.length === 1 && r.semDado[0].de === "2026-12-03");
      ok("5: nenhum pedido inventado", r.pedidos.length === 0 && r.diasCobertos.length === 0);
    }

    // ── 6. 403 sem lançar; 429 com retry ────────────────────────────────────
    {
      const fake403 = async () => ({ ok: false, status: 403, data: { error: "forbidden" } });
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-12-02", ate: "2026-12-02" }], hoje: "2026-12-03" },
        { mlFetch: fake403, ...semMs(relogio), ...cachesDoRelogio(relogio) }
      );
      ok("6: 403 não lança", r.pedidos.length === 0);
      ok("6: 403 vira semDado com motivo de acesso", r.semDado.length === 1 && /acesso|permiss/i.test(r.semDado[0].motivo));
      ok("6: 403 marca incompleto", r.incompleto === true);
    }
    {
      let tentativas = 0;
      let sleeps = 0;
      const fake429 = async () => {
        tentativas += 1;
        if (tentativas === 1) return { ok: false, status: 429, data: {}, retryAfter: null };
        return { ok: true, status: 200, data: { paging: { total: 0 }, results: [] } };
      };
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-12-02", ate: "2026-12-02" }], hoje: "2026-12-03" },
        {
          mlFetch: fake429,
          agora: relogio.agora,
          sleepFn: async () => { sleeps += 1; },
          ...cachesDoRelogio(relogio),
        }
      );
      ok("6: 429 tentou de novo (sleepFn chamado)", tentativas === 2 && sleeps === 1);
      ok("6: depois do retry o dia foi coberto", r.incompleto === false && r.diasCobertos.length === 1);
    }
    {
      // Sem sleepFn injetado: o backoff padrão precisa morrer junto com o
      // prazo do bloco. Hoje o retry esperaria 30 s num timer sem cancelamento.
      let chamadas = 0;
      const fake429Longo = async () => {
        chamadas += 1;
        return { ok: false, status: 429, data: {}, retryAfter: 30 };
      };
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const inicioReal = Date.now();
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-12-02", ate: "2026-12-02" }], hoje: "2026-12-03" },
        { mlFetch: fake429Longo, agora: relogio.agora, prazoMs: 50, ...cachesDoRelogio(relogio) }
      );
      const decorrido = Date.now() - inicioReal;
      const chamadasNaVolta = chamadas;
      ok("6: 429 com Retry-After 30 respeita o prazo (sem travar)", decorrido < 1000 && r.incompleto === true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      ok("6: backoff abortado não tenta outra página", chamadas === chamadasNaVolta);
    }

    // ── 7. Cache por dia (hoje 3 min × passado 30 min) ──────────────────────
    {
      const relogio = criarRelogio("2026-12-03T12:00:00.000Z");
      const caches = cachesDoRelogio(relogio);
      const orders = [
        pedido({ id: "ONTEM", data: "2026-12-02T12:00:00.000-03:00" }),
        pedido({ id: "HOJE", data: "2026-12-03T09:00:00.000-03:00" }),
      ];
      const { fake, chamadas } = criarMlPaginas(orders);
      const deps = { mlFetch: fake, ...semMs(relogio), ...caches };
      const segmentos = [{ de: "2026-12-02", ate: "2026-12-03" }];

      const r1 = await carregarPedidosAoVivo({ cliente: CLIENTE, conta: CONTA, segmentos, hoje: "2026-12-03" }, deps);
      const chamadasApos1 = chamadas.length;
      const r2 = await carregarPedidosAoVivo({ cliente: CLIENTE, conta: CONTA, segmentos, hoje: "2026-12-03" }, deps);
      ok("7: 1ª carga consultou o ML", chamadasApos1 === 1 && r1.pedidos.length === 2);
      ok("7: 2ª chamada idêntica não consulta o ML", chamadas.length === chamadasApos1);
      ok("7: cache preserva pedidos e consultadoEm", r2.pedidos.length === 2 && r2.consultadoEm === r1.consultadoEm);

      relogio.avancarMs(3 * 60 * 1000 + 1000);
      const r3 = await carregarPedidosAoVivo({ cliente: CLIENTE, conta: CONTA, segmentos, hoje: "2026-12-03" }, deps);
      ok("7: hoje expira em 3 min + 1 s (só ele é reconsultado)", chamadas.length === chamadasApos1 + 1);
      ok("7: passado em cache continua servindo no dia seguinte", JSON.stringify(r3.diasCobertos) === '["2026-12-02","2026-12-03"]');

      relogio.avancarMs((26 * 60 - 1) * 1000); // 29 min desde a 1ª chamada
      const r4 = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-12-02", ate: "2026-12-02" }], hoje: "2026-12-03" },
        deps
      );
      ok("7: passado ainda vale aos 29 min", chamadas.length === chamadasApos1 + 1 && r4.pedidos.length === 1);

      // Os caches PADRÃO (sem injeção) também seguem o `agora` injetado.
      _limparCache();
      {
        const relogioPadrao = criarRelogio("2026-12-03T12:00:00.000Z");
        const ml = criarMlPaginas([pedido({ id: "T", data: "2026-12-03T09:00:00.000-03:00" })]);
        const depsPadrao = { mlFetch: ml.fake, agora: relogioPadrao.agora, sleepFn: async () => {} };
        const args = {
          cliente: CLIENTE,
          conta: CONTA,
          segmentos: [{ de: "2026-12-03", ate: "2026-12-03" }],
          hoje: "2026-12-03",
        };
        await carregarPedidosAoVivo(args, depsPadrao);
        await carregarPedidosAoVivo(args, depsPadrao);
        ok("7: cache padrão não reconsulta", ml.chamadas.length === 1);
        relogioPadrao.avancarMs(3 * 60 * 1000 + 1000);
        await carregarPedidosAoVivo(args, depsPadrao);
        ok("7: cache padrão de hoje expira com agora + 3min1s", ml.chamadas.length === 2);
      }
      _limparCache();
    }

    // ── 8. Conta no formato do núcleo; sem conta / sem seller ───────────────
    {
      // O núcleo entrega { id, nome, externalAccountId, principal } — o reader
      // NÃO pode exigir snake_case, senão todo dia ao vivo vira sem_dado.
      const contaNucleo = { id: 41, nome: "Loja", externalAccountId: "123", principal: true };
      const ml = criarMlPaginas([pedido({ id: "P1", data: "2026-12-03T10:00:00.000-03:00" })]);
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: contaNucleo, segmentos: [{ de: "2026-12-03", ate: "2026-12-03" }], hoje: "2026-12-03" },
        { mlFetch: ml.fake, ...semMs(relogio), ...cachesDoRelogio(relogio) }
      );
      const qs = ml.chamadas.length ? new URLSearchParams(String(ml.chamadas[0].path).split("?")[1]) : null;
      ok("8: conta do núcleo consulta o seller externalAccountId", ml.chamadas.length === 1 && ml.chamadas[0].options.mlUserId === "123");
      ok("8: seller na query é externalAccountId", qs && qs.get("seller") === "123");
      ok("8: dia coberto sem semDado", r.diasCobertos.length === 1 && r.semDado.length === 0 && r.pedidos.length === 1);
    }
    {
      let chamadas = 0;
      const fake = async () => { chamadas += 1; return { ok: true, status: 200, data: { paging: { total: 0 }, results: [] } }; };
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const deps = { mlFetch: fake, ...semMs(relogio), ...cachesDoRelogio(relogio) };
      const segmentos = [{ de: "2026-12-02", ate: "2026-12-03" }];
      const semConta = await carregarPedidosAoVivo({ cliente: CLIENTE, conta: null, segmentos, hoje: "2026-12-03" }, deps);
      const semSeller = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: { id: 101, nome: "Loja" }, segmentos, hoje: "2026-12-03" },
        deps
      );
      const motivo = "Cliente sem conta do Mercado Livre conectada.";
      ok("8: sem conta → semDado com o motivo do contrato", semConta.semDado.length === 1 && semConta.semDado[0].motivo === motivo);
      ok("8: conta sem seller → mesmo motivo", semSeller.semDado.length === 1 && semSeller.semDado[0].motivo === motivo);
      ok("8: zero chamadas ao ML", chamadas === 0);
      ok("8: zero pedidos/dias", semConta.pedidos.length === 0 && semConta.diasCobertos.length === 0);
    }
    {
      // Compatibilidade: conta no formato antigo (snake_case) segue aceita.
      const ml = criarMlPaginas([]);
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        {
          cliente: CLIENTE,
          conta: { id: 102, external_account_id: "556" },
          segmentos: [{ de: "2026-12-02", ate: "2026-12-02" }],
          hoje: "2026-12-03",
        },
        { mlFetch: ml.fake, ...semMs(relogio), ...cachesDoRelogio(relogio) }
      );
      ok("8: fallback external_account_id continua aceito", ml.chamadas.length === 1
        && ml.chamadas[0].options.mlUserId === "556" && r.diasCobertos.length === 1);
    }

    // ── 9. Só leitura: GET e nenhuma query ──────────────────────────────────
    {
      const orders = [pedido({ id: "P1", data: "2026-12-03T10:00:00.000-03:00" })];
      const { fake, chamadas } = criarMlPaginas(orders);
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-12-03", ate: "2026-12-03" }], hoje: "2026-12-03" },
        { mlFetch: fake, ...semMs(relogio), ...cachesDoRelogio(relogio) }
      );
      ok("9: reader funcionou com o banco sabotado", r.pedidos.length === 1);
      ok("9: todas as chamadas ao ML sem method ou GET", chamadas.length > 0 && chamadas.every((c) => {
        const metodo = c.options && c.options.method;
        return metodo === undefined || String(metodo).toUpperCase() === "GET";
      }));
    }

    // ── 10. Blocos de 7 dias em ordem crescente ─────────────────────────────
    {
      const chamadas = [];
      const fetchFake = async (clienteId, sellerId, de, ate) => {
        chamadas.push({ clienteId, sellerId, de, ate });
        return { data: [], completeness: { complete: true } };
      };
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-11-14", ate: "2026-12-03" }], hoje: "2026-12-03" },
        {
          mlFetch: async () => { throw new Error("não deveria chamar o ML direto"); },
          fetchAllOrders: fetchFake,
          ...semMs(relogio),
          ...cachesDoRelogio(relogio),
        }
      );
      ok("10: 20 dias = 3 chamadas a fetchAllOrders", chamadas.length === 3);
      ok("10: 7 + 7 + 6 dias", JSON.stringify(chamadas.map((c) => [c.de, c.ate])) === JSON.stringify([
        ["2026-11-14", "2026-11-20"],
        ["2026-11-21", "2026-11-27"],
        ["2026-11-28", "2026-12-03"],
      ]));
      ok("10: ordem crescente e conta/seller corretos", chamadas.every((c, i) => c.clienteId === 1 && c.sellerId === "555" && (i === 0 || chamadas[i - 1].ate < c.de)));
      ok("10: 20 dias cobertos e completo", r.diasCobertos.length === 20 && r.incompleto === false);
      ok("10: nenhuma página direta", r.paginas === 0);
    }

    // ── 11. Cancelamento externo (desconexão do SSE) ────────────────────────
    {
      const controle = new AbortController();
      let chamadas = 0;
      const fake = async () => {
        chamadas += 1;
        controle.abort(); // usuário fecha o SSE durante a 1ª página
        return new Promise(() => {});
      };
      const relogio = criarRelogio("2026-12-03T15:00:00.000Z");
      const inicioReal = Date.now();
      const r = await carregarPedidosAoVivo(
        { cliente: CLIENTE, conta: CONTA, segmentos: [{ de: "2026-12-02", ate: "2026-12-03" }], hoje: "2026-12-03" },
        {
          mlFetch: fake,
          signal: controle.signal,
          prazoMs: 2000,
          agora: relogio.agora,
          sleepFn: async () => {},
          ...cachesDoRelogio(relogio),
        }
      );
      const decorrido = Date.now() - inicioReal;
      ok("11: cancelamento externo retorna rápido", decorrido < 1000);
      ok("11: incompleto true com motivo 'consulta cancelada'", r.incompleto === true && r.motivoIncompleto === "consulta cancelada");
      ok("11: dias restantes em semDado", r.semDado.length === 1
        && r.semDado[0].de === "2026-12-02" && r.semDado[0].ate === "2026-12-03"
        && r.semDado[0].motivo === "consulta cancelada");
      ok("11: nada de pedidos/dias/cache do bloco abortado", r.pedidos.length === 0 && r.diasCobertos.length === 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      ok("11: mlFetch não é chamado de novo", chamadas === 1);
    }

    console.log(`\nchatIaVendasAoVivo: ${checks} checks ok`);
  } finally {
    pool.query = original;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
