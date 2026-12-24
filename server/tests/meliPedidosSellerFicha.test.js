// server/tests/meliPedidosSellerFicha.test.js
// Ficha técnica no pedido ao seller: criação dos campos (contrato §1),
// validação/normalização de respostas (§2), resposta pública (§3),
// rotas internas/revisão (§4) e gravação em dados.attributes (§5).
const assert = require("assert");
const Module = require("module");

const banco = {
  pedidos: [],
  proximoId: 1,
  consultas: [],
  relogio: 0,
};

function limparBanco() {
  banco.pedidos.length = 0;
  banco.proximoId = 1;
  banco.consultas.length = 0;
  banco.relogio = 0;
}

function clonar(v) {
  if (v instanceof Date) return new Date(v.getTime());
  if (Array.isArray(v)) return v.map(clonar);
  if (v && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v)) out[k] = clonar(v[k]);
    return out;
  }
  return v;
}

function proximaAtualizacao() {
  banco.relogio = Math.max(Date.now(), banco.relogio + 1);
  return new Date(banco.relogio);
}

function novaData(ms) {
  return new Date(Date.now() + ms);
}

function inserirLinha(over) {
  const row = Object.assign(
    {
      id: banco.proximoId++,
      token: "a".repeat(64),
      cliente_id: 1,
      cliente_slug: "loja-a",
      rascunho_ids: [],
      status: "aberto",
      campos_json: [],
      respostas_json: {},
      criado_por: 3,
      criado_em: new Date(Date.now() + banco.proximoId),
      atualizado_em: proximaAtualizacao(),
      expira_em: novaData(14 * 86400000),
      respondido_em: null,
      aplicado_em: null,
    },
    over || {}
  );
  banco.pedidos.push(row);
  return row;
}

function acharPorToken(token) {
  return banco.pedidos.find((r) => r.token === token) || null;
}

function vencido(row) {
  return new Date(row.expira_em).getTime() < Date.now();
}

function mesmoInstante(a, b) {
  if (a == null || b == null) return false;
  return new Date(a).getTime() === new Date(b).getTime();
}

async function queryFalsa(sql, params = []) {
  const s = String(sql);
  banco.consultas.push({ sql: s, params });

  if (s.includes("CREATE ") || s.includes("ALTER TABLE")) return { rows: [] };

  if (s.includes("-- PEDIDOS_SELLER_EXPIRAR_CLIENTE")) {
    for (const row of banco.pedidos) {
      if (row.cliente_id === params[0] && row.status === "aberto" && vencido(row)) {
        row.status = "expirado";
        row.atualizado_em = new Date();
      }
    }
    return { rows: [] };
  }
  if (s.includes("-- PEDIDOS_SELLER_EXPIRAR_ID")) {
    for (const row of banco.pedidos) {
      if (row.id === params[0] && row.cliente_id === params[1] && row.status === "aberto" && vencido(row)) {
        row.status = "expirado";
        row.atualizado_em = new Date();
      }
    }
    return { rows: [] };
  }
  if (s.includes("-- PEDIDOS_SELLER_EXPIRAR_TOKEN")) {
    for (const row of banco.pedidos) {
      if (row.token === params[0] && row.status === "aberto" && vencido(row)) {
        row.status = "expirado";
        row.atualizado_em = new Date();
      }
    }
    return { rows: [] };
  }

  if (s.includes("-- PEDIDOS_SELLER_ABERTO")) {
    const achados = banco.pedidos
      .filter((r) => r.cliente_id === params[0] && r.status === "aberto")
      .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em));
    return { rows: achados.length ? [clonar(achados[0])] : [] };
  }

  if (s.includes("-- PEDIDOS_SELLER_INSERIR")) {
    const [token, clienteId, clienteSlug, rascunhoIds, camposJson, userId] = params;
    const row = inserirLinha({
      token,
      cliente_id: clienteId,
      cliente_slug: clienteSlug,
      rascunho_ids: rascunhoIds.slice(),
      campos_json: JSON.parse(camposJson),
      criado_por: userId,
      expira_em: novaData(14 * 86400000),
    });
    return { rows: [clonar(row)] };
  }

  if (s.includes("-- PEDIDOS_SELLER_AMPLIAR")) {
    const [rascunhoIds, camposJson, respostasJson, id, atualizadoEm] = params;
    const row = banco.pedidos.find(
      (r) => r.id === id && r.status === "aberto" && mesmoInstante(r.atualizado_em, atualizadoEm)
    );
    if (!row) return { rows: [] };
    row.rascunho_ids = rascunhoIds.slice();
    row.campos_json = JSON.parse(camposJson);
    row.respostas_json = JSON.parse(respostasJson);
    row.expira_em = novaData(14 * 86400000);
    row.atualizado_em = proximaAtualizacao();
    return { rows: [clonar(row)] };
  }

  if (s.includes("-- PEDIDOS_SELLER_LISTAR_STATUS")) {
    const achados = banco.pedidos
      .filter((r) => r.cliente_id === params[0] && r.status === params[1])
      .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em))
      .slice(0, 50);
    return { rows: achados.map(clonar) };
  }
  if (s.includes("-- PEDIDOS_SELLER_LISTAR")) {
    const achados = banco.pedidos
      .filter((r) => r.cliente_id === params[0] && r.status !== "cancelado")
      .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em))
      .slice(0, 50);
    return { rows: achados.map(clonar) };
  }
  if (s.includes("-- PEDIDOS_SELLER_LER")) {
    const row = banco.pedidos.find((r) => r.id === params[0] && r.cliente_id === params[1]);
    return { rows: row ? [clonar(row)] : [] };
  }
  if (s.includes("-- PEDIDOS_SELLER_POR_TOKEN")) {
    const row = acharPorToken(params[0]);
    return { rows: row ? [clonar(row)] : [] };
  }
  if (s.includes("-- PEDIDOS_SELLER_CANCELAR")) {
    const row = banco.pedidos.find(
      (r) => r.id === params[0] && r.cliente_id === params[1] && (r.status === "aberto" || r.status === "respondido")
    );
    if (!row) return { rows: [] };
    row.status = "cancelado";
    row.atualizado_em = proximaAtualizacao();
    return { rows: [clonar(row)] };
  }
  if (s.includes("-- PEDIDOS_SELLER_RESPONDER")) {
    const [respostasJson, id, atualizadoEm] = params;
    const row = banco.pedidos.find(
      (r) => r.id === id && r.status === "aberto" && mesmoInstante(r.atualizado_em, atualizadoEm)
    );
    if (!row) return { rows: [] };
    row.respostas_json = JSON.parse(respostasJson);
    row.status = "respondido";
    row.respondido_em = new Date();
    row.atualizado_em = proximaAtualizacao();
    return { rows: [clonar(row)] };
  }
  if (s.includes("-- PEDIDOS_SELLER_SALVAR")) {
    const [respostasJson, id, atualizadoEm] = params;
    const row = banco.pedidos.find(
      (r) => r.id === id && r.status === "aberto" && mesmoInstante(r.atualizado_em, atualizadoEm)
    );
    if (!row) return { rows: [] };
    row.respostas_json = JSON.parse(respostasJson);
    row.atualizado_em = proximaAtualizacao();
    return { rows: [clonar(row)] };
  }
  if (s.includes("-- PEDIDOS_SELLER_LER_APLICAR")) {
    const row = banco.pedidos.find(
      (r) => r.id === params[0] && r.cliente_id === params[1] && r.status === "respondido"
    );
    return { rows: row ? [clonar(row)] : [] };
  }
  if (s.includes("-- PEDIDOS_SELLER_APLICAR")) {
    const row = banco.pedidos.find(
      (r) => r.id === params[0] && r.cliente_id === params[1] && r.status === "respondido"
    );
    if (!row) return { rows: [] };
    row.status = "aplicado";
    row.aplicado_em = new Date();
    row.atualizado_em = proximaAtualizacao();
    return { rows: [clonar(row)] };
  }
  return { rows: [] };
}

