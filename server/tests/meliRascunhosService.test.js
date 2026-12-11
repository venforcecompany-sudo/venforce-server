// server/tests/meliRascunhosService.test.js
// Rascunhos de anúncio ML: clonar (puro) e as consultas ao banco (stub).
const assert = require("assert");
const Module = require("module");

const consultas = [];
let respostaDb = () => ({ rows: [] });
const chamadasMl = [];
let mlImpl = async () => ({ ok: false, status: 404, data: null });

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("config/database")) {
    return {
      query: async (sql, params) => {
        consultas.push({ sql: String(sql), params });
        return respostaDb(String(sql), params);
      },
    };
  }
  if (request.includes("utils/mlClient")) {
    return { mlFetch: async (...args) => { chamadasMl.push(args); return mlImpl(...args); } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const svc = require("../services/meliAnuncios/meliRascunhosService");
Module._load = originalLoad;

function linha(over) {
  return Object.assign(
    {
      id: 7, cliente_id: 1, cliente_slug: "loja", cliente_conta_id: null, origem: "zero", origem_ref: null,
      titulo: "Fone", dados_json: { title: "Fone", pictures: [{ source: "https://a/1.jpg" }] },
      status: "rascunho", versao: 3, item_id: null, permalink: null, ultimo_erro_json: null,
      created_at: "2026-12-11", updated_at: "2026-12-11", publicado_em: null,
    },
    over || {}
  );
}

(async () => {
  // 1) normalizarItemId aceita MLB, MLB-123 e link do anúncio.
  assert.strictEqual(svc.normalizarItemId("MLB4012345678"), "MLB4012345678");
  assert.strictEqual(svc.normalizarItemId("mlb-4012345678"), "MLB4012345678");
  assert.strictEqual(
    svc.normalizarItemId("https://produto.mercadolivre.com.br/MLB-4012345678-fone-jbl-_JM"),
    "MLB4012345678"
  );
  assert.strictEqual(svc.normalizarItemId("abc"), null);
  console.log("ok — normalizar MLB e link");

  // 2) itemParaDados: copia o produto, não o SKU; fotos de variação viram URL.
  {
    const dados = svc.itemParaDados(
      {
        id: "MLB1", title: "Fone JBL", category_id: "MLB1234", condition: "new", listing_type_id: "gold_pro",
        price: 299.9, currency_id: "BRL", buying_mode: "buy_it_now", available_quantity: 40,
        pictures: [{ id: "P1", secure_url: "https://img/1.jpg" }, { id: "P2", url: "http://img/2.jpg" }],
        attributes: [
          { id: "BRAND", value_id: "1", value_name: "JBL" },
          { id: "SELLER_SKU", value_name: "SKU-ORIGEM" },
          { id: "COLOR", value_id: null, value_name: null },
        ],
        sale_terms: [{ id: "WARRANTY_TYPE", value_name: "Garantia do vendedor" }],
        variations: [{ price: 299.9, attribute_combinations: [{ id: "COLOR", value_name: "Preto" }], picture_ids: ["P2"], seller_custom_field: "X" }],
      },
      "Descrição original"
    );
    assert.strictEqual(dados.title, "Fone JBL");
    assert.strictEqual(dados.description, "Descrição original");
    assert.deepStrictEqual(dados.pictures, [{ source: "https://img/1.jpg" }, { source: "http://img/2.jpg" }]);
    assert.deepStrictEqual(dados.attributes.map((a) => a.id), ["BRAND"]);
    assert.strictEqual(dados.available_quantity, undefined, "estoque não é copiado");
    assert.deepStrictEqual(dados.variations[0].picture_ids, ["http://img/2.jpg"]);
    assert.strictEqual(dados.variations[0].seller_custom_field, undefined);
    assert.strictEqual(dados.shipping, undefined, "sem shipping no original, nada inventado");
  }
  // 2b) Loja oficial e modo de frete vêm junto (Rikam: marca + me2).
  {
    const dados = svc.itemParaDados({
      id: "MLB2", title: "Meia", category_id: "MLB108791", price: 69.9, official_store_id: 4321,
      shipping: { mode: "me2", free_shipping: true, local_pick_up: false, logistic_type: "fulfillment", dimensions: "15x15x15,200", tags: ["x"] },
    });
    assert.strictEqual(dados.official_store_id, 4321);
    assert.deepStrictEqual(dados.shipping, { mode: "me2", free_shipping: true, local_pick_up: false });
    console.log("ok — clonar copia o produto e não o SKU/estoque");
  }

  // 3) lerItemParaClonar: item + descrição; 404 vira erro legível.
  {
    mlImpl = async (_c, path) => {
      if (path.startsWith("/items/MLB5512345678?")) return { ok: true, status: 200, data: { id: "MLB5512345678", title: "T", category_id: "MLB108791", pictures: [] } };
      if (path === "/categories/MLB108791") return { ok: true, status: 200, data: { id: "MLB108791", name: "Meias" } };
      if (path === "/items/MLB5512345678/description") return { ok: true, status: 200, data: { plain_text: "D" } };
      return { ok: false, status: 404, data: null };
    };
    const r = await svc.lerItemParaClonar({ clienteId: 1, mlUserId: "9", itemId: "MLB-5512345678" });
    assert.strictEqual(r.itemId, "MLB5512345678");
    assert.strictEqual(r.dados.description, "D");
    assert.strictEqual(r.dados.category_name, "Meias", "nome da categoria para a tela");
    await assert.rejects(
      () => svc.lerItemParaClonar({ clienteId: 1, mlUserId: "9", itemId: "MLB999999" }),
      (e) => e.statusCode === 404 && e.codigo === "ANUNCIO_NAO_ENCONTRADO"
    );
    console.log("ok — ler anúncio para clonar");
  }

  // 4) Leitura sempre presa ao cliente; outro cliente = 404.
  {
    consultas.length = 0;
    respostaDb = (sql) => (sql.includes("SELECT * FROM meli_anuncio_rascunhos WHERE id") ? { rows: [] } : { rows: [] });
    await assert.rejects(() => svc.lerRascunho({ id: 7, clienteId: 2 }), (e) => e.statusCode === 404);
    const sel = consultas.find((c) => c.sql.includes("WHERE id = $1 AND cliente_id = $2"));
    assert.deepStrictEqual(sel.params, [7, 2]);
    console.log("ok — rascunho é sempre lido com o cliente");
  }

  // 5) Salvar com versão antiga → 409 CONFLITO_VERSAO com a versão atual.
  {
    respostaDb = (sql) => {
      if (sql.includes("SELECT * FROM meli_anuncio_rascunhos WHERE id")) return { rows: [linha({ versao: 5 })] };
      if (sql.includes("UPDATE meli_anuncio_rascunhos")) return { rows: [] };
      return { rows: [] };
    };
    await assert.rejects(
      () => svc.atualizarRascunho({ id: 7, clienteId: 1, dados: { title: "Novo" }, versao: 4 }),
      (e) => e.statusCode === 409 && e.codigo === "CONFLITO_VERSAO" && e.versaoAtual === 5
    );
    console.log("ok — conflito de versão entre abas");
  }

  // 6) Salvar ok: incrementa versão, título vem do family_name/title, e o
  //    clienteSlug do formulário não vai para o JSON.
  {
    consultas.length = 0;
    respostaDb = (sql, params) => {
      if (sql.includes("SELECT * FROM meli_anuncio_rascunhos WHERE id")) return { rows: [linha()] };
      if (sql.includes("UPDATE meli_anuncio_rascunhos")) {
        return { rows: [linha({ versao: 4, titulo: params[1], dados_json: JSON.parse(params[0]) })] };
      }
      return { rows: [] };
    };
    const r = await svc.atualizarRascunho({ id: 7, clienteId: 1, versao: 3, dados: { family_name: "Fone JBL", clienteSlug: "x" } });
    assert.strictEqual(r.versao, 4);
    assert.strictEqual(r.titulo, "Fone JBL");
    assert.strictEqual(r.dados.clienteSlug, undefined);
    const upd = consultas.find((c) => c.sql.includes("UPDATE meli_anuncio_rascunhos"));
    assert.ok(upd.sql.includes("versao = versao + 1"));
    assert.ok(upd.sql.includes("AND versao = $7"));
    console.log("ok — salvar rascunho");
  }

  // 7) Rascunho publicado não é editado nem descartado.
  {
    respostaDb = (sql) => (sql.includes("SELECT * FROM meli_anuncio_rascunhos WHERE id") ? { rows: [linha({ status: "publicado" })] } : { rows: [] });
    await assert.rejects(() => svc.atualizarRascunho({ id: 7, clienteId: 1, versao: 3, dados: {} }), (e) => e.codigo === "RASCUNHO_FECHADO");
    await assert.rejects(() => svc.arquivarRascunho({ id: 7, clienteId: 1 }), (e) => e.codigo === "RASCUNHO_PUBLICADO");
    await assert.rejects(() => svc.reservarParaPublicar({ id: 7, clienteId: 1 }), (e) => e.codigo === "RASCUNHO_FECHADO");
    console.log("ok — publicado fica só leitura");
  }

  // 8) Trava de publicação: segundo clique (UPDATE sem linha) → 409.
  {
    respostaDb = (sql) => {
      if (sql.includes("SELECT * FROM meli_anuncio_rascunhos WHERE id")) return { rows: [linha({ status: "publicando" })] };
      return { rows: [] };
    };
    await assert.rejects(() => svc.reservarParaPublicar({ id: 7, clienteId: 1 }), (e) => e.codigo === "PUBLICACAO_EM_ANDAMENTO");
    console.log("ok — publicação não roda duas vezes");
  }

  // 9) Lista padrão: só rascunhos do cliente, sem os dados completos.
  {
    consultas.length = 0;
    respostaDb = (sql) => (sql.includes("ORDER BY updated_at DESC") ? { rows: [linha()] } : { rows: [] });
    const lista = await svc.listarRascunhos({ clienteId: 1 });
    assert.strictEqual(lista.length, 1);
    assert.strictEqual(lista[0].dados, undefined);
    assert.strictEqual(lista[0].capa, "https://a/1.jpg");
    const sel = consultas.find((c) => c.sql.includes("ORDER BY updated_at DESC"));
    assert.deepStrictEqual(sel.params, [1, "rascunho", 50]);
    console.log("ok — listar rascunhos");
  }

  console.log("\nTodos os testes de meliRascunhosService passaram.");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
