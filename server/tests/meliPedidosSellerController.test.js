// server/tests/meliPedidosSellerController.test.js
const assert = require("assert");
const Module = require("module");

const eventos = [];
const rascunhosPorId = new Map();
let statusContaImpl = () => ({
  ok: true,
  mlUserId: "99",
  contaMarca: false,
  modeloUserProducts: false,
});
let atributosImpl = async () => ({ ok: true, atributos: [] });

function erro(statusCode, codigo, message, extra) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.codigo = codigo;
  if (extra) Object.assign(err, extra);
  return err;
}

function registrarRascunho(id, over) {
  const r = Object.assign(
    {
      id,
      clienteId: 1,
      clienteContaId: null,
      status: "rascunho",
      versao: 1,
      titulo: "Produto " + id,
      capa: null,
      dados: {},
    },
    over || {}
  );
  rascunhosPorId.set(Number(id), r);
  return r;
}

function baseDados(over) {
  return Object.assign(
    {
      title: "Produto",
      category_id: "MLB1",
      condition: "new",
      listing_type_id: "gold_special",
      price: 100,
      imposto_pct: 10,
      pictures: [{ source: "https://img/1.jpg" }],
      description: "desc",
      sale_terms: [{ id: "WARRANTY_TYPE", value_name: "Garantia" }],
    },
    over || {}
  );
}

const clientes = {
  "loja-a": { id: 1, slug: "loja-a", nome: "Loja A" },
  "loja-b": { id: 2, slug: "loja-b", nome: "Loja B" },
};
let chamadasMl = 0;

