// server/services/meliAnuncios/meliPedidosSellerService.js
// -----------------------------------------------------------------------------
// Pedido ao seller: link publico temporario para o vendedor informar custo,
// estoque, codigo de barras e medidas da caixa dos rascunhos da upagem.
// Nunca escreve no Mercado Livre; aplicar so mexe nos rascunhos locais.
// -----------------------------------------------------------------------------

const crypto = require("crypto");
const rascunhosService = require("./meliRascunhosService");
const anunciosService = require("./meliAnunciosService");
const { atributosVaziosDaFicha } = require("./meliRascunhoPendencias");

const _dbModule = require("../../config/database");
const db =
  _dbModule && typeof _dbModule.query === "function"
    ? _dbModule
    : _dbModule.pool || _dbModule.default || _dbModule;

const STATUS = Object.freeze({
  ABERTO: "aberto",
  RESPONDIDO: "respondido",
  APLICADO: "aplicado",
  CANCELADO: "cancelado",
  EXPIRADO: "expirado",
});

const TOKEN_RE = /^[0-9a-f]{64}$/;
const LIMITE_LISTA = 50;
const LIMITE_PRODUTOS = 200;
const LIMITE_CAMPOS_POR_PRODUTO = 200;
const LIMITE_CAMPOS_FICHA = 150;
const TETO_OPCOES_LIVRES = 50;
const TETO_OPCOES_FECHADAS = 1000;
const CHAVES_DA_FICHA = ["secao", "categoriaId", "livre", "opcoes", "unidades", "unidadePadrao", "max"];
const MOTIVO_NAO_ENCONTRADO = "Link inválido ou expirado.";
const MOTIVO_PEDIDO_FECHADO = "Este pedido já foi fechado.";
const MOTIVO_RESPOSTAS_ENVIADAS = "Estas respostas já foram enviadas.";

const CAMPOS_DO_SELLER = {
  custo: {
    tipo: "moeda",
    unidade: "R$",
    rotulo: "Quanto você paga por unidade (custo)",
  },
  estoque: {
    tipo: "inteiro",
    unidade: "un",
    rotulo: "Quantas unidades você tem em estoque",
  },
  "atributo:GTIN": {
    tipo: "gtin",
    unidade: null,
    rotulo: "Código de barras (EAN)",
  },
  "atributo:SELLER_PACKAGE_LENGTH": {
    tipo: "cm",
    unidade: "cm",
    rotulo: "Comprimento da caixa",
  },
  "atributo:SELLER_PACKAGE_WIDTH": {
    tipo: "cm",
    unidade: "cm",
    rotulo: "Largura da caixa",
  },
  "atributo:SELLER_PACKAGE_HEIGHT": {
    tipo: "cm",
    unidade: "cm",
    rotulo: "Altura da caixa",
  },
  "atributo:SELLER_PACKAGE_WEIGHT": {
    tipo: "kg",
    unidade: "kg",
    rotulo: "Peso da caixa com o produto",
  },
};

const ATRIBUTOS_EMBALAGEM = {
  "atributo:SELLER_PACKAGE_LENGTH": "SELLER_PACKAGE_LENGTH",
  "atributo:SELLER_PACKAGE_WIDTH": "SELLER_PACKAGE_WIDTH",
  "atributo:SELLER_PACKAGE_HEIGHT": "SELLER_PACKAGE_HEIGHT",
  "atributo:SELLER_PACKAGE_WEIGHT": "SELLER_PACKAGE_WEIGHT",
};

let _schemaPronto = false;

async function ensureSchema() {
  if (_schemaPronto) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS meli_pedidos_seller (
      id             SERIAL PRIMARY KEY,
      token          TEXT NOT NULL UNIQUE,
      cliente_id     INTEGER NOT NULL,
      cliente_slug   TEXT NOT NULL,
      rascunho_ids   INTEGER[] NOT NULL DEFAULT '{}',
      status         TEXT NOT NULL DEFAULT 'aberto',
      campos_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
      respostas_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      criado_por     INTEGER,
      criado_em      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      atualizado_em  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expira_em      TIMESTAMPTZ NOT NULL,
      respondido_em  TIMESTAMPTZ,
      aplicado_em    TIMESTAMPTZ
    );
  `);
  await db.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_meli_pedidos_seller_aberto ON meli_pedidos_seller (cliente_id) WHERE status = 'aberto';`
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS idx_meli_pedidos_seller_cliente ON meli_pedidos_seller (cliente_id, criado_em DESC);`
  );
  _schemaPronto = true;
}

function erroHttp(status, codigo, motivo) {
  const err = new Error(motivo);
  err.statusCode = status;
  err.codigo = codigo;
  return err;
}

function erroNaoEncontrado() {
  return erroHttp(404, "NAO_ENCONTRADO", MOTIVO_NAO_ENCONTRADO);
}

function texto(v) {
  return v == null ? "" : String(v).trim();
}

function temChave(obj, chave) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, chave);
}

function gerarToken() {
  return crypto.randomBytes(32).toString("hex");
}

function tokenValido(token) {
  return typeof token === "string" && TOKEN_RE.test(token);
}

function camposDasPendencias(rascunhoId, itensPendencia) {
  const ridBruto = Number(rascunhoId);
  const rid = Number.isInteger(ridBruto) ? ridBruto : rascunhoId;
  const out = [];
  const vistos = new Set();
  for (const item of Array.isArray(itensPendencia) ? itensPendencia : []) {
    if (!item || item.quem !== "seller") continue;
    const id = String(item.id || "");
    if (!temChave(CAMPOS_DO_SELLER, id) || vistos.has(id)) continue;
    vistos.add(id);
    const def = CAMPOS_DO_SELLER[id];
    out.push({
      rascunhoId: rid,
      id,
      rotulo: def.rotulo,
      tipo: def.tipo,
      unidade: def.unidade,
      obrigatorio: !!item.bloqueia,
    });
  }
  return out;
}

function normalizarNomeBooleano(nome) {
  const s = String(nome == null ? "" : nome)
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (s === "sim" || s === "yes") return "sim";
  if (s === "nao" || s === "no") return "nao";
  return null;
}

function normalizarOpcoes(values) {
  const out = [];
  const vistos = new Set();
  for (const v of Array.isArray(values) ? values : []) {
    if (!v) continue;
    const id = v.id == null ? "" : String(v.id).trim();
    const nome = v.name == null ? "" : String(v.name).trim();
    if (!id && !nome) continue;
    const chave = `${id || nome}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    out.push({ id: id || nome, nome: nome || id });
  }
  return out;
}

function normalizarUnidades(allowedUnits) {
  const out = [];
  const vistos = new Set();
  for (const u of Array.isArray(allowedUnits) ? allowedUnits : []) {
    if (u == null) continue;
    let id = "";
    let nome = "";
    if (typeof u === "string") {
      id = u.trim();
      nome = id;
    } else if (typeof u === "object") {
      id = String(u.id != null ? u.id : u.name != null ? u.name : "").trim();
      nome = String(u.name != null ? u.name : u.id != null ? u.id : "").trim();
    }
    if (!id && !nome) continue;
    const chave = id || nome;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    out.push({ id: id || nome, nome: nome || id });
  }
  return out;
}

function normalizarUnidadePadrao(defaultUnit, unidades) {
  if (defaultUnit == null) return null;
  let id = "";
  if (typeof defaultUnit === "string") id = defaultUnit.trim();
  else if (typeof defaultUnit === "object") {
    id = String(defaultUnit.id != null ? defaultUnit.id : defaultUnit.name != null ? defaultUnit.name : "").trim();
  }
  if (!id) return null;
  const achada = (Array.isArray(unidades) ? unidades : []).find((u) => u && String(u.id) === id);
  return achada ? achada.id : null;
}

function eBooleanoSimNao(opcoes) {
  if (!Array.isArray(opcoes) || opcoes.length !== 2) return false;
  const vistos = new Set();
  for (const o of opcoes) {
    const n = normalizarNomeBooleano(o && o.nome);
    if (!n) return false;
    vistos.add(n);
  }
  return vistos.size === 2 && vistos.has("sim") && vistos.has("nao");
}

function maxDoAtributo(attr) {
  const bruto = Number(attr && attr.value_max_length);
  const base = Number.isFinite(bruto) && bruto > 0 ? bruto : 255;
  return Math.min(base, 1000);
}

