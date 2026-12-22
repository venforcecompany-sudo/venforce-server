// server/services/cupons/cuponsOperacoes.js
// Operações de ESCRITA de cupons (ML + Shopee) em dois passos:
//   preparar() → valida, relê o cupom ao vivo, calcula fingerprint e grava
//                uma linha 'preparado' em cupons_operacoes (expira em 10 min).
//   executar() → confere dono/conta, replay por idempotencyKey, expiração,
//                fingerprint, claim atômico, relê ao vivo de novo, bloqueia
//                duplicidade na criação, chama o adaptador UMA vez e grava o
//                desfecho (concluido / falhou / incerto / divergente).
//
// O repositório é SQL parametrizado. O schema de cupons_operacoes é garantido
// como proteção via ensureCuponsOperacoesSchema (falha → SCHEMA_INDISPONIVEL).
// Adaptadores de escrita são consumidos por injeção (`adaptadores: {meli, shopee}`)
// com default PREGUIÇOSO (require só na 1ª requisição de verdade).
//
// Nunca logar/gravar token, corpo cru do marketplace ou stack: resultado_json
// é whitelist (cupom canônico + cupomId + avisos ou erro seguro).
const crypto = require("crypto");
const {
  CuponsError,
  ERROS,
  AUDIENCIAS_EXCLUSIVAS,
  escritaHabilitada,
  aplicarRegraEscritaMl,
} = require("./cuponsModelo");

const ACOES_OPERACAO = Object.freeze(["criar", "editar", "encerrar", "excluir"]);
const REGEX_CUPOM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REGEX_IDEMPOTENCY = /^[A-Za-z0-9_-]{8,100}$/;
const PREPARO_TTL_MS = 10 * 60 * 1000;
// Lease da execução: linha 'executando' sem finalização por mais de 15 min
// (processo caiu/deploy entre o claim e o finalizar) vira 'incerto' — nunca
// reenvia, e libera o índice único em voo para a mesma conta+ação.
const EXECUCAO_LEASE_MIN = 15;

const CHAVES_ESTADO_VISTO = Object.freeze([
  "id", "status_exibicao", "nome", "codigo", "tipo", "valor", "desconto_maximo",
  "valor_minimo", "orcamento", "limite_usos", "inicio", "fim", "audiencia",
  "criado_pela_plataforma", "exclusivo_minha_pagina",
]);

// Whitelist do cupom canônico que pode ser gravado em resultado_json.
const CHAVES_CUPOM_RESULTADO = Object.freeze([
  "marketplace", "id", "nome", "codigo", "publico", "escopo", "tipo", "valor",
  "desconto_maximo", "valor_minimo", "orcamento", "saldo", "desconto_concedido",
  "usos", "limite_usos",
  "inicio", "fim", "status_origem", "status_exibicao", "criado_pela_plataforma",
  "audiencia", "audiencia_origem", "audiencia_bruta", "exclusivo_minha_pagina",
  "aplicacao", "renovacao_automatica", "todos_anuncios", "somente_leitura",
  "motivo_somente_leitura", "acoes", "itens_total", "detalhe_completo",
  "criado_pela_venforce", "exclusivo", "confirmacao_reforcada",
]);

const AVISO_RISCO_EXCLUSIVO =
  "Cupom exclusivo (seguidores, carrinho abandonado etc.): a alteração afeta compradores reais.";
const AVISO_RENOVACAO_INTERROMPE = "Encerrar/excluir interrompe a renovação automática.";
const AVISO_RENOVACAO_GENERICO =
  "Se este cupom tiver renovação automática, encerrar/excluir a interrompe.";

const SQL_INSERT = `INSERT INTO cupons_operacoes
  (user_id, user_email, cliente_id, cliente_conta_id, marketplace, acao, alvo_id,
   entrada_json, estado_visto_json, fingerprint, status, expira_em)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, 'preparado', $11)
RETURNING id`;

const SQL_SELECT_OP = `SELECT *, (expira_em <= NOW()) AS expirada
  FROM cupons_operacoes WHERE id = $1 LIMIT 1`;

const SQL_MARCAR_EXPIRADA = `UPDATE cupons_operacoes
   SET status = 'expirado',
       erro_codigo = COALESCE(erro_codigo, 'OPERACAO_EXPIRADA'),
       atualizado_em = NOW()
 WHERE id = $1 AND status = 'preparado' AND expira_em <= NOW()
 RETURNING id`;

const SQL_RECUPERAR_ORFAS = `UPDATE cupons_operacoes
   SET status = 'incerto', erro_codigo = 'EXECUCAO_INTERROMPIDA', atualizado_em = NOW()
 WHERE cliente_conta_id = $1 AND acao = $2 AND status = 'executando'
   AND atualizado_em < NOW() - INTERVAL '${EXECUCAO_LEASE_MIN} minutes'`;