const stubRascunhos = {
  async lerRascunho({ id, clienteId }) {
    eventos.push(["lerRascunho", Number(id), Number(clienteId)]);
    const r = rascunhosPorId.get(Number(id));
    if (!r || Number(r.clienteId) !== Number(clienteId)) {
      throw erro(404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
    }
    return JSON.parse(JSON.stringify(r));
  },
  async atualizarRascunho(a) {
    eventos.push(["atualizarRascunho", a.id]);
    throw new Error("controller nao deve chamar atualizarRascunho direto");
  },
};

const stubAnuncios = {
  async resolverCliente(slug) {
    eventos.push(["resolverCliente", slug]);
    const chave = String(slug || "").trim().toLowerCase();
    return clientes[chave] || null;
  },
};

const stubCriacao = {
  async obterStatusConta(clienteId, clienteContaId) {
    eventos.push(["statusConta", clienteId, clienteContaId]);
    return statusContaImpl(clienteId, clienteContaId);
  },
  async obterAtributosCategoria(clienteId, categoryId, mlUserId) {
    eventos.push(["atributosCategoria", clienteId, categoryId, mlUserId]);
    return atributosImpl(clienteId, categoryId, mlUserId);
  },
  completarLojaOficial(dados, status) {
    const d = dados || {};
    const lojas = (status && status.lojasOficiais) || [];
    const temLoja = d.official_store_id != null && String(d.official_store_id).trim() !== "";
    if (status && status.contaMarca && !temLoja && lojas.length === 1) {
      return { ...d, official_store_id: lojas[0].id };
    }
    return d;
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("config/database")) {
    return { query: async () => ({ rows: [] }) };
  }
  if (request.includes("utils/mlClient")) {
    return {
      mlFetch: async () => {
        chamadasMl += 1;
        throw new Error("rede proibida no teste");
      },
    };
  }
  if (request.endsWith("/meliRascunhosService")) return stubRascunhos;
  if (request.endsWith("/meliAnunciosService")) return stubAnuncios;
  if (request.endsWith("/meliCriacaoService")) return stubCriacao;
  return originalLoad.call(this, request, parent, isMain);
};

const realSvc = require("../services/meliAnuncios/meliPedidosSellerService");

const callbacks = {
  criarOuAmpliarPedidoImpl: null,
  listarPedidosImpl: null,
  lerPedidoImpl: null,
  cancelarPedidoImpl: null,
  aplicarPedidoImpl: null,
  lerPublicoImpl: null,
  responderPublicoImpl: null,
};

const stubServico = {
  ensureSchema: realSvc.ensureSchema,
  gerarToken: realSvc.gerarToken,
  tokenValido: realSvc.tokenValido,
  camposDasPendencias: (...a) => {
    eventos.push(["camposDasPendencias", a[0]]);
    return realSvc.camposDasPendencias(...a);
  },
  camposDaFicha: realSvc.camposDaFicha,
  montarRevisao: realSvc.montarRevisao,
  montarMensagem: (...a) => {
    eventos.push(["montarMensagem"]);
    return realSvc.montarMensagem(...a);
  },
  validarRespostas: realSvc.validarRespostas,
  criarOuAmpliarPedido: async (a) => {
    eventos.push(["criarOuAmpliar", a]);
    return callbacks.criarOuAmpliarPedidoImpl(a);
  },
  listarPedidos: async (a) => {
    eventos.push(["listarPedidos", a]);
    return callbacks.listarPedidosImpl(a);
  },
  lerPedido: async (a) => {
    eventos.push(["lerPedido", a]);
    return callbacks.lerPedidoImpl(a);
  },
  cancelarPedido: async (a) => {
    eventos.push(["cancelarPedido", a]);
    return callbacks.cancelarPedidoImpl(a);
  },
  aplicarPedido: async (a) => {
    eventos.push(["aplicarPedido", a]);
    return callbacks.aplicarPedidoImpl(a);
  },
  lerPublico: async (a) => {
    eventos.push(["lerPublico", a]);
    return callbacks.lerPublicoImpl(a);
  },
  responderPublico: async (a, b) => {
    eventos.push(["responderPublico", a, b]);
    return callbacks.responderPublicoImpl(a, b);
  },
};

const stubsComPedidos = {
  meliRascunhosService: stubRascunhos,
  meliAnunciosService: stubAnuncios,
  meliCriacaoService: stubCriacao,
  meliPedidosSellerService: stubServico,
};
Module._load = function (request, parent, isMain) {
  if (request.includes("config/database")) {
    return { query: async () => ({ rows: [] }) };
  }
  if (request.includes("utils/mlClient")) {
    return {
      mlFetch: async () => {
        chamadasMl += 1;
        throw new Error("rede proibida no teste");
      },
    };
  }
  for (const nome of Object.keys(stubsComPedidos)) {
    if (request.endsWith(`/${nome}`)) return stubsComPedidos[nome];
  }
  return originalLoad.call(this, request, parent, isMain);
};
const ctrl = require("../controllers/meliPedidosSellerController");
Module._load = originalLoad;

function resFake() {
  return {
    statusCode: 200,
    corpo: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.corpo = b;
      return this;
    },
  };
}

const ATRIBUTOS_FICHA = [
  { id: "GTIN", name: "GTIN", required: true, tags: { required: true } },
  { id: "SELLER_PACKAGE_LENGTH", name: "Comprimento", required: false, tags: {} },
  { id: "SELLER_PACKAGE_WIDTH", name: "Largura", required: false, tags: {} },
  { id: "SELLER_PACKAGE_HEIGHT", name: "Altura", required: false, tags: {} },
  { id: "SELLER_PACKAGE_WEIGHT", name: "Peso", required: false, tags: {} },
];

function limparCenario() {
  eventos.length = 0;
  rascunhosPorId.clear();
  statusContaImpl = () => ({
    ok: true,
    mlUserId: "99",
    contaMarca: false,
    modeloUserProducts: false,
  });
  atributosImpl = async () => ({ ok: true, atributos: ATRIBUTOS_FICHA });
  for (const k of Object.keys(callbacks)) callbacks[k] = null;
}

