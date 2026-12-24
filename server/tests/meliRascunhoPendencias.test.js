// server/tests/meliRascunhoPendencias.test.js
// "O que falta e quem resolve" de um rascunho — função pura.
const assert = require("assert");
const { calcularPendencias, atributosVaziosDaFicha } = require("../services/meliAnuncios/meliRascunhoPendencias");

const ATRIBUTOS = [
  { id: "BRAND", name: "Marca", required: true, tags: { required: true } },
  { id: "MODEL", name: "Modelo", required: true, tags: { required: true } },
  { id: "GTIN", name: "Código universal de produto", required: true, tags: { required: true } },
  { id: "SELLER_PACKAGE_WEIGHT", name: "Peso da embalagem", required: true, tags: { required: true } },
  { id: "COLOR", name: "Cor", required: false, tags: {} },
  { id: "BATTERY", name: "Bateria", required: false, tags: {} },
  { id: "ITEM_CONDITION", name: "Condição", required: true, tags: { required: true, hidden: true } },
];

function completo(over) {
  return Object.assign(
    {
      title: "Fone JBL Tune 520BT Preto",
      category_id: "MLB1234",
      condition: "new",
      price: 299.9,
      custo: 150,
      imposto_pct: 10,
      available_quantity: 10,
      listing_type_id: "gold_pro",
      pictures: [{ source: "https://a/1.jpg" }, { source: "https://a/2.jpg" }, { source: "https://a/3.jpg" }],
      attributes: [
        { id: "BRAND", value_name: "JBL" },
        { id: "MODEL", value_name: "Tune 520BT" },
        { id: "GTIN", value_name: "7891234567890" },
        { id: "SELLER_PACKAGE_WEIGHT", value_name: "210 g" },
      ],
      sale_terms: [{ id: "WARRANTY_TYPE", value_name: "Garantia do vendedor" }],
      description: "Fone sem fio.",
    },
    over || {}
  );
}

// 1) Rascunho completo: nada bloqueia, progresso 100, opcionais contados.
{
  const r = calcularPendencias(completo(), { atributosCategoria: ATRIBUTOS });
  assert.strictEqual(r.bloqueantes, 0);
  assert.strictEqual(r.total, 0);
  assert.strictEqual(r.progresso, 100);
  assert.strictEqual(r.opcionaisVazios, 2);
  assert.strictEqual(r.fichaCarregada, true);
  console.log("ok — rascunho completo sem pendências");
}

// 2) Quem resolve: GTIN, embalagem, custo e estoque vão para o seller.
{
  const r = calcularPendencias(
    completo({
      custo: null,
      available_quantity: 0,
      attributes: [{ id: "BRAND", value_name: "JBL" }],
    }),
    { atributosCategoria: ATRIBUTOS }
  );
  const porId = Object.fromEntries(r.itens.map((i) => [i.id, i]));
  assert.strictEqual(porId["atributo:GTIN"].quem, "seller");
  assert.strictEqual(porId["atributo:GTIN"].bloqueia, true);
  assert.strictEqual(porId["atributo:SELLER_PACKAGE_WEIGHT"].quem, "seller");
  assert.strictEqual(porId["atributo:MODEL"].quem, "operacao");
  assert.strictEqual(porId.custo.quem, "seller");
  assert.strictEqual(porId.custo.bloqueia, false, "custo não bloqueia o ML, só a margem");
  assert.strictEqual(porId.estoque.quem, "seller");
  assert.strictEqual(porId.estoque.bloqueia, true);
  assert.ok(!porId["atributo:ITEM_CONDITION"], "atributo hidden não vira pendência");
  assert.strictEqual(r.porQuem.seller, 4);
  console.log("ok — pendências separadas por quem resolve");
}

// 3) GTIN obrigatório aceita a justificativa EMPTY_GTIN_REASON.
{
  const dados = completo();
  dados.attributes = dados.attributes.filter((a) => a.id !== "GTIN").concat([{ id: "EMPTY_GTIN_REASON", value_id: "17055161" }]);
  const r = calcularPendencias(dados, { atributosCategoria: ATRIBUTOS });
  assert.ok(!r.itens.some((i) => i.id === "atributo:GTIN"));
  console.log("ok — produto sem código de barras justificado");
}

// 4) Sem categoria carregada: não inventa ficha, mas aponta o resto.
{
  const r = calcularPendencias({ title: "X" });
  assert.strictEqual(r.fichaCarregada, false);
  const ids = r.itens.map((i) => i.id);
  for (const id of ["categoria", "condicao", "fotos", "preco", "estoque", "tipo", "custo", "garantia", "descricao"]) {
    assert.ok(ids.includes(id), `faltou ${id}`);
  }
  assert.ok(!ids.includes("titulo"));
  console.log("ok — rascunho vazio lista o essencial");
}

