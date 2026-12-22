// server/tests/meliSugestoesService.test.js
// Sugestões por histórico de campos: agregação pura + consulta no db falso.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");
const { execFileSync } = require("child_process");

const consultas = [];
const linhas = [];
let respostaForcada = null;
const chamadasMl = [];

function categoriaDe(dados) {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return null;
  return dados.category_id;
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("config/database")) {
    return {
      query: async (sql, params) => {
        const texto = String(sql);
        consultas.push({ sql: texto, params });
        if (/\b(CREATE|ALTER|DROP)\b/i.test(texto)) {
          throw new Error("DDL proibido na rota de sugestoes");
        }
        if (!texto.includes("-- SUGESTOES_RASCUNHOS")) return { rows: [] };
        if (respostaForcada) return respostaForcada(params);
        const [clienteId, categoryId, excluirId, limite] = params || [];
        let out = linhas.filter((r) => r.cliente_id === clienteId && categoriaDe(r.dados_json) === categoryId);
        if (excluirId != null) out = out.filter((r) => r.id !== excluirId);
        out = out.slice().sort((a, b) => {
          const ta = new Date(a.updated_at).getTime();
          const tb = new Date(b.updated_at).getTime();
          return tb - ta || b.id - a.id;
        });
        return { rows: out.slice(0, limite) };
      },
    };
  }
  if (request.includes("utils/mlClient")) {
    return {
      mlFetch: async (...args) => {
        chamadasMl.push(args);
        throw new Error("mlFetch nao pode ser chamado");
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const svc = require("../services/meliAnuncios/meliSugestoesService");
Module._load = originalLoad;

function limparLinhas() {
  linhas.length = 0;
}

function emb(id, number, unit) {
  return { id, value_struct: { number, unit } };
}

function embTexto(id, value_name) {
  return { id, value_name };
}

(async () => {
  // 1) Agregação e ordenação: contagens, empate pelo mais recente, corte em
  //    limite e mesmo valor 2x no mesmo rascunho conta 1.
  {
    const campos = svc.agregarSugestoes(
      [
        {
          condition: "new",
          listing_type_id: "gold_special",
          attributes: [
            { id: "BRAND", value_id: "1", value_name: "Acme" },
            { id: "BRAND", value_id: "1", value_name: "Acme" },
          ],
        },
        { condition: "used", listing_type_id: "gold_pro", attributes: [{ id: "BRAND", value_id: "1", value_name: "Acme" }] },
        { condition: "new", listing_type_id: "gold_pro" },
        { condition: "used", listing_type_id: "gold_special" },
        { condition: "new", listing_type_id: "gold_special" },
      ],
      { limite: 5 }
    );
    assert.deepStrictEqual(campos.condition, [
      { valor: "new", n: 3 },
      { valor: "used", n: 2 },
    ]);
    assert.deepStrictEqual(campos.listing_type_id, [
      { valor: "gold_special", n: 3 },
      { valor: "gold_pro", n: 2 },
    ]);
    assert.deepStrictEqual(campos.atributos.BRAND, [{ value_id: "1", value_name: "Acme", n: 2 }]);

    // Empate: valor visto mais recentemente primeiro.
    const empate = svc.agregarSugestoes([
      { condition: "new" },
      { condition: "used" },
      { condition: "new" },
      { condition: "used" },
    ]);
    assert.deepStrictEqual(empate.condition, [
      { valor: "new", n: 2 },
      { valor: "used", n: 2 },
    ]);

    // Corte em limite.
    const corte = svc.agregarSugestoes(
      [
        { listing_type_id: "gold_special" },
        { listing_type_id: "gold_pro" },
        { listing_type_id: "free" },
        { listing_type_id: "gold_special" },
        { listing_type_id: "gold_pro" },
        { listing_type_id: "free" },
      ],
      { limite: 2 }
    );
    assert.deepStrictEqual(corte.listing_type_id, [
      { valor: "gold_special", n: 2 },
      { valor: "gold_pro", n: 2 },
    ]);
    console.log("ok — 1) agregação, desempate e corte");
  }

  // 2) Exclusão do rascunho aberto; arquivados e publicados entram; consulta
  //    única com marcador e ensureSchema antes.
  {
    limparLinhas();
    consultas.length = 0;
    linhas.push(
      { id: 10, cliente_id: 1, status: "rascunho", dados_json: { category_id: "MLB100", condition: "new" }, updated_at: "2026-12-20T10:00:00Z" },
      { id: 11, cliente_id: 1, status: "arquivado", dados_json: { category_id: "MLB100", condition: "new" }, updated_at: "2026-12-20T11:00:00Z" },
      { id: 12, cliente_id: 1, status: "publicado", dados_json: { category_id: "MLB100", condition: "used" }, updated_at: "2026-12-20T12:00:00Z" },
      { id: 13, cliente_id: 1, status: "rascunho", dados_json: { category_id: "MLB100", condition: "used" }, updated_at: "2026-12-20T13:00:00Z" }
    );
    const r = await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB100", excluirRascunhoId: 13 });
    assert.strictEqual(r.categoria, "MLB100");
    assert.strictEqual(r.base, 3);
    assert.deepStrictEqual(r.campos.condition, [
      { valor: "new", n: 2 },
      { valor: "used", n: 1 },
    ]);
    const select = consultas.filter((c) => c.sql.includes("-- SUGESTOES_RASCUNHOS"));
    assert.strictEqual(select.length, 1, "uma única consulta de sugestões");
    assert.deepStrictEqual(select[0].params, [1, "MLB100", 13, 300]);
    assert.ok(/ORDER BY\s+updated_at DESC,\s*id DESC/i.test(select[0].sql), "ordenação por recência");
    assert.ok(/LIMIT \$4/i.test(select[0].sql), "limite parametrizado");
    assert.ok(!/status/i.test(select[0].sql), "todos os status entram");
    assert.ok(
      !consultas.some((c) => /\b(CREATE|ALTER|DROP)\b/i.test(c.sql)),
      "nenhum DDL: a rota de sugestões é só leitura"
    );

    // Sem exclusão: todos entram e o empate desempata pelo mais recente (id 13).
    const r2 = await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB100" });
    assert.strictEqual(r2.base, 4);
    assert.deepStrictEqual(r2.campos.condition, [
      { valor: "used", n: 2 },
      { valor: "new", n: 2 },
    ]);
    const select2 = consultas.filter((c) => c.sql.includes("-- SUGESTOES_RASCUNHOS"))[1];
    assert.strictEqual(select2.params[2], null);
    console.log("ok — 2) exclusão do rascunho aberto e inclusão de arquivados/publicados");
  }

  // 3) Lista branca: nada proibido vaza; SELLER_PACKAGE_* só em embalagem.
  {
    const dados = {
      category_id: "MLB100",
      condition: "new",
      listing_type_id: "gold_special",
      frete: "gratis",
      price: 1234.56,
      custo: 789.01,
      available_quantity: 42,
      title: "TITULO_SECRETO",
      family_name: "FAMILIA_SECRETA",
      pictures: [{ source: "https://img-secreta/1.jpg" }],
      description: "DESCRICAO_SECRETA",
      official_store_id: 98765,
      item_id: "MLB9999999999",
      seller_custom_field: "SKU_SECRETO",
      imposto_pct: 13,
      taxa_fixa: 7.5,
      promocao: { id: "PROMO_SECRETA", preco: 99.9 },
      tokens: { access_token: "TOKEN_SECRETO" },
      ids: [77777],
      sale_terms: [
        { id: "WARRANTY_TYPE", value_id: "2230280", value_name: "Garantia do vendedor" },
        { id: "WARRANTY_TIME", value_name: "90 dias" },
      ],
      attributes: [
        { id: "BRAND", value_id: "123", value_name: "Acme" },
        { id: "GTIN", value_id: "789", value_name: "7891234567890" },
        { id: "EMPTY_GTIN_REASON", value_id: "1", value_name: "GTIN_VAZIO_SECRETO" },
        { id: "SELLER_SKU", value_name: "SKU_ATRIBUTO_SECRETO" },
        emb("SELLER_PACKAGE_HEIGHT", 10, "cm"),
        emb("SELLER_PACKAGE_WIDTH", 20, "cm"),
        emb("SELLER_PACKAGE_LENGTH", 30, "cm"),
        emb("SELLER_PACKAGE_WEIGHT", 500, "g"),
      ],
      variations: [
        {
          attribute_combinations: [{ id: "COR_VARIACAO", value_name: "VAR_SECRETA" }],
          attributes: [{ id: "TAM_VARIACAO", value_name: "TAM_SECRETO" }],
          price: 55.5,
          seller_custom_field: "SKU_VAR_SECRETO",
        },
      ],
    };
    const campos = svc.agregarSugestoes([dados], { limite: 5 });
    const bruto = JSON.stringify(campos);
    const proibidos = [
      "TITULO_SECRETO", "FAMILIA_SECRETA", "img-secreta", "DESCRICAO_SECRETA", "98765",
      "MLB9999999999", "SKU_SECRETO", "PROMO_SECRETA", "TOKEN_SECRETO", "77777",
      "7891234567890", "GTIN_VAZIO_SECRETO", "SKU_ATRIBUTO_SECRETO", "COR_VARIACAO",
      "VAR_SECRETA", "TAM_VARIACAO", "TAM_SECRETO", "SKU_VAR_SECRETO", "1234.56", "789.01",
      "price", "custo", "available_quantity", "title", "family_name", "pictures", "description",
      "official_store_id", "item_id", "tokens", "variations", "promocao", "imposto_pct", "taxa_fixa",
      "GTIN", "EMPTY_GTIN_REASON", "SELLER_SKU", "SELLER_PACKAGE_",
    ];
    for (const p of proibidos) {
      assert.ok(!bruto.includes(p), `não deve vazar "${p}"`);
    }
    assert.deepStrictEqual(Object.keys(campos).sort(), ["atributos", "condition", "embalagem", "frete", "garantia", "listing_type_id"]);
    assert.deepStrictEqual(Object.keys(campos.atributos), ["BRAND"]);
    assert.deepStrictEqual(campos.embalagem, [{ altura: 10, largura: 20, comprimento: 30, peso: 0.5, n: 1 }]);
    for (const id of ["GTIN", "EMPTY_GTIN_REASON", "SELLER_SKU", "SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WEIGHT"]) {
      assert.ok(svc.CAMPOS_PROIBIDOS.includes(id), `CAMPOS_PROIBIDOS inclui ${id}`);
    }
    console.log("ok — 3) lista branca e proibidos");
  }

  // 4) Isolamento: dados do cliente B nunca aparecem para A.
  {
    limparLinhas();
    consultas.length = 0;
    linhas.push(
      { id: 20, cliente_id: 1, status: "rascunho", dados_json: { category_id: "MLB200", condition: "new" }, updated_at: "2026-12-20T10:00:00Z" },
      { id: 21, cliente_id: 2, status: "rascunho", dados_json: { category_id: "MLB200", condition: "used", title: "TITULO_DO_B" }, updated_at: "2026-12-20T11:00:00Z" }
    );
    const r = await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB200" });
    assert.strictEqual(r.base, 1);
    assert.deepStrictEqual(r.campos.condition, [{ valor: "new", n: 1 }]);
    assert.ok(!JSON.stringify(r).includes("TITULO_DO_B"));
    const select = consultas.find((c) => c.sql.includes("-- SUGESTOES_RASCUNHOS"));
    assert.strictEqual(select.params[0], 1);
    console.log("ok — 4) isolamento entre clientes no service");
  }

  // 5) Categoria diferente não mistura.
  {
    limparLinhas();
    consultas.length = 0;
    linhas.push(
      { id: 30, cliente_id: 1, status: "rascunho", dados_json: { category_id: "MLB300", condition: "new" }, updated_at: "2026-12-20T10:00:00Z" },
      { id: 31, cliente_id: 1, status: "rascunho", dados_json: { category_id: "MLB400", condition: "used" }, updated_at: "2026-12-20T11:00:00Z" }
    );
    const r = await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB300" });
    assert.strictEqual(r.base, 1);
    assert.deepStrictEqual(r.campos.condition, [{ valor: "new", n: 1 }]);
    const select = consultas.find((c) => c.sql.includes("-- SUGESTOES_RASCUNHOS"));
    assert.strictEqual(select.params[1], "MLB300");
    console.log("ok — 5) categoria diferente não mistura");
  }

  // 6) Garantia como par; frete legado; embalagem (4 medidas, conversões,
  //    value_name com vírgula, ilegível ignorado).
  {
    // Garantia
    const garantia = svc.agregarSugestoes([
      {
        sale_terms: [
          { id: "WARRANTY_TYPE", value_id: "2230280", value_name: "Garantia do vendedor" },
          { id: "WARRANTY_TIME", value_name: "90 dias" },
        ],
      },
      {
        sale_terms: [
          { id: "WARRANTY_TYPE", value_id: "2230280", value_name: "Garantia do vendedor" },
          { id: "WARRANTY_TIME", value_name: "90 dias" },
        ],
      },
      {
        sale_terms: [
          { id: "WARRANTY_TYPE", value_id: "2230281", value_name: "Garantia estendida" },
          { id: "WARRANTY_TIME", value_name: "1 ano" },
        ],
      },
      { sale_terms: [{ id: "WARRANTY_TYPE", value_name: "Garantia do fabricante" }] },
      { sale_terms: [{ id: "WARRANTY_TYPE", value_id: " ", value_name: "  " }] },
    ]);
    assert.deepStrictEqual(garantia.garantia, [
      {
        tipo: { value_id: "2230280", value_name: "Garantia do vendedor" },
        tempo: { value_id: null, value_name: "90 dias" },
        n: 2,
      },
      {
        tipo: { value_id: "2230281", value_name: "Garantia estendida" },
        tempo: { value_id: null, value_name: "1 ano" },
        n: 1,
      },
      {
        tipo: { value_id: null, value_name: "Garantia do fabricante" },
        tempo: null,
        n: 1,
      },
    ]);

    // Frete (legado shipping.free_shipping)
    const frete = svc.agregarSugestoes([
      { frete: "gratis" },
      { shipping: { free_shipping: true } },
      { shipping: { free_shipping: false } },
      { frete: "comprador", shipping: { free_shipping: true } },
      { shipping: { free_shipping: "sim" } },
      {},
    ]);
    assert.deepStrictEqual(frete.frete, [
      { valor: "gratis", n: 2 },
      { valor: "comprador", n: 2 },
    ]);

    // Embalagem
    const embalagem = svc.agregarSugestoes([
      {
        attributes: [
          emb("SELLER_PACKAGE_HEIGHT", 100, "mm"),
          embTexto("SELLER_PACKAGE_WIDTH", "20 cm"),
          embTexto("SELLER_PACKAGE_LENGTH", "0,3 m"),
          emb("SELLER_PACKAGE_WEIGHT", 500, "g"),
        ],
      },
      {
        attributes: [
          emb("SELLER_PACKAGE_HEIGHT", 10, "cm"),
          emb("SELLER_PACKAGE_WIDTH", 0.2, "m"),
          emb("SELLER_PACKAGE_LENGTH", 300, "mm"),
          emb("SELLER_PACKAGE_WEIGHT", 0.5, "kg"),
        ],
      },
      {
        attributes: [
          emb("SELLER_PACKAGE_HEIGHT", 10, "cm"),
          emb("SELLER_PACKAGE_WIDTH", 20, "cm"),
          emb("SELLER_PACKAGE_LENGTH", 30, "cm"),
        ],
      },
      {
        attributes: [
          emb("SELLER_PACKAGE_HEIGHT", 10, "cm"),
          emb("SELLER_PACKAGE_WIDTH", 20, "pol"),
          emb("SELLER_PACKAGE_LENGTH", 30, "cm"),
          emb("SELLER_PACKAGE_WEIGHT", 500, "g"),
        ],
      },
      {
        attributes: [
          emb("SELLER_PACKAGE_HEIGHT", 0, "cm"),
          emb("SELLER_PACKAGE_WIDTH", 20, "cm"),
          emb("SELLER_PACKAGE_LENGTH", 30, "cm"),
          emb("SELLER_PACKAGE_WEIGHT", 500, "g"),
        ],
      },
      {
        attributes: [
          embTexto("SELLER_PACKAGE_HEIGHT", "33,3333 cm"),
          embTexto("SELLER_PACKAGE_WIDTH", "1.23456 m"),
          embTexto("SELLER_PACKAGE_LENGTH", "1234.5 mm"),
          embTexto("SELLER_PACKAGE_WEIGHT", "1234 g"),
        ],
      },
    ]);
    assert.deepStrictEqual(embalagem.embalagem, [
      { altura: 10, largura: 20, comprimento: 30, peso: 0.5, n: 2 },
      { altura: 33.33, largura: 123.46, comprimento: 123.45, peso: 1.234, n: 1 },
    ]);
    console.log("ok — 6) garantia, frete legado e embalagem");
  }

  // 7) JSON malformado / string / null em dados_json não derruba e não conta em base.
  {
    respostaForcada = () => ({
      rows: [
        { id: 1, dados_json: "{isto nao e json", updated_at: "2026-12-20T10:00:00Z" },
        { id: 2, dados_json: "null", updated_at: "2026-12-20T10:01:00Z" },
        { id: 3, dados_json: "[]", updated_at: "2026-12-20T10:02:00Z" },
        { id: 4, dados_json: null, updated_at: "2026-12-20T10:03:00Z" },
        { id: 5, dados_json: "123", updated_at: "2026-12-20T10:04:00Z" },
        { id: 6, dados_json: '{"category_id":"MLB500","condition":"new"}', updated_at: "2026-12-20T10:05:00Z" },
        { id: 7, dados_json: { category_id: "MLB500", condition: "new" }, updated_at: "2026-12-20T10:06:00Z" },
      ],
    });
    const r = await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB500" });
    respostaForcada = null;
    assert.strictEqual(r.base, 2);
    assert.deepStrictEqual(r.campos.condition, [{ valor: "new", n: 2 }]);
    console.log("ok — 7) JSON malformado/string/null ignorado sem derrubar");
  }

  // 8) Limites: maxRascunhos vai como $4 (teto 300); 100 ids de atributo;
  //    value_name > 255 ignorado; limite default 5 / teto 10.
  {
    limparLinhas();
    consultas.length = 0;
    await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB100", maxRascunhos: 999 });
    await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB100", maxRascunhos: 50 });
    await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB100" });
    const selects = consultas.filter((c) => c.sql.includes("-- SUGESTOES_RASCUNHOS"));
    assert.strictEqual(selects[0].params[3], 300, "teto de 300 mesmo pedindo mais");
    assert.strictEqual(selects[1].params[3], 50, "maxRascunhos menor é respeitado");
    assert.strictEqual(selects[2].params[3], 300, "default 300");

    // Exclusão fora do int4 do Postgres não vai para o banco como $3.
    consultas.length = 0;
    await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB100", excluirRascunhoId: 99999999999 });
    await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB100", excluirRascunhoId: 2147483648 });
    await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB100", excluirRascunhoId: 2147483647 });
    const selectsExcluir = consultas.filter((c) => c.sql.includes("-- SUGESTOES_RASCUNHOS"));
    assert.strictEqual(selectsExcluir[0].params[2], null, "acima do int4 vira null");
    assert.strictEqual(selectsExcluir[1].params[2], null, "acima do int4 vira null");
    assert.strictEqual(selectsExcluir[2].params[2], 2147483647, "limite exato do int4 passa");

    const muitos = [];
    for (let i = 0; i < 12; i++) muitos.push({ attributes: [{ id: "BRAND", value_name: "V" + i }] });
    const defaultLim = svc.agregarSugestoes(muitos);
    assert.strictEqual(defaultLim.atributos.BRAND.length, 5, "limite default 5");
    const capLim = svc.agregarSugestoes(muitos, { limite: 50 });
    assert.strictEqual(capLim.atributos.BRAND.length, 10, "teto 10");
    const lim2 = svc.agregarSugestoes(muitos, { limite: 2 });
    assert.strictEqual(lim2.atributos.BRAND.length, 2, "corte em limite 2");

    const attrs = [];
    for (let i = 0; i < 105; i++) {
      attrs.push({ id: "A" + String(i).padStart(3, "0"), value_name: "v" + i });
    }
    const cem = svc.agregarSugestoes([{ attributes: attrs }], { limite: 5 });
    const ids = Object.keys(cem.atributos);
    assert.strictEqual(ids.length, 100, "máximo 100 ids distintos");
    assert.strictEqual(ids[0], "A000");
    assert.strictEqual(ids[99], "A099");
    assert.ok(!cem.atributos.A104, "101º id em diante fica fora");

    const longos = svc.agregarSugestoes([
      {
        attributes: [
          { id: "LONGO", value_name: "x".repeat(256) },
          { id: "LONGO2", value_id: "vid", value_name: "y".repeat(256) },
          { id: "LONGO3", value_name: "z".repeat(255) },
          { id: "VIDLONGO", value_id: "a".repeat(61), value_name: "ok" },
        ],
      },
    ]);
    assert.strictEqual(longos.atributos.LONGO, undefined, "value_name > 255 e sem value_id é ignorado");
    assert.deepStrictEqual(longos.atributos.LONGO2, [{ value_id: "vid", value_name: null, n: 1 }]);
    assert.deepStrictEqual(longos.atributos.LONGO3, [{ value_id: null, value_name: "z".repeat(255), n: 1 }]);
    assert.deepStrictEqual(longos.atributos.VIDLONGO, [{ value_id: null, value_name: "ok", n: 1 }]);
    console.log("ok — 8) limites de rascunhos, atributos e tamanhos");
  }

  // 9) Sem histórico: campos vazio.
  {
    limparLinhas();
    const r = await svc.sugerirParaCategoria({ clienteId: 9, categoryId: "MLB999" });
    assert.deepStrictEqual(r, { categoria: "MLB999", base: 0, campos: {} });
    console.log("ok — 9) sem histórico");
  }

  // 10) Processo recém-carregado: só o SELECT roda (nenhum CREATE/ALTER/DROP).
  {
    const svcPath = path.join(__dirname, "..", "services", "meliAnuncios", "meliSugestoesService.js");
    const script = `
const Module = require("module");
const consultas = [];
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("config/database")) {
    return {
      query: async (sql) => {
        const texto = String(sql);
        consultas.push(texto);
        if (/\\b(CREATE|ALTER|DROP)\\b/i.test(texto)) throw new Error("DDL proibido");
        return { rows: [{ id: 1, dados_json: { category_id: "MLB777", condition: "new" }, updated_at: "2026-12-20T10:00:00Z" }] };
      },
    };
  }
  if (request.includes("utils/mlClient")) {
    return { mlFetch: async () => { throw new Error("sem rede"); } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const svc = require(${JSON.stringify(svcPath)});
(async () => {
  const r = await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB777" });
  process.stdout.write(JSON.stringify({ r, consultas }));
})().catch((err) => {
  process.stdout.write(JSON.stringify({ erro: err && err.message }));
  process.exitCode = 1;
});
`;
    const saida = execFileSync(process.execPath, ["-e", script], {
      encoding: "utf8",
      cwd: path.join(__dirname, ".."),
    });
    const bruto = JSON.parse(saida.trim());
    assert.ok(!bruto.erro, `processo recém-carregado falhou: ${bruto.erro}`);
    assert.deepStrictEqual(bruto.r, {
      categoria: "MLB777",
      base: 1,
      campos: { condition: [{ valor: "new", n: 1 }] },
    });
    assert.strictEqual(bruto.consultas.length, 1, "só o SELECT roda");
    assert.ok(bruto.consultas[0].includes("-- SUGESTOES_RASCUNHOS"));
    assert.ok(!/\b(CREATE|ALTER|DROP)\b/i.test(bruto.consultas.join(" ")), "nenhum DDL");
    console.log("ok — 10) processo novo: só SELECT, nenhum DDL");
  }

  // 11) Tabela inexistente (pg 42P01) → resultado vazio; outro erro propaga.
  {
    respostaForcada = () => {
      const e = new Error('relation "meli_anuncio_rascunhos" does not exist');
      e.code = "42P01";
      throw e;
    };
    try {
      const r = await svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB888" });
      assert.deepStrictEqual(r, { categoria: "MLB888", base: 0, campos: {} });
    } finally {
      respostaForcada = null;
    }
    respostaForcada = () => {
      const e = new Error("permissao negada");
      e.code = "42501";
      throw e;
    };
    try {
      await assert.rejects(
        () => svc.sugerirParaCategoria({ clienteId: 1, categoryId: "MLB888" }),
        /permissao negada/
      );
    } finally {
      respostaForcada = null;
    }
    console.log("ok — 11) 42P01 vira vazio; outro erro propaga");
  }

  // 12) Nenhuma rede: o service não usa mlFetch.
  {
    const fonte = fs.readFileSync(path.join(__dirname, "..", "services", "meliAnuncios", "meliSugestoesService.js"), "utf8");
    assert.ok(!/mlFetch|mlClient/.test(fonte), "service não referencia mlFetch/mlClient");
    assert.strictEqual(chamadasMl.length, 0, "mlFetch não foi chamado");
    console.log("ok — 12) sem rede / sem mlFetch");
  }

  console.log("\nTodos os testes de meliSugestoesService passaram.");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
