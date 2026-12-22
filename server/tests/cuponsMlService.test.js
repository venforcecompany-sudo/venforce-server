const assert = require("assert");
const { createCuponsMlService, cuponsMlService } = require("../services/cupons/cuponsMlService");
const { CuponsError, ERROS, MOTIVO_SOMENTE_LEITURA } = require("../services/cupons/cuponsModelo");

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
const ML_USER_ID = "123";
const TOKEN_FALSO = "ACCESS-TOKEN-FALSO-ml-cupons-1234567890";
const MARCADOR = "CORPO-CRU-DO-ML-NAO-PODE-VAZAR-987654";
const TODAS_CHAMADAS = [];

const LISTA_PAGINA_1 = `/seller-promotions/users/${ML_USER_ID}?app_version=v2&limit=50`;
const LISTA_PAGINA_2_OFFSET_3 = `${LISTA_PAGINA_1}&offset=3`;

function detalhePath(id) {
  return `/seller-promotions/promotions/${encodeURIComponent(id)}?promotion_type=SELLER_COUPON_CAMPAIGN&app_version=v2`;
}

const ok = (rotulo) => console.log(`  ✓ ${rotulo}`);

function montarServico(over = {}) {
  const registro = { resolver: [], chamadas: [], sleep: [] };
  const resolver = async (conta) => {
    registro.resolver.push(conta);
    if (over.resolver) return over.resolver(conta, registro);
    return { mlUserId: ML_USER_ID, grant: { access_token: TOKEN_FALSO }, access_token: TOKEN_FALSO };
  };
  const responder = over.responder || (() => ({ ok: true, status: 200, data: { results: [], paging: { total: 0 } } }));
  const mlFetch = async (clienteId, path, opcoes) => {
    const chamada = { clienteId, path, opcoes };
    registro.chamadas.push(chamada);
    TODAS_CHAMADAS.push(chamada);
    return responder({ clienteId, path, opcoes, n: registro.chamadas.length });
  };
  const service = createCuponsMlService({
    mlFetch,
    resolverContextoMl: resolver,
    now: () => 1_800_000_000_000,
    sleep: async (ms) => { registro.sleep.push(ms); },
    ...(over.deps || {}),
  });
  return { service, registro };
}

async function capturar(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
}

function conferirErro(err, code, rotulo, { campo } = {}) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.ok(err instanceof CuponsError, `${rotulo}: CuponsError`);
  assert.strictEqual(err.name, "CuponsError", `${rotulo}: name`);
  assert.strictEqual(err.code, code, `${rotulo}: code`);
  assert.strictEqual(err.status, ERROS[code][0], `${rotulo}: status`);
  assert.strictEqual(err.message, ERROS[code][1], `${rotulo}: mensagem padrão`);
  if (campo) assert.strictEqual(err.campo, campo, `${rotulo}: campo`);
}

function erroContexto(code, status) {
  return Object.assign(new Error(`falha ${code} ${MARCADOR} ${TOKEN_FALSO}`), { code, status });
}

function fakeTimeout() {
  return Object.assign(new Error("timeout simulado"), { name: "MlTimeoutError", code: "ML_TIMEOUT" });
}

function conferirOpcoesPadrao(chamadas) {
  for (const chamada of chamadas) {
    assert.strictEqual(chamada.clienteId, 7, "clienteId");
    assert.deepStrictEqual(Object.keys(chamada.opcoes).sort(), ["mlUserId", "timeoutMs"], "só mlUserId/timeoutMs");
    assert.strictEqual(chamada.opcoes.mlUserId, ML_USER_ID, "mlUserId");
    assert.strictEqual(chamada.opcoes.timeoutMs, 15000, "timeoutMs padrão");
  }
}

function esperadoBase(id, extra) {
  return {
    marketplace: "meli",
    id,
    nome: null,
    codigo: null,
    publico: null,
    escopo: "itens",
    tipo: null,
    valor: null,
    desconto_maximo: null,
    valor_minimo: null,
    orcamento: null,
    saldo: null,
    desconto_concedido: null,
    usos: null,
    limite_usos: null,
    inicio: null,
    fim: null,
    status_origem: null,
    status_exibicao: "desconhecido",
    criado_pela_plataforma: false,
    audiencia: "desconhecida",
    audiencia_origem: null,
    audiencia_bruta: null,
    exclusivo_minha_pagina: null, // ADENDO 4: desconhecida → null
    aplicacao: null,
    renovacao_automatica: null,
    todos_anuncios: null,
    somente_leitura: true,
    motivo_somente_leitura: MOTIVO_SOMENTE_LEITURA.audiencia,
    acoes: [],
    itens_total: null,
    detalhe_completo: false,
    ...extra,
  };
}