// 5) Poucas fotos é aviso, zero foto bloqueia.
{
  const uma = calcularPendencias(completo({ pictures: [{ source: "https://a/1.jpg" }] }), { atributosCategoria: ATRIBUTOS });
  const item = uma.itens.find((i) => i.id === "fotos_poucas");
  assert.ok(item && item.bloqueia === false);
  const zero = calcularPendencias(completo({ pictures: [] }), { atributosCategoria: ATRIBUTOS });
  assert.ok(zero.itens.find((i) => i.id === "fotos").bloqueia);
  console.log("ok — fotos: aviso e bloqueio");
}

// 5b) Foto do upload ({ id, url }, sem source) conta como foto: não gera "fotos".
{
  const uma = calcularPendencias(completo({ pictures: [{ id: "X", url: "https://u" }] }), { atributosCategoria: ATRIBUTOS });
  assert.ok(!uma.itens.some((i) => i.id === "fotos"), "foto com id não gera pendência de fotos");
  const tres = calcularPendencias(
    completo({ pictures: [{ id: "X", url: "https://u" }, { id: "Y", url: "https://v" }, { id: "Z", url: "https://w" }] }),
    { atributosCategoria: ATRIBUTOS }
  );
  assert.ok(!tres.itens.some((i) => i.id === "fotos" || i.id === "fotos_poucas"), "três fotos com id satisfazem o recomendado");
  console.log("ok — fotos com id contam como foto");
}

// 6) Modelo User Products: nome do produto basta (sem title) e variações são
//    aceitas (cada uma vira um anúncio da família). Variação sem o que muda bloqueia.
{
  const r = calcularPendencias(
    completo({ title: "", family_name: "Fone JBL Tune 520BT", variations: [{ attribute_combinations: [{ id: "COLOR", value_name: "Preto" }] }] }),
    { atributosCategoria: ATRIBUTOS, modeloUserProducts: true }
  );
  const ids = r.itens.map((i) => i.id);
  assert.ok(!ids.includes("titulo"));
  assert.strictEqual(r.bloqueantes, 0, "variação bem preenchida não bloqueia");
  const vazia = calcularPendencias(
    completo({ family_name: "Fone", variations: [{ attribute_combinations: [] }] }),
    { atributosCategoria: ATRIBUTOS, modeloUserProducts: true }
  );
  assert.ok(vazia.itens.find((i) => i.id === "variacao:0").bloqueia);
  console.log("ok — modelo User Products");
}

// 6b) Cor obrigatória na ficha preenchida pelas variações; estoque só nelas.
{
  const attrs = ATRIBUTOS.map((a) => (a.id === "COLOR" ? { ...a, required: true, tags: { required: true } } : a));
  const r = calcularPendencias(
    completo({
      available_quantity: null,
      variations: [
        { attribute_combinations: [{ id: "COLOR", value_name: "Preto" }], available_quantity: 3 },
        { attribute_combinations: [{ id: "COLOR", value_name: "Azul" }], available_quantity: 2 },
      ],
    }),
    { atributosCategoria: attrs, modeloUserProducts: true }
  );
  assert.strictEqual(r.bloqueantes, 0);
  const semImposto = calcularPendencias(completo({ imposto_pct: "" }), { atributosCategoria: ATRIBUTOS });
  assert.ok(semImposto.itens.some((i) => i.id === "imposto" && !i.bloqueia));
  console.log("ok — variações cobrem cor e estoque; imposto recomendado");
}