async function caso4CriarFiltros() {
  limparCenario();
  let recebido = null;
  callbacks.criarOuAmpliarPedidoImpl = async (a) => {
    recebido = a;
    return {
      criado: true,
      pedido: { id: 5, status: "aberto", token: "t".repeat(64), rascunhoIds: [11], campos: [], respostas: {} },
      incluidos: [11],
    };
  };

  for (const rascunhoIds of [undefined, [], "x", Array(51).fill(1), ["abc"], [1.5], [null]]) {
    const res = resFake();
    await ctrl.criar(
      { query: {}, body: { clienteSlug: "loja-a", rascunhoIds }, user: { id: 3 } },
      res
    );
    assert.strictEqual(res.statusCode, 400, "lista invalida: " + JSON.stringify(rascunhoIds));
    assert.strictEqual(res.corpo.ok, false);
    assert.strictEqual(res.corpo.codigo, "RASCUNHOS_OBRIGATORIOS");
  }
  assert.ok(!eventos.some((e) => e[0] === "criarOuAmpliar"), "lista invalida nao chama o service");
  console.log("ok — 4a lista de rascunhos obrigatoria");

  limparCenario();
  registrarRascunho(11, { dados: baseDados({}) });
  registrarRascunho(12, {
    dados: baseDados({ category_id: null, custo: 30, available_quantity: 5 }),
  });
  registrarRascunho(13, { status: "publicado", dados: baseDados({}) });
  registrarRascunho(14, { clienteId: 2, dados: baseDados({}) });
  registrarRascunho(15, { dados: baseDados({ category_id: null }) });

  recebido = null;
  callbacks.criarOuAmpliarPedidoImpl = async (a) => {
    recebido = a;
    return {
      criado: true,
      pedido: { id: 5, status: "aberto", token: "t".repeat(64), rascunhoIds: [11, 15], campos: [], respostas: {} },
      incluidos: [11, 15],
    };
  };
  const res = resFake();
  await ctrl.criar(
    {
      query: {},
      body: { clienteSlug: "loja-a", rascunhoIds: [11, 12, 13, 14, 15] },
      user: { id: 3 },
    },
    res
  );
  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(res.corpo.ok, true);
  assert.strictEqual(res.corpo.criado, true);
  assert.deepStrictEqual(res.corpo.incluidos, [11, 15]);
  assert.deepStrictEqual(res.corpo.ignorados, [
    { rascunhoId: 12, motivo: "Nenhum campo do seller pendente." },
    { rascunhoId: 13, motivo: "Rascunho não está em edição." },
    { rascunhoId: 14, motivo: "Rascunho não encontrado." },
  ]);
  assert.ok(recebido, "service chamado");
  assert.strictEqual(recebido.clienteId, 1);
  assert.strictEqual(recebido.clienteSlug, "loja-a");
  assert.strictEqual(recebido.userId, 3);
  assert.deepStrictEqual(recebido.entradas.map((e) => e.rascunhoId), [11, 15]);
  const ids11 = recebido.entradas[0].campos.map((c) => c.id);
  assert.deepStrictEqual(ids11, [
    "atributo:GTIN",
    "atributo:SELLER_PACKAGE_LENGTH",
    "atributo:SELLER_PACKAGE_WIDTH",
    "atributo:SELLER_PACKAGE_HEIGHT",
    "atributo:SELLER_PACKAGE_WEIGHT",
    "custo",
    "estoque",
  ]);
  const custo = recebido.entradas[0].campos.find((c) => c.id === "custo");
  const estoque = recebido.entradas[0].campos.find((c) => c.id === "estoque");
  assert.strictEqual(custo.obrigatorio, false);
  assert.strictEqual(estoque.obrigatorio, true);
  assert.deepStrictEqual(recebido.entradas[1].campos.map((c) => c.id), ["custo", "estoque"]);
  assert.ok(
    eventos.some((e) => e[0] === "statusConta" && e[1] === 1 && e[2] === null),
    "calculou pendencias com obterStatusConta"
  );
  assert.ok(
    eventos.some((e) => e[0] === "atributosCategoria" && e[1] === 1 && e[2] === "MLB1" && e[3] === "99"),
    "calculou pendencias com obterAtributosCategoria"
  );
  assert.ok(
    !eventos.some((e) => e[0] === "statusConta" && e[1] === 2),
    "rascunho de outro cliente nem consulta status"
  );
  console.log("ok — 4b ignorados, entradas e pendencias exatas");

  limparCenario();
  registrarRascunho(12, {
    dados: baseDados({ category_id: null, custo: 30, available_quantity: 5 }),
  });
  callbacks.criarOuAmpliarPedidoImpl = async () => {
    throw new Error("nao deve chamar o service sem campos");
  };
  const resSem = resFake();
  await ctrl.criar(
    { query: {}, body: { clienteSlug: "loja-a", rascunhoIds: [12] }, user: { id: 3 } },
    resSem
  );
  assert.strictEqual(resSem.statusCode, 400);
  assert.strictEqual(resSem.corpo.codigo, "SEM_CAMPOS_DO_SELLER");
  console.log("ok — 4c nenhum campo do seller");
}

