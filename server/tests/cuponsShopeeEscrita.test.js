// Cupons Shopee ESCRITA — tudo injetado (db, client, readLive, validarConta,
// ensureSchema falsos; decifrar REAL; now fixo). Tokens e chaves são FALSOS.
// Rodar: cd server && node tests/cuponsShopeeEscrita.test.js
const assert = require("assert");
const crypto = require("crypto");
const { cifrar, decifrar } = require("../services/shopee/shopeeTokenCrypto");
const modelo = require("../services/cupons/cuponsModelo");
const {
  createCuponsShopeeService,
  PATHS: PATHS_LEITURA,
} = require("../services/cupons/cuponsShopeeService");
const {
  createCuponsShopeeEscrita,
  cuponsShopeeEscrita,
  PATHS_ESCRITA,
  CAMPOS_CRIAR,
  CAMPOS_EDITAVEIS,
  traduzirErroEscrita,
} = require("../services/cupons/cuponsShopeeEscrita");

const CHAVE_FALSA = crypto.createHash("sha256").update("cifra-falsa-cupons-shopee-escrita").digest();
const AGORA = 1_800_000_000_000;
const AGORA_S = 1_800_000_000;
const CONTA_ID = 48;
const SHOP_ID = 555;
const ACCESS_TOKEN = "ACCESS-TOKEN-FALSO-shopee-escrita-1234567890";
const MARCADOR = "MARCADOR-SHOPEE-SECRETO-987654321";
const TOKEN_CIFRADO = cifrar(
  ACCESS_TOKEN,
  { ambiente: "live", app: "marketing", shopId: SHOP_ID, tipo: "access" },
  CHAVE_FALSA
);
const LIVE_OK = { configured: true, chaveCifra: CHAVE_FALSA, faltando: [], timeoutMs: 10000 };
const CONTA = Object.freeze({
  id: CONTA_ID,
  clienteId: 7,
  clienteSlug: "cliente-teste",
  marketplace: "shopee",
  externalAccountId: String(SHOP_ID),
});

const iso = (segundos) => new Date(segundos * 1000).toISOString();

function grantPadrao(extra = {}) {
  return {
    shop_id: SHOP_ID,
    status: "active",
    access_token_enc: TOKEN_CIFRADO,
    access_token_expires_at: new Date(AGORA + 3_600_000),
    ...extra,
  };
}

function voucherBruto(extra = {}) {
  return {
    voucher_id: 501,
    voucher_name: "Cupom Teste",
    voucher_code: "TESTE",
    voucher_type: 1,
    reward_type: 1,
    discount_amount: 10,
    percentage: 0,
    usage_quantity: 100,
    current_usage: 5,
    start_time: 1800000100,
    end_time: 1800003700,
    is_admin: false,
    min_basket_price: 50,
    max_price: 0,
    ...extra,
  };
}

function voucherAtivo(extra = {}) {
  return voucherBruto({ start_time: 1799996400, end_time: 1800007200, ...extra });
}

function montar(over = {}) {
  const registro = { db: [], client: [], validarConta: [], ensureSchema: 0, decifrar: 0 };
  const grant = over.grant === undefined ? grantPadrao() : over.grant;
  const db = {
    async query(sql, params) {
      registro.db.push({ sql, params });
      return { rows: grant ? [grant] : [] };
    },
  };
  const client = {
    async call(config, credencial, requisicao) {
      registro.client.push({ config, credencial, requisicao });
      if (over.call) return over.call(config, credencial, requisicao, registro);
      if (requisicao.method === "GET" && requisicao.path === PATHS_LEITURA.detalhe) {
        const bruto = voucherBruto({ ...(over.voucher || {}), voucher_id: requisicao.params.voucher_id });
        return { response: bruto, shopeeRequestId: "rq-det", aviso: null };
      }
      if (requisicao.method === "GET" && requisicao.path === PATHS_LEITURA.listar) {
        return { response: { voucher_list: over.lista || [], more: false }, shopeeRequestId: "rq-list", aviso: null };
      }
      if (requisicao.method === "POST") {
        return {
          response: { voucher_id: over.voucherId === undefined ? 777 : over.voucherId },
          shopeeRequestId: "rq-esc",
          aviso: null,
        };
      }
      throw new Error(`chamada inesperada: ${requisicao.method} ${requisicao.path}`);
    },
  };
  const readLive = over.readLive || (() => LIVE_OK);
  const baseValidarConta = over.validarConta || (async () => ({ id: CONTA_ID }));
  const validarConta = async (id, banco) => {
    registro.validarConta.push({ id, db: banco });
    return baseValidarConta(id, banco);
  };
  const ensureSchema = async () => { registro.ensureSchema += 1; };
  const decifrarEspiao = (...args) => {
    registro.decifrar += 1;
    return decifrar(...args);
  };
  const leitura = createCuponsShopeeService({
    db,
    client,
    readLive,
    validarConta,
    ensureSchema,
    decifrar: decifrarEspiao,
    now: over.now || (() => AGORA),
  });
  const escrita = createCuponsShopeeEscrita({
    leitura,
    now: over.nowEscrita || over.now || (() => AGORA),
  });
  return { leitura, escrita, registro, db };
}

async function capturar(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
}

function conferirErro(err, code, rotulo, opcoes = {}) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.strictEqual(err.name, "CuponsError", `${rotulo}: name`);
  assert.ok(err instanceof modelo.CuponsError, `${rotulo}: classe`);
  const [status, mensagem] = modelo.ERROS[code];
  assert.strictEqual(err.code, code, `${rotulo}: code`);
  assert.strictEqual(err.status, status, `${rotulo}: status`);
  assert.strictEqual(err.message, mensagem, `${rotulo}: mensagem padrão`);
  if (opcoes.campo !== undefined) assert.strictEqual(err.campo, opcoes.campo, `${rotulo}: campo`);
  if (opcoes.dica !== undefined) assert.strictEqual(err.dica, opcoes.dica, `${rotulo}: dica`);
  const json = JSON.parse(JSON.stringify(err));
  assert.strictEqual(json.ok, false, `${rotulo}: toJSON.ok`);
  assert.strictEqual(json.code, code, `${rotulo}: toJSON.code`);
  assert.strictEqual(json.erro, mensagem, `${rotulo}: toJSON.erro`);
  if (opcoes.campo !== undefined) assert.strictEqual(json.campo, opcoes.campo, `${rotulo}: toJSON.campo`);
  if (opcoes.dica !== undefined) assert.strictEqual(json.dica, opcoes.dica, `${rotulo}: toJSON.dica`);
  return err;
}

