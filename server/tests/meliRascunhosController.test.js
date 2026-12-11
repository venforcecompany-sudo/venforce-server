// server/tests/meliRascunhosController.test.js
// Controller dos rascunhos: cliente certo, publicação e falha de publicação.
const assert = require("assert");
const Module = require("module");

const eventos = [];
let criarItemImpl = async () => ({ ok: true, item_id: "MLB1", permalink: "https://p", publicacaoId: 9, status: "active" });

let statusContaImpl = () => ({ ok: true, mlUserId: "99", modeloUserProducts: false });
const stubs = {
  "meliAnunciosService": {
    resolverCliente: async (slug) => (slug === "loja-a" ? { id: 1, slug: "loja-a" } : slug === "loja-b" ? { id: 2, slug: "loja-b" } : null),
    resolverContextoConta: async () => ({ mlUserId: "99", contaId: null }),
  },
  "meliCriacaoService": {
    obterStatusConta: async () => statusContaImpl(),
    completarLojaOficial: require("../services/meliAnuncios/meliCriacaoService").completarLojaOficial,
    obterAtributosCategoria: async () => ({ ok: true, atributos: [] }),
    validarNoMercadoLivre: async () => ({ ok: true, valido: true, erros: [] }),
    createMercadoLivreItem: (...a) => criarItemImpl(...a),
  },
  "meliRascunhosService": {
    lerRascunho: async ({ id, clienteId }) => {
      eventos.push(["ler", id, clienteId]);
      return { id: Number(id), clienteContaId: null, versao: 1, dados: { title: "Fone" } };
    },
    reservarParaPublicar: async ({ id, clienteId }) => {
      eventos.push(["reservar", id, clienteId]);
      return { id: Number(id), cliente_conta_id: null, dados_json: { title: "Fone" } };
    },
    concluirPublicacao: async (a) => { eventos.push(["concluir", a.itemId]); return { id: a.id, status: "publicado" }; },
    registrarFalhaPublicacao: async (a) => { eventos.push(["falha", a.erro.codigo]); return { id: a.id }; },
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  for (const nome of Object.keys(stubs)) {
    if (request.endsWith(`/${nome}`)) return stubs[nome];
  }
  return originalLoad.call(this, request, parent, isMain);
};
const ctrl = require("../controllers/meliRascunhosController");
Module._load = originalLoad;

function resFake() {
  return {
    statusCode: 200, corpo: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.corpo = b; return this; },
  };
}

(async () => {
  // 1) Query vence o body — a mesma ordem do guard de carteira.
  {
    eventos.length = 0;
    const res = resFake();
    await ctrl.ler({ params: { id: "7" }, query: { clienteSlug: "loja-a" }, body: { clienteSlug: "loja-b" } }, res);
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(eventos[0], ["ler", "7", 1], "usa o cliente da query (o que o guard autorizou)");
    console.log("ok — clienteSlug na mesma ordem do guard");
  }

  // 2) Sem cliente: 400; cliente inexistente: 404.
  {
    const r1 = resFake();
    await ctrl.ler({ params: { id: "7" }, query: {}, body: {} }, r1);
    assert.strictEqual(r1.statusCode, 400);
    const r2 = resFake();
    await ctrl.ler({ params: { id: "7" }, query: { clienteSlug: "nao-existe" } }, r2);
    assert.strictEqual(r2.statusCode, 404);
    console.log("ok — cliente obrigatório");
  }

  // 3) Publicar com sucesso: reserva → cria no ML → conclui.
  {
    eventos.length = 0;
    const res = resFake();
    await ctrl.publicar({ params: { id: "7" }, query: {}, body: { clienteSlug: "loja-a" }, user: { id: 3 } }, res);
    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(res.corpo.item_id, "MLB1");
    assert.deepStrictEqual(eventos.map((e) => e[0]), ["reservar", "concluir"]);
    console.log("ok — publicar rascunho");
  }

  // 4) ML recusa: o rascunho volta a ser editável com o erro guardado.
  {
    eventos.length = 0;
    criarItemImpl = async () => ({ ok: false, codigo: "ML_API_ERROR", motivo: "Categoria inválida", erros: [{ campo: "category_id" }], http: 400 });
    const res = resFake();
    await ctrl.publicar({ params: { id: "7" }, query: {}, body: { clienteSlug: "loja-a" } }, res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.erros[0].campo, "category_id");
    assert.deepStrictEqual(eventos.map((e) => e[0]), ["reservar", "falha"]);
    console.log("ok — falha ao publicar libera o rascunho");
  }

  // 5) Exceção no meio: também libera o rascunho.
  {
    eventos.length = 0;
    criarItemImpl = async () => { throw new Error("boom"); };
    const res = resFake();
    const erroOriginal = console.error;
    console.error = () => {};
    await ctrl.publicar({ params: { id: "7" }, query: {}, body: { clienteSlug: "loja-a" } }, res);
    console.error = erroOriginal;
    assert.strictEqual(res.statusCode, 500);
    assert.deepStrictEqual(eventos.map((e) => e[0]), ["reservar", "falha"]);
    console.log("ok — exceção ao publicar libera o rascunho");
  }

  // 6) Pendências usam a categoria e devolvem a contagem.
  {
    const res = resFake();
    await ctrl.pendencias({ params: { id: "7" }, query: { clienteSlug: "loja-a" } }, res);
    assert.strictEqual(res.statusCode, 200);
    assert.ok(Array.isArray(res.corpo.itens));
    assert.ok(res.corpo.itens.some((i) => i.id === "categoria"));
    console.log("ok — pendências do rascunho");
  }

  // 7) Conta de marca: várias lojas → pendência; uma loja só → preenchida, sem pendência.
  {
    statusContaImpl = () => ({ ok: true, mlUserId: "99", contaMarca: true, lojasOficiais: [{ id: 3555 }, { id: 447884 }] });
    let res = resFake();
    await ctrl.pendencias({ params: { id: "7" }, query: { clienteSlug: "loja-a" } }, res);
    const loja = res.corpo.itens.find((i) => i.id === "loja_oficial");
    assert.ok(loja && loja.bloqueia === true);
    statusContaImpl = () => ({ ok: true, mlUserId: "99", contaMarca: true, lojasOficiais: [{ id: 447884 }] });
    res = resFake();
    await ctrl.pendencias({ params: { id: "7" }, query: { clienteSlug: "loja-a" } }, res);
    assert.ok(!res.corpo.itens.some((i) => i.id === "loja_oficial"));
    statusContaImpl = () => ({ ok: true, mlUserId: "99", modeloUserProducts: false });
    console.log("ok — loja oficial nas pendências");
  }

  console.log("\nTodos os testes de meliRascunhosController passaram.");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
