"use strict";
// Configuração do gateway, lida só de variáveis de ambiente.
// - GATEWAY_SHARED_SECRET é obrigatório: sem ele o processo não sobe.
// - SHOPEE_API_ORIGIN é opcional no boot: sem ele /forward responde
//   CONFIG_MISSING, mas /health e /probe/ip funcionam (fase A: descobrir o IP
//   antes de ter o host oficial confirmado).
// - SHOPEE_ALLOWED_PATHS é uma lista exata (sem curinga). Vazia = nada passa.
// - SHOPEE_PATH_POLICY=v2 (opt-in) libera, além da lista exata, paths no formato
//   /api/v2/<modulo>/<funcao> cujo módulo esteja em SHOPEE_ALLOWED_MODULES:
//   GET só para funções de leitura (get_*/search_*), sem confiar que todo GET
//   da Shopee é inofensivo; qualquer outro GET precisa da lista exata. POST só nos módulos de
//   SHOPEE_POST_MODULES. SHOPEE_DENIED_PATHS sempre vence. Sem a variável
//   (ou "exact"), o comportamento é o antigo: só a lista exata.

const MIN_SECRET_LENGTH = 32;
// Só segmentos [A-Za-z0-9_-] separados por "/": sem ".", "%", "\\", "//".
const SAFE_PATH = /^(\/[A-Za-z0-9_-]+)+$/;

function intEnv(env, name, def, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} inválido (inteiro entre ${min} e ${max}).`);
  }
  return n;
}

// Aceita só uma origem pura: protocolo + host (+ porta). Sem path, query,
// fragmento nem credenciais. Em produção, só https.
function parseOrigin(value, name, isProduction) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${name} não é uma URL válida.`);
  }
  const allowedProtocol = u.protocol === "https:" || (!isProduction && u.protocol === "http:");
  if (!allowedProtocol) throw new Error(`${name} precisa ser https${isProduction ? "" : " (http só fora de produção)"}.`);
  if (u.username || u.password) throw new Error(`${name} não pode conter credenciais.`);
  if ((u.pathname && u.pathname !== "/") || u.search || u.hash) throw new Error(`${name} deve ser só a origem (sem path/query).`);
  return u.origin;
}

function parseUrl(value, name, isProduction) {
  const raw = String(value || "").trim();
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${name} não é uma URL válida.`);
  }
  const allowedProtocol = u.protocol === "https:" || (!isProduction && u.protocol === "http:");
  if (!allowedProtocol) throw new Error(`${name} precisa ser https.`);
  if (u.username || u.password) throw new Error(`${name} não pode conter credenciais.`);
  return u.toString();
}

function parseAllowedPaths(value) {
  const list = String(value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const p of list) {
    if (!SAFE_PATH.test(p)) throw new Error(`SHOPEE_ALLOWED_PATHS contém path inválido: ${JSON.stringify(p)}`);
  }
  return new Set(list);
}

// /api/v2/<modulo>/<funcao>: só minúsculas, dígitos e "_"; exatamente 2 segmentos.
const V2_PATH = /^\/api\/v2\/([a-z0-9_]{1,40})\/([a-z0-9_]{1,80})$/;
const MODULE_RE = /^[a-z0-9_]{1,40}$/;
// Funções que a política libera por GET sem lista exata: só nomes de leitura.
const READ_FUNCTION = /^(get|search)_/;

function parseModules(value, name) {
  const list = String(value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const m of list) {
    if (!MODULE_RE.test(m)) throw new Error(`${name} contém módulo inválido: ${JSON.stringify(m)}`);
  }
  return new Set(list);
}

function parsePathPolicy(env) {
  const mode = String(env.SHOPEE_PATH_POLICY || "exact").trim().toLowerCase();
  if (mode !== "exact" && mode !== "v2") throw new Error('SHOPEE_PATH_POLICY deve ser "exact" ou "v2".');
  const modules = parseModules(env.SHOPEE_ALLOWED_MODULES, "SHOPEE_ALLOWED_MODULES");
  const postModules = parseModules(env.SHOPEE_POST_MODULES, "SHOPEE_POST_MODULES");
  if (mode === "v2" && modules.size === 0) throw new Error("SHOPEE_PATH_POLICY=v2 exige SHOPEE_ALLOWED_MODULES.");
  for (const m of postModules) {
    if (!modules.has(m)) throw new Error(`SHOPEE_POST_MODULES contém módulo fora de SHOPEE_ALLOWED_MODULES: ${m}`);
  }
  return Object.freeze({ mode, modules, postModules, denied: parseAllowedPaths(env.SHOPEE_DENIED_PATHS) });
}

// Decide se METHOD+path pode sair. Ordem: negado → lista exata → política v2.
function isPathAllowed(method, path, cfg) {
  const policy = cfg.pathPolicy;
  if (policy && policy.denied.has(path)) return false;
  if (cfg.allowedPaths.has(path)) return true;
  if (!policy || policy.mode !== "v2") return false;
  const m = V2_PATH.exec(path);
  if (!m || !policy.modules.has(m[1])) return false;
  if (method === "GET") return READ_FUNCTION.test(m[2]);
  return method === "POST" && policy.postModules.has(m[1]);
}

function loadConfig(env = process.env) {
  const isProduction = String(env.NODE_ENV || "").trim().toLowerCase() === "production";
  const secret = String(env.GATEWAY_SHARED_SECRET || "");
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`GATEWAY_SHARED_SECRET ausente ou curto demais (mínimo ${MIN_SECRET_LENGTH} caracteres).`);
  }

  return Object.freeze({
    isProduction,
    secret,
    host: String(env.HOST || "127.0.0.1").trim(),
    port: intEnv(env, "PORT", 8787, { min: 0, max: 65535 }),
    shopeeOrigin: parseOrigin(env.SHOPEE_API_ORIGIN, "SHOPEE_API_ORIGIN", isProduction),
    allowedPaths: parseAllowedPaths(env.SHOPEE_ALLOWED_PATHS),
    pathPolicy: parsePathPolicy(env),
    allowedMethods: new Set(["GET", "POST"]),
    ipProbeUrl: parseUrl(env.IP_PROBE_URL || "https://api.ipify.org", "IP_PROBE_URL", isProduction),
    upstreamTimeoutMs: intEnv(env, "UPSTREAM_TIMEOUT_MS", 10000, { min: 100, max: 60000 }),
    authWindowSeconds: intEnv(env, "AUTH_WINDOW_SECONDS", 60, { min: 5, max: 300 }),
    maxBodyBytes: intEnv(env, "MAX_BODY_BYTES", 64 * 1024, { min: 256, max: 1024 * 1024 }),
    maxResponseBytes: intEnv(env, "MAX_RESPONSE_BYTES", 1024 * 1024, { min: 1024, max: 10 * 1024 * 1024 }),
    maxQueryLength: intEnv(env, "MAX_QUERY_LENGTH", 4096, { min: 64, max: 16384 }),
    maxQueryKeys: 50,
    maxNonces: intEnv(env, "MAX_NONCES", 10000, { min: 10, max: 1000000 }),
    maxInflight: intEnv(env, "MAX_INFLIGHT", 32, { min: 1, max: 1024 }),
  });
}

module.exports = { loadConfig, isPathAllowed, SAFE_PATH, V2_PATH, MIN_SECRET_LENGTH };
