// Onda 3 — repositório/serviço de operações de escrita de cupons (preparar → executar).
// Sem banco real e sem API: fake db em memória (simula as queries usadas) +
// adaptadores mock com a interface §E. Rodar: cd server && node tests/cuponsOperacoes.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { CuponsError, erroCupons, montarCupom, ERROS } = require("../services/cupons/cuponsModelo");

// Carregamento preguiçoso: o serviço não pode exigir o pool no load.
const {
  createCuponsOperacoes,
  cuponsOperacoes,
  calcularFingerprint,
  jsonCanonico,
  ACOES_OPERACAO,
  PREPARO_TTL_MS,
  EXECUCAO_LEASE_MIN,
} = require("../services/cupons/cuponsOperacoes");

const TS_INICIO = "2026-12-23T10:00:00.000Z";
const TS_FIM = "2026-12-30T10:00:00.000Z";

async function capturar(fn) {
  try {
    await fn();
    return null;
  } catch (err) {
    return err;
  }
}

// ── fake db em memória ──────────────────────────────────────────────────────
function criarFakeDb({ agoraMs = Date.parse("2026-12-22T12:00:00.000Z") } = {}) {
  const estado = {
    agora: agoraMs,
    tabela: [],
    proximoId: 1,
    chamadas: [],
    falharDdl: false,
    falharQuery: false,
  };

  function clonar(row) {
    if (!row) return row;
    return { ...row };
  }

  function expirada(row) {
    const t = new Date(row.expira_em).getTime();
    return Number.isFinite(t) && t <= estado.agora;
  }

  const db = {
    estado,
    get tabela() { return estado.tabela; },
    avancarMs(ms) { estado.agora += ms; },
    definirAgora(ms) { estado.agora = ms; },
    inserir(over = {}) {
      const agoraIso = new Date(estado.agora).toISOString();
      const row = {
        id: estado.proximoId++,
        user_id: 7,
        user_email: "user@example.com",
        cliente_id: 7,
        cliente_conta_id: 48,
        marketplace: "meli",
        acao: "criar",
        alvo_id: null,
        entrada_json: {},
        estado_visto_json: null,
        fingerprint: "f".repeat(64),
        idempotency_key: null,
        claim_token: null,
        status: "preparado",
        expira_em: new Date(estado.agora + PREPARO_TTL_MS),
        resultado_json: null,
        erro_codigo: null,
        criado_em: agoraIso,
        atualizado_em: agoraIso,
        ...over,
      };
      estado.tabela.push(row);
      if (row.id >= estado.proximoId) estado.proximoId = row.id + 1;
      return row;
    },
    async query(sql, params = []) {
      estado.chamadas.push({ sql, params });
      const texto = String(sql);

      if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/i.test(texto)) return { rows: [] };
      if (/^\s*SELECT\s+pg_advisory_xact_lock/i.test(texto)) return { rows: [] };
      if (/CREATE TABLE IF NOT EXISTS cupons_operacoes/i.test(texto)) {
        if (estado.falharDdl) throw new Error("ddl indisponivel");
        return { rows: [] };
      }
      if (estado.falharQuery) throw new Error("query indisponivel");

      if (/SET status = 'incerto', erro_codigo = 'EXECUCAO_INTERROMPIDA'/i.test(texto)) {
        const [contaId, acao] = params;
        const limite = estado.agora - EXECUCAO_LEASE_MIN * 60 * 1000;
        const atualizadas = [];
        for (const row of estado.tabela) {
          if (Number(row.cliente_conta_id) !== Number(contaId)) continue;
          if (row.acao !== acao || row.status !== "executando") continue;
          const t = new Date(row.atualizado_em).getTime();
          if (!Number.isFinite(t) || t >= limite) continue;
          row.status = "incerto";
          row.erro_codigo = "EXECUCAO_INTERROMPIDA";
          row.atualizado_em = new Date(estado.agora).toISOString();
          atualizadas.push({ id: row.id });
        }
        return { rows: atualizadas };
      }

      if (/INSERT INTO cupons_operacoes/i.test(texto)) {
        const [userId, userEmail, clienteId, contaId, marketplace, acao, alvoId, entradaJson, estadoJson, fingerprint, expiraEm] = params;
        const row = db.inserir({
          user_id: userId,
          user_email: userEmail,
          cliente_id: clienteId,
          cliente_conta_id: contaId,
          marketplace,
          acao,
          alvo_id: alvoId,
          entrada_json: entradaJson == null ? null : JSON.parse(entradaJson),
          estado_visto_json: estadoJson == null ? null : JSON.parse(estadoJson),
          fingerprint,
          status: "preparado",
          expira_em: new Date(expiraEm),
          erro_codigo: null,
          resultado_json: null,
          idempotency_key: null,
          claim_token: null,
        });
        return { rows: [{ id: row.id }] };
      }

      if (/SELECT \*, \(expira_em <= NOW\(\)\) AS expirada/i.test(texto)) {
        const row = estado.tabela.find((r) => Number(r.id) === Number(params[0]));
        if (!row) return { rows: [] };
        return { rows: [{ ...clonar(row), expirada: expirada(row) }] };
      }

      if (/UPDATE cupons_operacoes\s+SET status = 'expirado'/i.test(texto)) {
        const row = estado.tabela.find((r) => Number(r.id) === Number(params[0]));
        if (!row || row.status !== "preparado" || !expirada(row)) return { rows: [] };
        row.status = "expirado";
        row.erro_codigo = row.erro_codigo || "OPERACAO_EXPIRADA";
        row.atualizado_em = new Date(estado.agora).toISOString();
        return { rows: [{ id: row.id }] };
      }

      if (/SET status = 'executando', idempotency_key/i.test(texto)) {
        const [id, contaId, chave, claimToken] = params;
        const row = estado.tabela.find((r) => Number(r.id) === Number(id));
        if (!row) return { rows: [] };
        if (Number(row.cliente_conta_id) !== Number(contaId)) return { rows: [] };
        if (row.status !== "preparado" || expirada(row)) return { rows: [] };

        const colisaoVoo = estado.tabela.find((r) => (
          Number(r.id) !== Number(row.id)
          && Number(r.cliente_conta_id) === Number(row.cliente_conta_id)
          && r.acao === row.acao
          && r.status === "executando"
        ));
        if (colisaoVoo) {
          const err = new Error("duplicate key em voo");
          err.code = "23505";
          err.constraint = "uq_cupons_operacoes_em_voo";
          throw err;
        }
        const colisaoChave = estado.tabela.find((r) => (
          Number(r.id) !== Number(row.id)
          && Number(r.user_id) === Number(row.user_id)
          && r.idempotency_key === chave
        ));
        if (colisaoChave) {
          const err = new Error("duplicate key idempotency");
          err.code = "23505";
          err.constraint = "uq_cupons_operacoes_idempotency";
          throw err;
        }
        row.status = "executando";
        row.idempotency_key = chave;
        row.claim_token = claimToken;
        row.atualizado_em = new Date(estado.agora).toISOString();
        return { rows: [clonar(row)] };
      }

      if (/SET status = \$3, erro_codigo = \$4/i.test(texto)) {
        const [id, claimToken, status, erroCodigo, resultadoJson, alvoIdFinal] = params;
        const row = estado.tabela.find((r) => Number(r.id) === Number(id));
        if (!row || row.claim_token !== claimToken || row.status !== "executando") return { rows: [] };
        row.status = status;
        row.erro_codigo = erroCodigo;
        if (resultadoJson !== null) row.resultado_json = JSON.parse(resultadoJson);
        if (alvoIdFinal !== null && alvoIdFinal !== undefined) row.alvo_id = alvoIdFinal;
        row.atualizado_em = new Date(estado.agora).toISOString();
        return { rows: [{ id: row.id }] };
      }

      if (/SELECT DISTINCT alvo_id/i.test(texto)) {
        const contaId = Number(params[0]);
        const vistos = new Set();
        const rows = [];
        for (const row of estado.tabela) {
          if (Number(row.cliente_conta_id) !== contaId) continue;
          if (row.acao !== "criar" || row.status !== "concluido") continue;
          if (row.alvo_id === null || row.alvo_id === undefined) continue;
          const chave = String(row.alvo_id);
          if (vistos.has(chave)) continue;
          vistos.add(chave);
          rows.push({ alvo_id: chave });
        }
        return { rows };
      }

      if (/WHERE user_id = \$1 AND idempotency_key = \$2/i.test(texto)) {
        const row = estado.tabela.find((r) => (
          Number(r.user_id) === Number(params[0]) && r.idempotency_key === params[1]
        ));
        return { rows: row ? [clonar(row)] : [] };
      }

      throw new Error(`fakeDb: SQL não suportado: ${texto.replace(/\s+/g, " ").slice(0, 120)}`);
    },
  };
  return db;
}