(async () => {
  {
    const lista1 = {
      id: "C-MLB1",
      type: "SELLER_COUPON_CAMPAIGN",
      status: "pending",
      name: "Cupom 10%",
      start_date: "2026-12-22T00:00:00.000Z",
      finish_date: "2026-12-31T23:59:59.000Z",
    };
    const outroTipo = { id: "C-MLB9", type: "SELLER_CAMPAIGN", status: "started", name: "Outra campanha" };
    const lista2 = {
      id: "C-MLB2",
      type: "SELLER_COUPON_CAMPAIGN",
      status: "started",
      name: "Cupom 15",
      start_date: "2026-12-20T00:00:00.000Z",
      finish_date: "2026-12-30T23:59:59.000Z",
    };
    const lista3 = { id: "C-MLB3", type: "SELLER_COUPON_CAMPAIGN", status: "finished", name: "Cupom Fim" };
    const lista4 = { id: "C-MLB4", type: "SELLER_COUPON_CAMPAIGN", status: "deleted", name: "Cupom Del" };
    const detalhe1 = {
      id: "C-MLB1",
      type: "SELLER_COUPON_CAMPAIGN",
      sub_type: "FIXED_PERCENTAGE",
      fixed_percentage: 10,
      max_purchase_amount: 50,
      min_purchase_amount: 100,
      budget: 500,
      remaining_budget: 0,
      used_coupons: 0,
      coupon_code: "NICKN10",
      audience_type: "all",
      status: "pending",
      start_date: "2026-12-22T00:00:00.000Z",
      finish_date: "2026-12-31T23:59:59.000Z",
      name: "Cupom 10%",
      raw_marker: MARCADOR,
      access_token: TOKEN_FALSO,
    };
    const detalhe2 = {
      id: "C-MLB2",
      type: "SELLER_COUPON_CAMPAIGN",
      sub_type: "FIXED_AMOUNT",
      fixed_amount: 15,
      min_purchase_amount: 60,
      budget: 300,
      remaining_budget: 120,
      audienceType: "all",
      status: "started",
      start_date: "2026-12-20T00:00:00.000Z",
      finish_date: "2026-12-30T23:59:59.000Z",
      name: "Cupom 15",
      raw_marker: MARCADOR,
    };

    const { service, registro } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: {
              results: [lista1, outroTipo, lista2],
              paging: { offset: 0, limit: 50, total: 5 },
              raw_marker: MARCADOR,
              access_token: TOKEN_FALSO,
            },
          };
        }
        if (path === LISTA_PAGINA_2_OFFSET_3) {
          return {
            ok: true,
            status: 200,
            data: { results: [lista3, lista4], paging: { offset: 3, limit: 50, total: 5 } },
          };
        }
        if (path === detalhePath("C-MLB1")) return { ok: true, status: 200, data: detalhe1 };
        if (path === detalhePath("C-MLB2")) return { ok: true, status: 200, data: detalhe2 };
        throw new Error(`path inesperado: ${path}`);
      },
    });

    const resultado = await service.listar(CONTA);
    assert.strictEqual(registro.resolver.length, 1, "resolvedor chamado 1x");
    assert.strictEqual(resultado.truncado, false, "não truncado");
    assert.deepStrictEqual(resultado.avisos, [], "sem avisos");
    assert.deepStrictEqual(resultado.cupons.map((c) => c.id), ["C-MLB1", "C-MLB2", "C-MLB3", "C-MLB4"], "só cupons, ordem da lista");

    const porId = Object.fromEntries(resultado.cupons.map((c) => [c.id, c]));
    assert.deepStrictEqual(porId["C-MLB1"], esperadoBase("C-MLB1", {
      nome: "Cupom 10%",
      codigo: "NICKN10",
      publico: "com_codigo",
      tipo: "percentual",
      valor: 10,
      desconto_maximo: 50,
      valor_minimo: 100,
      orcamento: 500,
      saldo: 0,
      desconto_concedido: 500,
      usos: 0,
      inicio: "2026-12-22T00:00:00.000Z",
      fim: "2026-12-31T23:59:59.000Z",
      status_origem: "pending",
      status_exibicao: "agendado",
      audiencia: "todos",
      audiencia_origem: "campo",
      exclusivo_minha_pagina: false,
      aplicacao: "codigo",
      somente_leitura: false,
      motivo_somente_leitura: null,
      acoes: ["editar", "excluir"],
      detalhe_completo: true,
    }), "C-MLB1 completo (percentual, com código, saldo 0)");
    assert.deepStrictEqual(porId["C-MLB2"], esperadoBase("C-MLB2", {
      nome: "Cupom 15",
      publico: "todos",
      tipo: "valor",
      valor: 15,
      valor_minimo: 60,
      orcamento: 300,
      saldo: 120,
      desconto_concedido: 180,
      inicio: "2026-12-20T00:00:00.000Z",
      fim: "2026-12-30T23:59:59.000Z",
      status_origem: "started",
      status_exibicao: "ativo",
      audiencia: "todos",
      audiencia_origem: "campo",
      exclusivo_minha_pagina: false,
      somente_leitura: false,
      motivo_somente_leitura: null,
      acoes: ["editar", "encerrar"],
      detalhe_completo: true,
    }), "C-MLB2 completo (valor, sem código, ausentes null)");
    assert.deepStrictEqual(porId["C-MLB3"], esperadoBase("C-MLB3", {
      nome: "Cupom Fim",
      status_origem: "finished",
      status_exibicao: "encerrado",
    }), "C-MLB3 só lista (encerrado)");
    assert.deepStrictEqual(porId["C-MLB4"], esperadoBase("C-MLB4", {
      nome: "Cupom Del",
      status_origem: "deleted",
      status_exibicao: "excluido",
    }), "C-MLB4 só lista (excluído)");

    const chamadasLista = registro.chamadas.filter((c) => c.path.startsWith("/seller-promotions/users/"));
    const chamadasDetalhe = registro.chamadas.filter((c) => c.path.startsWith("/seller-promotions/promotions/"));
    assert.deepStrictEqual(chamadasLista.map((c) => c.path), [LISTA_PAGINA_1, LISTA_PAGINA_2_OFFSET_3], "2 páginas por offset");
    assert.deepStrictEqual(
      chamadasDetalhe.map((c) => c.path).sort(),
      [detalhePath("C-MLB1"), detalhePath("C-MLB2")].sort(),
      "detalhe só para pending/started"
    );
    assert.strictEqual(registro.chamadas.length, 4, "2 páginas + 2 detalhes");
    conferirOpcoesPadrao(registro.chamadas);
    assert.ok(!JSON.stringify(resultado).includes(MARCADOR), "retorno sem corpo cru");
    assert.ok(!JSON.stringify(resultado).includes(TOKEN_FALSO), "retorno sem token");
    ok("listar: 2 páginas por offset, só cupons, detalhe só pending/started, mapeamento e null≠0");
  }

  {
    const token = "tok/abc+=";
    const pagina1 = {
      id: "C-MLB5",
      type: "SELLER_COUPON_CAMPAIGN",
      status: "finished",
      name: "Cinco",
    };
    const pagina2 = {
      id: "C-MLB6",
      type: "SELLER_COUPON_CAMPAIGN",
      status: "finished",
      name: "Seis",
    };
    const url2 = `${LISTA_PAGINA_1}&search_after=${encodeURIComponent(token)}`;
    const { service, registro } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return { ok: true, status: 200, data: { results: [pagina1], paging: { search_after: token } } };
        }
        if (path === url2) {
          return { ok: true, status: 200, data: { results: [pagina2], paging: { total: 2 } } };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    assert.deepStrictEqual(registro.chamadas.map((c) => c.path), [LISTA_PAGINA_1, url2], "search_after na 2ª página");
    assert.ok(registro.chamadas.every((c) => !c.path.includes("offset=")), "sem offset no modo search_after");
    assert.deepStrictEqual(resultado.cupons.map((c) => c.id), ["C-MLB5", "C-MLB6"], "ids");
    assert.strictEqual(resultado.truncado, false, "não truncado");
    assert.deepStrictEqual(resultado.avisos, [], "sem avisos");
    conferirOpcoesPadrao(registro.chamadas);
    ok("listar: paginação por search_after");
  }

  {
    const detalhe7 = {
      id: "C-MLB7",
      type: "SELLER_COUPON_CAMPAIGN",
      status: "pending",
      name: "Sete",
      sub_type: "FIXED_AMOUNT",
      fixed_amount: 5,
    };
    const { service, registro } = montarServico({
      deps: { limiteDetalhes: 1, concorrencia: 2 },
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: {
              results: [
                { id: "C-MLB7", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Sete" },
                { id: "C-MLB8", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Oito" },
              ],
              paging: { total: 2 },
            },
          };
        }
        if (path === detalhePath("C-MLB7")) return { ok: true, status: 200, data: detalhe7 };
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    assert.strictEqual(resultado.truncado, true, "truncado");
    assert.deepStrictEqual(resultado.avisos, ["1 cupom sem detalhe"], "aviso de limite");
    assert.strictEqual(resultado.cupons[0].detalhe_completo, true, "C-MLB7 com detalhe");
    assert.strictEqual(resultado.cupons[1].detalhe_completo, false, "C-MLB8 só lista");
    assert.strictEqual(resultado.cupons[1].nome, "Oito", "C-MLB8 mantém nome da lista");
    assert.strictEqual(resultado.cupons[1].codigo, null, "C-MLB8 sem código");
    assert.strictEqual(resultado.cupons[1].orcamento, null, "C-MLB8 sem orçamento");
    assert.strictEqual(resultado.cupons[1].saldo, null, "C-MLB8 sem saldo");
    assert.strictEqual(resultado.cupons[1].usos, null, "C-MLB8 sem usos");
    const detalhes = registro.chamadas.filter((c) => c.path.startsWith("/seller-promotions/promotions/"));
    assert.deepStrictEqual(detalhes.map((c) => c.path), [detalhePath("C-MLB7")], "só o limite de detalhes");
    ok("listar: limite de detalhes → truncado:true + aviso");
  }

  {
    const lista = [
      { id: "C-MLB10", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Dez" },
      { id: "C-MLB11", type: "SELLER_COUPON_CAMPAIGN", status: "started", name: "Onze" },
      { id: "C-MLB12", type: "SELLER_COUPON_CAMPAIGN", status: "finished", name: "Doze" },
    ];
    const { service, registro } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return { ok: true, status: 200, data: { results: lista, paging: { total: 3 } } };
        }
        if (path === detalhePath("C-MLB10")) throw fakeTimeout();
        if (path === detalhePath("C-MLB11")) {
          return { ok: false, status: 404, data: { message: MARCADOR, access_token: TOKEN_FALSO } };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    assert.strictEqual(resultado.truncado, false, "falha de detalhe não trunca");
    assert.deepStrictEqual(resultado.avisos, ["2 cupons sem detalhe"], "aviso genérico de detalhes falhos");
    assert.strictEqual(resultado.cupons.length, 3, "lista não cai");
    assert.deepStrictEqual(resultado.cupons.map((c) => c.id), ["C-MLB10", "C-MLB11", "C-MLB12"], "ordem mantida");
    assert.strictEqual(resultado.cupons[0].detalhe_completo, false, "C-MLB10 só lista");
    assert.strictEqual(resultado.cupons[0].status_exibicao, "agendado", "C-MLB10 status da lista");
    assert.strictEqual(resultado.cupons[0].nome, "Dez", "C-MLB10 nome da lista");
    assert.strictEqual(resultado.cupons[1].detalhe_completo, false, "C-MLB11 só lista");
    assert.strictEqual(resultado.cupons[1].status_exibicao, "ativo", "C-MLB11 status da lista");
    assert.strictEqual(resultado.cupons[1].publico, null, "C-MLB11 público null");
    assert.strictEqual(resultado.cupons[1].codigo, null, "C-MLB11 código null");
    assert.strictEqual(resultado.cupons[2].detalhe_completo, false, "C-MLB12 sem detalhe");
    assert.strictEqual(resultado.cupons[2].status_exibicao, "encerrado", "C-MLB12 encerrado");
    assert.strictEqual(registro.chamadas.length, 3, "1 página + 2 detalhes");
    assert.ok(!JSON.stringify(resultado).includes(MARCADOR), "sem corpo cru");
    assert.ok(!JSON.stringify(resultado).includes(TOKEN_FALSO), "sem token");
    ok("listar: detalhe que falha (timeout/404) não derruba a lista");
  }

  {
    const lista = [
      { id: "C-MLB20", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Contradito %" },
      { id: "C-MLB21", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Contradito valor" },
    ];
    const { service } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return { ok: true, status: 200, data: { results: lista, paging: { total: 2 } } };
        }
        if (path === detalhePath("C-MLB20")) {
          return {
            ok: true,
            status: 200,
            data: {
              id: "C-MLB20",
              type: "SELLER_COUPON_CAMPAIGN",
              status: "pending",
              name: "Contradito %",
              sub_type: "FIXED_AMOUNT",
              fixed_percentage: 20,
              max_purchase_amount: 80,
              min_purchase_amount: 50,
              budget: 200,
              remaining_budget: 200,
              used_coupons: 0,
            },
          };
        }
        if (path === detalhePath("C-MLB21")) {
          return {
            ok: true,
            status: 200,
            data: {
              id: "C-MLB21",
              type: "SELLER_COUPON_CAMPAIGN",
              status: "pending",
              name: "Contradito valor",
              sub_type: "FIXED_PERCENTAGE",
              fixed_amount: 7,
              max_purchase_amount: 99,
              min_purchase_amount: 30,
              budget: 100,
              remaining_budget: 100,
            },
          };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    assert.strictEqual(resultado.cupons[0].tipo, "percentual", "fixed_percentage presente decide");
    assert.strictEqual(resultado.cupons[0].valor, 20, "valor percentual");
    assert.strictEqual(resultado.cupons[0].desconto_maximo, 80, "desconto máximo do percentual");
    assert.strictEqual(resultado.cupons[1].tipo, "valor", "fixed_amount presente decide");
    assert.strictEqual(resultado.cupons[1].valor, 7, "valor fixo");
    assert.strictEqual(resultado.cupons[1].desconto_maximo, null, "sem desconto máximo no valor");
    ok("mapeamento: campo presente corrige sub_type contraditório");
  }

  {
    const carrinho = {
      id: "C-MLB30",
      type: "SELLER_COUPON_CAMPAIGNS",
      status: "started",
      name: "Cupom para carrinhos abandonados",
      start_date: "2026-10-30T00:00:00.000-03:00",
      finish_date: "2026-12-28T23:59:59.000-03:00",
      sub_type: "FIXED_PERCENTAGE",
      isCapabilityCoupon: true,
      coupon_details: {
        benefitValue: 5,
        minPurchaseAmountValue: 60,
        maxPurchaseAmountValue: 3,
        couponApplicationMethod: "automatic",
        audienceType: "abandoned_cart",
        allItemsCoupon: true,
        hasBudget: true,
        budget: 3000,
        hasCommunicationScheduled: false,
        recurrent: true,
      },
    };
    const comumSemAudiencia = {
      id: "C-MLB31",
      type: "SELLER_COUPON_CAMPAIGN",
      status: "finished",
      name: "Comum sem audiência",
    };
    const comumTodos = {
      id: "C-MLB32",
      type: "SELLER_COUPON_CAMPAIGN",
      status: "pending",
      name: "Comum todos",
    };
    const desconhecida = {
      id: "C-MLB33",
      type: "SELLER_COUPON_CAMPAIGN",
      status: "finished",
      name: "Audiência nova",
      coupon_details: { audienceType: "programa_novo!!!" },
    };
    const { service, registro } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: { results: [carrinho, comumSemAudiencia, comumTodos, desconhecida], paging: { total: 4 } },
          };
        }
        if (path === detalhePath("C-MLB32")) {
          return {
            ok: true,
            status: 200,
            data: {
              id: "C-MLB32",
              type: "SELLER_COUPON_CAMPAIGN",
              status: "pending",
              name: "Comum todos",
              audience: "all",
              sub_type: "FIXED_AMOUNT",
              fixed_amount: 10,
            },
          };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    assert.deepStrictEqual(
      resultado.cupons.map((c) => c.id),
      ["C-MLB30", "C-MLB31", "C-MLB32", "C-MLB33"],
      "tipos com COUPON entram e nenhuma audiência descarta"
    );
    assert.strictEqual(registro.chamadas.length, 2, "lista + detalhe só do tipo exato pending");
    assert.deepStrictEqual(
      registro.chamadas.filter((c) => c.path.startsWith("/seller-promotions/promotions/")).map((c) => c.path),
      [detalhePath("C-MLB32")],
      "tipo plural não busca detalhe"
    );
    const porId = Object.fromEntries(resultado.cupons.map((c) => [c.id, c]));

    const c30 = porId["C-MLB30"];
    assert.strictEqual(c30.detalhe_completo, false, "plural vem só da lista");
    assert.strictEqual(c30.audiencia, "carrinho_abandonado", "audiência da lista aninhada");
    assert.strictEqual(c30.audiencia_origem, "campo", "origem campo");
    assert.strictEqual(c30.audiencia_bruta, null, "audiencia_bruta só para desconhecida");
    assert.strictEqual(c30.exclusivo_minha_pagina, true, "isCapabilityCoupon → exclusivo");
    assert.strictEqual(c30.aplicacao, "automatica", "automatic → automatica");
    assert.strictEqual(c30.renovacao_automatica, true, "recurrent → renovação");
    assert.strictEqual(c30.todos_anuncios, true, "allItemsCoupon → todos_anuncios");
    assert.strictEqual(c30.orcamento, 3000, "budget aninhado");
    assert.strictEqual(c30.valor_minimo, 60, "minPurchaseAmountValue");
    assert.strictEqual(c30.desconto_maximo, 3, "maxPurchaseAmountValue");
    assert.strictEqual(c30.tipo, "percentual", "tipo por sub_type");
    assert.strictEqual(c30.valor, 5, "benefitValue fallback");
    assert.strictEqual(c30.codigo, null, "sem código");
    assert.deepStrictEqual(c30.acoes, [], "exclusivo sem ações");
    assert.strictEqual(c30.somente_leitura, true, "exclusivo somente leitura");
    assert.strictEqual(c30.motivo_somente_leitura, MOTIVO_SOMENTE_LEITURA.audiencia, "motivo audiência");
    assert.strictEqual(c30.status_exibicao, "ativo", "status da lista");

    const c31 = porId["C-MLB31"];
    assert.strictEqual(c31.audiencia, "desconhecida", "audiência ausente sem pista no nome → desconhecida");
    assert.strictEqual(c31.audiencia_origem, null, "origem null");
    assert.strictEqual(c31.exclusivo_minha_pagina, null, "ADENDO 4: desconhecida não é exclusiva (null)");
    assert.strictEqual(c31.somente_leitura, true, "audiência desconhecida → somente leitura");
    assert.strictEqual(c31.motivo_somente_leitura, MOTIVO_SOMENTE_LEITURA.audiencia, "motivo audiência");
    assert.deepStrictEqual(c31.acoes, [], "audiência desconhecida → sem ações");

    const c32 = porId["C-MLB32"];
    assert.strictEqual(c32.detalhe_completo, true, "detalhe lido");
    assert.strictEqual(c32.audiencia, "todos", "audience all → todos");
    assert.strictEqual(c32.audiencia_origem, "campo", "origem campo");
    assert.strictEqual(c32.exclusivo_minha_pagina, false, "todos não é exclusivo");
    assert.strictEqual(c32.aplicacao, null, "sem método e sem código → null");
    assert.strictEqual(c32.somente_leitura, false, "todos é editável");
    assert.strictEqual(c32.motivo_somente_leitura, null, "sem motivo");
    assert.deepStrictEqual(c32.acoes, ["editar", "excluir"], "ações normais");

    const c33 = porId["C-MLB33"];
    assert.strictEqual(c33.audiencia, "desconhecida", "audiência não mapeada");
    assert.strictEqual(c33.audiencia_origem, "campo", "origem campo");
    assert.strictEqual(c33.audiencia_bruta, "programa_novo", "bruto sanitizado");
    assert.strictEqual(c33.exclusivo_minha_pagina, null, "ADENDO 4: desconhecida não é exclusiva (null)");
    assert.strictEqual(c33.somente_leitura, true, "desconhecida somente leitura");
    assert.deepStrictEqual(c33.acoes, [], "desconhecida sem ações");
    ok("listar: cupom exclusivo (carrinho abandonado), audiência ausente/desconhecida, audience all e tipo plural");
  }

  {
    const { service } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: {
              results: [{ id: "C-MLB34", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Comum sem audiência" }],
              paging: { total: 1 },
            },
          };
        }
        if (path === detalhePath("C-MLB34")) {
          return {
            ok: true,
            status: 200,
            data: {
              id: "C-MLB34",
              type: "SELLER_COUPON_CAMPAIGN",
              status: "pending",
              name: "Comum sem audiência",
              sub_type: "FIXED_AMOUNT",
              fixed_amount: 8,
              couponDetails: { audienceType: null },
            },
          };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    const cupom = resultado.cupons[0];
    assert.strictEqual(cupom.detalhe_completo, true, "detalhe lido");
    assert.strictEqual(cupom.publico, "todos", "detalhe completo sem código");
    assert.strictEqual(cupom.audiencia, "desconhecida", "audiência ausente no detalhe sem pista → desconhecida");
    assert.strictEqual(cupom.audiencia_origem, null, "origem null");
    assert.strictEqual(cupom.exclusivo_minha_pagina, null, "ADENDO 4: desconhecida não é exclusiva (null)");
    assert.strictEqual(cupom.somente_leitura, true, "comum sem audiência é somente leitura");
    assert.strictEqual(cupom.motivo_somente_leitura, MOTIVO_SOMENTE_LEITURA.audiencia, "motivo audiência");
    assert.deepStrictEqual(cupom.acoes, [], "comum sem audiência não tem ações");
    ok("listar/detalhe: cupom comum sem audience_type → somente leitura e sem ações");
  }

  {
    const { service } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: {
              results: [
                { id: "C-MLB35", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Novos seguidores" },
                { id: "C-MLB36", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Afiliados" },
              ],
              paging: { total: 2 },
            },
          };
        }
        if (path === detalhePath("C-MLB35")) {
          return {
            ok: true,
            status: 200,
            data: {
              id: "C-MLB35",
              type: "SELLER_COUPON_CAMPAIGN",
              status: "pending",
              name: "Novos seguidores",
              sub_type: "FIXED_PERCENTAGE",
              coupon_details: {
                audienceType: "new_followers",
                couponApplicationMethod: "code",
                benefitValue: 15,
                minPurchaseAmountValue: 40,
                maxPurchaseAmountValue: 12,
              },
            },
          };
        }
        if (path === detalhePath("C-MLB36")) {
          return {
            ok: true,
            status: 200,
            data: {
              id: "C-MLB36",
              type: "SELLER_COUPON_CAMPAIGN",
              status: "pending",
              name: "Afiliados",
              sub_type: "FIXED_AMOUNT",
              fixed_amount: 4,
              audience: "affiliates",
              coupon_details: { recurrent: "true", allItemsCoupon: 1 },
            },
          };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    const porId = Object.fromEntries(resultado.cupons.map((c) => [c.id, c]));
    const c35 = porId["C-MLB35"];
    assert.strictEqual(c35.audiencia, "novos_seguidores", "audiência aninhada camel");
    assert.strictEqual(c35.audiencia_origem, "campo", "origem campo vence nome");
    assert.strictEqual(c35.aplicacao, "codigo", "método code");
    assert.strictEqual(c35.valor, 15, "benefitValue no detalhe");
    assert.strictEqual(c35.valor_minimo, 40, "minPurchaseAmountValue no detalhe");
    assert.strictEqual(c35.desconto_maximo, 12, "maxPurchaseAmountValue no detalhe");
    assert.strictEqual(c35.exclusivo_minha_pagina, true, "derivado da audiência");
    assert.strictEqual(c35.somente_leitura, true, "somente leitura");
    assert.deepStrictEqual(c35.acoes, [], "sem ações");

    const c36 = porId["C-MLB36"];
    assert.strictEqual(c36.audiencia, "afiliados", "alias audience");
    assert.strictEqual(c36.audiencia_origem, "campo", "origem campo");
    assert.strictEqual(c36.renovacao_automatica, null, "booleano não estrito vira null");
    assert.strictEqual(c36.todos_anuncios, null, "número não é booleano");
    assert.strictEqual(c36.tipo, "valor", "valor fixo");
    assert.strictEqual(c36.valor, 4, "fixed_amount");
    assert.deepStrictEqual(c36.acoes, [], "sem ações");
    ok("detalhe: tolerância snake/camel, aninhado, audiências mapeadas e booleanos estritos");
  }

  {
    const cuponsReais = [
      { id: "C-MLB6897079", name: "Meus seguidores", audiencia: "seguidores" },
      { id: "C-MLB6832982", name: "novos seguidores set", audiencia: "novos_seguidores" },
      { id: "C-MLB6300311", name: "Cupom para carrinhos abandonados", audiencia: "carrinho_abandonado" },
      { id: "C-MLB6861570", name: "Cupom para carrinhos abandonados", audiencia: "carrinho_abandonado" },
      { id: "C-MLB6833194", name: "Novos Seguidores", audiencia: "novos_seguidores" },
      { id: "C-MLB6833303", name: "Seguidores", audiencia: "seguidores" },
    ];
    const idPorNome = new Map(cuponsReais.map((c) => [detalhePath(c.id), c]));
    const { service, registro } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: {
              results: cuponsReais.map((c) => ({
                id: c.id,
                type: "SELLER_COUPON_CAMPAIGN",
                status: "started",
                name: c.name,
                start_date: "2026-12-02T00:00:00.000Z",
                finish_date: "2027-01-02T23:59:59.000Z",
              })),
              paging: { total: 6 },
            },
          };
        }
        const cupom = idPorNome.get(path);
        if (cupom) {
          return {
            ok: true,
            status: 200,
            data: { id: cupom.id, type: "SELLER_COUPON_CAMPAIGN", status: "started", name: cupom.name },
          };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    assert.strictEqual(resultado.cupons.length, 6, "6 cupons reais");
    assert.strictEqual(registro.chamadas.length, 7, "1 página + 6 detalhes");
    for (const cupom of resultado.cupons) {
      const esperado = cuponsReais.find((c) => c.id === cupom.id);
      assert.ok(esperado, `id conhecido: ${cupom.id}`);
      assert.strictEqual(cupom.detalhe_completo, true, `${cupom.id}: detalhe lido sem audiência`);
      assert.strictEqual(cupom.audiencia, esperado.audiencia, `${cupom.id}: audiência pela pista do nome`);
      assert.strictEqual(cupom.audiencia_origem, "nome", `${cupom.id}: origem nome`);
      assert.strictEqual(cupom.audiencia_bruta, null, `${cupom.id}: sem bruto`);
      assert.strictEqual(cupom.exclusivo_minha_pagina, true, `${cupom.id}: exclusivo`);
      assert.strictEqual(cupom.somente_leitura, true, `${cupom.id}: somente leitura`);
      assert.strictEqual(cupom.motivo_somente_leitura, MOTIVO_SOMENTE_LEITURA.audiencia, `${cupom.id}: motivo audiência`);
      assert.deepStrictEqual(cupom.acoes, [], `${cupom.id}: sem ações`);
      assert.strictEqual(cupom.status_exibicao, "ativo", `${cupom.id}: ativo`);
    }
    ok("ADENDO 2b: 6 cupons reais sem campo de audiência → pista pelo nome (origem nome) e sem ações");
  }

  {
    const { service } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: {
              results: [{ id: "C-MLB57", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Natal 10%" }],
              paging: { total: 1 },
            },
          };
        }
        if (path === detalhePath("C-MLB57")) {
          return {
            ok: true,
            status: 200,
            data: { id: "C-MLB57", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Natal 10%" },
          };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    const cupom = resultado.cupons[0];
    assert.strictEqual(cupom.detalhe_completo, true, "detalhe lido");
    assert.strictEqual(cupom.audiencia, "desconhecida", "nome genérico → desconhecida");
    assert.strictEqual(cupom.audiencia_origem, null, "origem null");
    assert.strictEqual(cupom.exclusivo_minha_pagina, null, "ADENDO 4: desconhecida não é exclusiva (null)");
    assert.strictEqual(cupom.somente_leitura, true, "somente leitura");
    assert.strictEqual(cupom.motivo_somente_leitura, MOTIVO_SOMENTE_LEITURA.audiencia, "motivo audiência");
    assert.deepStrictEqual(cupom.acoes, [], "sem ações");
    ok("ADENDO 2b: cupom comum sem campo e nome genérico (Natal 10%) → desconhecida e sem ações");
  }

  {
    const { service } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: {
              results: [{
                id: "C-MLB40",
                type: "SELLER_COUPON_CAMPAIGN",
                status: "pending",
                name: "Cupom para carrinhos abandonados",
                audience_type: "abandoned_cart",
              }],
              paging: { total: 1 },
            },
          };
        }
        if (path === detalhePath("C-MLB40")) {
          return {
            ok: true,
            status: 200,
            data: {
              id: "C-MLB40",
              type: "SELLER_COUPON_CAMPAIGN",
              status: "pending",
              name: "Cupom para carrinhos abandonados",
              audience_type: "all",
            },
          };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    const cupom = resultado.cupons[0];
    assert.strictEqual(cupom.audiencia, "todos", "campo do detalhe vence nome e lista");
    assert.strictEqual(cupom.audiencia_origem, "campo", "origem campo");
    assert.strictEqual(cupom.exclusivo_minha_pagina, false, "todos não é exclusivo");
    assert.strictEqual(cupom.somente_leitura, false, "todos é editável");
    assert.strictEqual(cupom.motivo_somente_leitura, null, "sem motivo");
    assert.deepStrictEqual(cupom.acoes, ["editar", "excluir"], "ações normais");
    ok("ADENDO 2b: audience_type do detalhe vence nome/lista → todos com ações normais");
  }

  {
    const { service, registro } = montarServico({
      responder: ({ path }) => {
        if (path === LISTA_PAGINA_1) {
          return {
            ok: true,
            status: 200,
            data: {
              results: [
                { id: "C-MLB50", type: "SELLER_CAMPAIGN", status: "started", name: "Campanha" },
                { id: "C-MLB51", type: "DEAL", status: "started", name: "Deal" },
                { id: "C-MLB52", type: "SMART", status: "started", name: "Smart" },
                { id: "C-MLB53", type: "SMART_LIGHTNING", status: "started", name: "Smart lightning" },
                { id: "C-MLB54", type: "LIGHTNING", status: "started", name: "Lightning" },
                { id: "C-MLB55", type: "UNHEALTHY_STOCK", status: "started", name: "Estoque parado" },
                { id: "C-MLB56", type: "SELLER_COUPON_CAMPAIGN", status: "finished", name: "Natal 10%" },
              ],
              paging: { total: 7 },
            },
          };
        }
        throw new Error(`path inesperado: ${path}`);
      },
    });
    const resultado = await service.listar(CONTA);
    assert.deepStrictEqual(resultado.cupons.map((c) => c.id), ["C-MLB56"], "só cupom fica");
    assert.strictEqual(resultado.cupons[0].nome, "Natal 10%", "nome do cupom");
    assert.strictEqual(registro.chamadas.length, 1, "sem detalhe para finished");
    ok("ADENDO 2b: lista mista com SELLER_CAMPAIGN/DEAL/SMART/LIGHTNING → só cupons ficam");
  }

  {
    const AVISO = "lista de promoções do ML truncada após 40 páginas; alguns cupons podem não aparecer";
    let pagina = 0;
    const { service, registro } = montarServico({
      deps: { limiteDetalhes: 0 },
      responder: () => {
        pagina += 1;
        const results = pagina === 1
          ? [{ id: "C-MLB62", type: "SELLER_COUPON_CAMPAIGN", status: "pending", name: "Pendente" }]
          : [{ id: `X-${pagina}`, type: "SELLER_CAMPAIGN", status: "started", name: "Outra" }];
        return { ok: true, status: 200, data: { results, paging: { search_after: `tok-${pagina}` } } };
      },
    });
    const resultado = await service.listar(CONTA);
    assert.strictEqual(registro.chamadas.length, 40, "para no teto de 40 páginas");
    assert.ok(registro.chamadas[39].path.includes("search_after=tok-39"), "40ª página usa o cursor da 39ª");
    assert.strictEqual(resultado.truncado, true, "cursor pendente no teto → truncado");
    assert.deepStrictEqual(resultado.avisos, ["1 cupom sem detalhe", AVISO], "aviso de paginação somado aos existentes");
    assert.strictEqual(resultado.cupons.length, 1, "cupom da 1ª página ainda sai");
    assert.strictEqual(resultado.cupons[0].detalhe_completo, false, "sem detalhe por limite 0");
    ok("paginação: 41+ páginas com cursor → truncado:true + aviso somado aos existentes");
  }

  {
    const AVISO = "lista de promoções do ML truncada após 40 páginas; alguns cupons podem não aparecer";
    let pagina = 0;
    const { service, registro } = montarServico({
      responder: () => {
        pagina += 1;
        if (pagina < 40) {
          return {
            ok: true,
            status: 200,
            data: {
              results: [{ id: `X-${pagina}`, type: "SELLER_CAMPAIGN", status: "started", name: "Outra" }],
              paging: { search_after: `tok-${pagina}` },
            },
          };
        }
        return {
          ok: true,
          status: 200,
          data: {
            results: [{ id: "C-MLB63", type: "SELLER_COUPON_CAMPAIGN", status: "finished", name: "Fim" }],
            paging: { total: 40 },
          },
        };
      },
    });
    const resultado = await service.listar(CONTA);
    assert.strictEqual(registro.chamadas.length, 40, "exatamente 40 páginas");
    assert.strictEqual(resultado.truncado, false, "fim provado na 40ª página → não truncado");
    assert.deepStrictEqual(resultado.avisos, [], "sem aviso de truncamento");
    assert.ok(!resultado.avisos.includes(AVISO), "aviso ausente");
    assert.deepStrictEqual(resultado.cupons.map((c) => c.id), ["C-MLB63"], "cupom da última página");
    ok("paginação: fim normal na 40ª página sem cursor → truncado:false e sem aviso");
  }

  {
    const AVISO = "lista de promoções do ML truncada após 40 páginas; alguns cupons podem não aparecer";
    const { service, registro } = montarServico({
      responder: () => ({
        ok: true,
        status: 200,
        data: {
          results: [{ id: "X-offset", type: "SELLER_CAMPAIGN", status: "started", name: "Outra" }],
          paging: { total: 100 },
        },
      }),
    });
    const resultado = await service.listar(CONTA);
    assert.strictEqual(registro.chamadas.length, 40, "para no teto de 40 páginas por offset");
    assert.ok(registro.chamadas[39].path.includes("offset=39"), "40ª página usa offset=39");
    assert.strictEqual(resultado.truncado, true, "offset+lote < total no teto → truncado");
    assert.deepStrictEqual(resultado.avisos, [AVISO], "aviso de paginação");
    ok("paginação: offset pendente no teto de 40 páginas → truncado:true + aviso");
  }

  {
    const { service, registro } = montarServico();
    const st = await service.status(CONTA);
    assert.deepStrictEqual(st, {
      marketplace: "meli",
      suportado: true,
      pronto: true,
      code: null,
      mensagem: null,
      dica: null,
    }, "status pronto");
    assert.strictEqual(registro.resolver.length, 1, "resolvedor chamado");
    assert.strictEqual(registro.chamadas.length, 0, "status não chama o ML");
    ok("status: pronto sem chamar o ML");
  }

  for (const [rotulo, resolver, codeEsperado] of [
    ["grant ausente 424", async () => { throw erroContexto("ML_GRANT_NOT_FOUND", 424); }, "ML_SEM_GRANT"],
    ["grant revogado", async () => { throw erroContexto("ML_GRANT_REVOKED", 424); }, "ML_SEM_GRANT"],
    ["grant inutilizável sem status", async () => { throw erroContexto("ML_GRANT_UNUSABLE", null); }, "ML_SEM_GRANT"],
    ["sem mlUserId", async () => ({ mlUserId: null }), "ML_SEM_GRANT"],
    ["conta inativa", async () => { throw erroContexto("CONTA_INATIVA", 409); }, "CONTA_INATIVA"],
    ["marketplace incompatível", async () => { throw erroContexto("MARKETPLACE_INCOMPATIVEL", 422); }, "MARKETPLACE_INCORRETO"],
  ]) {
    const { service, registro } = montarServico({ resolver });
    const st = await service.status(CONTA);
    assert.deepStrictEqual(st, {
      marketplace: "meli",
      suportado: true,
      pronto: false,
      code: codeEsperado,
      mensagem: ERROS[codeEsperado][1],
      dica: null,
    }, `status: ${rotulo}`);
    assert.strictEqual(registro.chamadas.length, 0, `status sem ML: ${rotulo}`);
    assert.ok(!JSON.stringify(st).includes(MARCADOR), `status sem marcador: ${rotulo}`);
    assert.ok(!JSON.stringify(st).includes(TOKEN_FALSO), `status sem token: ${rotulo}`);
    ok(`status: ${rotulo} → pronto:false ${codeEsperado}`);
  }

  {
    const { service } = montarServico({
      resolver: async () => { throw new Error(`banco caiu ${MARCADOR} ${TOKEN_FALSO}`); },
    });
    const err = await capturar(() => service.status(CONTA));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "status erro inesperado");
    assert.ok(!JSON.stringify(err).includes(MARCADOR), "erro inesperado sem marcador");
    assert.ok(!JSON.stringify(err).includes(TOKEN_FALSO), "erro inesperado sem token");
    ok("status: erro inesperado → CuponsError(MARKETPLACE_INDISPONIVEL)");
  }

  {
    const { service, registro } = montarServico();
    const errListar = await capturar(() => service.listar(CONTA_SHOPEE));
    conferirErro(errListar, "MARKETPLACE_INCORRETO", "listar conta shopee");
    const errDetalhe = await capturar(() => service.detalhe(CONTA_SHOPEE, "C-MLB1"));
    conferirErro(errDetalhe, "MARKETPLACE_INCORRETO", "detalhe conta shopee");
    const st = await service.status(CONTA_SHOPEE);
    assert.strictEqual(st.pronto, false, "status conta shopee pronto false");
    assert.strictEqual(st.code, "MARKETPLACE_INCORRETO", "status conta shopee code");
    assert.strictEqual(st.mensagem, ERROS.MARKETPLACE_INCORRETO[1], "status conta shopee mensagem");
    assert.strictEqual(registro.resolver.length, 0, "conta não-meli não resolve");
    assert.strictEqual(registro.chamadas.length, 0, "conta não-meli não chama mlFetch");
    ok("conta não-meli → MARKETPLACE_INCORRETO sem chamar resolvedor/mlFetch");
  }

  {
    const invalidos = ["abc", "", "C-MLB", "C-MLB1x", "c-mlb1", "C-MLB123456789012345678901", " X-MLB1", 123, null, undefined];
    for (const invalido of invalidos) {
      const { service, registro } = montarServico();
      const err = await capturar(() => service.detalhe(CONTA, invalido));
      conferirErro(err, "PARAMETRO_INVALIDO", `cupomId inválido ${String(invalido)}`, { campo: "cupomId" });
      assert.strictEqual(registro.resolver.length, 0, `sem resolvedor: ${String(invalido)}`);
      assert.strictEqual(registro.chamadas.length, 0, `sem mlFetch: ${String(invalido)}`);
    }
    ok("detalhe: cupomId inválido → PARAMETRO_INVALIDO 400 sem chamadas");
  }

  {
    const detalheValido = {
      id: "C-MLB1",
      type: "SELLER_COUPON_CAMPAIGN",
      sub_type: "FIXED_PERCENTAGE",
      fixed_percentage: 10,
      max_purchase_amount: 50,
      min_purchase_amount: 100,
      budget: 500,
      remaining_budget: 0,
      used_coupons: 2,
      coupon_code: "NICKN10",
      audience_type: "all",
      status: "started",
      start_date: "2026-12-22T00:00:00.000Z",
      finish_date: "2026-12-31T23:59:59.000Z",
      name: "Cupom 10%",
      raw_marker: MARCADOR,
      access_token: TOKEN_FALSO,
    };
    {
      const { service, registro } = montarServico({
        responder: () => ({ ok: true, status: 200, data: detalheValido }),
      });
      const resultado = await service.detalhe(CONTA, "C-MLB1");
      assert.deepStrictEqual(resultado, {
        cupom: esperadoBase("C-MLB1", {
          nome: "Cupom 10%",
          codigo: "NICKN10",
          publico: "com_codigo",
          tipo: "percentual",
          valor: 10,
          desconto_maximo: 50,
          valor_minimo: 100,
          orcamento: 500,
          saldo: 0,
          desconto_concedido: 500,
          usos: 2,
          inicio: "2026-12-22T00:00:00.000Z",
          fim: "2026-12-31T23:59:59.000Z",
          status_origem: "started",
          status_exibicao: "ativo",
          audiencia: "todos",
          audiencia_origem: "campo",
          exclusivo_minha_pagina: false,
          aplicacao: "codigo",
          somente_leitura: false,
          motivo_somente_leitura: null,
          acoes: ["editar", "encerrar"],
          detalhe_completo: true,
        }),
      }, "detalhe completo");
      assert.deepStrictEqual(registro.chamadas.map((c) => c.path), [detalhePath("C-MLB1")], "path do detalhe");
      conferirOpcoesPadrao(registro.chamadas);
      assert.ok(!JSON.stringify(resultado).includes(MARCADOR), "detalhe sem corpo cru");
      assert.ok(!JSON.stringify(resultado).includes(TOKEN_FALSO), "detalhe sem token");
    }
    {
      const { service, registro } = montarServico({
        responder: ({ path }) => {
          if (path === detalhePath("C-MLB12345678901234567890")) {
            return {
              ok: true,
              status: 200,
              data: { ...detalheValido, id: "C-MLB12345678901234567890" },
            };
          }
          return { ok: false, status: 404, data: null };
        },
      });
      const resultado = await service.detalhe(CONTA, "C-MLB12345678901234567890");
      assert.strictEqual(resultado.cupom.id, "C-MLB12345678901234567890", "id de 20 dígitos aceito");
      assert.strictEqual(resultado.cupom.detalhe_completo, true, "detalhe completo");
      assert.strictEqual(registro.chamadas[0].path, detalhePath("C-MLB12345678901234567890"), "path com 20 dígitos");
    }
    {
      const { service } = montarServico({
        responder: () => ({ ok: false, status: 404, data: { message: MARCADOR, access_token: TOKEN_FALSO } }),
      });
      const err = await capturar(() => service.detalhe(CONTA, "C-MLB1"));
      conferirErro(err, "CUPOM_NAO_ENCONTRADO", "detalhe 404");
      assert.ok(!JSON.stringify(err).includes(MARCADOR), "404 sem marcador");
      assert.ok(!JSON.stringify(err).includes(TOKEN_FALSO), "404 sem token");
    }
    {
      const { service } = montarServico({
        responder: () => ({ ok: true, status: 200, data: { ...detalheValido, type: "SELLER_CAMPAIGN" } }),
      });
      const err = await capturar(() => service.detalhe(CONTA, "C-MLB1"));
      conferirErro(err, "CUPOM_NAO_ENCONTRADO", "detalhe type divergente");
    }
    {
      const { service } = montarServico({
        responder: () => ({ ok: true, status: 200, data: { ...detalheValido, id: "C-MLB2" } }),
      });
      const err = await capturar(() => service.detalhe(CONTA, "C-MLB1"));
      conferirErro(err, "CUPOM_NAO_ENCONTRADO", "detalhe id divergente");
    }
    for (const [statusHttp, codeEsperado] of [[401, "ML_SEM_GRANT"], [403, "ML_RECUSOU"], [400, "ML_RECUSOU"], [500, "MARKETPLACE_INDISPONIVEL"]]) {
      const { service } = montarServico({
        responder: () => ({ ok: false, status: statusHttp, data: { message: MARCADOR, token: TOKEN_FALSO } }),
      });
      const err = await capturar(() => service.detalhe(CONTA, "C-MLB1"));
      conferirErro(err, codeEsperado, `detalhe HTTP ${statusHttp}`);
      assert.ok(!JSON.stringify(err).includes(MARCADOR), `detalhe HTTP ${statusHttp} sem marcador`);
      assert.ok(!JSON.stringify(err).includes(TOKEN_FALSO), `detalhe HTTP ${statusHttp} sem token`);
    }
    {
      const { service } = montarServico({ responder: () => { throw fakeTimeout(); } });
      const err = await capturar(() => service.detalhe(CONTA, "C-MLB1"));
      conferirErro(err, "MARKETPLACE_INDISPONIVEL", "detalhe timeout");
    }
    ok("detalhe: sucesso, id/type divergente, 404, 401/403/400/500 e timeout");
  }

  {
    for (const [statusHttp, codeEsperado] of [[401, "ML_SEM_GRANT"], [403, "ML_RECUSOU"], [400, "ML_RECUSOU"], [500, "MARKETPLACE_INDISPONIVEL"], [503, "MARKETPLACE_INDISPONIVEL"]]) {
      const { service, registro } = montarServico({
        responder: () => ({ ok: false, status: statusHttp, data: { message: MARCADOR, token: TOKEN_FALSO } }),
      });
      const err = await capturar(() => service.listar(CONTA));
      conferirErro(err, codeEsperado, `listar HTTP ${statusHttp}`);
      assert.strictEqual(registro.chamadas.length, 1, `listar HTTP ${statusHttp}: 1 chamada`);
      assert.ok(!JSON.stringify(err).includes(MARCADOR), `listar HTTP ${statusHttp} sem marcador`);
      assert.ok(!JSON.stringify(err).includes(TOKEN_FALSO), `listar HTTP ${statusHttp} sem token`);
    }
    {
      const { service } = montarServico({ responder: () => { throw fakeTimeout(); } });
      const err = await capturar(() => service.listar(CONTA));
      conferirErro(err, "MARKETPLACE_INDISPONIVEL", "listar timeout");
    }
    ok("listar: erros HTTP (401/403/400/5xx) e timeout mapeados sem vazar corpo/token");
  }

  {
    let tentativa = 0;
    const { service, registro } = montarServico({
      responder: () => {
        tentativa += 1;
        if (tentativa === 1) return { ok: false, status: 429, data: null, retryAfter: 2 };
        return { ok: true, status: 200, data: { results: [], paging: { total: 0 } } };
      },
    });
    const resultado = await service.listar(CONTA);
    assert.strictEqual(registro.chamadas.length, 2, "429 tenta 1x de novo");
    assert.deepStrictEqual(registro.sleep, [2000], "espera retryAfter");
    assert.deepStrictEqual(resultado, { cupons: [], avisos: [], truncado: false }, "lista ok após retry");
    ok("listar: 429 tenta 1x de novo e respeita retryAfter");
  }

  {
    const { service, registro } = montarServico({
      responder: () => ({ ok: false, status: 429, data: { message: MARCADOR }, retryAfter: null }),
    });
    const err = await capturar(() => service.listar(CONTA));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "429 duas vezes");
    assert.strictEqual(registro.chamadas.length, 2, "429: no máximo 2 tentativas");
    assert.deepStrictEqual(registro.sleep, [1500], "espera padrão de 1500ms");
    assert.ok(!JSON.stringify(err).includes(MARCADOR), "429 sem marcador");
    ok("listar: 429 após a 1ª nova tentativa → MARKETPLACE_INDISPONIVEL");
  }

  {
    for (const [rotulo, resolver, codeEsperado] of [
      ["sem grant", async () => { throw erroContexto("ML_GRANT_NOT_FOUND", 424); }, "ML_SEM_GRANT"],
      ["sem mlUserId", async () => ({ mlUserId: "" }), "ML_SEM_GRANT"],
      ["conta inativa", async () => { throw erroContexto("CONTA_INATIVA", 409); }, "CONTA_INATIVA"],
      ["marketplace incompatível", async () => { throw erroContexto("MARKETPLACE_INCOMPATIVEL", 422); }, "MARKETPLACE_INCORRETO"],
    ]) {
      const { service, registro } = montarServico({ resolver });
      const err = await capturar(() => service.listar(CONTA));
      conferirErro(err, codeEsperado, `listar contexto: ${rotulo}`);
      assert.strictEqual(registro.chamadas.length, 0, `listar contexto sem ML: ${rotulo}`);
    }
    ok("listar: erros de contexto (grant/inativo/marketplace) sem chamar o ML");
  }

  {
    const { service, registro } = montarServico({
      deps: { timeoutMs: 12345 },
      responder: () => ({ ok: true, status: 200, data: { results: [], paging: { total: 0 } } }),
    });
    await service.listar(CONTA);
    assert.strictEqual(registro.chamadas.length, 1, "1 chamada");
    assert.strictEqual(registro.chamadas[0].opcoes.timeoutMs, 12345, "timeoutMs injetado");
  }

  {
    assert.strictEqual(typeof createCuponsMlService, "function", "fábrica exportada");
    assert.ok(cuponsMlService && typeof cuponsMlService === "object", "instância padrão exportada");
    for (const metodo of ["status", "listar", "detalhe"]) {
      assert.strictEqual(typeof cuponsMlService[metodo], "function", `instância padrão: ${metodo}`);
    }
    ok("exports: createCuponsMlService e cuponsMlService");
  }

  {
    assert.ok(TODAS_CHAMADAS.length > 10, "houve chamadas registradas");
    for (const chamada of TODAS_CHAMADAS) {
      const metodo = chamada.opcoes.method === undefined ? "GET" : String(chamada.opcoes.method).toUpperCase();
      assert.strictEqual(metodo, "GET", `só GET: ${chamada.path}`);
      assert.ok(!["POST", "PUT", "DELETE", "PATCH"].includes(metodo), `sem escrita: ${chamada.path}`);
      assert.strictEqual(chamada.opcoes.mlUserId, ML_USER_ID, `mlUserId em ${chamada.path}`);
      assert.strictEqual(typeof chamada.opcoes.timeoutMs, "number", `timeoutMs em ${chamada.path}`);
      assert.ok(chamada.opcoes.timeoutMs > 0, `timeoutMs positivo em ${chamada.path}`);
      assert.ok(!("body" in chamada.opcoes), `sem body em ${chamada.path}`);
    }
    ok("todas as chamadas ao mlFetch: só GET, com mlUserId e timeoutMs, sem body");
  }

  console.log("✓ cuponsMlService");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
