// Autorização unificada Shopee: UM link por Conta que orquestra, em sequência,
// as autorizações individuais dos apps LIVE (marketing, erp, produto).
//
// Não é um segundo motor OAuth. Cada etapa usa a MESMA URL oficial assinada
// (buildAuthorizationUrl), o MESMO callback (/shopee/callback), a MESMA troca
// de code (exchangeCodeForToken) e a MESMA persistência (salvarGrantLive) do
// fluxo individual. O que muda é só de onde vem o `state`: aqui ele é
// persistido no PostgreSQL (sobrevive a restart/deploy e vale entre
// instâncias), preso a jornada+Conta+app+ambiente.
//
// Fonte de verdade do progresso = shopee_grants. A jornada só guarda o link
// (hash do token), a Conta, os apps pedidos, a validade e o estado operacional.
// Nenhum token Shopee, code, Partner Key ou state cru é gravado ou logado.
const crypto = require("crypto");
const pool = require("../../config/database");
const { ensureShopeeAutorizacaoJornadasSchema } = require("../schema/schemaEnsure");

const LIVE_APPS_JORNADA = Object.freeze(["marketing", "erp", "produto"]);
// ERP primeiro: é o que o fechamento financeiro usa.
const PRIORIDADE = Object.freeze(["erp", "marketing", "produto"]);
// activity_logs (leitura só por admin): diagnóstico de conflito de loja e
// registro da correção de vínculo (activity_logs, shopee.vinculo.corrigir).
const ACAO_CONFLITO = "shopee.autorizacao.conflito";
const ACAO_CORRECAO_VINCULO = "shopee.vinculo.corrigir";
const ROTULOS = Object.freeze({ erp: "ERP", marketing: "Marketing", produto: "Product" });
const DESCRICOES = Object.freeze({
  erp: "Pedidos e financeiro",
  marketing: "Promoções e marketing",
  produto: "Catálogo de produtos",
});

const TTL_PADRAO_HORAS = 72;
const TTL_MIN_HORAS = 1;
const TTL_MAX_HORAS = 168;
const STATE_TTL_MS = 10 * 60 * 1000;
// Teto de etapas emitidas por jornada (cada clique em "Continuar" emite uma).
const MAX_STATES_POR_JORNADA = 40;
// refresh_token da Shopee vale 30 dias; cada refresh (worker ou manual) entrega
// um novo e grava last_refresh_at; cada (re)autorização grava authorized_at.
// A janela conta a partir do MAIS RECENTE dos dois. Vencido = só o lojista
// resolve. access_token vencido com refresh dentro da janela = "renovavel".
const REFRESH_TOKEN_VALIDADE_MS = 30 * 24 * 60 * 60 * 1000;
// Falhas de refresh que só uma nova autorização do lojista resolve.
const ERRO_EXIGE_REAUTORIZACAO = /TOKEN_ILEGIVEL|:(error_auth|error_permission|invalid_refresh_token|error_invalid_refresh_token|invalid_acceess_token|invalid_access_token)\b/i;
// A loja desligou o aplicativo na própria Shopee: o refresh nunca mais passa,
// mesmo com o refresh_token no prazo. Código exato gravado por codigoFalha().
const ERRO_LOJA_DESVINCULADA = /:shop_no_linked$/i;
const SEGREDO_RE = /^[A-Za-z0-9_-]{43}$/;

class JornadaError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = "JornadaError";
    this.code = code;
    this.status = status;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, status: this.status };
  }
}

// Mensagens fixas e sem jargão: podem ir para a página do lojista.
const ERROS = Object.freeze({
  LINK_INVALIDO: [404, "Este link de autorização não é válido. Peça um novo link à VenForce."],
  LINK_EXPIRADO: [410, "Este link de autorização expirou. Peça um novo link à VenForce."],
  LINK_REVOGADO: [410, "Este link de autorização foi cancelado. Peça um novo link à VenForce."],
  LINK_CONCLUIDO: [409, "Esta loja já concluiu as autorizações deste link."],
  JORNADA_CONCORRENTE: [409, "Outro link unificado desta Conta foi gerado agora. Atualize e tente de novo."],
  LIMITE_ETAPAS: [429, "Muitas tentativas com este link. Peça um novo link à VenForce."],
  APP_INVALIDO: [400, "App Shopee inválido."],
  VALIDADE_INVALIDA: [400, `Validade inválida: use de ${TTL_MIN_HORAS} a ${TTL_MAX_HORAS} horas.`],
  SHOP_ID_INVALIDO: [400, "shop_id esperado inválido."],
  LOJA_ESPERADA_OBRIGATORIA: [409, "Esta conta passou por uma correção de vínculo. Gere o link unificado informando o Shop ID da loja esperada."],
  CONTA_INVALIDA: [400, "clienteContaId inválido."],
});