const SQL_CLAIM = `UPDATE cupons_operacoes
   SET status = 'executando', idempotency_key = $3, claim_token = $4, atualizado_em = NOW()
 WHERE id = $1 AND cliente_conta_id = $2 AND status = 'preparado' AND expira_em > NOW()
 RETURNING *`;

const SQL_FINALIZAR = `UPDATE cupons_operacoes
   SET status = $3, erro_codigo = $4,
       resultado_json = COALESCE($5::jsonb, resultado_json),
       alvo_id = COALESCE($6, alvo_id),
       atualizado_em = NOW()
 WHERE id = $1 AND claim_token = $2 AND status = 'executando'
 RETURNING id`;

const SQL_IDS_CRIADOS = `SELECT DISTINCT alvo_id
  FROM cupons_operacoes
 WHERE cliente_conta_id = $1 AND acao = 'criar' AND status = 'concluido'
   AND alvo_id IS NOT NULL`;

const SQL_POR_IDEMPOTENCIA = `SELECT * FROM cupons_operacoes
 WHERE user_id = $1 AND idempotency_key = $2 LIMIT 1`;

function ehCuponsError(err) {
  return Boolean(err) && (err.name === "CuponsError" || err instanceof CuponsError);
}

function normalizarId(valor) {
  if (typeof valor === "number") {
    return Number.isSafeInteger(valor) && valor > 0 ? valor : null;
  }
  if (typeof valor === "string" && /^[0-9]+$/.test(valor.trim())) {
    const n = Number(valor.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function valorRecorte(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  return null;
}

function estadoVistoDe(cupom) {
  if (!cupom || typeof cupom !== "object" || Array.isArray(cupom)) return null;
  const out = {};
  for (const chave of CHAVES_ESTADO_VISTO) out[chave] = valorRecorte(cupom[chave]);
  return out;
}

// JSON canônico: chaves ordenadas recursivamente (fingerprint estável).
function jsonCanonico(valor) {
  if (valor === undefined || valor === null) return "null";
  const tipo = typeof valor;
  if (tipo === "string" || tipo === "boolean") return JSON.stringify(valor);
  if (tipo === "number") return Number.isFinite(valor) ? JSON.stringify(valor) : "null";
  if (Array.isArray(valor)) return `[${valor.map((v) => jsonCanonico(v)).join(",")}]`;
  if (tipo === "object") {
    const chaves = Object.keys(valor).filter((k) => valor[k] !== undefined).sort();
    return `{${chaves.map((k) => `${JSON.stringify(k)}:${jsonCanonico(valor[k])}`).join(",")}}`;
  }
  return "null";
}

function calcularFingerprint({ user_id, cliente_conta_id, marketplace, acao, alvo_id, entrada, estado_visto }) {
  const base = {
    user_id: normalizarId(user_id),
    cliente_conta_id: normalizarId(cliente_conta_id),
    marketplace: marketplace === null || marketplace === undefined ? null : String(marketplace),
    acao: acao === null || acao === undefined ? null : String(acao),
    alvo_id: alvo_id === null || alvo_id === undefined ? null : String(alvo_id),
    entrada: entrada && typeof entrada === "object" && !Array.isArray(entrada) ? entrada : {},
    estado_visto: estado_visto && typeof estado_visto === "object" && !Array.isArray(estado_visto) ? estado_visto : null,
  };
  return crypto.createHash("sha256").update(jsonCanonico(base), "utf8").digest("hex");
}

function parseJsonb(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === "string") {
    try {
      return JSON.parse(valor);
    } catch (_err) {
      return null;
    }
  }
  return valor;
}

function objeto(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : null;
}

function idSeguro(valor) {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim();
  if (!texto || texto.length > 100) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(texto)) return null;
  return texto;
}

function sanitizarAvisos(avisos) {
  if (!Array.isArray(avisos)) return [];
  return avisos
    .filter((a) => typeof a === "string" && a.trim() !== "")
    .slice(0, 20)
    .map((a) => a.trim().slice(0, 500));
}

function sanitizarCupom(cupom) {
  const obj = objeto(cupom);
  if (!obj) return null;
  const out = {};
  for (const chave of CHAVES_CUPOM_RESULTADO) {
    if (!Object.prototype.hasOwnProperty.call(obj, chave)) continue;
    const v = obj[chave];
    if (chave === "acoes") {
      if (Array.isArray(v)) out.acoes = v.filter((x) => typeof x === "string").slice(0, 20);
      continue;
    }
    if (v === null || v === undefined) {
      out[chave] = null;
    } else if (typeof v === "string") {
      out[chave] = v.slice(0, 500);
    } else if (typeof v === "boolean") {
      out[chave] = v;
    } else if (typeof v === "number") {
      out[chave] = Number.isFinite(v) ? v : null;
    }
  }
  return Object.keys(out).length ? out : null;
}

function erroSeguroDe(err) {
  if (ehCuponsError(err)) {
    let j = {};
    try {
      j = typeof err.toJSON === "function" ? err.toJSON() : {};
    } catch (_e) {
      j = {};
    }
    const code = typeof j.code === "string" && j.code
      ? j.code
      : typeof err.code === "string" && err.code ? err.code : "ERRO_INTERNO";
    const out = {
      ok: false,
      code,
      erro: typeof j.erro === "string" && j.erro ? j.erro.slice(0, 300) : "Erro interno.",
    };
    if (typeof j.dica === "string" && j.dica) out.dica = j.dica.slice(0, 500);
    if (Array.isArray(j.faltando) && j.faltando.length) {
      out.faltando = j.faltando.slice(0, 20).map((x) => String(x).slice(0, 80));
    }
    if (typeof j.campo === "string" && j.campo) out.campo = j.campo.slice(0, 80);
    return out;
  }
  return { ok: false, code: "ERRO_INTERNO", erro: "Erro interno." };
}

function erroIncerto(operacaoId) {
  const err = new CuponsError("ESCRITA_INCERTA");
  err.operacaoId = operacaoId;
  return err;
}

function riscosEAvisos(acao, { confirmacaoReforcada = false, exclusivo = false, renovacaoAutomatica = null } = {}) {
  let base;
  switch (acao) {
    case "criar":
      base = {
        riscos: ["A criação é uma escrita real no marketplace e vale para novos pedidos elegíveis."],
        avisos: ["O cupom se soma às promoções ativas; confira a margem."],
      };
      break;
    case "editar":
      base = {
        riscos: ["A alteração passa a valer a partir da confirmação do marketplace."],
        avisos: [],
      };
      break;
    case "encerrar":
      base = {
        riscos: ["Encerrar é imediato e definitivo; o cupom não pode ser reativado."],
        avisos: [],
      };
      break;
    case "excluir":
      base = {
        riscos: ["Excluir remove o cupom agendado; a ação não pode ser desfeita."],
        avisos: [],
      };
      break;
    default:
      base = { riscos: [], avisos: [] };
  }
  const riscos = [...base.riscos];
  const avisos = [...base.avisos];
  if (confirmacaoReforcada) riscos.push(AVISO_RISCO_EXCLUSIVO);
  if (acao === "encerrar" || acao === "excluir") {
    if (renovacaoAutomatica === true) avisos.push(AVISO_RENOVACAO_INTERROMPE);
    else if (renovacaoAutomatica === null && exclusivo) avisos.push(AVISO_RENOVACAO_GENERICO);
  }
  return { riscos, avisos };
}

// ADENDO 5 §B: a confirmação reforçada é derivada do estado_visto gravado no
// preparo (sem DDL): só no ML; exclusivo quando audiência exclusiva ou
// exclusivo_minha_pagina === true (ou confirmacao_reforcada explícito).
function confirmacaoReforcadaDe(op, estadoVisto) {
  if (!op || op.marketplace !== "meli") return false;
  const e = objeto(estadoVisto);
  if (!e) return false;
  if (e.confirmacao_reforcada === true) return true;
  return AUDIENCIAS_EXCLUSIVAS.includes(e.audiencia) || e.exclusivo_minha_pagina === true;
}

function createCuponsOperacoes({
  db,
  adaptadores,
  registrarLog,
  now = Date.now,
  ensureSchema,
} = {}) {
  let _db = db;
  let _adaptadores = adaptadores && typeof adaptadores === "object" ? { ...adaptadores } : {};
  let _registrarLog = registrarLog;
  let _ensureSchema = ensureSchema;

  const obterDb = () => {
    if (_db === undefined) _db = require("../../config/database");
    return _db;
  };
  const agora = () => {
    const valor = typeof now === "function" ? Number(now()) : Date.now();
    return Number.isFinite(valor) ? valor : Date.now();
  };
  const obterEnsureSchema = () => {
    if (!_ensureSchema) {
      _ensureSchema = (dbAtual) => require("../schema/schemaEnsure").ensureCuponsOperacoesSchema(dbAtual);
    }
    return _ensureSchema;
  };
  const obterRegistrarLog = () => {
    if (_registrarLog === undefined) {
      _registrarLog = require("../activityLogService").registrarLog;
    }
    return _registrarLog;
  };

  function adaptadorDe(marketplace) {
    if (marketplace !== "meli" && marketplace !== "shopee") return null;
    if (!_adaptadores[marketplace]) {
      if (marketplace === "meli") {
        const mod = require("./cuponsMlEscrita");
        _adaptadores.meli = mod && mod.cuponsMlEscrita ? mod.cuponsMlEscrita : null;
      } else {
        const mod = require("./cuponsShopeeEscrita");
        _adaptadores.shopee = mod && mod.cuponsShopeeEscrita ? mod.cuponsShopeeEscrita : null;
      }
    }
    return _adaptadores[marketplace] || null;
  }

  async function garantirSchema() {
    try {
      await obterEnsureSchema()(obterDb());
    } catch (err) {
      if (ehCuponsError(err)) throw err;
      throw new CuponsError("SCHEMA_INDISPONIVEL");
    }
  }

  async function consultar(sql, params) {
    try {
      return await obterDb().query(sql, params);
    } catch (err) {
      if (ehCuponsError(err)) throw err;
      throw new CuponsError("SCHEMA_INDISPONIVEL");
    }
  }

  function usuarioId(user) {
    const id = normalizarId(user && user.id);
    if (!id) throw new CuponsError("PARAMETRO_INVALIDO", { campo: "user" });
    return id;
  }

  function usuarioEmail(user) {
    const bruto = user && (user.email ?? user.userEmail);
    if (bruto === null || bruto === undefined) return null;
    const texto = String(bruto).trim();
    return texto ? texto.slice(0, 320) : null;
  }

  function usuarioNome(user) {
    const bruto = user && (user.nome ?? user.name);
    if (bruto === null || bruto === undefined) return null;
    const texto = String(bruto).trim();
    return texto ? texto.slice(0, 200) : null;
  }

  function contaValida(contaResolvida) {
    const obj = objeto(contaResolvida);
    if (!obj) throw new CuponsError("CONTA_NAO_SUPORTADA");
    const id = normalizarId(obj.id);
    const clienteId = normalizarId(obj.clienteId);
    const marketplace = obj.marketplace;
    if (!id || !clienteId || (marketplace !== "meli" && marketplace !== "shopee")) {
      throw new CuponsError("CONTA_NAO_SUPORTADA");
    }
    return { ...obj, id, clienteId, marketplace };
  }

  function validarCupomId(acao, cupomId) {
    if (acao === "criar") {
      if (cupomId === null || cupomId === undefined || cupomId === "") return null;
      throw new CuponsError("PARAMETRO_INVALIDO", { campo: "cupomId" });
    }
    if (typeof cupomId !== "string" || !REGEX_CUPOM_ID.test(cupomId)) {
      throw new CuponsError("PARAMETRO_INVALIDO", { campo: "cupomId" });
    }
    return cupomId;
  }

  function valoresDeEntrada(valores) {
    if (valores === undefined || valores === null) return {};
    return valores;
  }

  function normalizarEntrada(acao, entrada) {
    if (entrada === null || entrada === undefined) {
      if (acao === "encerrar" || acao === "excluir") return {};
      throw new CuponsError("ENTRADA_INVALIDA");
    }
    const obj = objeto(entrada);
    if (!obj) throw new CuponsError("ENTRADA_INVALIDA");
    return obj;
  }

  function expiradaDe(op) {
    if (!op) return false;
    if (op.expirada === true || op.expirada === "t" || op.expirada === "true") return true;
    if (op.expirada === false || op.expirada === "f" || op.expirada === "false") return false;
    const t = op.expira_em ? new Date(op.expira_em).getTime() : NaN;
    return Number.isFinite(t) && t <= agora();
  }

  async function registrarAuditoria(user, userId, acaoLog, status, detalhes) {
    try {
      const registrar = obterRegistrarLog();
      if (typeof registrar !== "function") return;
      await registrar({
        userId,
        userEmail: usuarioEmail(user),
        userNome: usuarioNome(user),
        acao: acaoLog,
        status: status === "sucesso" ? "sucesso" : "erro",
        detalhes,
      });
    } catch (_err) {
      // Auditoria nunca derruba a operação.
    }
  }

  async function buscarIdsCriados(clienteContaId) {
    const res = await consultar(SQL_IDS_CRIADOS, [clienteContaId]);
    const rows = res && Array.isArray(res.rows) ? res.rows : [];
    const ids = new Set();
    for (const linha of rows) {
      if (!linha || linha.alvo_id === null || linha.alvo_id === undefined) continue;
      const texto = String(linha.alvo_id).trim();
      if (texto) ids.add(texto);
    }
    return ids;
  }

  async function idsCriadosPelaVenforce(clienteContaId) {
    const id = normalizarId(clienteContaId);
    if (!id) throw new CuponsError("PARAMETRO_INVALIDO", { campo: "clienteContaId" });
    await garantirSchema();
    return buscarIdsCriados(id);
  }

  async function preparar({ user, contaResolvida, acao, cupomId, valores } = {}) {
    if (!escritaHabilitada()) throw new CuponsError("ESCRITA_DESABILITADA");
    if (!ACOES_OPERACAO.includes(acao)) throw new CuponsError("ACAO_INVALIDA");
    const userId = usuarioId(user);
    const conta = contaValida(contaResolvida);
    const alvoId = validarCupomId(acao, cupomId);
    const adapter = adaptadorDe(conta.marketplace);
    if (!adapter) throw new CuponsError("CONTA_NAO_SUPORTADA");

    await garantirSchema();

    let de = null;
    let cupomAtual = null;
    let exclusivo = false;
    let confirmacaoReforcada = false;
    if (acao !== "criar") {
      const lido = await adapter.lerCupom(conta, alvoId);
      cupomAtual = sanitizarCupom(lido);
      if (!cupomAtual) throw new CuponsError("CUPOM_NAO_ENCONTRADO");
      if (conta.marketplace === "meli") {
        const ids = await buscarIdsCriados(conta.id);
        cupomAtual = aplicarRegraEscritaMl(cupomAtual, {
          criadoPelaVenforce: ids.has(String(cupomAtual.id)),
        });
        exclusivo = cupomAtual.exclusivo === true;
        confirmacaoReforcada = cupomAtual.confirmacao_reforcada === true;
      }
      if (!Array.isArray(cupomAtual.acoes) || !cupomAtual.acoes.includes(acao) || cupomAtual.somente_leitura === true) {
        throw new CuponsError("ACAO_NAO_PERMITIDA");
      }
      de = cupomAtual;
    }

    let entrada;
    try {
      entrada = await adapter.validar(acao, valoresDeEntrada(valores), cupomAtual);
    } catch (err) {
      if (ehCuponsError(err)) throw err;
      throw new CuponsError("ENTRADA_INVALIDA");
    }
    entrada = normalizarEntrada(acao, entrada);

    const estadoVisto = acao === "criar" ? null : estadoVistoDe(de);
    const fingerprint = calcularFingerprint({
      user_id: userId,
      cliente_conta_id: conta.id,
      marketplace: conta.marketplace,
      acao,
      alvo_id: alvoId,
      entrada,
      estado_visto: estadoVisto,
    });
    const expiraEm = new Date(agora() + PREPARO_TTL_MS).toISOString();

    const res = await consultar(SQL_INSERT, [
      userId,
      usuarioEmail(user),
      conta.clienteId,
      conta.id,
      conta.marketplace,
      acao,
      alvoId,
      JSON.stringify(entrada),
      estadoVisto === null ? null : JSON.stringify(estadoVisto),
      fingerprint,
      expiraEm,
    ]);
    const linha = res && Array.isArray(res.rows) ? res.rows[0] : null;
    const operacaoId = linha ? normalizarId(linha.id) : null;
    if (!operacaoId) throw new CuponsError("SCHEMA_INDISPONIVEL");

    await registrarAuditoria(user, userId, "cupons_preparar", "sucesso", {
      operacaoId,
      clienteContaId: conta.id,
      marketplace: conta.marketplace,
      acaoCupom: acao,
    });

    const { riscos, avisos } = riscosEAvisos(acao, {
      confirmacaoReforcada,
      exclusivo,
      renovacaoAutomatica: cupomAtual ? cupomAtual.renovacao_automatica : null,
    });
    return {
      ok: true,
      operacaoId,
      fingerprint,
      acao,
      marketplace: conta.marketplace,
      cupomId: alvoId,
      de,
      para: entrada,
      riscos,
      avisos,
      confirmacao_reforcada: confirmacaoReforcada,
      expiraEm,
    };
  }

  function respostaConcluidaDe(op, operacaoId) {
    const res = objeto(parseJsonb(op.resultado_json)) || {};
    const cupomId = idSeguro(res.cupomId)
      || (op.alvo_id !== null && op.alvo_id !== undefined ? idSeguro(op.alvo_id) : null)
      || null;
    return {
      ok: true,
      operacaoId,
      status: "concluido",
      acao: op.acao,
      cupomId,
      cupom: sanitizarCupom(res.cupom),
      avisos: sanitizarAvisos(res.avisos),
    };
  }

  function erroDeFalhaDe(op) {
    const res = objeto(parseJsonb(op.resultado_json)) || {};
    const code = (typeof res.code === "string" && res.code)
      || (typeof op.erro_codigo === "string" && op.erro_codigo)
      || "MARKETPLACE_INDISPONIVEL";
    if (!ERROS[code]) return new Error("Erro interno.");
    return new CuponsError(code, {
      dica: typeof res.dica === "string" ? res.dica : undefined,
      faltando: Array.isArray(res.faltando) ? res.faltando : undefined,
      campo: typeof res.campo === "string" ? res.campo : undefined,
    });
  }

  function avaliarEstadoInicial(op, operacaoId, idempotencyKey) {
    const status = op.status;
    const chaveIgual = op.idempotency_key !== null && op.idempotency_key !== undefined
      && String(op.idempotency_key) === idempotencyKey;
    if (status === "concluido") {
      if (chaveIgual) return { replay: respostaConcluidaDe(op, operacaoId) };
      throw new CuponsError("OPERACAO_JA_FINALIZADA");
    }
    if (status === "incerto") throw erroIncerto(operacaoId);
    if (status === "falhou") {
      if (chaveIgual) throw erroDeFalhaDe(op);
      throw new CuponsError("OPERACAO_JA_FINALIZADA");
    }
    if (status === "divergente") throw new CuponsError("OPERACAO_DIVERGENTE");
    if (status === "expirado") throw new CuponsError("OPERACAO_EXPIRADA");
    if (status === "executando") throw new CuponsError("OPERACAO_EM_ANDAMENTO");
    return null;
  }

  async function executar({ user, contaResolvida, operacaoId, fingerprint, idempotencyKey, confirmacaoReforcada } = {}) {
    if (!escritaHabilitada()) throw new CuponsError("ESCRITA_DESABILITADA");
    const userId = usuarioId(user);
    const conta = contaValida(contaResolvida);
    if (typeof idempotencyKey !== "string" || !REGEX_IDEMPOTENCY.test(idempotencyKey)) {
      throw new CuponsError("PARAMETRO_INVALIDO", { campo: "idempotencyKey" });
    }
    const opId = normalizarId(operacaoId);
    if (!opId) throw new CuponsError("OPERACAO_NAO_ENCONTRADA");

    await garantirSchema();

    const resSelect = await consultar(SQL_SELECT_OP, [opId]);
    let op = resSelect && Array.isArray(resSelect.rows) ? resSelect.rows[0] : null;
    if (!op) throw new CuponsError("OPERACAO_NAO_ENCONTRADA");

    const mesmoUsuario = normalizarId(op.user_id) === userId;
    const mesmaConta = normalizarId(op.cliente_conta_id) === conta.id;
    const mesmoMarketplace = op.marketplace === conta.marketplace;
    if (!mesmoUsuario || !mesmaConta || !mesmoMarketplace) {
      throw new CuponsError("OPERACAO_NAO_ENCONTRADA");
    }

    // Recuperação de 'executando' órfã (processo caiu/deploy entre claim e
    // finalizar) ANTES do claim/replay: após EXECUCAO_LEASE_MIN vira 'incerto'
    // (nunca reenvia) e libera o índice uq_cupons_operacoes_em_voo.
    if (op.status === "preparado" || op.status === "executando") {
      await consultar(SQL_RECUPERAR_ORFAS, [conta.id, op.acao]);
      if (op.status === "executando") {
        const resAtualizado = await consultar(SQL_SELECT_OP, [opId]);
        const atualizado = resAtualizado && Array.isArray(resAtualizado.rows) ? resAtualizado.rows[0] : null;
        if (atualizado) op = atualizado;
      }
    }

    const replay = avaliarEstadoInicial(op, opId, idempotencyKey);
    if (replay) return replay.replay;

    if (op.status === "preparado" && expiradaDe(op)) {
      await consultar(SQL_MARCAR_EXPIRADA, [opId]);
      throw new CuponsError("OPERACAO_EXPIRADA");
    }

    if (typeof fingerprint !== "string" || op.fingerprint !== fingerprint) {
      throw new CuponsError("OPERACAO_DIVERGENTE");
    }

    // ADENDO 5 §B: operação preparada em cupom exclusivo ML exige confirmação
    // reforçada ANTES do claim e de qualquer chamada externa.
    if (confirmacaoReforcadaDe(op, parseJsonb(op.estado_visto_json)) && confirmacaoReforcada !== true) {
      throw new CuponsError("CONFIRMACAO_REFORCADA_OBRIGATORIA");
    }

    const acao = op.acao;
    const alvoId = op.alvo_id === null || op.alvo_id === undefined ? null : String(op.alvo_id);
    const marketplace = op.marketplace;
    const adapter = adaptadorDe(marketplace);
    if (!adapter) throw new CuponsError("CONTA_NAO_SUPORTADA");

    const claimToken = crypto.randomBytes(16).toString("hex");
    let claimed = null;
    try {
      const resClaim = await obterDb().query(SQL_CLAIM, [opId, conta.id, idempotencyKey, claimToken]);
      claimed = resClaim && Array.isArray(resClaim.rows) ? resClaim.rows[0] : null;
    } catch (err) {
      if (err && err.code === "23505") {
        const alvo = String(err.constraint || err.detail || err.message || "");
        if (/idempotency/i.test(alvo)) {
          let outra = null;
          try {
            outra = await buscarPorIdempotencia(userId, idempotencyKey);
          } catch (_e) {
            outra = null;
          }
          if (outra && normalizarId(outra.id) === opId) {
            const rep = avaliarEstadoInicial(outra, opId, idempotencyKey);
            if (rep) return rep.replay;
          }
          if (outra && outra.status === "executando") throw new CuponsError("OPERACAO_EM_ANDAMENTO");
          throw new CuponsError("OPERACAO_JA_FINALIZADA");
        }
        throw new CuponsError("OPERACAO_EM_ANDAMENTO");
      }
      if (ehCuponsError(err)) throw err;
      throw new CuponsError("SCHEMA_INDISPONIVEL");
    }

    if (!claimed) {
      const resAtual = await consultar(SQL_SELECT_OP, [opId]);
      const atual = resAtual && Array.isArray(resAtual.rows) ? resAtual.rows[0] : null;
      if (atual) {
        if (atual.status === "preparado" && expiradaDe(atual)) {
          await consultar(SQL_MARCAR_EXPIRADA, [opId]);
          throw new CuponsError("OPERACAO_EXPIRADA");
        }
        const rep = avaliarEstadoInicial(atual, opId, idempotencyKey);
        if (rep) return rep.replay;
      }
      throw new CuponsError("OPERACAO_EM_ANDAMENTO");
    }

    async function buscarPorIdempotencia(uid, chave) {
      const r = await consultar(SQL_POR_IDEMPOTENCIA, [uid, chave]);
      return r && Array.isArray(r.rows) ? r.rows[0] || null : null;
    }

    async function finalizar(status, { resultado = null, erroCodigo = null, alvoIdFinal = null } = {}) {
      const params = [
        opId,
        claimToken,
        status,
        erroCodigo,
        resultado === null || resultado === undefined ? null : JSON.stringify(resultado),
        alvoIdFinal,
      ];
      const r = await consultar(SQL_FINALIZAR, params);
      return r && Array.isArray(r.rows) ? r.rows[0] || null : null;
    }

    async function logarExecucao(status, erroCodigo = null) {
      await registrarAuditoria(user, userId, "cupons_executar", status, {
        operacaoId: opId,
        clienteContaId: conta.id,
        marketplace,
        acaoCupom: acao,
        code: erroCodigo || null,
      });
    }

    async function falharComErro(erroCodigo, resultado, errParaLancar) {
      await finalizar("falhou", { erroCodigo, resultado });
      await logarExecucao("erro", erroCodigo);
      throw errParaLancar;
    }

    const entrada = objeto(parseJsonb(op.entrada_json)) || {};

    // Releitura ao vivo depois do claim: estado tem de ser o mesmo do preparo.
    if (acao !== "criar") {
      let cupomVivo;
      try {
        cupomVivo = sanitizarCupom(await adapter.lerCupom(conta, alvoId));
      } catch (err) {
        if (ehCuponsError(err) && err.code === "CUPOM_NAO_ENCONTRADO") {
          await finalizar("divergente", { erroCodigo: "OPERACAO_DIVERGENTE" });
          await logarExecucao("erro", "OPERACAO_DIVERGENTE");
          throw new CuponsError("OPERACAO_DIVERGENTE");
        }
        if (ehCuponsError(err)) {
          if (ERROS[err.code]) await falharComErro(err.code, erroSeguroDe(err), err);
          await falharComErro("MARKETPLACE_INDISPONIVEL", null, new CuponsError("MARKETPLACE_INDISPONIVEL"));
        }
        await falharComErro("ERRO_INTERNO", null, new Error("Erro interno."));
      }
      if (!cupomVivo) {
        await finalizar("divergente", { erroCodigo: "OPERACAO_DIVERGENTE" });
        await logarExecucao("erro", "OPERACAO_DIVERGENTE");
        throw new CuponsError("OPERACAO_DIVERGENTE");
      }
      if (marketplace === "meli") {
        let ids;
        try {
          ids = await buscarIdsCriados(conta.id);
        } catch (err) {
          const code = ehCuponsError(err) ? err.code : "SCHEMA_INDISPONIVEL";
          if (ehCuponsError(err)) await falharComErro(code, erroSeguroDe(err), err);
          await falharComErro("SCHEMA_INDISPONIVEL", null, new CuponsError("SCHEMA_INDISPONIVEL"));
        }
        cupomVivo = aplicarRegraEscritaMl(cupomVivo, {
          criadoPelaVenforce: ids.has(String(cupomVivo.id)),
        });
      }
      const estadoVistoVivo = estadoVistoDe(cupomVivo);
      const fingerprintVivo = calcularFingerprint({
        user_id: userId,
        cliente_conta_id: conta.id,
        marketplace,
        acao,
        alvo_id: alvoId,
        entrada,
        estado_visto: estadoVistoVivo,
      });
      const acaoPermitida = Array.isArray(cupomVivo.acoes)
        && cupomVivo.acoes.includes(acao)
        && cupomVivo.somente_leitura !== true;
      if (!acaoPermitida || fingerprintVivo !== op.fingerprint) {
        await finalizar("divergente", { erroCodigo: "OPERACAO_DIVERGENTE" });
        await logarExecucao("erro", "OPERACAO_DIVERGENTE");
        throw new CuponsError("OPERACAO_DIVERGENTE");
      }
    } else {
      let igual;
      try {
        igual = await adapter.existeIgual(conta, entrada);
      } catch (err) {
        if (ehCuponsError(err) && ERROS[err.code]) {
          await falharComErro(err.code, erroSeguroDe(err), err);
        }
        await falharComErro("MARKETPLACE_INDISPONIVEL", null, new CuponsError("MARKETPLACE_INDISPONIVEL"));
      }
      if (igual === true) {
        const errJaExiste = new CuponsError("CUPOM_JA_EXISTE");
        await falharComErro("CUPOM_JA_EXISTE", erroSeguroDe(errJaExiste), errJaExiste);
      }
    }

    // UMA chamada de escrita, sem retry automático.
    const cupomIdExec = acao === "criar" ? null : alvoId;
    let bruto;
    try {
      bruto = await adapter.executar(conta, acao, entrada, cupomIdExec);
    } catch (err) {
      if (ehCuponsError(err) && err.code === "ESCRITA_INCERTA") {
        await finalizar("incerto", { erroCodigo: "ESCRITA_INCERTA" });
        await logarExecucao("erro", "ESCRITA_INCERTA");
        throw erroIncerto(opId);
      }
      if (ehCuponsError(err) && ERROS[err.code]) {
        await falharComErro(err.code, erroSeguroDe(err), err);
      }
      await falharComErro("ERRO_INTERNO", null, new Error("Erro interno."));
    }

    const resultadoBruto = objeto(bruto) || {};
    let cupomResultado = sanitizarCupom(resultadoBruto.cupom);
    const cupomIdResultado = idSeguro(resultadoBruto.cupomId)
      || (cupomResultado ? idSeguro(cupomResultado.id) : null)
      || (acao !== "criar" ? idSeguro(alvoId) : null);
    const avisos = sanitizarAvisos(resultadoBruto.avisos);

    if (marketplace === "meli" && cupomResultado) {
      let ids = new Set();
      try {
        if (acao !== "criar") ids = await buscarIdsCriados(conta.id);
      } catch (_err) {
        ids = new Set();
      }
      if (acao === "criar" && cupomIdResultado) ids.add(cupomIdResultado);
      if (acao === "criar" && cupomResultado && cupomResultado.id) ids.add(String(cupomResultado.id));
      try {
        cupomResultado = sanitizarCupom(aplicarRegraEscritaMl(cupomResultado, {
          criadoPelaVenforce: ids.has(String(cupomResultado.id)),
        }));
      } catch (_err) {
        // Mantém o cupom já sanitizado.
      }
    }

    const resultadoGravado = { cupomId: cupomIdResultado, cupom: cupomResultado, avisos };
    await finalizar("concluido", {
      erroCodigo: null,
      resultado: resultadoGravado,
      alvoIdFinal: acao === "criar" ? cupomIdResultado : null,
    });
    await logarExecucao("sucesso", null);

    return {
      ok: true,
      operacaoId: opId,
      status: "concluido",
      acao,
      cupomId: cupomIdResultado,
      cupom: cupomResultado,
      avisos,
    };
  }

  return { preparar, executar, idsCriadosPelaVenforce };
}

const cuponsOperacoes = createCuponsOperacoes();

module.exports = {
  createCuponsOperacoes,
  cuponsOperacoes,
  calcularFingerprint,
  jsonCanonico,
  estadoVistoDe,
  ACOES_OPERACAO,
  PREPARO_TTL_MS,
  EXECUCAO_LEASE_MIN,
  SQL_INSERT,
  SQL_SELECT_OP,
  SQL_MARCAR_EXPIRADA,
  SQL_RECUPERAR_ORFAS,
  SQL_CLAIM,
  SQL_FINALIZAR,
  SQL_IDS_CRIADOS,
  SQL_POR_IDEMPOTENCIA,
};