function montarCampoDaFicha(rascunhoId, dados, attr) {
  const ridBruto = Number(rascunhoId);
  const rid = Number.isInteger(ridBruto) ? ridBruto : rascunhoId;
  const attrId = String(attr.id);
  const categoriaId = texto(dados && dados.category_id);
  const rotulo = texto(attr.name) || attrId;
  if (attrId === "GTIN") {
    if (attr.required) return { fora: rotulo };
    const def = CAMPOS_DO_SELLER["atributo:GTIN"];
    return {
      campo: {
        rascunhoId: rid,
        id: "atributo:GTIN",
        rotulo: def.rotulo,
        tipo: def.tipo,
        unidade: def.unidade,
        obrigatorio: false,
      },
    };
  }
  const vt = attr.value_type;
  const multivalued = !!(attr.tags && attr.tags.multivalued);
  const opcoesBase = normalizarOpcoes(attr.values);
  const temValues = opcoesBase.length > 0;
  let tipo = null;
  let livre = false;
  let opcoes = [];
  let unidades = [];
  let unidadePadrao = null;
  let max = null;

  if (vt === "number") {
    tipo = "numero";
  } else if (vt === "number_unit") {
    unidades = normalizarUnidades(attr.allowed_units);
    if (!unidades.length) return { fora: rotulo };
    tipo = "numero_unidade";
    unidadePadrao = normalizarUnidadePadrao(attr.default_unit, unidades);
  } else if (vt === "boolean") {
    if (!temValues) return { fora: rotulo };
    if (eBooleanoSimNao(opcoesBase)) {
      tipo = "booleano";
      opcoes = opcoesBase.slice();
      livre = false;
    } else {
      tipo = "lista";
      livre = false;
      opcoes = opcoesBase.slice();
      max = maxDoAtributo(attr);
    }
  } else if (vt === "list" || vt === "string") {
    max = maxDoAtributo(attr);
    if (multivalued) {
      tipo = "multi";
      livre = vt === "string" || !temValues;
      opcoes = opcoesBase.slice();
    } else if (temValues) {
      tipo = "lista";
      livre = vt === "string";
      opcoes = opcoesBase.slice();
    } else {
      tipo = "texto";
      livre = false;
      opcoes = [];
    }
  } else {
    return { fora: rotulo };
  }

  if (tipo === "lista" || tipo === "multi") {
    if (livre) opcoes = opcoes.slice(0, TETO_OPCOES_LIVRES);
    else if (opcoes.length > TETO_OPCOES_FECHADAS) return { fora: rotulo };
  }

  return {
    campo: {
      rascunhoId: rid,
      id: `atributo:${attrId}`,
      rotulo,
      tipo,
      unidade: null,
      obrigatorio: !!attr.required,
      secao: "ficha",
      categoriaId,
      livre,
      opcoes,
      unidades,
      unidadePadrao,
      max,
    },
  };
}

function camposDaFicha(rascunhoId, dados, atributosCategoria) {
  const d = dados || {};
  const candidatos = atributosVaziosDaFicha(d, atributosCategoria);
  const decisoes = [];
  let gtinAtual = null;
  for (const attr of candidatos) {
    const r = montarCampoDaFicha(rascunhoId, d, attr);
    if (r.campo) {
      if (r.campo.secao === "ficha") decisoes.push({ campo: r.campo });
      else gtinAtual = r.campo;
    } else {
      decisoes.push({ fora: r.fora });
    }
  }
  const ficha = decisoes.filter((x) => x.campo).map((x) => x.campo);
  const obrigatorios = ficha.filter((c) => c.obrigatorio);
  const opcionais = ficha.filter((c) => !c.obrigatorio);
  const selecionados = obrigatorios.slice(0, LIMITE_CAMPOS_FICHA);
  const sobra = LIMITE_CAMPOS_FICHA - selecionados.length;
  if (sobra > 0) selecionados.push(...opcionais.slice(0, sobra));
  const selecionadosSet = new Set(selecionados);
  const fora = [];
  for (const dec of decisoes) {
    if (dec.fora) fora.push(dec.fora);
    else if (dec.campo && !selecionadosSet.has(dec.campo)) fora.push(dec.campo.rotulo);
  }
  const campos = [];
  if (gtinAtual) campos.push(gtinAtual);
  campos.push(...selecionados);
  return { campos, fora };
}

function normalizarRespostasJson(valor) {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) return {};
  return valor;
}

function campoDto(c) {
  if (!c || typeof c !== "object") return c;
  if (c.secao === "ficha") {
    return {
      rascunhoId: c.rascunhoId,
      id: c.id,
      rotulo: c.rotulo,
      tipo: c.tipo,
      unidade: c.unidade === undefined ? null : c.unidade,
      obrigatorio: !!c.obrigatorio,
      secao: "ficha",
      categoriaId: c.categoriaId,
    };
  }
  return {
    rascunhoId: c.rascunhoId,
    id: c.id,
    rotulo: c.rotulo,
    tipo: c.tipo,
    unidade: c.unidade === undefined ? null : c.unidade,
    obrigatorio: !!c.obrigatorio,
  };
}

function paraPedido(row) {
  if (!row) return null;
  const rascunhoIds = Array.isArray(row.rascunho_ids)
    ? row.rascunho_ids.map((n) => Number(n))
    : [];
  const campos = (Array.isArray(row.campos_json) ? row.campos_json : []).map(campoDto);
  const respostas = normalizarRespostasJson(row.respostas_json);
  const token = row.token;
  return {
    id: row.id,
    status: row.status,
    token,
    caminho: `/pedido-seller.html?token=${token}`,
    clienteSlug: row.cliente_slug,
    rascunhoIds,
    campos,
    respostas,
    criadoEm: row.criado_em,
    expiraEm: row.expira_em,
    respondidoEm: row.respondido_em || null,
    aplicadoEm: row.aplicado_em || null,
    criadoPor: row.criado_por == null ? null : row.criado_por,
  };
}

function pedidoVencido(row) {
  if (!row || row.status !== STATUS.ABERTO) return false;
  const t = new Date(row.expira_em).getTime();
  return Number.isFinite(t) && t < Date.now();
}

async function expirarPorCliente(clienteId) {
  await db.query(
    `UPDATE meli_pedidos_seller
        SET status = 'expirado', atualizado_em = NOW()
      WHERE cliente_id = $1 AND status = 'aberto' AND expira_em < NOW() -- PEDIDOS_SELLER_EXPIRAR_CLIENTE`,
    [clienteId]
  );
}

async function expirarPorId(id, clienteId) {
  await db.query(
    `UPDATE meli_pedidos_seller
        SET status = 'expirado', atualizado_em = NOW()
      WHERE id = $1 AND cliente_id = $2 AND status = 'aberto' AND expira_em < NOW() -- PEDIDOS_SELLER_EXPIRAR_ID`,
    [id, clienteId]
  );
}

async function expirarPorToken(token) {
  await db.query(
    `UPDATE meli_pedidos_seller
        SET status = 'expirado', atualizado_em = NOW()
      WHERE token = $1 AND status = 'aberto' AND expira_em < NOW() -- PEDIDOS_SELLER_EXPIRAR_TOKEN`,
    [token]
  );
}

async function buscarAberto(clienteId) {
  const { rows } = await db.query(
    `SELECT * FROM meli_pedidos_seller
      WHERE cliente_id = $1 AND status = 'aberto'
      ORDER BY criado_em DESC LIMIT 1 -- PEDIDOS_SELLER_ABERTO`,
    [clienteId]
  );
  return rows[0] || null;
}

function normalizarEntradas(entradas) {
  const lista = Array.isArray(entradas) ? entradas : [];
  const porRascunho = new Map();
  for (const e of lista) {
    if (!e) continue;
    const rid = Number(e.rascunhoId);
    if (!Number.isInteger(rid) || rid <= 0) continue;
    if (!porRascunho.has(rid)) porRascunho.set(rid, []);
    const arr = porRascunho.get(rid);
    const vistos = new Set(arr.map((c) => c.id));
    for (const c of Array.isArray(e.campos) ? e.campos : []) {
      if (!c || !c.id || vistos.has(c.id)) continue;
      vistos.add(c.id);
      const campo = {
        rascunhoId: rid,
        id: c.id,
        rotulo: c.rotulo,
        tipo: c.tipo,
        unidade: c.unidade === undefined ? null : c.unidade,
        obrigatorio: !!c.obrigatorio,
      };
      for (const k of CHAVES_DA_FICHA) if (temChave(c, k)) campo[k] = c[k];
      arr.push(campo);
    }
  }
  const out = [];
  for (const [rascunhoId, campos] of porRascunho) {
    if (campos.length) out.push({ rascunhoId, campos });
  }
  return out;
}

async function inserirPedido({ clienteId, clienteSlug, entradas, userId }) {
  const token = gerarToken();
  const rascunhoIds = entradas.map((e) => e.rascunhoId);
  const campos = [];
  for (const e of entradas) for (const c of e.campos) campos.push({ ...c, rascunhoId: e.rascunhoId });
  const { rows } = await db.query(
    `INSERT INTO meli_pedidos_seller
       (token, cliente_id, cliente_slug, rascunho_ids, campos_json, criado_por, expira_em, atualizado_em)
     VALUES ($1, $2, $3, $4::integer[], $5::jsonb, $6, NOW() + INTERVAL '14 days', date_trunc('milliseconds', clock_timestamp()))
     RETURNING * -- PEDIDOS_SELLER_INSERIR`,
    [token, clienteId, clienteSlug, rascunhoIds, JSON.stringify(campos), userId == null ? null : userId]
  );
  const row = rows[0];
  return { criado: true, pedido: paraPedido(row), incluidos: rascunhoIds.slice() };
}