function erro(code) {
  const [status, msg] = ERROS[code];
  return new JornadaError(code, msg, status);
}

function gerarSegredo() {
  return crypto.randomBytes(32).toString("base64url");
}

function hashSegredo(valor) {
  return crypto.createHash("sha256").update(String(valor), "utf8").digest("hex");
}

function segredoValido(valor) {
  return typeof valor === "string" && SEGREDO_RE.test(valor);
}

function contaIdValido(valor) {
  const n = Number(valor);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function shopIdValido(valor) {
  if (valor === undefined || valor === null || valor === "") return null;
  const s = String(valor).trim();
  if (!/^[1-9]\d{0,15}$/.test(s)) return undefined;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : undefined;
}

// ── Configuração ──────────────────────────────────────────────────────────
// SHOPEE_JORNADA_TTL_HORAS        validade padrão do link (72; 1..168)
// SHOPEE_JORNADA_LINK_BASE        URL https da página pública (sem query/hash).
//                                 Ausente: <origem do SHOPEE_LIVE_REDIRECT_URL>/shopee/conectar
//                                 (a página fica na MESMA API do callback).
// SHOPEE_JORNADA_AUTO_AVANCAR     "true": depois de um callback bem-sucedido a
//                                 página segue sozinha para a próxima etapa.
//                                 Padrão desligado até homologar com a Shopee.
function lerUrlHttps(raw) {
  const v = String(raw || "").trim();
  if (!v) return "";
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return "";
    return u.toString();
  } catch {
    return "";
  }
}

// SHOPEE_JORNADA_ENABLED         "true" liga a autorização unificada para TODAS
//                                 as Contas Shopee elegíveis. Qualquer outro
//                                 valor/ausente = desligada (desligamento de
//                                 emergência: gerar, abrir link e callback de
//                                 etapa param; revogar e consultar seguem).
// SHOPEE_JORNADA_CLIENT_IP_HEADER header com o IP do cliente para o rate limit
//                                 por IP (padrão "true-client-ip", posto pelo
//                                 Cloudflare na frente do Render). "none" desliga
//                                 o limite por IP. X-Forwarded-For NUNCA é usado:
//                                 o Render só acrescenta, o cliente forja.
function jornadaHabilitada(env = process.env) {
  return String(env.SHOPEE_JORNADA_ENABLED || "").trim().toLowerCase() === "true";
}

function lerHeaderIp(env = process.env) {
  const v = String(env.SHOPEE_JORNADA_CLIENT_IP_HEADER || "true-client-ip").trim().toLowerCase();
  if (v === "none") return null;
  // Só nomes de header simples; X-Forwarded-For é recusado mesmo se configurado.
  if (!/^[a-z0-9-]{1,64}$/.test(v) || v === "x-forwarded-for") return "true-client-ip";
  return v;
}

function lerConfigJornada(env = process.env) {
  const ttlRaw = Number(env.SHOPEE_JORNADA_TTL_HORAS);
  const ttlHoras = Number.isInteger(ttlRaw) && ttlRaw >= TTL_MIN_HORAS && ttlRaw <= TTL_MAX_HORAS ? ttlRaw : TTL_PADRAO_HORAS;
  let linkBase = lerUrlHttps(env.SHOPEE_JORNADA_LINK_BASE);
  if (!linkBase) {
    const redirect = lerUrlHttps(env.SHOPEE_LIVE_REDIRECT_URL);
    if (redirect) linkBase = new URL("conectar", redirect).toString();
  }
  return {
    habilitada: jornadaHabilitada(env),
    headerIp: lerHeaderIp(env),
    ttlHoras,
    linkBase,
    autoAvancar: String(env.SHOPEE_JORNADA_AUTO_AVANCAR || "").trim().toLowerCase() === "true",
  };
}

