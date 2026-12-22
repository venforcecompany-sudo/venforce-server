// Cupons Shopee service — tudo injetado (db, client, readLive, validarConta,
// ensureSchema falsos; decifrar REAL; now fixo). Tokens e chaves são FALSOS.
// Rodar: cd server && node tests/cuponsShopeeService.test.js
const assert = require("assert");
const crypto = require("crypto");
const { cifrar, decifrar } = require("../services/shopee/shopeeTokenCrypto");
const modelo = require("../services/cupons/cuponsModelo");
const {
  createCuponsShopeeService,
  cuponsShopeeService,
  traduzirErroShopee,
  PATHS,
} = require("../services/cupons/cuponsShopeeService");

const CHAVE_FALSA = crypto.createHash("sha256").update("cifra-falsa-cupons-shopee").digest();
const AGORA = 1_800_000_000_000;
const AGORA_S = 1_800_000_000;
const CONTA_ID = 48;
const SHOP_ID = 555;
const ACCESS_TOKEN = "ACCESS-TOKEN-FALSO-shopee-cupons-1234567890";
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

function configLive(extra = {}) {
  const cfg = {
    configured: true,
    app: "marketing",
    ambiente: "live",
    partnerId: 123,
    transport: "gateway",
    timeoutMs: 10000,
    faltando: [],
    ...extra,
  };
  Object.defineProperty(cfg, "partnerKey", { value: "partner-key-falsa", enumerable: false });
  Object.defineProperty(cfg, "chaveCifra", { value: CHAVE_FALSA, enumerable: false });
  return cfg;
}

function montarServico(over = {}) {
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
      if (over.call) return over.call(config, credencial, requisicao, registro.client.length);
      return { response: { voucher_list: [], more: false }, shopeeRequestId: "rq-ok", aviso: null };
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
  const service = createCuponsShopeeService({
    db,
    client,
    readLive,
    validarConta,
    ensureSchema,
    decifrar: decifrarEspiao,
    now: over.now || (() => AGORA),
  });
  return { service, registro, db };
}

async function capturar(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
}

function conferirErroCupons(err, code, rotulo) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.strictEqual(err.name, "CuponsError", `${rotulo}: name`);
  assert.ok(err instanceof modelo.CuponsError, `${rotulo}: classe`);
  const [status, mensagem] = modelo.ERROS[code];
  assert.strictEqual(err.code, code, `${rotulo}: code`);
  assert.strictEqual(err.status, status, `${rotulo}: status`);
  assert.strictEqual(err.message, mensagem, `${rotulo}: mensagem padrão`);
  const json = JSON.parse(JSON.stringify(err));
  assert.strictEqual(json.ok, false, `${rotulo}: toJSON.ok`);
  assert.strictEqual(json.code, code, `${rotulo}: toJSON.code`);
  assert.strictEqual(json.erro, mensagem, `${rotulo}: toJSON.erro`);
  return err;
}

function erroBusiness(extra = {}) {
  return Object.assign(new Error("falha simulada"), { name: "ShopeeBusinessError", ...extra });
}

const ok = (rotulo) => console.log(`  ✓ ${rotulo}`);