async function ampliarPedido({ aberto, entradas }) {
  let atual = aberto;
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const existentes = Array.isArray(atual.rascunho_ids) ? atual.rascunho_ids.map(Number) : [];
    const rascunhoIds = existentes.slice();
    const incluidos = [];
    for (const e of entradas) {
      if (!rascunhoIds.includes(e.rascunhoId)) {
        rascunhoIds.push(e.rascunhoId);
        incluidos.push(e.rascunhoId);
      }
    }
    let campos = Array.isArray(atual.campos_json) ? atual.campos_json.map((c) => ({ ...c })) : [];
    const respostas = {};
    const respostasBase = normalizarRespostasJson(atual.respostas_json);
    for (const k of Object.keys(respostasBase)) {
      const v = respostasBase[k];
      if (v && typeof v === "object" && !Array.isArray(v)) respostas[k] = { ...v };
      else respostas[k] = v;
    }

    // Ficha de outra categoria: remove a ficha antiga do rascunho e as
    // respostas que eram só dela; a entrada nova entra em seguida.
    for (const e of entradas) {
      const novosFicha = (Array.isArray(e.campos) ? e.campos : []).filter(
        (c) => c && c.secao === "ficha"
      );
      if (!novosFicha.length) continue;
      const antigosFicha = campos.filter(
        (c) => c && Number(c.rascunhoId) === Number(e.rascunhoId) && c.secao === "ficha"
      );
      if (!antigosFicha.length) continue;
      const catNova = texto(novosFicha[0].categoriaId);
      const catAntiga = texto(antigosFicha[0].categoriaId);
      if (catAntiga === catNova) continue;
      const idsAntigos = new Set(antigosFicha.map((c) => String(c.id)));
      campos = campos.filter(
        (c) => !(c && Number(c.rascunhoId) === Number(e.rascunhoId) && c.secao === "ficha")
      );
      const chaveResp = String(e.rascunhoId);
      if (temChave(respostas, chaveResp) && respostas[chaveResp] && typeof respostas[chaveResp] === "object") {
        const restantes = {};
        for (const id of Object.keys(respostas[chaveResp])) {
          if (!idsAntigos.has(String(id))) restantes[id] = respostas[chaveResp][id];
        }
        if (Object.keys(restantes).length) respostas[chaveResp] = restantes;
        else delete respostas[chaveResp];
      }
    }

    const chaves = new Set(campos.map((c) => `${Number(c.rascunhoId)}:${c.id}`));
    for (const e of entradas) {
      for (const c of e.campos) {
        const chave = `${e.rascunhoId}:${c.id}`;
        if (chaves.has(chave)) continue;
        chaves.add(chave);
        campos.push({ ...c, rascunhoId: e.rascunhoId });
      }
    }

    const { rows } = await db.query(
      `UPDATE meli_pedidos_seller
          SET rascunho_ids = $1::integer[], campos_json = $2::jsonb, respostas_json = $3::jsonb,
              expira_em = NOW() + INTERVAL '14 days',
              atualizado_em = GREATEST(date_trunc('milliseconds', clock_timestamp()), atualizado_em + INTERVAL '1 millisecond')
        WHERE id = $4 AND status = 'aberto' AND atualizado_em = $5::timestamptz
        RETURNING * -- PEDIDOS_SELLER_AMPLIAR`,
      [rascunhoIds, JSON.stringify(campos), JSON.stringify(respostas), atual.id, atual.atualizado_em]
    );
    if (rows.length) return { criado: false, pedido: paraPedido(rows[0]), incluidos };
    if (tentativa === 3) break;
    const clienteId = Number(atual.cliente_id);
    await expirarPorCliente(clienteId);
    const proximo = await buscarAberto(clienteId);
    if (!proximo) throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_PEDIDO_FECHADO);
    atual = proximo;
  }
  throw erroHttp(409, "PEDIDO_OCUPADO", "Tente salvar de novo.");
}

async function criarOuAmpliarPedido({ clienteId, clienteSlug, entradas, userId = null }) {
  await ensureSchema();
  const cid = Number(clienteId);
  const lista = normalizarEntradas(entradas);
  if (!lista.length) {
    throw erroHttp(400, "SEM_CAMPOS_DO_SELLER", "Nenhum dos rascunhos tem campos para o seller.");
  }
  await expirarPorCliente(cid);
  const aberto = await buscarAberto(cid);
  if (aberto) return ampliarPedido({ aberto, entradas: lista });
  try {
    return await inserirPedido({ clienteId: cid, clienteSlug, entradas: lista, userId });
  } catch (err) {
    if (err && err.code === "23505") {
      const concorrente = await buscarAberto(cid);
      if (concorrente) return ampliarPedido({ aberto: concorrente, entradas: lista });
    }
    throw err;
  }
}

async function listarPedidos({ clienteId, status }) {
  await ensureSchema();
  const cid = Number(clienteId);
  await expirarPorCliente(cid);
  let rows;
  if (status && status !== "todos") {
    ({ rows } = await db.query(
      `SELECT * FROM meli_pedidos_seller
        WHERE cliente_id = $1 AND status = $2
        ORDER BY criado_em DESC LIMIT ${LIMITE_LISTA} -- PEDIDOS_SELLER_LISTAR_STATUS`,
      [cid, String(status)]
    ));
  } else {
    ({ rows } = await db.query(
      `SELECT * FROM meli_pedidos_seller
        WHERE cliente_id = $1 AND status <> 'cancelado'
        ORDER BY criado_em DESC LIMIT ${LIMITE_LISTA} -- PEDIDOS_SELLER_LISTAR`,
      [cid]
    ));
  }
  return rows.map(paraPedido);
}

function normalizarIdPedido(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) {
    throw erroHttp(400, "ID_INVALIDO", "Pedido inválido.");
  }
  return n;
}

async function lerLinhaPedido({ id, clienteId }) {
  await ensureSchema();
  const n = normalizarIdPedido(id);
  const cid = Number(clienteId);
  await expirarPorId(n, cid);
  const { rows } = await db.query(
    `SELECT * FROM meli_pedidos_seller WHERE id = $1 AND cliente_id = $2 -- PEDIDOS_SELLER_LER`,
    [n, cid]
  );
  if (!rows.length) throw erroHttp(404, "PEDIDO_NAO_ENCONTRADO", "Pedido não encontrado.");
  return rows[0];
}

async function lerPedido({ id, clienteId }) {
  return paraPedido(await lerLinhaPedido({ id, clienteId }));
}

async function cancelarPedido({ id, clienteId }) {
  const row = await lerLinhaPedido({ id, clienteId });
  if (row.status !== STATUS.ABERTO && row.status !== STATUS.RESPONDIDO) {
    throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_PEDIDO_FECHADO);
  }
  const cid = Number(clienteId);
  const { rows } = await db.query(
    `UPDATE meli_pedidos_seller
        SET status = 'cancelado', atualizado_em = NOW()
      WHERE id = $1 AND cliente_id = $2 AND status IN ('aberto', 'respondido')
      RETURNING * -- PEDIDOS_SELLER_CANCELAR`,
    [row.id, cid]
  );
  if (!rows.length) throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_PEDIDO_FECHADO);
  return paraPedido(rows[0]);
}

function parseDecimal(v, casas) {
  let n;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    n = v;
  } else if (typeof v === "string") {
    const s = v.trim();
    if (!/^\d+(?:[.,]\d+)?$/.test(s)) return null;
    n = Number(s.replace(",", "."));
  } else {
    return null;
  }
  if (!Number.isFinite(n)) return null;
  const fator = Math.pow(10, casas);
  return Math.round((n + Number.EPSILON) * fator) / fator;
}

function parseInteiro(v) {
  if (typeof v === "number") {
    if (!Number.isFinite(v) || !Number.isInteger(v)) return null;
    return v;
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

const GTIN_TAMANHOS = new Set([8, 12, 13, 14]);

function gtinValido(codigo) {
  if (typeof codigo !== "string" || !/^\d+$/.test(codigo)) return false;
  if (!GTIN_TAMANHOS.has(codigo.length)) return false;
  let soma = 0;
  let peso = 3;
  for (let i = codigo.length - 2; i >= 0; i--) {
    soma += Number(codigo[i]) * peso;
    peso = peso === 3 ? 1 : 3;
  }
  const dv = (10 - (soma % 10)) % 10;
  return dv === Number(codigo[codigo.length - 1]);
}

function validarGtin(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { ok: false, motivo: "Informe o código de barras ou marque sem código." };
  }
  const chaves = Object.keys(v);
  const temSem = temChave(v, "semCodigo");
  const temCodigo = temChave(v, "codigo");
  if (temSem && !temCodigo) {
    if (chaves.length !== 1 || v.semCodigo !== true) {
      return { ok: false, motivo: "Marque sem código como true." };
    }
    return { ok: true, valor: { semCodigo: true } };
  }
  if (temCodigo && !temSem) {
    if (chaves.length !== 1 || typeof v.codigo !== "string") {
      return { ok: false, motivo: "Informe o código de barras como texto numérico." };
    }
    const codigo = v.codigo.trim();
    if (!/^\d+$/.test(codigo)) {
      return { ok: false, motivo: "O código de barras deve conter só números." };
    }
    if (!GTIN_TAMANHOS.has(codigo.length)) {
      return { ok: false, motivo: "O código de barras deve ter 8, 12, 13 ou 14 dígitos." };
    }
    if (!gtinValido(codigo)) {
      return { ok: false, motivo: "Código de barras inválido (dígito verificador não confere)." };
    }
    return { ok: true, valor: { codigo } };
  }
  return { ok: false, motivo: "Informe o código de barras ou marque sem código." };
}

const CTL_RE = /[\u0000-\u001f\u007f]/;

function temCaractereControle(s) {
  return typeof s === "string" && CTL_RE.test(s);
}

function maxTextoDe(campo) {
  const m = Number(campo && campo.max);
  return Number.isFinite(m) && m > 0 ? m : 255;
}

function arredondar(n, casas) {
  if (!Number.isFinite(n)) return n;
  const sinal = n < 0 ? -1 : 1;
  const abs = Math.abs(n);
  const txt = String(abs);
  let r;
  if (txt.includes("e") || txt.includes("E")) {
    const fator = Math.pow(10, casas);
    r = Math.round((abs + Number.EPSILON) * fator) / fator;
  } else {
    const deslocado = Number(txt + "e" + casas);
    r = Number(Math.round(deslocado) + "e-" + casas);
  }
  const valor = r * sinal;
  return valor === 0 ? 0 : valor;
}

function parseNumero(v) {
  let n;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    n = v;
  } else if (typeof v === "string") {
    const s = v.trim();
    if (!/^-?\d+(?:[.,]\d+)?$/.test(s)) return null;
    n = Number(s.replace(",", "."));
  } else {
    return null;
  }
  if (!Number.isFinite(n)) return null;
  const r = arredondar(n, 4);
  if (!Number.isFinite(r) || Math.abs(r) > 999999999) return null;
  return r;
}

