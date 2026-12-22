const assert = require("assert");
const {
  createCuponsMlEscrita,
  cuponsMlEscrita,
  indicarTodosCandidatos,
  CAMPOS_CRIAR,
  CAMPOS_EDITAVEIS,
} = require("../services/cupons/cuponsMlEscrita");
const { CuponsError, ERROS } = require("../services/cupons/cuponsModelo");

const CONTA = Object.freeze({
  id: 11,
  clienteId: 7,
  clienteSlug: "cliente-teste",
  marketplace: "meli",
  externalAccountId: "123",
});
const CONTA_SHOPEE = Object.freeze({ id: 12, clienteId: 7, marketplace: "shopee", externalAccountId: "999" });
const ML_USER_ID = "123";
const TOKEN_FALSO = "ACCESS-TOKEN-FALSO-ml-escrita-1234567890";
const MARCADOR_CRU = "CORPO-CRU-DO-ML-NAO-PODE-VAZAR-987654";
const AGORA = new Date(2026, 11, 22, 10, 0, 0, 0).getTime();
const INICIO = new Date(2026, 11, 23, 12, 0, 0, 0).toISOString();
const FIM = new Date(2026, 11, 30, 12, 0, 0, 0).toISOString();
const FIM_NOVO = new Date(2026, 11, 31, 12, 0, 0, 0).toISOString();
const INICIO_ISO = "2026-12-23T12:00:00.000Z";
const FIM_ISO = "2026-12-30T12:00:00.000Z";
const TIMEOUT_PADRAO = 20000;

const CRIAR_PATH = "/seller-promotions/promotions?app_version=v2";
const EDITAR_PATH = "/seller-promotions/promotions/C-MLB1?app_version=v2";
const EXCLUIR_PATH = "/seller-promotions/promotions/C-MLB1?promotion_type=SELLER_COUPON_CAMPAIGN&app_version=v2";
const ITENS_BASE = "/seller-promotions/promotions/C-MLB9/items?promotion_type=SELLER_COUPON_CAMPAIGN&app_version=v2&status_item=candidate";

const ok = (rotulo) => console.log(`  ✓ ${rotulo}`);

function cupomAtual(over = {}) {
  return {
    marketplace: "meli",
    id: "C-MLB1",
    nome: "Cupom 10%",
    codigo: "PROMO10",
    publico: "com_codigo",
    escopo: "itens",
    tipo: "percentual",
    valor: 10,
    desconto_maximo: 50,
    valor_minimo: 100,
    orcamento: 500,
    saldo: 400,
    usos: 10,
    limite_usos: null,
    inicio: INICIO_ISO,
    fim: FIM_ISO,
    status_origem: "started",
    status_exibicao: "ativo",
    criado_pela_plataforma: false,
    audiencia: "todos",
    audiencia_origem: "campo",
    audiencia_bruta: null,
    exclusivo_minha_pagina: false,
    aplicacao: "codigo",
    renovacao_automatica: null,
    todos_anuncios: null,
    somente_leitura: false,
    motivo_somente_leitura: null,
    acoes: ["editar", "encerrar"],
    itens_total: null,
    detalhe_completo: true,
    ...over,
  };
}

function entradaCriar(over = {}) {
  return {
    nome: "Cupom 10%",
    codigo: "PROMO10",
    tipo: "percentual",
    valor: 10,
    desconto_maximo: 50,
    valor_minimo: 100,
    orcamento: 500,
    inicio: INICIO,
    fim: FIM,
    ...over,
  };
}