async function caso4dAmpliadoEFallbackAtributos() {
  limparCenario();
  registrarRascunho(21, { dados: baseDados({}) });
  atributosImpl = async () => {
    throw new Error("ML caiu");
  };
  let recebido = null;
  callbacks.criarOuAmpliarPedidoImpl = async (a) => {
    recebido = a;
    return {
      criado: false,
      pedido: { id: 5, status: "aberto", token: "t".repeat(64), rascunhoIds: [21], campos: [], respostas: {} },
      incluidos: [],
    };
  };
  const res = resFake();
  await ctrl.criar(
    { query: {}, body: { clienteSlug: "loja-a", rascunhoIds: [21] }, user: { id: 3 } },
    res
  );
  assert.strictEqual(res.statusCode, 200, "ampliado responde 200");
  assert.strictEqual(res.corpo.criado, false);
  assert.deepStrictEqual(recebido.entradas[0].campos.map((c) => c.id), ["custo", "estoque"]);
  console.log("ok — 4d ampliado 200 e fallback sem atributos da categoria");
}

async function caso5ClienteSlugEOutroCliente() {
  limparCenario();
  callbacks.listarPedidosImpl = async () => [];
  const res = resFake();
  await ctrl.listar(
    { query: { clienteSlug: "loja-a" }, body: { clienteSlug: "loja-b" } },
    res
  );
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.corpo.ok, true);
  const chamadaListar = eventos.find((e) => e[0] === "listarPedidos");
  assert.strictEqual(chamadaListar[1].clienteId, 1, "query vence body");
  assert.strictEqual(res.corpo.pedidos.length, 0);

  const r2 = resFake();
  await ctrl.listar({ query: {}, body: { clienteSlug: "loja-b" } }, r2);
  assert.strictEqual(eventos.filter((e) => e[0] === "listarPedidos")[1][1].clienteId, 2, "body como fallback");

  const rSem = resFake();
  await ctrl.listar({ query: {}, body: {} }, rSem);
  assert.strictEqual(rSem.statusCode, 400);
  assert.strictEqual(rSem.corpo.codigo, "CLIENTE_OBRIGATORIO");

  const rInexistente = resFake();
  await ctrl.listar({ query: { clienteSlug: "nao-existe" }, body: {} }, rInexistente);
  assert.strictEqual(rInexistente.statusCode, 404);
  assert.strictEqual(rInexistente.corpo.codigo, "CLIENTE_NAO_ENCONTRADO");

  callbacks.lerPedidoImpl = async (a) => {
    if (a.clienteId !== 1) throw erro(404, "PEDIDO_NAO_ENCONTRADO", "Pedido não encontrado.");
    return {
      id: 9,
      status: "aberto",
      token: "t".repeat(64),
      clienteSlug: "loja-a",
      rascunhoIds: [11],
      campos: [
        { rascunhoId: 11, id: "estoque", rotulo: "Estoque", tipo: "inteiro", unidade: "un", obrigatorio: true },
      ],
      respostas: {},
      expiraEm: "2026-12-20T12:00:00.000Z",
    };
  };
  registrarRascunho(11, { titulo: "Fone", versao: 2, dados: { available_quantity: 3 } });
  const ok = resFake();
  await ctrl.ler(
    { params: { id: "9" }, query: { clienteSlug: "loja-a" }, body: { clienteSlug: "loja-b" }, user: { id: 3 } },
    ok
  );
  assert.strictEqual(ok.statusCode, 200);
  assert.strictEqual(ok.corpo.ok, true);
  assert.strictEqual(ok.corpo.pedido.id, 9);
  assert.strictEqual(ok.corpo.revisao.length, 1);
  assert.strictEqual(ok.corpo.revisao[0].itens[0].de, "3 un");
  assert.strictEqual(ok.corpo.revisao[0].itens[0].para, "—");
  const lerEvent = eventos.filter((e) => e[0] === "lerRascunho").pop();
  assert.deepStrictEqual(lerEvent, ["lerRascunho", 11, 1]);

  const outro = resFake();
  await ctrl.ler({ params: { id: "9" }, query: { clienteSlug: "loja-b" }, body: {} }, outro);
  assert.strictEqual(outro.statusCode, 404);
  assert.strictEqual(outro.corpo.codigo, "PEDIDO_NAO_ENCONTRADO");
  console.log("ok — 5 clienteSlug query>body, cliente 404 e pedido de outro 404");
}