async function connectFalso() {
  return {
    async query(sql, params = []) {
      const s = String(sql).trim();
      if (s === "BEGIN" || s === "COMMIT" || s === "ROLLBACK") return { rows: [] };
      return queryFalsa(String(sql), params);
    },
    release() {},
  };
}

const rascunhos = new Map();
const chamadasAtualizar = [];
const clientes = {
  "loja-a": { id: 1, slug: "loja-a", nome: "Loja A" },
  "loja-b": { id: 2, slug: "loja-b", nome: "Loja B" },
};

function erro(statusCode, codigo, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.codigo = codigo;
  return err;
}

function registrarRascunho(id, over) {
  const r = Object.assign(
    {
      id,
      clienteId: 1,
      status: "rascunho",
      versao: 1,
      titulo: "Produto " + id,
      capa: null,
      dados: {},
      clienteContaId: null,
    },
    over || {}
  );
  rascunhos.set(Number(id), r);
  return r;
}

const stubRascunhos = {
  async lerRascunho({ id, clienteId }) {
    const r = rascunhos.get(Number(id));
    if (!r || Number(r.clienteId) !== Number(clienteId)) {
      throw erro(404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
    }
    return clonar(r);
  },
  async atualizarRascunho({ id, clienteId, dados, versao, userId }) {
    chamadasAtualizar.push({ id: Number(id), clienteId, dados: clonar(dados), versao, userId });
    const r = rascunhos.get(Number(id));
    if (!r || Number(r.clienteId) !== Number(clienteId)) {
      throw erro(404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
    }
    if (r.status !== "rascunho") {
      throw erro(409, "RASCUNHO_FECHADO", "Este rascunho já foi publicado ou arquivado.");
    }
    if (Number(versao) !== Number(r.versao)) {
      const e = erro(409, "CONFLITO_VERSAO", "Este rascunho foi alterado em outra aba.");
      e.versaoAtual = r.versao;
      throw e;
    }
    r.dados = clonar(dados || {});
    r.versao = Number(r.versao) + 1;
    return clonar(r);
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("config/database")) return { query: queryFalsa, connect: connectFalso };
  if (request.includes("utils/mlClient")) {
    return {
      mlFetch: async () => {
        throw new Error("rede proibida no teste");
      },
    };
  }
  if (request.endsWith("/meliRascunhosService")) return stubRascunhos;
  if (request.endsWith("/meliAnunciosService")) {
    return { resolverCliente: async (slug) => clientes[String(slug || "").trim().toLowerCase()] || null };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const svc = require("../services/meliAnuncios/meliPedidosSellerService");
const pendencias = require("../services/meliAnuncios/meliRascunhoPendencias");
Module._load = originalLoad;

function resetar() {
  limparBanco();
  rascunhos.clear();
  chamadasAtualizar.length = 0;
}

function atributo(over) {
  return Object.assign(
    { id: "ATTR", name: "Atributo", value_type: "string", required: false, tags: {}, values: [] },
    over || {}
  );
}

function camposDe(dados, atributos) {
  return svc.camposDaFicha(11, dados, atributos);
}

function campoDe(attr, dados) {
  const r = camposDe(Object.assign({ category_id: "MLB1234" }, dados || {}), [attr]);
  return r;
}

// -----------------------------------------------------------------------------
// 1) Criação do campo por tipo (contrato §1)
// -----------------------------------------------------------------------------
async function caso1CriacaoPorTipo() {
  // list com values -> lista fechada.
  {
    const r = campoDe(
      atributo({
        id: "BRAND",
        name: "Marca",
        value_type: "list",
        values: [{ id: "9344", name: "Nike" }, { id: "9345", name: "Adidas" }],
        value_max_length: 255,
        required: true,
        tags: { required: true },
      })
    );
    assert.deepStrictEqual(r.fora, []);
    assert.strictEqual(r.campos.length, 1);
    assert.deepStrictEqual(r.campos[0], {
      rascunhoId: 11,
      id: "atributo:BRAND",
      rotulo: "Marca",
      tipo: "lista",
      unidade: null,
      obrigatorio: true,
      secao: "ficha",
      categoriaId: "MLB1234",
      livre: false,
      opcoes: [{ id: "9344", nome: "Nike" }, { id: "9345", nome: "Adidas" }],
      unidades: [],
      unidadePadrao: null,
      max: 255,
    });
  }
  // string com values -> lista livre (sugestões).
  {
    const r = campoDe(
      atributo({
        id: "MODEL",
        name: "Modelo",
        value_type: "string",
        values: [{ id: "1", name: "X" }],
        value_max_length: 2000,
      })
    );
    assert.strictEqual(r.campos[0].tipo, "lista");
    assert.strictEqual(r.campos[0].livre, true);
    assert.strictEqual(r.campos[0].max, 1000, "max limitado a 1000");
  }
  // string/list sem values -> texto.
  for (const vt of ["string", "list"]) {
    const r = campoDe(atributo({ id: "TXT", name: "Texto", value_type: vt, value_max_length: 80 }));
    assert.strictEqual(r.campos[0].tipo, "texto");
    assert.strictEqual(r.campos[0].max, 80);
    assert.deepStrictEqual(r.campos[0].opcoes, []);
  }
  // multivalued list com values -> multi fechado; sem values -> multi livre.
  {
    const r = campoDe(
      atributo({
        id: "TAGS",
        name: "Tags",
        value_type: "list",
        tags: { multivalued: true },
        values: [{ id: "1", name: "A" }],
        value_max_length: 50,
      })
    );
    assert.strictEqual(r.campos[0].tipo, "multi");
    assert.strictEqual(r.campos[0].livre, false);
    assert.strictEqual(r.campos[0].max, 50);
    const livre = campoDe(
      atributo({ id: "TAGS2", name: "Tags 2", value_type: "list", tags: { multivalued: true } })
    );
    assert.strictEqual(livre.campos[0].tipo, "multi");
    assert.strictEqual(livre.campos[0].livre, true);
    const stringMulti = campoDe(
      atributo({
        id: "TAGS3",
        name: "Tags 3",
        value_type: "string",
        tags: { multivalued: true },
        values: [{ id: "1", name: "A" }],
      })
    );
    assert.strictEqual(stringMulti.campos[0].tipo, "multi");
    assert.strictEqual(stringMulti.campos[0].livre, true);
  }
  // boolean Sim/Não -> booleano; outros values -> lista fechada; sem values -> fora.
  {
    const simNao = campoDe(
      atributo({
        id: "ORIGINAL",
        name: "Original",
        value_type: "boolean",
        values: [{ id: "1", name: "Sim" }, { id: "2", name: "Não" }],
      })
    );
    assert.strictEqual(simNao.campos[0].tipo, "booleano");
    assert.deepStrictEqual(simNao.campos[0].opcoes, [{ id: "1", nome: "Sim" }, { id: "2", nome: "Não" }]);
    const yesNo = campoDe(
      atributo({ id: "YN", name: "YN", value_type: "boolean", values: [{ id: "1", name: "Yes" }, { id: "2", name: "No" }] })
    );
    assert.strictEqual(yesNo.campos[0].tipo, "booleano");
    const outros = campoDe(
      atributo({ id: "OUT", name: "Outros", value_type: "boolean", values: [{ id: "1", name: "Ligado" }, { id: "2", name: "Desligado" }] })
    );
    assert.strictEqual(outros.campos[0].tipo, "lista");
    assert.strictEqual(outros.campos[0].livre, false);
    const sem = campoDe(atributo({ id: "SEM", name: "Sem", value_type: "boolean", values: [] }));
    assert.deepStrictEqual(sem.campos, []);
    assert.deepStrictEqual(sem.fora, ["Sem"]);
  }
  // number -> numero.
  {
    const r = campoDe(atributo({ id: "NUM", name: "Número", value_type: "number" }));
    assert.strictEqual(r.campos[0].tipo, "numero");
    assert.strictEqual(r.campos[0].max, null);
  }
  // number_unit -> numero_unidade; sem units -> fora.
  {
    const r = campoDe(
      atributo({
        id: "HEIGHT",
        name: "Altura",
        value_type: "number_unit",
        allowed_units: [{ id: "cm", name: "cm" }, { id: "mm", name: "mm" }],
        default_unit: "cm",
      })
    );
    assert.strictEqual(r.campos[0].tipo, "numero_unidade");
    assert.deepStrictEqual(r.campos[0].unidades, [{ id: "cm", nome: "cm" }, { id: "mm", nome: "mm" }]);
    assert.strictEqual(r.campos[0].unidadePadrao, "cm");
    assert.strictEqual(r.campos[0].max, null);
    const semUnits = campoDe(atributo({ id: "NOUNIT", name: "Sem unidade", value_type: "number_unit", allowed_units: [] }));
    assert.deepStrictEqual(semUnits.campos, []);
    assert.deepStrictEqual(semUnits.fora, ["Sem unidade"]);
  }
  // value_type desconhecido -> fora.
  {
    const r = campoDe(atributo({ id: "GRID", name: "Grade", value_type: "grid_id" }));
    assert.deepStrictEqual(r.campos, []);
    assert.deepStrictEqual(r.fora, ["Grade"]);
  }
  // GTIN opcional -> campo atual sem secao.
  {
    const r = campoDe(atributo({ id: "GTIN", name: "GTIN", value_type: "string", required: false }), {
      attributes: [],
    });
    assert.deepStrictEqual(r.campos[0], {
      rascunhoId: 11,
      id: "atributo:GTIN",
      rotulo: "Código de barras (EAN)",
      tipo: "gtin",
      unidade: null,
      obrigatorio: false,
    });
  }
  console.log("ok — 1 criação do campo por tipo, filtros por tipo e GTIN opcional");
}

// -----------------------------------------------------------------------------
// 2) Tetos de opções, 150 campos (obrigatórios primeiro) e fora
// -----------------------------------------------------------------------------
async function caso2TetosEOrdem() {
  // livre:true guarda só as 50 primeiras opções.
  {
    const values = Array.from({ length: 80 }, (_, i) => ({ id: String(i + 1), name: "Op " + (i + 1) }));
    const r = campoDe(atributo({ id: "LIVRE", name: "Livre", value_type: "string", values }));
    assert.strictEqual(r.campos[0].opcoes.length, 50);
  }
  // livre:false acima de 1000 não entra; 1000 entra.
  {
    const mil = Array.from({ length: 1000 }, (_, i) => ({ id: String(i + 1), name: "Op " + (i + 1) }));
    const ok = campoDe(atributo({ id: "MIL", name: "Mil", value_type: "list", values: mil }));
    assert.strictEqual(ok.campos[0].opcoes.length, 1000);
    const milUm = mil.concat([{ id: "1001", name: "Op 1001" }]);
    const fora = campoDe(atributo({ id: "MIL1", name: "Mil e um", value_type: "list", values: milUm }));
    assert.deepStrictEqual(fora.campos, []);
    assert.deepStrictEqual(fora.fora, ["Mil e um"]);
  }
  // 150 campos: obrigatórios primeiro (ordem da categoria em cada grupo).
  {
    const attrs = [];
    for (let i = 0; i < 160; i++) {
      attrs.push(
        atributo({
          id: "A" + i,
          name: "Campo " + i,
          required: i >= 155,
          tags: i >= 155 ? { required: true } : {},
          value_type: "string",
        })
      );
    }
    const r = camposDe({ category_id: "MLB1" }, attrs);
    assert.strictEqual(r.campos.length, 150);
    assert.ok(r.campos.slice(0, 5).every((c) => c.obrigatorio), "obrigatórios vieram primeiro");
    assert.deepStrictEqual(r.campos.slice(0, 5).map((c) => c.id), [
      "atributo:A155",
      "atributo:A156",
      "atributo:A157",
      "atributo:A158",
      "atributo:A159",
    ]);
    assert.strictEqual(r.campos[5].id, "atributo:A0");
    assert.strictEqual(r.fora.length, 10);
    assert.ok(r.fora.includes("Campo 145"));
  }
  // Ordem geral: categoria obrigatório/opcional → ficha obrigatória, depois opcional.
  {
    const attrs = [
      atributo({ id: "OP1", name: "Op1", required: false }),
      atributo({ id: "OB1", name: "Ob1", required: true, tags: { required: true } }),
      atributo({ id: "OP2", name: "Op2", required: false }),
      atributo({ id: "OB2", name: "Ob2", required: true, tags: { required: true } }),
    ];
    const r = camposDe({ category_id: "MLB1" }, attrs);
    assert.deepStrictEqual(r.campos.map((c) => c.id), [
      "atributo:OB1",
      "atributo:OB2",
      "atributo:OP1",
      "atributo:OP2",
    ]);
  }
  console.log("ok — 2 tetos de opções, limite 150 com obrigatórios primeiro e fora");
}

// -----------------------------------------------------------------------------
// 3) normalizarEntradas preserva extras; inserir guarda completo; DTO tira peso
// -----------------------------------------------------------------------------
async function caso3PreservaExtrasEDto() {
  resetar();
  const attrs = [
    atributo({
      id: "BRAND",
      name: "Marca",
      value_type: "list",
      values: [{ id: "9344", name: "Nike" }],
      required: true,
      tags: { required: true },
    }),
    atributo({ id: "MODEL", name: "Modelo", value_type: "string" }),
  ];
  const r = camposDe({ category_id: "MLB1234" }, attrs);
  const pend = svc.camposDasPendencias(11, [{ id: "custo", quem: "seller", bloqueia: false }]);
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: pend.concat(r.campos) }],
    userId: 3,
  });
  const p = criado.pedido;
  assert.deepStrictEqual(p.campos.map((c) => c.id), ["custo", "atributo:BRAND", "atributo:MODEL"]);
  const marcaDto = p.campos[1];
  assert.deepStrictEqual(marcaDto, {
    rascunhoId: 11,
    id: "atributo:BRAND",
    rotulo: "Marca",
    tipo: "lista",
    unidade: null,
    obrigatorio: true,
    secao: "ficha",
    categoriaId: "MLB1234",
  });
  assert.ok(!("opcoes" in marcaDto) && !("livre" in marcaDto) && !("max" in marcaDto));
  assert.deepStrictEqual(p.campos[0], pend[0], "campo atual continua com as chaves de hoje");
  assert.deepStrictEqual(p.campos[2], {
    rascunhoId: 11,
    id: "atributo:MODEL",
    rotulo: "Modelo",
    tipo: "texto",
    unidade: null,
    obrigatorio: false,
    secao: "ficha",
    categoriaId: "MLB1234",
  });

  const linha = banco.pedidos.find((x) => x.id === criado.pedido.id);
  const marcaBanco = linha.campos_json.find((c) => c.id === "atributo:BRAND");
  assert.deepStrictEqual(marcaBanco, r.campos[0], "banco guarda o campo completo com opções");
  assert.strictEqual(marcaBanco.opcoes[0].id, "9344");
  console.log("ok — 3 normalizar/inserir preservam extras e o DTO tira as chaves pesadas");
}