function chaveExtra(valor, permitidas) {
  for (const k of Object.keys(valor)) {
    if (!permitidas.has(k)) return k;
  }
  return null;
}

function validarItemDeLista(campo, v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    return { ok: false, motivo: "Escolha uma opção da lista ou informe um texto." };
  }
  const extra = chaveExtra(v, new Set(["valorId", "nome"]));
  if (extra != null) return { ok: false, motivo: "Envie apenas valorId ou nome." };

  if (temChave(v, "valorId")) {
    if (typeof v.valorId !== "string" || v.valorId.trim() === "") {
      return { ok: false, motivo: "Informe o valorId da opção escolhida." };
    }
    const id = v.valorId.trim();
    const opcoes = Array.isArray(campo && campo.opcoes) ? campo.opcoes : [];
    const opt = opcoes.find((o) => o && String(o.id) === id);
    if (!opt) return { ok: false, motivo: "Escolha uma opção da lista." };
    return { ok: true, valor: { valorId: String(opt.id), nome: String(opt.nome) } };
  }

  if (temChave(v, "nome")) {
    if (campo && campo.livre !== true) {
      return { ok: false, motivo: "Escolha uma das opções da lista (este campo não aceita texto livre)." };
    }
    if (typeof v.nome !== "string") {
      return { ok: false, motivo: "Informe o nome da opção como texto." };
    }
    if (temCaractereControle(v.nome)) {
      return { ok: false, motivo: "Remova os caracteres de controle do texto." };
    }
    const s = v.nome.trim();
    if (!s) return { ok: false, motivo: "Informe o nome da opção." };
    const max = maxTextoDe(campo);
    if (s.length > max) return { ok: false, motivo: `Use no máximo ${max} caracteres.` };
    const opcoes = Array.isArray(campo && campo.opcoes) ? campo.opcoes : [];
    const alvo = s.toLowerCase();
    const opt = opcoes.find((o) => o && String(o.nome).trim().toLowerCase() === alvo);
    if (opt) return { ok: true, valor: { valorId: String(opt.id), nome: String(opt.nome) } };
    return { ok: true, valor: { nome: s } };
  }

  return { ok: false, motivo: "Escolha uma opção da lista ou informe um texto." };
}

function validarValorCampo(campo, v) {
  const tipo = typeof campo === "string" ? campo : campo && campo.tipo;
  if (tipo === "moeda") {
    const n = parseDecimal(v, 2);
    if (n === null) return { ok: false, motivo: "Informe um valor em reais (ex.: 12,50)." };
    if (!(n > 0)) return { ok: false, motivo: "O valor deve ser maior que zero." };
    if (n > 1000000) return { ok: false, motivo: "O valor deve ser no máximo 1.000.000." };
    return { ok: true, valor: n };
  }
  if (tipo === "inteiro") {
    const n = parseInteiro(v);
    if (n === null) return { ok: false, motivo: "Informe um número inteiro (ex.: 10)." };
    if (n < 0 || n > 99999) return { ok: false, motivo: "Informe um inteiro entre 0 e 99999." };
    return { ok: true, valor: n };
  }
  if (tipo === "cm") {
    const n = parseDecimal(v, 2);
    if (n === null) return { ok: false, motivo: "Informe a medida em centímetros (ex.: 12,5)." };
    if (!(n > 0)) return { ok: false, motivo: "A medida deve ser maior que zero." };
    if (n > 300) return { ok: false, motivo: "A medida deve ser no máximo 300 cm." };
    return { ok: true, valor: n };
  }
  if (tipo === "kg") {
    const n = parseDecimal(v, 3);
    if (n === null) return { ok: false, motivo: "Informe o peso em quilos (ex.: 0,35)." };
    if (!(n > 0)) return { ok: false, motivo: "O peso deve ser maior que zero." };
    if (n > 150) return { ok: false, motivo: "O peso deve ser no máximo 150 kg." };
    return { ok: true, valor: n };
  }
  if (tipo === "gtin") return validarGtin(v);
  if (tipo === "lista") return validarItemDeLista(campo, v);
  if (tipo === "multi") {
    if (!Array.isArray(v)) {
      return { ok: false, motivo: "Informe uma lista de 1 a 10 itens." };
    }
    if (v.length < 1 || v.length > 10) {
      return { ok: false, motivo: "Informe de 1 a 10 itens na lista." };
    }
    const out = [];
    const vistos = new Set();
    for (const item of v) {
      const r = validarItemDeLista(campo, item);
      if (!r.ok) return r;
      const valor = r.valor;
      const chave = valor.valorId != null ? "id:" + valor.valorId : "nome:" + String(valor.nome).toLowerCase();
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      out.push(valor);
    }
    if (!out.length) return { ok: false, motivo: "Informe pelo menos um item." };
    return { ok: true, valor: out };
  }
  if (tipo === "texto") {
    if (typeof v !== "string") return { ok: false, motivo: "Informe um texto." };
    if (temCaractereControle(v)) return { ok: false, motivo: "Remova os caracteres de controle do texto." };
    const s = v.trim();
    if (!s) return { ok: false, motivo: "Informe um texto." };
    const max = maxTextoDe(campo);
    if (s.length > max) return { ok: false, motivo: `Use no máximo ${max} caracteres.` };
    return { ok: true, valor: s };
  }
  if (tipo === "numero") {
    const n = parseNumero(v);
    if (n === null) return { ok: false, motivo: "Informe um número (ex.: 12,5 ou -3)." };
    return { ok: true, valor: n };
  }
  if (tipo === "numero_unidade") {
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      return { ok: false, motivo: "Informe número e unidade (ex.: 12,5 cm)." };
    }
    const extra = chaveExtra(v, new Set(["numero", "unidade"]));
    if (extra != null) return { ok: false, motivo: "Envie apenas numero e unidade." };
    if (!temChave(v, "numero") || !temChave(v, "unidade")) {
      return { ok: false, motivo: "Informe número e unidade (ex.: 12,5 cm)." };
    }
    const n = parseNumero(v.numero);
    if (n === null) return { ok: false, motivo: "Informe um número (ex.: 12,5 ou -3)." };
    if (typeof v.unidade !== "string" || v.unidade.trim() === "") {
      return { ok: false, motivo: "Escolha uma das unidades disponíveis." };
    }
    const uid = v.unidade.trim();
    const unidades = Array.isArray(campo && campo.unidades) ? campo.unidades : [];
    const u = unidades.find((x) => x && String(x.id) === uid);
    if (!u) return { ok: false, motivo: "Escolha uma das unidades disponíveis." };
    return { ok: true, valor: { numero: n, unidade: String(u.id) } };
  }
  if (tipo === "booleano") {
    if (typeof v !== "boolean") return { ok: false, motivo: "Responda Sim ou Não (true ou false)." };
    return { ok: true, valor: v };
  }
  return { ok: false, motivo: "Tipo de campo desconhecido." };
}

function valorVazio(v) {
  if (v === null || v === undefined) return true;
  if (typeof v === "string" && v.trim() === "") return true;
  if (Array.isArray(v) && v.length === 0) return true;
  return false;
}