// ── adaptador mock (interface §E) ───────────────────────────────────────────
function criarAdaptadorFalso(marketplace, opcoes = {}) {
  const estado = {
    cupons: new Map((opcoes.cupons || []).map((c) => [String(c.id), c])),
    existeIgual: opcoes.existeIgual === true,
    cupomCriadoId: opcoes.cupomCriadoId || `${marketplace === "meli" ? "C-MLB" : ""}900`,
    cupomCriado: opcoes.cupomCriado !== undefined ? opcoes.cupomCriado : null,
    avisos: opcoes.avisos || [],
    chamadas: { validar: [], lerCupom: [], existeIgual: [], executar: [] },
    impl: {},
  };

  const padrao = {
    validar(acao, valores) {
      if (acao === "encerrar" || acao === "excluir") return {};
      if (valores && typeof valores === "object" && !Array.isArray(valores)) return { ...valores };
      throw erroCupons("ENTRADA_INVALIDA", { campo: "valores" });
    },
    lerCupom(conta, cupomId) {
      const cupom = estado.cupons.get(String(cupomId));
      if (!cupom) throw erroCupons("CUPOM_NAO_ENCONTRADO");
      return cupom;
    },
    existeIgual() {
      return estado.existeIgual;
    },
    executar(conta, acao, entrada, cupomId) {
      const id = acao === "criar" ? estado.cupomCriadoId : String(cupomId);
      return { cupomId: id, cupom: estado.cupomCriado, avisos: estado.avisos };
    },
  };

  const adaptador = {
    marketplace,
    CAMPOS_CRIAR: ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "orcamento", "limite_usos", "inicio", "fim"],
    CAMPOS_EDITAVEIS: {
      agendado: ["nome", "inicio", "fim", "orcamento", "valor", "desconto_maximo", "valor_minimo"],
      ativo: ["nome", "fim", "orcamento"],
    },
    async validar(acao, valores, cupomAtual) {
      estado.chamadas.validar.push({ acao, valores, cupomAtual });
      const fn = estado.impl.validar || padrao.validar;
      return fn(acao, valores, cupomAtual);
    },
    async lerCupom(conta, cupomId) {
      estado.chamadas.lerCupom.push({ conta, cupomId });
      const fn = estado.impl.lerCupom || padrao.lerCupom;
      return fn(conta, cupomId);
    },
    async existeIgual(conta, entrada) {
      estado.chamadas.existeIgual.push({ conta, entrada });
      const fn = estado.impl.existeIgual || padrao.existeIgual;
      return fn(conta, entrada);
    },
    async executar(conta, acao, entrada, cupomId) {
      estado.chamadas.executar.push({ conta, acao, entrada, cupomId });
      const fn = estado.impl.executar || padrao.executar;
      return fn(conta, acao, entrada, cupomId);
    },
  };

  return { adaptador, estado };
}

const CONTA_ML = { id: 48, clienteId: 7, clienteSlug: "loja-ml", marketplace: "meli", externalAccountId: "111" };
const CONTA_SH = { id: 49, clienteId: 7, clienteSlug: "loja-sh", marketplace: "shopee", externalAccountId: "222" };
const USER = { id: 7, email: "user@example.com", nome: "Usuario Teste" };
const USER_OUTRO = { id: 8, email: "outro@example.com", nome: "Outro" };

function entradaCriar(over = {}) {
  return {
    nome: "Cupom novo",
    codigo: "NOVO10",
    tipo: "valor",
    valor: 10,
    desconto_maximo: null,
    valor_minimo: 30,
    orcamento: 1000,
    limite_usos: null,
    inicio: TS_INICIO,
    fim: TS_FIM,
    ...over,
  };
}

function cupomMl(over = {}) {
  return montarCupom({
    marketplace: "meli",
    id: "C-MLB1",
    nome: "Cupom comum",
    codigo: "PROMO10",
    tipo: "valor",
    valor: 10,
    desconto_maximo: null,
    valor_minimo: 30,
    orcamento: 1000,
    inicio: TS_INICIO,
    fim: TS_FIM,
    audiencia: "todos",
    status_exibicao: "agendado",
    detalhe_completo: true,
    ...over,
  });
}

function cupomShopee(over = {}) {
  return montarCupom({
    marketplace: "shopee",
    id: "777",
    nome: "Voucher comum",
    codigo: "ABC12",
    tipo: "valor",
    valor: 10,
    valor_minimo: 30,
    limite_usos: 100,
    inicio: TS_INICIO,
    fim: TS_FIM,
    audiencia: "todos",
    status_exibicao: "agendado",
    detalhe_completo: true,
    ...over,
  });
}

function montarAmbiente(opcoes = {}) {
  const db = opcoes.db || criarFakeDb(opcoes.dbOpcoes);
  const meli = criarAdaptadorFalso("meli", opcoes.meli);
  const shopee = criarAdaptadorFalso("shopee", opcoes.shopee);
  const logs = [];
  const registrarLog = opcoes.registrarLog || (async (entrada) => { logs.push(entrada); });
  const operacoes = createCuponsOperacoes({
    db,
    adaptadores: { meli: meli.adaptador, shopee: shopee.adaptador },
    registrarLog,
    now: opcoes.now || (() => db.estado.agora),
    ensureSchema: opcoes.ensureSchema,
  });
  return { db, meli, shopee, logs, operacoes };
}

function comFlag(valor) {
  if (valor === undefined) delete process.env.CUPONS_ESCRITA_HABILITADA;
  else process.env.CUPONS_ESCRITA_HABILITADA = valor;
}

async function prepararOk(amb, { acao = "criar", cupomId = null, valores = entradaCriar(), user = USER, conta = CONTA_ML } = {}) {
  return amb.operacoes.preparar({ user, contaResolvida: conta, acao, cupomId, valores });
}

async function executar(amb, prep, opcoes = {}) {
  const user = opcoes.user ?? USER;
  const conta = opcoes.conta ?? CONTA_ML;
  const idempotencyKey = Object.prototype.hasOwnProperty.call(opcoes, "idempotencyKey")
    ? opcoes.idempotencyKey
    : "chave-idem-0001";
  const fingerprint = Object.prototype.hasOwnProperty.call(opcoes, "fingerprint")
    ? opcoes.fingerprint
    : prep.fingerprint;
  const args = {
    user,
    contaResolvida: conta,
    operacaoId: prep.operacaoId,
    fingerprint,
    idempotencyKey,
  };
  if (Object.prototype.hasOwnProperty.call(opcoes, "confirmacaoReforcada")) {
    args.confirmacaoReforcada = opcoes.confirmacaoReforcada;
  }
  return amb.operacoes.executar(args);
}