// -----------------------------------------------------------------------------
// 4) Validação/normalização por tipo (contrato §2)
// -----------------------------------------------------------------------------
async function caso4ValidacaoPorTipo() {
  const atributos = [
    atributo({ id: "LISTA", name: "Lista", value_type: "list", values: [{ id: "1", name: "A" }, { id: "2", name: "B" }], value_max_length: 5 }),
    atributo({ id: "LIVRE", name: "Lista livre", value_type: "string", values: [{ id: "1", name: "Nike" }], value_max_length: 8 }),
    atributo({ id: "TEXTO", name: "Texto", value_type: "string", value_max_length: 5 }),
    atributo({ id: "NUM", name: "Número", value_type: "number" }),
    atributo({ id: "UNID", name: "Unidade", value_type: "number_unit", allowed_units: [{ id: "cm", name: "cm" }, { id: "mm", name: "mm" }], default_unit: "cm" }),
    atributo({ id: "BOOL", name: "Booleano", value_type: "boolean", values: [{ id: "10", name: "Sim" }, { id: "20", name: "Não" }] }),
    atributo({ id: "MULTI", name: "Multi", value_type: "list", tags: { multivalued: true }, values: [{ id: "1", name: "A" }, { id: "2", name: "B" }], value_max_length: 10 }),
    atributo({ id: "MULTILIVRE", name: "Multi livre", value_type: "string", tags: { multivalued: true }, value_max_length: 10 }),
  ];
  const campos = camposDe({ category_id: "MLB1" }, atributos).campos;
  const val = (id, v) => svc.validarRespostas(campos, { 11: { [id]: v } });
  const okVal = (id, v, esperado) => {
    const r = val(id, v);
    assert.strictEqual(r.ok, true, `${id} com ${JSON.stringify(v)} deveria passar: ${JSON.stringify(r.erros)}`);
    assert.deepStrictEqual(r.respostas[11][id], esperado);
  };
  const erro = (id, v, rotulo) => {
    const r = val(id, v);
    assert.strictEqual(r.ok, false, `${id} com ${JSON.stringify(v)} deveria falhar (${rotulo || ""})`);
    assert.ok(r.erros.length >= 1 && r.erros[0].campo === id);
    assert.ok(typeof r.erros[0].motivo === "string" && r.erros[0].motivo.length > 0);
  };

  // lista fechada
  okVal("atributo:LISTA", { valorId: "1" }, { valorId: "1", nome: "A" });
  okVal("atributo:LISTA", { valorId: "2", nome: "B" }, { valorId: "2", nome: "B" });
  okVal("atributo:LISTA", { valorId: "1", nome: "ignorado" }, { valorId: "1", nome: "A" });
  erro("atributo:LISTA", { valorId: "9" }, "id fora da lista");
  erro("atributo:LISTA", { nome: "A" }, "valor livre em lista fechada");
  erro("atributo:LISTA", { valorId: "1", extra: 1 }, "chave extra");
  erro("atributo:LISTA", "A", "texto puro");
  // lista livre
  okVal("atributo:LIVRE", { nome: "  nike " }, { valorId: "1", nome: "Nike" });
  okVal("atributo:LIVRE", { nome: " Marca X " }, { nome: "Marca X" });
  erro("atributo:LIVRE", { nome: "Marca Muito Longa" }, "nome > max");
  erro("atributo:LIVRE", { nome: "a\u0007b" }, "controle no nome");
  // texto
  okVal("atributo:TEXTO", "  oi ", "oi");
  erro("atributo:TEXTO", "muito longo", "texto > max");
  erro("atributo:TEXTO", "a\u0001b", "controle");
  erro("atributo:TEXTO", 12, "texto não string");
  // numero
  okVal("atributo:NUM", 12, 12);
  okVal("atributo:NUM", "12,5", 12.5);
  okVal("atributo:NUM", "-3.12345", -3.1235);
  okVal("atributo:NUM", 999999999, 999999999);
  okVal("atributo:NUM", -999999999, -999999999);
  erro("atributo:NUM", "abc", "número lixo");
  erro("atributo:NUM", 1000000000, "acima do limite");
  erro("atributo:NUM", true, "booleano não é número");
  // numero_unidade
  okVal("atributo:UNID", { numero: 12.5, unidade: "cm" }, { numero: 12.5, unidade: "cm" });
  okVal("atributo:UNID", { numero: "-2,5", unidade: "mm" }, { numero: -2.5, unidade: "mm" });
  erro("atributo:UNID", { numero: 1, unidade: "kg" }, "unidade desconhecida");
  erro("atributo:UNID", { numero: 1, unidade: "cm", extra: true }, "chave extra");
  erro("atributo:UNID", { numero: 1 }, "sem unidade");
  erro("atributo:UNID", { unidade: "cm" }, "sem número");
  // booleano
  okVal("atributo:BOOL", true, true);
  okVal("atributo:BOOL", false, false);
  erro("atributo:BOOL", "true", "string true");
  erro("atributo:BOOL", 1, "número");
  // multi
  okVal("atributo:MULTI", [{ valorId: "1" }, { valorId: "2" }], [
    { valorId: "1", nome: "A" },
    { valorId: "2", nome: "B" },
  ]);
  okVal("atributo:MULTI", [{ valorId: "1" }, { valorId: "1" }, { valorId: "2" }], [
    { valorId: "1", nome: "A" },
    { valorId: "2", nome: "B" },
  ]);
  okVal("atributo:MULTILIVRE", [{ nome: "a" }, { nome: " A " }, { nome: "B" }, { nome: "b" }], [
    { nome: "a" },
    { nome: "B" },
  ]);
  okVal("atributo:MULTILIVRE", [{ nome: "Um" }, { nome: "Dois" }], [{ nome: "Um" }, { nome: "Dois" }]);
  erro("atributo:MULTI", Array.from({ length: 11 }, (_, i) => ({ valorId: i === 10 ? "1" : i % 2 ? "1" : "2" })), "11 itens");
  erro("atributo:MULTI", { valorId: "1" }, "não é lista");
  erro("atributo:MULTI", [{ valorId: "9" }], "id fora");
  // apagar com null, "", espaços, []
  for (const vazio of [null, "", "   ", []]) {
    const r = val("atributo:TEXTO", vazio);
    assert.strictEqual(r.ok, true, "vazio apaga: " + JSON.stringify(vazio));
    assert.strictEqual(r.respostas[11].atributo_TEXTO, undefined);
    assert.ok(Object.prototype.hasOwnProperty.call(r.respostas[11], "atributo:TEXTO"));
    assert.strictEqual(r.respostas[11]["atributo:TEXTO"], null);
  }
  // chaves perigosas não poluem e são recusadas
  {
    const proto = JSON.parse('{"__proto__":{"poluido":true},"constructor":1}');
    const r = svc.validarRespostas(campos, { 11: proto });
    assert.strictEqual(r.ok, false);
    assert.strictEqual({}.poluido, undefined);
    const itemProto = svc.validarRespostas(campos, { 11: { "atributo:LISTA": JSON.parse('{"valorId":"1","__proto__":{"x":1}}') } });
    assert.strictEqual(itemProto.ok, false);
    assert.strictEqual({}.x, undefined);
    const produtoProto = svc.validarRespostas(campos, JSON.parse('{"__proto__":{"atributo:TEXTO":"x"}}'));
    assert.strictEqual(produtoProto.ok, false);
    const valoresProto = svc.validarRespostas(campos, JSON.parse('{"11":{"__proto__":1,"atributo:TEXTO":"ok"}}'));
    assert.strictEqual(valoresProto.ok, false);
    assert.strictEqual({}.poluido, undefined);
    assert.strictEqual(Object.prototype.atributo, undefined);
    assert.ok(valoresProto.erros.some((e) => e.campo === "__proto__"));
  }
  console.log("ok — 4 validação/normalização por tipo, vazios e chaves perigosas");
}