function erroBusiness(extra = {}) {
  return Object.assign(new Error("falha simulada"), { name: "ShopeeBusinessError", ...extra });
}

const postsDe = (registro) => registro.client.filter((c) => c.requisicao.method === "POST");
const ok = (rotulo) => console.log(`  ✓ ${rotulo}`);

const ENTRADA_CRIAR_VALOR = Object.freeze({
  nome: "  Cupom Loja 10  ",
  codigo: "loja1",
  tipo: "valor",
  valor: 10.5,
  desconto_maximo: null,
  valor_minimo: 50,
  limite_usos: 100,
  inicio: iso(AGORA_S + 100),
  fim: iso(AGORA_S + 3700),
});

const ENTRADA_CRIAR_PERCENTUAL = Object.freeze({
  nome: "Cupom 15%",
  codigo: "P15",
  tipo: "percentual",
  valor: 15,
  desconto_maximo: 30,
  valor_minimo: 100,
  limite_usos: 50,
  inicio: iso(AGORA_S + 100),
  fim: iso(AGORA_S + 3700),
});

(async () => {
  // ── 0. exportações e interface §E ──
  {
    assert.strictEqual(typeof createCuponsShopeeEscrita, "function");
    assert.ok(cuponsShopeeEscrita && typeof cuponsShopeeEscrita === "object");
    assert.strictEqual(cuponsShopeeEscrita.marketplace, "shopee");
    for (const nome of ["validar", "lerCupom", "existeIgual", "executar"]) {
      assert.strictEqual(typeof cuponsShopeeEscrita[nome], "function", `instância padrão: ${nome}`);
    }
    assert.deepStrictEqual(PATHS_ESCRITA, {
      criar: "/api/v2/voucher/add_voucher",
      editar: "/api/v2/voucher/update_voucher",
      encerrar: "/api/v2/voucher/end_voucher",
      excluir: "/api/v2/voucher/delete_voucher",
    });
    assert.deepStrictEqual([...CAMPOS_CRIAR], [
      "nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "limite_usos", "inicio", "fim",
    ]);
    assert.deepStrictEqual(CAMPOS_EDITAVEIS, {
      agendado: ["nome", "valor", "desconto_maximo", "valor_minimo", "limite_usos", "inicio", "fim"],
      ativo: ["nome", "limite_usos", "fim"],
    });
    assert.deepStrictEqual([...cuponsShopeeEscrita.CAMPOS_CRIAR], [...CAMPOS_CRIAR]);
    assert.deepStrictEqual(cuponsShopeeEscrita.CAMPOS_EDITAVEIS, CAMPOS_EDITAVEIS);
    const { leitura } = montar();
    assert.strictEqual(typeof leitura._interno.resolverCredencial, "function", "_interno.resolverCredencial");
    assert.strictEqual(typeof leitura._interno.chamarClient, "function", "_interno.chamarClient");
    ok("exporta fábrica, instância padrão, PATHS_ESCRITA, CAMPOS e _interno no serviço de leitura");
  }

  // ── 1. validar criar ──
  {
    const { escrita, registro } = montar();
    const limpa = escrita.validar("criar", ENTRADA_CRIAR_VALOR, null);
    assert.deepStrictEqual(limpa, {
      nome: "Cupom Loja 10",
      codigo: "LOJA1",
      tipo: "valor",
      valor: 10.5,
      desconto_maximo: null,
      valor_minimo: 50,
      limite_usos: 100,
      inicio: iso(AGORA_S + 100),
      fim: iso(AGORA_S + 3700),
    }, "criar valor: entrada canônica limpa");
    assert.strictEqual(registro.db.length, 0, "validar não toca banco");
    assert.strictEqual(registro.client.length, 0, "validar não chama Shopee");
    const perc = escrita.validar("criar", ENTRADA_CRIAR_PERCENTUAL, null);
    assert.deepStrictEqual(perc, {
      nome: "Cupom 15%",
      codigo: "P15",
      tipo: "percentual",
      valor: 15,
      desconto_maximo: 30,
      valor_minimo: 100,
      limite_usos: 50,
      inicio: iso(AGORA_S + 100),
      fim: iso(AGORA_S + 3700),
    }, "criar percentual: entrada canônica limpa");
    ok("validar criar: valor e percentual → cópia canônica limpa (trim, código maiúsculo, datas ISO)");
  }
  {
    const { escrita } = montar();
    const base = { ...ENTRADA_CRIAR_VALOR };
    for (const extra of ["orcamento", "campoExtra"]) {
      const err = await capturar(() => escrita.validar("criar", { ...base, [extra]: 1 }, null));
      conferirErro(err, "ENTRADA_INVALIDA", `criar campo extra ${extra}`, { campo: extra });
    }
    const nulos = [
      ["nome", { ...base, nome: null }],
      ["codigo", { ...base, codigo: null }],
      ["tipo", { ...base, tipo: null }],
      ["valor", { ...base, valor: null }],
      ["valor_minimo", { ...base, valor_minimo: null }],
      ["limite_usos", { ...base, limite_usos: null }],
      ["inicio", { ...base, inicio: null }],
      ["fim", { ...base, fim: null }],
      ["desconto_maximo", { ...ENTRADA_CRIAR_PERCENTUAL, desconto_maximo: null }],
    ];
    for (const [campo, valores] of nulos) {
      const err = await capturar(() => escrita.validar("criar", valores, null));
      conferirErro(err, "ENTRADA_INVALIDA", `criar ${campo} null`, { campo });
    }
    assert.strictEqual(escrita.validar("criar", { ...base, valor_minimo: 0 }, null).valor_minimo, 0, "0 é valor real");
    ok("validar criar: campo extra (whitelist) e null ≠ 0 (null inválido; 0 aceito em valor_minimo)");
  }
  {
    const { escrita } = montar();
    const casos = [
      ["codigo", "ABCDEF"], ["codigo", "AB-1"], ["codigo", ""], ["codigo", "A B"],
      ["nome", "   "], ["nome", "x".repeat(61)],
      ["tipo", "moedas"],
      ["valor", 0], ["valor", -1], ["valor", "10"], ["valor", NaN],
      ["valor_minimo", -1], ["valor_minimo", "0"],
      ["limite_usos", 0], ["limite_usos", 1.5], ["limite_usos", "10"],
    ];
    for (const [campo, valor] of casos) {
      const err = await capturar(() => escrita.validar("criar", { ...ENTRADA_CRIAR_VALOR, [campo]: valor }, null));
      conferirErro(err, "ENTRADA_INVALIDA", `criar ${campo}=${String(valor)}`, { campo });
    }
    for (const valor of [10.5, 101, 0]) {
      const err = await capturar(() => escrita.validar("criar", { ...ENTRADA_CRIAR_PERCENTUAL, valor }, null));
      conferirErro(err, "ENTRADA_INVALIDA", `percentual valor=${valor}`, { campo: "valor" });
    }
    const errTeto = await capturar(() => escrita.validar("criar", { ...ENTRADA_CRIAR_VALOR, desconto_maximo: 5 }, null));
    conferirErro(errTeto, "ENTRADA_INVALIDA", "valor com desconto_maximo", { campo: "desconto_maximo" });
    ok("validar criar: nome/código/tipo/valor/limite_usos fora das regras da doc → ENTRADA_INVALIDA{campo}");
  }
  {
    const { escrita } = montar();
    const casos = [
      ["inicio", iso(AGORA_S), "inicio no agora"],
      ["inicio", iso(AGORA_S - 1), "inicio no passado"],
      ["inicio", "2027-01-15", "inicio sem hora/fuso"],
      ["inicio", "abc", "inicio inválido"],
      ["fim", iso(AGORA_S + 100 + 3599), "fim < início+1h"],
      ["fim", iso(AGORA_S + 100 + 3600 * 24 * 100), "fim > 3 meses"],
      ["fim", "2027-01-15", "fim sem hora/fuso"],
    ];
    for (const [campo, valor, rotulo] of casos) {
      const err = await capturar(() => escrita.validar("criar", { ...ENTRADA_CRIAR_VALOR, [campo]: valor }, null));
      conferirErro(err, "ENTRADA_INVALIDA", `criar ${rotulo}`, { campo });
    }
    const exato = escrita.validar("criar", { ...ENTRADA_CRIAR_VALOR, fim: iso(AGORA_S + 3700) }, null);
    assert.strictEqual(exato.fim, iso(AGORA_S + 3700), "fim == início+1h é aceito");
    const tresMeses = escrita.validar("criar", {
      ...ENTRADA_CRIAR_VALOR,
      fim: iso(AGORA_S + 100 + 90 * 86400),
    }, null);
    assert.strictEqual(tresMeses.fim, iso(AGORA_S + 100 + 90 * 86400), "90 dias (3 meses de calendário) é aceito");
    ok("validar criar: datas em ISO/segundos (início > agora, fim ≥ início+1h, validade ≤ 3 meses)");
  }
  {
    const { escrita } = montar();
    const errMin = await capturar(() => escrita.validar("criar", { ...ENTRADA_CRIAR_VALOR, valor: 10, valor_minimo: 10 }, null));
    conferirErro(errMin, "ENTRADA_INVALIDA", "fixo min == desconto", { campo: "valor_minimo" });
    const errQual = await capturar(() => escrita.validar("criar", {
      ...ENTRADA_CRIAR_PERCENTUAL, valor: 10, valor_minimo: 100, desconto_maximo: 10,
    }, null));
    conferirErro(errQual, "ENTRADA_INVALIDA", "percentual max_price baixo", { campo: "desconto_maximo" });
    const okQual = escrita.validar("criar", {
      ...ENTRADA_CRIAR_PERCENTUAL, valor: 10, valor_minimo: 100, desconto_maximo: 10.01,
    }, null);
    assert.strictEqual(okQual.desconto_maximo, 10.01, "teto logo acima do mínimo é aceito");
    ok("validar criar: regras de valor (min_basket_price > desconto fixo; teto > percentual × mínimo)");
  }

  // ── 2. validar editar / encerrar / excluir ──
  {
    const { escrita } = montar({ voucher: voucherBruto() });
    const atual = await escrita.lerCupom(CONTA, 501);
    assert.strictEqual(atual.status_exibicao, "agendado");
    const limpa = escrita.validar("editar", {
      nome: "  Novo Nome ",
      valor: 12.5,
      valor_minimo: 80,
      limite_usos: 150,
      inicio: iso(AGORA_S + 200),
      fim: iso(AGORA_S + 4000),
    }, atual);
    assert.deepStrictEqual(limpa, {
      nome: "Novo Nome",
      valor: 12.5,
      valor_minimo: 80,
      limite_usos: 150,
      inicio: iso(AGORA_S + 200),
      fim: iso(AGORA_S + 4000),
    });
    ok("validar editar agendado: subconjunto amplo (nome, valor, valor_minimo, limite_usos, inicio, fim)");
  }
  {
    const { escrita } = montar({ voucher: voucherBruto() });
    const atual = await escrita.lerCupom(CONTA, 501);
    for (const [campo, valores] of [
      ["codigo", { codigo: "NOVO" }],
      ["tipo", { tipo: "percentual" }],
      ["campoExtra", { campoExtra: 1 }],
    ]) {
      const err = await capturar(() => escrita.validar("editar", valores, atual));
      conferirErro(err, "ENTRADA_INVALIDA", `editar agendado ${campo}`, { campo });
    }
    const errVazio = await capturar(() => escrita.validar("editar", {}, atual));
    conferirErro(errVazio, "ENTRADA_INVALIDA", "editar vazio", { campo: "valores" });
    ok("validar editar agendado: código/tipo/campo extra e entrada vazia → ENTRADA_INVALIDA{campo}");
  }
  {
    const { escrita } = montar({ voucher: voucherBruto() });
    const atual = await escrita.lerCupom(CONTA, 501);
    for (const [campo, valores] of [
      ["inicio", { inicio: iso(AGORA_S - 1) }],
      ["fim", { fim: iso(AGORA_S + 100 + 3599) }],
      ["fim", { fim: iso(AGORA_S + 100 + 3600 * 24 * 100) }],
      ["inicio", { inicio: "abc" }],
    ]) {
      const err = await capturar(() => escrita.validar("editar", valores, atual));
      conferirErro(err, "ENTRADA_INVALIDA", `editar agendado data ${campo}`, { campo });
    }
    const errIni = await capturar(() => escrita.validar("editar", { inicio: iso(AGORA_S + 200) }, atual));
    conferirErro(errIni, "ENTRADA_INVALIDA", "editar inicio perto do fim", { campo: "fim" });
    ok("validar editar agendado: datas (início no futuro; fim ≥ início+1h; ≤ 3 meses)");
  }
  {
    const { escrita } = montar({
      voucher: voucherBruto({ reward_type: 2, discount_amount: 0, percentage: 10, max_price: 20, min_basket_price: 100 }),
    });
    const atual = await escrita.lerCupom(CONTA, 501);
    assert.strictEqual(atual.tipo, "percentual");
    const limpa = escrita.validar("editar", { valor: 20, desconto_maximo: 50 }, atual);
    assert.deepStrictEqual(limpa, { valor: 20, desconto_maximo: 50 });
    const errVal = await capturar(() => escrita.validar("editar", { valor: 20 }, atual));
    conferirErro(errVal, "ENTRADA_INVALIDA", "editar percentual valor sem teto suficiente", { campo: "valor" });
    const errTeto = await capturar(() => escrita.validar("editar", { desconto_maximo: 10 }, atual));
    conferirErro(errTeto, "ENTRADA_INVALIDA", "editar percentual teto baixo", { campo: "desconto_maximo" });
    const errTetoNull = await capturar(() => escrita.validar("editar", { desconto_maximo: null }, atual));
    conferirErro(errTetoNull, "ENTRADA_INVALIDA", "editar percentual teto null", { campo: "desconto_maximo" });
    ok("validar editar agendado percentual: valor/teto coerentes (teto > percentual × mínimo; null inválido)");
  }
  {
    const { escrita } = montar({ voucher: voucherAtivo({ usage_quantity: 100 }) });
    const atual = await escrita.lerCupom(CONTA, 501);
    assert.strictEqual(atual.status_exibicao, "ativo");
    const limpa = escrita.validar("editar", {
      nome: "Ativo Novo", limite_usos: 200, fim: iso(AGORA_S + 5000),
    }, atual);
    assert.deepStrictEqual(limpa, { nome: "Ativo Novo", limite_usos: 200, fim: iso(AGORA_S + 5000) });
    for (const limite_usos of [50, 99]) {
      const err = await capturar(() => escrita.validar("editar", { limite_usos }, atual));
      conferirErro(err, "ENTRADA_INVALIDA", `ativo limite_usos=${limite_usos}`, { campo: "limite_usos" });
    }
    assert.deepStrictEqual(
      escrita.validar("editar", { limite_usos: 100 }, atual),
      { limite_usos: 100 },
      "ativo: igual não reduz, é aceito"
    );
    for (const [fim, rotulo] of [
      [iso(AGORA_S + 8000), "fim maior"],
      [iso(AGORA_S + 7201), "fim +1s"],
      [iso(AGORA_S - 1), "fim passado"],
    ]) {
      const err = await capturar(() => escrita.validar("editar", { fim }, atual));
      conferirErro(err, "ENTRADA_INVALIDA", `ativo ${rotulo}`, { campo: "fim" });
    }
    assert.deepStrictEqual(
      escrita.validar("editar", { fim: iso(AGORA_S + 7200) }, atual),
      { fim: iso(AGORA_S + 7200) },
      "ativo: igual não estende, é aceito"
    );
    for (const [campo, valores] of [
      ["codigo", { codigo: "NOVO" }],
      ["valor", { valor: 5 }],
      ["desconto_maximo", { desconto_maximo: null }],
      ["valor_minimo", { valor_minimo: 0 }],
      ["inicio", { inicio: iso(AGORA_S + 5000) }],
    ]) {
      const err = await capturar(() => escrita.validar("editar", valores, atual));
      conferirErro(err, "ENTRADA_INVALIDA", `ativo campo ${campo}`, { campo });
    }
    ok("validar editar ativo: só nome/limite_usos(não diminuir)/fim(não estender no futuro); demais campos recusados");
  }
  {
    const { escrita } = montar({ voucher: voucherAtivo({ start_time: AGORA_S - 1800, end_time: AGORA_S + 7200 }) });
    const atual = await escrita.lerCupom(CONTA, 501);
    const err = await capturar(() => escrita.validar("editar", { fim: iso(AGORA_S + 600) }, atual));
    conferirErro(err, "ENTRADA_INVALIDA", "ativo fim < início+1h", { campo: "fim" });
    ok("validar editar ativo: fim encurtado ainda precisa respeitar início+1h");
  }
  {
    const { escrita } = montar({ voucher: voucherAtivo() });
    const ativo = await escrita.lerCupom(CONTA, 501);
    assert.deepStrictEqual(escrita.validar("encerrar", {}, ativo), {});
    const errEncerrar = await capturar(() => escrita.validar("encerrar", { nome: "x" }, ativo));
    conferirErro(errEncerrar, "ENTRADA_INVALIDA", "encerrar com campo", { campo: "nome" });
    const errExcluir = await capturar(() => escrita.validar("excluir", {}, ativo));
    conferirErro(errExcluir, "ACAO_INVALIDA", "excluir ativo");

    const { escrita: s2 } = montar({ voucher: voucherBruto() });
    const agendado = await s2.lerCupom(CONTA, 501);
    assert.deepStrictEqual(s2.validar("excluir", {}, agendado), {});
    const errEncerrarAgendado = await capturar(() => s2.validar("encerrar", {}, agendado));
    conferirErro(errEncerrarAgendado, "ACAO_INVALIDA", "encerrar agendado");
    for (const acao of ["criar2", "pausar", "", null]) {
      const err = await capturar(() => s2.validar(acao, {}, agendado));
      conferirErro(err, "ACAO_INVALIDA", `acao inválida ${String(acao)}`);
    }
    const errEncerrado = await capturar(() => s2.validar("editar", { nome: "x" }, { ...agendado, status_exibicao: "encerrado" }));
    conferirErro(errEncerrado, "ACAO_INVALIDA", "editar encerrado");
    const errAdmin = await capturar(() => s2.validar("editar", { nome: "x" }, { ...agendado, criado_pela_plataforma: true }));
    conferirErro(errAdmin, "ACAO_INVALIDA", "editar criado pela plataforma");
    ok("validar encerrar/excluir: só ativo/agendado, {} sem campos, ação desconhecida e plataforma → ACAO_INVALIDA");
  }

  // ── 3. executar criar ──
  {
    const { escrita, registro } = montar({
      voucherId: 777,
      voucher: {
        voucher_name: "Cupom Loja 10",
        voucher_code: "LOJA1",
        discount_amount: 10.5,
        min_basket_price: 50,
        usage_quantity: 100,
      },
    });
    const r = await escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null);
    assert.deepStrictEqual(r.avisos, []);
    assert.strictEqual(r.cupomId, "777");
    assert.strictEqual(r.cupom.id, "777");
    assert.strictEqual(r.cupom.nome, "Cupom Loja 10");
    const posts = postsDe(registro);
    assert.strictEqual(posts.length, 1, "uma única escrita");
    assert.deepStrictEqual(posts[0].requisicao, {
      method: "POST",
      path: "/api/v2/voucher/add_voucher",
      params: {
        voucher_name: "Cupom Loja 10",
        voucher_code: "LOJA1",
        start_time: AGORA_S + 100,
        end_time: AGORA_S + 3700,
        voucher_type: 1,
        reward_type: 1,
        usage_quantity: 100,
        min_basket_price: 50,
        discount_amount: 10.5,
      },
    }, "params exatos do add_voucher (fixo)");
    assert.ok(!("max_price" in posts[0].requisicao.params), "fixo não envia max_price");
    assert.strictEqual(registro.client.length, 2, "POST add + GET detalhe (releitura)");
    assert.strictEqual(registro.client[1].requisicao.path, PATHS_LEITURA.detalhe);
    assert.strictEqual(posts[0].config.timeoutMs, 15000, "timeout de escrita >= 15000");
    assert.deepStrictEqual(Object.keys(posts[0].credencial).sort(), ["accessToken", "shopId"]);
    assert.strictEqual(posts[0].credencial.shopId, SHOP_ID);
    assert.strictEqual(posts[0].credencial.accessToken, ACCESS_TOKEN);
    ok("executar criar (valor): params exatos do add_voucher + releitura e cupom montado");
  }
  {
    const { escrita, registro } = montar({ voucherId: 888 });
    const r = await escrita.executar(CONTA, "criar", ENTRADA_CRIAR_PERCENTUAL, null);
    assert.strictEqual(r.cupomId, "888");
    const posts = postsDe(registro);
    assert.strictEqual(posts.length, 1);
    assert.deepStrictEqual(posts[0].requisicao.params, {
      voucher_name: "Cupom 15%",
      voucher_code: "P15",
      start_time: AGORA_S + 100,
      end_time: AGORA_S + 3700,
      voucher_type: 1,
      reward_type: 2,
      usage_quantity: 50,
      min_basket_price: 100,
      percentage: 15,
      max_price: 30,
    }, "params exatos do add_voucher (percentual)");
    assert.ok(!("discount_amount" in posts[0].requisicao.params), "percentual não envia discount_amount");
    ok("executar criar (percentual): params exatos do add_voucher (percentage/max_price, sem discount_amount)");
  }
  {
    const { escrita, registro } = montar();
    const err = await capturar(() => escrita.executar(CONTA, "criar", { ...ENTRADA_CRIAR_VALOR, campoExtra: 1 }, null));
    conferirErro(err, "ENTRADA_INVALIDA", "executar criar campo extra", { campo: "campoExtra" });
    assert.strictEqual(registro.db.length, 0, "sem banco");
    assert.strictEqual(registro.client.length, 0, "sem Shopee");
    assert.strictEqual(registro.decifrar, 0, "sem decifrar");
    ok("executar criar: entrada inválida → ENTRADA_INVALIDA antes de banco/Shopee");
  }
  {
    const { escrita, registro } = montar({
      call: async (config, credencial, requisicao) => {
        if (requisicao.method === "POST") return { response: {}, shopeeRequestId: "rq", aviso: null };
        throw new Error("não deveria reler sem id");
      },
    });
    const err = await capturar(() => escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null));
    conferirErro(err, "ESCRITA_INCERTA", "criar sem voucher_id");
    assert.strictEqual(registro.client.length, 1, "só o POST");
    ok("executar criar: 2xx sem voucher_id → ESCRITA_INCERTA sem releitura");
  }

  // ── 4. executar editar / encerrar / excluir ──
  {
    const { escrita, registro } = montar({
      voucher: voucherBruto({ discount_amount: 10, min_basket_price: 50, usage_quantity: 100 }),
    });
    const r = await escrita.executar(CONTA, "editar", {
      nome: "Novo Nome",
      valor: 12.5,
      valor_minimo: 80,
      limite_usos: 150,
      inicio: iso(AGORA_S + 200),
      fim: iso(AGORA_S + 4000),
    }, 501);
    assert.strictEqual(r.cupomId, "501");
    assert.strictEqual(r.cupom.id, "501");
    const posts = postsDe(registro);
    assert.strictEqual(posts.length, 1);
    assert.deepStrictEqual(posts[0].requisicao, {
      method: "POST",
      path: "/api/v2/voucher/update_voucher",
      params: {
        voucher_id: 501,
        voucher_name: "Novo Nome",
        discount_amount: 12.5,
        min_basket_price: 80,
        usage_quantity: 150,
        start_time: AGORA_S + 200,
        end_time: AGORA_S + 4000,
      },
    }, "params exatos do update_voucher (agendado, fixo)");
    assert.strictEqual(registro.client.length, 3, "GET pré + POST + GET pós");
    ok("executar editar agendado (valor): params exatos do update_voucher + pré/pós-leitura");
  }
  {
    const { escrita, registro } = montar({
      voucher: voucherBruto({ reward_type: 2, discount_amount: 0, percentage: 10, max_price: 20, min_basket_price: 100 }),
    });
    const r = await escrita.executar(CONTA, "editar", { valor: 20, desconto_maximo: 50 }, 502);
    assert.strictEqual(r.cupomId, "502");
    const posts = postsDe(registro);
    assert.strictEqual(posts.length, 1);
    assert.deepStrictEqual(posts[0].requisicao, {
      method: "POST",
      path: "/api/v2/voucher/update_voucher",
      params: { voucher_id: 502, percentage: 20, max_price: 50 },
    }, "params exatos do update_voucher (agendado, percentual)");
    ok("executar editar agendado (percentual): update_voucher com percentage/max_price");
  }
  {
    const { escrita, registro } = montar({ voucher: voucherAtivo({ usage_quantity: 100 }) });
    const r = await escrita.executar(CONTA, "editar", {
      nome: "Ativo Novo", limite_usos: 200, fim: iso(AGORA_S + 5000),
    }, 503);
    assert.strictEqual(r.cupomId, "503");
    const posts = postsDe(registro);
    assert.strictEqual(posts.length, 1);
    assert.deepStrictEqual(posts[0].requisicao, {
      method: "POST",
      path: "/api/v2/voucher/update_voucher",
      params: { voucher_id: 503, voucher_name: "Ativo Novo", usage_quantity: 200, end_time: AGORA_S + 5000 },
    }, "params exatos do update_voucher (ativo)");
    ok("executar editar ativo: update_voucher só com nome/usage_quantity/end_time");
  }
  {
    const { escrita, registro } = montar({ voucher: voucherAtivo() });
    const r = await escrita.executar(CONTA, "encerrar", {}, 501);
    assert.strictEqual(r.cupomId, "501");
    assert.strictEqual(r.cupom.id, "501");
    assert.deepStrictEqual(r.avisos, []);
    const posts = postsDe(registro);
    assert.strictEqual(posts.length, 1);
    assert.deepStrictEqual(posts[0].requisicao, {
      method: "POST",
      path: "/api/v2/voucher/end_voucher",
      params: { voucher_id: 501 },
    }, "params exatos do end_voucher");
    assert.strictEqual(registro.client.length, 3, "GET pré + POST + GET pós");
    ok("executar encerrar (ativo): POST end_voucher {voucher_id} exato");
  }
  {
    const { escrita, registro } = montar({ voucher: voucherBruto() });
    const err = await capturar(() => escrita.executar(CONTA, "encerrar", {}, 501));
    conferirErro(err, "ACAO_INVALIDA", "encerrar agendado");
    assert.strictEqual(postsDe(registro).length, 0, "0 POST");
    assert.strictEqual(registro.client.length, 1, "só GET pré");
    ok("executar encerrar: cupom agendado → ACAO_INVALIDA sem POST");
  }
  {
    const { escrita, registro } = montar({
      call: async (config, credencial, requisicao, reg) => {
        if (requisicao.method === "POST") {
          return { response: { voucher_id: 501 }, shopeeRequestId: "rq-del", aviso: null };
        }
        if (requisicao.method === "GET" && requisicao.path === PATHS_LEITURA.detalhe) {
          const detalhes = reg.client.filter((c) => c.requisicao.path === PATHS_LEITURA.detalhe).length;
          if (detalhes === 1) {
            return {
              response: voucherBruto({ voucher_id: requisicao.params.voucher_id }),
              shopeeRequestId: "rq-det",
              aviso: null,
            };
          }
          throw erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "voucher.voucher_not_exist", shopeeMessage: "not found" });
        }
        throw new Error(`chamada inesperada ${requisicao.path}`);
      },
    });
    const r = await escrita.executar(CONTA, "excluir", {}, 501);
    assert.deepStrictEqual(r, { cupomId: "501", cupom: null, avisos: [] });
    const posts = postsDe(registro);
    assert.strictEqual(posts.length, 1);
    assert.deepStrictEqual(posts[0].requisicao, {
      method: "POST",
      path: "/api/v2/voucher/delete_voucher",
      params: { voucher_id: 501 },
    }, "params exatos do delete_voucher");
    assert.strictEqual(registro.client.length, 3, "GET pré + POST + GET pós (404 esperado)");
    ok("executar excluir (agendado): POST delete_voucher {voucher_id} exato; releitura 404 → cupom null sem aviso");
  }
  {
    const { escrita, registro } = montar({ voucher: voucherAtivo() });
    const err = await capturar(() => escrita.executar(CONTA, "excluir", {}, 501));
    conferirErro(err, "ACAO_INVALIDA", "excluir ativo");
    assert.strictEqual(postsDe(registro).length, 0, "0 POST");
    ok("executar excluir: cupom ativo → ACAO_INVALIDA sem POST");
  }
  {
    const { escrita, registro } = montar({ voucher: voucherBruto() });
    const err = await capturar(() => escrita.executar(CONTA, "editar", { codigo: "NOVO" }, 501));
    conferirErro(err, "ENTRADA_INVALIDA", "executar editar codigo", { campo: "codigo" });
    assert.strictEqual(postsDe(registro).length, 0, "0 POST");
    ok("executar editar: campo fora da lista → ENTRADA_INVALIDA antes do POST");
  }
  {
    const { escrita, registro } = montar({
      call: async (config, credencial, requisicao) => {
        if (requisicao.method === "POST") {
          return { response: { voucher_id: 777 }, shopeeRequestId: "rq", aviso: null };
        }
        throw erroBusiness({ code: "SHOPEE_API_TIMEOUT" });
      },
    });
    const r = await escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null);
    assert.strictEqual(r.cupomId, "777");
    assert.strictEqual(r.cupom, null);
    assert.deepStrictEqual(r.avisos, ["Cupom criado na Shopee, mas não foi possível reler o detalhe."]);
    assert.strictEqual(registro.client.length, 2, "POST + GET de releitura que falhou");
    ok("executar: falha na releitura pós-OK → cupom null + aviso (não é erro)");
  }
  {
    const { escrita, registro } = montar();
    const err = await capturar(() => escrita.executar(CONTA, "pausar", {}, 501));
    conferirErro(err, "ACAO_INVALIDA", "executar ação inválida");
    assert.strictEqual(registro.db.length, 0);
    assert.strictEqual(registro.client.length, 0);
    ok("executar: ação fora de criar/editar/encerrar/excluir → ACAO_INVALIDA sem banco/Shopee");
  }

  // ── 5. credencial e loja (reaproveitadas do serviço de leitura) ──
  {
    const { escrita, registro } = montar({ grant: grantPadrao({ shop_id: SHOP_ID + 1 }) });
    const err = await capturar(() => escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null));
    conferirErro(err, "SHOPEE_LOJA_DIVERGENTE", "criar loja divergente");
    assert.strictEqual(registro.decifrar, 0, "loja divergente: sem decifrar");
    assert.strictEqual(registro.client.length, 0, "loja divergente: 0 chamada/0 POST");

    const { escrita: s2, registro: r2 } = montar({ grant: grantPadrao({ shop_id: SHOP_ID + 1 }) });
    const err2 = await capturar(() => s2.executar(CONTA, "editar", { nome: "x" }, 501));
    conferirErro(err2, "SHOPEE_LOJA_DIVERGENTE", "editar loja divergente");
    assert.strictEqual(r2.decifrar, 0, "editar loja divergente: sem decifrar");
    assert.strictEqual(r2.client.length, 0, "editar loja divergente: 0 chamada/0 POST");

    const { escrita: s3, registro: r3 } = montar({ grant: grantPadrao({ access_token_expires_at: new Date(AGORA - 1) }) });
    const err3 = await capturar(() => s3.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null));
    conferirErro(err3, "SHOPEE_TOKEN_EXPIRADO", "criar grant expirado");
    assert.strictEqual(r3.decifrar, 0, "grant expirado: sem decifrar");
    assert.strictEqual(postsDe(r3).length, 0, "grant expirado: 0 POST");

    const { escrita: s4, registro: r4 } = montar();
    const err4 = await capturar(() => s4.executar({ ...CONTA, externalAccountId: null }, "criar", ENTRADA_CRIAR_VALOR, null));
    conferirErro(err4, "SHOPEE_LOJA_DIVERGENTE", "externalAccountId nulo");
    assert.strictEqual(r4.decifrar, 0);
    assert.strictEqual(r4.client.length, 0);

    for (const [rotulo, over, code] of [
      ["sem grant", { grant: null }, "SHOPEE_SEM_GRANT"],
      ["grant inativo", { grant: grantPadrao({ status: "revoked" }) }, "SHOPEE_GRANT_INATIVO"],
      ["token ilegível", { grant: grantPadrao({ access_token_enc: "lixo" }) }, "SHOPEE_TOKEN_ILEGIVEL"],
      ["não configurado", { readLive: () => ({ configured: false, faltando: ["X"] }) }, "SHOPEE_NAO_CONFIGURADO"],
    ]) {
      const { escrita: s, registro: reg } = montar(over);
      const errX = await capturar(() => s.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null));
      conferirErro(errX, code, `criar ${rotulo}`);
      assert.strictEqual(postsDe(reg).length, 0, `${rotulo}: 0 POST`);
    }
    const { escrita: s5, registro: r5 } = montar();
    const err5 = await capturar(() => s5.executar({ ...CONTA, marketplace: "meli" }, "criar", ENTRADA_CRIAR_VALOR, null));
    conferirErro(err5, "MARKETPLACE_INCORRETO", "conta meli");
    assert.strictEqual(r5.client.length, 0);
    ok("credencial/loja reutilizadas: divergente/expirado/sem grant/inativo/ilegível/não configurado → 0 POST; divergente sem decifrar");
  }

  // ── 6. erros da escrita ──
  {
    const { escrita, registro } = montar({
      call: async (config, credencial, requisicao) => {
        if (requisicao.method === "POST") {
          throw erroBusiness({ code: "SHOPEE_API_GATEWAY", gatewayCode: "PATH_NOT_ALLOWED", diagnostico: "PATH_FORA_DA_ALLOWLIST" });
        }
        throw new Error("não deveria haver GET");
      },
    });
    const err = await capturar(() => escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null));
    conferirErro(err, "SHOPEE_VOUCHER_NAO_LIBERADO", "PATH_NOT_ALLOWED", {
      dica: "O gateway de IP fixo ainda não libera o módulo voucher.",
    });
    assert.strictEqual(postsDe(registro).length, 1, "1 POST");
    assert.strictEqual(registro.client.length, 1, "sem retry/releitura");
    ok("erro PATH_NOT_ALLOWED → SHOPEE_VOUCHER_NAO_LIBERADO (1 chamada, sem retry)");
  }
  {
    const { escrita, registro } = montar({
      call: async (config, credencial, requisicao) => {
        if (requisicao.method === "POST") throw erroBusiness({ code: "SHOPEE_API_TIMEOUT" });
        throw new Error("não deveria reler");
      },
    });
    const err = await capturar(() => escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null));
    conferirErro(err, "ESCRITA_INCERTA", "timeout no POST");
    assert.strictEqual(postsDe(registro).length, 1, "timeout: 1 única chamada");
    assert.strictEqual(registro.client.length, 1, "timeout: sem releitura");
    ok("timeout no POST → ESCRITA_INCERTA 504 com exatamente 1 chamada (sem retry)");
  }
  {
    const { escrita, registro } = montar({
      voucher: voucherAtivo(),
      call: async (config, credencial, requisicao) => {
        if (requisicao.method === "POST") throw erroBusiness({ code: "SHOPEE_API_TIMEOUT" });
        return { response: voucherAtivo({ voucher_id: requisicao.params.voucher_id }), shopeeRequestId: "rq", aviso: null };
      },
    });
    const err = await capturar(() => escrita.executar(CONTA, "encerrar", {}, 501));
    conferirErro(err, "ESCRITA_INCERTA", "timeout no end_voucher");
    assert.strictEqual(postsDe(registro).length, 1, "1 POST");
    assert.strictEqual(registro.client.length, 2, "GET pré + POST timeout (sem releitura)");
    ok("timeout no end_voucher → ESCRITA_INCERTA com 1 POST (pré-leitura + 1 escrita)");
  }
  {
    for (const [rotulo, errShopee] of [
      ["5xx", erroBusiness({ code: "SHOPEE_API_UPSTREAM_5XX" })],
      ["rede", erroBusiness({ code: "SHOPEE_API_GATEWAY", gatewayCode: "SHOPEE_GATEWAY_ERRO_REDE" })],
      ["gateway timeout", erroBusiness({ code: "SHOPEE_API_GATEWAY", gatewayCode: "UPSTREAM_TIMEOUT" })],
      ["redirect", erroBusiness({ code: "SHOPEE_API_REDIRECT_BLOQUEADO" })],
      ["resposta inválida", erroBusiness({ code: "SHOPEE_API_RESPOSTA_INVALIDA" })],
    ]) {
      const { escrita, registro } = montar({
        call: async (config, credencial, requisicao) => {
          if (requisicao.method === "POST") throw errShopee;
          throw new Error("não deveria reler");
        },
      });
      const err = await capturar(() => escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null));
      conferirErro(err, "ESCRITA_INCERTA", `criar ${rotulo}`);
      assert.strictEqual(registro.client.length, 1, `${rotulo}: 1 chamada`);
    }
    ok("5xx/rede/timeout do gateway/redirect/resposta inválida após POST → ESCRITA_INCERTA (1 chamada)");
  }
  {
    const { escrita, registro } = montar({
      call: async (config, credencial, requisicao) => {
        if (requisicao.method === "POST") {
          throw erroBusiness({
            code: "SHOPEE_API_RECUSOU",
            shopeeError: "voucher.voucher_code_duplicate_error",
            shopeeMessage: `${MARCADOR} ${ACCESS_TOKEN}`,
            upstreamStatus: 400,
          });
        }
        throw new Error("não deveria reler");
      },
    });
    const err = await capturar(() => escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null));
    conferirErro(err, "SHOPEE_RECUSOU", "negócio duplicado", {
      dica: "Já existe um cupom com este código na loja.",
    });
    const json = JSON.stringify(err);
    assert.ok(!json.includes(MARCADOR), "shopeeMessage cru não vaza");
    assert.ok(!json.includes(ACCESS_TOKEN), "token não vaza");
    assert.strictEqual(postsDe(registro).length, 1, "1 POST");
    ok("erro de negócio → SHOPEE_RECUSOU 422 com dica traduzida, sem texto cru/token");
  }
  {
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "voucher.voucher_end_time_reduce_error" })),
      "SHOPEE_RECUSOU", "matriz end_time_reduce", { dica: "Cupom ativo: o fim só pode ser encurtado." }
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "voucher.voucher_quantity_reduce_error" })),
      "SHOPEE_RECUSOU", "matriz quantity_reduce", { dica: "Cupom ativo: a quantidade de usos só pode aumentar." }
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "voucher.end_voucher_status_error" })),
      "SHOPEE_RECUSOU", "matriz end status", { dica: "Só é possível encerrar um cupom ativo." }
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "voucher.delete_voucher_error" })),
      "SHOPEE_RECUSOU", "matriz delete", { dica: "Só é possível excluir um cupom agendado." }
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "voucher.operate_voucher_permission_error" })),
      "SHOPEE_RECUSOU", "matriz admin", { dica: "Este cupom foi criado pela Shopee e não pode ser alterado pela integração." }
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "voucher.voucher_coin_error" })),
      "SHOPEE_RECUSOU", "matriz coins", { dica: "A Shopee não permite criar cupom de moedas por esta API." }
    );
    const desconhecido = traduzirErroEscrita(erroBusiness({
      code: "SHOPEE_API_RECUSOU", shopeeError: "voucher.desconhecido_xyz", shopeeMessage: MARCADOR,
    }));
    conferirErro(desconhecido, "SHOPEE_RECUSOU", "matriz desconhecido", {
      dica: "A Shopee recusou a operação; confira os dados e o estado do cupom.",
    });
    assert.ok(!JSON.stringify(desconhecido).includes(MARCADOR), "matriz desconhecido: sem texto cru");
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_api_permission", diagnostico: "SEM_PERMISSAO" })),
      "SHOPEE_SEM_PERMISSAO_VOUCHER", "matriz permissão"
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_auth", diagnostico: "TOKEN_RECUSADO" })),
      "SHOPEE_TOKEN_EXPIRADO", "matriz token recusado"
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_GATEWAY", gatewayCode: "AUTH_INVALID" })),
      "MARKETPLACE_INDISPONIVEL", "matriz AUTH_INVALID"
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_NAO_CONFIGURADO" })),
      "SHOPEE_NAO_CONFIGURADO", "matriz não configurado"
    );
    conferirErro(
      traduzirErroEscrita(erroBusiness({ code: "SHOPEE_API_PARAMETRO_INVALIDO" })),
      "MARKETPLACE_INDISPONIVEL", "matriz parâmetro inválido"
    );
    conferirErro(traduzirErroEscrita(new Error("boom")), "MARKETPLACE_INDISPONIVEL", "matriz erro comum");
    conferirErro(traduzirErroEscrita(null), "MARKETPLACE_INDISPONIVEL", "matriz null");
    ok("traduzirErroEscrita: matriz completa de negócio/permissão/token/infra sem texto cru");
  }

  // ── 7. lerCupom / existeIgual ──
  {
    const { escrita, registro } = montar({ voucher: voucherBruto({ voucher_id: 501 }) });
    const cupom = await escrita.lerCupom(CONTA, "501");
    assert.strictEqual(cupom.id, "501");
    assert.strictEqual(cupom.marketplace, "shopee");
    assert.strictEqual(registro.client.length, 1);
    assert.deepStrictEqual(registro.client[0].requisicao, {
      method: "GET", path: PATHS_LEITURA.detalhe, params: { voucher_id: 501 },
    });
    ok("lerCupom = leitura.detalhe(conta, id).cupom (cupom montado)");
  }
  {
    const { escrita, registro } = montar();
    const err = await capturar(() => escrita.lerCupom(CONTA, "abc"));
    conferirErro(err, "PARAMETRO_INVALIDO", "lerCupom id inválido", { campo: "cupomId" });
    assert.strictEqual(registro.db.length, 0, "id inválido: sem banco");
    assert.strictEqual(registro.client.length, 0, "id inválido: sem Shopee");
    ok("lerCupom: id inválido → PARAMETRO_INVALIDO antes de banco/Shopee");
  }
  {
    const { escrita, registro } = montar({
      lista: [
        voucherBruto({ voucher_id: 1, voucher_code: "loja1" }),
        voucherBruto({ voucher_id: 2, voucher_code: "OUTRO" }),
        voucherBruto({ voucher_id: 3, voucher_code: null }),
      ],
    });
    assert.strictEqual(await escrita.existeIgual(CONTA, { codigo: "LOJA1" }), true, "mesmo código case-insensitive");
    assert.strictEqual(await escrita.existeIgual(CONTA, { codigo: "loja1" }), true, "mesmo código minúsculo");
    assert.strictEqual(await escrita.existeIgual(CONTA, { codigo: "NOVO" }), false, "código novo");
    assert.strictEqual(await escrita.existeIgual(CONTA, { codigo: null }), false, "sem código → false");
    const listagens = registro.client.filter((c) => c.requisicao.path === PATHS_LEITURA.listar);
    assert.strictEqual(listagens.length, 3, "3 listagens (a chamada sem código não lista)");
    assert.ok(registro.client.every((c) => c.requisicao.method === "GET"), "existeIgual só lê");
    ok("existeIgual: algum voucher ao vivo com mesmo código (case-insensitive), sem escrita");
  }

  // ── 8. anti-vazamento e paths ──
  {
    const { escrita, registro } = montar({
      voucherId: 777,
      voucher: voucherBruto({ voucher_id: 777 }),
    });
    const r = await escrita.executar(CONTA, "criar", ENTRADA_CRIAR_VALOR, null);
    const json = JSON.stringify(r);
    assert.ok(!json.includes(ACCESS_TOKEN), "retorno sem access_token");
    assert.ok(!json.includes("accessToken"), "retorno sem propriedade accessToken");
    const posts = postsDe(registro);
    assert.ok(posts.every((c) => Object.values(PATHS_ESCRITA).includes(c.requisicao.path)), "só paths de escrita");
    assert.ok(registro.client.every((c) => c.requisicao.method === "GET" || c.requisicao.method === "POST"), "só GET/POST");
    ok("retornos não contêm token; escritas só nos 4 paths POST de PATHS_ESCRITA");
  }

  console.log("✓ cuponsShopeeEscrita");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
