// Ambiente LOCAL da Central de Integrações: PostgreSQL isolado com dados
// sintéticos e um lojista de mentira. Usado pelos testes e pela homologação.
// Nada aqui fala com marketplace: a troca de code e o refresh são funções falsas.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const { GESTORES, SQUADS, criarCenario } = require("./centralIntegracoesCenario.cjs");

const NOME_BANCO = /^\/vf_central_integracoes_(test|homolog)_[a-z0-9_]+$/;
function urlLocal(url) {
  const u = new URL(url || "postgres://ausente/");
  if (!["127.0.0.1", "localhost"].includes(u.hostname) || !NOME_BANCO.test(u.pathname)) throw new Error("LOCAL_ISOLATED_DATABASE_REQUIRED");
  return u;
}

const ENV = {
  SHOPEE_LIVE_REDIRECT_URL: "https://api.invalid/shopee/callback", SHOPEE_LIVE_API_ORIGIN: "https://partner.shopeemobile.com",
  SHOPEE_JORNADA_LINK_BASE: "https://homologacao.invalid/shopee/conectar", SHOPEE_JORNADA_ENABLED: "true",
  SHOPEE_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex"), SHOPEE_LIVE_TRANSPORT: "gateway", SHOPEE_GATEWAY_URL: "https://gateway.invalid",
  SHOPEE_GATEWAY_SECRET: `segredo-falso-${crypto.randomBytes(24).toString("hex")}`,
  SHOPEE_LIVE_REFRESH_WORKER_ENABLED: "true", SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "true", SHOPEE_FECHAMENTO_API_CONTAS: "*",
};
["MARKETING", "ERP", "PRODUTO"].forEach((a, i) => { ENV[`SHOPEE_LIVE_${a}_PARTNER_ID`] = String(2000001 + i); ENV[`SHOPEE_LIVE_${a}_PARTNER_KEY`] = `chave-falsa-${a}`; });

const PESSOAS = { admin: 1, semCarteira: 30, seller: 31, inativo: 32, coordenador: 33, membro: 34 };

// O pool do servidor (config/database) exige SSL. Aqui ele é trocado pelo pool
// local ANTES de qualquer módulo o carregar: nenhum código testado alcança outro banco.
function usarComoPoolDoServidor(pool) {
  const alvo = require.resolve("../../config/database");
  if (require.cache[alvo]) throw new Error("config/database já carregado");
  require.cache[alvo] = { id: alvo, filename: alvo, loaded: true, exports: pool, children: [], paths: [] };
}

async function criarBanco(url) {
  const u = urlLocal(url);
  const adminUrl = new URL(url); adminUrl.pathname = "/postgres";
  const nome = u.pathname.slice(1);
  const adm = new Pool({ connectionString: adminUrl.toString(), max: 1 });
  await adm.query(`DROP DATABASE IF EXISTS "${nome}" WITH (FORCE)`);
  await adm.query(`CREATE DATABASE "${nome}"`);
  await adm.query(`ALTER DATABASE "${nome}" SET timezone TO 'UTC'`);
  await adm.end();
  const pool = new Pool({ connectionString: url, max: 6 });
  usarComoPoolDoServidor(pool);
  // Tabelas-base como em index.js (boot) + as migrations reais que a tela usa.
  await pool.query(`
    CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, nome TEXT NOT NULL DEFAULT '', ativo BOOLEAN NOT NULL DEFAULT true, role TEXT NOT NULL DEFAULT 'user', created_at TIMESTAMP DEFAULT NOW());
    CREATE TABLE clientes (id SERIAL PRIMARY KEY, nome TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, api_key TEXT UNIQUE NOT NULL, ativo BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMP DEFAULT NOW(), merged_into_cliente_id INTEGER);
    CREATE TABLE base_cliente_vinculos (id SERIAL PRIMARY KEY, base_id INTEGER, cliente_id INTEGER, marketplace TEXT, ativo BOOLEAN DEFAULT true, updated_at TIMESTAMP);
    CREATE TABLE ml_tokens (id SERIAL PRIMARY KEY, ml_user_id TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, expires_at TIMESTAMP NOT NULL, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW(),
      cliente_id INTEGER REFERENCES clientes(id), token_status TEXT DEFAULT 'valid', is_primary BOOLEAN DEFAULT false, last_refresh_error TEXT, last_refresh_error_at TIMESTAMP, refresh_failures INTEGER DEFAULT 0, next_refresh_attempt_at TIMESTAMP);
    CREATE TABLE activity_logs (id SERIAL PRIMARY KEY, user_id INTEGER, user_email TEXT, user_nome TEXT, acao TEXT NOT NULL, detalhes JSONB, ip TEXT, status TEXT, created_at TIMESTAMP DEFAULT NOW());
    CREATE INDEX idx_activity_logs_acao ON activity_logs (acao);`);
  for (const f of ["20260817_cliente_contas_foundation", "20260827_squads_foundation", "20260828_cliente_responsaveis_p24", "20261015_squad_members_funcao_gestor",
    "20261029_shopee_grants", "20261106_shopee_grants_refresh", "20261210_shopee_autorizacao_jornadas"]) {
    await pool.query(fs.readFileSync(path.join(__dirname, "..", "..", "sql", "migrations", `${f}.sql`), "utf8"));
  }
  // Colunas de 20261020_ml_grants_superseded (o resto dela é da unificação de clientes).
  await pool.query("ALTER TABLE ml_tokens ADD COLUMN superseded_by_grant_id INTEGER REFERENCES ml_tokens(id), ADD COLUMN superseded_at TIMESTAMPTZ, ADD COLUMN superseded_reason TEXT");
  return pool;
}