function validarRespostas(campos, respostasPorRascunho) {
  const lista = Array.isArray(campos) ? campos : [];
  const porRascunho = new Map();
  for (const c of lista) {
    if (!c || !c.id) continue;
    const rid = String(c.rascunhoId);
    if (!porRascunho.has(rid)) porRascunho.set(rid, new Map());
    porRascunho.get(rid).set(String(c.id), c);
  }
  if (respostasPorRascunho != null && (typeof respostasPorRascunho !== "object" || Array.isArray(respostasPorRascunho))) {
    return {
      ok: false,
      respostas: {},
      erros: [{ rascunhoId: null, campo: null, motivo: "Respostas inválidas." }],
    };
  }
  const obj = respostasPorRascunho || {};
  const chavesProduto = Object.keys(obj);
  if (chavesProduto.length > LIMITE_PRODUTOS) {
    return {
      ok: false,
      respostas: {},
      erros: [{ rascunhoId: null, campo: null, motivo: "Muitos produtos na resposta." }],
    };
  }
  const erros = [];
  const respostas = {};
  for (const rid of chavesProduto) {
    const camposProduto = porRascunho.get(String(rid));
    if (!camposProduto) {
      erros.push({ rascunhoId: String(rid), campo: null, motivo: "Produto desconhecido." });
      continue;
    }
    const valores = temChave(obj, rid) ? obj[rid] : undefined;
    if (!valores || typeof valores !== "object" || Array.isArray(valores)) {
      erros.push({ rascunhoId: String(rid), campo: null, motivo: "Respostas do produto inválidas." });
      continue;
    }
    const ids = Object.keys(valores);
    if (ids.length > LIMITE_CAMPOS_POR_PRODUTO) {
      erros.push({ rascunhoId: String(rid), campo: null, motivo: "Muitos campos na resposta." });
      continue;
    }
    const norm = {};
    for (const campoId of ids) {
      const def = camposProduto.get(String(campoId));
      if (!def) {
        erros.push({ rascunhoId: String(rid), campo: campoId, motivo: "Campo desconhecido." });
        continue;
      }
      const v = temChave(valores, campoId) ? valores[campoId] : undefined;
      if (valorVazio(v)) {
        norm[campoId] = null;
        continue;
      }
      const res = validarValorCampo(def, v);
      if (!res.ok) {
        erros.push({ rascunhoId: String(rid), campo: campoId, motivo: res.motivo });
        continue;
      }
      norm[campoId] = res.valor;
    }
    if (Object.keys(norm).length) respostas[String(rid)] = norm;
  }
  return { ok: erros.length === 0, respostas, erros };
}

function clonarJson(valor) {
  return JSON.parse(JSON.stringify(valor == null ? null : valor));
}

function unidadesPublicas(unidades) {
  const out = [];
  for (const u of Array.isArray(unidades) ? unidades : []) {
    if (!u) continue;
    if (typeof u === "string") out.push({ id: u, nome: u });
    else out.push({ id: String(u.id == null ? u.nome : u.id), nome: String(u.nome == null ? u.id : u.nome) });
  }
  return out;
}

function campoPublico(c, listas) {
  if (!c || typeof c !== "object") return c;
  if (c.secao !== "ficha") {
    return {
      id: c.id,
      rotulo: c.rotulo,
      tipo: c.tipo,
      unidade: c.unidade === undefined ? null : c.unidade,
      obrigatorio: !!c.obrigatorio,
    };
  }
  let lista = null;
  if (c.tipo !== "booleano" && Array.isArray(c.opcoes) && c.opcoes.length > 0) {
    const opcoes = c.opcoes.map((o) => ({
      id: String(o && o.id != null ? o.id : ""),
      nome: String(o && o.nome != null ? o.nome : o.id != null ? o.id : ""),
    }));
    const assinatura = JSON.stringify(opcoes.map((o) => [o.id, o.nome]));
    lista = listas.porAssinatura.get(assinatura) || null;
    if (!lista) {
      listas.contador += 1;
      lista = "l" + listas.contador;
      listas.porAssinatura.set(assinatura, lista);
      listas.valores[lista] = opcoes;
    }
  }
  return {
    id: c.id,
    rotulo: c.rotulo,
    tipo: c.tipo,
    unidade: c.unidade === undefined ? null : c.unidade,
    obrigatorio: !!c.obrigatorio,
    secao: "ficha",
    livre: !!c.livre,
    lista,
    unidades: unidadesPublicas(c.unidades),
    unidadePadrao: c.unidadePadrao == null ? null : c.unidadePadrao,
    max: c.max == null ? null : c.max,
  };
}

async function montarPedidoPublico(row) {
  const rascunhoIds = Array.isArray(row.rascunho_ids) ? row.rascunho_ids.map(Number) : [];
  const campos = Array.isArray(row.campos_json) ? row.campos_json : [];
  const respostasJson = normalizarRespostasJson(row.respostas_json);
  const listas = { contador: 0, porAssinatura: new Map(), valores: {} };
  let temCampoFicha = false;
  let loja = "";
  try {
    const cliente = await anunciosService.resolverCliente(row.cliente_slug);
    if (cliente && cliente.nome != null) loja = String(cliente.nome);
  } catch (_) {
    loja = "";
  }
  const produtos = [];
  for (let i = 0; i < rascunhoIds.length; i++) {
    const rid = rascunhoIds[i];
    let rascunho = null;
    try {
      rascunho = await rascunhosService.lerRascunho({ id: rid, clienteId: row.cliente_id });
    } catch (_) {
      rascunho = null;
    }
    const sumiu = !rascunho || rascunho.status === "arquivado";
    const titulo = sumiu || !texto(rascunho.titulo) ? `Produto ${i + 1}` : texto(rascunho.titulo);
    const capa = sumiu ? null : rascunho.capa || null;
    const camposProduto = campos
      .filter((c) => c && Number(c.rascunhoId) === rid)
      .map((c) => {
        if (c.secao === "ficha") temCampoFicha = true;
        return campoPublico(c, listas);
      });
    const resp = temChave(respostasJson, String(rid)) ? respostasJson[String(rid)] : undefined;
    produtos.push({
      chave: `p${i + 1}`,
      titulo,
      capa,
      campos: camposProduto,
      respostas: resp && typeof resp === "object" && !Array.isArray(resp) ? clonarJson(resp) : {},
    });
  }
  const pedido = {
    loja,
    status: row.status,
    expiraEm: row.expira_em,
    respondidoEm: row.respondido_em || null,
    produtos,
  };
  if (temCampoFicha) pedido.listas = listas.valores;
  return pedido;
}

async function buscarPorToken(token) {
  const { rows } = await db.query(
    `SELECT * FROM meli_pedidos_seller WHERE token = $1 -- PEDIDOS_SELLER_POR_TOKEN`,
    [token]
  );
  return rows[0] || null;
}

async function lerPublico(token) {
  if (!tokenValido(token)) throw erroNaoEncontrado();
  await ensureSchema();
  await expirarPorToken(token);
  const row = await buscarPorToken(token);
  if (!row) throw erroNaoEncontrado();
  const permitido =
    row.status === STATUS.ABERTO || row.status === STATUS.RESPONDIDO || row.status === STATUS.APLICADO;
  if (!permitido) throw erroNaoEncontrado();
  if (pedidoVencido(row)) {
    await expirarPorId(row.id, row.cliente_id);
    throw erroNaoEncontrado();
  }
  return montarPedidoPublico(row);
}

function clonarRespostas(respostasJson) {
  const base = normalizarRespostasJson(respostasJson);
  return JSON.parse(JSON.stringify(base));
}

function prepararRespostaPublica(row, respostas, enviar) {
  if (respostas != null && (typeof respostas !== "object" || Array.isArray(respostas))) {
    const err = erroHttp(400, "RESPOSTA_INVALIDA", "Respostas inválidas.");
    err.erros = [{ chave: null, campo: null, motivo: "Respostas inválidas." }];
    throw err;
  }

  const rascunhoIds = Array.isArray(row.rascunho_ids) ? row.rascunho_ids.map(Number) : [];
  const chavePorRascunho = new Map(rascunhoIds.map((rid, i) => [String(rid), `p${i + 1}`]));
  const bruto = respostas || {};
  const chaves = Object.keys(bruto);
  const errosMapeamento = [];
  const porRascunho = {};

  if (chaves.length > LIMITE_PRODUTOS) {
    errosMapeamento.push({ chave: null, campo: null, motivo: "Muitos produtos na resposta." });
  } else {
    for (const chave of chaves) {
      const m = /^p([1-9]\d*)$/.exec(chave);
      const idx = m ? Number(m[1]) : NaN;
      if (!m || !Number.isInteger(idx) || idx < 1 || idx > rascunhoIds.length) {
        errosMapeamento.push({ chave, campo: null, motivo: "Produto desconhecido." });
        continue;
      }
      const rid = rascunhoIds[idx - 1];
      const valores = bruto[chave];
      if (!valores || typeof valores !== "object" || Array.isArray(valores)) {
        errosMapeamento.push({ chave, campo: null, motivo: "Respostas do produto inválidas." });
        continue;
      }
      if (Object.keys(valores).length > LIMITE_CAMPOS_POR_PRODUTO) {
        errosMapeamento.push({ chave, campo: null, motivo: "Muitos campos na resposta." });
        continue;
      }
      porRascunho[String(rid)] = valores;
    }
  }

  const validacao = validarRespostas(row.campos_json, porRascunho);
  const erros = errosMapeamento.concat(
    validacao.erros.map((e) => ({
      chave: chavePorRascunho.get(String(e.rascunhoId)) || null,
      campo: e.campo,
      motivo: e.motivo,
    }))
  );
  if (erros.length) {
    const err = erroHttp(400, "RESPOSTA_INVALIDA", "Algumas respostas estão inválidas.");
    err.erros = erros;
    throw err;
  }

  const mesclado = clonarRespostas(row.respostas_json);
  for (const [rid, valores] of Object.entries(validacao.respostas)) {
    const alvo = { ...(mesclado[rid] || {}) };
    for (const [campoId, valor] of Object.entries(valores)) {
      if (valor === null) delete alvo[campoId];
      else alvo[campoId] = valor;
    }
    if (Object.keys(alvo).length) mesclado[rid] = alvo;
    else delete mesclado[rid];
  }

  if (enviar === true) {
    const faltando = [];
    for (const c of Array.isArray(row.campos_json) ? row.campos_json : []) {
      if (!c || !c.obrigatorio) continue;
      const resp = mesclado[String(c.rascunhoId)];
      if (!resp || !temChave(resp, c.id) || resp[c.id] == null) {
        faltando.push({
          chave: chavePorRascunho.get(String(c.rascunhoId)) || null,
          campo: c.id,
          motivo: "Campo obrigatório não respondido.",
        });
      }
    }
    if (faltando.length) {
      const err = erroHttp(400, "RESPOSTA_INCOMPLETA", "Ainda faltam respostas obrigatórias.");
      err.erros = faltando;
      throw err;
    }
  }

  return JSON.stringify(mesclado);
}