async function casoAcoesInternas() {
  limparCenario();
  callbacks.cancelarPedidoImpl = async (a) => ({ id: a.id, status: "cancelado" });
  const rc = resFake();
  await ctrl.cancelar({ params: { id: "7" }, query: {}, body: { clienteSlug: "loja-a" }, user: { id: 4 } }, rc);
  assert.strictEqual(rc.statusCode, 200);
  assert.deepStrictEqual(rc.corpo, { ok: true, pedido: { id: "7", status: "cancelado" } });
  const evCancel = eventos.filter((e) => e[0] === "cancelarPedido").pop();
  assert.strictEqual(evCancel[1].clienteId, 1);

  callbacks.aplicarPedidoImpl = async () => ({
    pedido: { id: 7, status: "aplicado" },
    aplicados: [{ rascunhoId: 11, versao: 2, campos: ["custo"] }],
    ignorados: [],
  });
  const ra = resFake();
  await ctrl.aplicar(
    {
      params: { id: "7" },
      query: {},
      body: { clienteSlug: "loja-a", versoes: { 11: 1 } },
      user: { id: 4 },
    },
    ra
  );
  assert.strictEqual(ra.statusCode, 200);
  assert.deepStrictEqual(ra.corpo, {
    ok: true,
    pedido: { id: 7, status: "aplicado" },
    aplicados: [{ rascunhoId: 11, versao: 2, campos: ["custo"] }],
    ignorados: [],
  });
  const evAplicar = eventos.filter((e) => e[0] === "aplicarPedido").pop();
  assert.strictEqual(evAplicar[1].userId, 4);
  assert.deepStrictEqual(evAplicar[1].versoes, { 11: 1 });
  assert.strictEqual(evAplicar[1].clienteId, 1);

  callbacks.aplicarPedidoImpl = async () => {
    throw erro(409, "CONFLITO_VERSAO", "alterado", { conflitos: [11, 12] });
  };
  const rconf = resFake();
  await ctrl.aplicar(
    { params: { id: "7" }, query: {}, body: { clienteSlug: "loja-a", versoes: {} }, user: { id: 4 } },
    rconf
  );
  assert.strictEqual(rconf.statusCode, 409);
  assert.strictEqual(rconf.corpo.codigo, "CONFLITO_VERSAO");
  assert.deepStrictEqual(rconf.corpo.conflitos, [11, 12]);
  console.log("ok — cancelar, aplicar e conflitos");
}