(async () => {
  // ── 0. carregamento preguiçoso + migration/inventário ────────────────────
  console.log("\n▸ 0. módulo carrega sem pool, migration/runner/inventário presentes");
  {
    const modulosBanco = Object.keys(require.cache).filter((chave) => /config[\\/]database\.js$/.test(chave));
    assert.deepStrictEqual(modulosBanco, [], "cuponsOperacoes não pode exigir config/database no load");
    assert.strictEqual(typeof createCuponsOperacoes, "function");
    assert.strictEqual(typeof cuponsOperacoes.preparar, "function");
    assert.strictEqual(typeof cuponsOperacoes.executar, "function");
    assert.strictEqual(typeof cuponsOperacoes.idsCriadosPelaVenforce, "function");
    assert.deepStrictEqual([...ACOES_OPERACAO], ["criar", "editar", "encerrar", "excluir"]);

    const schema = require("../services/schema/schemaEnsure");
    const item = schema.MIGRATIONS_INVENTARIO.find((m) => m.arquivo === "20261222_cupons_operacoes.sql");
    assert.ok(item, "migration no inventário");
    assert.strictEqual(item.auto, true);
    assert.ok(/ensureCuponsOperacoesSchema/.test(item.runner));
    assert.ok(/DROP TABLE cupons_operacoes/.test(item.rollback));
    assert.ok(schema.MIGRATIONS_AUTO.includes("20261222_cupons_operacoes.sql"));
    assert.strictEqual(typeof schema.ensureCuponsOperacoesSchema, "function");
    assert.strictEqual(schema.CUPONS_OPERACOES_LOCK_KEY, "vf:schema:cupons_operacoes");
    const sql = fs.readFileSync(path.join(__dirname, "..", "sql", "migrations", "20261222_cupons_operacoes.sql"), "utf8");
    assert.ok(/CREATE TABLE IF NOT EXISTS cupons_operacoes/.test(sql));
    assert.ok(/uq_cupons_operacoes_idempotency[\s\S]*?\(user_id, idempotency_key\)[\s\S]*?WHERE idempotency_key IS NOT NULL/.test(sql));
    assert.ok(/uq_cupons_operacoes_em_voo[\s\S]*?\(cliente_conta_id, acao\)[\s\S]*?WHERE status = 'executando'/.test(sql));
    assert.ok(/idx_cupons_operacoes_venforce[\s\S]*?\(cliente_conta_id, acao, status, alvo_id\)/.test(sql));
    assert.ok(/ck_cupons_operacoes_status CHECK \(status IN/.test(sql));
    console.log("  ✓ sem pool no load; inventário auto:true, rollback, índices e CHECK no .sql");
  }

  // ── 1. flag OFF (env ausente, "false", "1"): zero db/adaptador ────────────
  console.log("\n▸ 1. flag OFF: preparar/executar → ESCRITA_DESABILITADA sem tocar db/adaptador");
  {
    for (const valor of [undefined, "false", "1", "true "]) {
      comFlag(valor);
      const amb = montarAmbiente();
      const prepErr = await capturar(() => amb.operacoes.preparar({
        user: USER, contaResolvida: CONTA_ML, acao: "criar", valores: entradaCriar(),
      }));
      assert.ok(prepErr instanceof CuponsError, `flag ${JSON.stringify(valor)}: CuponsError`);
      assert.strictEqual(prepErr.code, "ESCRITA_DESABILITADA");
      assert.strictEqual(prepErr.status, 403);
      assert.strictEqual(amb.db.estado.chamadas.length, 0, `flag ${JSON.stringify(valor)}: 0 queries no preparar`);
      assert.strictEqual(amb.meli.estado.chamadas.validar.length, 0);
      assert.strictEqual(amb.meli.estado.chamadas.lerCupom.length, 0);

      const execErr = await capturar(() => amb.operacoes.executar({
        user: USER, contaResolvida: CONTA_ML, operacaoId: 1, fingerprint: "x", idempotencyKey: "chave-idem-0001",
      }));
      assert.ok(execErr instanceof CuponsError);
      assert.strictEqual(execErr.code, "ESCRITA_DESABILITADA");
      assert.strictEqual(execErr.status, 403);
      assert.strictEqual(amb.db.estado.chamadas.length, 0, `flag ${JSON.stringify(valor)}: 0 queries no executar`);
      assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);
    }
    comFlag("true");
    console.log("  ✓ env ausente/false/1/true-com-espaço → 403 ESCRITA_DESABILITADA, 0 chamadas");
  }

  // ── 2. validações de entrada da operação ──────────────────────────────────
  console.log("\n▸ 2. ACAO_INVALIDA e cupomId válido por ação");
  {
    const amb = montarAmbiente();
    for (const acao of ["pausar", "", null, undefined, "CRIAR", 1]) {
      const err = await capturar(() => amb.operacoes.preparar({
        user: USER, contaResolvida: CONTA_ML, acao, valores: entradaCriar(),
      }));
      assert.ok(err instanceof CuponsError);
      assert.strictEqual(err.code, "ACAO_INVALIDA", `acao ${JSON.stringify(acao)}`);
      assert.strictEqual(err.status, 400);
    }
    assert.strictEqual(amb.db.estado.chamadas.length, 0, "ação inválida não toca db");

    const criarComId = await capturar(() => amb.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "criar", cupomId: "C-MLB1", valores: entradaCriar(),
    }));
    assert.strictEqual(criarComId.code, "PARAMETRO_INVALIDO");
    assert.strictEqual(criarComId.campo, "cupomId");

    for (const acao of ["editar", "encerrar", "excluir"]) {
      for (const cupomId of [undefined, null, "", 123, "a b", "x".repeat(65), "../x", "C-MLB1!", "é"]) {
        const err = await capturar(() => amb.operacoes.preparar({
          user: USER, contaResolvida: CONTA_ML, acao, cupomId, valores: {},
        }));
        assert.ok(err instanceof CuponsError, `${acao}/${JSON.stringify(cupomId)}`);
        assert.strictEqual(err.code, "PARAMETRO_INVALIDO", `${acao}/${JSON.stringify(cupomId)}: code`);
        assert.strictEqual(err.campo, "cupomId");
        assert.strictEqual(err.status, 400);
      }
    }
    assert.strictEqual(amb.db.estado.chamadas.length, 0);
    console.log("  ✓ ação fora do domínio → ACAO_INVALIDA; criar com cupomId → 400; demais sem id válido → 400");
  }

  // ── 3. preparar criar: fingerprint, expiraEm, linha preparado, log seguro ─
  console.log("\n▸ 3. preparar criar: fingerprint canônico, expira em 10 min, log só ids/ação");
  {
    const amb = montarAmbiente({ dbOpcoes: { agoraMs: Date.parse("2026-12-22T12:00:00.000Z") } });
    const entrada = entradaCriar();
    const prep = await prepararOk(amb, { valores: entrada });
    assert.strictEqual(prep.ok, true);
    assert.ok(Number.isSafeInteger(prep.operacaoId) && prep.operacaoId > 0);
    assert.strictEqual(prep.acao, "criar");
    assert.strictEqual(prep.marketplace, "meli");
    assert.strictEqual(prep.cupomId, null);
    assert.strictEqual(prep.de, null);
    assert.deepStrictEqual(prep.para, entrada);
    assert.ok(Array.isArray(prep.riscos) && Array.isArray(prep.avisos));
    assert.ok(prep.avisos.includes("O cupom se soma às promoções ativas; confira a margem."));
    assert.strictEqual(prep.expiraEm, new Date(Date.parse("2026-12-22T12:00:00.000Z") + PREPARO_TTL_MS).toISOString());
    const esperadoFp = calcularFingerprint({
      user_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar", alvo_id: null, entrada, estado_visto: null,
    });
    assert.strictEqual(prep.fingerprint, esperadoFp);
    assert.ok(/^[a-f0-9]{64}$/.test(prep.fingerprint));

    assert.strictEqual(amb.db.tabela.length, 1);
    const row = amb.db.tabela[0];
    assert.strictEqual(row.status, "preparado");
    assert.strictEqual(row.user_id, 7);
    assert.strictEqual(row.cliente_conta_id, 48);
    assert.strictEqual(row.marketplace, "meli");
    assert.strictEqual(row.acao, "criar");
    assert.strictEqual(row.alvo_id, null);
    assert.deepStrictEqual(row.entrada_json, entrada);
    assert.strictEqual(row.estado_visto_json, null);
    assert.strictEqual(row.fingerprint, prep.fingerprint);
    assert.strictEqual(amb.meli.estado.chamadas.validar.length, 1);
    assert.strictEqual(amb.meli.estado.chamadas.lerCupom.length, 0, "criar não relê cupom");
    assert.strictEqual(amb.meli.estado.chamadas.existeIgual.length, 0, "existeIgual só no executar");
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);

    assert.strictEqual(amb.logs.length, 1);
    assert.deepStrictEqual(Object.keys(amb.logs[0]).sort(), ["acao", "detalhes", "status", "userEmail", "userId", "userNome"]);
    assert.deepStrictEqual(amb.logs[0].detalhes, {
      operacaoId: prep.operacaoId, clienteContaId: 48, marketplace: "meli", acaoCupom: "criar",
    });
    const textoLog = JSON.stringify(amb.logs);
    assert.ok(!/access_token|token|stack|NOVO10|Cupom novo/i.test(textoLog), "log não leva valores/nome/token/stack");
    console.log("  ✓ preparar criar: de=null, para canônica, fingerprint sha256, expiraEm +10min, linha preparado, log mínimo");
  }

  // ── 4. criar completo + replay idempotência ───────────────────────────────
  console.log("\n▸ 4. criar completo (preparar → executar → concluido) e replay devolve mesmo corpo");
  {
    const cupomCriado = cupomMl({ id: "C-MLB900", nome: "Cupom novo", status_exibicao: "agendado", codigo: "NOVO10" });
    const amb = montarAmbiente({
      meli: { cupomCriadoId: "C-MLB900", cupomCriado, avisos: ["aviso do adaptador"] },
    });
    const prep = await prepararOk(amb);
    const exec1 = await executar(amb, prep, { idempotencyKey: "idem-criar-0001" });
    assert.deepStrictEqual(Object.keys(exec1).sort(), ["acao", "avisos", "cupom", "cupomId", "ok", "operacaoId", "status"]);
    assert.strictEqual(exec1.ok, true);
    assert.strictEqual(exec1.operacaoId, prep.operacaoId);
    assert.strictEqual(exec1.status, "concluido");
    assert.strictEqual(exec1.acao, "criar");
    assert.strictEqual(exec1.cupomId, "C-MLB900");
    assert.deepStrictEqual(exec1.avisos, ["aviso do adaptador"]);
    assert.strictEqual(exec1.cupom.id, "C-MLB900");
    assert.strictEqual(exec1.cupom.criado_pela_venforce, true, "ML: cupom criado pela VenForce recebe a regra");
    assert.strictEqual(exec1.cupom.somente_leitura, false);
    assert.deepStrictEqual(exec1.cupom.acoes, ["editar", "excluir"]);

    assert.strictEqual(amb.meli.estado.chamadas.validar.length, 1);
    assert.strictEqual(amb.meli.estado.chamadas.existeIgual.length, 1);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1);
    const chamada = amb.meli.estado.chamadas.executar[0];
    assert.strictEqual(chamada.acao, "criar");
    assert.strictEqual(chamada.cupomId, null);
    assert.deepStrictEqual(chamada.entrada, entradaCriar());

    const row = amb.db.tabela[0];
    assert.strictEqual(row.status, "concluido");
    assert.strictEqual(row.erro_codigo, null);
    assert.strictEqual(row.idempotency_key, "idem-criar-0001");
    assert.strictEqual(row.alvo_id, "C-MLB900", "criar concluido grava o alvo_id do cupom criado (criados pela VenForce)");
    assert.deepStrictEqual(row.resultado_json.cupomId, "C-MLB900");
    assert.deepStrictEqual(row.resultado_json.avisos, ["aviso do adaptador"]);
    assert.strictEqual(row.resultado_json.cupom.id, "C-MLB900");
    assert.ok(!/access_token|token|stack/i.test(JSON.stringify(row.resultado_json)));

    // Replay da mesma idempotencyKey: mesmo corpo, adaptador NÃO é chamado de novo.
    const exec2 = await executar(amb, prep, { idempotencyKey: "idem-criar-0001" });
    assert.deepStrictEqual(exec2, exec1, "replay devolve o mesmo corpo");
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1, "adaptador.executar chamado 1x");
    assert.strictEqual(amb.meli.estado.chamadas.existeIgual.length, 1);
    assert.strictEqual(amb.logs.filter((l) => l.acao === "cupons_executar").length, 1, "replay não duplica auditoria");

    // Mesma operação com OUTRA chave depois de concluída → OPERACAO_JA_FINALIZADA.
    const errOutra = await capturar(() => executar(amb, prep, { idempotencyKey: "idem-criar-0002" }));
    assert.strictEqual(errOutra.code, "OPERACAO_JA_FINALIZADA");
    assert.strictEqual(errOutra.status, 409);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1);

    // Replay com fingerprint errado? Replay vem ANTES do fingerprint (resultado já gravado).
    const exec3 = await executar(amb, prep, { idempotencyKey: "idem-criar-0001", fingerprint: "outro" });
    assert.deepStrictEqual(exec3, exec1);

    // idsCriadosPelaVenforce agora contém o cupom criado (concluido).
    const ids = await amb.operacoes.idsCriadosPelaVenforce(48);
    assert.ok(ids instanceof Set);
    assert.deepStrictEqual([...ids], ["C-MLB900"]);
    console.log("  ✓ criar concluido; replay mesmo corpo e 1 chamada ao adaptador; outra chave → JA_FINALIZADA");
  }

  // ── 5. editar/encerrar/excluir + ação fora de acoes ───────────────────────
  console.log("\n▸ 5. editar/encerrar/excluir com ação em acoes; ação fora de acoes → ACAO_NAO_PERMITIDA");
  {
    // Criado pela VenForce (linha criar concluido) para o ML.
    function ambientesComCriado(cupom) {
      const amb = montarAmbiente({ meli: { cupons: [cupom] } });
      amb.db.inserir({
        id: 100, user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
        alvo_id: cupom.id, status: "concluido", fingerprint: "x", entrada_json: {}, resultado_json: { cupomId: cupom.id },
      });
      return amb;
    }

    const casos = [
      { acao: "editar", cupom: cupomMl({ id: "C-MLB1", status_exibicao: "agendado" }), valores: { nome: "Novo nome" }, resultadoId: "C-MLB1", resultadoCupom: cupomMl({ id: "C-MLB1", nome: "Novo nome", status_exibicao: "agendado" }) },
      { acao: "editar", cupom: cupomMl({ id: "C-MLB2", status_exibicao: "ativo" }), valores: { nome: "Ativo novo" }, resultadoId: "C-MLB2", resultadoCupom: cupomMl({ id: "C-MLB2", nome: "Ativo novo", status_exibicao: "ativo" }) },
      { acao: "encerrar", cupom: cupomMl({ id: "C-MLB3", status_exibicao: "ativo" }), valores: {}, resultadoId: "C-MLB3", resultadoCupom: cupomMl({ id: "C-MLB3", status_exibicao: "encerrado" }) },
      { acao: "excluir", cupom: cupomMl({ id: "C-MLB4", status_exibicao: "agendado" }), valores: {}, resultadoId: "C-MLB4", resultadoCupom: cupomMl({ id: "C-MLB4", status_exibicao: "excluido" }) },
    ];
    for (const caso of casos) {
      const amb = ambientesComCriado(caso.cupom);
      amb.meli.estado.impl.executar = () => ({ cupomId: caso.resultadoId, cupom: caso.resultadoCupom, avisos: [] });
      const prep = await prepararOk(amb, { acao: caso.acao, cupomId: caso.cupom.id, valores: caso.valores });
      assert.strictEqual(prep.acao, caso.acao);
      assert.strictEqual(prep.cupomId, caso.cupom.id);
      assert.strictEqual(prep.de.id, caso.cupom.id);
      assert.strictEqual(prep.de.criado_pela_venforce, true);
      assert.deepStrictEqual(prep.para, caso.acao === "editar" ? caso.valores : {});
      assert.ok(prep.de.acoes.includes(caso.acao));
      const rowPrep = amb.db.tabela.find((r) => r.id === prep.operacaoId);
      assert.strictEqual(rowPrep.alvo_id, caso.cupom.id);
      assert.strictEqual(rowPrep.estado_visto_json.id, caso.cupom.id);
      assert.deepStrictEqual(Object.keys(rowPrep.estado_visto_json).sort(), [
        "audiencia", "codigo", "criado_pela_plataforma", "desconto_maximo", "exclusivo_minha_pagina", "fim", "id",
        "inicio", "limite_usos", "nome", "orcamento", "status_exibicao", "tipo", "valor", "valor_minimo",
      ].sort());
      assert.ok(!("saldo" in rowPrep.estado_visto_json) && !("usos" in rowPrep.estado_visto_json), "estado_visto sem saldo/usos");

      const exec = await executar(amb, prep, { idempotencyKey: `idem-${caso.acao}-0001` });
      assert.strictEqual(exec.status, "concluido");
      assert.strictEqual(exec.acao, caso.acao);
      assert.strictEqual(exec.cupomId, caso.resultadoId);
      assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1);
      assert.deepStrictEqual(amb.meli.estado.chamadas.executar[0].entrada, prep.para);
      assert.strictEqual(amb.meli.estado.chamadas.executar[0].cupomId, caso.cupom.id);
    }
    console.log("  ✓ editar (agendado/ativo), encerrar e excluir: preparar/executar + estado_visto exato");

    // Ação fora de acoes: cupom agendado não pode encerrar; ativo não pode excluir; encerrado nenhum.
    for (const [cupom, acao] of [
      [cupomMl({ id: "C-MLB5", status_exibicao: "agendado" }), "encerrar"],
      [cupomMl({ id: "C-MLB6", status_exibicao: "ativo" }), "excluir"],
      [cupomMl({ id: "C-MLB7", status_exibicao: "encerrado" }), "editar"],
    ]) {
      const amb = montarAmbiente({ meli: { cupons: [cupom] } });
      amb.db.inserir({
        id: 100, user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
        alvo_id: cupom.id, status: "concluido", fingerprint: "x",
      });
      const err = await capturar(() => amb.operacoes.preparar({
        user: USER, contaResolvida: CONTA_ML, acao, cupomId: cupom.id, valores: {},
      }));
      assert.ok(err instanceof CuponsError, `${cupom.status_exibicao}/${acao}`);
      assert.strictEqual(err.code, "ACAO_NAO_PERMITIDA", `${cupom.status_exibicao}/${acao}`);
      assert.strictEqual(err.status, 409);
      assert.strictEqual(amb.meli.estado.chamadas.validar.length, 0, "não valida ação proibida");
      assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);
      assert.strictEqual(amb.db.tabela.filter((r) => r.acao !== "criar").length, 0, "não grava preparo proibido");
    }
    console.log("  ✓ ação fora de cupom.acoes → ACAO_NAO_PERMITIDA sem validar/gravar/enviar");
  }

  // ── 6. ADENDO 5 §A: qualquer cupom ML não-plataforma é editável ───────────
  console.log("\n▸ 6. ADENDO 5 §A: ML comum (qualquer origem) e exclusivo → permitidos; plataforma bloqueia");
  {
    const RISCO_EXCLUSIVO = "Cupom exclusivo (seguidores, carrinho abandonado etc.): a alteração afeta compradores reais.";
    const AVISO_RENOVACAO = "Encerrar/excluir interrompe a renovação automática.";
    const AVISO_GENERICO = "Se este cupom tiver renovação automática, encerrar/excluir a interrompe.";

    // Não criado pela VenForce + comum → permitido; criado_pela_venforce é só informativo.
    const comum = cupomMl({ id: "C-MLB10", status_exibicao: "agendado" });
    const amb = montarAmbiente({ meli: { cupons: [comum] } });
    const prep = await amb.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "editar", cupomId: comum.id, valores: { nome: "Novo" },
    });
    assert.strictEqual(prep.de.criado_pela_venforce, false);
    assert.strictEqual(prep.de.somente_leitura, false);
    assert.strictEqual(prep.de.motivo_somente_leitura, null);
    assert.strictEqual(prep.de.exclusivo, false);
    assert.strictEqual(prep.de.confirmacao_reforcada, false);
    assert.deepStrictEqual(prep.de.acoes, ["editar", "excluir"]);
    assert.strictEqual(prep.confirmacao_reforcada, false);
    assert.ok(!prep.riscos.includes(RISCO_EXCLUSIVO), "comum sem risco de exclusivo");
    assert.deepStrictEqual(prep.avisos, [], "comum sem avisos de renovação");

    // idsCriadosPelaVenforce continua contando só criar+concluido da mesma conta+alvo.
    for (const row of [
      { cliente_conta_id: 49, marketplace: "meli", acao: "criar", status: "concluido", alvo_id: comum.id },
      { cliente_conta_id: 48, marketplace: "meli", acao: "editar", status: "concluido", alvo_id: comum.id },
      { cliente_conta_id: 48, marketplace: "meli", acao: "criar", status: "falhou", alvo_id: comum.id },
      { cliente_conta_id: 48, marketplace: "meli", acao: "criar", status: "incerto", alvo_id: comum.id },
    ]) amb.db.inserir({ user_id: 7, cliente_id: 7, fingerprint: "x", ...row });
    assert.deepStrictEqual([...await amb.operacoes.idsCriadosPelaVenforce(48)], []);
    amb.db.inserir({
      user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
      status: "concluido", alvo_id: comum.id, fingerprint: "x",
    });
    assert.deepStrictEqual([...await amb.operacoes.idsCriadosPelaVenforce(48)], [comum.id]);
    const prepVf = await amb.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "editar", cupomId: comum.id, valores: { nome: "Novo" },
    });
    assert.strictEqual(prepVf.de.criado_pela_venforce, true);
    assert.strictEqual(prepVf.de.somente_leitura, false);
    assert.strictEqual(prepVf.de.confirmacao_reforcada, false);
    assert.deepStrictEqual(prepVf.de.acoes, ["editar", "excluir"]);
    assert.strictEqual(prepVf.confirmacao_reforcada, false);

    // Plataforma (cofinanciado) → somente leitura, sem ações.
    const plat = cupomMl({ id: "C-MLB12", status_exibicao: "ativo", criado_pela_plataforma: true });
    const ambPlat = montarAmbiente({ meli: { cupons: [plat] } });
    const errPlat = await capturar(() => ambPlat.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "editar", cupomId: plat.id, valores: { nome: "X" },
    }));
    assert.strictEqual(errPlat.code, "ACAO_NAO_PERMITIDA");
    assert.strictEqual(ambPlat.meli.estado.chamadas.lerCupom.length, 1);
    assert.strictEqual(ambPlat.meli.estado.chamadas.validar.length, 0);

    // Exclusivo (seguidores) → permitido com confirmação reforçada + risco.
    const audi = cupomMl({ id: "C-MLB11", status_exibicao: "agendado", audiencia: "seguidores" });
    const ambAudi = montarAmbiente({ meli: { cupons: [audi] } });
    const prepAudi = await ambAudi.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "editar", cupomId: audi.id, valores: { nome: "Novo" },
    });
    assert.strictEqual(prepAudi.de.exclusivo, true);
    assert.strictEqual(prepAudi.de.confirmacao_reforcada, true);
    assert.strictEqual(prepAudi.confirmacao_reforcada, true);
    assert.strictEqual(prepAudi.de.somente_leitura, false);
    assert.deepStrictEqual(prepAudi.de.acoes, ["editar", "excluir"]);
    assert.ok(prepAudi.riscos.includes(RISCO_EXCLUSIVO), "risco de exclusivo no editar");
    assert.deepStrictEqual(prepAudi.avisos, [], "editar não tem aviso de renovação");

    // Desconhecida sem capability: permitido, sem confirmação reforçada (mesmo sem VenForce).
    const desc = cupomMl({ id: "C-MLB7264648", status_exibicao: "agendado", codigo: "VF10", audiencia: "desconhecida" });
    assert.strictEqual(desc.exclusivo_minha_pagina, null);
    const ambDesc = montarAmbiente({ meli: { cupons: [desc] } });
    const prepDesc = await ambDesc.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "excluir", cupomId: desc.id, valores: {},
    });
    assert.strictEqual(prepDesc.de.criado_pela_venforce, false);
    assert.strictEqual(prepDesc.de.somente_leitura, false);
    assert.strictEqual(prepDesc.de.exclusivo, false);
    assert.strictEqual(prepDesc.de.confirmacao_reforcada, false);
    assert.deepStrictEqual(prepDesc.de.acoes, ["editar", "excluir"]);
    assert.strictEqual(prepDesc.confirmacao_reforcada, false);
    assert.ok(!prepDesc.riscos.includes(RISCO_EXCLUSIVO));
    assert.deepStrictEqual(prepDesc.avisos, []);

    // exclusivo_minha_pagina (capability) + desconhecida → confirmação reforçada.
    const capab = cupomMl({ id: "C-MLB13", status_exibicao: "ativo", audiencia: "desconhecida", exclusivo_minha_pagina: true });
    const ambCap = montarAmbiente({ meli: { cupons: [capab] } });
    const prepCap = await ambCap.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "encerrar", cupomId: capab.id, valores: {},
    });
    assert.strictEqual(prepCap.de.exclusivo, true);
    assert.strictEqual(prepCap.confirmacao_reforcada, true);
    assert.ok(prepCap.riscos.includes(RISCO_EXCLUSIVO));

    // §B avisos de renovação: exclusivo com renovação true → aviso exato.
    const renov = cupomMl({ id: "C-MLB14", status_exibicao: "agendado", audiencia: "carrinho_abandonado", renovacao_automatica: true });
    const ambRenov = montarAmbiente({ meli: { cupons: [renov] } });
    const prepRenov = await ambRenov.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "excluir", cupomId: renov.id, valores: {},
    });
    assert.strictEqual(prepRenov.confirmacao_reforcada, true);
    assert.ok(prepRenov.riscos.includes(RISCO_EXCLUSIVO));
    assert.ok(prepRenov.avisos.includes(AVISO_RENOVACAO), `avisos: ${JSON.stringify(prepRenov.avisos)}`);
    assert.ok(!prepRenov.avisos.includes(AVISO_GENERICO));

    // Exclusivo com renovação null → aviso genérico.
    const semRenov = cupomMl({ id: "C-MLB15", status_exibicao: "agendado", audiencia: "seguidores", renovacao_automatica: null });
    const ambSem = montarAmbiente({ meli: { cupons: [semRenov] } });
    const prepSem = await ambSem.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "excluir", cupomId: semRenov.id, valores: {},
    });
    assert.strictEqual(prepSem.confirmacao_reforcada, true);
    assert.ok(prepSem.avisos.includes(AVISO_GENERICO), `avisos: ${JSON.stringify(prepSem.avisos)}`);
    assert.ok(!prepSem.avisos.includes(AVISO_RENOVACAO));

    // Encerrar exclusivo ativo com renovação true → aviso exato + risco.
    const ativoRenov = cupomMl({ id: "C-MLB16", status_exibicao: "ativo", audiencia: "seguidores", renovacao_automatica: true });
    const ambAtivo = montarAmbiente({ meli: { cupons: [ativoRenov] } });
    const prepAtivo = await ambAtivo.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "encerrar", cupomId: ativoRenov.id, valores: {},
    });
    assert.ok(prepAtivo.avisos.includes(AVISO_RENOVACAO));
    assert.ok(prepAtivo.riscos.includes(RISCO_EXCLUSIVO));

    // Comum (renovação null) → confirmacao_reforcada:false, sem risco/avisos de exclusivo.
    const comumAtivo = cupomMl({ id: "C-MLB17", status_exibicao: "ativo", renovacao_automatica: null });
    const ambComumAtivo = montarAmbiente({ meli: { cupons: [comumAtivo] } });
    const prepComumAtivo = await ambComumAtivo.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "encerrar", cupomId: comumAtivo.id, valores: {},
    });
    assert.strictEqual(prepComumAtivo.confirmacao_reforcada, false);
    assert.ok(!prepComumAtivo.riscos.includes(RISCO_EXCLUSIVO));
    assert.ok(!prepComumAtivo.avisos.includes(AVISO_RENOVACAO) && !prepComumAtivo.avisos.includes(AVISO_GENERICO));
    assert.deepStrictEqual(prepComumAtivo.avisos, []);
    console.log("  ✓ ML: comum qualquer origem e exclusivo permitidos; plataforma bloqueia; risco/avisos/confirmacao_reforcada do §B");
  }

  // ── 6b. ADENDO 5 §B: executar exclusivo exige confirmacaoReforcada ────────
  console.log("\n▸ 6b. ADENDO 5 §B: executar exclusivo sem confirmacaoReforcada → 400 sem claim/adaptador; com true → concluido");
  {
    const exclusivo = cupomMl({ id: "C-MLB40", status_exibicao: "agendado", audiencia: "seguidores" });
    const amb = montarAmbiente({ meli: { cupons: [exclusivo] } });
    amb.meli.estado.impl.executar = () => ({
      cupomId: exclusivo.id,
      cupom: cupomMl({ id: exclusivo.id, status_exibicao: "excluido", audiencia: "seguidores" }),
      avisos: [],
    });
    const prep = await amb.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "excluir", cupomId: exclusivo.id, valores: {},
    });
    assert.strictEqual(prep.confirmacao_reforcada, true);
    const chamadasClaim = () => amb.db.estado.chamadas.filter((c) => /SET status = 'executando', idempotency_key/i.test(c.sql)).length;
    const lerNoExecutar = () => amb.meli.estado.chamadas.lerCupom.length;

    for (const valor of [undefined, false, "true", 1, null]) {
      const err = await capturar(() => executar(amb, prep, {
        idempotencyKey: "idem-excl-0001",
        confirmacaoReforcada: valor,
      }));
      assert.ok(err instanceof CuponsError, `flag ${JSON.stringify(valor)}: CuponsError`);
      assert.strictEqual(err.code, "CONFIRMACAO_REFORCADA_OBRIGATORIA");
      assert.strictEqual(err.status, 400);
      assert.strictEqual(err.message, "Confirme que entende o impacto em compradores reais.");
      assert.strictEqual(chamadasClaim(), 0, `flag ${JSON.stringify(valor)}: 0 claim`);
      assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0, `flag ${JSON.stringify(valor)}: adaptador.executar 0`);
      assert.strictEqual(lerNoExecutar(), 1, "só a leitura do preparar; executar não chama adaptador");
      const row = amb.db.tabela.find((r) => r.id === prep.operacaoId);
      assert.strictEqual(row.status, "preparado", "continua preparado para tentar com confirmação");
      assert.strictEqual(row.idempotency_key, null);
    }

    const exec = await executar(amb, prep, { idempotencyKey: "idem-excl-0001", confirmacaoReforcada: true });
    assert.strictEqual(exec.status, "concluido");
    assert.strictEqual(exec.acao, "excluir");
    assert.strictEqual(chamadasClaim(), 1);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1);
    const rowOk = amb.db.tabela.find((r) => r.id === prep.operacaoId);
    assert.strictEqual(rowOk.status, "concluido");

    // Capability (exclusivo_minha_pagina true + audiência desconhecida) também exige.
    const capab = cupomMl({ id: "C-MLB41", status_exibicao: "agendado", audiencia: "desconhecida", exclusivo_minha_pagina: true });
    const ambCap = montarAmbiente({ meli: { cupons: [capab] } });
    const prepCap = await ambCap.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "excluir", cupomId: capab.id, valores: {},
    });
    assert.strictEqual(prepCap.confirmacao_reforcada, true);
    const errCap = await capturar(() => executar(ambCap, prepCap, { idempotencyKey: "idem-cap-0001" }));
    assert.strictEqual(errCap.code, "CONFIRMACAO_REFORCADA_OBRIGATORIA");
    assert.strictEqual(ambCap.meli.estado.chamadas.executar.length, 0);
    const execCap = await executar(ambCap, prepCap, { idempotencyKey: "idem-cap-0001", confirmacaoReforcada: true });
    assert.strictEqual(execCap.status, "concluido");

    // Comum não exige confirmação reforçada (executa sem a flag).
    const comum = cupomMl({ id: "C-MLB42", status_exibicao: "agendado" });
    const ambComum = montarAmbiente({ meli: { cupons: [comum] } });
    const prepComum = await ambComum.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "excluir", cupomId: comum.id, valores: {},
    });
    assert.strictEqual(prepComum.confirmacao_reforcada, false);
    const execComum = await executar(ambComum, prepComum, { idempotencyKey: "idem-comum-0001" });
    assert.strictEqual(execComum.status, "concluido");

    // Flag OFF continua 403 antes de tudo (mesmo com exclusivo e confirmação).
    const ambOff = montarAmbiente({ meli: { cupons: [cupomMl({ id: "C-MLB43", status_exibicao: "agendado", audiencia: "seguidores" })] } });
    const prepOff = await ambOff.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "excluir", cupomId: "C-MLB43", valores: {},
    });
    comFlag(undefined);
    try {
      const errOff = await capturar(() => executar(ambOff, prepOff, { idempotencyKey: "idem-off-0001", confirmacaoReforcada: true }));
      assert.strictEqual(errOff.code, "ESCRITA_DESABILITADA");
      assert.strictEqual(errOff.status, 403);
      assert.strictEqual(ambOff.db.estado.chamadas.filter((c) => /SET status = 'executando', idempotency_key/i.test(c.sql)).length, 0);
      assert.strictEqual(ambOff.meli.estado.chamadas.executar.length, 0);
      const errOffSemFlag = await capturar(() => executar(ambOff, prepOff, { idempotencyKey: "idem-off-0002" }));
      assert.strictEqual(errOffSemFlag.code, "ESCRITA_DESABILITADA", "403 da flag vem antes do 400 de confirmação");
    } finally {
      comFlag("true");
    }
    console.log("  ✓ exclusivo (audiência e capability): sem true → 400 sem claim/adaptador; com true → concluido; comum livre; flag OFF 403");
  }

  // ── 7. Shopee: ações vêm do serviço de leitura ────────────────────────────
  console.log("\n▸ 7. Shopee: acoes do cupom (is_admin → []) e fluxo sem regra ML");
  {
    const comum = cupomShopee({ id: "777", status_exibicao: "agendado" });
    const amb = montarAmbiente({ shopee: { cupons: [comum] } });
    const prep = await amb.operacoes.preparar({
      user: USER, contaResolvida: CONTA_SH, acao: "excluir", cupomId: "777", valores: {},
    });
    assert.strictEqual(prep.marketplace, "shopee");
    assert.strictEqual(prep.de.criado_pela_venforce, undefined, "Shopee não recebe regra ML");
    const exec = await executar(amb, prep, { conta: CONTA_SH, idempotencyKey: "idem-shopee-0001" });
    assert.strictEqual(exec.status, "concluido");
    assert.strictEqual(exec.cupomId, "777");
    assert.strictEqual(amb.shopee.estado.chamadas.executar.length, 1);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);
    // Shopee não consulta cupons_operacoes para ids (só o insert/select da própria operação).
    assert.ok(!amb.db.estado.chamadas.some((c) => /SELECT DISTINCT alvo_id/i.test(c.sql)), "Shopee não busca ids ML");

    const admin = montarCupom({
      marketplace: "shopee", id: "888", nome: "Cupom Shopee", codigo: "ADM01", audiencia: "todos",
      criado_pela_plataforma: true, status_exibicao: "agendado",
    });
    const ambAdmin = montarAmbiente({ shopee: { cupons: [admin] } });
    const err = await capturar(() => ambAdmin.operacoes.preparar({
      user: USER, contaResolvida: CONTA_SH, acao: "editar", cupomId: "888", valores: { nome: "X" },
    }));
    assert.strictEqual(err.code, "ACAO_NAO_PERMITIDA");
    console.log("  ✓ Shopee: excluir permitido e enviado; is_admin sem ações → ACAO_NAO_PERMITIDA");
  }

  // ── 8. dono/conta/expiração/fingerprint/estado ao vivo ────────────────────
  console.log("\n▸ 8. outro usuário/conta, expirada, fingerprint errado, estado ao vivo mudou");
  {
    const amb = montarAmbiente();
    const prep = await prepararOk(amb);
    const errOutroUser = await capturar(() => executar(amb, prep, { user: USER_OUTRO }));
    assert.strictEqual(errOutroUser.code, "OPERACAO_NAO_ENCONTRADA");
    assert.strictEqual(errOutroUser.status, 404);
    const errOutraConta = await capturar(() => executar(amb, prep, { conta: CONTA_SH }));
    assert.strictEqual(errOutraConta.code, "OPERACAO_NAO_ENCONTRADA");
    const errInexistente = await capturar(() => amb.operacoes.executar({
      user: USER, contaResolvida: CONTA_ML, operacaoId: 999, fingerprint: prep.fingerprint, idempotencyKey: "idem-x-0001",
    }));
    assert.strictEqual(errInexistente.code, "OPERACAO_NAO_ENCONTRADA");
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);

    // idempotencyKey inválida
    for (const key of [undefined, "", "curta", "x".repeat(101), "com espaco 123", "a.b.c.d.e.f"]) {
      const err = await capturar(() => executar(amb, prep, { idempotencyKey: key }));
      assert.ok(err instanceof CuponsError);
      assert.strictEqual(err.code, "PARAMETRO_INVALIDO", `key ${JSON.stringify(key)}`);
      assert.strictEqual(err.campo, "idempotencyKey");
    }
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);

    // Fingerprint errado → OPERACAO_DIVERGENTE, sem claim, linha segue preparado.
    const errFp = await capturar(() => executar(amb, prep, { fingerprint: "0".repeat(64) }));
    assert.strictEqual(errFp.code, "OPERACAO_DIVERGENTE");
    assert.strictEqual(errFp.status, 409);
    assert.strictEqual(amb.db.tabela[0].status, "preparado", "fingerprint errado não mata a operação");
    assert.strictEqual(amb.db.tabela[0].idempotency_key, null);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);

    // Expiração: avança 10 min + 1 ms → OPERACAO_EXPIRADA, linha vira expirado.
    amb.db.avancarMs(PREPARO_TTL_MS + 1);
    const errExp = await capturar(() => executar(amb, prep));
    assert.strictEqual(errExp.code, "OPERACAO_EXPIRADA");
    assert.strictEqual(errExp.status, 409);
    assert.strictEqual(amb.db.tabela[0].status, "expirado");
    assert.strictEqual(amb.db.tabela[0].idempotency_key, null);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);

    // Estado ao vivo mudou entre preparar e executar → divergente sem chamar adaptador.executar.
    const cupom = cupomMl({ id: "C-MLB20", status_exibicao: "agendado" });
    const amb2 = montarAmbiente({ meli: { cupons: [cupom] } });
    amb2.db.inserir({
      user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
      status: "concluido", alvo_id: "C-MLB20", fingerprint: "x",
    });
    const prep2 = await amb2.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "editar", cupomId: "C-MLB20", valores: { nome: "Novo" },
    });
    amb2.meli.estado.cupons.set("C-MLB20", cupomMl({ id: "C-MLB20", nome: "Mudou por fora", status_exibicao: "agendado" }));
    const errDiv = await capturar(() => executar(amb2, prep2, { idempotencyKey: "idem-div-0001" }));
    assert.strictEqual(errDiv.code, "OPERACAO_DIVERGENTE");
    assert.strictEqual(errDiv.status, 409);
    const rowDiv = amb2.db.tabela.find((r) => r.id === prep2.operacaoId);
    assert.strictEqual(rowDiv.status, "divergente");
    assert.strictEqual(rowDiv.erro_codigo, "OPERACAO_DIVERGENTE");
    assert.strictEqual(amb2.meli.estado.chamadas.executar.length, 0, "divergente não chama adaptador.executar");

    // Estado mudou para status sem a ação (ativo → encerrado) → divergente sem enviar.
    const ativo = cupomMl({ id: "C-MLB21", status_exibicao: "ativo" });
    const amb3 = montarAmbiente({ meli: { cupons: [ativo] } });
    amb3.db.inserir({
      user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
      status: "concluido", alvo_id: "C-MLB21", fingerprint: "x",
    });
    const prep3 = await amb3.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "encerrar", cupomId: "C-MLB21", valores: {},
    });
    amb3.meli.estado.cupons.set("C-MLB21", cupomMl({ id: "C-MLB21", status_exibicao: "encerrado" }));
    const errDiv2 = await capturar(() => executar(amb3, prep3, { idempotencyKey: "idem-div-0002" }));
    assert.strictEqual(errDiv2.code, "OPERACAO_DIVERGENTE");
    assert.strictEqual(amb3.meli.estado.chamadas.executar.length, 0);
    console.log("  ✓ outro user/conta/inexistente → NAO_ENCONTRADA; expirada; fingerprint errado; estado mudou → divergente sem enviar");
  }

  // ── 9. claim concorrente + índice 1 executando por (conta, ação) ──────────
  console.log("\n▸ 9. claim concorrente: 2 executar em paralelo → 1 chamada ao adaptador");
  {
    const amb = montarAmbiente();
    const prep = await prepararOk(amb);
    let liberar;
    const trava = new Promise((resolve) => { liberar = resolve; });
    amb.meli.estado.impl.executar = async () => {
      await trava;
      return { cupomId: "C-MLB900", cupom: cupomMl({ id: "C-MLB900", status_exibicao: "agendado" }), avisos: [] };
    };
    const todos = Promise.allSettled([
      executar(amb, prep, { idempotencyKey: "idem-par-0001" }),
      executar(amb, prep, { idempotencyKey: "idem-par-0001" }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    liberar();
    const resultados = await todos;
    const sucessos = resultados.filter((r) => r.status === "fulfilled");
    const falhas = resultados.filter((r) => r.status === "rejected");
    assert.strictEqual(sucessos.length, 1, "exatamente 1 executar vence");
    assert.strictEqual(falhas.length, 1, "o outro perde");
    assert.strictEqual(falhas[0].reason.code, "OPERACAO_EM_ANDAMENTO");
    assert.strictEqual(falhas[0].reason.status, 409);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1, "adaptador.executar 1x");
    assert.strictEqual(amb.db.tabela[0].status, "concluido");

    // Índice único parcial: outra operação da mesma conta+ação com status executando → 23505 → EM_ANDAMENTO.
    const amb2 = montarAmbiente();
    amb2.db.inserir({
      id: 500, user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
      alvo_id: null, status: "executando", idempotency_key: "idem-outra-0001", claim_token: "tok",
      fingerprint: "x", entrada_json: {}, expira_em: new Date(amb2.db.estado.agora + PREPARO_TTL_MS),
    });
    const prep2 = await prepararOk(amb2);
    const errVoo = await capturar(() => executar(amb2, prep2, { idempotencyKey: "idem-voo-0001" }));
    assert.strictEqual(errVoo.code, "OPERACAO_EM_ANDAMENTO");
    assert.strictEqual(amb2.meli.estado.chamadas.executar.length, 0);
    console.log("  ✓ 2 executar em paralelo: 1 sucesso e 1 OPERACAO_EM_ANDAMENTO, adaptador 1x; 23505 → EM_ANDAMENTO");
  }

  // ── 9b. recuperação de 'executando' órfã (lease 15 min) ────────────────────
  console.log("\n▸ 9b. 'executando' órfã: >15 min → incerto (nunca reenvia); recente continua bloqueando");
  {
    assert.strictEqual(EXECUCAO_LEASE_MIN, 15, "lease exportado = 15 minutos");

    // A) órfã velha vira incerto e o novo executar da mesma conta+ação segue.
    const amb = montarAmbiente();
    const orfa = amb.db.inserir({
      id: 700, user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
      alvo_id: null, status: "executando", idempotency_key: "idem-orfa-0001", claim_token: "tok-orfa",
      fingerprint: "x", entrada_json: {}, expira_em: new Date(amb.db.estado.agora + PREPARO_TTL_MS),
      atualizado_em: new Date(amb.db.estado.agora - (EXECUCAO_LEASE_MIN + 1) * 60 * 1000).toISOString(),
    });
    const prep = await prepararOk(amb);
    const execNovo = await executar(amb, prep, { idempotencyKey: "idem-novo-0001" });
    assert.strictEqual(execNovo.status, "concluido", "novo executar segue após recuperar a órfã");
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1, "só a nova operação chama o adaptador");
    assert.strictEqual(orfa.status, "incerto", "órfã velha vira incerto");
    assert.strictEqual(orfa.erro_codigo, "EXECUCAO_INTERROMPIDA");
    const replayOrfa = await capturar(() => amb.operacoes.executar({
      user: USER, contaResolvida: CONTA_ML, operacaoId: orfa.id, fingerprint: orfa.fingerprint,
      idempotencyKey: "idem-orfa-0001",
    }));
    assert.ok(replayOrfa instanceof CuponsError);
    assert.strictEqual(replayOrfa.code, "ESCRITA_INCERTA");
    assert.strictEqual(replayOrfa.status, 504);
    assert.strictEqual(replayOrfa.operacaoId, orfa.id);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1, "replay da órfã não reenvia");

    // B) replay direto da órfã velha (1ª chamada) já devolve o 504 de incerto.
    const ambB = montarAmbiente();
    const orfaB = ambB.db.inserir({
      id: 710, user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
      alvo_id: null, status: "executando", idempotency_key: "idem-orfa-0002", claim_token: "tok-orfa",
      fingerprint: "x", entrada_json: {}, expira_em: new Date(ambB.db.estado.agora + PREPARO_TTL_MS),
      atualizado_em: new Date(ambB.db.estado.agora - (EXECUCAO_LEASE_MIN + 5) * 60 * 1000).toISOString(),
    });
    const replayDireto = await capturar(() => ambB.operacoes.executar({
      user: USER, contaResolvida: CONTA_ML, operacaoId: orfaB.id, fingerprint: orfaB.fingerprint,
      idempotencyKey: "idem-orfa-0002",
    }));
    assert.strictEqual(replayDireto.code, "ESCRITA_INCERTA");
    assert.strictEqual(replayDireto.status, 504);
    assert.strictEqual(replayDireto.operacaoId, orfaB.id);
    assert.strictEqual(orfaB.status, "incerto");
    assert.strictEqual(orfaB.erro_codigo, "EXECUCAO_INTERROMPIDA");
    assert.strictEqual(ambB.meli.estado.chamadas.executar.length, 0);

    // C) órfã recente (<15 min) continua bloqueando com OPERACAO_EM_ANDAMENTO.
    const ambC = montarAmbiente();
    const orfaC = ambC.db.inserir({
      id: 720, user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
      alvo_id: null, status: "executando", idempotency_key: "idem-orfa-0003", claim_token: "tok-orfa",
      fingerprint: "x", entrada_json: {}, expira_em: new Date(ambC.db.estado.agora + PREPARO_TTL_MS),
      atualizado_em: new Date(ambC.db.estado.agora - (EXECUCAO_LEASE_MIN - 1) * 60 * 1000).toISOString(),
    });
    const prepC = await prepararOk(ambC);
    const errNovoC = await capturar(() => executar(ambC, prepC, { idempotencyKey: "idem-novo-0003" }));
    assert.strictEqual(errNovoC.code, "OPERACAO_EM_ANDAMENTO");
    assert.strictEqual(errNovoC.status, 409);
    assert.strictEqual(orfaC.status, "executando", "órfã recente NÃO é recuperada");
    assert.strictEqual(orfaC.erro_codigo, null);
    assert.strictEqual(ambC.meli.estado.chamadas.executar.length, 0);
    const replayRecente = await capturar(() => ambC.operacoes.executar({
      user: USER, contaResolvida: CONTA_ML, operacaoId: orfaC.id, fingerprint: orfaC.fingerprint,
      idempotencyKey: "idem-orfa-0003",
    }));
    assert.strictEqual(replayRecente.code, "OPERACAO_EM_ANDAMENTO");
    console.log("  ✓ órfã >15min → incerto/EXECUCAO_INTERROMPIDA libera novo executar; replay → 504 incerto; recente <15min bloqueia");
  }

  // ── 10. criar com existeIgual → CUPOM_JA_EXISTE sem enviar ─────────────────
  console.log("\n▸ 10. criar com existeIgual → CUPOM_JA_EXISTE sem chamar adaptador.executar");
  {
    const amb = montarAmbiente({ meli: { existeIgual: true } });
    const prep = await prepararOk(amb);
    const err = await capturar(() => executar(amb, prep, { idempotencyKey: "idem-existe-0001" }));
    assert.strictEqual(err.code, "CUPOM_JA_EXISTE");
    assert.strictEqual(err.status, 409);
    assert.strictEqual(amb.meli.estado.chamadas.existeIgual.length, 1);
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0, "não envia criação duplicada");
    const row = amb.db.tabela[0];
    assert.strictEqual(row.status, "falhou");
    assert.strictEqual(row.erro_codigo, "CUPOM_JA_EXISTE");
    assert.strictEqual(row.resultado_json.code, "CUPOM_JA_EXISTE");

    // Replay da mesma chave devolve o mesmo erro sem reenviar.
    const replayErr = await capturar(() => executar(amb, prep, { idempotencyKey: "idem-existe-0001" }));
    assert.strictEqual(replayErr.code, "CUPOM_JA_EXISTE");
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 0);
    console.log("  ✓ existeIgual true → 409 CUPOM_JA_EXISTE, status falhou, 0 enviado; replay idem");
  }

  // ── 11. ESCRITA_INCERTA → incerto, 504 com operacaoId, replay não reenvia ─
  console.log("\n▸ 11. ESCRITA_INCERTA → status incerto, erro 504 com operacaoId, replay não reenvia");
  {
    const amb = montarAmbiente();
    amb.meli.estado.impl.executar = () => { throw erroCupons("ESCRITA_INCERTA"); };
    const prep = await prepararOk(amb);
    const err = await capturar(() => executar(amb, prep, { idempotencyKey: "idem-incerto-0001" }));
    assert.ok(err instanceof CuponsError);
    assert.strictEqual(err.code, "ESCRITA_INCERTA");
    assert.strictEqual(err.status, 504);
    assert.strictEqual(err.operacaoId, prep.operacaoId, "erro carrega operacaoId para o 504");
    assert.strictEqual(err.toJSON().operacaoId, undefined, "toJSON do modelo intocado; controller adiciona");
    const row = amb.db.tabela[0];
    assert.strictEqual(row.status, "incerto");
    assert.strictEqual(row.erro_codigo, "ESCRITA_INCERTA");
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1);

    const replayErr = await capturar(() => executar(amb, prep, { idempotencyKey: "idem-incerto-0001" }));
    assert.strictEqual(replayErr.code, "ESCRITA_INCERTA");
    assert.strictEqual(replayErr.status, 504);
    assert.strictEqual(replayErr.operacaoId, prep.operacaoId);
    const replayOutraChave = await capturar(() => executar(amb, prep, { idempotencyKey: "idem-incerto-0002" }));
    assert.strictEqual(replayOutraChave.code, "ESCRITA_INCERTA");
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1, "nunca reenvia após incerto");
    console.log("  ✓ incerto: status incerto, 504 operacaoId; replay (mesma/outra chave) não reenvia");
  }

  // ── 12. recusa do marketplace → falhou + replay do mesmo erro ────────────
  console.log("\n▸ 12. recusa do adaptador → falhou com erro_codigo e replay do mesmo erro");
  {
    const amb = montarAmbiente();
    amb.meli.estado.impl.executar = () => {
      throw erroCupons("ML_RECUSOU", { dica: "Confira o orçamento." });
    };
    const prep = await prepararOk(amb);
    const err = await capturar(() => executar(amb, prep, { idempotencyKey: "idem-recusa-0001" }));
    assert.strictEqual(err.code, "ML_RECUSOU");
    assert.strictEqual(err.status, 422);
    assert.strictEqual(err.dica, "Confira o orçamento.");
    const row = amb.db.tabela[0];
    assert.strictEqual(row.status, "falhou");
    assert.strictEqual(row.erro_codigo, "ML_RECUSOU");
    assert.strictEqual(row.resultado_json.code, "ML_RECUSOU");
    assert.strictEqual(row.resultado_json.dica, "Confira o orçamento.");
    const replay = await capturar(() => executar(amb, prep, { idempotencyKey: "idem-recusa-0001" }));
    assert.strictEqual(replay.code, "ML_RECUSOU");
    assert.strictEqual(replay.dica, "Confira o orçamento.");
    assert.strictEqual(amb.meli.estado.chamadas.executar.length, 1);
    console.log("  ✓ ML_RECUSOU → falhou + dica segura; replay devolve o mesmo erro sem reenviar");
  }

  // ── 13. schema indisponível ────────────────────────────────────────────────
  console.log("\n▸ 13. falha do schema/banco → SCHEMA_INDISPONIVEL (503)");
  {
    const amb = montarAmbiente({ dbOpcoes: { agoraMs: Date.parse("2026-12-22T12:00:00.000Z") } });
    amb.db.estado.falharDdl = true;
    const err = await capturar(() => amb.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "criar", valores: entradaCriar(),
    }));
    assert.strictEqual(err.code, "SCHEMA_INDISPONIVEL");
    assert.strictEqual(err.status, 503);
    assert.strictEqual(amb.meli.estado.chamadas.validar.length, 0);

    const amb2 = montarAmbiente({ ensureSchema: async () => { throw new Error("sem schema"); } });
    const err2 = await capturar(() => amb2.operacoes.idsCriadosPelaVenforce(48));
    assert.strictEqual(err2.code, "SCHEMA_INDISPONIVEL");
    assert.strictEqual(err2.status, 503);
    console.log("  ✓ DDL/ensure falhando → 503 SCHEMA_INDISPONIVEL");
  }

  // ── 14. nenhuma resposta/log contém token, access_token, stack ou corpo cru ─
  console.log("\n▸ 14. resposta/log/resultado sem token, access_token, stack ou corpo cru");
  {
    const TOKEN = "TOKEN-SUPER-SECRETO-1234567890";
    const CORPO = "CORPO_CRU_DO_MARKETPLACE_NAO_VAZAR";
    const amb = montarAmbiente();
    const cupomSujo = {
      ...cupomMl({ id: "C-MLB30", nome: "Cupom", status_exibicao: "ativo" }),
      access_token: TOKEN,
      token: TOKEN,
      stack: `Error: ${CORPO}\n at x.js:1:1`,
      corpo_cru: CORPO,
    };
    amb.db.inserir({
      user_id: 7, cliente_id: 7, cliente_conta_id: 48, marketplace: "meli", acao: "criar",
      status: "concluido", alvo_id: "C-MLB30", fingerprint: "x",
    });
    amb.meli.estado.cupons.set("C-MLB30", cupomSujo);
    amb.meli.estado.impl.executar = () => ({
      cupomId: "C-MLB30",
      cupom: cupomSujo,
      avisos: ["ok"],
    });
    const prep = await amb.operacoes.preparar({
      user: USER, contaResolvida: CONTA_ML, acao: "encerrar", cupomId: "C-MLB30", valores: {},
    });
    const exec = await executar(amb, prep, { idempotencyKey: "idem-limpo-0001" });
    const replay = await executar(amb, prep, { idempotencyKey: "idem-limpo-0001" });
    const tudo = JSON.stringify({ prep, exec, replay, logs: amb.logs, resultado: amb.db.tabela.find((r) => r.id === prep.operacaoId).resultado_json });
    assert.ok(!tudo.includes(TOKEN), "token não pode aparecer em resposta/log/resultado");
    assert.ok(!tudo.includes(CORPO), "corpo cru não pode aparecer em resposta/log/resultado");
    assert.ok(!/access_token/i.test(tudo), "access_token não pode aparecer");
    assert.ok(!/stack/i.test(tudo), "stack não pode aparecer");
    assert.ok(!JSON.stringify(exec.cupom).includes("access_token"), "cupom resultado só whitelist");
    assert.strictEqual(exec.cupom.criado_pela_venforce, true);
    assert.strictEqual(replay.cupom.id, "C-MLB30");

    // Log de auditoria: só ids/ação/código (mesmo em erro inesperado).
    const ambErr = montarAmbiente();
    ambErr.meli.estado.impl.executar = () => {
      const e = new Error(`falha crua ${TOKEN} ${CORPO}`);
      e.access_token = TOKEN;
      e.stack = `Error: ${CORPO} ${TOKEN}`;
      e.raw = { corpo: CORPO, token: TOKEN };
      return Promise.reject(e);
    };
    const prepErr = await prepararOk(ambErr);
    const errGenerico = await capturar(() => executar(ambErr, prepErr, { idempotencyKey: "idem-limpo-0002" }));
    assert.strictEqual(errGenerico.cuponsError, undefined);
    const textoLogs = JSON.stringify(ambErr.logs);
    assert.ok(!textoLogs.includes(TOKEN) && !textoLogs.includes(CORPO), "logs de auditoria sem token/corpo");
    assert.ok(!/access_token|stack/i.test(textoLogs));
    assert.deepStrictEqual(Object.keys(ambErr.logs[ambErr.logs.length - 1].detalhes).sort(), [
      "acaoCupom", "clienteContaId", "code", "marketplace", "operacaoId",
    ]);
    assert.strictEqual(ambErr.logs[ambErr.logs.length - 1].detalhes.code, "ERRO_INTERNO");
    console.log("  ✓ whitelist no resultado/replay remove access_token/stack/corpo cru; logs só ids/ação/código");
  }

  comFlag(undefined);
  console.log("\n✓ cuponsOperacoes: todos os testes passaram");
})().catch((err) => {
  console.error("\nFALHOU:", (err && err.stack) || err);
  process.exit(1);
});