(async () => {
  // ── 0. exportações ──
  {
    assert.strictEqual(typeof createCuponsShopeeService, "function");
    assert.strictEqual(typeof traduzirErroShopee, "function");
    assert.ok(cuponsShopeeService && typeof cuponsShopeeService === "object");
    for (const nome of ["status", "listar", "detalhe"]) {
      assert.strictEqual(typeof cuponsShopeeService[nome], "function", `instância padrão: ${nome}`);
    }
    assert.strictEqual(PATHS.listar, "/api/v2/voucher/get_voucher_list");
    assert.strictEqual(PATHS.detalhe, "/api/v2/voucher/get_voucher");
    ok("exporta fábrica, instância padrão preguiçosa, traduzirErroShopee e PATHS");
  }

  // ── 1. caso feliz: listar 2 páginas + mapeamento completo ──
  {
    const voucherAgendado = {
      voucher_id: 101,
      voucher_name: "Cupom Loja R$10",
      voucher_code: "LOJA10",
      voucher_type: 1,
      reward_type: 1,
      discount_amount: 10.5,
      percentage: 0,
      usage_quantity: 100,
      current_usage: 3,
      start_time: 1800000100,
      end_time: 1800003600,
      is_admin: false,
      min_basket_price: 999,
      max_price: 888,
      item_id_list: [1, 2, 3],
    };
    const voucherOngoing = {
      voucher_id: 202,
      voucher_name: "Cupom Produtos 15%",
      voucher_code: "PROD15",
      voucher_type: 2,
      reward_type: 2,
      discount_amount: 0,
      percentage: 15,
      usage_quantity: 500,
      current_usage: 12,
      start_time: 1799996400,
      end_time: 1800003600,
      is_admin: false,
    };
    const voucherExpiradoAdmin = {
      voucher_id: 303,
      voucher_name: "Cupom Shopee",
      voucher_code: "SHOPEE",
      voucher_type: 1,
      reward_type: 1,
      discount_amount: 5,
      usage_quantity: 50,
      current_usage: 50,
      start_time: 1799900000,
      end_time: 1799999999,
      is_admin: true,
    };
    const voucherMoedas = {
      voucher_id: 404,
      voucher_name: "Cupom Moedas",
      voucher_code: null,
      voucher_type: 1,
      reward_type: 3,
      percentage: 20,
      usage_quantity: 10,
      current_usage: 0,
      start_time: 1799996400,
      end_time: 1800003600,
      is_admin: false,
    };
    const voucherMinimo = {
      voucher_id: 505,
      voucher_name: "Cupom mínimo",
      voucher_type: 99,
      reward_type: 3,
      start_time: null,
      end_time: null,
    };

    const esperadoAgendado = {
      marketplace: "shopee",
      id: "101",
      nome: "Cupom Loja R$10",
      codigo: "LOJA10",
      publico: null,
      escopo: "loja",
      tipo: "valor",
      valor: 10.5,
      desconto_maximo: null,
      valor_minimo: null,
      orcamento: null,
      saldo: null,
      desconto_concedido: null,
      usos: 3,
      limite_usos: 100,
      inicio: iso(1800000100),
      fim: iso(1800003600),
      status_origem: "upcoming",
      status_exibicao: "agendado",
      criado_pela_plataforma: false,
      audiencia: "todos",
      audiencia_origem: "campo",
      audiencia_bruta: null,
      exclusivo_minha_pagina: false,
      aplicacao: "codigo",
      renovacao_automatica: null,
      todos_anuncios: true,
      somente_leitura: false,
      motivo_somente_leitura: null,
      acoes: ["editar", "excluir"],
      itens_total: null,
      detalhe_completo: false,
    };
    const esperadoOngoing = {
      marketplace: "shopee",
      id: "202",
      nome: "Cupom Produtos 15%",
      codigo: "PROD15",
      publico: null,
      escopo: "produtos",
      tipo: "percentual",
      valor: 15,
      desconto_maximo: null,
      valor_minimo: null,
      orcamento: null,
      saldo: null,
      desconto_concedido: null,
      usos: 12,
      limite_usos: 500,
      inicio: iso(1799996400),
      fim: iso(1800003600),
      status_origem: "ongoing",
      status_exibicao: "ativo",
      criado_pela_plataforma: false,
      audiencia: "todos",
      audiencia_origem: "campo",
      audiencia_bruta: null,
      exclusivo_minha_pagina: false,
      aplicacao: "codigo",
      renovacao_automatica: null,
      todos_anuncios: false,
      somente_leitura: false,
      motivo_somente_leitura: null,
      acoes: ["editar", "encerrar"],
      itens_total: null,
      detalhe_completo: false,
    };
    const esperadoExpiradoAdmin = {
      marketplace: "shopee",
      id: "303",
      nome: "Cupom Shopee",
      codigo: "SHOPEE",
      publico: null,
      escopo: "loja",
      tipo: "valor",
      valor: 5,
      desconto_maximo: null,
      valor_minimo: null,
      orcamento: null,
      saldo: null,
      desconto_concedido: null,
      usos: 50,
      limite_usos: 50,
      inicio: iso(1799900000),
      fim: iso(1799999999),
      status_origem: "expired",
      status_exibicao: "encerrado",
      criado_pela_plataforma: true,
      audiencia: "todos",
      audiencia_origem: "campo",
      audiencia_bruta: null,
      exclusivo_minha_pagina: false,
      aplicacao: "codigo",
      renovacao_automatica: null,
      todos_anuncios: true,
      somente_leitura: true,
      motivo_somente_leitura: modelo.MOTIVO_SOMENTE_LEITURA.plataforma,
      acoes: [],
      itens_total: null,
      detalhe_completo: false,
    };
    const esperadoMoedas = {
      marketplace: "shopee",
      id: "404",
      nome: "Cupom Moedas",
      codigo: null,
      publico: null,
      escopo: "loja",
      tipo: null,
      valor: null,
      desconto_maximo: null,
      valor_minimo: null,
      orcamento: null,
      saldo: null,
      desconto_concedido: null,
      usos: 0,
      limite_usos: 10,
      inicio: iso(1799996400),
      fim: iso(1800003600),
      status_origem: "ongoing",
      status_exibicao: "ativo",
      criado_pela_plataforma: false,
      audiencia: "todos",
      audiencia_origem: "campo",
      audiencia_bruta: null,
      exclusivo_minha_pagina: false,
      aplicacao: "codigo",
      renovacao_automatica: null,
      todos_anuncios: true,
      somente_leitura: false,
      motivo_somente_leitura: null,
      acoes: ["editar", "encerrar"],
      itens_total: null,
      detalhe_completo: false,
    };
    const esperadoMinimo = {
      marketplace: "shopee",
      id: "505",
      nome: "Cupom mínimo",
      codigo: null,
      publico: null,
      escopo: null,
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
      audiencia: "todos",
      audiencia_origem: "campo",
      audiencia_bruta: null,
      exclusivo_minha_pagina: false,
      aplicacao: "codigo",
      renovacao_automatica: null,
      todos_anuncios: null,
      somente_leitura: false,
      motivo_somente_leitura: null,
      acoes: [],
      itens_total: null,
      detalhe_completo: false,
    };

    const { service, registro, db } = montarServico({
      call: async (config, credencial, requisicao) => {
        if (requisicao.params.page_no === 1) {
          return {
            response: { more: true, voucher_list: [voucherAgendado, voucherOngoing] },
            shopeeRequestId: "rq-1",
            aviso: null,
          };
        }
        return {
          response: { more: false, voucher_list: [voucherExpiradoAdmin, voucherMoedas, voucherMinimo] },
          shopeeRequestId: "rq-2",
          aviso: null,
        };
      },
    });

    const resultado = await service.listar(CONTA);
    assert.deepStrictEqual(resultado, {
      cupons: [esperadoAgendado, esperadoOngoing, esperadoExpiradoAdmin, esperadoMoedas, esperadoMinimo],
      avisos: ["cupons de moedas exibidos sem valor"],
      truncado: false,
    }, "listar: 2 páginas mapeadas e aviso único de moedas");

    assert.strictEqual(registro.db.length, 1, "um SELECT do grant");
    assert.strictEqual(registro.ensureSchema, 1, "ensureSchema chamado");
    assert.strictEqual(registro.validarConta.length, 1, "validarConta chamado");
    assert.strictEqual(registro.validarConta[0].id, CONTA_ID, "validarConta recebe conta.id");
    assert.strictEqual(registro.validarConta[0].db, db, "validarConta recebe o db");
    assert.strictEqual(registro.decifrar, 1, "decifrar chamado uma vez");
    assert.strictEqual(registro.client.length, 2, "duas páginas");
    assert.deepStrictEqual(registro.client.map((c) => c.requisicao), [
      { method: "GET", path: PATHS.listar, params: { status: "all", page_no: 1, page_size: 100 } },
      { method: "GET", path: PATHS.listar, params: { status: "all", page_no: 2, page_size: 100 } },
    ], "requisições exatas das 2 páginas");
    for (const chamada of registro.client) {
      assert.notStrictEqual(chamada.config, LIVE_OK, "config é objeto novo");
      assert.strictEqual(chamada.config.timeoutMs, 15000, "timeout mínimo de 15000 ms");
      assert.strictEqual(chamada.config.configured, true, "config mantém configured");
      assert.deepStrictEqual(Object.keys(chamada.credencial).sort(), ["accessToken", "shopId"], "credencial só shopId/accessToken");
      assert.strictEqual(chamada.credencial.shopId, SHOP_ID, "shopId do grant");
      assert.strictEqual(chamada.credencial.accessToken, ACCESS_TOKEN, "access_token decifrado");
    }
    assert.strictEqual(LIVE_OK.timeoutMs, 10000, "config original não foi mutada");
    ok("listar: 2 páginas (more), mapeamento completo, null≠0, admin sem ações e aviso único de moedas");
  }

  // ── 2. paginação: limite de 10 páginas ──
  {
    const { service, registro } = montarServico({
      call: async () => ({ response: { more: true, voucher_list: [] }, shopeeRequestId: "rq", aviso: null }),
    });
    const r = await service.listar(CONTA);
    assert.strictEqual(registro.client.length, 10, "no máximo 10 páginas");
    assert.deepStrictEqual(
      registro.client.map((c) => c.requisicao.params.page_no),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      "páginas 1..10"
    );
    assert.strictEqual(r.truncado, true, "truncado");
    assert.deepStrictEqual(r.cupons, []);
    assert.strictEqual(r.avisos.length, 1, "um aviso de truncamento");
    assert.ok(/10/.test(r.avisos[0]), "aviso cita o limite de 10 páginas");
    ok("paginação: para no limite de 10 páginas com more=true → truncado + aviso");
  }
  {
    const { service, registro } = montarServico({
      call: async (config, credencial, requisicao) => ({
        response: { more: requisicao.params.page_no < 10, voucher_list: [] },
      }),
    });
    const r = await service.listar(CONTA);
    assert.strictEqual(registro.client.length, 10, "10 páginas");
    assert.strictEqual(r.truncado, false, "não trunca");
    assert.deepStrictEqual(r.avisos, [], "sem aviso");
    ok("paginação: 10ª página com more=false → não trunca");
  }

  // ── 3. status derivado: 3 faixas com now fixo + fronteiras exatas + is_admin ──
  {
    const bruto = (id, start, end, extra = {}) => ({
      voucher_id: id,
      voucher_name: `Cupom ${id}`,
      voucher_code: `C${id}`,
      voucher_type: 1,
      reward_type: 1,
      discount_amount: 1,
      current_usage: 0,
      usage_quantity: 10,
      start_time: start,
      end_time: end,
      is_admin: false,
      ...extra,
    });
    const lista = [
      bruto(1, AGORA_S + 1, AGORA_S + 100),
      bruto(2, AGORA_S, AGORA_S + 100),
      bruto(3, AGORA_S - 100, AGORA_S),
      bruto(4, AGORA_S - 100, AGORA_S - 1),
      bruto(5, AGORA_S - 10, AGORA_S + 100, { is_admin: true }),
    ];
    const { service } = montarServico({
      call: async () => ({ response: { voucher_list: lista, more: false } }),
    });
    const r = await service.listar(CONTA);
    assert.deepStrictEqual(
      r.cupons.map((c) => [c.id, c.status_origem, c.status_exibicao, c.acoes]),
      [
        ["1", "upcoming", "agendado", ["editar", "excluir"]],
        ["2", "ongoing", "ativo", ["editar", "encerrar"]],
        ["3", "ongoing", "ativo", ["editar", "encerrar"]],
        ["4", "expired", "encerrado", []],
        ["5", "ongoing", "ativo", []],
      ],
      "3 faixas, fronteiras start/end inclusivas e admin sem ações"
    );
    assert.strictEqual(r.cupons[4].criado_pela_plataforma, true, "is_admin → criado_pela_plataforma");
    ok("status derivado: 3 faixas, fronteiras exatas start/end e is_admin → acoes []");
  }

  // ── 3b. ADENDO 2: audiência, somente leitura, aplicação e todos_anuncios ──
  {
    const base = (id, extra = {}) => ({
      voucher_id: id,
      voucher_name: `Cupom ${id}`,
      voucher_code: `C${id}`,
      voucher_type: 1,
      reward_type: 1,
      discount_amount: 5,
      current_usage: 1,
      usage_quantity: 10,
      start_time: 1799996400,
      end_time: 1800003600,
      is_admin: false,
      ...extra,
    });
    const itens = [
      base(1),
      base(2, { is_admin: true }),
      base(3, { voucher_purpose: 3 }),
      base(4, { usecase: 6 }),
      base(5, { usecase: 7 }),
      base(6, { target_voucher: 2 }),
      base(7, { voucher_purpose: 4 }),
      base(8, { voucher_purpose: 6 }),
      base(9, { usecase: 8 }),
      base(10, { usecase: 9 }),
      base(11, { voucher_purpose: 1 }),
      base(12, { voucher_purpose: 99 }),
      base(13, { voucher_purpose: "Mystery-Audience!" }),
    ];
    const { service } = montarServico({
      call: async () => ({ response: { voucher_list: itens, more: false } }),
    });
    const r = await service.listar(CONTA);
    assert.strictEqual(r.cupons.length, 13, "nenhum cupom descartado");
    const porId = new Map(r.cupons.map((c) => [c.id, c]));

    const comum = porId.get("1");
    assert.deepStrictEqual({
      audiencia: comum.audiencia,
      audiencia_origem: comum.audiencia_origem,
      audiencia_bruta: comum.audiencia_bruta,
      exclusivo: comum.exclusivo_minha_pagina,
      aplicacao: comum.aplicacao,
      renovacao: comum.renovacao_automatica,
      todos_anuncios: comum.todos_anuncios,
      somente_leitura: comum.somente_leitura,
      motivo: comum.motivo_somente_leitura,
      acoes: comum.acoes,
    }, {
      audiencia: "todos",
      audiencia_origem: "campo",
      audiencia_bruta: null,
      exclusivo: false,
      aplicacao: "codigo",
      renovacao: null,
      todos_anuncios: true,
      somente_leitura: false,
      motivo: null,
      acoes: ["editar", "encerrar"],
    }, "comum: audiência todos, aplicação código e ações normais");

    const admin = porId.get("2");
    assert.strictEqual(admin.criado_pela_plataforma, true, "is_admin → criado_pela_plataforma");
    assert.strictEqual(admin.audiencia_origem, "campo", "is_admin: audiencia_origem campo");
    assert.strictEqual(admin.somente_leitura, true, "is_admin → somente_leitura");
    assert.strictEqual(admin.motivo_somente_leitura, modelo.MOTIVO_SOMENTE_LEITURA.plataforma, "motivo plataforma");
    assert.deepStrictEqual(admin.acoes, [], "is_admin ativo sem ações");

    const esperados = [
      ["3", "seguidores", null],
      ["4", "live", null],
      ["5", "video", null],
      ["6", "recompra", null],
      ["7", "desconhecida", "shop_game"],
      ["8", "desconhecida", "membership"],
      ["9", "desconhecida", "campaign"],
      ["10", "seguidores", null],
      ["11", "desconhecida", "welcome"],
      ["12", "desconhecida", "voucher_purpose_99"],
      ["13", "desconhecida", "mystery_audience"],
    ];
    for (const [id, audiencia, bruta] of esperados) {
      const c = porId.get(id);
      assert.strictEqual(c.audiencia, audiencia, `cupom ${id}: audiencia`);
      assert.strictEqual(c.audiencia_origem, "campo", `cupom ${id}: audiencia_origem`);
      assert.strictEqual(c.audiencia_bruta, bruta, `cupom ${id}: audiencia_bruta`);
      // ADENDO 4: desconhecida → exclusivo null (sem informação), mas segue somente leitura na Shopee.
      assert.strictEqual(c.exclusivo_minha_pagina, audiencia === "desconhecida" ? null : true, `cupom ${id}: exclusivo_minha_pagina`);
      assert.strictEqual(c.somente_leitura, true, `cupom ${id}: somente_leitura`);
      assert.strictEqual(c.motivo_somente_leitura, modelo.MOTIVO_SOMENTE_LEITURA.audiencia, `cupom ${id}: motivo`);
      assert.deepStrictEqual(c.acoes, [], `cupom ${id}: sem ações`);
      assert.strictEqual(c.criado_pela_plataforma, false, `cupom ${id}: não é da plataforma`);
      assert.strictEqual(c.aplicacao, "codigo", `cupom ${id}: aplicacao`);
      assert.strictEqual(c.renovacao_automatica, null, `cupom ${id}: renovacao`);
    }
    ok("ADENDO 2: comum (ações), is_admin e propósito especial (somente leitura, sem ações)");
  }
  {
    const base = (id, extra = {}) => ({
      voucher_id: id,
      voucher_name: `Cupom ${id}`,
      voucher_code: `C${id}`,
      voucher_type: 1,
      reward_type: 1,
      discount_amount: 1,
      start_time: 1799996400,
      end_time: 1800003600,
      is_admin: false,
      ...extra,
    });
    const itens = [
      base(21, { usecase: 1, voucher_purpose: 3 }),
      base(22, { usecase: 2, voucher_purpose: 0, target_voucher: 0 }),
      base(23, { usecase: 6, voucher_purpose: 3 }),
      base(24, { usecase: "shop voucher", voucher_purpose: "normal", target_voucher: "0" }),
      base(25, { target_voucher: 1 }),
      base(26, { target_voucher: 3 }),
      base(27, { usecase: 4 }),
      base(28, { usecase: 3 }),
    ];
    const { service } = montarServico({
      call: async () => ({ response: { voucher_list: itens, more: false } }),
    });
    const r = await service.listar(CONTA);
    assert.deepStrictEqual(
      r.cupons.map((c) => [c.id, c.audiencia, c.audiencia_bruta]),
      [
        ["21", "seguidores", null],
        ["22", "todos", null],
        ["23", "live", null],
        ["24", "todos", null],
        ["25", "desconhecida", "new_user"],
        ["26", "recompra", null],
        ["27", "recompra", null],
        ["28", "desconhecida", "new_buyer"],
      ],
      "precedência usecase > purpose > target e valores comuns"
    );
    assert.ok(
      r.cupons.every((c) => c.audiencia_origem === "campo"),
      "toda audiência da Shopee tem origem campo"
    );
    ok("ADENDO 2: precedência usecase > voucher_purpose > target_voucher e valores comuns");
  }
  {
    const { service } = montarServico({
      call: async () => ({
        response: {
          voucher_id: 77,
          voucher_name: "Cupom Live 10%",
          voucher_code: "LIVE10",
          voucher_type: 2,
          reward_type: 2,
          percentage: 10,
          max_price: 30,
          min_basket_price: 100,
          usecase: 6,
          voucher_purpose: 0,
          is_admin: false,
          start_time: 1799996400,
          end_time: 1800003600,
          item_id_list: [1, 2],
        },
      }),
    });
    const r = await service.detalhe(CONTA, 77);
    assert.strictEqual(r.cupom.desconto_maximo, 30, "desconto_maximo do detalhe");
    assert.strictEqual(r.cupom.valor_minimo, 100, "valor_minimo do detalhe");
    assert.strictEqual(r.cupom.audiencia, "live", "usecase 6 → live");
    assert.strictEqual(r.cupom.audiencia_origem, "campo", "detalhe: audiencia_origem campo");
    assert.strictEqual(r.cupom.exclusivo_minha_pagina, true);
    assert.strictEqual(r.cupom.somente_leitura, true);
    assert.strictEqual(r.cupom.motivo_somente_leitura, modelo.MOTIVO_SOMENTE_LEITURA.audiencia);
    assert.deepStrictEqual(r.cupom.acoes, [], "cupom de audiência especial sem ações");
    assert.strictEqual(r.cupom.aplicacao, "codigo");
    assert.strictEqual(r.cupom.renovacao_automatica, null);
    assert.strictEqual(r.cupom.todos_anuncios, false);
    assert.strictEqual(r.cupom.itens_total, 2);
    ok("ADENDO 2: detalhe usa desconto_maximo/valor_minimo e audiência do usecase");
  }

  // ── 4. detalhe: desconto_maximo/valor_minimo/itens, nulls, não encontrado, id inválido ──
  {
    const detalheBruto = {
      voucher_id: 987654321,
      voucher_name: "Cupom Produtos 10%",
      voucher_code: "DEZ10",
      voucher_type: 2,
      reward_type: 2,
      percentage: 10,
      discount_amount: 0,
      usage_quantity: 200,
      current_usage: 5,
      start_time: 1799996400,
      end_time: 1800003600,
      is_admin: false,
      min_basket_price: 50,
      max_price: 20,
      item_id_list: [11, 22, 33],
      display_channel_list: [1],
      campo_desconhecido: "não deve sair",
    };
    const { service, registro } = montarServico({
      call: async () => ({ response: detalheBruto, shopeeRequestId: "rq-det", aviso: null }),
    });
    const r = await service.detalhe(CONTA, "987654321");
    assert.strictEqual(registro.client.length, 1, "uma chamada");
    assert.deepStrictEqual(registro.client[0].requisicao, {
      method: "GET",
      path: PATHS.detalhe,
      params: { voucher_id: 987654321 },
    }, "requisição exata do detalhe");
    assert.deepStrictEqual(r, {
      cupom: {
        marketplace: "shopee",
        id: "987654321",
        nome: "Cupom Produtos 10%",
        codigo: "DEZ10",
        publico: null,
        escopo: "produtos",
        tipo: "percentual",
        valor: 10,
        desconto_maximo: 20,
        valor_minimo: 50,
        orcamento: null,
        saldo: null,
        desconto_concedido: null,
        usos: 5,
        limite_usos: 200,
        inicio: iso(1799996400),
        fim: iso(1800003600),
        status_origem: "ongoing",
        status_exibicao: "ativo",
        criado_pela_plataforma: false,
        audiencia: "todos",
        audiencia_origem: "campo",
        audiencia_bruta: null,
        exclusivo_minha_pagina: false,
        aplicacao: "codigo",
        renovacao_automatica: null,
        todos_anuncios: false,
        somente_leitura: false,
        motivo_somente_leitura: null,
        acoes: ["editar", "encerrar"],
        itens_total: 3,
        detalhe_completo: true,
      },
    }, "detalhe completo");
    assert.ok(!("campo_desconhecido" in r.cupom), "whitelist remove campo desconhecido");
    ok("detalhe: desconto_maximo, valor_minimo, itens_total, whitelist e detalhe_completo:true");
  }
  {
    const base = {
      voucher_id: 42,
      voucher_name: "Cupom Loja",
      voucher_code: "",
      voucher_type: 1,
      reward_type: 1,
      discount_amount: 7,
      current_usage: null,
      usage_quantity: null,
      start_time: 1800000100,
      end_time: 1800003600,
      is_admin: false,
      min_basket_price: null,
      max_price: 0,
      item_id_list: [1, 2, 3],
    };
    const { service } = montarServico({ call: async () => ({ response: base }) });
    const r = await service.detalhe(CONTA, 42);
    assert.strictEqual(r.cupom.desconto_maximo, null, "max_price 0 → desconto_maximo null");
    assert.strictEqual(r.cupom.valor_minimo, null, "min_basket_price null → valor_minimo null");
    assert.strictEqual(r.cupom.itens_total, null, "voucher_type 1 → itens_total null");
    assert.strictEqual(r.cupom.codigo, null, "voucher_code vazio → codigo null");
    assert.strictEqual(r.cupom.escopo, "loja");
    assert.strictEqual(r.cupom.tipo, "valor");
    assert.strictEqual(r.cupom.valor, 7);
    assert.strictEqual(r.cupom.status_exibicao, "agendado");
    assert.strictEqual(r.cupom.detalhe_completo, true);
    assert.strictEqual(r.cupom.aplicacao, "codigo");
    assert.strictEqual(r.cupom.todos_anuncios, true);
    assert.strictEqual(r.cupom.audiencia, "todos");
    assert.strictEqual(r.cupom.somente_leitura, false);
    assert.deepStrictEqual(r.cupom.acoes, ["editar", "excluir"]);
    ok("detalhe: max_price 0/ausente e voucher_type 1 viram null; id numérico");
  }
  {
    const base = {
      voucher_id: 43,
      voucher_name: "Sem teto",
      voucher_code: "ST",
      voucher_type: 2,
      reward_type: 2,
      percentage: 5,
      start_time: 1799996400,
      end_time: 1800003600,
      is_admin: false,
      min_basket_price: 0,
      item_id_list: [],
    };
    const { service } = montarServico({ call: async () => ({ response: base }) });
    const r = await service.detalhe(CONTA, 43);
    assert.strictEqual(r.cupom.desconto_maximo, null, "max_price ausente → desconto_maximo null");
    assert.strictEqual(r.cupom.valor_minimo, 0, "min_basket_price 0 é valor real, não null");
    assert.strictEqual(r.cupom.itens_total, 0, "item_id_list vazio → 0 itens");
    assert.strictEqual(r.cupom.todos_anuncios, false);
    ok("detalhe: max_price ausente → desconto_maximo null; min_basket_price 0 fica 0");
  }
  {
    const { service, registro } = montarServico();
    const invalidos = [
      "abc", "", "12a", "123456789012345678901", "99999999999999999999", "9007199254740992",
      "1.5", "-1", " 123", "123 ", 1.5, -1, null, undefined, {}, true,
    ];
    for (const id of invalidos) {
      const err = await capturar(() => service.detalhe(CONTA, id));
      const rotulo = `cupomId inválido (${String(id)})`;
      conferirErroCupons(err, "PARAMETRO_INVALIDO", rotulo);
      assert.strictEqual(err.campo, "cupomId", `${rotulo}: campo`);
      assert.strictEqual(JSON.parse(JSON.stringify(err)).campo, "cupomId", `${rotulo}: toJSON.campo`);
    }
    assert.strictEqual(registro.db.length, 0, "sem query");
    assert.strictEqual(registro.ensureSchema, 0, "sem ensureSchema");
    assert.strictEqual(registro.validarConta.length, 0, "sem validarConta");
    assert.strictEqual(registro.client.length, 0, "sem Shopee");
    assert.strictEqual(registro.decifrar, 0, "sem decifrar");
    ok("detalhe: cupomId inválido → PARAMETRO_INVALIDO antes de banco/Shopee");
  }
  {
    const maxSafe = "9007199254740991";
    const { service, registro } = montarServico({
      call: async () => ({
        response: {
          voucher_id: Number(maxSafe),
          voucher_name: "Max",
          voucher_code: "MAX",
          voucher_type: 1,
          reward_type: 1,
          discount_amount: 1,
          start_time: 1799996400,
          end_time: 1800003600,
          is_admin: false,
        },
      }),
    });
    const r = await service.detalhe(CONTA, maxSafe);
    assert.strictEqual(r.cupom.id, maxSafe);
    assert.strictEqual(registro.client[0].requisicao.params.voucher_id, Number(maxSafe));
    ok("detalhe: cupomId == Number.MAX_SAFE_INTEGER é aceito");
  }
  {
    for (const shopeeError of ["voucher.voucher_not_exist", "voucher_not_exist", "order_not_exist", "voucher.not_found", "NOT_FOUND"]) {
      const { service, registro } = montarServico({
        call: async () => {
          throw erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError, shopeeMessage: "não existe" });
        },
      });
      const err = await capturar(() => service.detalhe(CONTA, 123));
      conferirErroCupons(err, "CUPOM_NAO_ENCONTRADO", `detalhe ${shopeeError}`);
      assert.strictEqual(registro.client.length, 1, `${shopeeError}: chamou Shopee`);
    }
    ok("detalhe: shopeeError not_exist/not_found/voucher_not_exist → CUPOM_NAO_ENCONTRADO");
  }
  {
    for (const resposta of [null, undefined, "", "   ", {}, [], 42]) {
      const { service } = montarServico({ call: async () => ({ response: resposta }) });
      const err = await capturar(() => service.detalhe(CONTA, 123));
      conferirErroCupons(err, "CUPOM_NAO_ENCONTRADO", `detalhe resposta vazia (${JSON.stringify(resposta)})`);
    }
    ok("detalhe: resposta vazia → CUPOM_NAO_ENCONTRADO");
  }
  {
    const { service } = montarServico({
      call: async () => ({ response: { voucher_id: 999, voucher_name: "Outro" } }),
    });
    const err = await capturar(() => service.detalhe(CONTA, 123));
    conferirErroCupons(err, "CUPOM_NAO_ENCONTRADO", "detalhe id divergente");
    ok("detalhe: resposta com outro voucher_id → CUPOM_NAO_ENCONTRADO");
  }
  {
    const { service } = montarServico({
      call: async () => {
        throw erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_param", shopeeMessage: MARCADOR });
      },
    });
    const err = await capturar(() => service.detalhe(CONTA, 123));
    conferirErroCupons(err, "SHOPEE_RECUSOU", "detalhe recusa genérica");
    assert.ok(!JSON.stringify(err).includes(MARCADOR), "shopeeMessage não vaza");
    ok("detalhe: recusa genérica da Shopee → SHOPEE_RECUSOU 422 sem shopeeMessage");
  }

  // ── 5. status(conta) ──
  {
    const { service, registro } = montarServico();
    const st = await service.status(CONTA);
    assert.deepStrictEqual(st, {
      marketplace: "shopee",
      suportado: true,
      pronto: true,
      code: null,
      mensagem: null,
      dica: null,
    }, "status pronto");
    assert.strictEqual(registro.client.length, 1, "uma sonda");
    assert.deepStrictEqual(registro.client[0].requisicao, {
      method: "GET",
      path: PATHS.listar,
      params: { status: "upcoming", page_no: 1, page_size: 1 },
    }, "sonda exata");
    assert.strictEqual(registro.client[0].config.timeoutMs, 15000);
    assert.strictEqual(registro.db.length, 1);
    assert.strictEqual(registro.ensureSchema, 1);
    assert.strictEqual(registro.validarConta.length, 1);
    assert.strictEqual(registro.decifrar, 1);
    ok("status: sonda upcoming/page_size 1 → pronto:true");
  }
  {
    const conferirStatus = async (rotulo, over, code, dica = null) => {
      const { service, registro } = montarServico(over);
      const st = await service.status(CONTA);
      assert.deepStrictEqual(st, {
        marketplace: "shopee",
        suportado: true,
        pronto: false,
        code,
        mensagem: modelo.ERROS[code][1],
        dica,
      }, `${rotulo}: status`);
      assert.ok(registro.client.length <= 1, `${rotulo}: no máximo uma sonda`);
    };
    await conferirStatus("status sem grant", { grant: null }, "SHOPEE_SEM_GRANT");
    await conferirStatus("status grant inativo", { grant: grantPadrao({ status: "revoked" }) }, "SHOPEE_GRANT_INATIVO");
    await conferirStatus("status token expirado", { grant: grantPadrao({ access_token_expires_at: new Date(AGORA - 1) }) }, "SHOPEE_TOKEN_EXPIRADO");
    await conferirStatus("status loja divergente", { grant: grantPadrao({ shop_id: SHOP_ID + 1 }) }, "SHOPEE_LOJA_DIVERGENTE");
    await conferirStatus("status token ilegível", { grant: grantPadrao({ access_token_enc: "lixo" }) }, "SHOPEE_TOKEN_ILEGIVEL");
    await conferirStatus("status não configurado", { readLive: () => ({ configured: false, faltando: ["X"] }) }, "SHOPEE_NAO_CONFIGURADO");
    await conferirStatus("status PATH_NOT_ALLOWED", {
      call: async () => {
        throw erroBusiness({ code: "SHOPEE_API_GATEWAY", gatewayCode: "PATH_NOT_ALLOWED", diagnostico: "PATH_FORA_DA_ALLOWLIST" });
      },
    }, "SHOPEE_VOUCHER_NAO_LIBERADO", "O gateway de IP fixo ainda não libera o módulo voucher.");
    await conferirStatus("status SEM_PERMISSAO", {
      call: async () => {
        throw erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_api_permission", diagnostico: "SEM_PERMISSAO" });
      },
    }, "SHOPEE_SEM_PERMISSAO_VOUCHER");
    await conferirStatus("status TOKEN_RECUSADO", {
      call: async () => {
        throw erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_auth", diagnostico: "TOKEN_RECUSADO" });
      },
    }, "SHOPEE_TOKEN_EXPIRADO");
    await conferirStatus("status API não configurada", {
      call: async () => { throw erroBusiness({ code: "SHOPEE_API_NAO_CONFIGURADO" }); },
    }, "SHOPEE_NAO_CONFIGURADO");
    await conferirStatus("status recusou", {
      call: async () => { throw erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_param" }); },
    }, "SHOPEE_RECUSOU");
    ok("status: estados esperados → pronto:false com code/mensagem/dica (não lança)");
  }
  {
    const { service } = montarServico({
      call: async () => { throw erroBusiness({ code: "SHOPEE_API_TIMEOUT" }); },
    });
    const err = await capturar(() => service.status(CONTA));
    conferirErroCupons(err, "MARKETPLACE_INDISPONIVEL", "status timeout");
    ok("status: timeout → lança MARKETPLACE_INDISPONIVEL");
  }
  {
    const { service } = montarServico({
      call: async () => { throw new Error("boom"); },
    });
    const err = await capturar(() => service.status(CONTA));
    conferirErroCupons(err, "MARKETPLACE_INDISPONIVEL", "status erro não-Shopee");
    ok("status: erro não-ShopeeBusinessError → lança MARKETPLACE_INDISPONIVEL");
  }

  // ── 6. matriz de credencial ──
  {
    const { service, registro } = montarServico();
    const contaMeli = { ...CONTA, marketplace: "meli" };
    const err = await capturar(() => service.listar(contaMeli));
    conferirErroCupons(err, "MARKETPLACE_INCORRETO", "marketplace errado listar");
    const errDet = await capturar(() => service.detalhe(contaMeli, 123));
    conferirErroCupons(errDet, "MARKETPLACE_INCORRETO", "marketplace errado detalhe");
    const st = await service.status(contaMeli);
    assert.strictEqual(st.pronto, false, "marketplace errado status pronto:false");
    assert.strictEqual(st.code, "MARKETPLACE_INCORRETO", "marketplace errado status code");
    assert.strictEqual(registro.db.length, 0, "sem query");
    assert.strictEqual(registro.ensureSchema, 0, "sem ensureSchema");
    assert.strictEqual(registro.validarConta.length, 0, "sem validarConta");
    assert.strictEqual(registro.client.length, 0, "sem Shopee");
    assert.strictEqual(registro.decifrar, 0, "sem decifrar");
    ok("conta não-Shopee → MARKETPLACE_INCORRETO sem banco/Shopee");
  }
  {
    for (const code of ["MARKETPLACE_INCORRETO", "CONTA_INATIVA", "CLIENTE_INATIVO", "CONTA_NAO_ENCONTRADA"]) {
      const erroGrant = Object.assign(new Error("erro simulado"), { name: "ShopeeGrantError", code, status: 409 });
      const { service, registro } = montarServico({
        validarConta: async () => { throw erroGrant; },
      });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, code, `validarConta ${code}`);
      assert.strictEqual(registro.db.length, 0, `${code}: sem query`);
      assert.strictEqual(registro.ensureSchema, 0, `${code}: sem ensureSchema`);
      assert.strictEqual(registro.client.length, 0, `${code}: sem Shopee`);
      assert.strictEqual(registro.decifrar, 0, `${code}: sem decifrar`);
      assert.strictEqual(registro.validarConta.length, 1, `${code}: validarConta chamado`);
    }
    ok("validarConta: ShopeeGrantError mapeia para o mesmo código do ERROS");
  }
  {
    const erroGrant = Object.assign(new Error("id inválido"), {
      name: "ShopeeGrantError", code: "CONTA_INVALIDA", status: 400,
    });
    const { service } = montarServico({ validarConta: async () => { throw erroGrant; } });
    const err = await capturar(() => service.listar(CONTA));
    conferirErroCupons(err, "PARAMETRO_INVALIDO", "validarConta CONTA_INVALIDA");
    assert.strictEqual(err.campo, "contaId");
    ok("validarConta: CONTA_INVALIDA → PARAMETRO_INVALIDO (campo contaId)");
  }
  {
    const erroGrant = Object.assign(new Error("desconhecido"), {
      name: "ShopeeGrantError", code: "OUTRO_CODIGO", status: 409,
    });
    const { service, registro } = montarServico({ validarConta: async () => { throw erroGrant; } });
    const err = await capturar(() => service.listar(CONTA));
    conferirErroCupons(err, "MARKETPLACE_INDISPONIVEL", "validarConta código desconhecido");
    assert.strictEqual(registro.db.length, 0);
    const { service: s2 } = montarServico({
      validarConta: async () => { throw new Error("boom"); },
    });
    const err2 = await capturar(() => s2.listar(CONTA));
    conferirErroCupons(err2, "MARKETPLACE_INDISPONIVEL", "validarConta erro inesperado");
    ok("validarConta: erro inesperado → MARKETPLACE_INDISPONIVEL");
  }
  {
    const { service, registro } = montarServico({ grant: null });
    const err = await capturar(() => service.listar(CONTA));
    conferirErroCupons(err, "SHOPEE_SEM_GRANT", "sem grant");
    assert.strictEqual(registro.db.length, 1, "SELECT executado");
    assert.strictEqual(registro.ensureSchema, 1, "ensureSchema chamado");
    assert.strictEqual(registro.client.length, 0, "sem Shopee");
    assert.strictEqual(registro.decifrar, 0, "sem decifrar");
    ok("sem grant → SHOPEE_SEM_GRANT 404");
  }
  {
    const { service, registro } = montarServico({ grant: grantPadrao({ status: "revoked" }) });
    const err = await capturar(() => service.listar(CONTA));
    conferirErroCupons(err, "SHOPEE_GRANT_INATIVO", "grant inativo");
    assert.strictEqual(registro.client.length, 0, "sem Shopee");
    assert.strictEqual(registro.decifrar, 0, "sem decifrar");
    ok("status do grant ≠ active → SHOPEE_GRANT_INATIVO 409");
  }
  {
    const { service, registro } = montarServico({
      grant: grantPadrao({ access_token_expires_at: new Date(AGORA - 1) }),
    });
    const err = await capturar(() => service.listar(CONTA));
    conferirErroCupons(err, "SHOPEE_TOKEN_EXPIRADO", "token expirado");
    assert.strictEqual(registro.client.length, 0, "sem Shopee");
    assert.strictEqual(registro.decifrar, 0, "sem decifrar");
    ok("access_token expirado → SHOPEE_TOKEN_EXPIRADO 409");
  }
  {
    for (const expira of [null, new Date(AGORA)]) {
      const { service, registro } = montarServico({
        grant: grantPadrao({ access_token_expires_at: expira }),
      });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, "SHOPEE_TOKEN_EXPIRADO", "token sem validade/no limite");
      assert.strictEqual(registro.client.length, 0, "sem Shopee");
      assert.strictEqual(registro.decifrar, 0, "sem decifrar");
    }
    ok("access_token_expires_at nulo ou == agora → SHOPEE_TOKEN_EXPIRADO");
  }
  {
    const tokenOutraLoja = cifrar(
      ACCESS_TOKEN,
      { ambiente: "live", app: "marketing", shopId: SHOP_ID + 1, tipo: "access" },
      CHAVE_FALSA
    );
    for (const [rotulo, grant] of [
      ["loja diferente", grantPadrao({ shop_id: SHOP_ID + 1, access_token_enc: tokenOutraLoja })],
      ["shop_id string diferente", grantPadrao({ shop_id: "556" })],
    ]) {
      const { service, registro } = montarServico({ grant });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, "SHOPEE_LOJA_DIVERGENTE", rotulo);
      assert.strictEqual(registro.decifrar, 0, `${rotulo}: sem decifrar`);
      assert.strictEqual(registro.client.length, 0, `${rotulo}: sem Shopee`);
    }
    ok("grant.shop_id divergente → SHOPEE_LOJA_DIVERGENTE antes de decifrar/Shopee");
  }
  {
    for (const externo of [null, undefined, ""]) {
      const contaSemLoja = { ...CONTA, externalAccountId: externo };
      const { service, registro } = montarServico();
      const err = await capturar(() => service.listar(contaSemLoja));
      conferirErroCupons(err, "SHOPEE_LOJA_DIVERGENTE", `externalAccountId ${JSON.stringify(externo)}`);
      assert.strictEqual(registro.decifrar, 0, "sem decifrar");
      assert.strictEqual(registro.client.length, 0, "sem Shopee");
    }
    ok("externalAccountId nulo/vazio → SHOPEE_LOJA_DIVERGENTE antes de decifrar/Shopee");
  }
  {
    const tokenOutraLoja = cifrar(
      ACCESS_TOKEN,
      { ambiente: "live", app: "marketing", shopId: SHOP_ID + 1, tipo: "access" },
      CHAVE_FALSA
    );
    const { service, registro } = montarServico({
      grant: grantPadrao({ access_token_enc: tokenOutraLoja }),
    });
    const err = await capturar(() => service.listar(CONTA));
    conferirErroCupons(err, "SHOPEE_TOKEN_ILEGIVEL", "token de outra loja");
    assert.strictEqual(registro.decifrar, 1, "tentou decifrar");
    assert.strictEqual(registro.client.length, 0, "sem Shopee");
    const { service: s2, registro: r2 } = montarServico({
      grant: grantPadrao({ access_token_enc: "lixo" }),
    });
    const err2 = await capturar(() => s2.listar(CONTA));
    conferirErroCupons(err2, "SHOPEE_TOKEN_ILEGIVEL", "token corrompido");
    assert.strictEqual(r2.client.length, 0, "sem Shopee");
    ok("decifrar falhou → SHOPEE_TOKEN_ILEGIVEL 500");
  }
  {
    const faltando = ["SHOPEE_LIVE_MARKETING_PARTNER_ID", "SHOPEE_LIVE_MARKETING_PARTNER_KEY"];
    const { service, registro } = montarServico({
      readLive: () => ({ configured: false, faltando }),
    });
    const err = await capturar(() => service.listar(CONTA));
    conferirErroCupons(err, "SHOPEE_NAO_CONFIGURADO", "não configurado");
    assert.deepStrictEqual(err.faltando, faltando, "detalhe.faltando");
    assert.deepStrictEqual(JSON.parse(JSON.stringify(err)).faltando, faltando, "toJSON.faltando");
    assert.strictEqual(registro.db.length, 0, "sem query");
    assert.strictEqual(registro.ensureSchema, 0, "sem ensureSchema");
    assert.strictEqual(registro.client.length, 0, "sem Shopee");
    assert.strictEqual(registro.decifrar, 0, "sem decifrar");
    ok("readLive não configurado → SHOPEE_NAO_CONFIGURADO 503 com faltando");
  }

  // ── 7. traduzirErroShopee: matriz direta + integração ──
  {
    conferirErroCupons(traduzirErroShopee(null), "MARKETPLACE_INDISPONIVEL", "traduzir null");
    conferirErroCupons(traduzirErroShopee(new Error("x")), "MARKETPLACE_INDISPONIVEL", "traduzir Error comum");

    const errGateway = traduzirErroShopee(erroBusiness({
      code: "SHOPEE_API_GATEWAY", gatewayCode: "PATH_NOT_ALLOWED",
    }));
    conferirErroCupons(errGateway, "SHOPEE_VOUCHER_NAO_LIBERADO", "traduzir PATH_NOT_ALLOWED");
    assert.strictEqual(
      errGateway.dica,
      "O gateway de IP fixo ainda não libera o módulo voucher.",
      "dica de voucher não liberado"
    );
    conferirErroCupons(
      traduzirErroShopee(erroBusiness({ code: "SHOPEE_API_GATEWAY", diagnostico: "PATH_FORA_DA_ALLOWLIST" })),
      "SHOPEE_VOUCHER_NAO_LIBERADO",
      "traduzir PATH_FORA_DA_ALLOWLIST"
    );
    conferirErroCupons(
      traduzirErroShopee(erroBusiness({ code: "SHOPEE_API_RECUSOU", diagnostico: "SEM_PERMISSAO" })),
      "SHOPEE_SEM_PERMISSAO_VOUCHER",
      "traduzir SEM_PERMISSAO"
    );
    conferirErroCupons(
      traduzirErroShopee(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_api_permission", diagnostico: null })),
      "SHOPEE_SEM_PERMISSAO_VOUCHER",
      "traduzir shopeeError permission"
    );
    conferirErroCupons(
      traduzirErroShopee(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_auth", diagnostico: "TOKEN_RECUSADO" })),
      "SHOPEE_TOKEN_EXPIRADO",
      "traduzir TOKEN_RECUSADO"
    );
    conferirErroCupons(
      traduzirErroShopee(erroBusiness({ code: "SHOPEE_API_NAO_CONFIGURADO" })),
      "SHOPEE_NAO_CONFIGURADO",
      "traduzir NAO_CONFIGURADO"
    );
    conferirErroCupons(
      traduzirErroShopee(erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_param" })),
      "SHOPEE_RECUSOU",
      "traduzir RECUSOU"
    );
    for (const code of [
      "SHOPEE_API_TIMEOUT", "SHOPEE_API_GATEWAY", "SHOPEE_API_UPSTREAM_5XX",
      "SHOPEE_API_RESPOSTA_INVALIDA", "SHOPEE_API_REDIRECT_BLOQUEADO", "SHOPEE_API_PARAMETRO_INVALIDO",
    ]) {
      conferirErroCupons(traduzirErroShopee(erroBusiness({ code })), "MARKETPLACE_INDISPONIVEL", `traduzir ${code}`);
    }
    ok("traduzirErroShopee: matriz completa de códigos/diagnósticos");
  }
  {
    {
      const { service } = montarServico({
        call: async () => {
          throw erroBusiness({ code: "SHOPEE_API_GATEWAY", gatewayCode: "PATH_NOT_ALLOWED", diagnostico: "PATH_FORA_DA_ALLOWLIST" });
        },
      });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, "SHOPEE_VOUCHER_NAO_LIBERADO", "listar PATH_NOT_ALLOWED");
      assert.strictEqual(err.dica, "O gateway de IP fixo ainda não libera o módulo voucher.");
      const errDet = await capturar(() => service.detalhe(CONTA, 123));
      conferirErroCupons(errDet, "SHOPEE_VOUCHER_NAO_LIBERADO", "detalhe PATH_NOT_ALLOWED");
      assert.strictEqual(errDet.dica, "O gateway de IP fixo ainda não libera o módulo voucher.");
    }
    {
      const { service } = montarServico({
        call: async () => {
          throw erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_api_permission", shopeeMessage: "no permission", diagnostico: "SEM_PERMISSAO" });
        },
      });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, "SHOPEE_SEM_PERMISSAO_VOUCHER", "listar SEM_PERMISSAO");
    }
    {
      const { service } = montarServico({
        call: async () => {
          throw erroBusiness({ code: "SHOPEE_API_RECUSOU", shopeeError: "error_param", shopeeMessage: MARCADOR });
        },
      });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, "SHOPEE_RECUSOU", "listar recusou");
      assert.ok(!JSON.stringify(err).includes(MARCADOR), "shopeeMessage não vaza");
    }
    {
      const { service } = montarServico({
        call: async () => { throw erroBusiness({ code: "SHOPEE_API_TIMEOUT" }); },
      });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, "MARKETPLACE_INDISPONIVEL", "listar timeout");
    }
    {
      const { service } = montarServico({
        call: async () => { throw new Error("boom"); },
      });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, "MARKETPLACE_INDISPONIVEL", "listar erro não-Shopee");
    }
    {
      const { service } = montarServico({ call: async () => ({ response: null }) });
      const err = await capturar(() => service.listar(CONTA));
      conferirErroCupons(err, "MARKETPLACE_INDISPONIVEL", "listar resposta vazia");
    }
    ok("listar/detalhe: tradução integrada (voucher não liberado, sem permissão, recusou, timeout)");
  }

  // ── 8. anti-vazamento: token falso e shopeeMessage nunca saem ──
  {
    const voucher = {
      voucher_id: 77,
      voucher_name: "Cupom",
      voucher_code: "C77",
      voucher_type: 1,
      reward_type: 1,
      discount_amount: 2,
      start_time: 1799996400,
      end_time: 1800003600,
      is_admin: false,
    };
    const { service } = montarServico({
      call: async (config, credencial, requisicao) => {
        if (requisicao.path === PATHS.detalhe) return { response: voucher };
        if (requisicao.params.status === "upcoming") return { response: { voucher_list: [], more: false } };
        return { response: { more: false, voucher_list: [voucher] } };
      },
    });
    const lista = await service.listar(CONTA);
    const det = await service.detalhe(CONTA, 77);
    const st = await service.status(CONTA);
    for (const [rotulo, valor] of [["listar", lista], ["detalhe", det], ["status", st]]) {
      const json = JSON.stringify(valor);
      assert.ok(!json.includes(ACCESS_TOKEN), `${rotulo}: sem access_token`);
      assert.ok(!json.includes("accessToken"), `${rotulo}: sem propriedade accessToken`);
    }
    ok("retornos não contêm o access_token");
  }
  {
    const { service } = montarServico({
      call: async () => {
        throw Object.assign(new Error(`falhou com ${ACCESS_TOKEN}`), {
          name: "ShopeeBusinessError",
          code: "SHOPEE_API_RECUSOU",
          shopeeError: "error_param",
          shopeeMessage: `${MARCADOR} ${ACCESS_TOKEN}`,
          accessToken: ACCESS_TOKEN,
        });
      },
    });
    const err = await capturar(() => service.listar(CONTA));
    conferirErroCupons(err, "SHOPEE_RECUSOU", "anti-vazamento listar");
    const json = JSON.stringify(err);
    assert.ok(!json.includes(ACCESS_TOKEN), "JSON do erro sem token");
    assert.ok(!json.includes(MARCADOR), "JSON do erro sem shopeeMessage marcador");
    assert.ok(!String(err.message).includes(MARCADOR), "message sem marcador");
    assert.deepStrictEqual(JSON.parse(json), {
      ok: false,
      code: "SHOPEE_RECUSOU",
      erro: modelo.ERROS.SHOPEE_RECUSOU[1],
    }, "erro serializado só com ok/code/erro");

    const { service: s2 } = montarServico({
      call: async () => {
        throw Object.assign(new Error(`falhou com ${ACCESS_TOKEN}`), {
          name: "ShopeeBusinessError",
          code: "SHOPEE_API_RECUSOU",
          shopeeError: "error_param",
          shopeeMessage: `${MARCADOR} ${ACCESS_TOKEN}`,
          accessToken: ACCESS_TOKEN,
        });
      },
    });
    const st = await s2.status(CONTA);
    assert.ok(!JSON.stringify(st).includes(MARCADOR), "status sem marcador");
    assert.ok(!JSON.stringify(st).includes(ACCESS_TOKEN), "status sem token");
    ok("erros mapeados nunca contêm access_token nem shopeeMessage cru");
  }

  // ── 9. config: cópia nova com timeoutMs >= 15000, sem mutar e preservando não-enumeráveis ──
  {
    const cfg = configLive();
    const { service, registro } = montarServico({ readLive: () => cfg });
    await service.listar(CONTA);
    const recebida = registro.client[0].config;
    assert.notStrictEqual(recebida, cfg, "config é objeto novo");
    assert.strictEqual(recebida.timeoutMs, 15000, "timeout mínimo 15000");
    assert.strictEqual(cfg.timeoutMs, 10000, "config original não foi mutada");
    assert.strictEqual(recebida.partnerKey, "partner-key-falsa", "partnerKey preservado");
    assert.strictEqual(
      Object.prototype.propertyIsEnumerable.call(recebida, "partnerKey"),
      false,
      "partnerKey continua não enumerável"
    );
    assert.ok(!JSON.stringify(recebida).includes("partner-key-falsa"), "partnerKey não vaza em JSON");
    ok("config: cópia nova com timeoutMs >= 15000 preserva partnerKey não enumerável");
  }
  {
    const cfg = configLive({ timeoutMs: 25000 });
    const { service, registro } = montarServico({ readLive: () => cfg });
    await service.listar(CONTA);
    assert.notStrictEqual(registro.client[0].config, cfg, "config é objeto novo");
    assert.strictEqual(registro.client[0].config.timeoutMs, 25000, "timeout maior é mantido");
    assert.strictEqual(cfg.timeoutMs, 25000, "config original intacta");
    ok("config: timeoutMs maior que 15000 é mantido");
  }
  {
    const cfg = Object.freeze(configLive());
    const { service, registro } = montarServico({ readLive: () => cfg });
    await service.listar(CONTA);
    assert.strictEqual(registro.client[0].config.timeoutMs, 15000, "config congelada também ganha timeout");
    assert.strictEqual(cfg.timeoutMs, 10000, "config congelada original intacta");
    assert.strictEqual(registro.client[0].config.partnerKey, "partner-key-falsa", "partnerKey preservado");
    ok("config: objeto congelado não impede a cópia com timeoutMs");
  }

  // ── 10. somente leitura: só GET nos 2 paths + SQL único SELECT ──
  {
    const voucher = {
      voucher_id: 321,
      voucher_name: "Cupom",
      voucher_code: "C321",
      voucher_type: 1,
      reward_type: 1,
      discount_amount: 5,
      start_time: 1799996400,
      end_time: 1800003600,
      is_admin: false,
    };
    const { service, registro } = montarServico({
      call: async (config, credencial, requisicao) => {
        if (requisicao.path === PATHS.detalhe) return { response: voucher };
        if (requisicao.params.status === "upcoming") return { response: { voucher_list: [], more: false } };
        return { response: { voucher_list: [voucher], more: requisicao.params.page_no < 2 } };
      },
    });
    await service.listar(CONTA);
    await service.detalhe(CONTA, 321);
    await service.status(CONTA);
    assert.strictEqual(registro.client.length, 4, "2 páginas + detalhe + status");
    const paths = new Set();
    for (const { requisicao } of registro.client) {
      paths.add(requisicao.path);
      assert.strictEqual(requisicao.method, "GET", "somente GET");
      assert.ok(
        requisicao.path === PATHS.listar || requisicao.path === PATHS.detalhe,
        "somente os 2 paths de voucher"
      );
      for (const valor of Object.values(requisicao.params)) {
        assert.ok(
          ["string", "number", "boolean"].includes(typeof valor),
          "GET só com params escalares"
        );
      }
    }
    assert.deepStrictEqual([...paths].sort(), [PATHS.detalhe, PATHS.listar].sort());
    assert.ok(!registro.client.some(({ requisicao }) => requisicao.method !== "GET"));
    ok("somente leitura: todas as chamadas são GET nos 2 paths de voucher");
  }
  {
    const { service, registro } = montarServico();
    await service.listar(CONTA);
    assert.strictEqual(registro.db.length, 1, "um único query");
    assert.strictEqual(registro.ensureSchema, 1, "ensureSchema chamado");
    const { sql, params } = registro.db[0];
    assert.match(sql, /^\s*SELECT\b/i, "SQL é SELECT");
    assert.ok(sql.includes("ambiente = 'live'"), "SQL com ambiente = 'live'");
    assert.ok(sql.includes("app = 'marketing'"), "SQL com app = 'marketing'");
    assert.deepStrictEqual(params, [CONTA_ID], "SQL parametrizado pela conta");
    assert.ok(!/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i.test(sql), "nenhuma escrita");
    ok("SQL único: SELECT ... ambiente = 'live' ... app = 'marketing'");
  }

  console.log("✓ cuponsShopeeService");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