const slug = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");

async function semear(pool, { agora = Date.now() } = {}) {
  const { cifrar, lerChave } = require("../../services/shopee/shopeeTokenCrypto");
  const chave = lerChave(ENV);
  await pool.query("TRUNCATE users, clientes, squads, cliente_contas, ml_tokens, shopee_grants, shopee_autorizacao_jornadas, shopee_autorizacao_jornada_states, activity_logs RESTART IDENTITY CASCADE");
  const q = (s, p) => pool.query(s, p);
  const usuario = (id, nome, role, ativo = true) => q("INSERT INTO users (id,email,password,nome,role,ativo) VALUES ($1,$2,'x',$3,$4,$5)", [id, `u${id}@exemplo.invalid`, nome, role, ativo]);
  await usuario(PESSOAS.admin, "Administração local", "admin");
  await usuario(PESSOAS.semCarteira, "Pessoa sem carteira", "membro");
  await usuario(PESSOAS.seller, "Seller externo", "seller");
  await usuario(PESSOAS.inativo, "Pessoa inativa", "user", false);
  await usuario(PESSOAS.coordenador, "Coordenação Vale", "user");
  for (const s of SQUADS) await q("INSERT INTO squads (id,nome,slug) VALUES ($1,$2,$3)", [s.id, s.nome, slug(s.nome)]);
  for (const g of GESTORES) { await usuario(10 + g.id, g.nome, "user"); await q("INSERT INTO squad_members (squad_id,user_id,funcao) VALUES ($1,$2,'gestor')", [g.squadId, 10 + g.id]); }
  await q("INSERT INTO squad_members (squad_id,user_id,funcao) VALUES (3,$1,'coordenador')", [PESSOAS.coordenador]);
  // Membro comum do Squad Litoral: vê a carteira, mas não responde por ela.
  await usuario(PESSOAS.membro, "Membro Litoral", "user");
  await q("INSERT INTO squad_members (squad_id,user_id,funcao) VALUES (1,$1,'membro')", [PESSOAS.membro]);

  const { contas, clientes } = criarCenario(agora);
  for (const c of clientes) {
    await q("INSERT INTO clientes (id,nome,slug,api_key) VALUES ($1,$2,$3,$4)", [c.id, c.nome, slug(c.nome), `chave-${c.id}`]);
    await q("INSERT INTO cliente_squad_history (cliente_id,squad_id) VALUES ($1,$2)", [c.id, c.squadId]);
    await q("INSERT INTO cliente_responsaveis (cliente_id,user_id,papel) VALUES ($1,$2,'gestor')", [c.id, 10 + c.gestorId]);
  }
  const log = (acao, detalhes, em, status = "sucesso", nome = null) => q("INSERT INTO activity_logs (acao,detalhes,status,user_nome,created_at) VALUES ($1,$2,$3,$4,$5)", [acao, JSON.stringify(detalhes), status, nome, em]);
  for (const c of contas) {
    await q("INSERT INTO cliente_contas (id,cliente_id,marketplace,nome,slug,external_account_id,metadata_json,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [c.id, c.cliente.id, c.marketplace, c.nome, `${slug(c.cliente.nome)}-${c.id}`, c.lojaVinculada, c.marketplace === "meli" && c.lojaNome ? { nickname: c.lojaNome.toUpperCase().replace(/\s+/g, "_") } : {}, c.criadaEm]);
    const j = c.jornada;
    const prova = c.marketplace === "shopee" && c.verificacao;
    let jornadaId = null;
    if (j) {
      const status = j.situacao === "expirada" ? "ativa" : j.situacao;
      jornadaId = (await q(`INSERT INTO shopee_autorizacao_jornadas (token_hash,cliente_conta_id,ambiente,apps,shop_id_esperado,status,criado_por,criado_em,expira_em,loja_confirmada_em,ultimo_acesso_em,concluido_em,revogado_em,motivo_revogacao)
        VALUES ($1,$2,'live',$3,$4,$5,1,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [crypto.randomBytes(32).toString("hex"), c.id, j.apps, j.shopIdEsperado || (prova && status === "concluida" ? c.lojaVinculada : null), status, j.criadoEm, j.expiraEm, null, j.ultimoAcessoEm,
          status === "concluida" ? j.concluidoEm : null, status === "revogada" ? j.expiraEm : null, status === "revogada" ? "revogada_admin" : null])).rows[0].id;
    }
    const etapa = (app, em, resultado) => q("INSERT INTO shopee_autorizacao_jornada_states (jornada_id,state_hash,cliente_conta_id,ambiente,app,emitido_em,expira_em,consumido_em,resultado) VALUES ($1,$2,$3,'live',$4,$5,$5,$5,$6)", [jornadaId, crypto.randomBytes(32).toString("hex"), c.id, app, em, resultado]);
    for (const [app, g] of Object.entries(c.grants)) {
      if (c.marketplace === "shopee") {
        const ctx = { ambiente: "live", app, shopId: Number(g.lojaId) };
        const nasceu = j && new Date(g.autorizadoEm) >= new Date(j.criadoEm) ? g.autorizadoEm : j?.situacao === "concluida" && g.origem === "unificada" ? j.concluidoEm : g.autorizadoEm;
        await q(`INSERT INTO shopee_grants (cliente_conta_id,ambiente,app,shop_id,access_token_enc,refresh_token_enc,access_token_expires_at,status,authorized_at,created_at,last_refresh_at,last_refresh_attempt_at,last_refresh_error)
          VALUES ($1,'live',$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11)`, [c.id, app, g.lojaId, cifrar(`AT-secreto-${c.id}`, { ...ctx, tipo: "access" }, chave), cifrar(`RT-secreto-${c.id}`, { ...ctx, tipo: "refresh" }, chave), g.expiraEm, g.status, nasceu, g.ultimoRefreshEm, g.ultimaTentativaEm, g.ultimoErroRefresh]);
        if (jornadaId && g.origem === "unificada") await etapa(app, nasceu, "GRANT_SALVO");
      } else {
        const falhou = Boolean(g.ultimoErroRefresh);
        await q(`INSERT INTO ml_tokens (ml_user_id,access_token,refresh_token,expires_at,created_at,updated_at,cliente_id,cliente_conta_id,token_status,is_primary,last_refresh_error,last_refresh_error_at,refresh_failures,next_refresh_attempt_at)
          VALUES ($1,'AT-secreto-ml','RT-secreto-ml',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [g.lojaId, g.expiraEm, g.autorizadoEm, falhou ? g.ultimaTentativaEm : g.ultimoRefreshEm, c.cliente.id, c.id, g.status === "revoked" ? "revoked" : falhou ? "error" : "valid", !/Full/.test(c.nome),
            g.ultimoErroRefresh, falhou ? g.ultimaTentativaEm : null, g.falhasRefresh, falhou && g.status !== "revoked" ? new Date(agora + 12 * 60000).toISOString() : null]);
        await log("admin.ml.conectar", { cliente_slug: slug(c.cliente.nome), ml_user_id: g.lojaId, cliente_conta_id: c.id }, g.autorizadoEm);
      }
    }
    if (c.verificacao && c.marketplace === "meli") await log("integracoes.identidade.confirmar", { cliente_conta_id: c.id, loja: c.lojaVinculada, marketplace: "meli" }, c.verificacao.em, "sucesso", "Administração local");
    for (const k of c.conflitos) {
      await log("shopee.autorizacao.conflito", { tipo: k.tipo, fluxo: "jornada", app: k.app, jornada: jornadaId, conta_destino: c.id, shop_id_esperado: k.shopIdEsperado, shop_id_recebido: k.shopIdRecebido, conta_conflitante: k.contaConflitante || null }, k.em, "falha");
      if (jornadaId) await etapa(k.app, k.em, k.tipo);
    }
    if (c.exigeLojaEsperada) await log("shopee.vinculo.corrigir", { caso: "sintetico", operacao: "apply", conta_origem: c.id, conta_destino: 1205, loja: "900107733", loja_esperada_na_origem: c.lojaSugerida }, new Date(agora - 7 * 3600e3).toISOString());
  }
  for (const t of ["users", "clientes", "squads", "cliente_contas"]) await q(`SELECT setval(pg_get_serial_sequence('${t}','id'), 5000)`);
  return { contas, clientes };
}

// Serviços reais sobre o banco local, com o marketplace trocado por funções falsas.
function montarServicos(pool, { env = ENV, logger = { log() {}, warn() {}, error: console.error }, now = Date.now } = {}) {
  const G = require("../../services/shopee/shopeeGrantService");
  const J = require("../../services/shopee/shopeeAutorizacaoJornada");
  const { readLiveConfig } = require("../../services/shopee/shopeeLiveConfig");
  const { createShopeeJornadaController } = require("../../controllers/shopeeJornadaController");
  const { createShopeeController } = require("../../controllers/shopeeController");
  const { criarServico } = require("../../services/integracoesCentral/service");
  const noop = async () => {};
  const o = { db: pool, ensureSchema: noop };
  const chamadas = [];
  const exchange = async (c, a) => { chamadas.push(["troca", c.app, a.shopId]); return { accessToken: "AT-secreto", refreshToken: "RT-secreto", expireIn: 14400 }; };
  const refresh = async (c, a) => { chamadas.push(["refresh", c.app, a.shopId]); return { accessToken: "AT-secreto-novo", refreshToken: "RT-secreto-novo", expireIn: 14400, shopeeRequestId: "req-local" }; };
  const grants = { ...G, validarContaShopee: (id) => G.validarContaShopee(id, pool), statusGrantsLive: (a) => G.statusGrantsLive(a, o), salvarGrantLive: (a) => G.salvarGrantLive(a, o), refreshGrantLive: (a, d) => G.refreshGrantLive(a, { ...d, ...o }) };
  const repo = J.createJornadaRepository(o);
  const readLive = (a) => readLiveConfig(a, env);
  const jornada = createShopeeJornadaController({ repo, grants, readLive, env, logger, exchange });
  const shopee = createShopeeController({ readLive, grants, exchange, refresh, logger, identidade: repo });
  const links = new Map();
  const jornadaComMemoria = { ...jornada, gerarAdminController: (req, res) => jornada.gerarAdminController(req, { ...res, status(c) { res.status(c); return this; }, json(b) { if (b?.ok) links.set(Number(b.clienteContaId), b.link); return res.json(b); } }) };
  const servico = criarServico({ db: pool, env, now, jornada: jornadaComMemoria, renovar: shopee.refreshLiveController, jornadaRepo: repo, logger });

  const falsa = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, set() { return this; }, setHeader() {}, type() { return this; }, send(b) { this.body = b; return this; }, json(b) { this.body = b; return this; } });
  // O lojista abre o último link e autoriza UM app na loja informada.
  async function sellerAutoriza(contaId, loja = null) {
    const link = links.get(Number(contaId));
    if (!link) throw new Error("Gere um link pela Central antes de simular o seller.");
    const conta = (await pool.query("SELECT external_account_id e FROM cliente_contas WHERE id=$1", [contaId])).rows[0];
    const j = (await pool.query("SELECT shop_id_esperado::text s FROM shopee_autorizacao_jornadas WHERE cliente_conta_id=$1 ORDER BY id DESC LIMIT 1", [contaId])).rows[0];
    const c = falsa();
    await jornada.continuarPublicoController({ body: { token: link.split("#t=")[1], confirmarLoja: true }, headers: {}, socket: {} }, c);
    if (c.statusCode !== 200) return c;
    const state = new URL(new URL(c.body.url).searchParams.get("redirect")).searchParams.get("state");
    const r = falsa();
    await jornada.callbackJornada({ headers: {}, socket: {} }, r, { state, code: "code-secreto", shopIdRaw: String(loja || conta.e || j.s) });
    return r;
  }
  return { servico, sellerAutoriza, chamadas, links };
}

module.exports = { ENV, PESSOAS, urlLocal, criarBanco, semear, montarServicos };