async function responderPublico(token, opcoes) {
  const { respostas, enviar } = opcoes || {};
  if (!tokenValido(token)) throw erroNaoEncontrado();
  await ensureSchema();
  await expirarPorToken(token);
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const row = await buscarPorToken(token);
    if (!row) throw erroNaoEncontrado();
    if (row.status === STATUS.CANCELADO || row.status === STATUS.EXPIRADO) throw erroNaoEncontrado();
    if (row.status === STATUS.RESPONDIDO || row.status === STATUS.APLICADO) {
      throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_RESPOSTAS_ENVIADAS);
    }
    if (row.status !== STATUS.ABERTO) throw erroNaoEncontrado();
    if (pedidoVencido(row)) {
      await expirarPorId(row.id, row.cliente_id);
      throw erroNaoEncontrado();
    }
    const json = prepararRespostaPublica(row, respostas, enviar);
    let rows;
    if (enviar === true) {
      ({ rows } = await db.query(
        `UPDATE meli_pedidos_seller
            SET respostas_json = $1::jsonb, status = 'respondido', respondido_em = NOW(),
                atualizado_em = GREATEST(date_trunc('milliseconds', clock_timestamp()), atualizado_em + INTERVAL '1 millisecond')
          WHERE id = $2 AND status = 'aberto' AND atualizado_em = $3::timestamptz
          RETURNING * -- PEDIDOS_SELLER_RESPONDER`,
        [json, row.id, row.atualizado_em]
      ));
    } else {
      ({ rows } = await db.query(
        `UPDATE meli_pedidos_seller
            SET respostas_json = $1::jsonb,
                atualizado_em = GREATEST(date_trunc('milliseconds', clock_timestamp()), atualizado_em + INTERVAL '1 millisecond')
          WHERE id = $2 AND status = 'aberto' AND atualizado_em = $3::timestamptz
          RETURNING * -- PEDIDOS_SELLER_SALVAR`,
        [json, row.id, row.atualizado_em]
      ));
    }
    if (rows.length) return montarPedidoPublico(rows[0]);
  }
  throw erroHttp(409, "PEDIDO_OCUPADO", "Tente salvar de novo.");
}

function upsertAtributo(attributes, novo) {
  const lista = Array.isArray(attributes) ? attributes : [];
  const idx = lista.findIndex((a) => a && String(a.id) === String(novo.id));
  if (idx < 0) return [...lista, novo];
  const out = [];
  for (let i = 0; i < lista.length; i++) {
    const a = lista[i];
    if (a && String(a.id) === String(novo.id)) {
      if (i === idx) out.push(novo);
      continue;
    }
    out.push(a);
  }
  return out;
}

function removerAtributos(attributes, ids) {
  const set = new Set(ids.map(String));
  return (Array.isArray(attributes) ? attributes : []).filter((a) => !(a && set.has(String(a.id))));
}

function numeroLimpo(n, casas) {
  if (n == null || !Number.isFinite(Number(n))) return "";
  return String(Number(Number(n).toFixed(casas == null ? 3 : casas)));
}

function idAtributoDeCampo(campoId) {
  return String(campoId == null ? "" : campoId).replace(/^atributo:/, "");
}

function atributoEhEixoDeVariacao(dados, attrId) {
  const variacoes = Array.isArray(dados && dados.variations) ? dados.variations : [];
  for (const v of variacoes) {
    const combos = Array.isArray(v && v.attribute_combinations) ? v.attribute_combinations : [];
    for (const c of combos) if (c && String(c.id) === String(attrId)) return true;
  }
  return false;
}

function motivoBloqueioDoCampo(campo, dados) {
  if (!campo || campo.secao !== "ficha") return null;
  const d = dados || {};
  if (texto(d.category_id) !== texto(campo.categoriaId)) {
    return "A categoria do anúncio mudou depois do pedido.";
  }
  if (atributoEhEixoDeVariacao(d, idAtributoDeCampo(campo.id))) {
    return "Este atributo agora é definido nas variações.";
  }
  return null;
}

function atributoDeItemDeLista(attrId, item) {
  if (!item || typeof item !== "object") return null;
  if (item.valorId != null) {
    return { id: attrId, value_id: String(item.valorId), value_name: String(item.nome) };
  }
  if (item.nome != null) return { id: attrId, value_name: String(item.nome) };
  return null;
}

function atributoDeCampoDaFicha(campo, attrId, v) {
  if (!campo || campo.secao !== "ficha") return null;
  if (campo.tipo === "lista") {
    const item = v && typeof v === "object" && !Array.isArray(v) ? v : null;
    return item ? atributoDeItemDeLista(attrId, item) : null;
  }
  if (campo.tipo === "texto") {
    return typeof v === "string" ? { id: attrId, value_name: v } : null;
  }
  if (campo.tipo === "numero") {
    return typeof v === "number" && Number.isFinite(v) ? { id: attrId, value_name: String(v) } : null;
  }
  if (campo.tipo === "numero_unidade") {
    if (!v || typeof v !== "object" || typeof v.numero !== "number") return null;
    const unidade = v.unidade == null ? "" : String(v.unidade);
    return {
      id: attrId,
      value_name: unidade ? `${String(v.numero)} ${unidade}` : String(v.numero),
      value_struct: { number: v.numero, unit: unidade },
    };
  }
  if (campo.tipo === "booleano") {
    if (v !== true && v !== false) return null;
    const alvo = v === true ? "sim" : "nao";
    const opcoes = Array.isArray(campo.opcoes) ? campo.opcoes : [];
    const op = opcoes.find((o) => o && normalizarNomeBooleano(o.nome) === alvo);
    if (!op) return null;
    return { id: attrId, value_id: String(op.id), value_name: String(op.nome) };
  }
  if (campo.tipo === "multi") {
    if (!Array.isArray(v) || !v.length) return null;
    if (v.length === 1) return atributoDeItemDeLista(attrId, v[0]);
    const values = [];
    const nomes = [];
    for (const item of v) {
      if (!item || typeof item !== "object") continue;
      const nome = String(item.nome == null ? "" : item.nome);
      nomes.push(nome);
      if (item.valorId != null) values.push({ id: String(item.valorId), name: nome });
      else values.push({ name: nome });
    }
    if (!values.length) return null;
    return { id: attrId, value_name: nomes.join(", "), values };
  }
  return null;
}

function montarDadosAplicados(dadosOriginais, respostas, ordem, camposPorId, bloqueios) {
  const base =
    dadosOriginais && typeof dadosOriginais === "object" && !Array.isArray(dadosOriginais)
      ? dadosOriginais
      : {};
  const dados = { ...base };
  let attributes = Array.isArray(dados.attributes)
    ? dados.attributes.map((a) => (a && typeof a === "object" ? { ...a } : a))
    : [];
  let mudouAtributos = false;
  const idsAplicados = [];

  for (const campoId of ordem) {
    if (bloqueios && bloqueios.has(campoId)) continue;
    const v = respostas[campoId];
    if (v == null) continue;
    if (campoId === "custo") {
      dados.custo = Number(v);
      idsAplicados.push(campoId);
    } else if (campoId === "estoque") {
      dados.available_quantity = Number(v);
      idsAplicados.push(campoId);
    } else if (campoId === "atributo:GTIN") {
      if (v && v.codigo) {
        attributes = removerAtributos(attributes, ["EMPTY_GTIN_REASON"]);
        attributes = upsertAtributo(attributes, { id: "GTIN", value_name: String(v.codigo) });
      } else if (v && v.semCodigo === true) {
        attributes = removerAtributos(attributes, ["GTIN"]);
        attributes = upsertAtributo(attributes, {
          id: "EMPTY_GTIN_REASON",
          value_name: "O produto não tem código cadastrado",
        });
      }
      mudouAtributos = true;
      idsAplicados.push(campoId);
    } else if (temChave(ATRIBUTOS_EMBALAGEM, campoId)) {
      const attrId = ATRIBUTOS_EMBALAGEM[campoId];
      if (campoId === "atributo:SELLER_PACKAGE_WEIGHT") {
        const g = Math.round(Number(v) * 1000);
        attributes = upsertAtributo(attributes, {
          id: attrId,
          value_name: `${g} g`,
          value_struct: { number: g, unit: "g" },
        });
      } else {
        const cm = Math.round(Number(v) * 100) / 100;
        attributes = upsertAtributo(attributes, {
          id: attrId,
          value_name: `${numeroLimpo(cm, 2)} cm`,
          value_struct: { number: cm, unit: "cm" },
        });
      }
      mudouAtributos = true;
      idsAplicados.push(campoId);
    } else {
      const campo = camposPorId instanceof Map ? camposPorId.get(String(campoId)) : null;
      if (!campo || campo.secao !== "ficha") continue;
      const novo = atributoDeCampoDaFicha(campo, idAtributoDeCampo(campoId), v);
      if (!novo) continue;
      attributes = upsertAtributo(attributes, novo);
      mudouAtributos = true;
      idsAplicados.push(campoId);
    }
  }
  if (mudouAtributos) dados.attributes = attributes;
  return { dados, idsAplicados };
}