// -----------------------------------------------------------------------------
// 5) Público: whitelist, listas deduplicadas, sem vazamento e sem ML
// -----------------------------------------------------------------------------
async function caso5PublicoEEnviar() {
  resetar();
  registrarRascunho(11, { titulo: "Fone", dados: { category_id: "MLB1" } });
  registrarRascunho(12, { titulo: "Capa", dados: { category_id: "MLB1" } });
  const attrs = [
    atributo({
      id: "BRAND",
      name: "Marca",
      value_type: "list",
      required: true,
      tags: { required: true },
      values: [{ id: "9344", name: "Nike" }, { id: "9345", name: "Adidas" }],
      value_max_length: 40,
    }),
    atributo({
      id: "SAME",
      name: "Mesma lista",
      value_type: "list",
      values: [{ id: "9344", name: "Nike" }, { id: "9345", name: "Adidas" }],
    }),
    atributo({ id: "SUGEST", name: "Sugestão", value_type: "string", values: [{ id: "1", name: "A" }], value_max_length: 20 }),
    atributo({ id: "TXT", name: "Texto", value_type: "string", value_max_length: 10 }),
    atributo({ id: "NUM", name: "Número", value_type: "number" }),
    atributo({
      id: "UNID",
      name: "Medida",
      value_type: "number_unit",
      allowed_units: [{ id: "cm", name: "cm" }],
      default_unit: "cm",
    }),
    atributo({
      id: "BOOL",
      name: "Original",
      value_type: "boolean",
      required: true,
      tags: { required: true },
      values: [{ id: "10", name: "Sim" }, { id: "20", name: "Não" }],
    }),
    atributo({
      id: "MULTI",
      name: "Multi",
      value_type: "list",
      tags: { multivalued: true },
      values: [{ id: "1", name: "A" }, { id: "2", name: "B" }],
      value_max_length: 10,
    }),
  ];
  const r11 = svc.camposDaFicha(11, { category_id: "MLB1" }, attrs);
  const r12 = svc.camposDaFicha(12, { category_id: "MLB1" }, [attrs[0]]);
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [
      { rascunhoId: 11, campos: r11.campos },
      { rascunhoId: 12, campos: r12.campos },
    ],
    userId: 3,
  });
  const token = criado.pedido.token;
  assert.ok(criado.pedido.campos.every((c) => c.secao === "ficha"), "DTO só com ficha");

  // Público antes de responder: chaves fechadas, listas e sem vazamento.
  const pub = await svc.lerPublico(token);
  assert.deepStrictEqual(Object.keys(pub), ["loja", "status", "expiraEm", "respondidoEm", "produtos", "listas"]);
  const p1 = pub.produtos[0];
  assert.deepStrictEqual(Object.keys(p1), ["chave", "titulo", "capa", "campos", "respostas"]);
  const marca = p1.campos.find((c) => c.id === "atributo:BRAND");
  assert.deepStrictEqual(Object.keys(marca), [
    "id",
    "rotulo",
    "tipo",
    "unidade",
    "obrigatorio",
    "secao",
    "livre",
    "lista",
    "unidades",
    "unidadePadrao",
    "max",
  ]);
  assert.strictEqual(marca.lista, "l1");
  assert.strictEqual(marca.livre, false);
  assert.strictEqual(marca.secao, "ficha");
  assert.deepStrictEqual(pub.listas.l1, [{ id: "9344", nome: "Nike" }, { id: "9345", nome: "Adidas" }]);
  const mesma = p1.campos.find((c) => c.id === "atributo:SAME");
  assert.strictEqual(mesma.lista, "l1", "lista idêntica compartilha a chave");
  const p2Marca = pub.produtos[1].campos.find((c) => c.id === "atributo:BRAND");
  assert.strictEqual(p2Marca.lista, "l1");
  const sugest = p1.campos.find((c) => c.id === "atributo:SUGEST");
  assert.strictEqual(sugest.livre, true);
  assert.strictEqual(sugest.lista, "l2");
  assert.deepStrictEqual(pub.listas.l2, [{ id: "1", nome: "A" }]);
  const booleano = p1.campos.find((c) => c.id === "atributo:BOOL");
  assert.strictEqual(booleano.lista, null, "booleano tem lista null");
  const unid = p1.campos.find((c) => c.id === "atributo:UNID");
  assert.deepStrictEqual(unid.unidades, [{ id: "cm", nome: "cm" }]);
  assert.strictEqual(unid.unidadePadrao, "cm");
  const cru = JSON.stringify(pub);
  for (const proibido of ["categoriaId", "category_id", "rascunhoId", "MLB1", token, "loja-a", "opcoes"]) {
    assert.ok(!cru.includes(proibido), "público não pode conter " + proibido);
  }

  // Obrigatório vazio bloqueia; opcional vazio não bloqueia.
  const incompleto = await svc
    .responderPublico(token, { respostas: { p1: { "atributo:TXT": "oi" } }, enviar: true })
    .then(
      () => assert.fail("deveria bloquear"),
      (e) => e
    );
  assert.strictEqual(incompleto.statusCode, 400);
  assert.strictEqual(incompleto.codigo, "RESPOSTA_INCOMPLETA");
  assert.ok(incompleto.erros.some((e) => e.campo === "atributo:BRAND" && e.chave === "p1"));
  assert.ok(incompleto.erros.some((e) => e.campo === "atributo:BOOL" && e.chave === "p1"));
  assert.ok(!incompleto.erros.some((e) => e.campo === "atributo:TXT"));

  const salvo = await svc.responderPublico(token, {
    respostas: {
      p1: {
        "atributo:BRAND": { valorId: "9344" },
        "atributo:BOOL": false,
        "atributo:TXT": "  oi  ",
        "atributo:MULTI": [{ valorId: "1" }, { valorId: "2" }],
        "atributo:UNID": { numero: "12,5", unidade: "cm" },
      },
      p2: { "atributo:BRAND": { valorId: "9345" } },
    },
    enviar: true,
  });
  assert.strictEqual(salvo.status, "respondido");
  assert.deepStrictEqual(salvo.produtos[0].respostas, {
    "atributo:BRAND": { valorId: "9344", nome: "Nike" },
    "atributo:BOOL": false,
    "atributo:TXT": "oi",
    "atributo:MULTI": [{ valorId: "1", nome: "A" }, { valorId: "2", nome: "B" }],
    "atributo:UNID": { numero: 12.5, unidade: "cm" },
  });
  assert.deepStrictEqual(salvo.produtos[1].respostas, { "atributo:BRAND": { valorId: "9345", nome: "Adidas" } });

  // Pedido sem ficha continua sem listas e com campo atual exato.
  resetar();
  registrarRascunho(21, { titulo: "Sem ficha" });
  const base = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 21, campos: svc.camposDasPendencias(21, [{ id: "estoque", quem: "seller", bloqueia: true }]) }],
    userId: 3,
  });
  const pubBase = await svc.lerPublico(base.pedido.token);
  assert.deepStrictEqual(Object.keys(pubBase), ["loja", "status", "expiraEm", "respondidoEm", "produtos"]);
  assert.deepStrictEqual(Object.keys(pubBase.produtos[0].campos[0]), ["id", "rotulo", "tipo", "unidade", "obrigatorio"]);
  console.log("ok — 5 público com listas deduplicadas, obrigatórios e false válido");
}