function criarServico(over = {}) {
  const registro = { chamadas: [], tokens: [], leituras: [], eventos: [] };
  const responderPadrao = ({ method, path }) => {
    if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
    if (method === "POST") return { ok: true, status: 200, data: { id: "MLB1" } };
    if (method === "DELETE") return { ok: true, status: 200, data: { id: "C-MLB1", status: "deleted" } };
    if (method === "PUT") return { ok: true, status: 200, data: { id: "C-MLB1" } };
    return { ok: true, status: 200, data: { results: [], paging: { total: 0 } } };
  };
  const responder = over.responder || responderPadrao;
  const mlFetch = async (clienteId, path, opcoes = {}) => {
    const chamada = { clienteId, path, opcoes, method: String(opcoes.method || "GET").toUpperCase() };
    registro.chamadas.push(chamada);
    registro.eventos.push(`fetch:${chamada.method}:${path}`);
    if (over.fetch) return over.fetch({ clienteId, path, opcoes, chamada, method: chamada.method, n: registro.chamadas.length, responder });
    return responder({ clienteId, path, opcoes, chamada, method: chamada.method, n: registro.chamadas.length });
  };
  const getValidMlGrantToken = async (clienteId, opcs) => {
    registro.tokens.push({ clienteId, opcoes: opcs });
    registro.eventos.push("token");
    if (over.token) return over.token(clienteId, opcs, registro);
    return { grant: { id: 1 }, accessToken: TOKEN_FALSO };
  };
  const leitura = {
    detalhe: async (conta, cupomId) => {
      registro.leituras.push({ tipo: "detalhe", conta, cupomId });
      if (over.detalhe) return over.detalhe(conta, cupomId, registro);
      return { cupom: cupomAtual({ id: cupomId }) };
    },
    listar: async (conta) => {
      registro.leituras.push({ tipo: "listar", conta });
      if (over.listar) return over.listar(conta, registro);
      return { cupons: [], avisos: [], truncado: false };
    },
  };
  const service = createCuponsMlEscrita({
    mlFetch,
    getValidMlGrantToken,
    leitura,
    now: over.now || (() => AGORA),
    ...(over.timeoutMs !== undefined ? { timeoutMs: over.timeoutMs } : {}),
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

function conferirErro(err, code, rotulo, { campo, dica } = {}) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.ok(err instanceof CuponsError, `${rotulo}: CuponsError`);
  assert.strictEqual(err.name, "CuponsError", `${rotulo}: name`);
  assert.strictEqual(err.code, code, `${rotulo}: code`);
  assert.strictEqual(err.status, ERROS[code][0], `${rotulo}: status`);
  assert.strictEqual(err.message, ERROS[code][1], `${rotulo}: mensagem padrão`);
  if (campo !== undefined) assert.strictEqual(err.campo, campo, `${rotulo}: campo`);
  if (dica !== undefined) assert.strictEqual(err.dica, dica, `${rotulo}: dica`);
  const json = JSON.stringify(err.toJSON());
  assert.ok(!json.includes(TOKEN_FALSO), `${rotulo}: toJSON sem token`);
  assert.ok(!json.includes(MARCADOR_CRU), `${rotulo}: toJSON sem corpo cru`);
}

function conferirEscrita(registro, { timeoutMs = TIMEOUT_PADRAO } = {}) {
  assert.ok(registro.chamadas.length > 0, "houve chamada");
  assert.ok(registro.tokens.length > 0, "obteve token antes");
  for (const t of registro.tokens) {
    assert.strictEqual(t.clienteId, 7, "token clienteId");
    assert.deepStrictEqual(t.opcoes, { mlUserId: ML_USER_ID }, "token opcoes");
  }
  for (const c of registro.chamadas) {
    assert.strictEqual(c.clienteId, 7, "clienteId");
    assert.strictEqual(c.opcoes.noRefresh, true, "noRefresh:true");
    assert.strictEqual(c.opcoes.timeoutMs, timeoutMs, "timeoutMs");
    assert.strictEqual(c.opcoes.mlUserId, ML_USER_ID, "mlUserId");
  }
  const primeiroToken = registro.eventos.indexOf("token");
  const primeiraChamada = registro.eventos.findIndex((e) => e.startsWith("fetch:"));
  assert.ok(primeiroToken !== -1 && primeiroToken < primeiraChamada, "token antes da 1ª chamada");
}

function timeoutError(enviado) {
  return Object.assign(new Error(`timeout simulado ${MARCADOR_CRU} ${TOKEN_FALSO}`), {
    name: "MlTimeoutError",
    code: "ML_TIMEOUT",
    enviado,
  });
}

(async () => {
  {
    const { service } = criarServico();
    assert.strictEqual(service.marketplace, "meli");
    assert.deepStrictEqual([...service.CAMPOS_CRIAR], ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "orcamento", "inicio", "fim"]);
    assert.deepStrictEqual([...service.CAMPOS_EDITAVEIS.agendado], ["nome", "inicio", "fim", "orcamento", "valor", "desconto_maximo", "valor_minimo"]);
    assert.deepStrictEqual([...service.CAMPOS_EDITAVEIS.ativo], ["nome", "fim", "orcamento"]);
    assert.deepStrictEqual([...CAMPOS_CRIAR], [...service.CAMPOS_CRIAR]);
    assert.deepStrictEqual({ ...CAMPOS_EDITAVEIS }, { ...service.CAMPOS_EDITAVEIS });
    for (const nome of ["validar", "lerCupom", "existeIgual", "executar", "indicarTodosCandidatos"]) {
      assert.strictEqual(typeof service[nome], "function", `método ${nome}`);
    }
    assert.strictEqual(cuponsMlEscrita.marketplace, "meli");
    assert.strictEqual(typeof cuponsMlEscrita.executar, "function");
    assert.strictEqual(typeof indicarTodosCandidatos, "function");
    ok("interface: marketplace, CAMPOS_CRIAR, CAMPOS_EDITAVEIS, métodos e exports");
  }

  {
    const { service } = criarServico();
    const limpa = service.validar("criar", {
      nome: "  Cupom 10%  ",
      codigo: " PROMO10 ",
      tipo: "percentual",
      valor: 10,
      desconto_maximo: 50,
      valor_minimo: 100,
      orcamento: 500,
      inicio: INICIO,
      fim: FIM,
    }, null);
    assert.deepStrictEqual(limpa, {
      nome: "Cupom 10%",
      codigo: "PROMO10",
      tipo: "percentual",
      valor: 10,
      desconto_maximo: 50,
      valor_minimo: 100,
      orcamento: 500,
      inicio: INICIO,
      fim: FIM,
    });
    ok("validar criar percentual devolve entrada canônica limpa");
  }

  {
    const { service } = criarServico();
    const limpa = service.validar("criar", {
      nome: "Cupom 15 reais",
      tipo: "valor",
      valor: 15,
      valor_minimo: 100,
      orcamento: 500,
      inicio: INICIO,
      fim: FIM,
    }, null);
    assert.deepStrictEqual(limpa, {
      nome: "Cupom 15 reais",
      codigo: null,
      tipo: "valor",
      valor: 15,
      desconto_maximo: null,
      valor_minimo: 100,
      orcamento: 500,
      inicio: INICIO,
      fim: FIM,
    });
    const zero = service.validar("criar", {
      nome: "Cupom 10% zero min",
      tipo: "percentual",
      valor: 10,
      desconto_maximo: 50,
      valor_minimo: 0,
      orcamento: 500,
      inicio: INICIO,
      fim: FIM,
    }, null);
    assert.strictEqual(zero.valor_minimo, 0);
    ok("validar criar valor: codigo/desconto_maximo null; zero explícito preservado");
  }

  {
    const { service } = criarServico();
    const casos = [
      ["campo extra", entradaCriar({ limite_usos: 5 }), "ENTRADA_INVALIDA", "limite_usos"],
      ["campo extra desconhecido", entradaCriar({ foo: "bar" }), "ENTRADA_INVALIDA", "foo"],
      ["valor null não vira 0", entradaCriar({ valor: null }), "ENTRADA_INVALIDA", "valor"],
      ["valor_minimo null não vira 0", entradaCriar({ valor_minimo: null }), "ENTRADA_INVALIDA", "valor_minimo"],
      ["orcamento null não vira 0", entradaCriar({ orcamento: null }), "ENTRADA_INVALIDA", "orcamento"],
      ["desconto_maximo null em percentual", entradaCriar({ desconto_maximo: null }), "ENTRADA_INVALIDA", "desconto_maximo"],
      ["percentual sem desconto_maximo", (() => { const e = entradaCriar(); delete e.desconto_maximo; return e; })(), "ENTRADA_INVALIDA", "desconto_maximo"],
      ["percentual acima de 80", entradaCriar({ valor: 81, desconto_maximo: 200, valor_minimo: 100, orcamento: 500 }), "ENTRADA_INVALIDA", "valor"],
      ["percentual abaixo de 5", entradaCriar({ valor: 4 }), "ENTRADA_INVALIDA", "valor"],
      ["valor negativo", entradaCriar({ tipo: "valor", valor: -1, desconto_maximo: null }), "ENTRADA_INVALIDA", "valor"],
      ["percentual aplicado na compra mínima >= teto", entradaCriar({ valor: 10, valor_minimo: 100, desconto_maximo: 10, orcamento: 500 }), "ENTRADA_INVALIDA", "desconto_maximo"],
      ["orcamento percentual <= teto", entradaCriar({ orcamento: 50 }), "ENTRADA_INVALIDA", "orcamento"],
      ["desconto fixo >= compra mínima", entradaCriar({ tipo: "valor", valor: 15, desconto_maximo: null, valor_minimo: 15, orcamento: 500 }), "ENTRADA_INVALIDA", "valor_minimo"],
      ["orcamento valor <= desconto", entradaCriar({ tipo: "valor", valor: 15, desconto_maximo: null, valor_minimo: 100, orcamento: 15 }), "ENTRADA_INVALIDA", "orcamento"],
      ["nome vazio", entradaCriar({ nome: "   " }), "ENTRADA_INVALIDA", "nome"],
      ["nome > 60", entradaCriar({ nome: "a".repeat(61) }), "ENTRADA_INVALIDA", "nome"],
      ["tipo inválido", entradaCriar({ tipo: "outro" }), "ENTRADA_INVALIDA", "tipo"],
      ["codigo minúsculo", entradaCriar({ codigo: "promo10" }), "ENTRADA_INVALIDA", "codigo"],
      ["codigo com hífen", entradaCriar({ codigo: "PRO-MO" }), "ENTRADA_INVALIDA", "codigo"],
      ["codigo > 10", entradaCriar({ codigo: "ABCDEFGHIJK" }), "ENTRADA_INVALIDA", "codigo"],
      ["datas invertidas", entradaCriar({ inicio: FIM, fim: INICIO }), "ENTRADA_INVALIDA", "fim"],
      ["datas iguais", entradaCriar({ inicio: INICIO, fim: INICIO }), "ENTRADA_INVALIDA", "fim"],
      ["fim no passado", entradaCriar({ inicio: new Date(2026, 10, 1, 12).toISOString(), fim: new Date(2026, 10, 2, 12).toISOString() }), "ENTRADA_INVALIDA", "fim"],
      ["inicio inválida", entradaCriar({ inicio: "não é data" }), "ENTRADA_INVALIDA", "inicio"],
      ["fim inválido", entradaCriar({ fim: "2026-02-31" }), "ENTRADA_INVALIDA", "fim"],
    ];
    for (const [rotulo, entrada, code, campo] of casos) {
      const err = await capturar(() => service.validar("criar", entrada, null));
      conferirErro(err, code, rotulo, { campo });
    }
    const errAcao = await capturar(() => service.validar("pausar", {}, null));
    conferirErro(errAcao, "ACAO_INVALIDA", "ação inválida");
    ok("validar criar rejeita campo extra, null→0, limites, datas e código inválidos");
  }

  {
    const { service } = criarServico();
    const ativo = cupomAtual();
    const limpoAtivo = service.validar("editar", { nome: "  Novo nome ", fim: FIM_NOVO, orcamento: 600 }, ativo);
    assert.deepStrictEqual(limpoAtivo, { nome: "Novo nome", fim: FIM_NOVO, orcamento: 600 });
    const igual = service.validar("editar", { orcamento: 500 }, ativo);
    assert.deepStrictEqual(igual, { orcamento: 500 });

    const casosAtivo = [
      ["campo não editável no ativo (valor)", { valor: 20 }, "ENTRADA_INVALIDA", "valor"],
      ["campo não editável no ativo (inicio)", { inicio: INICIO }, "ENTRADA_INVALIDA", "inicio"],
      ["orçamento menor no ativo", { orcamento: 499 }, "ENTRADA_INVALIDA", "orcamento"],
      ["fim no passado no ativo", { fim: new Date(2026, 10, 1, 12).toISOString() }, "ENTRADA_INVALIDA", "fim"],
      ["vazio no ativo", {}, "ENTRADA_INVALIDA", undefined],
    ];
    for (const [rotulo, vals, code, campo] of casosAtivo) {
      const err = await capturar(() => service.validar("editar", vals, ativo));
      conferirErro(err, code, rotulo, { campo });
    }

    const agendado = cupomAtual({ status_exibicao: "agendado", status_origem: "pending", acoes: ["editar", "excluir"] });
    const limpoAgendado = service.validar("editar", { valor: 15, desconto_maximo: 60, valor_minimo: 200, orcamento: 800, inicio: INICIO, fim: FIM_NOVO }, agendado);
    assert.deepStrictEqual(limpoAgendado, {
      inicio: INICIO,
      fim: FIM_NOVO,
      orcamento: 800,
      valor: 15,
      desconto_maximo: 60,
      valor_minimo: 200,
    });
    const errAgendado = await capturar(() => service.validar("editar", { orcamento: 40 }, agendado));
    conferirErro(errAgendado, "ENTRADA_INVALIDA", "editar agendado: orçamento <= teto atual", { campo: "orcamento" });
    const errAgendadoPercentual = await capturar(() => service.validar("editar", { valor: 90 }, agendado));
    conferirErro(errAgendadoPercentual, "ENTRADA_INVALIDA", "editar agendado: percentual > 80", { campo: "valor" });
    const encerrado = cupomAtual({ status_exibicao: "encerrado" });
    const errEncerrado = await capturar(() => service.validar("editar", { nome: "x" }, encerrado));
    conferirErro(errEncerrado, "ACAO_INVALIDA", "editar encerrado");
    ok("validar editar: whitelist ativo/agendado, orçamento só aumenta no ativo, regras cruzadas");
  }

  {
    const { service } = criarServico();
    assert.deepStrictEqual(service.validar("encerrar", {}, cupomAtual({ status_exibicao: "ativo" })), {});
    assert.deepStrictEqual(service.validar("excluir", {}, cupomAtual({ status_exibicao: "agendado" })), {});
    const err1 = await capturar(() => service.validar("encerrar", { nome: "x" }, cupomAtual({ status_exibicao: "ativo" })));
    conferirErro(err1, "ENTRADA_INVALIDA", "encerrar com campo extra", { campo: "nome" });
    const err2 = await capturar(() => service.validar("encerrar", {}, cupomAtual({ status_exibicao: "agendado" })));
    conferirErro(err2, "ACAO_INVALIDA", "encerrar agendado");
    const err3 = await capturar(() => service.validar("excluir", {}, cupomAtual({ status_exibicao: "ativo" })));
    conferirErro(err3, "ACAO_INVALIDA", "excluir ativo");
    ok("validar encerrar/excluir: {} e status correto");
  }

  {
    const { service, registro } = criarServico({ detalhe: async () => ({ cupom: cupomAtual({ id: "C-MLB7" }) }) });
    const cupom = await service.lerCupom(CONTA, "C-MLB7");
    assert.strictEqual(cupom.id, "C-MLB7");
    assert.deepStrictEqual(registro.leituras[0], { tipo: "detalhe", conta: CONTA, cupomId: "C-MLB7" });

    const { service: s2 } = criarServico({ detalhe: async () => ({ cupom: null }) });
    const err = await capturar(() => s2.lerCupom(CONTA, "C-MLB7"));
    conferirErro(err, "CUPOM_NAO_ENCONTRADO", "lerCupom null → CUPOM_NAO_ENCONTRADO");

    const { service: s3 } = criarServico({
      detalhe: async () => { throw new CuponsError("CUPOM_NAO_ENCONTRADO"); },
    });
    const err2 = await capturar(() => s3.lerCupom(CONTA, "C-MLB7"));
    conferirErro(err2, "CUPOM_NAO_ENCONTRADO", "lerCupom repassa CuponsError");

    const { service: s4 } = criarServico({
      detalhe: async () => { throw new Error(`rede ${MARCADOR_CRU} ${TOKEN_FALSO}`); },
    });
    const err3 = await capturar(() => s4.lerCupom(CONTA, "C-MLB7"));
    conferirErro(err3, "MARKETPLACE_INDISPONIVEL", "lerCupom erro inesperado");
    ok("lerCupom: detalhe, null → CUPOM_NAO_ENCONTRADO, erros");
  }

  {
    const { service } = criarServico({
      listar: async () => ({ cupons: [cupomAtual({ nome: "  cupom 10%  " }), cupomAtual({ id: "C-MLB2", nome: "Outro" })] }),
    });
    assert.strictEqual(await service.existeIgual(CONTA, { nome: "Cupom 10%" }), true);
    assert.strictEqual(await service.existeIgual(CONTA, { nome: "  CUPOM 10% " }), true);
    assert.strictEqual(await service.existeIgual(CONTA, { nome: "Cupom 20%" }), false);
    assert.strictEqual(await service.existeIgual(CONTA, { nome: "   " }), false);

    const { service: s2 } = criarServico({
      listar: async () => { throw new Error(`falha ${MARCADOR_CRU}`); },
    });
    const err = await capturar(() => s2.existeIgual(CONTA, { nome: "Cupom 10%" }));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "existeIgual erro inesperado");
    ok("existeIgual: trim + case-insensitive e erro");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
        if (method === "GET" && path.startsWith(`${ITENS_BASE}&limit=50`)) return { ok: true, status: 200, data: { results: [], paging: { total: 0 } } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => ({ cupom: cupomAtual({ id: "C-MLB9", nome: "Cupom 10%" }) }),
    });
    const entrada = service.validar("criar", entradaCriar(), null);
    const resultado = await service.executar(CONTA, "criar", entrada, null);
    assert.strictEqual(resultado.cupomId, "C-MLB9");
    assert.strictEqual(resultado.cupom.id, "C-MLB9");
    assert.deepStrictEqual(resultado.avisos, []);
    const chamadaCriar = registro.chamadas[0];
    assert.strictEqual(chamadaCriar.clienteId, 7);
    assert.strictEqual(chamadaCriar.path, CRIAR_PATH);
    assert.strictEqual(chamadaCriar.method, "POST");
    assert.deepStrictEqual(JSON.parse(chamadaCriar.opcoes.body), {
      promotion_type: "SELLER_COUPON_CAMPAIGN",
      name: "Cupom 10%",
      sub_type: "FIXED_PERCENTAGE",
      fixed_percentage: 10,
      max_purchase_amount: 50,
      min_purchase_amount: 100,
      budget: 500,
      start_date: "2026-12-23T00:00:00",
      finish_date: "2026-12-30T00:00:00",
      partial_coupon_code: "PROMO10",
    });
    assert.deepStrictEqual(Object.keys(chamadaCriar.opcoes).sort(), ["body", "method", "mlUserId", "noRefresh", "timeoutMs"]);
    conferirEscrita(registro);
    assert.strictEqual(registro.chamadas[1].method, "GET");
    assert.strictEqual(registro.chamadas[1].path, `${ITENS_BASE}&limit=50`);
    ok("executar criar percentual com código: payload exato, token antes, noRefresh/timeout, relê");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
        if (method === "GET") return { ok: true, status: 200, data: { results: [], paging: { total: 0 } } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const entrada = service.validar("criar", entradaCriar({ codigo: null }), null);
    await service.executar(CONTA, "criar", entrada, null);
    const body = JSON.parse(registro.chamadas[0].opcoes.body);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(body, "partial_coupon_code"), false);
    assert.strictEqual(body.sub_type, "FIXED_PERCENTAGE");
    assert.strictEqual(body.fixed_percentage, 10);
    assert.strictEqual(body.max_purchase_amount, 50);
    conferirEscrita(registro);
    ok("executar criar percentual sem código: sem partial_coupon_code");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
        if (method === "GET") return { ok: true, status: 200, data: { results: [], paging: { total: 0 } } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const entrada = service.validar("criar", {
      nome: "Cupom 15",
      tipo: "valor",
      valor: 15,
      valor_minimo: 100,
      orcamento: 500,
      inicio: INICIO,
      fim: FIM,
    }, null);
    await service.executar(CONTA, "criar", entrada, null);
    const body = JSON.parse(registro.chamadas[0].opcoes.body);
    assert.deepStrictEqual(body, {
      promotion_type: "SELLER_COUPON_CAMPAIGN",
      name: "Cupom 15",
      sub_type: "FIXED_AMOUNT",
      fixed_amount: 15,
      min_purchase_amount: 100,
      budget: 500,
      start_date: "2026-12-23T00:00:00",
      finish_date: "2026-12-30T00:00:00",
    });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(body, "max_purchase_amount"), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(body, "fixed_percentage"), false);
    conferirEscrita(registro);
    ok("executar criar valor: payload exato (sem max_purchase_amount/fixed_percentage)");
  }

  {
    let leituras = 0;
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "PUT" && path === EDITAR_PATH) return { ok: true, status: 200, data: { id: "C-MLB1" } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => {
        leituras += 1;
        if (leituras === 1) return { cupom: cupomAtual() };
        return { cupom: cupomAtual({ nome: "Novo nome", fim: FIM_NOVO, orcamento: 600 }) };
      },
    });
    const resultado = await service.executar(CONTA, "editar", { nome: "Novo nome", fim: FIM_NOVO, orcamento: 600 }, "C-MLB1");
    assert.strictEqual(resultado.cupomId, "C-MLB1");
    assert.strictEqual(resultado.cupom.nome, "Novo nome");
    assert.strictEqual(resultado.cupom.orcamento, 600);
    assert.deepStrictEqual(resultado.avisos, []);
    assert.strictEqual(registro.chamadas.length, 1);
    assert.strictEqual(registro.chamadas[0].method, "PUT");
    assert.strictEqual(registro.chamadas[0].path, EDITAR_PATH);
    assert.deepStrictEqual(JSON.parse(registro.chamadas[0].opcoes.body), {
      promotion_type: "SELLER_COUPON_CAMPAIGN",
      name: "Novo nome",
      finish_date: "2026-12-31T00:00:00",
      budget: 600,
    });
    conferirEscrita(registro);
    assert.strictEqual(leituras, 2, "leu antes de editar e releu depois");
    ok("executar editar ativo: PUT só com campos mudados + promotion_type, relê");
  }

  {
    const { service } = criarServico();
    const err1 = await capturar(() => service.executar(CONTA, "editar", { orcamento: 400 }, "C-MLB1"));
    conferirErro(err1, "ENTRADA_INVALIDA", "editar ativo orçamento menor", { campo: "orcamento" });
    const { service: s2, registro: r2 } = criarServico();
    const err2 = await capturar(() => s2.executar(CONTA, "editar", { valor: 20 }, "C-MLB1"));
    conferirErro(err2, "ENTRADA_INVALIDA", "editar ativo campo fora da whitelist", { campo: "valor" });
    assert.strictEqual(r2.chamadas.length, 0, "não chamou ML");
    assert.strictEqual(r2.tokens.length, 0, "não pediu token");
    ok("executar editar ativo: orçamento menor e campo proibido rejeitados sem chamar ML");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "PUT" && path === EDITAR_PATH) return { ok: true, status: 200, data: { id: "C-MLB1" } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => ({ cupom: cupomAtual({ status_exibicao: "agendado", status_origem: "pending", acoes: ["editar", "excluir"] }) }),
    });
    await service.executar(CONTA, "editar", { valor: 15 }, "C-MLB1");
    assert.deepStrictEqual(JSON.parse(registro.chamadas[0].opcoes.body), {
      promotion_type: "SELLER_COUPON_CAMPAIGN",
      fixed_percentage: 15,
    });
    conferirEscrita(registro);
    ok("executar editar agendado: só campo mudado (fixed_percentage)");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "PUT" && path === EDITAR_PATH) return { ok: true, status: 200, data: { id: "C-MLB1" } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const resultado = await service.executar(CONTA, "encerrar", {}, "C-MLB1");
    assert.strictEqual(resultado.cupomId, "C-MLB1");
    assert.ok(resultado.cupom);
    assert.strictEqual(registro.chamadas.length, 1);
    assert.strictEqual(registro.chamadas[0].method, "PUT");
    assert.strictEqual(registro.chamadas[0].path, EDITAR_PATH);
    assert.deepStrictEqual(JSON.parse(registro.chamadas[0].opcoes.body), {
      promotion_type: "SELLER_COUPON_CAMPAIGN",
      finish_date: "2026-12-22T10:00:00",
    });
    conferirEscrita(registro);
    ok("executar encerrar: PUT finish_date = agora");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "DELETE" && path === EXCLUIR_PATH) return { ok: true, status: 200, data: { id: "C-MLB1" } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => ({ cupom: cupomAtual({ status_exibicao: "excluido", status_origem: "deleted", acoes: [] }) }),
    });
    const resultado = await service.executar(CONTA, "excluir", {}, "C-MLB1");
    assert.strictEqual(resultado.cupomId, "C-MLB1");
    assert.strictEqual(resultado.cupom.status_exibicao, "excluido");
    assert.strictEqual(registro.chamadas.length, 1);
    assert.strictEqual(registro.chamadas[0].method, "DELETE");
    assert.strictEqual(registro.chamadas[0].path, EXCLUIR_PATH);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(registro.chamadas[0].opcoes, "body"), false);
    conferirEscrita(registro);
    ok("executar excluir: DELETE no path/query certos, sem body, relê");
  }

  {
    const { service, registro } = criarServico({
      fetch: async ({ chamada }) => {
        if (chamada.method === "POST" && chamada.path === CRIAR_PATH) throw timeoutError(true);
        throw new Error(`chamada inesperada ${chamada.method} ${chamada.path}`);
      },
    });
    const err = await capturar(() => service.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(err, "ESCRITA_INCERTA", "timeout enviado:true");
    assert.strictEqual(registro.chamadas.length, 1, "1 só chamada");
    assert.strictEqual(registro.tokens.length, 1);
    ok("timeout com enviado:true → ESCRITA_INCERTA e uma só chamada (sem retry)");
  }

  {
    const { service, registro } = criarServico({
      fetch: async ({ chamada }) => {
        if (chamada.method === "POST" && chamada.path === CRIAR_PATH) throw timeoutError(false);
        throw new Error(`chamada inesperada ${chamada.method} ${chamada.path}`);
      },
    });
    const err = await capturar(() => service.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(err, "MARKETPLACE_INDISPONIVEL", "timeout enviado:false");
    assert.strictEqual(registro.chamadas.length, 1, "1 só chamada");
    ok("timeout com enviado:false → MARKETPLACE_INDISPONIVEL");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) {
          return { ok: false, status: 401, data: { message: `não autorizado ${MARCADOR_CRU}`, cause: [{ message: MARCADOR_CRU }] } };
        }
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const err = await capturar(() => service.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(err, "ML_SEM_GRANT", "401 na escrita");
    assert.strictEqual(registro.chamadas.length, 1);
    ok("401 → ML_SEM_GRANT, sem vazar corpo/token");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) {
          return { ok: false, status: 500, data: { message: `erro interno ${MARCADOR_CRU}`, cause: [{ message: MARCADOR_CRU }] } };
        }
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const err = await capturar(() => service.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(err, "ESCRITA_INCERTA", "5xx após envio");
    assert.strictEqual(registro.chamadas.length, 1);
    ok("5xx → ESCRITA_INCERTA, sem vazar corpo");
  }

  {
    const casos = [
      ["start_date cannot be earlier than today", "A data de início não pode ser anterior a hoje."],
      ["finish_date cannot be earlier than start_date", "A data de término não pode ser anterior à data de início."],
      ["maximum period cannot exceed the allowed", "O período máximo é de 31 dias."],
      ["minimum period cannot be lower than allowed", "O período mínimo é de 1 dia."],
      ["the field start_date not upgradable", "Este campo não pode ser alterado com a campanha ativa."],
      ["the promotion budget cannot be decreased", "O orçamento só pode ser aumentado."],
      ["the name already exists", "Já existe um cupom com este nome."],
      ["the fixed_percentage is greater than allowed", "A porcentagem máxima é 80%."],
      ["the fixed_percentage is less than allowed", "A porcentagem mínima é 5%."],
      ["The max_purchase_amount should be greater than min value allowed 5", "O teto de reembolso deve ser maior que o mínimo permitido (5)."],
      ["The fixed_percentage applied to min purchase amount should be lower than max purchase amount value", "O desconto em % sobre a compra mínima deve ser menor que o teto de reembolso."],
      ["The promotion budget should be greater than max purchase amount value when campaign subtype is fixed percentage", "O orçamento deve ser maior que o teto de reembolso em campanhas de porcentagem."],
      ["The fixed_amount should be greater than min value allowed 0", "O desconto fixo deve ser maior que o mínimo permitido (0; 0 em todos os sites)."],
      ["The fixed_amount should be lower than min purchase amount value", "O desconto fixo deve ser menor que a compra mínima."],
      ["The min_puchase_amount 10 should be bigger than the min value: 20", "A compra mínima está abaixo do mínimo permitido para este desconto (mínimo: 20)."],
      ["The min_puchase_amount 900 should be lower than the max value: 500", "A compra mínima está acima do máximo permitido para este desconto (máximo: 500)."],
      ["The promotion budget should be greater than benefit value when campaign subtype is fixed amount", "O orçamento deve ser maior que o valor do desconto fixo."],
    ];
    for (const [mensagem, dica] of casos) {
      const { service } = criarServico({
        responder: ({ method, path }) => {
          if (method === "POST" && path === CRIAR_PATH) {
            return { ok: false, status: 400, data: { message: `The ${MARCADOR_CRU}: ${mensagem}`, cause: [{ message: mensagem }] } };
          }
          throw new Error(`chamada inesperada ${method} ${path}`);
        },
      });
      const err = await capturar(() => service.executar(CONTA, "criar", entradaCriar(), null));
      conferirErro(err, "ML_RECUSOU", `400 P4: ${mensagem}`, { dica });
      const json = JSON.stringify(err.toJSON());
      assert.ok(!json.toLowerCase().includes("already exists"), "sem texto cru do ML");
      assert.ok(!json.includes("should be"), "sem trecho cru do ML");
      assert.ok(!json.includes("cannot be"), "sem trecho cru do ML");
    }

    const { service: s422 } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) {
          return { ok: false, status: 422, data: { message: "the fixed_percentage is greater than allowed" } };
        }
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const err422 = await capturar(() => s422.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(err422, "ML_RECUSOU", "422 P4", { dica: "A porcentagem máxima é 80%." });

    const { service: sDesc } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) {
          return { ok: false, status: 400, data: { message: `Mensagem desconhecida ${MARCADOR_CRU} ${TOKEN_FALSO}` } };
        }
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const errDesc = await capturar(() => sDesc.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(errDesc, "ML_RECUSOU", "400 mensagem desconhecida");
    assert.strictEqual(errDesc.dica, undefined, "sem dica para mensagem desconhecida");
    ok("400/422 P4: ML_RECUSOU com dica traduzida (17 mensagens), sem texto cru; desconhecida sem dica");
  }

  {
    const exclusivo = (over = {}) => cupomAtual({ audiencia: "seguidores", exclusivo_minha_pagina: true, ...over });
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "PUT" && path === EDITAR_PATH) return { ok: true, status: 200, data: { id: "C-MLB1" } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => ({ cupom: exclusivo() }),
    });
    const resultado = await service.executar(CONTA, "editar", { nome: "Exclusivo novo", fim: FIM_NOVO, orcamento: 600 }, "C-MLB1");
    assert.strictEqual(resultado.cupomId, "C-MLB1");
    assert.strictEqual(registro.chamadas.length, 1);
    assert.strictEqual(registro.chamadas[0].method, "PUT");
    assert.strictEqual(registro.chamadas[0].path, EDITAR_PATH);
    assert.deepStrictEqual(JSON.parse(registro.chamadas[0].opcoes.body), {
      promotion_type: "SELLER_COUPON_CAMPAIGN",
      name: "Exclusivo novo",
      finish_date: "2026-12-31T00:00:00",
      budget: 600,
    });
    conferirEscrita(registro);

    const { service: sMenor, registro: rMenor } = criarServico({
      detalhe: async () => ({ cupom: exclusivo() }),
    });
    const errMenor = await capturar(() => sMenor.executar(CONTA, "editar", { orcamento: 400 }, "C-MLB1"));
    conferirErro(errMenor, "ENTRADA_INVALIDA", "exclusivo ativo orçamento menor", { campo: "orcamento" });
    const errCampo = await capturar(() => sMenor.executar(CONTA, "editar", { valor: 20 }, "C-MLB1"));
    conferirErro(errCampo, "ENTRADA_INVALIDA", "exclusivo ativo campo fora da whitelist", { campo: "valor" });
    assert.strictEqual(rMenor.chamadas.length, 0, "validação local não chama ML");
    assert.strictEqual(rMenor.tokens.length, 0, "validação local não pede token");
    ok("edição de exclusivo usa os mesmos CAMPOS_EDITAVEIS (nome, fim, orçamento só aumenta)");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "DELETE" && path === EXCLUIR_PATH) return { ok: true, status: 200, data: { id: "C-MLB1" } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => ({
        cupom: cupomAtual({ status_exibicao: "agendado", audiencia: "seguidores", exclusivo_minha_pagina: true }),
      }),
    });
    const resultado = await service.executar(CONTA, "excluir", {}, "C-MLB1");
    assert.strictEqual(resultado.cupomId, "C-MLB1");
    assert.strictEqual(registro.chamadas.length, 1);
    assert.strictEqual(registro.chamadas[0].method, "DELETE");
    conferirEscrita(registro);
    ok("excluir exclusivo não presume recusa: DELETE enviado e sucesso");
  }

  {
    const exclusivo = (over = {}) => cupomAtual({ audiencia: "seguidores", exclusivo_minha_pagina: true, ...over });
    const motivos = [
      [403, { message: `This coupon is not allowed to be edited ${MARCADOR_CRU}` }],
      [400, { message: `not allowed ${MARCADOR_CRU}`, cause: [{ message: "not allowed capability" }] }],
      [422, { error: "forbidden", message: `recusado ${MARCADOR_CRU}` }],
    ];
    for (const [statusHttp, data] of motivos) {
      for (const [acao, method, path] of [
        ["editar", "PUT", EDITAR_PATH],
        ["encerrar", "PUT", EDITAR_PATH],
        ["excluir", "DELETE", EXCLUIR_PATH],
      ]) {
        const entrada = acao === "editar" ? { nome: "Novo nome" } : {};
        const statusCupom = acao === "excluir" ? "agendado" : "ativo";
        const { service, registro } = criarServico({
          responder: ({ method: m, path: p }) => {
            if (m === method && p === path) return { ok: false, status: statusHttp, data };
            throw new Error(`chamada inesperada ${m} ${p}`);
          },
          detalhe: async () => ({ cupom: exclusivo({ status_exibicao: statusCupom }) }),
        });
        const err = await capturar(() => service.executar(CONTA, acao, entrada, "C-MLB1"));
        conferirErro(err, "ML_CUPOM_EXCLUSIVO_RECUSADO", `${acao}/${statusHttp} exclusivo`);
        assert.strictEqual(err.dica, undefined, `${acao}/${statusHttp}: sem dica/corpo cru`);
        assert.strictEqual(registro.chamadas.length, 1, `${acao}/${statusHttp}: 1 chamada, sem retry`);
        conferirEscrita(registro);
        const json = JSON.stringify(err.toJSON());
        assert.ok(!json.includes(MARCADOR_CRU) && !json.includes(TOKEN_FALSO), `${acao}/${statusHttp}: sem corpo/token`);
      }
    }

    // Mesma recusa em cupom comum → erro antigo (ML_RECUSOU).
    for (const statusHttp of [403, 400]) {
      const { service, registro } = criarServico({
        responder: ({ method, path }) => {
          if (method === "PUT" && path === EDITAR_PATH) return { ok: false, status: statusHttp, data: { message: "not allowed" } };
          throw new Error(`chamada inesperada ${method} ${path}`);
        },
      });
      const err = await capturar(() => service.executar(CONTA, "editar", { nome: "Novo nome" }, "C-MLB1"));
      conferirErro(err, "ML_RECUSOU", `comum ${statusHttp} not allowed`);
      assert.strictEqual(registro.chamadas.length, 1);
    }

    // Exclusivo com motivo que NÃO é capability/forbidden/not allowed → regra antiga + dica P4.
    {
      const { service } = criarServico({
        responder: ({ method, path }) => {
          if (method === "PUT" && path === EDITAR_PATH) {
            return { ok: false, status: 400, data: { message: "the promotion budget cannot be decreased" } };
          }
          throw new Error(`chamada inesperada ${method} ${path}`);
        },
        detalhe: async () => ({ cupom: exclusivo() }),
      });
      const err = await capturar(() => service.executar(CONTA, "editar", { orcamento: 600 }, "C-MLB1"));
      conferirErro(err, "ML_RECUSOU", "exclusivo outro motivo", { dica: "O orçamento só pode ser aumentado." });
    }
    ok("recusa 400/403/422 em exclusivo (not allowed/capability/forbidden) → ML_CUPOM_EXCLUSIVO_RECUSADO 422, 1 chamada, sem corpo cru; comum → ML_RECUSOU");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "GET" && path.startsWith(ITENS_BASE)) {
          return { ok: true, status: 200, data: { results: [{ id: "MLB1" }, { id: "MLB2" }], paging: { total: 2 } } };
        }
        if (method === "POST" && (path === "/seller-promotions/items/MLB1?app_version=v2" || path === "/seller-promotions/items/MLB2?app_version=v2")) {
          return { ok: true, status: 200, data: { id: path.includes("MLB1") ? "MLB1" : "MLB2", price: 0, original_price: 0 } };
        }
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const res = await service.indicarTodosCandidatos(CONTA, "C-MLB9");
    assert.deepStrictEqual(res, { indicados: 2, falhas: 0, truncado: false });
    const listagem = registro.chamadas.filter((c) => c.method === "GET");
    assert.strictEqual(listagem.length, 1);
    assert.strictEqual(listagem[0].path, `${ITENS_BASE}&limit=50`);
    const posts = registro.chamadas.filter((c) => c.method === "POST");
    assert.strictEqual(posts.length, 2);
    assert.deepStrictEqual(posts.map((p) => p.path).sort(), [
      "/seller-promotions/items/MLB1?app_version=v2",
      "/seller-promotions/items/MLB2?app_version=v2",
    ]);
    for (const p of posts) {
      assert.deepStrictEqual(JSON.parse(p.opcoes.body), { promotion_id: "C-MLB9", promotion_type: "SELLER_COUPON_CAMPAIGN" });
    }
    conferirEscrita(registro);
    ok("indicarTodosCandidatos: lista candidatos e indica cada um (payload exato), sucesso");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "GET" && path.startsWith(ITENS_BASE)) {
          return { ok: true, status: 200, data: { results: [{ id: "MLB1" }, { id: "MLB2" }, { id: "MLB3" }], paging: { total: 3 } } };
        }
        if (method === "POST" && path === "/seller-promotions/items/MLB1?app_version=v2") return { ok: true, status: 200, data: {} };
        if (method === "POST" && path === "/seller-promotions/items/MLB2?app_version=v2") return { ok: false, status: 400, data: { message: `${MARCADOR_CRU} nope` } };
        if (method === "POST" && path === "/seller-promotions/items/MLB3?app_version=v2") throw new Error(`rede ${MARCADOR_CRU}`);
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const res = await service.indicarTodosCandidatos(CONTA, "C-MLB9");
    assert.deepStrictEqual(res, { indicados: 1, falhas: 2, truncado: false });
    const json = JSON.stringify(res);
    assert.ok(!json.includes(MARCADOR_CRU));
    assert.ok(!json.includes(TOKEN_FALSO));
    assert.ok(registro.chamadas.length >= 4);
    ok("indicarTodosCandidatos: falha parcial (400 e exceção) vira contagem, nunca lança");
  }

  {
    const { service } = criarServico({
      fetch: async () => { throw new Error(`falha de rede ${MARCADOR_CRU} ${TOKEN_FALSO}`); },
    });
    const res = await service.indicarTodosCandidatos(CONTA, "C-MLB9");
    assert.strictEqual(res.indicados, 0);
    assert.strictEqual(res.falhas, 0);
    assert.strictEqual(res.truncado, false);
    assert.strictEqual(res.erro_listagem, true);
    assert.ok(!JSON.stringify(res).includes(MARCADOR_CRU));

    const { service: sToken } = criarServico({
      token: async () => { throw Object.assign(new Error(`grant ${MARCADOR_CRU}`), { code: "ML_GRANT_NOT_FOUND", status: 424 }); },
    });
    const res2 = await sToken.indicarTodosCandidatos(CONTA, "C-MLB9");
    assert.strictEqual(res2.indicados, 0);
    assert.strictEqual(res2.falhas, 0);
    assert.strictEqual(res2.truncado, false);

    const { service: sInvalido, registro } = criarServico();
    const res3 = await sInvalido.indicarTodosCandidatos(CONTA, "../x");
    assert.deepStrictEqual({ indicados: res3.indicados, falhas: res3.falhas, truncado: res3.truncado }, { indicados: 0, falhas: 0, truncado: false });
    assert.strictEqual(registro.chamadas.length, 0);
    const res4 = await sInvalido.indicarTodosCandidatos(CONTA_SHOPEE, "C-MLB9");
    assert.strictEqual(res4.indicados, 0);
    assert.strictEqual(registro.chamadas.length, 0);
    ok("indicarTodosCandidatos: falha de listagem/preparo/promoção inválida nunca lança");
  }

  {
    let pagina = 0;
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "GET" && path.startsWith(ITENS_BASE)) {
          pagina += 1;
          if (pagina === 1) return { ok: true, status: 200, data: { results: [{ id: "MLB1" }, { id: "MLB2" }], paging: { total: 4 } } };
          assert.ok(path.includes("&offset=2"), "paginação por offset");
          return { ok: true, status: 200, data: { results: [{ id: "MLB3" }, { id: "MLB4" }], paging: { total: 4 } } };
        }
        if (method === "POST") return { ok: true, status: 200, data: {} };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const res = await service.indicarTodosCandidatos(CONTA, "C-MLB9");
    assert.deepStrictEqual(res, { indicados: 4, falhas: 0, truncado: false });
    assert.strictEqual(pagina, 2);
    assert.strictEqual(registro.chamadas.filter((c) => c.method === "GET").length, 2);
    ok("indicarTodosCandidatos: pagina candidatos (offset) e indica todos");
  }

  {
    const muitos = Array.from({ length: 501 }, (_, i) => ({ id: `MLB${i + 1}` }));
    const { service } = criarServico({
      responder: ({ method, path }) => {
        if (method === "GET" && path.startsWith(ITENS_BASE)) {
          return { ok: true, status: 200, data: { results: muitos, paging: { total: 501 } } };
        }
        if (method === "POST") return { ok: true, status: 200, data: {} };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const res = await service.indicarTodosCandidatos(CONTA, "C-MLB9");
    assert.strictEqual(res.indicados, 500);
    assert.strictEqual(res.falhas, 0);
    assert.strictEqual(res.truncado, true);
    ok("indicarTodosCandidatos: trunca com segurança em 500 itens");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
        if (method === "GET" && path.startsWith(ITENS_BASE)) {
          return { ok: true, status: 200, data: { results: [{ id: "MLB7" }], paging: { total: 1 } } };
        }
        if (method === "POST" && path === "/seller-promotions/items/MLB7?app_version=v2") return { ok: true, status: 200, data: {} };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => ({ cupom: cupomAtual({ id: "C-MLB9" }) }),
    });
    const resultado = await service.executar(CONTA, "criar", entradaCriar(), null);
    assert.strictEqual(resultado.cupomId, "C-MLB9");
    assert.ok(resultado.cupom);
    assert.ok(resultado.avisos.some((a) => a.includes("1 anúncio indicado")), `avisos: ${JSON.stringify(resultado.avisos)}`);
    conferirEscrita(registro);
    const chamadasCriar = registro.chamadas.filter((c) => c.method === "POST" && c.path === CRIAR_PATH);
    assert.strictEqual(chamadasCriar.length, 1);
    ok("executar criar chama indicarTodosCandidatos depois do POST e resultado vira aviso");
  }

  {
    const { service } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
        if (method === "GET" && path.startsWith(ITENS_BASE)) {
          return { ok: false, status: 500, data: { message: `${MARCADOR_CRU}` } };
        }
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => ({ cupom: cupomAtual({ id: "C-MLB9" }) }),
    });
    const resultado = await service.executar(CONTA, "criar", entradaCriar(), null);
    assert.strictEqual(resultado.cupomId, "C-MLB9");
    assert.ok(resultado.cupom);
    assert.ok(resultado.avisos.some((a) => a.includes("Não foi possível indicar os anúncios candidatos")), `avisos: ${JSON.stringify(resultado.avisos)}`);
    assert.ok(!JSON.stringify(resultado.avisos).includes(MARCADOR_CRU));
    ok("executar criar: falha ao indicar candidatos não desfaz o cupom e vira aviso");
  }

  {
    const { service } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
        if (method === "GET") return { ok: true, status: 200, data: { results: [], paging: { total: 0 } } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
      detalhe: async () => { throw new Error(`detalhe falhou ${MARCADOR_CRU} ${TOKEN_FALSO}`); },
    });
    const resultado = await service.executar(CONTA, "criar", entradaCriar(), null);
    assert.strictEqual(resultado.cupomId, "C-MLB9");
    assert.strictEqual(resultado.cupom, null);
    assert.ok(resultado.avisos.includes("não foi possível reler o cupom"), `avisos: ${JSON.stringify(resultado.avisos)}`);
    assert.ok(!JSON.stringify(resultado).includes(MARCADOR_CRU));
    assert.ok(!JSON.stringify(resultado).includes(TOKEN_FALSO));
    ok("releitura após escrita falha → aviso 'não foi possível reler o cupom', sem vazar corpo/token");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: {} };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    const err = await capturar(() => service.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(err, "ESCRITA_INCERTA", "criar sem id na resposta");
    assert.strictEqual(registro.chamadas.length, 1);
    ok("criar OK sem id na resposta → ESCRITA_INCERTA");
  }

  {
    const { service, registro } = criarServico();
    const err1 = await capturar(() => service.executar(CONTA, "pausar", {}, "C-MLB1"));
    conferirErro(err1, "ACAO_INVALIDA", "executar ação inválida");
    const err2 = await capturar(() => service.executar(CONTA, "editar", { nome: "x" }, "../x"));
    conferirErro(err2, "PARAMETRO_INVALIDO", "executar cupomId inválido", { campo: "cupomId" });
    assert.strictEqual(registro.chamadas.length, 0);
    assert.strictEqual(registro.tokens.length, 0);
    const err3 = await capturar(() => service.executar(CONTA_SHOPEE, "criar", entradaCriar(), null));
    conferirErro(err3, "MARKETPLACE_INCORRETO", "conta shopee");
    assert.strictEqual(registro.chamadas.length, 0);
    ok("executar: ação/cupomId/conta inválidos rejeitados antes de qualquer chamada");
  }

  {
    const { service, registro } = criarServico({
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
        if (method === "GET") return { ok: true, status: 200, data: { results: [], paging: { total: 0 } } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    await service.executar(CONTA, "criar", entradaCriar(), null);
    for (const chamada of registro.chamadas) {
      assert.strictEqual(chamada.opcoes.noRefresh, true);
      assert.strictEqual(chamada.opcoes.timeoutMs, TIMEOUT_PADRAO);
    }
    const { service: sCustom, registro: rCustom } = criarServico({
      timeoutMs: 12345,
      responder: ({ method, path }) => {
        if (method === "POST" && path === CRIAR_PATH) return { ok: true, status: 201, data: { id: "C-MLB9" } };
        if (method === "GET") return { ok: true, status: 200, data: { results: [], paging: { total: 0 } } };
        throw new Error(`chamada inesperada ${method} ${path}`);
      },
    });
    await sCustom.executar(CONTA, "criar", entradaCriar(), null);
    for (const chamada of rCustom.chamadas) assert.strictEqual(chamada.opcoes.timeoutMs, 12345);
    ok("timeoutMs padrão 20000 e configurável em toda chamada");
  }

  {
    const { service } = criarServico({
      token: async () => { throw Object.assign(new Error(`sem grant ${MARCADOR_CRU}`), { code: "ML_GRANT_NOT_FOUND", status: 424 }); },
    });
    const err = await capturar(() => service.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(err, "ML_SEM_GRANT", "token ausente antes da escrita");
    const { service: s2 } = criarServico({
      token: async () => { throw new Error(`falha ${MARCADOR_CRU} ${TOKEN_FALSO}`); },
    });
    const err2 = await capturar(() => s2.executar(CONTA, "criar", entradaCriar(), null));
    conferirErro(err2, "MARKETPLACE_INDISPONIVEL", "falha ao obter token antes da escrita");
    ok("token: grant ausente → ML_SEM_GRANT; falha genérica antes de enviar → MARKETPLACE_INDISPONIVEL");
  }

  console.log("OK cuponsMlEscrita");
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