async function casoMensagemController() {
  limparCenario();
  const token = "e".repeat(64);
  const pedidoBase = {
    id: 8,
    status: "aberto",
    token,
    clienteSlug: "loja-a",
    rascunhoIds: [11],
    campos: [
      { rascunhoId: 11, id: "estoque", rotulo: "Estoque", tipo: "inteiro", unidade: "un", obrigatorio: true },
    ],
    respostas: {},
    expiraEm: "2026-12-15T01:30:00.000Z",
  };
  callbacks.lerPedidoImpl = async () => pedidoBase;
  registrarRascunho(11, { titulo: "Fone", dados: {} });
  const res = resFake();
  await ctrl.mensagem(
    { params: { id: "8" }, query: { clienteSlug: "loja-a", base: "https://portal.venforce.com.br" }, body: {} },
    res
  );
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.corpo.ok, true);
  assert.strictEqual(res.corpo.link, `https://portal.venforce.com.br/pedido-seller.html?token=${token}`);
  assert.ok(res.corpo.mensagem.includes("• Fone: estoque"));
  assert.ok(res.corpo.mensagem.includes("14/12/2026"));

  const rbase = resFake();
  await ctrl.mensagem(
    { params: { id: "8" }, query: { clienteSlug: "loja-a", base: "ftp://x.com" }, body: {} },
    rbase
  );
  assert.strictEqual(rbase.statusCode, 400);
  assert.strictEqual(rbase.corpo.codigo, "BASE_INVALIDA");

  callbacks.lerPedidoImpl = async () => ({ ...pedidoBase, status: "respondido" });
  const rfech = resFake();
  await ctrl.mensagem(
    { params: { id: "8" }, query: { clienteSlug: "loja-a", base: "https://portal.venforce.com.br" }, body: {} },
    rfech
  );
  assert.strictEqual(rfech.statusCode, 409);
  assert.strictEqual(rfech.corpo.codigo, "PEDIDO_FECHADO");
  console.log("ok — mensagem controller (link, base invalida, fechado)");
}

async function casoPublicoController() {
  limparCenario();
  const pedidoPublico = {
    loja: "Loja A",
    status: "aberto",
    expiraEm: "2026-12-20T12:00:00.000Z",
    respondidoEm: null,
    produtos: [],
  };
  callbacks.lerPublicoImpl = async () => pedidoPublico;
  const res = resFake();
  await ctrl.publicoLer({ params: { token: "f".repeat(64) } }, res);
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(res.corpo, { ok: true, pedido: pedidoPublico });

  const corpos404 = [];
  for (const token of ["abc", "f".repeat(64), "0".repeat(64)]) {
    callbacks.lerPublicoImpl = async () => {
      throw erro(404, "NAO_ENCONTRADO", "Link inválido ou expirado.");
    };
    const r404 = resFake();
    await ctrl.publicoLer({ params: { token } }, r404);
    assert.strictEqual(r404.statusCode, 404);
    corpos404.push(JSON.stringify(r404.corpo));
  }
  assert.strictEqual(new Set(corpos404).size, 1, "corpo 404 identico");
  assert.strictEqual(
    corpos404[0],
    JSON.stringify({ ok: false, codigo: "NAO_ENCONTRADO", motivo: "Link inválido ou expirado." })
  );

  let recebeu = null;
  callbacks.responderPublicoImpl = async (token, opcoes) => {
    recebeu = { token, opcoes };
    return pedidoPublico;
  };
  const rr = resFake();
  await ctrl.publicoResponder(
    { params: { token: "a".repeat(64) }, body: { respostas: { p1: { estoque: 10 } }, enviar: true } },
    rr
  );
  assert.strictEqual(rr.statusCode, 200);
  assert.deepStrictEqual(rr.corpo, { ok: true, pedido: pedidoPublico });
  assert.deepStrictEqual(recebeu, {
    token: "a".repeat(64),
    opcoes: { respostas: { p1: { estoque: 10 } }, enviar: true },
  });

  callbacks.responderPublicoImpl = async () => {
    throw erro(400, "RESPOSTA_INVALIDA", "Algumas respostas estão inválidas.", {
      erros: [{ chave: "p1", campo: "estoque", motivo: "x" }],
    });
  };
  const r400 = resFake();
  await ctrl.publicoResponder({ params: { token: "a".repeat(64) }, body: { respostas: {} } }, r400);
  assert.strictEqual(r400.statusCode, 400);
  assert.strictEqual(r400.corpo.codigo, "RESPOSTA_INVALIDA");
  assert.deepStrictEqual(r400.corpo.erros, [{ chave: "p1", campo: "estoque", motivo: "x" }]);

  callbacks.responderPublicoImpl = async () => {
    throw erro(409, "PEDIDO_FECHADO", "Estas respostas já foram enviadas.");
  };
  const r409 = resFake();
  await ctrl.publicoResponder({ params: { token: "a".repeat(64) }, body: { respostas: {} } }, r409);
  assert.strictEqual(r409.statusCode, 409);
  assert.deepStrictEqual(r409.corpo, {
    ok: false,
    codigo: "PEDIDO_FECHADO",
    motivo: "Estas respostas já foram enviadas.",
  });

  callbacks.lerPublicoImpl = async () => {
    throw new Error("boom");
  };
  const r500 = resFake();
  await ctrl.publicoLer({ params: { token: "a".repeat(64) } }, r500);
  assert.strictEqual(r500.statusCode, 500);
  assert.strictEqual(r500.corpo.ok, false);
  console.log("ok — controller publico (ler, responder, erros exatos)");
}