function camposDoRascunho(camposJson, rid) {
  return (Array.isArray(camposJson) ? camposJson : []).filter(
    (c) => c && Number(c.rascunhoId) === Number(rid)
  );
}

async function aplicarPedidoTx(client, { pedidoId, clienteId, versoes, userId }) {
  const { rows: pedidoRows } = await client.query(
    `SELECT * FROM meli_pedidos_seller
      WHERE id = $1 AND cliente_id = $2 AND status = 'respondido'
      FOR UPDATE -- PEDIDOS_SELLER_LER_APLICAR`,
    [pedidoId, clienteId]
  );
  if (!pedidoRows.length) {
    throw erroHttp(409, "PEDIDO_NAO_RESPONDIDO", "Este pedido não está respondido.");
  }
  const row = pedidoRows[0];
  // Dois pedidos podem citar os mesmos rascunhos em ordens opostas: adquirir
  // os locks (SELECT ... FOR UPDATE) e gravar os UPDATEs em ordem crescente
  // de id evita deadlock. A resposta aplicados/ignorados sai nessa mesma
  // ordem crescente processada (o rascunho_ids do pedido nao e reordenado).
  const rascunhoIds = Array.isArray(row.rascunho_ids)
    ? row.rascunho_ids.map(Number).sort((a, b) => a - b)
    : [];
  const respostasJson = normalizarRespostasJson(row.respostas_json);
  const versoesObj =
    versoes && typeof versoes === "object" && !Array.isArray(versoes) ? versoes : {};
  const planos = [];
  const ignorados = [];
  const conflitos = [];

  for (const rid of rascunhoIds) {
    const resp = respostasJson[String(rid)];
    if (!resp || typeof resp !== "object" || Array.isArray(resp) || !Object.keys(resp).length) continue;
    let atual;
    try {
      atual = await rascunhosService.lerRascunho({
        id: rid,
        clienteId,
        executor: client,
        bloquear: true,
      });
    } catch (err) {
      if (err && err.statusCode === 404) {
        ignorados.push({ rascunhoId: rid, motivo: "Rascunho não encontrado." });
        continue;
      }
      throw err;
    }
    if (!atual || atual.status !== "rascunho") {
      ignorados.push({ rascunhoId: rid, motivo: "Rascunho não está em edição." });
      continue;
    }
    const informada = temChave(versoesObj, String(rid)) ? versoesObj[String(rid)] : versoesObj[rid];
    const versaoInformada = Number(informada);
    if (!Number.isInteger(versaoInformada) || versaoInformada !== Number(atual.versao)) {
      conflitos.push(rid);
    }
    planos.push({ rid, atual, resp });
  }

  if (conflitos.length) {
    const err = erroHttp(
      409,
      "CONFLITO_VERSAO",
      "Um ou mais rascunhos foram alterados. Recarregue antes de aplicar."
    );
    err.conflitos = conflitos;
    throw err;
  }

  const aplicados = [];
  for (const plano of planos) {
    const { rid, atual, resp } = plano;
    const camposDoPedido = camposDoRascunho(row.campos_json, rid);
    const mapaCampos = new Map();
    const ordem = [];
    const vistos = new Set();
    for (const c of camposDoPedido) {
      if (!c || !c.id) continue;
      mapaCampos.set(String(c.id), c);
      if (temChave(resp, c.id) && !vistos.has(c.id)) {
        ordem.push(c.id);
        vistos.add(c.id);
      }
    }
    for (const k of Object.keys(resp)) {
      if (!vistos.has(k)) {
        ordem.push(k);
        vistos.add(k);
      }
    }
    const bloqueios = new Map();
    for (const id of ordem) {
      if (!temChave(resp, id) || resp[id] == null) continue;
      const campo = mapaCampos.get(String(id));
      if (!campo) continue;
      const motivo = motivoBloqueioDoCampo(campo, atual.dados || {});
      if (motivo) bloqueios.set(id, motivo);
    }
    const { dados, idsAplicados } = montarDadosAplicados(
      atual.dados || {},
      resp,
      ordem,
      mapaCampos,
      bloqueios
    );
    const naoAplicados = [];
    for (const id of ordem) {
      if (bloqueios.has(id)) naoAplicados.push({ id, motivo: bloqueios.get(id) });
    }
    const atualizado = await rascunhosService.atualizarRascunho({
      id: rid,
      clienteId,
      dados,
      versao: atual.versao,
      userId: userId == null ? null : userId,
      executor: client,
    });
    const versaoNova =
      atualizado && atualizado.versao != null ? atualizado.versao : Number(atual.versao) + 1;
    aplicados.push({ rascunhoId: rid, versao: versaoNova, campos: idsAplicados, naoAplicados });
  }

  const { rows } = await client.query(
    `UPDATE meli_pedidos_seller
        SET status = 'aplicado', aplicado_em = NOW(),
            atualizado_em = GREATEST(date_trunc('milliseconds', clock_timestamp()), atualizado_em + INTERVAL '1 millisecond')
      WHERE id = $1 AND cliente_id = $2 AND status = 'respondido'
      RETURNING * -- PEDIDOS_SELLER_APLICAR`,
    [row.id, clienteId]
  );
  if (!rows.length) throw erroHttp(409, "PEDIDO_NAO_RESPONDIDO", "Este pedido não está respondido.");
  return { pedido: paraPedido(rows[0]), aplicados, ignorados };
}