// -----------------------------------------------------------------------------
// 6) Ampliar: pedido antigo ganha ficha; troca de categoria substitui ficha e
//    respostas antigas; sem ficha na entrada nada sai.
// -----------------------------------------------------------------------------
async function caso6AmpliarTrocaCategoria() {
  resetar();
  registrarRascunho(11, { titulo: "Fone" });
  const atuais = svc.camposDasPendencias(11, [
    { id: "custo", quem: "seller", bloqueia: false },
    { id: "estoque", quem: "seller", bloqueia: true },
  ]);
  const base = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: atuais }],
    userId: 3,
  });
  assert.ok(base.pedido.campos.every((c) => !c.secao), "pedido antigo sem secao");

  // Pedido antigo ganha a ficha (sem sair nada).
  const attrsA = [
    atributo({
      id: "BRAND",
      name: "Marca",
      value_type: "list",
      required: true,
      tags: { required: true },
      values: [{ id: "1", name: "Nike" }],
    }),
    atributo({ id: "MODEL", name: "Modelo", value_type: "string" }),
  ];
  const fichaA = svc.camposDaFicha(11, { category_id: "MLB-A" }, attrsA).campos;
  const ampliadoA = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: fichaA }],
    userId: 3,
  });
  assert.strictEqual(ampliadoA.criado, false);
  assert.deepStrictEqual(
    ampliadoA.pedido.campos.map((c) => c.id),
    ["custo", "estoque", "atributo:BRAND", "atributo:MODEL"]
  );
  assert.deepStrictEqual(ampliadoA.incluidos, []);

  // Responde custo e a ficha antiga.
  const token = base.pedido.token;
  await svc.responderPublico(token, {
    respostas: {
      p1: {
        custo: 10,
        "atributo:BRAND": { valorId: "1" },
        "atributo:MODEL": "Antigo",
      },
    },
    enviar: false,
  });

  // Amplia com ficha de OUTRA categoria: campos antigos da ficha e respostas
  // deles saem; custo (campo atual) e resposta ficam; entram os novos.
  const attrsB = [
    atributo({
      id: "BRAND",
      name: "Marca",
      value_type: "list",
      values: [{ id: "9", name: "Outra" }],
    }),
    atributo({ id: "COLOR", name: "Cor", value_type: "string" }),
  ];
  const fichaB = svc.camposDaFicha(11, { category_id: "MLB-B" }, attrsB).campos;
  const ampliadoB = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: fichaB }],
    userId: 3,
  });
  assert.deepStrictEqual(
    ampliadoB.pedido.campos.map((c) => c.id),
    ["custo", "estoque", "atributo:BRAND", "atributo:COLOR"]
  );
  assert.strictEqual(ampliadoB.pedido.campos.find((c) => c.id === "atributo:BRAND").categoriaId, "MLB-B");
  assert.deepStrictEqual(ampliadoB.pedido.respostas, { 11: { custo: 10 } }, "respostas da ficha antiga saíram");
  const linha = banco.pedidos.find((r) => r.id === ampliadoB.pedido.id);
  assert.deepStrictEqual(linha.respostas_json, { 11: { custo: 10 } });
  const marcaBanco = linha.campos_json.find((c) => c.id === "atributo:BRAND");
  assert.deepStrictEqual(marcaBanco.opcoes, [{ id: "9", nome: "Outra" }]);

  // Ampliar sem ficha na entrada nova não remove a ficha atual.
  const soEstoque = svc.camposDasPendencias(11, [{ id: "estoque", quem: "seller", bloqueia: true }]);
  const ampliadoC = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: soEstoque }],
    userId: 3,
  });
  assert.deepStrictEqual(
    ampliadoC.pedido.campos.map((c) => c.id),
    ["custo", "estoque", "atributo:BRAND", "atributo:COLOR"]
  );
  assert.deepStrictEqual(ampliadoC.pedido.respostas, { 11: { custo: 10 } });

  // Ampliar com a MESMA categoria mantém os campos e acrescenta os que faltam.
  const fichaB2 = svc.camposDaFicha(11, { category_id: "MLB-B" }, attrsB.concat([
    atributo({ id: "SIZE", name: "Tamanho", value_type: "string" }),
  ])).campos;
  const ampliadoD = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: fichaB2 }],
    userId: 3,
  });
  assert.deepStrictEqual(
    ampliadoD.pedido.campos.map((c) => c.id),
    ["custo", "estoque", "atributo:BRAND", "atributo:COLOR", "atributo:SIZE"]
  );
  console.log("ok — 6 ampliar: pedido antigo ganha ficha, troca de categoria substitui ficha e respostas");
}

