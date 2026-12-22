// Shopee FlashSale service — tudo injetado (db, client, readLive, validarConta,
// ensureSchema falsos; decifrar REAL; now fixo). Tokens e chaves são FALSOS.
const assert = require("assert");
const crypto = require("crypto");
const { cifrar, decifrar } = require("../services/shopee/shopeeTokenCrypto");
const {
  createShopeeFlashSaleService,
  ShopeeFlashSaleError,
  ERROS_FLASH_SALE,
  PATHS,
} = require("../services/shopee/shopeeFlashSaleService");

const CHAVE_FALSA = crypto.createHash("sha256").update("cifra-falsa-flash-sale").digest();
const AGORA = 1_800_000_000_000;
const CONTA_ID = 48;
const SHOP_ID = 555;
const ACCESS_TOKEN = "ACCESS-TOKEN-FALSO-shopee-flash-sale-1234567890";
const TOKEN_CIFRADO = cifrar(
  ACCESS_TOKEN,
  { ambiente: "live", app: "marketing", shopId: SHOP_ID, tipo: "access" },
  CHAVE_FALSA
);
const LIVE_OK = { configured: true, chaveCifra: CHAVE_FALSA, faltando: [] };

function grantPadrao(extra = {}) {
  return {
    shop_id: SHOP_ID,
    status: "active",
    access_token_enc: TOKEN_CIFRADO,
    access_token_expires_at: new Date(AGORA + 3_600_000),
    ...extra,
  };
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
      if (over.call) return over.call(config, credencial, requisicao);
      return { response: { ok: true }, shopeeRequestId: "rq-ok", aviso: null };
    },
  };
  const readLive = over.readLive || (() => LIVE_OK);
  const validarConta = over.validarConta || (async (id) => {
    registro.validarConta.push(id);
    return { id: Number(id) };
  });
  const ensureSchema = async () => { registro.ensureSchema += 1; };
  const decifrarEspiao = (...args) => {
    registro.decifrar += 1;
    return decifrar(...args);
  };
  const service = createShopeeFlashSaleService({
    db, client, readLive, validarConta, ensureSchema, decifrar: decifrarEspiao, now: () => AGORA,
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

function conferirErroFlash(err, code, status, rotulo) {
  assert.ok(err, `${rotulo}: deveria lançar`);
  assert.strictEqual(err.name, "ShopeeFlashSaleError", `${rotulo}: name`);
  assert.ok(err instanceof ShopeeFlashSaleError, `${rotulo}: classe`);
  assert.strictEqual(err.code, code, `${rotulo}: code`);
  assert.strictEqual(err.status, status, `${rotulo}: status`);
  assert.deepStrictEqual(err.toJSON(), {
    name: "ShopeeFlashSaleError",
    code,
    message: err.message,
    status,
    detalhe: err.detalhe,
  }, `${rotulo}: toJSON`);
}

const ok = (rotulo) => console.log(`  ✓ ${rotulo}`);

async function casoFeliz(rotulo, rodar, esperado) {
  const { service, registro } = montarServico(esperado.over || {});
  const resultado = await rodar(service);
  assert.strictEqual(registro.db.length, 1, `${rotulo}: um SELECT`);
  assert.strictEqual(registro.ensureSchema, 1, `${rotulo}: ensureSchema chamado`);
  assert.strictEqual(registro.client.length, 1, `${rotulo}: uma chamada ao client`);
  const { config, credencial, requisicao } = registro.client[0];
  assert.deepStrictEqual(requisicao, esperado.requisicao, `${rotulo}: requisição exata`);
  assert.strictEqual(config, LIVE_OK, `${rotulo}: config do readLive`);
  assert.deepStrictEqual(Object.keys(credencial).sort(), ["accessToken", "shopId"], `${rotulo}: credencial só shopId/accessToken`);
  assert.strictEqual(credencial.shopId, SHOP_ID, `${rotulo}: shopId`);
  assert.strictEqual(credencial.accessToken, ACCESS_TOKEN, `${rotulo}: access_token decifrado`);
  assert.deepStrictEqual(resultado, {
    clienteContaId: CONTA_ID,
    shopId: String(SHOP_ID),
    shopeeRequestId: esperado.shopeeRequestId || "rq-ok",
    aviso: esperado.aviso === undefined ? null : esperado.aviso,
    dados: esperado.dados === undefined ? { ok: true } : esperado.dados,
  }, `${rotulo}: retorno comum`);
  ok(rotulo);
}

(async () => {
  // ── 1. caso feliz de cada uma das 11 funções ──
  {
    await casoFeliz("listarOfertas: GET + defaults", (s) => s.listarOfertas(CONTA_ID), {
      requisicao: { method: "GET", path: PATHS.listarOfertas, params: { type: 0, offset: 0, limit: 20 } },
    });

    await casoFeliz("listarOfertas: janela start/end vira snake_case", (s) => s.listarOfertas(CONTA_ID, {
      type: 2, offset: 5, limit: 10, startTime: 1800000000, endTime: 1800003600,
    }), {
      requisicao: {
        method: "GET",
        path: PATHS.listarOfertas,
        params: { type: 2, offset: 5, limit: 10, start_time: 1800000000, end_time: 1800003600 },
      },
    });

    await casoFeliz("obterOferta: id string de dígitos vira number", (s) => s.obterOferta(CONTA_ID, "802063533822541"), {
      requisicao: { method: "GET", path: PATHS.obterOferta, params: { flash_sale_id: 802063533822541 } },
    });

    await casoFeliz("listarItensOferta: offset/limit", (s) => s.listarItensOferta(CONTA_ID, 802063533822541, { offset: 10, limit: 100 }), {
      requisicao: {
        method: "GET",
        path: PATHS.listarItensOferta,
        params: { flash_sale_id: 802063533822541, offset: 10, limit: 100 },
      },
    });

    // HOTFIX 2026-12-08: start_time no segundo corrente fazia a Shopee recusar
    // com "start_time should be >= now". Chamadas próximas de agora ganham
    // 30s de margem sobre o relógio do servidor.
    await casoFeliz("listarHorarios: janela começando agora ganha margem de 30s", (s) => s.listarHorarios(CONTA_ID, {
      startTime: 1800000000, endTime: 1800003600,
    }), {
      requisicao: {
        method: "GET",
        path: PATHS.listarHorarios,
        params: { start_time: 1800000030, end_time: 1800003600 },
      },
      over: {
        call: async () => ({
          response: [{ timeslot_id: 1, start_time: 1800000000, end_time: 1800003600 }],
          shopeeRequestId: "rq-horarios",
          aviso: "aviso fake",
        }),
      },
      dados: [{ timeslot_id: 1, start_time: 1800000000, end_time: 1800003600 }],
      shopeeRequestId: "rq-horarios",
      aviso: "aviso fake",
    });

    await casoFeliz("listarHorarios: start recente (agora-10s) é aceito e também ganha margem", (s) => s.listarHorarios(CONTA_ID, {
      startTime: 1799999990, endTime: 1800003600,
    }), {
      requisicao: {
        method: "GET",
        path: PATHS.listarHorarios,
        params: { start_time: 1800000030, end_time: 1800003600 },
      },
    });

    await casoFeliz("listarHorarios: data futura não é deslocada", (s) => s.listarHorarios(CONTA_ID, {
      startTime: 1800003600, endTime: 1800007200,
    }), {
      requisicao: {
        method: "GET",
        path: PATHS.listarHorarios,
        params: { start_time: 1800003600, end_time: 1800007200 },
      },
    });

    await casoFeliz("obterCriteriosItens: GET sem params", (s) => s.obterCriteriosItens(CONTA_ID), {
      requisicao: { method: "GET", path: PATHS.obterCriteriosItens, params: {} },
    });

    await casoFeliz("criarOferta: timeslot_id", (s) => s.criarOferta(CONTA_ID, { timeslotId: "237859372232704" }), {
      requisicao: { method: "POST", path: PATHS.criarOferta, params: { timeslot_id: 237859372232704 } },
    });

    await casoFeliz("adicionarItens: com variação, ids normalizados", (s) => s.adicionarItens(CONTA_ID, 802063533822541, [{
      item_id: "3744624265",
      purchase_limit: 0,
      models: [
        { model_id: "438069048", input_promo_price: 1803.6, stock: 5 },
        { model_id: 438069049, input_promo_price: 10, stock: 1 },
      ],
    }]), {
      requisicao: {
        method: "POST",
        path: PATHS.adicionarItens,
        params: {
          flash_sale_id: 802063533822541,
          items: [{
            item_id: 3744624265,
            purchase_limit: 0,
            models: [
              { model_id: 438069048, input_promo_price: 1803.6, stock: 5 },
              { model_id: 438069049, input_promo_price: 10, stock: 1 },
            ],
          }],
        },
      },
    });

    await casoFeliz("atualizarStatusOferta: status 2", (s) => s.atualizarStatusOferta(CONTA_ID, 802063533822541, 2), {
      requisicao: {
        method: "POST",
        path: PATHS.atualizarStatusOferta,
        params: { flash_sale_id: 802063533822541, status: 2 },
      },
    });

    await casoFeliz("atualizarItens: sem variação", (s) => s.atualizarItens(CONTA_ID, 802063533822541, [
      { item_id: 3744623870, item_status: 1, item_input_promo_price: 69.3, item_stock: 7 },
    ]), {
      requisicao: {
        method: "POST",
        path: PATHS.atualizarItens,
        params: {
          flash_sale_id: 802063533822541,
          items: [{ item_id: 3744623870, item_status: 1, item_input_promo_price: 69.3, item_stock: 7 }],
        },
      },
    });

    await casoFeliz("atualizarItens: com variação", (s) => s.atualizarItens(CONTA_ID, 1, [{
      item_id: 10,
      models: [{ model_id: 20, status: 1, input_promo_price: 5.5, stock: 3 }],
    }]), {
      requisicao: {
        method: "POST",
        path: PATHS.atualizarItens,
        params: {
          flash_sale_id: 1,
          items: [{ item_id: 10, models: [{ model_id: 20, status: 1, input_promo_price: 5.5, stock: 3 }] }],
        },
      },
    });

    await casoFeliz("excluirOferta: POST delete", (s) => s.excluirOferta(CONTA_ID, 802063533822541), {
      requisicao: { method: "POST", path: PATHS.excluirOferta, params: { flash_sale_id: 802063533822541 } },
    });

    await casoFeliz("excluirItens: item_ids normalizados", (s) => s.excluirItens(CONTA_ID, 802063533822541, ["11", 12]), {
      requisicao: {
        method: "POST",
        path: PATHS.excluirItens,
        params: { flash_sale_id: 802063533822541, item_ids: [11, 12] },
      },
    });
  }

  // ── 2. validação: PARAMETRO_INVALIDO 400 antes de banco/Shopee ──
  {
    async function casoInvalido(rotulo, rodar) {
      const { service, registro } = montarServico();
      const err = await capturar(() => rodar(service));
      conferirErroFlash(err, "PARAMETRO_INVALIDO", 400, rotulo);
      assert.strictEqual(registro.db.length, 0, `${rotulo}: sem query`);
      assert.strictEqual(registro.client.length, 0, `${rotulo}: sem Shopee`);
      assert.strictEqual(registro.validarConta.length, 0, `${rotulo}: sem validarConta`);
      ok(rotulo);
    }

    await casoInvalido("listarOfertas: type 4", (s) => s.listarOfertas(CONTA_ID, { type: 4 }));
    await casoInvalido("listarOfertas: limit 101", (s) => s.listarOfertas(CONTA_ID, { limit: 101 }));
    await casoInvalido("listarOfertas: start sem end", (s) => s.listarOfertas(CONTA_ID, { startTime: 1800000000 }));
    await casoInvalido("listarOfertas: start >= end", (s) => s.listarOfertas(CONTA_ID, {
      startTime: 1800003600, endTime: 1800000000,
    }));

    await casoInvalido("obterOferta: flashSaleId abc", (s) => s.obterOferta(CONTA_ID, "abc"));
    await casoInvalido("obterOferta: flashSaleId 0", (s) => s.obterOferta(CONTA_ID, 0));
    await casoInvalido("obterOferta: flashSaleId fracionário", (s) => s.obterOferta(CONTA_ID, 1.5));

    await casoInvalido("listarItensOferta: flashSaleId abc", (s) => s.listarItensOferta(CONTA_ID, "abc", {}));
    await casoInvalido("listarItensOferta: limit 0", (s) => s.listarItensOferta(CONTA_ID, 123, { limit: 0 }));
    await casoInvalido("listarItensOferta: offset 1001", (s) => s.listarItensOferta(CONTA_ID, 123, { offset: 1001 }));

    await casoInvalido("listarHorarios: start sem end", (s) => s.listarHorarios(CONTA_ID, { startTime: 1800000000 }));
    await casoInvalido("listarHorarios: end > 2145887999", (s) => s.listarHorarios(CONTA_ID, {
      startTime: 2145887999, endTime: 2145888000,
    }));
    await casoInvalido("listarHorarios: start no passado", (s) => s.listarHorarios(CONTA_ID, {
      startTime: 1799999900, endTime: 1800003600,
    }));
    await casoInvalido("listarHorarios: start >= end", (s) => s.listarHorarios(CONTA_ID, {
      startTime: 1800003600, endTime: 1800003600,
    }));
    await casoInvalido("listarHorarios: janela efetiva com margem de 30s >= end", (s) => s.listarHorarios(CONTA_ID, {
      startTime: 1800000000, endTime: 1800000020,
    }));
    await casoInvalido("listarHorarios: start no passado continua recusado com margem", (s) => s.listarHorarios(CONTA_ID, {
      startTime: 1799999900, endTime: 1800000020,
    }));

    await casoInvalido("criarOferta: sem timeslotId", (s) => s.criarOferta(CONTA_ID, {}));
    await casoInvalido("criarOferta: timeslotId abc", (s) => s.criarOferta(CONTA_ID, { timeslotId: "abc" }));

    const itemValido = () => ({ item_id: 10, purchase_limit: 0, item_input_promo_price: 5, item_stock: 2 });
    await casoInvalido("adicionarItens: items vazio", (s) => s.adicionarItens(CONTA_ID, 123, []));
    await casoInvalido("adicionarItens: 51 itens", (s) => s.adicionarItens(
      CONTA_ID, 123, Array.from({ length: 51 }, (_, i) => ({ ...itemValido(), item_id: i + 1 }))
    ));
    await casoInvalido("adicionarItens: models E item_stock", (s) => s.adicionarItens(CONTA_ID, 123, [{
      item_id: 10,
      purchase_limit: 0,
      models: [{ model_id: 20, input_promo_price: 5, stock: 2 }],
      item_stock: 2,
    }]));
    await casoInvalido("adicionarItens: model stock 0", (s) => s.adicionarItens(CONTA_ID, 123, [{
      item_id: 10,
      purchase_limit: 0,
      models: [{ model_id: 20, input_promo_price: 5, stock: 0 }],
    }]));
    await casoInvalido("adicionarItens: item_id repetido", (s) => s.adicionarItens(CONTA_ID, 123, [
      itemValido(), itemValido(),
    ]));
    await casoInvalido("adicionarItens: purchase_limit ausente", (s) => s.adicionarItens(CONTA_ID, 123, [
      { item_id: 10, item_input_promo_price: 5, item_stock: 2 },
    ]));

    await casoInvalido("atualizarStatusOferta: status 0", (s) => s.atualizarStatusOferta(CONTA_ID, 123, 0));
    await casoInvalido("atualizarStatusOferta: status 3", (s) => s.atualizarStatusOferta(CONTA_ID, 123, 3));

    await casoInvalido("atualizarItens: items vazio", (s) => s.atualizarItens(CONTA_ID, 123, []));
    await casoInvalido("atualizarItens: item_input_promo_price com item_status 0", (s) => s.atualizarItens(CONTA_ID, 123, [
      { item_id: 10, item_status: 0, item_input_promo_price: 5 },
    ]));
    await casoInvalido("atualizarItens: model input_promo_price com status 0", (s) => s.atualizarItens(CONTA_ID, 123, [
      { item_id: 10, models: [{ model_id: 20, status: 0, input_promo_price: 5 }] },
    ]));
    await casoInvalido("atualizarItens: item sem item_status", (s) => s.atualizarItens(CONTA_ID, 123, [
      { item_id: 10 },
    ]));
    await casoInvalido("atualizarItens: item_id repetido", (s) => s.atualizarItens(CONTA_ID, 123, [
      { item_id: 10, item_status: 1 },
      { item_id: "10", item_status: 1 },
    ]));

    await casoInvalido("excluirOferta: flashSaleId abc", (s) => s.excluirOferta(CONTA_ID, "abc"));
    await casoInvalido("excluirOferta: flashSaleId 0", (s) => s.excluirOferta(CONTA_ID, 0));

    await casoInvalido("excluirItens: itemIds vazio", (s) => s.excluirItens(CONTA_ID, 123, []));
    await casoInvalido("excluirItens: itemIds repetidos", (s) => s.excluirItens(CONTA_ID, 123, [1, "1"]));
    await casoInvalido("excluirItens: itemIds > 50", (s) => s.excluirItens(
      CONTA_ID, 123, Array.from({ length: 51 }, (_, i) => i + 1)
    ));
    await casoInvalido("excluirItens: id inválido", (s) => s.excluirItens(CONTA_ID, 123, ["x"]));
  }

  // ── 3. whitelist: campo desconhecido não chega à Shopee ──
  {
    const { service, registro } = montarServico();
    await service.adicionarItens(CONTA_ID, 123, [
      { item_id: 10, purchase_limit: 1, foo: 1, bar: { x: 1 }, item_input_promo_price: 99.9, item_stock: 3 },
      {
        item_id: 11,
        purchase_limit: 0,
        extra: true,
        models: [{ model_id: 20, input_promo_price: 5.5, stock: 2, foo: 1, nested: { y: 2 } }],
      },
    ]);
    assert.deepStrictEqual(registro.client[0].requisicao.params.items, [
      { item_id: 10, purchase_limit: 1, item_input_promo_price: 99.9, item_stock: 3 },
      { item_id: 11, purchase_limit: 0, models: [{ model_id: 20, input_promo_price: 5.5, stock: 2 }] },
    ]);
    ok("adicionarItens: item e model só com campos da doc");

    const { service: service2, registro: registro2 } = montarServico();
    await service2.atualizarItens(CONTA_ID, 123, [
      { item_id: 10, item_status: 1, item_input_promo_price: 5, item_stock: 2, foo: 1 },
      { item_id: 11, purchase_limit: 0, models: [{ model_id: 20, status: 1, input_promo_price: 6, stock: 4, foo: 1 }] },
    ]);
    assert.deepStrictEqual(registro2.client[0].requisicao.params.items, [
      { item_id: 10, item_status: 1, item_input_promo_price: 5, item_stock: 2 },
      { item_id: 11, purchase_limit: 0, models: [{ model_id: 20, status: 1, input_promo_price: 6, stock: 4 }] },
    ]);
    ok("atualizarItens: item e model só com campos da doc");
  }

  // ── 4. credencial da Conta ──
  {
    {
      const { service, registro } = montarServico({ grant: null });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 123));
      assert.strictEqual(registro.db.length, 1, "sem grant: SELECT executado");
      assert.strictEqual(registro.client.length, 0, "sem grant: sem Shopee");
      conferirErroFlash(err, "GRANT_NAO_ENCONTRADO", 404, "sem grant");
      ok("sem grant → GRANT_NAO_ENCONTRADO 404");
    }
    {
      const { service, registro } = montarServico({ grant: grantPadrao({ status: "revoked" }) });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 123));
      assert.strictEqual(registro.client.length, 0, "grant inativo: sem Shopee");
      conferirErroFlash(err, "GRANT_INATIVO", 409, "grant revogado");
      ok("status revoked → GRANT_INATIVO 409");
    }
    {
      const { service, registro } = montarServico({
        grant: grantPadrao({ access_token_expires_at: new Date(AGORA - 1) }),
      });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 123));
      assert.strictEqual(registro.client.length, 0, "expirado: sem Shopee");
      conferirErroFlash(err, "TOKEN_EXPIRADO", 409, "token expirado");
      ok("access_token expirado → TOKEN_EXPIRADO 409");
    }
    {
      const { service, registro } = montarServico({
        grant: grantPadrao({ access_token_expires_at: null }),
      });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 123));
      assert.strictEqual(registro.client.length, 0, "sem validade: sem Shopee");
      conferirErroFlash(err, "TOKEN_EXPIRADO", 409, "token sem validade");
      ok("access_token_expires_at ausente → TOKEN_EXPIRADO 409");
    }
    {
      // Token cifrado com outro shopId: o AAD não confere.
      const { service, registro } = montarServico({ grant: grantPadrao({ shop_id: SHOP_ID + 1 }) });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 123));
      assert.strictEqual(registro.client.length, 0, "ilegível: sem Shopee");
      conferirErroFlash(err, "TOKEN_ILEGIVEL", 500, "token de outra loja");
      ok("token cifrado com outro shopId → TOKEN_ILEGIVEL 500");
    }
    {
      const faltando = ["SHOPEE_LIVE_MARKETING_PARTNER_KEY", "SHOPEE_LIVE_MARKETING_PARTNER_ID"];
      const { service, registro } = montarServico({
        readLive: () => ({ configured: false, faltando }),
      });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 123));
      assert.strictEqual(registro.db.length, 0, "não configurado: sem query");
      assert.strictEqual(registro.client.length, 0, "não configurado: sem Shopee");
      conferirErroFlash(err, "NAO_CONFIGURADO", 503, "não configurado");
      assert.deepStrictEqual(err.detalhe, { faltando });
      ok("readLive não configurado → NAO_CONFIGURADO 503 com detalhe.faltando");
    }
    {
      const erroGrant = Object.assign(new Error("A Conta está inativa."), {
        name: "ShopeeGrantError",
        code: "CONTA_INATIVA",
        status: 409,
      });
      const { service, registro } = montarServico({
        validarConta: async () => { throw erroGrant; },
      });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 123));
      assert.strictEqual(registro.db.length, 0, "validarConta lança: sem query");
      assert.strictEqual(registro.client.length, 0, "validarConta lança: sem Shopee");
      assert.strictEqual(err, erroGrant, "o mesmo erro sobe sem alteração");
      ok("validarConta lança ShopeeGrantError → sobe o mesmo erro");
    }
  }

  // ── 5. mapeamento de erro do shopeeBusinessClient ──
  {
    const erroBusiness = (extra = {}) => Object.assign(new Error("falha simulada"), {
      name: "ShopeeBusinessError",
      ...extra,
    });

    {
      const { service } = montarServico({
        call: async () => {
          throw erroBusiness({
            code: "SHOPEE_API_RECUSOU",
            upstreamStatus: 422,
            shopeeError: "shop_flash_sale_not_exist",
            shopeeMessage: "shop flash sale not exist",
            shopeeRequestId: "rq-recusou",
            gatewayCode: null,
            diagnostico: null,
          });
        },
      });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 802063533822541));
      conferirErroFlash(err, "SHOPEE_RECUSOU", 422, "recusa Shopee");
      assert.strictEqual(err.message, ERROS_FLASH_SALE.SHOPEE_RECUSOU[1]);
      assert.deepStrictEqual(err.detalhe, {
        causa: "SHOPEE_API_RECUSOU",
        upstreamStatus: 422,
        shopeeError: "shop_flash_sale_not_exist",
        shopeeMessage: "shop flash sale not exist",
        shopeeRequestId: "rq-recusou",
        gatewayCode: null,
        diagnostico: null,
      });
      ok("shop_flash_sale_not_exist → SHOPEE_RECUSOU 422 com detalhe");
    }
    {
      const { service } = montarServico({
        call: async () => { throw erroBusiness({ code: "SHOPEE_API_TIMEOUT" }); },
      });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 1));
      conferirErroFlash(err, "SHOPEE_INDISPONIVEL", 502, "timeout");
      assert.strictEqual(err.detalhe.causa, "SHOPEE_API_TIMEOUT");
      ok("SHOPEE_API_TIMEOUT → SHOPEE_INDISPONIVEL 502");
    }
    {
      const { service } = montarServico({
        call: async () => { throw erroBusiness({ code: "SHOPEE_API_NAO_CONFIGURADO" }); },
      });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 1));
      conferirErroFlash(err, "NAO_CONFIGURADO", 503, "client não configurado");
      ok("SHOPEE_API_NAO_CONFIGURADO → NAO_CONFIGURADO 503");
    }
    {
      const { service } = montarServico({
        call: async () => {
          throw erroBusiness({
            code: "SHOPEE_API_GATEWAY",
            gatewayCode: "PATH_NOT_ALLOWED",
            diagnostico: "PATH_FORA_DA_ALLOWLIST",
          });
        },
      });
      const err = await capturar(() => service.obterOferta(CONTA_ID, 1));
      conferirErroFlash(err, "SHOPEE_INDISPONIVEL", 502, "gateway");
      assert.strictEqual(err.detalhe.gatewayCode, "PATH_NOT_ALLOWED");
      assert.strictEqual(err.detalhe.diagnostico, "PATH_FORA_DA_ALLOWLIST");
      ok("SHOPEE_API_GATEWAY → SHOPEE_INDISPONIVEL 502 com gatewayCode/diagnostico");
    }
  }

  // ── 6. o access_token em claro nunca aparece em retorno nem em erro ──
  {
    const { service } = montarServico();
    const resultado = await service.obterOferta(CONTA_ID, 1);
    assert.ok(!JSON.stringify(resultado).includes(ACCESS_TOKEN), "retorno sem token");
    assert.ok(!("accessToken" in resultado), "retorno sem propriedade accessToken");
    ok("retorno não contém o access_token");

    const { service: service2 } = montarServico({
      call: async () => {
        throw Object.assign(new Error(`falhou com ${ACCESS_TOKEN}`), {
          name: "ShopeeBusinessError",
          code: "SHOPEE_API_RECUSOU",
          shopeeMessage: "recusou",
          accessToken: ACCESS_TOKEN,
        });
      },
    });
    const err = await capturar(() => service2.obterOferta(CONTA_ID, 1));
    assert.ok(err, "erro deveria existir");
    assert.ok(!JSON.stringify(err).includes(ACCESS_TOKEN), "JSON do erro sem token");
    assert.ok(!String(err.message).includes(ACCESS_TOKEN), "message do erro sem token");
    ok("erro mapeado não contém o access_token (nem campo extra do erro)");

    const { service: service3 } = montarServico({ grant: grantPadrao({ shop_id: SHOP_ID + 1 }) });
    const errIlegivel = await capturar(() => service3.obterOferta(CONTA_ID, 1));
    assert.ok(errIlegivel);
    assert.ok(!JSON.stringify(errIlegivel).includes(ACCESS_TOKEN), "TOKEN_ILEGIVEL sem token");
    ok("TOKEN_ILEGIVEL não contém o access_token");
  }

  // ── 7. único SQL é um SELECT com ambiente/app fixos ──
  {
    const { service, registro } = montarServico();
    await service.obterCriteriosItens(CONTA_ID);
    assert.strictEqual(registro.db.length, 1, "um único query");
    assert.strictEqual(registro.ensureSchema, 1, "ensureSchema chamado");
    const { sql, params } = registro.db[0];
    assert.match(sql, /^\s*SELECT\b/i);
    assert.ok(sql.includes("ambiente = 'live'"), "SQL com ambiente = 'live'");
    assert.ok(sql.includes("app = 'marketing'"), "SQL com app = 'marketing'");
    assert.deepStrictEqual(params, [CONTA_ID]);
    assert.ok(!/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i.test(sql), "nenhuma escrita");
    ok("SQL único: SELECT ... ambiente = 'live' ... app = 'marketing'");
  }

  // ── 8. statusAutorizacao: leitura de metadados do grant sem token ──
  {
    async function statusCom(over = {}) {
      const montado = montarServico(over);
      const resultado = await montado.service.statusAutorizacao(CONTA_ID);
      return { ...montado, resultado };
    }

    {
      const { resultado, registro } = await statusCom();
      assert.deepStrictEqual(registro.validarConta, [CONTA_ID], "valida a conta antes de tudo");
      assert.strictEqual(registro.db.length, 1, "um único SELECT");
      assert.strictEqual(registro.ensureSchema, 0, "não chama ensureSchema");
      assert.strictEqual(registro.decifrar, 0, "não decifra token");
      assert.strictEqual(registro.client.length, 0, "não chama a Shopee");
      const { sql, params } = registro.db[0];
      assert.match(sql, /^\s*SELECT\b/i);
      assert.match(sql, /\bshop_id\b/, "SELECT lê shop_id");
      assert.match(sql, /\bstatus\b/, "SELECT lê status");
      assert.match(sql, /\baccess_token_expires_at\b/, "SELECT lê access_token_expires_at");
      assert.ok(!/access_token_enc|refresh_token_enc/.test(sql), "SELECT não lê colunas de token cifrado");
      assert.ok(sql.includes("ambiente = 'live'"), "SQL com ambiente = 'live'");
      assert.ok(sql.includes("app = 'marketing'"), "SQL com app = 'marketing'");
      assert.deepStrictEqual(params, [CONTA_ID]);
      assert.ok(!/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i.test(sql), "nenhuma escrita");
      assert.deepStrictEqual(resultado, {
        clienteContaId: CONTA_ID,
        autorizada: true,
        grantStatus: "active",
        expirada: false,
      });
      assert.deepStrictEqual(Object.keys(resultado).sort(), ["autorizada", "clienteContaId", "expirada", "grantStatus"]);
      assert.ok(!JSON.stringify(resultado).includes(ACCESS_TOKEN), "retorno sem token");
      assert.ok(!("shopId" in resultado) && !("shop_id" in resultado), "retorno sem shop_id");
      assert.ok(!JSON.stringify(resultado).includes(String(SHOP_ID)), "valor de shop_id não sai");
      ok("statusAutorizacao: SELECT único sem access_token_enc; ativo no prazo → autorizada:true");
    }

    {
      const { resultado, registro } = await statusCom({ grant: grantPadrao({ status: "revoked" }) });
      assert.strictEqual(registro.decifrar, 0, "revogado: não decifra token");
      assert.deepStrictEqual(resultado, {
        clienteContaId: CONTA_ID,
        autorizada: false,
        grantStatus: "revoked",
        expirada: false,
      });
      ok("statusAutorizacao: grant revogado → autorizada:false, grantStatus:revoked");
    }

    {
      const { resultado, registro } = await statusCom({
        grant: grantPadrao({ access_token_expires_at: new Date(AGORA - 1) }),
      });
      assert.strictEqual(registro.decifrar, 0, "expirado: não decifra token");
      assert.deepStrictEqual(resultado, {
        clienteContaId: CONTA_ID,
        autorizada: false,
        grantStatus: "active",
        expirada: true,
      });
      ok("statusAutorizacao: token expirado → autorizada:false, expirada:true");
    }

    {
      const { resultado, registro } = await statusCom({
        grant: grantPadrao({ access_token_expires_at: null }),
      });
      assert.strictEqual(registro.decifrar, 0, "sem validade: não decifra token");
      assert.deepStrictEqual(resultado, {
        clienteContaId: CONTA_ID,
        autorizada: false,
        grantStatus: "active",
        expirada: true,
      });
      ok("statusAutorizacao: access_token_expires_at ausente → expirada:true, não autorizada");
    }

    {
      const { resultado, registro } = await statusCom({ grant: null });
      assert.strictEqual(registro.decifrar, 0, "sem grant: não decifra token");
      assert.deepStrictEqual(resultado, {
        clienteContaId: CONTA_ID,
        autorizada: false,
        grantStatus: null,
        expirada: false,
      });
      ok("statusAutorizacao: sem grant → autorizada:false, grantStatus:null");
    }

    {
      const erroConta = Object.assign(new Error("A Conta não é do marketplace Shopee."), {
        name: "ShopeeGrantError",
        code: "MARKETPLACE_INCORRETO",
        status: 409,
      });
      const { service, registro } = montarServico({
        validarConta: async () => { throw erroConta; },
      });
      const err = await capturar(() => service.statusAutorizacao(CONTA_ID));
      assert.strictEqual(err, erroConta, "erro do validarConta sobe sem alteração");
      assert.strictEqual(registro.db.length, 0, "conta inválida: sem query");
      assert.strictEqual(registro.decifrar, 0, "conta inválida: sem decifrar");
      ok("statusAutorizacao: validarConta lança ShopeeGrantError → mesmo erro, sem query");
    }

    {
      const { service, registro } = montarServico({ validarConta: async () => ({ id: 1 }) });
      const err = await capturar(() => service.statusAutorizacao("abc"));
      conferirErroFlash(err, "PARAMETRO_INVALIDO", 400, "statusAutorizacao id inválido");
      assert.strictEqual(registro.db.length, 0, "id inválido: sem query");
      ok("statusAutorizacao: clienteContaId inválido → PARAMETRO_INVALIDO 400 sem query");
    }
  }

  console.log("✓ shopeeFlashSaleService");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
