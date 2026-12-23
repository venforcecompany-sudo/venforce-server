const crypto = require("crypto");
const { marketplaceDoPayload, normalizarMarketplace } = require("../utils/vinculoFechamento");
const { isDeepStrictEqual } = require("util");
const pool = require("../config/database");
const { normalizarCompetencia } = require("../utils/competenciaCanonica");
const { CODIGOS_CANONICOS } = require("../utils/erroContextoCanonico");
const { sanitizarRetrato } = require("./financeiro/comparativo/comparativoRetrato");
const { extrairIndicadores } = require("./financeiro/comparativo/comparativoIndicadores");

const TIPOS_PERMITIDOS = new Set([
  "fechamento_mensal",
  "diagnostico_completo",
  "preview_precificacao",
  "relatorio_misto",
]);

function normalizarSlug(nome) {
  return String(nome || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function criarErroHttp(statusCode, payload) {
  const err = new Error(payload?.erro || "Erro");
  err.statusCode = statusCode;
  err.payload = payload;
  // V3 P2.6 — o codigo canonico tambem no erro, nao so no payload: quem
  // trata `err.code` (controllers, testes, chamadores internos) nao precisa
  // conhecer o formato do envelope HTTP.
  if (payload?.code) err.code = payload.code;
  return err;
}

function gerarTokenPublico() {
  return crypto.randomBytes(32).toString("hex");
}

function buildPayloadPadrao({ tipo, titulo, periodo, cliente }) {
  return {
    versao: 1,
    tipo,
    titulo,
    periodo: periodo || null,
    cliente: cliente || null,
    cards: [],
    secoes: [],
    tabelas: [],
    graficos: [],
    conclusao: "",
    metadados: { geradoEm: new Date().toISOString() },
  };
}

function validarTipo(tipo) {
  const t = String(tipo || "").trim();
  if (!t) throw criarErroHttp(400, { ok: false, erro: "tipo é obrigatório." });
  if (!TIPOS_PERMITIDOS.has(t)) {
    throw criarErroHttp(400, {
      ok: false,
      erro:
        "tipo inválido. Permitidos: fechamento_mensal, diagnostico_completo, preview_precificacao, relatorio_misto",
    });
  }
  return t;
}

function validarTitulo(titulo) {
  const t = String(titulo || "").trim();
  if (!t) throw criarErroHttp(400, { ok: false, erro: "titulo é obrigatório." });
  return t;
}

function parseTimestampOrNull(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    throw criarErroHttp(400, { ok: false, erro: "expires_at inválido." });
  }
  return d;
}

// Trava crítica encontrada na auditoria de clientes/contas: processar um
// fechamento para o Cliente A, trocar o seletor para B e salvar não
// invalidava o resultado — o payload ficava com identidade de A mas era
// salvo como entrega de B. `payload_json.cliente.slug` é a identidade
// congelada no momento do cálculo (ver Portal/financeiro.js, _vf_meta);
// se ela existir e divergir da identidade que está sendo persistida agora,
// bloqueia em vez de aceitar silenciosamente.
function validarIdentidadeFechamento({ payloadJson, clienteSlugResolvido }) {
  const payloadClienteSlugRaw = payloadJson && typeof payloadJson === "object" ? payloadJson.cliente?.slug : null;
  if (!payloadClienteSlugRaw) return;
  const payloadSlug = normalizarSlug(payloadClienteSlugRaw);
  const alvoSlug = clienteSlugResolvido ? normalizarSlug(clienteSlugResolvido) : "";
  if (payloadSlug && alvoSlug && payloadSlug !== alvoSlug) {
    throw criarErroHttp(409, {
      ok: false,
      code: "IDENTIDADE_DIVERGENTE",
      erro: `O fechamento foi processado para "${payloadSlug}", mas está sendo salvo como "${alvoSlug}". Reprocesse antes de salvar.`,
    });
  }
}

async function buscarClientePorSlugOuId({ clienteIdRaw, clienteSlugRaw }) {
  const clienteId = clienteIdRaw != null ? parseInt(clienteIdRaw, 10) : null;
  const clienteSlug = clienteSlugRaw != null ? normalizarSlug(clienteSlugRaw) : "";

  if (Number.isFinite(clienteId) && clienteId > 0) {
    const r = await pool.query(
      "SELECT id, slug, nome FROM clientes WHERE id = $1",
      [clienteId]
    );
    return r.rows[0] || null;
  }

  if (clienteSlug) {
    const r = await pool.query(
      "SELECT id, slug, nome FROM clientes WHERE slug = $1",
      [clienteSlug]
    );
    return r.rows[0] || null;
  }

  return null;
}

// V3 P2.6 BLOCO G — escrita e leitura falavam formatos diferentes: a coluna
// `periodo` e VARCHAR(100) livre, sem validacao, e o Portal grava o texto do
// input (placeholder literal "ex: Maio 2026"), enquanto os leitores exigiam
// YYYY-MM. Resultado: praticamente todo relatorio real aparecia sem periodo.
//
// A partir daqui, tudo que der para normalizar com seguranca e GRAVADO ja em
// YYYY-MM. O que nao der continua sendo gravado como veio (texto livre) — nao
// rejeitamos a escrita nem inventamos competencia, so paramos de criar dado
// novo fora do formato. Linhas historicas seguem sendo normalizadas na leitura.
function normalizarPeriodoParaEscrita(periodoRaw) {
  if (periodoRaw === null || periodoRaw === undefined) return null;
  const texto = String(periodoRaw).trim();
  if (!texto) return null;
  return normalizarCompetencia(texto) || texto;
}

function ehObjetoJson(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function periodoParaRetrato(periodo) {
  const norm = normalizarPeriodoParaEscrita(periodo);
  return norm && /^\d{4}-\d{2}$/.test(String(norm)) ? String(norm) : norm;
}

// Retrato carregado do banco nunca vira 422: se não terminar no período ou
// estiver inválido, a chave é descartada.
function tentarLevarComparativo(comparativoGravado, periodoFinal) {
  if (!ehObjetoJson(comparativoGravado)) return null;
  try {
    return sanitizarRetrato(JSON.parse(JSON.stringify(comparativoGravado)), { periodo: periodoFinal });
  } catch (_) {
    return null;
  }
}

// Criar: payload novo com `entrega.comparativo` é sanitizado (null remove a
// chave). Payload sem a chave não é tocado.
function sanitizarComparativoNovo(payload, periodoFinal) {
  if (!ehObjetoJson(payload) || !ehObjetoJson(payload.entrega)) return payload;
  if (!Object.prototype.hasOwnProperty.call(payload.entrega, "comparativo")) return payload;
  const novo = JSON.parse(JSON.stringify(payload));
  if (novo.entrega.comparativo === null) {
    delete novo.entrega.comparativo;
    return novo;
  }
  novo.entrega.comparativo = sanitizarRetrato(novo.entrega.comparativo, { periodo: periodoFinal });
  return novo;
}

// Atualizar/substituir: sanitiza o retrato que veio no payload novo; se ele
// não traz `entrega.comparativo`, leva o comparativo gravado (quando termina no
// período final); se não traz `entrega` inteira, leva a entrega gravada
// (destaques + comparativo). Nunca muta o body.
function payloadParaAtualizacao(payloadNovo, payloadGravado, periodoFinal) {
  if (!ehObjetoJson(payloadNovo)) return payloadNovo;
  const novo = JSON.parse(JSON.stringify(payloadNovo));
  const gravado = ehObjetoJson(payloadGravado) ? payloadGravado : null;
  const entregaGravada = gravado && ehObjetoJson(gravado.entrega) ? gravado.entrega : null;

  if (ehObjetoJson(novo.entrega)) {
    if (Object.prototype.hasOwnProperty.call(novo.entrega, "comparativo")) {
      if (novo.entrega.comparativo === null) {
        delete novo.entrega.comparativo;
      } else {
        novo.entrega.comparativo = sanitizarRetrato(novo.entrega.comparativo, { periodo: periodoFinal });
      }
      return novo;
    }
    if (entregaGravada && Object.prototype.hasOwnProperty.call(entregaGravada, "comparativo")) {
      const levado = tentarLevarComparativo(entregaGravada.comparativo, periodoFinal);
      if (levado) novo.entrega.comparativo = levado;
    }
    return novo;
  }

  if (entregaGravada) {
    const entregaCopia = JSON.parse(JSON.stringify(entregaGravada));
    if (Object.prototype.hasOwnProperty.call(entregaCopia, "comparativo")) {
      const levado = tentarLevarComparativo(entregaCopia.comparativo, periodoFinal);
      if (levado) entregaCopia.comparativo = levado;
      else delete entregaCopia.comparativo;
    }
    novo.entrega = entregaCopia;
  }
  return novo;
}

function mesmoNumeroComTolerancia(a, b) {
  const va = typeof a === "number" && Number.isFinite(a) ? a : null;
  const vb = typeof b === "number" && Number.isFinite(b) ? b : null;
  if (va === null || vb === null) return va === vb;
  return Math.abs(va - vb) <= 0.01 + 1e-9;
}

// Publicar: com comparativo gravado, o último mês do retrato precisa bater com
// o summary atual em receitaBruta, lc e resultadoFinal (tolerância 0,01;
// null = null). Sem comparativo: nada muda.
function comparativoDesatualizado(comparativo, summary) {
  if (!ehObjetoJson(comparativo)) return false;
  const meses = Array.isArray(comparativo.meses) ? comparativo.meses : [];
  if (!meses.length) return false;
  const ultimo = meses[meses.length - 1];
  const valores = ehObjetoJson(ultimo?.valores) ? ultimo.valores : {};
  const atuais = extrairIndicadores(ehObjetoJson(summary) ? summary : {}, {}).valores;
  return !(
    mesmoNumeroComTolerancia(valores.receitaBruta, atuais.receitaBruta) &&
    mesmoNumeroComTolerancia(valores.lc, atuais.lc) &&
    mesmoNumeroComTolerancia(valores.resultadoFinal, atuais.resultadoFinal)
  );
}

// V3 P2.6 D1 — resolve e VALIDA a operacao (ClienteConta) da entrega.
//
// Regra dura do modelo canonico: a conta tem que pertencer ao Cliente
// resolvido. Sem isso, gravar `cliente_conta_id` seria pior que nao gravar —
// criaria um vinculo mentiroso entre a entrega e uma operacao de outro cliente.
//
// Ausencia continua valida e significa "sem operacao registrada" (entrega
// antiga ou fluxo legado). NUNCA escolhemos uma conta sozinhos: nem a primeira,
// nem a is_primary, nem a do marketplace.
async function resolverContaDaEntrega(args, db = pool) {
  const conta = await resolverContaCompletaDaEntrega(args, db);
  return conta ? conta.id : null;
}

async function resolverContaCompletaDaEntrega({ clienteContaIdRaw, clienteId }, db = pool) {
  if (clienteContaIdRaw === null || clienteContaIdRaw === undefined || String(clienteContaIdRaw).trim() === "") {
    return null;
  }
  const id = parseInt(clienteContaIdRaw, 10);
  if (!Number.isInteger(id) || id <= 0) {
    throw criarErroHttp(400, { ok: false, erro: "cliente_conta_id invalido." });
  }
  if (clienteId == null) {
    throw criarErroHttp(400, {
      ok: false,
      erro: "Informe o cliente para registrar a operacao (cliente_conta_id) da entrega.",
    });
  }
  const { rows } = await db.query(
    "SELECT id, cliente_id, nome, ativo, marketplace FROM cliente_contas WHERE id = $1",
    [id]
  );
  const conta = rows[0];
  if (!conta) {
    throw criarErroHttp(404, { ok: false, erro: "Conta nao encontrada." });
  }
  if (Number(conta.cliente_id) !== Number(clienteId)) {
    throw criarErroHttp(409, {
      ok: false,
      code: CODIGOS_CANONICOS.CONTA_NAO_PERTENCE_AO_CLIENTE,
      erro: "Esta conta nao pertence ao cliente informado.",
    });
  }
  return { id: conta.id, marketplace: conta.marketplace ?? null };
}

// Auditoria 17/12/2026 — um fechamento Shopee chegou a ser gravado (e
// publicado) na conta Mercado Livre do mesmo cliente: o
// servidor conferia o CLIENTE da conta, mas nao o MARKETPLACE. Fechamento
// mensal de uma conta agora exige:
//   · competencia canonica (AAAA-MM) — sem ela nao ha mes a que pertencer;
//   · documento do MESMO marketplace da conta (quando o documento o declara);
//   · competencia do documento (quando declarada) igual a da entrega.
// Vale para criar, para PATCH que mude tipo/periodo/conteudo/conta e para
// publicar. Registros historicos nao sao tocados: so novas escritas.
function validarCoerenciaComConta({ tipo, periodo, payload, conta }) {
  if (tipo !== "fechamento_mensal" || !conta) return;
  if (!periodo || !/^\d{4}-\d{2}$/.test(String(periodo))) {
    throw criarErroHttp(422, {
      ok: false,
      code: "COMPETENCIA_OBRIGATORIA",
      erro: "O fechamento de uma conta precisa de competencia no formato AAAA-MM.",
    });
  }
  const mkDoc = marketplaceDoPayload(payload);
  const mkConta = normalizarMarketplace(conta.marketplace);
  if (mkDoc && mkConta && mkDoc !== mkConta) {
    throw criarErroHttp(409, {
      ok: false,
      code: "MARKETPLACE_INCOMPATIVEL",
      erro: `Este fechamento e de ${mkDoc}, mas a conta e de ${mkConta}. Selecione a conta correta e processe novamente.`,
      marketplaceDocumento: mkDoc,
      marketplaceConta: mkConta,
    });
  }
  const declaradas = [
    payload && typeof payload === "object" ? payload.periodo : null,
    payload && payload.competencia && typeof payload.competencia === "object" ? payload.competencia.periodoSolicitado : null,
  ]
    .map((v) => (v ? normalizarCompetencia(String(v)) : null))
    .filter(Boolean);
  if (declaradas.some((c) => c !== periodo)) {
    throw criarErroHttp(409, {
      ok: false,
      code: "COMPETENCIA_DIVERGENTE",
      erro: "A competencia gravada no fechamento nao e a mesma da entrega. Processe novamente para a competencia correta.",
    });
  }
}

// Fechamento novo que nasceria sem identidade (auditoria 17/12/2026): sem mes
// ninguem sabe de que competencia e; sem conta, quando o cliente tem duas ou
// mais contas ativas do marketplace do documento, ninguem sabe de qual e. Os
// legados que ja existem nao passam por aqui.
async function exigirIdentidadeDoFechamento({ tipo, periodo, payload, conta, clienteId }, db = pool) {
  // Avulso (sem cliente) nunca aparece em conta nenhuma: segue livre.
  if (tipo !== "fechamento_mensal" || conta || clienteId == null) return;
  if (!periodo || !/^\d{4}-\d{2}$/.test(String(periodo))) {
    throw criarErroHttp(422, {
      ok: false,
      code: "COMPETENCIA_OBRIGATORIA",
      erro: "Informe o mes e o ano do fechamento antes de salvar (ex.: Novembro 2026).",
    });
  }
  const mkDoc = marketplaceDoPayload(payload);
  // TikTok: a tela ainda nao oferece a escolha da conta.
  if (!mkDoc || mkDoc === "tiktok") return;
  const { rows } = await db.query(
    "SELECT marketplace FROM cliente_contas WHERE cliente_id = $1 AND ativo = true",
    [clienteId]
  );
  const contas = (rows || []).filter((c) => normalizarMarketplace(c.marketplace) === mkDoc).length;
  if (contas > 1) {
    throw criarErroHttp(422, {
      ok: false,
      code: "CONTA_OBRIGATORIA",
      erro: `Este cliente tem ${contas} contas ${mkDoc}. Selecione a conta do fechamento antes de salvar.`,
    });
  }
}

// `status` e `publicado` dizem a mesma coisa: quem decide e publicar/
// despublicar. Um PATCH/POST de status nunca deixa os dois discordando
// (há registro publicado com status rascunho).
function statusCoerente(status, publicado) {
  if (publicado) return "publicado";
  return String(status).toLowerCase() === "publicado" ? "rascunho" : status;
}

// V3 P2.6 D4 — duas entregas publicadas da MESMA competencia significam DOIS
// links publicos com numeros diferentes circulando para o mesmo cliente.
//
// Hoje nada no banco impede isso: nao existe UNIQUE(cliente, tipo, periodo) e
// o INSERT nao tem ON CONFLICT. O unico anti-duplicata era `_entregaIdSalvo`,
// uma variavel de memoria do browser que zera ao reprocessar, ao trocar de
// cliente e a cada F5.
//
// A guarda vive aqui, na aplicacao, DE PROPOSITO: o indice unico parcial
// (sql/migrations/20260828_entregas_cliente_unicidade_p26.sql) exige sanear as
// duplicatas que ja existem em producao ANTES de ser criado, e sanear e
// decisao humana sobre dado real. A guarda de aplicacao funciona sem o indice
// e continua correta depois dele.
//
// So vale para `fechamento_mensal` com competencia conhecida: e a unica
// combinacao com significado de unicidade. Entrega sem periodo, ou de outro
// tipo, continua livre.
const TIPOS_COM_COMPETENCIA_UNICA = new Set(["fechamento_mensal"]);

async function encontrarEntregaDaCompetencia({ tipo, clienteId, clienteContaId, periodo }, db = pool) {
  if (!TIPOS_COM_COMPETENCIA_UNICA.has(tipo)) return null;
  if (clienteId == null || !periodo) return null;

  const params = [tipo, clienteId, periodo];
  const filtroConta = clienteContaId == null
    ? "cliente_conta_id IS NULL"
    : `cliente_conta_id = $${params.push(clienteContaId)}`;

  const { rows } = await db.query(
    `SELECT id, status, publicado, token_publico, created_at
       FROM entregas_cliente
      WHERE tipo = $1 AND cliente_id = $2 AND periodo = $3 AND ${filtroConta}
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    params
  );
  return rows[0] || null;
}

async function criarEntrega({ userId, body }) {
  const tipo = validarTipo(body?.tipo);
  const titulo = validarTitulo(body?.titulo);

  const periodo = normalizarPeriodoParaEscrita(body?.periodo);

  const statusRaw = String(body?.status || "").trim().toLowerCase();
  const status = statusCoerente(statusRaw ? statusRaw : "rascunho", false);

  const origemTipoRaw = body?.origem_tipo;
  const origemTipo =
    origemTipoRaw === null || origemTipoRaw === undefined || String(origemTipoRaw).trim() === ""
      ? null
      : String(origemTipoRaw).trim();

  const origemIdRaw = body?.origem_id;
  const origemIdParsed = origemIdRaw === null || origemIdRaw === undefined || origemIdRaw === ""
    ? null
    : parseInt(origemIdRaw, 10);
  const origemId = Number.isFinite(origemIdParsed) ? origemIdParsed : null;

  const expiresAt = parseTimestampOrNull(body?.expires_at);

  const cliente = await buscarClientePorSlugOuId({
    clienteIdRaw: body?.cliente_id,
    clienteSlugRaw: body?.cliente_slug,
  });

  const cliente_id = cliente ? cliente.id : null;
  const cliente_slug = cliente ? cliente.slug : (body?.cliente_slug ? normalizarSlug(body.cliente_slug) : null);
  const cliente_nome = cliente ? cliente.nome : (body?.cliente_nome ? String(body.cliente_nome).trim() : null);

  validarIdentidadeFechamento({ payloadJson: body?.payload_json, clienteSlugResolvido: cliente_slug });

  // V3 P2.6 D1 — a operacao que gerou o numero passa a ficar registrada.
  const contaDaEntrega = await resolverContaCompletaDaEntrega({
    clienteContaIdRaw: body?.cliente_conta_id ?? body?.clienteContaId,
    clienteId: cliente_id,
  });
  const cliente_conta_id = contaDaEntrega ? contaDaEntrega.id : null;
  validarCoerenciaComConta({ tipo, periodo, payload: body?.payload_json, conta: contaDaEntrega });
  await exigirIdentidadeDoFechamento({ tipo, periodo, payload: body?.payload_json, conta: contaDaEntrega, clienteId: cliente_id });

  // V3 P2.6 D4 — reprocessar nao pode duplicar em silencio.
  const existente = await encontrarEntregaDaCompetencia({
    tipo, clienteId: cliente_id, clienteContaId: cliente_conta_id, periodo,
  });
  if (existente) {
    const querSubstituir = body?.substituir === true || String(body?.substituir || "").toLowerCase() === "true";
    if (!querSubstituir) {
      // Devolve o id existente para o frontend poder oferecer "substituir"
      // em vez de criar um segundo link publico do mesmo mes.
      throw criarErroHttp(409, {
        ok: false,
        code: "ENTREGA_JA_EXISTE",
        erro: "Ja existe uma entrega desta competencia para este cliente/operacao. Use substituir=true para atualizar a existente.",
        entregaId: existente.id,
        publicado: !!existente.publicado,
      });
    }
    // Substituicao explicita de uma entrega que NUNCA teve link publico
    // (rascunho): ATUALIZA no lugar — nao ha link historico a proteger e nao
    // se acumulam rascunhos da mesma competencia.
    //
    // Entrega que JA teve link (token_publico existe, publicada ou depois
    // despublicada) e historico: o link divulgado identifica ESTA linha, e
    // reescrever o payload_json dela fazia o link antigo passar a abrir os
    // numeros do fechamento novo. Nesse caso nao se atualiza: segue para o
    // INSERT abaixo e o fechamento novo nasce como registro independente
    // (rascunho, sem token), ganhando o proprio link so quando for publicado.
    // O link antigo continua valido ate ser despublicado explicitamente.
    if (!existente.token_publico) {
      return atualizarEntrega({
        idRaw: existente.id,
        body: { ...body, substituir: undefined },
        userId,
      });
    }
  }

  const payloadInput = body?.payload_json;
  const payloadVazio =
    payloadInput === null ||
    payloadInput === undefined ||
    (typeof payloadInput === "object" && !Array.isArray(payloadInput) && Object.keys(payloadInput || {}).length === 0);

  const payload_json = payloadVazio
    ? buildPayloadPadrao({
        tipo,
        titulo,
        periodo,
        cliente: cliente
          ? { id: cliente.id, slug: cliente.slug, nome: cliente.nome }
          : cliente_slug || cliente_nome
            ? { id: cliente_id, slug: cliente_slug, nome: cliente_nome }
            : null,
      })
    : sanitizarComparativoNovo(payloadInput, periodoParaRetrato(periodo));

  const ins = await pool.query(
    `INSERT INTO entregas_cliente
      (tipo, cliente_id, cliente_conta_id, cliente_slug, cliente_nome, titulo, periodo,
       status, publicado, payload_json, origem_tipo, origem_id, created_by, expires_at)
     VALUES
      ($1,$2,$13,$3,$4,$5,$6,$7,false,$8,$9,$10,$11,$12)
     RETURNING
      id, tipo, cliente_id, cliente_conta_id, cliente_slug, cliente_nome, titulo, periodo, status,
      token_publico, publicado, payload_json, origem_tipo, origem_id,
      created_by, created_at, updated_at, published_at, expires_at`,
    [
      tipo,
      cliente_id,
      cliente_slug,
      cliente_nome,
      titulo,
      periodo,
      status,
      payload_json,
      origemTipo,
      origemId,
      userId || null,
      expiresAt,
      cliente_conta_id, // $13
    ]
  );

  return { ok: true, entrega: ins.rows[0] };
}

// `clienteIdsPermitidos`: carteira do usuario aplicada EM SQL. Antes o
// controller filtrava o array JA paginado pelo LIMIT/OFFSET e devolvia o
// `total` sem filtro — vazamento de contagem e paginas curtas/vazias. Passando
// a lista para ca, o COUNT e a paginacao concordam com o que o usuario pode ver.
// `null`/`undefined` = sem restricao (admin ou chamada interna); array VAZIO =
// carteira vazia, que devolve zero linhas (fail-closed), nunca "sem filtro".
async function listarEntregas({ query, clienteIdsPermitidos = null }) {
  const tipo = query?.tipo ? String(query.tipo).trim() : "";
  if (tipo && !TIPOS_PERMITIDOS.has(tipo)) {
    throw criarErroHttp(400, { ok: false, erro: "tipo inválido." });
  }

  const clienteSlug = query?.cliente_slug ? normalizarSlug(query.cliente_slug) : "";
  const clienteIdRaw = query?.cliente_id;
  const clienteIdParsed =
    clienteIdRaw === null || clienteIdRaw === undefined || String(clienteIdRaw).trim() === ""
      ? null
      : parseInt(clienteIdRaw, 10);
  const clienteId = Number.isFinite(clienteIdParsed) ? clienteIdParsed : null;

  const publicadoRaw = query?.publicado;
  const publicado =
    publicadoRaw === undefined || publicadoRaw === null || String(publicadoRaw).trim() === ""
      ? null
      : String(publicadoRaw).trim().toLowerCase() === "true";

  const limitRaw = parseInt(query?.limit, 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.max(limitRaw, 1), 500) : 100;

  const offsetRaw = parseInt(query?.offset, 10);
  const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

  const where = [];
  const params = [];

  if (tipo) {
    params.push(tipo);
    where.push(`tipo = $${params.length}`);
  }
  if (clienteId !== null) {
    params.push(clienteId);
    where.push(`cliente_id = $${params.length}`);
  } else if (clienteSlug) {
    params.push(clienteSlug);
    where.push(`cliente_slug = $${params.length}`);
  }
  if (publicado !== null) {
    params.push(publicado);
    where.push(`publicado = $${params.length}`);
  }

  // V3 P2.6 D1 — filtro por operacao. `incluirSemConta` (default true) mantem
  // as entregas antigas (cliente_conta_id NULL) visiveis: elas nao pertencem a
  // outra conta, elas nao tem conta registrada. Esconde-las seria fingir que
  // o historico do cliente comeca na migracao.
  const contaIdRaw = query?.cliente_conta_id ?? query?.clienteContaId;
  const contaIdParsed =
    contaIdRaw === null || contaIdRaw === undefined || String(contaIdRaw).trim() === ""
      ? null
      : parseInt(contaIdRaw, 10);
  const contaId = Number.isFinite(contaIdParsed) && contaIdParsed > 0 ? contaIdParsed : null;
  if (contaId !== null) {
    params.push(contaId);
    const semConta = String(query?.incluir_sem_conta ?? "true").toLowerCase() !== "false";
    where.push(semConta
      ? `(cliente_conta_id = $${params.length} OR cliente_conta_id IS NULL)`
      : `cliente_conta_id = $${params.length}`);
  }

  if (Array.isArray(clienteIdsPermitidos)) {
    if (!clienteIdsPermitidos.length) {
      // Carteira vazia: nao existe entrega visivel. Nao cai em "sem filtro".
      return { ok: true, total: 0, entregas: [] };
    }
    params.push(clienteIdsPermitidos);
    where.push(`cliente_id = ANY($${params.length}::int[])`);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const totalResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM entregas_cliente ${whereSql}`,
    params
  );

  params.push(limit);
  const limitIndex = params.length;
  params.push(offset);
  const offsetIndex = params.length;

  // Financeiro V3 (Relatórios gerados) — resumo de LEITURA do fechamento
  // gravado, para a lista dizer o modo e a cobertura sem trazer o
  // payload_json inteiro (nem um GET por linha). Só projeção: nenhum
  // filtro, ordem ou paginação muda. Entrega sem summary devolve null.
  const result = await pool.query(
    `SELECT
        id, tipo, cliente_id, cliente_conta_id, cliente_slug, cliente_nome, titulo, periodo, status,
        token_publico, publicado, origem_tipo, origem_id,
        created_by, created_at, updated_at, published_at, expires_at,
        payload_json->'summary'->>'calculationMode' AS modo_calculo,
        payload_json->'summary'->>'calculatedCoveragePercent' AS cobertura_custo_percentual,
        COALESCE(payload_json->>'marketplace', payload_json->'metadados'->>'marketplace') AS marketplace_payload
       FROM entregas_cliente
       ${whereSql}
       ORDER BY created_at DESC, id DESC
       LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
    params
  );

  return { ok: true, total: totalResult.rows[0]?.total || 0, entregas: result.rows };
}

async function buscarEntregaPorId({ idRaw }) {
  const id = parseInt(idRaw, 10);
  if (!Number.isFinite(id) || id <= 0) {
    throw criarErroHttp(400, { ok: false, erro: "id inválido." });
  }

  const r = await pool.query("SELECT * FROM entregas_cliente WHERE id = $1", [id]);
  if (!r.rows.length) throw criarErroHttp(404, { ok: false, erro: "Entrega não encontrada." });
  return { ok: true, entrega: r.rows[0] };
}

async function atualizarEntrega({ idRaw, body, userId = null }) {
  const id = parseInt(idRaw, 10);
  if (!Number.isFinite(id) || id <= 0) {
    throw criarErroHttp(400, { ok: false, erro: "id inválido." });
  }

  const atual = await pool.query("SELECT * FROM entregas_cliente WHERE id = $1", [id]);
  if (!atual.rows.length) throw criarErroHttp(404, { ok: false, erro: "Entrega não encontrada." });

  const patches = [];
  const params = [];

  // Entrega que JA teve link publico (token_publico existe, publicada ou
  // depois despublicada) e historica: o link divulgado identifica ESTA linha.
  // Os campos que definem o que ela representa (tipo, titulo, periodo,
  // payload_json, cliente, operacao) nao podem mudar; PATCH que nao muda nada
  // de fato (ex.: segundo "Gerar link" do legado reenviando os mesmos dados) e
  // aceito. status e expires_at sao operacionais e seguem editaveis.
  const comLink = !!atual.rows[0].token_publico;
  const camposHistoricosAlterados = [];
  // E6: o conteúdo de um rascunho só é substituído DEPOIS de copiado para
  // entregas_cliente_revisoes (mesmo comando SQL, abaixo).
  let substituiConteudo = false;

  if (Object.prototype.hasOwnProperty.call(body || {}, "tipo")) {
    const tipo = validarTipo(body.tipo);
    if (comLink && tipo !== atual.rows[0].tipo) camposHistoricosAlterados.push("tipo");
    params.push(tipo);
    patches.push(`tipo = $${params.length}`);
  }

  if (Object.prototype.hasOwnProperty.call(body || {}, "titulo")) {
    const titulo = validarTitulo(body.titulo);
    if (comLink && titulo !== atual.rows[0].titulo) camposHistoricosAlterados.push("titulo");
    params.push(titulo);
    patches.push(`titulo = $${params.length}`);
  }

  if (Object.prototype.hasOwnProperty.call(body || {}, "periodo")) {
    const periodoNovo = normalizarPeriodoParaEscrita(body?.periodo);
    // Linhas anteriores ao P2.6 guardam texto livre ("Maio 2026"); compara
    // pela mesma normalizacao para nao acusar mudanca onde nao ha.
    if (comLink && periodoNovo !== normalizarPeriodoParaEscrita(atual.rows[0].periodo)) {
      camposHistoricosAlterados.push("periodo");
    }
    params.push(periodoNovo);
    patches.push(`periodo = $${params.length}`);
  }

  const periodoFinal = Object.prototype.hasOwnProperty.call(body || {}, "periodo")
    ? normalizarPeriodoParaEscrita(body?.periodo)
    : normalizarPeriodoParaEscrita(atual.rows[0].periodo);

  if (Object.prototype.hasOwnProperty.call(body || {}, "payload_json")) {
    const payloadBruto = body?.payload_json;
    if (payloadBruto === null || payloadBruto === undefined || typeof payloadBruto !== "object" || Array.isArray(payloadBruto)) {
      throw criarErroHttp(400, { ok: false, erro: "payload_json inválido." });
    }
    const payloadGravado = atual.rows[0].payload_json;
    // Sanitiza o retrato ANTES da comparação de conteúdo histórico e leva o
    // que já estava gravado quando o payload novo não traz a chave.
    const payload = payloadParaAtualizacao(payloadBruto, payloadGravado, periodoParaRetrato(periodoFinal));
    // JSON round-trip: o que o cliente mandou, como o banco (jsonb) devolveria.
    const mudouConteudo = !isDeepStrictEqual(JSON.parse(JSON.stringify(payload)), payloadGravado);
    if (comLink && mudouConteudo) {
      camposHistoricosAlterados.push("payload_json");
    }
    substituiConteudo = mudouConteudo;
    params.push(payload);
    patches.push(`payload_json = $${params.length}`);
  }

  if (Object.prototype.hasOwnProperty.call(body || {}, "expires_at")) {
    const expiresAt = parseTimestampOrNull(body?.expires_at);
    params.push(expiresAt);
    patches.push(`expires_at = $${params.length}`);
  }

  if (Object.prototype.hasOwnProperty.call(body || {}, "status")) {
    const status = String(body?.status || "").trim();
    if (!status) throw criarErroHttp(400, { ok: false, erro: "status inválido." });
    params.push(statusCoerente(status, atual.rows[0].publicado === true));
    patches.push(`status = $${params.length}`);
  }

  let contaFinalId = atual.rows[0].cliente_conta_id ?? null;
  let contaFinal = null;
  let cliente_slug_final = atual.rows[0].cliente_slug;
  let clienteIdFinal = atual.rows[0].cliente_id;

  if (Object.prototype.hasOwnProperty.call(body || {}, "cliente_id") ||
      Object.prototype.hasOwnProperty.call(body || {}, "cliente_slug") ||
      Object.prototype.hasOwnProperty.call(body || {}, "cliente_nome")) {
    const cliente = await buscarClientePorSlugOuId({
      clienteIdRaw: body?.cliente_id,
      clienteSlugRaw: body?.cliente_slug,
    });

    const cliente_id = cliente ? cliente.id : null;
    const cliente_slug = cliente ? cliente.slug : (body?.cliente_slug ? normalizarSlug(body.cliente_slug) : null);
    const cliente_nome = cliente ? cliente.nome : (body?.cliente_nome ? String(body.cliente_nome).trim() : null);
    cliente_slug_final = cliente_slug;

    clienteIdFinal = cliente_id;

    // id e slug identificam o cliente; o nome so conta quando veio do body
    // (cliente nao resolvido), para renomear o cliente nao acusar mudanca.
    if (comLink && (
      (cliente_id ?? null) !== (atual.rows[0].cliente_id ?? null)
      || (cliente_slug ?? null) !== (atual.rows[0].cliente_slug ?? null)
      || (!cliente && (cliente_nome ?? null) !== (atual.rows[0].cliente_nome ?? null))
    )) {
      camposHistoricosAlterados.push("cliente");
    }

    params.push(cliente_id);
    patches.push(`cliente_id = $${params.length}`);
    params.push(cliente_slug);
    patches.push(`cliente_slug = $${params.length}`);
    params.push(cliente_nome);
    patches.push(`cliente_nome = $${params.length}`);
  }

  const payloadParaValidar = Object.prototype.hasOwnProperty.call(body || {}, "payload_json")
    ? body.payload_json
    : atual.rows[0].payload_json;
  validarIdentidadeFechamento({ payloadJson: payloadParaValidar, clienteSlugResolvido: cliente_slug_final });

  // V3 P2.6 D1 — registrar (ou limpar) a operacao de uma entrega ja criada.
  // Validado contra o cliente FINAL: se o mesmo PATCH tambem troca o cliente,
  // a conta tem que pertencer ao cliente NOVO, nunca ao antigo.
  if (Object.prototype.hasOwnProperty.call(body || {}, "cliente_conta_id")
      || Object.prototype.hasOwnProperty.call(body || {}, "clienteContaId")) {
    const bruto = Object.prototype.hasOwnProperty.call(body || {}, "cliente_conta_id")
      ? body.cliente_conta_id
      : body.clienteContaId;
    const contaResolvida = await resolverContaCompletaDaEntrega({
      clienteContaIdRaw: bruto,
      clienteId: clienteIdFinal,
    });
    const contaId = contaResolvida ? contaResolvida.id : null;
    contaFinal = contaResolvida;
    contaFinalId = contaId;
    if (comLink && (contaId ?? null) !== (atual.rows[0].cliente_conta_id ?? null)) {
      camposHistoricosAlterados.push("cliente_conta_id");
    }
    params.push(contaId);
    patches.push(`cliente_conta_id = $${params.length}`);
  } else if (Object.prototype.hasOwnProperty.call(body || {}, "cliente_id")
             || Object.prototype.hasOwnProperty.call(body || {}, "cliente_slug")) {
    // Trocou o cliente sem dizer a nova conta: a operacao antiga passou a ser
    // de outro cliente, entao ela DEIXA de valer. Limpar e a resposta honesta
    // (mesma logica de P2.4 na transferencia de Squad).
    if (atual.rows[0].cliente_conta_id != null && clienteIdFinal !== atual.rows[0].cliente_id) {
      params.push(null);
      patches.push(`cliente_conta_id = $${params.length}`);
      contaFinalId = null;
    }
  }

  if (camposHistoricosAlterados.length) {
    throw criarErroHttp(409, {
      ok: false,
      code: "ENTREGA_PUBLICADA_IMUTAVEL",
      erro: "Esta entrega ja teve link publico e nao pode ter seu conteudo alterado. Crie uma nova entrega para o novo fechamento.",
      entregaId: id,
      campos: camposHistoricosAlterados,
    });
  }

  if (!patches.length) {
    throw criarErroHttp(400, { ok: false, erro: "Nenhum campo para atualizar." });
  }

  // Coerencia conta x marketplace x competencia com os valores FINAIS, so
  // quando o PATCH mexe no que define o documento (status/expires_at sozinhos
  // nao revalidam registros antigos).
  const temCampo = (c) => Object.prototype.hasOwnProperty.call(body || {}, c);
  if (["tipo", "periodo", "payload_json", "cliente_conta_id", "clienteContaId", "cliente_id", "cliente_slug"].some(temCampo)) {
    if (contaFinalId != null && !contaFinal) {
      const r = await pool.query("SELECT id, marketplace FROM cliente_contas WHERE id = $1", [contaFinalId]);
      contaFinal = (r && r.rows && r.rows[0]) || { id: contaFinalId, marketplace: null };
    }
    validarCoerenciaComConta({
      tipo: temCampo("tipo") ? validarTipo(body.tipo) : atual.rows[0].tipo,
      periodo: temCampo("periodo") ? normalizarPeriodoParaEscrita(body?.periodo) : normalizarPeriodoParaEscrita(atual.rows[0].periodo),
      payload: temCampo("payload_json") ? body.payload_json : atual.rows[0].payload_json,
      conta: contaFinalId != null ? contaFinal : null,
    });
    // Tirar a conta de um fechamento que a tinha nao pode cria-lo ambiguo.
    if (contaFinalId == null && atual.rows[0].cliente_conta_id != null) {
      await exigirIdentidadeDoFechamento({
        tipo: temCampo("tipo") ? validarTipo(body.tipo) : atual.rows[0].tipo,
        periodo: normalizarPeriodoParaEscrita(temCampo("periodo") ? body?.periodo : atual.rows[0].periodo),
        payload: temCampo("payload_json") ? body.payload_json : atual.rows[0].payload_json,
        conta: null,
        clienteId: clienteIdFinal,
      });
    }
  }

  patches.push(`updated_at = NOW()`);

  params.push(id);
  const update = `UPDATE entregas_cliente SET ${patches.join(", ")} WHERE id = $${params.length} RETURNING *`;
  if (!substituiConteudo) {
    const r = await pool.query(update, params);
    return { ok: true, entrega: r.rows[0] };
  }

  // A linha ANTERIOR inteira vira revisão no MESMO comando que a substitui:
  // os dois sub-comandos veem o mesmo snapshot (o SELECT lê o conteúdo
  // antigo) e são atômicos — não existe substituição sem revisão.
  params.push(userId == null ? null : Number(userId));
  const idParam = `$${params.length - 1}`;
  const sql = `WITH revisao AS (
      INSERT INTO entregas_cliente_revisoes
        (entrega_id, revisao, motivo, tipo, titulo, periodo, status, publicado, cliente_conta_id,
         payload_json, entrega_atualizada_em, substituida_por)
      SELECT e.id,
             COALESCE((SELECT MAX(r.revisao) FROM entregas_cliente_revisoes r WHERE r.entrega_id = e.id), 0) + 1,
             'substituicao', e.tipo, e.titulo, e.periodo, e.status, e.publicado, e.cliente_conta_id,
             e.payload_json, e.updated_at, $${params.length}
        FROM entregas_cliente e
       WHERE e.id = ${idParam}
      RETURNING id
    )
    ${update}`;
  let r;
  try {
    r = await pool.query(sql, params);
  } catch (err) {
    // Tabela ainda não criada (boot falhou nessa etapa): cria e tenta uma vez.
    if (err?.code !== "42P01") throw err;
    await require("./schema/schemaEnsure").ensureFinanceiroCenariosRevisoesSchema();
    r = await pool.query(sql, params);
  }
  return { ok: true, entrega: r.rows[0] };
}

// Histórico de uma entrega: as versões substituídas, da mais nova para a mais
// antiga. Sem o payload (pode ser grande) — `lerRevisaoEntrega` traz um.
async function listarRevisoesEntrega({ idRaw }) {
  const id = parseInt(idRaw, 10);
  if (!Number.isFinite(id) || id <= 0) throw criarErroHttp(400, { ok: false, erro: "id inválido." });
  const r = await pool.query(
    `SELECT r.id, r.revisao, r.motivo, r.status, r.publicado, r.periodo, r.cliente_conta_id,
            r.entrega_atualizada_em, r.criado_em, r.substituida_por, u.nome AS substituida_por_nome,
            r.payload_json->'metadados'->>'fonteVendas' AS fonte_vendas,
            r.payload_json->'metadados'->>'versaoCalculo' AS versao_calculo,
            r.payload_json->'metadados'->'shopeeApi'->>'calculoId' AS calculo_id
       FROM entregas_cliente_revisoes r
       LEFT JOIN users u ON u.id = r.substituida_por
      WHERE r.entrega_id = $1
      ORDER BY r.revisao DESC`,
    [id]
  ).catch((err) => {
    if (err?.code === "42P01") return { rows: [] };
    throw err;
  });
  return {
    ok: true,
    revisoes: r.rows.map((x) => ({
      id: Number(x.id),
      revisao: Number(x.revisao),
      motivo: x.motivo,
      status: x.status,
      publicado: !!x.publicado,
      periodo: x.periodo,
      clienteContaId: x.cliente_conta_id == null ? null : Number(x.cliente_conta_id),
      conteudoDe: x.entrega_atualizada_em,
      substituidaEm: x.criado_em,
      substituidaPor: x.substituida_por == null ? null : { id: Number(x.substituida_por), nome: x.substituida_por_nome || null },
      fonteVendas: x.fonte_vendas || null,
      versaoCalculo: x.versao_calculo || null,
      calculoId: x.calculo_id != null && /^\d+$/.test(String(x.calculo_id)) ? Number(x.calculo_id) : null,
    })),
  };
}

async function lerRevisaoEntrega({ idRaw, revisaoRaw }) {
  const id = parseInt(idRaw, 10);
  const revisao = parseInt(revisaoRaw, 10);
  if (!Number.isFinite(id) || id <= 0 || !Number.isFinite(revisao) || revisao <= 0) {
    throw criarErroHttp(400, { ok: false, erro: "id ou revisão inválidos." });
  }
  const r = await pool.query(
    `SELECT id, entrega_id, revisao, motivo, tipo, titulo, periodo, status, publicado, cliente_conta_id,
            payload_json, entrega_atualizada_em, criado_em
       FROM entregas_cliente_revisoes WHERE entrega_id = $1 AND revisao = $2`,
    [id, revisao]
  ).catch((err) => {
    if (err?.code === "42P01") return { rows: [] };
    throw err;
  });
  if (!r.rows.length) throw criarErroHttp(404, { ok: false, erro: "Revisão não encontrada." });
  return { ok: true, revisao: r.rows[0] };
}

function publicacaoShopeeApiLiberada(env = process.env) {
  return String(env.SHOPEE_FECHAMENTO_API_PUBLICACAO || "").trim().toLowerCase() === "true";
}

async function publicarEntrega({ idRaw }) {
  const id = parseInt(idRaw, 10);
  if (!Number.isFinite(id) || id <= 0) {
    throw criarErroHttp(400, { ok: false, erro: "id inválido." });
  }

  const atual = await pool.query(
    `SELECT e.id, e.token_publico, e.tipo, e.cliente_conta_id,
            e.payload_json->'metadados'->>'fonteVendas' AS fonte_vendas,
            COALESCE(e.payload_json->>'marketplace', e.payload_json->'metadados'->>'marketplace') AS marketplace_payload,
            cc.marketplace AS marketplace_conta,
            e.payload_json->'entrega'->'comparativo' AS comparativo,
            e.payload_json->'summary' AS summary
       FROM entregas_cliente e
       LEFT JOIN cliente_contas cc ON cc.id = e.cliente_conta_id
      WHERE e.id = $1`,
    [id]
  );
  if (!atual.rows.length) throw criarErroHttp(404, { ok: false, erro: "Entrega não encontrada." });

  // Documento de outro marketplace gravado nesta conta (auditoria 17/12): nao
  // ganha link novo nem e republicado. O que ja foi publicado nao e tocado.
  {
    const r = atual.rows[0];
    const mkDoc = normalizarMarketplace(r.marketplace_payload);
    const mkConta = normalizarMarketplace(r.marketplace_conta);
    if (r.tipo === "fechamento_mensal" && r.cliente_conta_id != null && mkDoc && mkConta && mkDoc !== mkConta) {
      throw criarErroHttp(409, {
        ok: false,
        code: "MARKETPLACE_INCOMPATIVEL",
        erro: `Este fechamento e de ${mkDoc}, mas esta gravado numa conta ${mkConta}. Ele nao pode ser publicado.`,
        marketplaceDocumento: mkDoc,
        marketplaceConta: mkConta,
      });
    }
  }

  // Comparativo gravado tem que bater com o fechamento atual no último mês.
  if (comparativoDesatualizado(atual.rows[0].comparativo, atual.rows[0].summary)) {
    throw criarErroHttp(409, {
      ok: false,
      code: "COMPARATIVO_DESATUALIZADO",
      erro: "O fechamento mudou depois que o comparativo foi incluído. Inclua de novo ou remova a seção antes de publicar.",
    });
  }

  // Fechamento Shopee via API: o relatório público ainda não foi homologado
  // para o summary 2.0 (bruto comercial × receita concluída). Até lá a entrega
  // é salva e consultada internamente, mas não ganha link público.
  if (atual.rows[0].fonte_vendas === "api-shopee" && !publicacaoShopeeApiLiberada()) {
    throw criarErroHttp(409, {
      ok: false,
      code: "PUBLICACAO_SHOPEE_API_NAO_HOMOLOGADA",
      erro: "Publicar o fechamento Shopee via API para o cliente ainda não está liberado (relatório público em homologação).",
    });
  }

  const token = atual.rows[0].token_publico || gerarTokenPublico();

  const upd = await pool.query(
    `UPDATE entregas_cliente
        SET publicado = true,
            status = 'publicado',
            token_publico = $1,
            published_at = COALESCE(published_at, NOW()),
            updated_at = NOW()
      WHERE id = $2
      RETURNING *`,
    [token, id]
  );

  return { ok: true, entrega: upd.rows[0] };
}

async function despublicarEntrega({ idRaw }) {
  const id = parseInt(idRaw, 10);
  if (!Number.isFinite(id) || id <= 0) {
    throw criarErroHttp(400, { ok: false, erro: "id inválido." });
  }

  const atual = await pool.query("SELECT id FROM entregas_cliente WHERE id = $1", [id]);
  if (!atual.rows.length) throw criarErroHttp(404, { ok: false, erro: "Entrega não encontrada." });

  const upd = await pool.query(
    `UPDATE entregas_cliente
        SET publicado = false,
            status = 'rascunho',
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [id]
  );

  return { ok: true, entrega: upd.rows[0] };
}

async function excluirEntrega({ idRaw }) {
  const id = parseInt(idRaw, 10);
  if (!Number.isFinite(id) || id <= 0) {
    throw criarErroHttp(400, { ok: false, erro: "id inválido." });
  }

  const del = await pool.query("DELETE FROM entregas_cliente WHERE id = $1 RETURNING id", [id]);
  if (!del.rows.length) throw criarErroHttp(404, { ok: false, erro: "Entrega não encontrada." });
  return { ok: true };
}

async function buscarEntregaPublicaPorToken({ tokenRaw }) {
  const token = String(tokenRaw || "").trim();
  if (!token) throw criarErroHttp(400, { ok: false, erro: "token é obrigatório." });

  const r = await pool.query(
    `SELECT
        id, tipo, cliente_slug, cliente_nome, titulo, periodo,
        payload_json, publicado, created_at, updated_at, published_at, expires_at
       FROM entregas_cliente
      WHERE token_publico = $1
        AND publicado = true
        AND (expires_at IS NULL OR expires_at > NOW())
      LIMIT 1`,
    [token]
  );

  if (!r.rows.length) {
    throw criarErroHttp(404, { ok: false, erro: "Entrega não encontrada ou não publicada." });
  }

  return { ok: true, entrega: r.rows[0] };
}

module.exports = {
  criarEntrega,
  listarEntregas,
  buscarEntregaPorId,
  atualizarEntrega,
  listarRevisoesEntrega,
  lerRevisaoEntrega,
  publicarEntrega,
  despublicarEntrega,
  excluirEntrega,
  buscarEntregaPublicaPorToken,
};

