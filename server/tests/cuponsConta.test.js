// Resolução da Conta de cliente usada por cupons (cuponsConta).
// Sem banco real: db falso em memória. Prova validação do id sem query,
// estados (não encontrada/inativa/cliente inativo), shape exato e SQL único
// SELECT parametrizado. Rodar: cd server && node tests/cuponsConta.test.js
const assert = require("assert");
const { CuponsError } = require("../services/cupons/cuponsModelo");
const cuponsContaModulo = require("../services/cupons/cuponsConta");
const { createCuponsConta, cuponsConta } = cuponsContaModulo;

function criarDb(linhas) {
  const chamadas = [];
  return {
    chamadas,
    db: {
      async query(sql, params) {
        chamadas.push({ sql, params });
        return { rows: typeof linhas === "function" ? linhas(sql, params) : linhas };
      },
    },
  };
}

async function capturar(fn) {
  try {
    await fn();
    return null;
  } catch (err) {
    return err;
  }
}

function linhaBase(over = {}) {
  return {
    id: 48,
    cliente_id: 7,
    cliente_slug: "loja-x",
    marketplace: "meli",
    ativo: true,
    external_account_id: "123456",
    cliente_ativo: true,
    ...over,
  };
}

(async () => {
  // ── 0. carregamento preguiçoso: o módulo não carrega o pool ──
  console.log("\n▸ 0. módulo carrega sem o pool (db preguiçoso)");
  {
    const modulosBanco = Object.keys(require.cache).filter((chave) => /config[\\/]database\.js$/.test(chave));
    assert.deepStrictEqual(modulosBanco, [], "cuponsConta não pode exigir config/database no load");
    assert.strictEqual(typeof createCuponsConta, "function", "exporta a fábrica");
    assert.strictEqual(typeof cuponsConta.resolverConta, "function", "instância padrão com resolverConta");
    const errPadrao = await capturar(() => cuponsConta.resolverConta(0));
    assert.ok(errPadrao instanceof CuponsError, "id inválido na instância padrão lança CuponsError");
    assert.strictEqual(errPadrao.code, "PARAMETRO_INVALIDO");
    const modulosApos = Object.keys(require.cache).filter((chave) => /config[\\/]database\.js$/.test(chave));
    assert.deepStrictEqual(modulosApos, [], "id inválido na instância padrão não toca o banco");
    console.log("  ✓ sem require de config/database; instância padrão exportada");
  }

  // ── 1. ids inválidos: 400 PARAMETRO_INVALIDO sem tocar o banco ──
  console.log("\n▸ 1. ids inválidos lançam PARAMETRO_INVALIDO sem query");
  {
    const invalidos = [
      0, -1, "abc", 1.5, "9007199254740993", "", null, undefined, "0", "-3",
      "48x", " 48", "48 ", 9007199254740993, NaN, Infinity, true, {}, [], [48],
    ];
    for (const valor of invalidos) {
      const { db, chamadas } = criarDb([linhaBase()]);
      const conta = createCuponsConta({ db });
      const err = await capturar(() => conta.resolverConta(valor));
      assert.ok(err instanceof CuponsError, `id ${JSON.stringify(valor)}: CuponsError`);
      assert.strictEqual(err.name, "CuponsError", `id ${JSON.stringify(valor)}: name`);
      assert.strictEqual(err.code, "PARAMETRO_INVALIDO", `id ${JSON.stringify(valor)}: code`);
      assert.strictEqual(err.status, 400, `id ${JSON.stringify(valor)}: status`);
      assert.strictEqual(err.campo, "clienteContaId", `id ${JSON.stringify(valor)}: campo`);
      assert.deepStrictEqual(err.toJSON(), {
        ok: false,
        code: "PARAMETRO_INVALIDO",
        erro: "Parâmetro inválido.",
        campo: "clienteContaId",
      }, `id ${JSON.stringify(valor)}: toJSON seguro`);
      assert.strictEqual(chamadas.length, 0, `id ${JSON.stringify(valor)}: banco não consultado`);
    }
    console.log(`  ✓ ${invalidos.length} ids inválidos → 400 campo clienteContaId, 0 queries`);
  }

  // ── 2. estados: não encontrada, conta inativa, cliente inativo ──
  console.log("\n▸ 2. não encontrada / conta inativa / cliente inativo");
  {
    const { db, chamadas } = criarDb([]);
    const errNao = await capturar(() => createCuponsConta({ db }).resolverConta(48));
    assert.ok(errNao instanceof CuponsError);
    assert.strictEqual(errNao.code, "CONTA_NAO_ENCONTRADA");
    assert.strictEqual(errNao.status, 404);
    assert.deepStrictEqual(errNao.toJSON(), { ok: false, code: "CONTA_NAO_ENCONTRADA", erro: "Conta não encontrada." });
    assert.strictEqual(chamadas.length, 1, "1 query na não encontrada");
    assert.deepStrictEqual(chamadas[0].params, [48]);
    console.log("  ✓ sem linha → CONTA_NAO_ENCONTRADA (404)");

    const inativa = criarDb([linhaBase({ ativo: false })]);
    const errInativa = await capturar(() => createCuponsConta({ db: inativa.db }).resolverConta(48));
    assert.strictEqual(errInativa.code, "CONTA_INATIVA");
    assert.strictEqual(errInativa.status, 409);
    assert.strictEqual(errInativa.message, "Esta conta está desativada.");
    assert.strictEqual(inativa.chamadas.length, 1);
    console.log("  ✓ conta ativo=false → CONTA_INATIVA (409)");

    const clienteInativo = criarDb([linhaBase({ cliente_ativo: false })]);
    const errCliente = await capturar(() => createCuponsConta({ db: clienteInativo.db }).resolverConta(48));
    assert.strictEqual(errCliente.code, "CLIENTE_INATIVO");
    assert.strictEqual(errCliente.status, 409);
    assert.strictEqual(errCliente.message, "O cliente desta conta está desativado.");
    assert.strictEqual(clienteInativo.chamadas.length, 1);
    console.log("  ✓ cliente ativo=false → CLIENTE_INATIVO (409)");

    const ambos = criarDb([linhaBase({ ativo: false, cliente_ativo: false })]);
    const errAmbos = await capturar(() => createCuponsConta({ db: ambos.db }).resolverConta(48));
    assert.strictEqual(errAmbos.code, "CONTA_INATIVA", "conta inativa é checada antes do cliente");
    console.log("  ✓ conta e cliente inativos → CONTA_INATIVA primeiro");
  }

  // ── 3. caso feliz: shape exato e normalizações ──
  console.log("\n▸ 3. caso feliz: shape exato { id, clienteId, clienteSlug, marketplace, externalAccountId }");
  {
    const { db, chamadas } = criarDb([
      linhaBase({ id: "48", cliente_id: "7", cliente_slug: "loja-x", external_account_id: "123456" }),
    ]);
    const conta = await createCuponsConta({ db }).resolverConta("48");
    assert.deepStrictEqual(conta, {
      id: 48,
      clienteId: 7,
      clienteSlug: "loja-x",
      marketplace: "meli",
      externalAccountId: "123456",
    });
    assert.deepStrictEqual(Object.keys(conta).sort(), [
      "clienteId", "clienteSlug", "externalAccountId", "id", "marketplace",
    ]);
    assert.strictEqual(typeof conta.id, "number");
    assert.strictEqual(typeof conta.clienteId, "number");
    assert.strictEqual(typeof conta.externalAccountId, "string");
    assert.strictEqual(chamadas.length, 1);
    assert.deepStrictEqual(chamadas[0].params, [48], "parametrizado com number");
    console.log("  ✓ meli: id/clienteId number, externalAccountId string, chaves exatas");

    const shopee = criarDb([linhaBase({ id: 49, cliente_id: 7, marketplace: "shopee", external_account_id: 900 })]);
    const contaShopee = await createCuponsConta({ db: shopee.db }).resolverConta(49);
    assert.deepStrictEqual(contaShopee, {
      id: 49,
      clienteId: 7,
      clienteSlug: "loja-x",
      marketplace: "shopee",
      externalAccountId: "900",
    });
    assert.strictEqual(typeof contaShopee.externalAccountId, "string", "external_account_id numérico vira string");
    console.log("  ✓ shopee: external_account_id numérico convertido para string");

    const semExternal = criarDb([linhaBase({ external_account_id: null })]);
    const contaNull = await createCuponsConta({ db: semExternal.db }).resolverConta(48);
    assert.strictEqual(contaNull.externalAccountId, null, "external_account_id ausente fica null (nunca '')");
    console.log("  ✓ external_account_id null → externalAccountId null");
  }

  // ── 4. SQL: único SELECT parametrizado, zero escrita ──
  console.log("\n▸ 4. SQL único SELECT parametrizado (sem escrita)");
  {
    const { db, chamadas } = criarDb([linhaBase()]);
    const conta = createCuponsConta({ db });
    await conta.resolverConta(48);
    await conta.resolverConta("48");
    assert.strictEqual(chamadas.length, 2, "1 query por chamada");
    for (const chamada of chamadas) {
      const sql = chamada.sql;
      assert.strictEqual(chamada.sql, chamadas[0].sql, "SQL constante");
      assert.deepStrictEqual(chamada.params, [48]);
      const normalizado = sql.replace(/\s+/g, " ").trim().toLowerCase();
      assert.ok(normalizado.startsWith("select "), "começa com SELECT");
      assert.deepStrictEqual(sql.match(/\$\d+/g), ["$1"], "apenas o placeholder $1");
      assert.ok(/from\s+cliente_contas\s+cc/i.test(sql), "tabela cliente_contas com alias cc");
      assert.ok(/join\s+clientes\s+c\s+on\s+c\.id\s*=\s*cc\.cliente_id/i.test(sql), "JOIN clientes por cliente_id");
      assert.ok(/c\.slug\s+as\s+cliente_slug/i.test(sql), "seleciona c.slug AS cliente_slug");
      assert.ok(/where\s+cc\.id\s*=\s*\$1\s*;?$/i.test(normalizado), "WHERE cc.id = $1");
      assert.ok(!/\b(insert|update|delete|drop|alter|truncate|create|grant|revoke)\b/i.test(sql), "sem verbo de escrita");
      assert.ok(!/for\s+update/i.test(sql), "sem lock de escrita");
    }
    console.log("  ✓ 1 SELECT parametrizado ($1), JOIN clientes, c.slug AS cliente_slug, sem escrita");
  }

  console.log("\n✓ cuponsConta: todos os testes passaram");
})().catch((err) => {
  console.error("\nFALHOU:", (err && err.stack) || err);
  process.exit(1);
});
