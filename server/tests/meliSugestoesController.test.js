// server/tests/meliSugestoesController.test.js
// Controller das sugestões por histórico: validações, isolamento e resposta.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

const chamadasService = [];
const chamadasEnsure = [];
const chamadasMl = [];
let implSugerir = async () => ({ categoria: "MLB123", base: 0, campos: {} });

const stubs = {
  meliAnunciosService: {
    resolverCliente: async (slug) =>
      slug === "loja-a" ? { id: 1, slug: "loja-a" } : slug === "loja-b" ? { id: 2, slug: "loja-b" } : null,
  },
  meliSugestoesService: {
    sugerirParaCategoria: async (args) => {
      chamadasService.push(args);
      return implSugerir(args);
    },
  },
  meliRascunhosService: {
    ensureSchema: async () => {
      chamadasEnsure.push(true);
      throw new Error("ensureSchema nao pode ser chamado pelo controller de sugestoes");
    },
  },
  "utils/mlClient": {
    mlFetch: async (...args) => {
      chamadasMl.push(args);
      throw new Error("mlFetch nao pode ser chamado");
    },
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  for (const nome of Object.keys(stubs)) {
    if (request.endsWith(`/${nome}`) || request.endsWith(nome)) return stubs[nome];
  }
  return originalLoad.call(this, request, parent, isMain);
};
const ctrl = require("../controllers/meliSugestoesController");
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

(async () => {
  // 1) Sucesso: repassa cliente resolvido, categoria e rascunho; resposta no contrato.
  {
    chamadasService.length = 0;
    implSugerir = async () => ({
      categoria: "MLB123",
      base: 12,
      campos: { condition: [{ valor: "new", n: 10 }] },
    });
    const res = resFake();
    await ctrl.sugerir({ query: { clienteSlug: "loja-a", category_id: "MLB123", rascunho: "7" }, body: {} }, res);
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.corpo, {
      ok: true,
      categoria: "MLB123",
      base: 12,
      campos: { condition: [{ valor: "new", n: 10 }] },
    });
    assert.deepStrictEqual(chamadasService[0], { clienteId: 1, categoryId: "MLB123", excluirRascunhoId: 7 });

    // rascunho ausente/vazio → null
    for (const q of [
      { clienteSlug: "loja-a", category_id: "MLB123" },
      { clienteSlug: "loja-a", category_id: "MLB123", rascunho: "" },
      { clienteSlug: "loja-a", category_id: "MLB123", rascunho: "  " },
    ]) {
      const r = resFake();
      await ctrl.sugerir({ query: q, body: {} }, r);
      assert.strictEqual(r.statusCode, 200);
      assert.strictEqual(chamadasService[chamadasService.length - 1].excluirRascunhoId, null);
    }
    console.log("ok — 1) sucesso e rascunho opcional");
  }

  // 2) Isolamento: slug da query vence o do body; body vale quando não há query.
  {
    chamadasService.length = 0;
    implSugerir = async () => ({ categoria: "MLB123", base: 0, campos: {} });
    let res = resFake();
    await ctrl.sugerir(
      { query: { clienteSlug: "loja-a", category_id: "MLB123" }, body: { clienteSlug: "loja-b" } },
      res
    );
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(chamadasService[0].clienteId, 1, "usa o cliente da query (guard)");

    res = resFake();
    await ctrl.sugerir({ query: { category_id: "MLB123" }, body: { clienteSlug: "loja-b" } }, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(chamadasService[1].clienteId, 2, "body só quando query não traz slug");
    console.log("ok — 2) isolamento entre clientes no controller");
  }

  // 3) Sem slug: 400 CLIENTE_OBRIGATORIO; inexistente: 404 CLIENTE_NAO_ENCONTRADO.
  {
    chamadasService.length = 0;
    let res = resFake();
    await ctrl.sugerir({ query: { category_id: "MLB123" }, body: {} }, res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.corpo.codigo, "CLIENTE_OBRIGATORIO");
    assert.strictEqual(res.corpo.ok, false);
    assert.ok(res.corpo.motivo);

    res = resFake();
    await ctrl.sugerir({ query: { clienteSlug: "nao-existe", category_id: "MLB123" }, body: {} }, res);
    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(res.corpo.codigo, "CLIENTE_NAO_ENCONTRADO");
    assert.strictEqual(chamadasService.length, 0, "não chama o service sem cliente válido");
    console.log("ok — 3) cliente obrigatório / não encontrado");
  }

  // 4) Categoria inválida: "123", "MLA1", ausente.
  {
    chamadasService.length = 0;
    for (const cat of ["123", "MLA1", undefined, "", "MLB", "MLB1234567890123"]) {
      const q = { clienteSlug: "loja-a" };
      if (cat !== undefined) q.category_id = cat;
      const res = resFake();
      await ctrl.sugerir({ query: q, body: {} }, res);
      assert.strictEqual(res.statusCode, 400, `categoria ${String(cat)}`);
      assert.strictEqual(res.corpo.codigo, "CATEGORIA_INVALIDA");
    }
    assert.strictEqual(chamadasService.length, 0);
    console.log("ok — 4) categoria inválida");
  }

  // 5) Rascunho inválido: "abc", "0", "-1" e acima do int4 do Postgres.
  {
    chamadasService.length = 0;
    for (const rasc of ["abc", "0", "-1", "1.5", "2147483648", "99999999999"]) {
      const res = resFake();
      await ctrl.sugerir(
        { query: { clienteSlug: "loja-a", category_id: "MLB123", rascunho: rasc }, body: {} },
        res
      );
      assert.strictEqual(res.statusCode, 400, `rascunho ${rasc}`);
      assert.strictEqual(res.corpo.codigo, "RASCUNHO_INVALIDO");
    }
    assert.strictEqual(chamadasService.length, 0);

    // Limite exato do integer do Postgres passa.
    const resMax = resFake();
    await ctrl.sugerir(
      { query: { clienteSlug: "loja-a", category_id: "MLB123", rascunho: "2147483647" }, body: {} },
      resMax
    );
    assert.strictEqual(resMax.statusCode, 200);
    assert.strictEqual(chamadasService[0].excluirRascunhoId, 2147483647);
    console.log("ok — 5) rascunho inválido (inclui overflow int4)");
  }

  // 6) Sem histórico (inclusive equivalente ao 42P01 tratado no service):
  //    200 { ok:true, categoria, base:0, campos:{} }.
  {
    implSugerir = async () => ({ categoria: "MLB123", base: 0, campos: {} });
    const res = resFake();
    await ctrl.sugerir({ query: { clienteSlug: "loja-a", category_id: "MLB123" }, body: {} }, res);
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.corpo, { ok: true, categoria: "MLB123", base: 0, campos: {} });
    assert.strictEqual(chamadasEnsure.length, 0);
    console.log("ok — 6) sem histórico / tabela inexistente tratada no service");
  }

  // 7) Erro inesperado do db: 500 ERRO_INTERNO sem vazar a mensagem do banco.
  {
    implSugerir = async () => {
      throw new Error('relation "segredo_xyz" does not exist SEGREDO_DO_BANCO');
    };
    const originalError = console.error;
    console.error = () => {};
    const res = resFake();
    await ctrl.sugerir({ query: { clienteSlug: "loja-a", category_id: "MLB123" }, body: {} }, res);
    console.error = originalError;
    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(res.corpo.codigo, "ERRO_INTERNO");
    assert.strictEqual(res.corpo.ok, false);
    assert.ok(res.corpo.motivo);
    const bruto = JSON.stringify(res.corpo);
    assert.ok(!bruto.includes("SEGREDO_DO_BANCO"));
    assert.ok(!bruto.includes("segredo_xyz"));
    console.log("ok — 7) erro interno sem detalhe do banco");
  }

  // 8) Nenhuma rede: controller não referencia mlFetch e nada chamou o ML.
  {
    const fonte = fs.readFileSync(path.join(__dirname, "..", "controllers", "meliSugestoesController.js"), "utf8");
    assert.ok(!/mlFetch|mlClient/.test(fonte), "controller não referencia mlFetch/mlClient");
    assert.ok(!/ensureSchema/.test(fonte), "controller não chama ensureSchema");
    assert.strictEqual(chamadasEnsure.length, 0, "ensureSchema não foi chamado");
    assert.strictEqual(chamadasMl.length, 0, "mlFetch não foi chamado");
    console.log("ok — 8) sem rede e sem ensureSchema");
  }

  console.log("\nTodos os testes de meliSugestoesController passaram.");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