async function aplicarPedido({ id, clienteId, versoes, userId = null }) {
  await ensureSchema();
  const cid = Number(clienteId);
  const nId = normalizarIdPedido(id);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const resultado = await aplicarPedidoTx(client, {
      pedidoId: nId,
      clienteId: cid,
      versoes,
      userId,
    });
    await client.query("COMMIT");
    return resultado;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

function mapaDeRascunhos(rascunhos) {
  const mapa = new Map();
  if (Array.isArray(rascunhos)) {
    for (const r of rascunhos) if (r && r.id != null) mapa.set(String(r.id), r);
  } else if (rascunhos && typeof rascunhos === "object") {
    for (const [k, r] of Object.entries(rascunhos)) {
      if (r && typeof r === "object") mapa.set(String(r.id != null ? r.id : k), r);
    }
  }
  return mapa;
}

function numeroDe(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmtNumero(n, casas) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "";
  if (casas === 0) return String(Math.round(num));
  const fixo = num.toFixed(casas);
  const limpo = fixo.replace(/0+$/, "").replace(/\.$/, "");
  return (limpo === "-0" ? "0" : limpo).replace(".", ",");
}

function formatarMoeda(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return "—";
  return "R$ " + num.toFixed(2).replace(".", ",");
}

function normalizarUnidadeMedida(v) {
  return String(v == null ? "" : v).toLowerCase().replace(/[^a-z]/g, "");
}

function lerMedidaAtributo(attr, unidadePadrao) {
  if (!attr) return null;
  let num = null;
  let unit = "";
  if (attr.value_struct && attr.value_struct.number != null) {
    num = Number(attr.value_struct.number);
    unit = normalizarUnidadeMedida(attr.value_struct.unit);
  }
  if (num == null || !Number.isFinite(num)) {
    const m = texto(attr.value_name).match(/^\s*(-?\d+(?:[.,]\d+)?)\s*([a-zA-Z]*)/);
    if (!m) return null;
    num = Number(m[1].replace(",", "."));
    unit = normalizarUnidadeMedida(m[2]);
  }
  if (!Number.isFinite(num)) return null;
  if (!unit) unit = normalizarUnidadeMedida(unidadePadrao);
  return { number: num, unit };
}

function medidaEmCm(attr) {
  const md = lerMedidaAtributo(attr, "cm");
  if (!md) return null;
  let n = md.number;
  if (md.unit === "mm") n = n / 10;
  else if (md.unit === "m") n = n * 100;
  return Number.isFinite(n) ? n : null;
}

function medidaEmG(attr) {
  const md = lerMedidaAtributo(attr, "g");
  if (!md) return null;
  let n = md.number;
  if (md.unit === "kg") n = n * 1000;
  return Number.isFinite(n) ? n : null;
}

function atributoPreenchido(attr) {
  return !!attr && (texto(attr.value_id) !== "" || texto(attr.value_name) !== "");
}

function buscarAtributo(dados, attrId) {
  const attrs = Array.isArray(dados && dados.attributes) ? dados.attributes : [];
  return attrs.find((a) => a && String(a.id) === String(attrId)) || null;
}

function textoAtualDoCampo(dados, campoId) {
  const d = dados || {};
  if (campoId === "custo") {
    const n = numeroDe(d.custo);
    return n === null ? "—" : formatarMoeda(n);
  }
  if (campoId === "estoque") {
    const n = numeroDe(d.available_quantity);
    return n === null ? "—" : `${fmtNumero(n, 0)} un`;
  }
  if (campoId === "atributo:GTIN") {
    const attr = buscarAtributo(d, "GTIN");
    if (atributoPreenchido(attr)) return texto(attr.value_name) || texto(attr.value_id);
    const sem = buscarAtributo(d, "EMPTY_GTIN_REASON");
    if (atributoPreenchido(sem)) return "Sem código de barras";
    return "—";
  }
  if (campoId === "atributo:SELLER_PACKAGE_WEIGHT") {
    const g = medidaEmG(buscarAtributo(d, "SELLER_PACKAGE_WEIGHT"));
    if (g === null) return "—";
    return `${fmtNumero(g / 1000, 3)} kg`;
  }
  if (temChave(ATRIBUTOS_EMBALAGEM, campoId)) {
    const cm = medidaEmCm(buscarAtributo(d, ATRIBUTOS_EMBALAGEM[campoId]));
    if (cm === null) return "—";
    return `${fmtNumero(cm, 2)} cm`;
  }
  return "—";
}

function textoDaResposta(tipo, valor) {
  if (valor === null || valor === undefined) return "—";
  if (tipo === "moeda") return formatarMoeda(valor);
  if (tipo === "inteiro") return `${fmtNumero(valor, 0)} un`;
  if (tipo === "cm") return `${fmtNumero(valor, 2)} cm`;
  if (tipo === "kg") return `${fmtNumero(valor, 3)} kg`;
  if (tipo === "gtin") {
    if (valor && valor.semCodigo === true) return "Sem código de barras";
    if (valor && valor.codigo != null) return String(valor.codigo);
    return "—";
  }
  if (tipo === "lista") {
    if (valor && typeof valor === "object" && valor.nome != null) return String(valor.nome);
    return "—";
  }
  if (tipo === "texto") return typeof valor === "string" ? valor : "—";
  if (tipo === "numero") {
    const n = Number(valor);
    return Number.isFinite(n) ? fmtNumero(n, 4) : "—";
  }
  if (tipo === "numero_unidade") {
    if (!valor || typeof valor !== "object" || valor.numero == null) return "—";
    const n = Number(valor.numero);
    if (!Number.isFinite(n)) return "—";
    return valor.unidade ? `${fmtNumero(n, 4)} ${valor.unidade}` : fmtNumero(n, 4);
  }
  if (tipo === "booleano") {
    if (valor === true) return "Sim";
    if (valor === false) return "Não";
    return "—";
  }
  if (tipo === "multi") {
    if (!Array.isArray(valor)) return "—";
    const nomes = valor
      .filter((i) => i && typeof i === "object" && i.nome != null)
      .map((i) => String(i.nome));
    return nomes.length ? nomes.join(", ") : "—";
  }
  return "—";
}

function tituloDoProduto(rascunho, posicao) {
  const sumiu = !rascunho || rascunho.status === "arquivado";
  if (sumiu || !texto(rascunho.titulo)) return `Produto ${posicao + 1}`;
  return texto(rascunho.titulo);
}

function textoAtualDoCampoRevisao(dados, c) {
  if (c && c.secao === "ficha") {
    const attr = buscarAtributo(dados, idAtributoDeCampo(c.id));
    if (!attr) return "—";
    const v = texto(attr.value_name) || texto(attr.value_id);
    return v || "—";
  }
  return textoAtualDoCampo(dados, c && c.id);
}

function montarRevisao(pedido, rascunhos) {
  const p = pedido || {};
  const mapa = mapaDeRascunhos(rascunhos);
  const rids = Array.isArray(p.rascunhoIds) ? p.rascunhoIds.map(Number) : [];
  const campos = Array.isArray(p.campos) ? p.campos : [];
  const respostas = p.respostas && typeof p.respostas === "object" ? p.respostas : {};
  const revisao = [];
  for (let i = 0; i < rids.length; i++) {
    const rid = rids[i];
    const atual = mapa.get(String(rid)) || null;
    const resp =
      temChave(respostas, String(rid)) && respostas[String(rid)] && typeof respostas[String(rid)] === "object"
        ? respostas[String(rid)]
        : {};
    const itens = camposDoRascunho(campos, rid).map((c) => {
      const secao = c.secao === "ficha" ? "ficha" : "dados";
      const de = textoAtualDoCampoRevisao(atual && atual.dados, c);
      const temResp = temChave(resp, c.id);
      const para = temResp ? textoDaResposta(c.tipo, resp[c.id]) : "—";
      const sobrescreve = de !== "—" && para !== "—" && de !== para;
      let bloqueado = null;
      if (secao === "ficha" && temResp && resp[c.id] != null) {
        bloqueado = motivoBloqueioDoCampo(c, atual && atual.dados) || null;
      }
      return {
        id: c.id,
        rotulo: c.rotulo,
        de,
        para,
        secao,
        obrigatorio: !!c.obrigatorio,
        sobrescreve,
        bloqueado,
      };
    });
    revisao.push({
      rascunhoId: rid,
      titulo: tituloDoProduto(atual, i),
      versao: atual && atual.versao != null ? atual.versao : null,
      statusRascunho: atual && atual.status != null ? atual.status : null,
      itens,
    });
  }
  return revisao;
}

function normalizarBase(base) {
  const bruto = texto(base);
  if (!bruto) return null;
  let url;
  try {
    url = new URL(bruto);
  } catch (_) {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.pathname && url.pathname !== "/") return null;
  if (url.search || url.hash) return null;
  return bruto.replace(/\/+$/, "");
}

function rotuloCurtoDoCampo(campoId) {
  if (campoId === "custo") return { rotulo: "custo", chave: "custo" };
  if (campoId === "estoque") return { rotulo: "estoque", chave: "estoque" };
  if (campoId === "atributo:GTIN") return { rotulo: "código de barras", chave: "gtin" };
  if (temChave(ATRIBUTOS_EMBALAGEM, campoId)) {
    return { rotulo: "medidas e peso da caixa", chave: "medidas" };
  }
  return null;
}

function dataEmSaoPaulo(valor) {
  const d = valor instanceof Date ? valor : new Date(valor);
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "";
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const pegar = (tipo) => {
    const p = partes.find((x) => x.type === tipo);
    return p ? p.value : "";
  };
  return `${pegar("day")}/${pegar("month")}/${pegar("year")}`;
}

function montarMensagem({ pedido, rascunhos, base }) {
  const baseNormalizada = normalizarBase(base);
  if (!baseNormalizada) {
    throw erroHttp(400, "BASE_INVALIDA", "Informe a URL do Portal (http ou https, sem caminho).");
  }
  const p = pedido || {};
  if (p.status !== STATUS.ABERTO) {
    throw erroHttp(409, "PEDIDO_FECHADO", MOTIVO_PEDIDO_FECHADO);
  }
  const mapa = mapaDeRascunhos(rascunhos);
  const rids = Array.isArray(p.rascunhoIds) ? p.rascunhoIds.map(Number) : [];
  const campos = Array.isArray(p.campos) ? p.campos : [];
  const linhasProdutos = [];
  for (let i = 0; i < rids.length; i++) {
    const rid = rids[i];
    const rascunho = mapa.get(String(rid)) || null;
    const titulo = tituloDoProduto(rascunho, i);
    const rotulos = [];
    const vistos = new Set();
    let temFicha = false;
    for (const c of camposDoRascunho(campos, rid)) {
      if (c && c.secao === "ficha") {
        temFicha = true;
        continue;
      }
      const item = rotuloCurtoDoCampo(c.id);
      if (!item || vistos.has(item.chave)) continue;
      vistos.add(item.chave);
      rotulos.push(item.rotulo);
    }
    if (temFicha) rotulos.push("ficha técnica");
    linhasProdutos.push(`• ${titulo}: ${rotulos.join(", ")}`);
  }
  const token = p.token;
  const link = `${baseNormalizada}/pedido-seller.html?token=${token}`;
  const mensagem = [
    "Olá! Para colocar seus produtos à venda no Mercado Livre, precisamos de algumas informações que só você tem:",
    "",
    ...linhasProdutos,
    "",
    `É só preencher por este link (vale até ${dataEmSaoPaulo(p.expiraEm)}):`,
    link,
    "",
    "Obrigado!",
  ].join("\n");
  return { link, mensagem };
}

module.exports = {
  ensureSchema,
  gerarToken,
  tokenValido,
  camposDasPendencias,
  camposDaFicha,
  criarOuAmpliarPedido,
  listarPedidos,
  lerPedido,
  cancelarPedido,
  validarRespostas,
  lerPublico,
  responderPublico,
  aplicarPedido,
  montarRevisao,
  montarMensagem,
};