// ── Classificação (pura) ──────────────────────────────────────────────────
// estado: "conectado" | "renovavel" | "reautorizar" | "pendente" | "indisponivel"
//   renovavel   = access_token vencido, refresh_token ainda válido: o worker/
//                 refresh manual resolve sem o lojista. Conta como conectado.
//   reautorizar = só uma nova autorização do lojista resolve.
function classificarApp({ configurado, grant, now = Date.now() }) {
  if (!configurado) return { estado: "indisponivel", motivo: "APP_NAO_CONFIGURADO" };
  if (!grant) return { estado: "pendente", motivo: "SEM_GRANT" };
  if (grant.status !== "active") return { estado: "reautorizar", motivo: "GRANT_REVOGADO" };
  if (grant.refreshTokenPresente === false) return { estado: "reautorizar", motivo: "SEM_REFRESH_TOKEN" };
  if (grant.ultimoErroRefresh && ERRO_EXIGE_REAUTORIZACAO.test(String(grant.ultimoErroRefresh))) {
    return { estado: "reautorizar", motivo: "REFRESH_RECUSADO" };
  }
  if (grant.ultimoErroRefresh && ERRO_LOJA_DESVINCULADA.test(String(grant.ultimoErroRefresh))) {
    return { estado: "reautorizar", motivo: "LOJA_DESVINCULADA" };
  }
  const base = Math.max(
    grant.autorizadoEm ? new Date(grant.autorizadoEm).getTime() || 0 : 0,
    grant.ultimoRefreshEm ? new Date(grant.ultimoRefreshEm).getTime() || 0 : 0
  );
  if (base > 0 && now - base > REFRESH_TOKEN_VALIDADE_MS) return { estado: "reautorizar", motivo: "REFRESH_TOKEN_VENCIDO" };
  if (grant.expirado === true) return { estado: "renovavel", motivo: "ACCESS_TOKEN_VENCIDO" };
  return { estado: "conectado", motivo: null };
}

const CONECTADO = new Set(["conectado", "renovavel"]);
const AUTORIZAVEL = new Set(["pendente", "reautorizar"]);

function estaConectado(estado) {
  return CONECTADO.has(estado);
}

// apps: os da jornada; grants: statusGrantsLive da Conta; configurado(app) → bool.
function resumirApps({ apps = LIVE_APPS_JORNADA, grants = [], configurado, now = Date.now() }) {
  const porApp = new Map(grants.map((g) => [g.app, g]));
  const ordenados = PRIORIDADE.filter((a) => apps.includes(a));
  const lista = ordenados.map((app) => {
    const c = classificarApp({ configurado: Boolean(configurado(app)), grant: porApp.get(app) || null, now });
    return { app, rotulo: ROTULOS[app], descricao: DESCRICOES[app], estado: c.estado, motivo: c.motivo };
  });
  const conectados = lista.filter((x) => estaConectado(x.estado)).length;
  const proximo = lista.find((x) => AUTORIZAVEL.has(x.estado)) || null;
  return {
    apps: lista,
    conectados,
    total: lista.length,
    completo: conectados === lista.length,
    indisponiveis: lista.filter((x) => x.estado === "indisponivel").map((x) => x.app),
    proximoApp: proximo ? proximo.app : null,
  };
}

// ── Repositório ───────────────────────────────────────────────────────────
function usaPool(db) {
  return typeof db.connect === "function" && typeof db.release !== "function";
}

async function transacao(db, fn) {
  const client = usaPool(db) ? await db.connect() : db;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const r = await fn(client);
    await client.query("COMMIT");
    return r;
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (_) { /* conexão pode ter caído */ }
    throw err;
  } finally {
    if (usaPool(db) && typeof client.release === "function") client.release();
  }
}

const COLUNAS = `j.id, j.cliente_conta_id, j.ambiente, j.apps, j.shop_id_esperado, j.status, j.criado_por,
  j.criado_em, j.expira_em, j.loja_confirmada_em, j.ultimo_acesso_em, j.concluido_em,
  j.revogado_em, j.motivo_revogacao, (j.expira_em <= NOW()) AS expirada`;

function mapJornada(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    clienteContaId: Number(r.cliente_conta_id),
    ambiente: r.ambiente,
    apps: Array.isArray(r.apps) ? r.apps : [],
    shopIdEsperado: r.shop_id_esperado != null ? String(r.shop_id_esperado) : null,
    status: r.status,
    expirada: r.expirada === true,
    criadoPor: r.criado_por != null ? Number(r.criado_por) : null,
    criadoEm: r.criado_em,
    expiraEm: r.expira_em,
    lojaConfirmadaEm: r.loja_confirmada_em || null,
    ultimoAcessoEm: r.ultimo_acesso_em || null,
    concluidoEm: r.concluido_em || null,
    revogadoEm: r.revogado_em || null,
    motivoRevogacao: r.motivo_revogacao || null,
  };
}