// -----------------------------------------------------------------------------
// 7) Aplicar (formatos §5), bloqueios, revisão e mensagem
// -----------------------------------------------------------------------------
async function caso7AplicarRevisaoMensagem() {
  resetar();
  const rascunho11 = registrarRascunho(11, {
    titulo: "Fone",
    versao: 1,
    dados: { category_id: "MLB1", attributes: [] },
  });
  const attrs = [
    atributo({
      id: "BRAND",
      name: "Marca",
      value_type: "list",
      required: true,
      tags: { required: true },
      values: [{ id: "1", name: "Nike" }, { id: "2", name: "Adidas" }],
    }),
    atributo({
      id: "LIVRE",
      name: "Lista livre",
      value_type: "string",
      values: [{ id: "1", name: "Nike" }],
      value_max_length: 20,
    }),
    atributo({ id: "TEXTO", name: "Texto", value_type: "string", value_max_length: 10 }),
    atributo({ id: "NUMERO", name: "Número", value_type: "number" }),
    atributo({
      id: "UNID",
      name: "Medida",
      value_type: "number_unit",
      allowed_units: [{ id: "cm", name: "cm" }, { id: "mm", name: "mm" }],
      default_unit: "cm",
    }),
    atributo({
      id: "BOOL",
      name: "Original",
      value_type: "boolean",
      values: [{ id: "10", name: "Sim" }, { id: "20", name: "Não" }],
    }),
    atributo({
      id: "MULTI",
      name: "Multi",
      value_type: "list",
      tags: { multivalued: true },
      values: [{ id: "1", name: "A" }, { id: "2", name: "B" }],
      value_max_length: 10,
    }),
    atributo({
      id: "MULTILIVRE",
      name: "Multi livre",
      value_type: "string",
      tags: { multivalued: true },
      value_max_length: 20,
    }),
    atributo({
      id: "SINGLE",
      name: "Único",
      value_type: "list",
      tags: { multivalued: true },
      values: [{ id: "1", name: "A" }, { id: "2", name: "B" }],
    }),
    atributo({
      id: "SUGEST",
      name: "Sugestão",
      value_type: "string",
      values: [{ id: "1", name: "Marca" }],
      value_max_length: 20,
    }),
  ];
  const camposFicha = svc.camposDaFicha(11, rascunho11.dados, attrs).campos;
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposFicha }],
    userId: 3,
  });
  const token = criado.pedido.token;

  // A operação preenche BRAND depois do pedido -> aparece em "de" com sobrescreve.
  rascunho11.dados = {
    category_id: "MLB1",
    attributes: [
      { id: "BRAND", value_name: "Antigo" },
      { id: "OUTRO", value_name: "Preservar" },
    ],
  };
  await svc.responderPublico(token, {
    respostas: {
      p1: {
        "atributo:BRAND": { valorId: "1" },
        "atributo:LIVRE": { nome: " nike " },
        "atributo:TEXTO": " oi ",
        "atributo:NUMERO": "-3,1235",
        "atributo:UNID": { numero: 12.5, unidade: "cm" },
        "atributo:BOOL": false,
        "atributo:MULTI": [{ valorId: "1" }, { valorId: "2" }],
        "atributo:MULTILIVRE": [{ nome: "Um" }, { nome: "Dois" }],
        "atributo:SINGLE": [{ valorId: "1" }],
        "atributo:SUGEST": { nome: "Outra" },
      },
    },
    enviar: true,
  });
  const pedido = await svc.lerPedido({ id: criado.pedido.id, clienteId: 1 });
  const revisao = svc.montarRevisao(pedido, [clonar(rascunho11)]);
  const item = (id) => revisao[0].itens.find((i) => i.id === id);
  assert.strictEqual(item("atributo:BRAND").de, "Antigo");
  assert.strictEqual(item("atributo:BRAND").para, "Nike");
  assert.strictEqual(item("atributo:BRAND").secao, "ficha");
  assert.strictEqual(item("atributo:BRAND").obrigatorio, true);
  assert.strictEqual(item("atributo:BRAND").sobrescreve, true);
  assert.strictEqual(item("atributo:BRAND").bloqueado, null);
  assert.strictEqual(item("atributo:LIVRE").de, "—");
  assert.strictEqual(item("atributo:LIVRE").para, "Nike");
  assert.strictEqual(item("atributo:LIVRE").sobrescreve, false);
  assert.strictEqual(item("atributo:TEXTO").para, "oi");
  assert.strictEqual(item("atributo:NUMERO").para, "-3,1235");
  assert.strictEqual(item("atributo:UNID").para, "12,5 cm");
  assert.strictEqual(item("atributo:BOOL").para, "Não");
  assert.strictEqual(item("atributo:MULTI").para, "A, B");
  assert.strictEqual(item("atributo:MULTILIVRE").para, "Um, Dois");
  assert.strictEqual(item("atributo:SINGLE").para, "A");
  assert.strictEqual(item("atributo:SUGEST").para, "Outra");

  const aplicado = await svc.aplicarPedido({
    id: criado.pedido.id,
    clienteId: 1,
    versoes: { 11: 1 },
    userId: 7,
  });
  assert.strictEqual(aplicado.pedido.status, "aplicado");
  assert.strictEqual(aplicado.aplicados.length, 1);
  assert.deepStrictEqual(aplicado.aplicados[0].naoAplicados, []);
  assert.deepStrictEqual(aplicado.aplicados[0].campos, [
    "atributo:BRAND",
    "atributo:LIVRE",
    "atributo:TEXTO",
    "atributo:NUMERO",
    "atributo:UNID",
    "atributo:BOOL",
    "atributo:MULTI",
    "atributo:MULTILIVRE",
    "atributo:SINGLE",
    "atributo:SUGEST",
  ]);
  const dados = chamadasAtualizar[0].dados;
  const porId = new Map(dados.attributes.map((a) => [a.id, a]));
  assert.deepStrictEqual(porId.get("BRAND"), { id: "BRAND", value_id: "1", value_name: "Nike" });
  assert.deepStrictEqual(porId.get("LIVRE"), { id: "LIVRE", value_id: "1", value_name: "Nike" });
  assert.deepStrictEqual(porId.get("TEXTO"), { id: "TEXTO", value_name: "oi" });
  assert.deepStrictEqual(porId.get("NUMERO"), { id: "NUMERO", value_name: "-3.1235" });
  assert.deepStrictEqual(porId.get("UNID"), {
    id: "UNID",
    value_name: "12.5 cm",
    value_struct: { number: 12.5, unit: "cm" },
  });
  assert.deepStrictEqual(porId.get("BOOL"), { id: "BOOL", value_id: "20", value_name: "Não" });
  assert.deepStrictEqual(porId.get("MULTI"), {
    id: "MULTI",
    value_name: "A, B",
    values: [{ id: "1", name: "A" }, { id: "2", name: "B" }],
  });
  assert.ok(!Object.prototype.hasOwnProperty.call(porId.get("MULTI"), "value_id"));
  assert.deepStrictEqual(porId.get("MULTILIVRE"), {
    id: "MULTILIVRE",
    value_name: "Um, Dois",
    values: [{ name: "Um" }, { name: "Dois" }],
  });
  assert.deepStrictEqual(porId.get("SINGLE"), { id: "SINGLE", value_id: "1", value_name: "A" });
  assert.deepStrictEqual(porId.get("SUGEST"), { id: "SUGEST", value_name: "Outra" });
  assert.deepStrictEqual(porId.get("OUTRO"), { id: "OUTRO", value_name: "Preservar" });
  assert.strictEqual(dados.attributes.length, 11, "upsert preservou os demais atributos");

  // Bloqueios: categoria mudou e atributo virou eixo de variação.
  resetar();
  registrarRascunho(21, { titulo: "Kat", versao: 1, dados: { category_id: "MLB1", attributes: [] } });
  registrarRascunho(22, { titulo: "Var", versao: 1, dados: { category_id: "MLB1", attributes: [] } });
  const attrsBloq = [
    atributo({ id: "MODEL", name: "Modelo", value_type: "string", value_max_length: 20 }),
    atributo({ id: "COLOR", name: "Cor", value_type: "string", value_max_length: 20 }),
  ];
  const campos21 = svc.camposDaFicha(21, { category_id: "MLB1" }, [attrsBloq[0]]).campos;
  const campos22 = svc.camposDaFicha(22, { category_id: "MLB1" }, attrsBloq).campos;
  const atual21 = svc.camposDasPendencias(21, [{ id: "custo", quem: "seller", bloqueia: false }]);
  const pedidoBloq = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [
      { rascunhoId: 21, campos: atual21.concat(campos21) },
      { rascunhoId: 22, campos: campos22 },
    ],
    userId: 3,
  });
  await svc.responderPublico(pedidoBloq.pedido.token, {
    respostas: {
      p1: { custo: 5, "atributo:MODEL": "Novo modelo" },
      p2: { "atributo:MODEL": "Outro", "atributo:COLOR": "Azul" },
    },
    enviar: true,
  });
  rascunhos.get(21).dados.category_id = "MLB2";
  rascunhos.get(22).dados.variations = [
    { attribute_combinations: [{ id: "COLOR", value_id: "1", value_name: "Azul" }] },
  ];
  const pedidoLido = await svc.lerPedido({ id: pedidoBloq.pedido.id, clienteId: 1 });
  const revBloq = svc.montarRevisao(pedidoLido, [clonar(rascunhos.get(21)), clonar(rascunhos.get(22))]);
  const it21 = revBloq[0].itens.find((i) => i.id === "atributo:MODEL");
  assert.strictEqual(it21.bloqueado, "A categoria do anúncio mudou depois do pedido.");
  const custo21 = revBloq[0].itens.find((i) => i.id === "custo");
  assert.strictEqual(custo21.bloqueado, null);
  const it22Cor = revBloq[1].itens.find((i) => i.id === "atributo:COLOR");
  assert.strictEqual(it22Cor.bloqueado, "Este atributo agora é definido nas variações.");
  const it22Model = revBloq[1].itens.find((i) => i.id === "atributo:MODEL");
  assert.strictEqual(it22Model.bloqueado, null);

  const resBloq = await svc.aplicarPedido({
    id: pedidoBloq.pedido.id,
    clienteId: 1,
    versoes: { 21: 1, 22: 1 },
    userId: 7,
  });
  const ap21 = resBloq.aplicados.find((a) => a.rascunhoId === 21);
  const ap22 = resBloq.aplicados.find((a) => a.rascunhoId === 22);
  assert.deepStrictEqual(ap21.campos, ["custo"], "bloqueado não é gravado");
  assert.deepStrictEqual(ap21.naoAplicados, [
    { id: "atributo:MODEL", motivo: "A categoria do anúncio mudou depois do pedido." },
  ]);
  assert.deepStrictEqual(ap22.campos, ["atributo:MODEL"]);
  assert.deepStrictEqual(ap22.naoAplicados, [
    { id: "atributo:COLOR", motivo: "Este atributo agora é definido nas variações." },
  ]);
  assert.strictEqual(rascunhos.get(21).dados.custo, 5);
  const attrs21 = rascunhos.get(21).dados.attributes || [];
  assert.ok(!attrs21.some((a) => a.id === "MODEL"), "bloqueado por categoria não foi gravado");
  const attrs22 = rascunhos.get(22).dados.attributes || [];
  assert.ok(!attrs22.some((a) => a.id === "COLOR"), "bloqueado por variação não foi gravado");
  assert.strictEqual(attrs22.find((a) => a.id === "MODEL").value_name, "Outro");

  // Mensagem: "ficha técnica" no fim, uma vez, se houver campo secao ficha.
  const pedidoMsg = {
    id: 99,
    status: "aberto",
    token: "e".repeat(64),
    rascunhoIds: [11],
    campos: [
      ...svc.camposDasPendencias(11, [{ id: "estoque", quem: "seller", bloqueia: true }]),
      { rascunhoId: 11, id: "atributo:BRAND", rotulo: "Marca", tipo: "lista", unidade: null, obrigatorio: true, secao: "ficha", categoriaId: "MLB1" },
      { rascunhoId: 11, id: "atributo:MODEL", rotulo: "Modelo", tipo: "texto", unidade: null, obrigatorio: false, secao: "ficha", categoriaId: "MLB1" },
    ],
    respostas: {},
    expiraEm: "2026-12-15T01:30:00.000Z",
  };
  const msg = svc.montarMensagem({
    pedido: pedidoMsg,
    rascunhos: [{ id: 11, titulo: "Fone", status: "rascunho", versao: 1, dados: {} }],
    base: "https://portal.venforce.com.br",
  });
  assert.ok(msg.mensagem.includes("• Fone: estoque, ficha técnica"), "ficha técnica no fim");
  assert.strictEqual((msg.mensagem.match(/ficha técnica/g) || []).length, 1, "uma vez por produto");

  // Pedido antigo (campos_json sem secao): ler, responder, revisar e aplicar.
  resetar();
  registrarRascunho(31, { titulo: "Antigo", versao: 1, dados: { attributes: [{ id: "BRAND", value_name: "Old" }] } });
  const tokenAntigo = "f".repeat(64);
  inserirLinha({
    id: 31,
    token: tokenAntigo,
    cliente_id: 1,
    cliente_slug: "loja-a",
    rascunho_ids: [31],
    campos_json: svc
      .camposDasPendencias(31, [
        { id: "custo", quem: "seller", bloqueia: false },
        { id: "estoque", quem: "seller", bloqueia: true },
      ])
      .map((c) => ({ ...c, obrigatorio: true })),
    respostas_json: {},
  });
  const antigo = await svc.lerPedido({ id: 31, clienteId: 1 });
  assert.deepStrictEqual(Object.keys(antigo.campos[0]), ["rascunhoId", "id", "rotulo", "tipo", "unidade", "obrigatorio"]);
  const antigoResp = await svc.responderPublico(tokenAntigo, {
    respostas: { p1: { custo: 10, estoque: 3 } },
    enviar: true,
  });
  assert.strictEqual(antigoResp.status, "respondido");
  const antigoLido = await svc.lerPedido({ id: 31, clienteId: 1 });
  const revAntigo = svc.montarRevisao(antigoLido, [clonar(rascunhos.get(31))]);
  assert.deepStrictEqual(
    revAntigo[0].itens.map((i) => [i.id, i.secao, i.obrigatorio, i.sobrescreve, i.bloqueado]),
    [
      ["custo", "dados", true, false, null],
      ["estoque", "dados", true, false, null],
    ]
  );
  const aplicadoAntigo = await svc.aplicarPedido({
    id: 31,
    clienteId: 1,
    versoes: { 31: 1 },
    userId: 7,
  });
  assert.deepStrictEqual(aplicadoAntigo.aplicados[0].campos, ["custo", "estoque"]);
  assert.deepStrictEqual(aplicadoAntigo.aplicados[0].naoAplicados, []);
  assert.strictEqual(rascunhos.get(31).dados.custo, 10);
  assert.strictEqual(rascunhos.get(31).dados.available_quantity, 3);
  console.log("ok — 7 aplicar formatos, bloqueios, revisão, mensagem e pedido antigo");
}