async function casoFichaAvisos() {
  // SEM_CATEGORIA: campos atuais seguem e aviso vai no 201.
  limparCenario();
  registrarRascunho(41, {
    dados: baseDados({ category_id: null }),
  });
  let recebido = null;
  callbacks.criarOuAmpliarPedidoImpl = async (a) => {
    recebido = a;
    return {
      criado: true,
      pedido: { id: 9, status: "aberto", token: "t".repeat(64), rascunhoIds: [41], campos: [], respostas: {} },
      incluidos: [41],
    };
  };
  let res = resFake();
  await ctrl.criar({ query: {}, body: { clienteSlug: "loja-a", rascunhoIds: [41] }, user: { id: 3 } }, res);
  assert.strictEqual(res.statusCode, 201);
  assert.deepStrictEqual(res.corpo.avisosFicha, [
    {
      rascunhoId: 41,
      codigo: "SEM_CATEGORIA",
      motivo: "A ficha técnica não entrou: escolha a categoria do anúncio.",
    },
  ]);
  assert.deepStrictEqual(recebido.entradas[0].campos.map((c) => c.id), ["custo", "estoque"]);
  console.log("ok — ficha: SEM_CATEGORIA vai no 201 sem derrubar o pedido");

  // 400 SEM_CAMPOS_DO_SELLER também leva avisosFicha.
  limparCenario();
  registrarRascunho(42, {
    dados: baseDados({ category_id: null, custo: 30, available_quantity: 5 }),
  });
  res = resFake();
  await ctrl.criar({ query: {}, body: { clienteSlug: "loja-a", rascunhoIds: [42] }, user: { id: 3 } }, res);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.corpo.codigo, "SEM_CAMPOS_DO_SELLER");
  assert.deepStrictEqual(res.corpo.avisosFicha, [
    {
      rascunhoId: 42,
      codigo: "SEM_CATEGORIA",
      motivo: "A ficha técnica não entrou: escolha a categoria do anúncio.",
    },
  ]);
  console.log("ok — ficha: 400 SEM_CAMPOS_DO_SELLER traz avisosFicha");

  // FICHA_INDISPONIVEL: status sem token não chama obterAtributosCategoria.
  limparCenario();
  registrarRascunho(43, { dados: baseDados({}) });
  statusContaImpl = () => ({ ok: true, mlUserId: null, contaMarca: false, modeloUserProducts: false });
  callbacks.criarOuAmpliarPedidoImpl = async (a) => {
    recebido = a;
    return {
      criado: false,
      pedido: { id: 9, status: "aberto", token: "t".repeat(64), rascunhoIds: [43], campos: [], respostas: {} },
      incluidos: [],
    };
  };
  res = resFake();
  await ctrl.criar({ query: {}, body: { clienteSlug: "loja-a", rascunhoIds: [43] }, user: { id: 3 } }, res);
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(res.corpo.avisosFicha, [
    {
      rascunhoId: 43,
      codigo: "FICHA_INDISPONIVEL",
      motivo: "A ficha técnica não entrou: não foi possível ler a categoria no Mercado Livre.",
    },
  ]);
  assert.ok(!eventos.some((e) => e[0] === "atributosCategoria" && e[2] === "MLB1"), "sem token não chama o ML");
  assert.deepStrictEqual(recebido.entradas[0].campos.map((c) => c.id), ["custo", "estoque"]);
  console.log("ok — ficha: conta sem token é FICHA_INDISPONIVEL sem chamada ao ML");

  // FICHA_INDISPONIVEL quando obterAtributosCategoria devolve erro (ok:false).
  limparCenario();
  registrarRascunho(44, { dados: baseDados({}) });
  atributosImpl = async () => ({ ok: false, motivo: "erro ML" });
  callbacks.criarOuAmpliarPedidoImpl = async (a) => {
    recebido = a;
    return {
      criado: false,
      pedido: { id: 9, status: "aberto", token: "t".repeat(64), rascunhoIds: [44], campos: [], respostas: {} },
      incluidos: [],
    };
  };
  res = resFake();
  await ctrl.criar({ query: {}, body: { clienteSlug: "loja-a", rascunhoIds: [44] }, user: { id: 3 } }, res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.corpo.avisosFicha[0].codigo, "FICHA_INDISPONIVEL");
  console.log("ok — ficha: retorno ok:false é FICHA_INDISPONIVEL");

  // CAMPOS_FORA: aviso com nomes até 5.
  limparCenario();
  registrarRascunho(45, { dados: baseDados({}) });
  atributosImpl = async () => ({
    ok: true,
    atributos: [
      { id: "GRID", name: "Grade", value_type: "grid_id", required: false, tags: {} },
      { id: "GRID2", name: "Outro", value_type: "grid_id", required: false, tags: {} },
    ],
  });
  callbacks.criarOuAmpliarPedidoImpl = async (a) => {
    recebido = a;
    return {
      criado: true,
      pedido: { id: 9, status: "aberto", token: "t".repeat(64), rascunhoIds: [45], campos: [], respostas: {} },
      incluidos: [45],
    };
  };
  res = resFake();
  await ctrl.criar({ query: {}, body: { clienteSlug: "loja-a", rascunhoIds: [45] }, user: { id: 3 } }, res);
  assert.strictEqual(res.statusCode, 201);
  assert.deepStrictEqual(res.corpo.avisosFicha, [
    {
      rascunhoId: 45,
      codigo: "CAMPOS_FORA",
      motivo: "2 campo(s) da ficha técnica não entraram no pedido: Grade, Outro.",
    },
  ]);
  console.log("ok — ficha: CAMPOS_FORA conta os que caíram por tipo/teto");

  // Rascunho com SÓ campos de ficha entra no pedido.
  limparCenario();
  registrarRascunho(46, {
    dados: baseDados({ custo: 30, available_quantity: 5, attributes: [{ id: "GTIN", value_name: "7891234567895" }] }),
  });
  statusContaImpl = () => ({ ok: true, mlUserId: "99", contaMarca: false, modeloUserProducts: false });
  atributosImpl = async () => ({
    ok: true,
    atributos: [
      {
        id: "BRAND",
        name: "Marca",
        value_type: "list",
        values: [{ id: "9344", name: "Nike" }],
        required: false,
        tags: {},
      },
    ],
  });
  callbacks.criarOuAmpliarPedidoImpl = async (a) => {
    recebido = a;
    return {
      criado: true,
      pedido: { id: 9, status: "aberto", token: "t".repeat(64), rascunhoIds: [46], campos: [], respostas: {} },
      incluidos: [46],
    };
  };
  res = resFake();
  await ctrl.criar({ query: {}, body: { clienteSlug: "loja-a", rascunhoIds: [46] }, user: { id: 3 } }, res);
  assert.strictEqual(res.statusCode, 201);
  assert.deepStrictEqual(res.corpo.avisosFicha, []);
  assert.deepStrictEqual(recebido.entradas[0].campos.map((c) => c.id), ["atributo:BRAND"]);
  assert.strictEqual(recebido.entradas[0].campos[0].secao, "ficha");
  assert.deepStrictEqual(recebido.entradas[0].campos[0].opcoes, [{ id: "9344", nome: "Nike" }]);
  console.log("ok — ficha: rascunho só com ficha entra no pedido");
}

(async () => {
  await caso4CriarFiltros();
  await caso4dAmpliadoEFallbackAtributos();
  await caso5ClienteSlugEOutroCliente();
  await casoAcoesInternas();
  await casoMensagemController();
  await casoPublicoController();
  await casoFichaAvisos();
  assert.strictEqual(chamadasMl, 0, "nenhum teste tocou mlFetch");
  console.log("TODOS OS TESTES DO CONTROLLER OK");
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