// Situação pública da jornada: "ativa" | "expirada" | "revogada" | "concluida".
function situacao(j) {
  if (!j) return null;
  if (j.status === "revogada") return "revogada";
  if (j.status === "concluida") return "concluida";
  return j.expirada ? "expirada" : "ativa";
}

function createJornadaRepository({ db = pool, ensureSchema = ensureShopeeAutorizacaoJornadasSchema } = {}) {
  async function pronto() {
    await ensureSchema(db);
  }

  // Cria a jornada e revoga a ativa anterior da Conta na MESMA transação. O
  // token cru só existe no retorno desta função.
  async function criar({ clienteContaId, apps, shopIdEsperado = null, criadoPor = null, ttlHoras }) {
    const contaId = contaIdValido(clienteContaId);
    if (!contaId) throw erro("CONTA_INVALIDA");
    if (!Array.isArray(apps) || !apps.length || apps.some((a) => !LIVE_APPS_JORNADA.includes(a))) throw erro("APP_INVALIDO");
    if (!Number.isInteger(ttlHoras) || ttlHoras < TTL_MIN_HORAS || ttlHoras > TTL_MAX_HORAS) throw erro("VALIDADE_INVALIDA");
    await pronto();
    const token = gerarSegredo();
    try {
      return await transacao(db, async (c) => {
        // Serializa geração/revogação da MESMA Conta (duas abas/admins ao mesmo tempo).
        await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`vf:shopee_jornada:live:${contaId}`]);
        const rev = await c.query(
          `UPDATE shopee_autorizacao_jornadas
              SET status = 'revogada', revogado_em = NOW(), revogado_por = $2,
                  motivo_revogacao = 'substituida', atualizado_em = NOW()
            WHERE cliente_conta_id = $1 AND ambiente = 'live' AND status = 'ativa'
            RETURNING id`,
          [contaId, criadoPor]
        );
        if (rev.rows.length) {
          await c.query(
            `UPDATE shopee_autorizacao_jornada_states SET invalidado_em = NOW(), resultado = COALESCE(resultado, 'JORNADA_REVOGADA')
              WHERE jornada_id = ANY($1::bigint[]) AND consumido_em IS NULL AND invalidado_em IS NULL`,
            [rev.rows.map((r) => r.id)]
          );
        }
        const ins = await c.query(
          `INSERT INTO shopee_autorizacao_jornadas AS j
             (token_hash, cliente_conta_id, ambiente, apps, shop_id_esperado, criado_por, expira_em)
           VALUES ($1, $2, 'live', $3::text[], $4, $5, NOW() + ($6::int * INTERVAL '1 hour'))
           RETURNING ${COLUNAS}`,
          [hashSegredo(token), contaId, apps, shopIdEsperado, criadoPor, ttlHoras]
        );
        return { token, jornada: mapJornada(ins.rows[0]), revogadas: rev.rows.map((r) => Number(r.id)) };
      });
    } catch (err) {
      if (err instanceof JornadaError) throw err;
      if (err && err.code === "23505") throw erro("JORNADA_CONCORRENTE");
      throw err;
    }
  }

  async function buscarPorToken(token, { registrarAcesso = false } = {}) {
    if (!segredoValido(token)) return null;
    await pronto();
    const sql = registrarAcesso
      ? `UPDATE shopee_autorizacao_jornadas AS j SET ultimo_acesso_em = NOW()
          WHERE token_hash = $1 RETURNING ${COLUNAS}`
      : `SELECT ${COLUNAS} FROM shopee_autorizacao_jornadas j WHERE token_hash = $1`;
    const r = await db.query(sql, [hashSegredo(token)]);
    return mapJornada(r.rows[0]);
  }

  async function buscarPorId(id) {
    await pronto();
    const r = await db.query(`SELECT ${COLUNAS} FROM shopee_autorizacao_jornadas j WHERE id = $1`, [id]);
    return mapJornada(r.rows[0]);
  }

  // Mais recente da Conta (qualquer status) — para o painel admin.
  async function buscarUltimaDaConta(clienteContaId) {
    const contaId = contaIdValido(clienteContaId);
    if (!contaId) throw erro("CONTA_INVALIDA");
    await pronto();
    const r = await db.query(
      `SELECT ${COLUNAS} FROM shopee_autorizacao_jornadas j
        WHERE cliente_conta_id = $1 AND ambiente = 'live' ORDER BY criado_em DESC, id DESC LIMIT 1`,
      [contaId]
    );
    return mapJornada(r.rows[0]);
  }

  async function listarAtivas() {
    await pronto();
    const r = await db.query(
      `SELECT ${COLUNAS} FROM shopee_autorizacao_jornadas j WHERE ambiente = 'live' AND status = 'ativa'`
    );
    return r.rows.map(mapJornada);
  }

  async function revogar({ clienteContaId, revogadoPor = null, motivo = "revogada_admin" }) {
    const contaId = contaIdValido(clienteContaId);
    if (!contaId) throw erro("CONTA_INVALIDA");
    await pronto();
    return transacao(db, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`vf:shopee_jornada:live:${contaId}`]);
      const r = await c.query(
        `UPDATE shopee_autorizacao_jornadas
            SET status = 'revogada', revogado_em = NOW(), revogado_por = $2, motivo_revogacao = $3, atualizado_em = NOW()
          WHERE cliente_conta_id = $1 AND ambiente = 'live' AND status = 'ativa'
          RETURNING id`,
        [contaId, revogadoPor, String(motivo).slice(0, 40)]
      );
      if (r.rows.length) {
        await c.query(
          `UPDATE shopee_autorizacao_jornada_states SET invalidado_em = NOW(), resultado = COALESCE(resultado, 'JORNADA_REVOGADA')
            WHERE jornada_id = ANY($1::bigint[]) AND consumido_em IS NULL AND invalidado_em IS NULL`,
          [r.rows.map((x) => x.id)]
        );
      }
      return r.rows.map((x) => Number(x.id));
    });
  }

  async function confirmarLoja(jornadaId) {
    await pronto();
    await db.query(
      `UPDATE shopee_autorizacao_jornadas SET loja_confirmada_em = COALESCE(loja_confirmada_em, NOW()), atualizado_em = NOW()
        WHERE id = $1 AND status = 'ativa'`,
      [jornadaId]
    );
  }

  // Emite o state de UMA etapa (app). Invalida o state em aberto anterior do
  // mesmo app nesta jornada (só o último link de etapa vale).
  async function emitirState({ jornadaId, app, ttlMs = STATE_TTL_MS }) {
    if (!LIVE_APPS_JORNADA.includes(app)) throw erro("APP_INVALIDO");
    await pronto();
    const state = gerarSegredo();
    return transacao(db, async (c) => {
      const jr = await c.query(`SELECT ${COLUNAS} FROM shopee_autorizacao_jornadas j WHERE id = $1 FOR UPDATE`, [jornadaId]);
      const j = mapJornada(jr.rows[0]);
      if (!j) throw erro("LINK_INVALIDO");
      const sit = situacao(j);
      if (sit === "revogada") throw erro("LINK_REVOGADO");
      if (sit === "expirada") throw erro("LINK_EXPIRADO");
      if (sit === "concluida") throw erro("LINK_CONCLUIDO");
      if (!j.apps.includes(app)) throw erro("APP_INVALIDO");
      const n = await c.query("SELECT count(*)::int AS n FROM shopee_autorizacao_jornada_states WHERE jornada_id = $1", [jornadaId]);
      if (n.rows[0].n >= MAX_STATES_POR_JORNADA) throw erro("LIMITE_ETAPAS");
      await c.query(
        `UPDATE shopee_autorizacao_jornada_states SET invalidado_em = NOW(), resultado = COALESCE(resultado, 'SUBSTITUIDO')
          WHERE jornada_id = $1 AND app = $2 AND consumido_em IS NULL AND invalidado_em IS NULL`,
        [jornadaId, app]
      );
      const ins = await c.query(
        `INSERT INTO shopee_autorizacao_jornada_states (jornada_id, state_hash, cliente_conta_id, ambiente, app, expira_em)
         VALUES ($1, $2, $3, 'live', $4, NOW() + ($5::double precision * INTERVAL '1 millisecond'))
         RETURNING id, expira_em`,
        [jornadaId, hashSegredo(state), j.clienteContaId, app, ttlMs]
      );
      return { state, stateId: Number(ins.rows[0].id), expiraEm: ins.rows[0].expira_em, jornada: j };
    });
  }

  async function invalidarState(stateId, resultado = "URL_FALHOU") {
    await db.query(
      `UPDATE shopee_autorizacao_jornada_states SET invalidado_em = NOW(), resultado = $2
        WHERE id = $1 AND consumido_em IS NULL`,
      [stateId, resultado]
    );
  }

  // Consome o state de forma atômica (uma única instrução): replay, callback
  // duplicado e corrida entre instâncias caem em INVALIDO. Expirado também é
  // consumido (não volta a valer).
  // { ok: true, etapa } | { ok: false, motivo: "INVALIDO" | "EXPIRADO", etapa? } | null (não é desta tabela)
  async function consumirState(state) {
    if (!segredoValido(state)) return null;
    await pronto();
    const h = hashSegredo(state);
    const r = await db.query(
      `UPDATE shopee_autorizacao_jornada_states
          SET consumido_em = NOW(),
              resultado = CASE WHEN expira_em <= NOW() THEN 'STATE_EXPIRADO' ELSE resultado END
        WHERE state_hash = $1 AND consumido_em IS NULL AND invalidado_em IS NULL
        RETURNING id, jornada_id, cliente_conta_id, ambiente, app, (expira_em <= NOW()) AS expirado`,
      [h]
    );
    const row = r.rows[0];
    if (!row) {
      const existe = await db.query("SELECT jornada_id FROM shopee_autorizacao_jornada_states WHERE state_hash = $1", [h]);
      if (!existe.rows.length) return null;
      return { ok: false, motivo: "INVALIDO", etapa: { jornadaId: Number(existe.rows[0].jornada_id) } };
    }
    const etapa = {
      stateId: Number(row.id),
      jornadaId: Number(row.jornada_id),
      clienteContaId: Number(row.cliente_conta_id),
      ambiente: row.ambiente,
      app: row.app,
    };
    if (row.expirado) return { ok: false, motivo: "EXPIRADO", etapa };
    return { ok: true, etapa };
  }

  async function registrarResultado(stateId, resultado) {
    await db.query("UPDATE shopee_autorizacao_jornada_states SET resultado = $2 WHERE id = $1", [stateId, String(resultado).slice(0, 60)]);
  }

  // Depois do 1º grant salvo: a loja desta jornada fica fixada.
  async function fixarLoja(jornadaId, shopId) {
    await db.query(
      `UPDATE shopee_autorizacao_jornadas SET shop_id_esperado = COALESCE(shop_id_esperado, $2), atualizado_em = NOW()
        WHERE id = $1`,
      [jornadaId, shopId]
    );
  }

  async function marcarConcluida(jornadaId) {
    await db.query(
      `UPDATE shopee_autorizacao_jornadas SET status = 'concluida', concluido_em = NOW(), atualizado_em = NOW()
        WHERE id = $1 AND status = 'ativa'`,
      [jornadaId]
    );
    await db.query(
      `UPDATE shopee_autorizacao_jornada_states SET invalidado_em = NOW(), resultado = COALESCE(resultado, 'JORNADA_CONCLUIDA')
        WHERE jornada_id = $1 AND consumido_em IS NULL AND invalidado_em IS NULL`,
      [jornadaId]
    );
  }

  // Conta (metadados mínimos) + outra Conta dona da loja, se houver.
  async function buscarConta(clienteContaId) {
    const contaId = contaIdValido(clienteContaId);
    if (!contaId) return null;
    const r = await db.query(
      `SELECT cc.id, cc.marketplace, cc.ativo, cc.external_account_id, cc.nome AS conta_nome,
              c.nome AS cliente_nome, c.ativo AS cliente_ativo
         FROM cliente_contas cc JOIN clientes c ON c.id = cc.cliente_id WHERE cc.id = $1`,
      [contaId]
    );
    return r.rows[0] || null;
  }

  async function lojaEmOutraConta(shopId, clienteContaId) {
    const r = await db.query(
      `SELECT 1 FROM cliente_contas WHERE marketplace = 'shopee' AND external_account_id = $1 AND id <> $2
       UNION ALL
       SELECT 1 FROM shopee_grants WHERE ambiente = 'live' AND shop_id = $3 AND cliente_conta_id <> $2
       LIMIT 1`,
      [String(shopId), clienteContaId, shopId]
    );
    return r.rows.length > 0;
  }

  // Diagnóstico INTERNO de uma autorização recusada por causa da loja: quem é
  // a Conta de destino, o que se esperava, o que veio e quem já tem a loja.
  // Nunca recebe token, code, state ou link; nunca vai para a página pública.
  // Falhar aqui não muda a recusa.
  async function registrarConflito({ tipo, fluxo, app, jornadaId = null, clienteContaId, shopIdEsperado = null, shopIdRecebido }) {
    try {
      await db.query(
        `INSERT INTO activity_logs (acao, detalhes, status)
         SELECT $1, jsonb_build_object('tipo', $2::text, 'fluxo', $3::text, 'app', $4::text, 'jornada', $5::bigint, 'conta_destino', $6::int,
                  'shop_id_esperado', $7::text, 'shop_id_recebido', $8::text, 'conta_conflitante', (
                    SELECT min(id) FROM (
                      SELECT id FROM cliente_contas WHERE marketplace = 'shopee' AND external_account_id = $8 AND id <> $6
                      UNION ALL
                      SELECT cliente_conta_id FROM shopee_grants WHERE ambiente = 'live' AND shop_id::text = $8 AND cliente_conta_id <> $6
                    ) donos)), 'falha'`,
        [ACAO_CONFLITO, tipo, fluxo, app, jornadaId, clienteContaId, shopIdEsperado === null ? null : String(shopIdEsperado), String(shopIdRecebido)]
      );
    } catch (err) {
      console.error(`[shopee-jornada] diagnóstico de conflito não gravado: ${(err && err.code) || "ERRO"}`);
    }
  }

  async function listarConflitos(clienteContaId, limite = 5) {
    const r = await db.query(
      `SELECT detalhes, created_at AT TIME ZONE current_setting('TimeZone') AS em FROM activity_logs
        WHERE acao = $1 AND detalhes->>'conta_destino' = $2 ORDER BY id DESC LIMIT $3`,
      [ACAO_CONFLITO, String(clienteContaId), limite]
    );
    return r.rows.map(({ detalhes: d, em }) => ({
      em, tipo: d.tipo, fluxo: d.fluxo, app: d.app, jornadaId: d.jornada,
      shopIdEsperado: d.shop_id_esperado, shopIdRecebido: d.shop_id_recebido, contaConflitante: d.conta_conflitante,
    }));
  }

  // Conta que PERDEU a loja numa correção de vínculo e ainda não tem outra: a
  // próxima autorização precisa dizer qual loja é a esperada, senão qualquer
  // loja livre entraria nela. null = conta comum.
  async function lojaDeRecuperacao(clienteContaId) {
    const r = await db.query(
      `SELECT l.detalhes->>'loja_esperada_na_origem' AS loja FROM activity_logs l
         JOIN cliente_contas cc ON cc.id = $2 AND cc.external_account_id IS NULL
        WHERE l.acao = $1 AND l.status = 'sucesso' AND l.detalhes->>'operacao' = 'apply' AND l.detalhes->>'conta_origem' = $2::text
        ORDER BY l.id DESC LIMIT 1`,
      [ACAO_CORRECAO_VINCULO, clienteContaId]
    );
    return r.rows[0] ? { lojaSugerida: r.rows[0].loja || null } : null;
  }

  return {
    registrarConflito,
    listarConflitos,
    lojaDeRecuperacao,
    criar,
    buscarPorToken,
    buscarPorId,
    buscarUltimaDaConta,
    listarAtivas,
    revogar,
    confirmarLoja,
    emitirState,
    invalidarState,
    consumirState,
    registrarResultado,
    fixarLoja,
    marcarConcluida,
    buscarConta,
    lojaEmOutraConta,
  };
}

module.exports = {
  createJornadaRepository,
  classificarApp,
  resumirApps,
  estaConectado,
  lerConfigJornada,
  jornadaHabilitada,
  lerHeaderIp,
  situacao,
  gerarSegredo,
  hashSegredo,
  segredoValido,
  contaIdValido,
  shopIdValido,
  JornadaError,
  ERROS,
  LIVE_APPS_JORNADA,
  PRIORIDADE,
  ROTULOS,
  DESCRICOES,
  STATE_TTL_MS,
  TTL_PADRAO_HORAS,
  TTL_MIN_HORAS,
  TTL_MAX_HORAS,
  MAX_STATES_POR_JORNADA,
  REFRESH_TOKEN_VALIDADE_MS,
};