// 7) Medidas da embalagem: a categoria real as traz "hidden" e sem required,
//    mas o ML recusa sem elas. Viram bloqueio do seller; as read_only não.
{
  const categoria = [
    { id: "BRAND", name: "Marca", required: true, tags: { required: true } },
    { id: "SELLER_PACKAGE_HEIGHT", name: "Altura da embalagem", value_type: "number_unit", tags: { hidden: true } },
    { id: "SELLER_PACKAGE_WEIGHT", name: "Peso da embalagem", value_type: "number_unit", tags: { hidden: true } },
    { id: "PACKAGE_HEIGHT", name: "Altura (ML)", value_type: "number_unit", tags: { hidden: true, read_only: true } },
  ];
  const sem = calcularPendencias(completo({ attributes: [{ id: "BRAND", value_name: "Rikam" }] }), { atributosCategoria: categoria });
  const altura = sem.itens.find((i) => i.id === "atributo:SELLER_PACKAGE_HEIGHT");
  assert.ok(altura && altura.bloqueia === true && altura.quem === "seller");
  assert.ok(sem.itens.find((i) => i.id === "atributo:SELLER_PACKAGE_WEIGHT"));
  assert.ok(!sem.itens.some((i) => i.id === "atributo:PACKAGE_HEIGHT"), "read_only não vira pendência");
  const com = calcularPendencias(
    completo({ attributes: [
      { id: "BRAND", value_name: "Rikam" },
      { id: "SELLER_PACKAGE_HEIGHT", value_name: "15 cm" },
      { id: "SELLER_PACKAGE_WEIGHT", value_name: "200 g" },
    ] }),
    { atributosCategoria: categoria }
  );
  assert.ok(!com.itens.some((i) => /SELLER_PACKAGE/.test(i.id)));
  console.log("ok — medidas da embalagem cobradas mesmo hidden");
}

// 8) Atributos vazios que entram na ficha: filtro do contrato §1.
{
  const categoria = [
    { id: "BRAND", name: "Marca", value_type: "list", values: [{ id: "1", name: "Nike" }] },
    { id: "MODEL", name: "Modelo", value_type: "string" },
    { id: "COLOR", name: "Cor", value_type: "list", values: [{ id: "1", name: "Preto" }] },
    { id: "READ_ONLY_X", name: "Leitura", value_type: "string", tags: { read_only: true } },
    { id: "HIDDEN_X", name: "Oculto", value_type: "string", tags: { hidden: true } },
    { id: "FIXED_X", name: "Fixo", value_type: "string", tags: { fixed: true } },
    { id: "OTHERS_X", name: "Outros", value_type: "string", tags: { others: true } },
    { id: "SELLER_PACKAGE_LENGTH", name: "Comprimento", value_type: "number_unit", allowed_units: [{ id: "cm", name: "cm" }] },
    { id: "SELLER_PACKAGE_WIDTH", name: "Largura", value_type: "number_unit" },
    { id: "SELLER_PACKAGE_HEIGHT", name: "Altura", value_type: "number_unit" },
    { id: "SELLER_PACKAGE_WEIGHT", name: "Peso", value_type: "number_unit" },
    { id: "EMPTY_GTIN_REASON", name: "Sem GTIN", value_type: "list", values: [] },
    { id: "SELLER_SKU", name: "SKU", value_type: "string" },
    { id: "GTIN", name: "GTIN", value_type: "string", required: false },
    { id: "PREENCHIDO", name: "Já tem", value_type: "string" },
  ];
  const dados = {
    category_id: "MLB1234",
    attributes: [{ id: "PREENCHIDO", value_name: "valor" }],
    variations: [{ attribute_combinations: [{ id: "COLOR", value_id: "1", value_name: "Preto" }] }],
  };
  const ids = atributosVaziosDaFicha(dados, categoria).map((a) => a.id);
  assert.deepStrictEqual(ids, ["BRAND", "MODEL"]);
  assert.ok(!ids.includes("COLOR"), "eixo de variação sai mesmo se só uma variação tem");
  assert.ok(!ids.includes("GTIN"), "com variações o GTIN opcional não entra");
  const semVariacoes = atributosVaziosDaFicha({ attributes: [] }, categoria).map((a) => a.id);
  assert.ok(semVariacoes.includes("COLOR"));
  assert.ok(semVariacoes.includes("GTIN"), "sem variações o GTIN opcional entra");
  // Justificativa EMPTY_GTIN_REASON preenchida tira o GTIN opcional.
  const comJustificativa = atributosVaziosDaFicha(
    { attributes: [{ id: "EMPTY_GTIN_REASON", value_id: "1" }] },
    categoria
  ).map((a) => a.id);
  assert.ok(!comJustificativa.includes("GTIN"));
  // GTIN obrigatório não entra na ficha (vira pendência normal do seller).
  const catGtinReq = categoria.map((a) => (a.id === "GTIN" ? { ...a, required: true } : a));
  assert.ok(!atributosVaziosDaFicha({ attributes: [] }, catGtinReq).some((a) => a.id === "GTIN"));
  // Sem categoria (lista null) devolve vazio.
  assert.deepStrictEqual(atributosVaziosDaFicha(dados, null), []);
  console.log("ok — atributosVaziosDaFicha filtra por contrato");
}

console.log("\nTodos os testes de meliRascunhoPendencias passaram.");