// -----------------------------------------------------------------------------
// 8) Tetos de resposta: 60 respondidos de uma vez; >200 campos -> 400
// -----------------------------------------------------------------------------
async function caso8TetosResposta() {
  resetar();
  registrarRascunho(11, { titulo: "Muitos" });
  const attrs = [];
  for (let i = 0; i < 60; i++) {
    attrs.push(atributo({ id: "C" + i, name: "Campo " + i, value_type: "string", value_max_length: 10 }));
  }
  const campos = svc.camposDaFicha(11, { category_id: "MLB1" }, attrs).campos;
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos }],
    userId: 3,
  });
  const respostas = {};
  for (let i = 0; i < 60; i++) respostas["atributo:C" + i] = "v" + i;
  const r = await svc.responderPublico(criado.pedido.token, { respostas: { p1: respostas }, enviar: false });
  assert.strictEqual(Object.keys(r.produtos[0].respostas).length, 60, "60 campos numa resposta passam");

  const campos200 = [{ rascunhoId: 11, id: "atributo:C0", tipo: "texto", obrigatorio: false, secao: "ficha", categoriaId: "MLB1", opcoes: [], unidades: [], unidadePadrao: null, max: 10, livre: false }];
  const demais = {};
  for (let i = 0; i <= 200; i++) demais["campo" + i] = "x";
  const err = await svc.validarRespostas(campos200, { 11: demais });
  assert.strictEqual(err.ok, false);
  assert.strictEqual(err.erros[0].motivo, "Muitos campos na resposta.");

  const errPub = await svc
    .responderPublico(criado.pedido.token, { respostas: { p1: demais }, enviar: false })
    .then(
      () => assert.fail("deveria dar 400"),
      (e) => e
    );
  assert.strictEqual(errPub.statusCode, 400);
  assert.strictEqual(errPub.codigo, "RESPOSTA_INVALIDA");
  console.log("ok — 8 60 campos respondidos passam; >200 campos → 400");
}

// -----------------------------------------------------------------------------
// 9) montarAtributo (meliCriacaoService): values 2+ itens válidos
// -----------------------------------------------------------------------------
async function caso9MontarAtributo() {
  const original = Module._load;
  const criacao = require("../services/meliAnuncios/meliCriacaoService");
  Module._load = original;
  // Saída idêntica à de hoje nos demais casos.
  assert.deepStrictEqual(criacao.montarAtributo({ id: "BRAND", value_id: "1", value_name: " Nike " }), {
    id: "BRAND",
    value_id: "1",
    value_name: "Nike",
  });
  assert.deepStrictEqual(criacao.montarAtributo({ id: "BRAND", value_name: "Nike" }), {
    id: "BRAND",
    value_name: "Nike",
  });
  assert.strictEqual(criacao.montarAtributo({ id: "BRAND" }), null);
  // 1 item em values cai na saída de hoje (value_id/value_name).
  assert.deepStrictEqual(
    criacao.montarAtributo({ id: "TAGS", value_name: "A", values: [{ id: "1", name: "A" }] }),
    { id: "TAGS", value_name: "A" }
  );
  // 2+ itens válidos -> { id, values:[...] } (sem value_id/value_name no topo).
  const multi = criacao.montarAtributo({
    id: "TAGS",
    value_id: "x",
    value_name: "A, B",
    values: [
      { id: "1", name: " A " },
      { name: "B" },
      { bad: true },
      { id: "", name: "  " },
    ],
  });
  assert.deepStrictEqual(multi, { id: "TAGS", values: [{ id: "1", name: "A" }, { name: "B" }] });
  assert.ok(!Object.prototype.hasOwnProperty.call(multi, "value_id"));
  assert.ok(!Object.prototype.hasOwnProperty.call(multi, "value_name"));
  console.log("ok — 9 montarAtributo emite values com 2+ itens e mantém o resto igual");
}

(async () => {
  await caso1CriacaoPorTipo();
  await caso2TetosEOrdem();
  await caso3PreservaExtrasEDto();
  await caso4ValidacaoPorTipo();
  await caso5PublicoEEnviar();
  await caso6AmpliarTrocaCategoria();
  await caso7AplicarRevisaoMensagem();
  await caso8TetosResposta();
  await caso9MontarAtributo();
  console.log("TODOS OS TESTES DA FICHA OK");
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
