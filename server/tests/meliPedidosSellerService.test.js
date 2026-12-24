// server/tests/meliPedidosSellerService.test.js
const assert = require("assert");
const Module = require("module");

const banco = {
  pedidos: [],
  proximoId: 1,
  falharInsert23505: false,
  ocultarAbertoUmaVez: false,
  consultas: [],
  ganchos: {},
  relogio: 0,
  conexoesAbertas: 0,
  releases: 0,
  begins: 0,
  commits: 0,
  rollbacks: 0,
  mutexes: new Map(),
  erroAoAtualizarRascunho: null,
  ordemLocks: [],
  ordemUpdates: [],
  tocarLinha(row) {
    row.atualizado_em = proximaAtualizacao();
  },
};

function limparBanco() {
  banco.pedidos.length = 0;
  banco.proximoId = 1;
  banco.falharInsert23505 = false;
  banco.ocultarAbertoUmaVez = false;
  banco.consultas.length = 0;
  banco.ganchos = {};
  banco.relogio = 0;
  banco.conexoesAbertas = 0;
  banco.releases = 0;
  banco.begins = 0;
  banco.commits = 0;
  banco.rollbacks = 0;
  banco.mutexes = new Map();
  banco.erroAoAtualizarRascunho = null;
  banco.ordemLocks = [];
  banco.ordemUpdates = [];
}

function clonarDado(v) {
  if (v instanceof Date) return new Date(v.getTime());
  if (Array.isArray(v)) return v.map(clonarDado);
  if (v && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v)) out[k] = clonarDado(v[k]);
    return out;
  }
  return v;
}

async function adquirirLock(tx, chave) {
  if (tx.chaves.has(chave)) return;
  const anterior = banco.mutexes.get(chave) || Promise.resolve();
  let liberar;
  const minha = new Promise((resolve) => {
    liberar = resolve;
  });
  banco.mutexes.set(chave, anterior.then(() => minha));
  await anterior;
  tx.chaves.add(chave);
  tx.locks.push({ chave, liberar });
}

function liberarLocks(tx) {
  for (const lock of tx.locks) {
    tx.chaves.delete(lock.chave);
    lock.liberar();
  }
  tx.locks.length = 0;
}

async function esperarPedidoLivre(id) {
  const tail = banco.mutexes.get(`pedido:${id}`);
  if (tail) await tail;
}

function novaData(ms) {
  return new Date(Date.now() + ms);
}

function proximaAtualizacao() {
  banco.relogio = Math.max(Date.now(), banco.relogio + 1);
  return new Date(banco.relogio);
}

function mesmoInstante(a, b) {
  if (a == null || b == null) return false;
  const ta = new Date(a).getTime();
  const tb = new Date(b).getTime();
  return Number.isFinite(ta) && ta === tb;
}

async function dispararGancho(nome, resultado, params) {
  const gancho = banco.ganchos[nome];
  if (!gancho) return;
  if (gancho.umaVez !== false) delete banco.ganchos[nome];
  await gancho.fn({ resultado, params });
}

function inserirLinha(over) {
  const row = Object.assign(
    {
      id: banco.proximoId++,
      token: "a".repeat(64),
      cliente_id: 1,
      cliente_slug: "loja-a",
      rascunho_ids: [],
      status: "aberto",
      campos_json: [],
      respostas_json: {},
      criado_por: 3,
      criado_em: new Date(Date.now() + banco.proximoId),
      atualizado_em: proximaAtualizacao(),
      expira_em: novaData(14 * 86400000),
      respondido_em: null,
      aplicado_em: null,
    },
    over || {}
  );
  banco.pedidos.push(row);
  return row;
}

function copia(row) {
  if (!row) return null;
  const out = clonarDado(row);
  if (Array.isArray(out.rascunho_ids)) out.rascunho_ids = out.rascunho_ids.map(Number);
  return out;
}

function vencido(row) {
  return new Date(row.expira_em).getTime() < Date.now();
}

async function queryFalsa(sql, params = []) {
  const s = String(sql);
  banco.consultas.push({ sql: s, params });

  if (s.includes("CREATE TABLE") || s.includes("CREATE INDEX") || s.includes("ALTER TABLE")) {
    return { rows: [] };
  }

  if (s.includes("-- PEDIDOS_SELLER_EXPIRAR_CLIENTE")) {
    const clienteId = params[0];
    for (const row of banco.pedidos) {
      if (row.cliente_id === clienteId && row.status === "aberto" && vencido(row)) {
        row.status = "expirado";
        row.atualizado_em = new Date();
      }
    }
    return { rows: [] };
  }

  if (s.includes("-- PEDIDOS_SELLER_EXPIRAR_ID")) {
    const [id, clienteId] = params;
    for (const row of banco.pedidos) {
      if (row.id === id && row.cliente_id === clienteId && row.status === "aberto" && vencido(row)) {
        row.status = "expirado";
        row.atualizado_em = new Date();
      }
    }
    return { rows: [] };
  }

  if (s.includes("-- PEDIDOS_SELLER_EXPIRAR_TOKEN")) {
    const token = params[0];
    for (const row of banco.pedidos) {
      if (row.token === token && row.status === "aberto" && vencido(row)) {
        row.status = "expirado";
        row.atualizado_em = new Date();
      }
    }
    return { rows: [] };
  }

  return tratarMarcador(s, params);
}

async function tratarMarcador(s, params) {
  if (s.includes("-- PEDIDOS_SELLER_ABERTO")) {
    let resultado;
    if (banco.ocultarAbertoUmaVez) {
      banco.ocultarAbertoUmaVez = false;
      resultado = { rows: [] };
    } else {
      const clienteId = params[0];
      const achados = banco.pedidos
        .filter((r) => r.cliente_id === clienteId && r.status === "aberto")
        .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em));
      resultado = { rows: achados.length ? [copia(achados[0])] : [] };
    }
    await dispararGancho("ABERTO", resultado, params);
    return resultado;
  }

  if (s.includes("-- PEDIDOS_SELLER_INSERIR")) {
    if (banco.falharInsert23505) {
      banco.falharInsert23505 = false;
      const err = new Error("duplicate key value violates unique constraint");
      err.code = "23505";
      throw err;
    }
    const [token, clienteId, clienteSlug, rascunhoIds, camposJson, userId] = params;
    const row = inserirLinha({
      token,
      cliente_id: clienteId,
      cliente_slug: clienteSlug,
      rascunho_ids: rascunhoIds.slice(),
      campos_json: JSON.parse(camposJson),
      criado_por: userId,
      expira_em: novaData(14 * 86400000),
    });
    return { rows: [copia(row)] };
  }

  if (s.includes("-- PEDIDOS_SELLER_AMPLIAR")) {
    const [rascunhoIds, camposJson, respostasJson, id, atualizadoEm] = params;
    const row = banco.pedidos.find(
      (r) => r.id === id && r.status === "aberto" && mesmoInstante(r.atualizado_em, atualizadoEm)
    );
    if (!row) return { rows: [] };
    row.rascunho_ids = rascunhoIds.slice();
    row.campos_json = JSON.parse(camposJson);
    row.respostas_json = JSON.parse(respostasJson);
    row.expira_em = novaData(14 * 86400000);
    row.atualizado_em = proximaAtualizacao();
    return { rows: [copia(row)] };
  }

  if (s.includes("-- PEDIDOS_SELLER_LISTAR_STATUS")) {
    const [clienteId, status] = params;
    const achados = banco.pedidos
      .filter((r) => r.cliente_id === clienteId && r.status === status)
      .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em))
      .slice(0, 50);
    return { rows: achados.map(copia) };
  }

  if (s.includes("-- PEDIDOS_SELLER_LISTAR")) {
    const clienteId = params[0];
    const achados = banco.pedidos
      .filter((r) => r.cliente_id === clienteId && r.status !== "cancelado")
      .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em))
      .slice(0, 50);
    return { rows: achados.map(copia) };
  }

  return await tratarMarcador2(s, params);
}

async function tratarMarcador2(s, params) {
  if (s.includes("-- PEDIDOS_SELLER_LER")) {
    const [id, clienteId] = params;
    const row = banco.pedidos.find((r) => r.id === id && r.cliente_id === clienteId);
    return { rows: row ? [copia(row)] : [] };
  }

  if (s.includes("-- PEDIDOS_SELLER_POR_TOKEN")) {
    const token = params[0];
    const row = banco.pedidos.find((r) => r.token === token);
    const resultado = { rows: row ? [copia(row)] : [] };
    await dispararGancho("POR_TOKEN", resultado, params);
    return resultado;
  }

  if (s.includes("-- PEDIDOS_SELLER_CANCELAR")) {
    const [id, clienteId] = params;
    await esperarPedidoLivre(id);
    const row = banco.pedidos.find(
      (r) => r.id === id && r.cliente_id === clienteId && (r.status === "aberto" || r.status === "respondido")
    );
    if (!row) return { rows: [] };
    row.status = "cancelado";
    row.atualizado_em = proximaAtualizacao();
    return { rows: [copia(row)] };
  }

  if (s.includes("-- PEDIDOS_SELLER_RESPONDER")) {
    const [respostasJson, id, atualizadoEm] = params;
    const row = banco.pedidos.find(
      (r) => r.id === id && r.status === "aberto" && mesmoInstante(r.atualizado_em, atualizadoEm)
    );
    if (!row) return { rows: [] };
    row.respostas_json = JSON.parse(respostasJson);
    row.status = "respondido";
    row.respondido_em = new Date();
    row.atualizado_em = proximaAtualizacao();
    return { rows: [copia(row)] };
  }

  if (s.includes("-- PEDIDOS_SELLER_SALVAR")) {
    const [respostasJson, id, atualizadoEm] = params;
    const row = banco.pedidos.find(
      (r) => r.id === id && r.status === "aberto" && mesmoInstante(r.atualizado_em, atualizadoEm)
    );
    if (!row) return { rows: [] };
    row.respostas_json = JSON.parse(respostasJson);
    row.atualizado_em = proximaAtualizacao();
    return { rows: [copia(row)] };
  }

  if (s.includes("-- PEDIDOS_SELLER_APLICAR")) {
    const [id, clienteId] = params;
    const row = banco.pedidos.find((r) => r.id === id && r.cliente_id === clienteId && r.status === "respondido");
    if (!row) return { rows: [] };
    row.status = "aplicado";
    row.aplicado_em = new Date();
    row.atualizado_em = proximaAtualizacao();
    return { rows: [copia(row)] };
  }

  return { rows: [] };
}

// -----------------------------------------------------------------------------
// Transações falsas: client com BEGIN/COMMIT/ROLLBACK, locks e staging.
// -----------------------------------------------------------------------------
function commitarTx(tx) {
  for (const [id, local] of tx.pedidosLocais) {
    const row = banco.pedidos.find((r) => r.id === Number(id));
    if (row) {
      for (const k of Object.keys(row)) delete row[k];
      Object.assign(row, clonarDado(local));
    } else {
      banco.pedidos.push(clonarDado(local));
    }
  }
  for (const [id, local] of tx.rascunhosLocais) {
    const row = rascunhos.get(Number(id));
    if (row) {
      for (const k of Object.keys(row)) delete row[k];
      Object.assign(row, clonarDado(local));
    } else {
      rascunhos.set(Number(id), clonarDado(local));
    }
  }
  tx.pedidosLocais.clear();
  tx.rascunhosLocais.clear();
}

function desfazerTx(tx) {
  tx.pedidosLocais.clear();
  tx.rascunhosLocais.clear();
}

async function executarTx(tx, sql, params) {
  const s = String(sql);
  banco.consultas.push({ sql: s, params, tx: true });

  if (s.includes("-- PEDIDOS_SELLER_LER_APLICAR")) {
    const [id, clienteId] = params;
    await adquirirLock(tx, `pedido:${id}`);
    const row = banco.pedidos.find(
      (r) => r.id === id && r.cliente_id === clienteId && r.status === "respondido"
    );
    if (!row) return { rows: [] };
    const local = tx.pedidosLocais.get(Number(id)) || clonarDado(row);
    tx.pedidosLocais.set(Number(id), local);
    const resultado = { rows: [copia(local)] };
    await dispararGancho("TX_APOS_LER_PEDIDO", resultado, params);
    return resultado;
  }

  if (s.includes("-- PEDIDOS_SELLER_APLICAR")) {
    const [id, clienteId] = params;
    let local = tx.pedidosLocais.get(Number(id));
    if (!local) {
      const row = banco.pedidos.find(
        (r) => r.id === id && r.cliente_id === clienteId && r.status === "respondido"
      );
      if (!row) return { rows: [] };
      local = clonarDado(row);
      tx.pedidosLocais.set(Number(id), local);
    }
    if (local.id !== id || local.cliente_id !== clienteId || local.status !== "respondido") {
      return { rows: [] };
    }
    local.status = "aplicado";
    local.aplicado_em = new Date();
    local.atualizado_em = proximaAtualizacao();
    return { rows: [copia(local)] };
  }

  return queryFalsa(sql, params);
}

async function connectFalso() {
  banco.conexoesAbertas += 1;
  const tx = {
    ativa: false,
    locks: [],
    chaves: new Set(),
    pedidosLocais: new Map(),
    rascunhosLocais: new Map(),
    liberado: false,
  };
  const client = {
    async query(sql, params = []) {
      const s = String(sql).trim();
      if (s === "BEGIN") {
        tx.ativa = true;
        banco.begins += 1;
        return { rows: [] };
      }
      if (s === "COMMIT") {
        banco.commits += 1;
        commitarTx(tx);
        liberarLocks(tx);
        tx.ativa = false;
        return { rows: [] };
      }
      if (s === "ROLLBACK") {
        banco.rollbacks += 1;
        desfazerTx(tx);
        liberarLocks(tx);
        tx.ativa = false;
        return { rows: [] };
      }
      if (!tx.ativa) throw new Error("query em client falso sem transacao");
      return executarTx(tx, String(sql), params);
    },
    release() {
      if (tx.liberado) return;
      banco.releases += 1;
      if (tx.ativa) {
        desfazerTx(tx);
        liberarLocks(tx);
        tx.ativa = false;
      }
      tx.liberado = true;
      banco.conexoesAbertas -= 1;
    },
    async lerRascunhoTx({ id, clienteId, bloquear }) {
      const rid = Number(id);
      if (bloquear) {
        banco.ordemLocks.push(rid);
        await adquirirLock(tx, `rascunho:${rid}`);
      }
      let local = tx.rascunhosLocais.get(rid);
      if (!local) {
        const global = rascunhos.get(rid);
        if (global) {
          local = clonarDado(global);
          tx.rascunhosLocais.set(rid, local);
        }
      }
      if (!local || Number(local.clienteId) !== Number(clienteId)) {
        throw erro(404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
      }
      return clonarDado(local);
    },
    async atualizarRascunhoTx({ id, clienteId, dados, versao, userId }) {
      const rid = Number(id);
      banco.ordemUpdates.push(rid);
      let local = tx.rascunhosLocais.get(rid);
      if (!local) {
        const global = rascunhos.get(rid);
        if (global) {
          local = clonarDado(global);
          tx.rascunhosLocais.set(rid, local);
        }
      }
      if (!local || Number(local.clienteId) !== Number(clienteId)) {
        throw erro(404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
      }
      if (local.status !== "rascunho") {
        throw erro(409, "RASCUNHO_FECHADO", "Este rascunho já foi publicado ou arquivado.");
      }
      if (Number(versao) !== Number(local.versao)) {
        const err = erro(409, "CONFLITO_VERSAO", "Este rascunho foi alterado em outra aba.");
        err.versaoAtual = local.versao;
        throw err;
      }
      local.dados = clonarDado(dados || {});
      local.versao = Number(local.versao) + 1;
      return clonarDado(local);
    },
  };
  return client;
}

// -----------------------------------------------------------------------------
// Stubs: rascunhos, clientes e ML (sem rede).
// -----------------------------------------------------------------------------
const rascunhos = new Map();
const chamadasAtualizar = [];
const chamadasLerRascunho = [];
let mlChamadas = 0;

function registrarRascunho(id, over) {
  const r = Object.assign(
    {
      id,
      clienteId: 1,
      status: "rascunho",
      versao: 1,
      titulo: "Produto " + id,
      capa: null,
      dados: {},
      clienteContaId: null,
    },
    over || {}
  );
  rascunhos.set(Number(id), r);
  return r;
}

function erro(statusCode, codigo, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.codigo = codigo;
  return err;
}

const stubRascunhos = {
  async lerRascunho({ id, clienteId, executor = null, bloquear = false }) {
    chamadasLerRascunho.push({ id: Number(id), clienteId, bloquear: !!bloquear, transacional: !!executor });
    if (executor && typeof executor.lerRascunhoTx === "function") {
      return executor.lerRascunhoTx({ id, clienteId, bloquear });
    }
    const r = rascunhos.get(Number(id));
    if (!r || Number(r.clienteId) !== Number(clienteId)) {
      throw erro(404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
    }
    return clonarDado(r);
  },
  async atualizarRascunho({ id, clienteId, dados, versao, userId, executor = null }) {
    chamadasAtualizar.push({ id: Number(id), clienteId, dados: clonarDado(dados), versao, userId });
    const falha = banco.erroAoAtualizarRascunho;
    if (falha && Number(falha.id) === Number(id)) throw falha.erro;
    if (executor && typeof executor.atualizarRascunhoTx === "function") {
      return executor.atualizarRascunhoTx({ id, clienteId, dados, versao, userId });
    }
    const r = rascunhos.get(Number(id));
    if (!r || Number(r.clienteId) !== Number(clienteId)) {
      throw erro(404, "RASCUNHO_NAO_ENCONTRADO", "Rascunho não encontrado.");
    }
    if (r.status !== "rascunho") {
      throw erro(409, "RASCUNHO_FECHADO", "Este rascunho já foi publicado ou arquivado.");
    }
    if (Number(versao) !== Number(r.versao)) {
      const err = erro(409, "CONFLITO_VERSAO", "Este rascunho foi alterado em outra aba.");
      err.versaoAtual = r.versao;
      throw err;
    }
    r.dados = clonarDado(dados || {});
    r.versao = Number(r.versao) + 1;
    return clonarDado(r);
  },
};

const clientes = {
  "loja-a": { id: 1, slug: "loja-a", nome: "Loja A" },
  "loja-b": { id: 2, slug: "loja-b", nome: "Loja B" },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("config/database")) return { query: queryFalsa, connect: connectFalso };
  if (request.includes("utils/mlClient")) {
    return {
      mlFetch: async () => {
        mlChamadas += 1;
        throw new Error("rede proibida no teste");
      },
    };
  }
  if (request.endsWith("/meliRascunhosService")) return stubRascunhos;
  if (request.endsWith("/meliAnunciosService")) {
    return { resolverCliente: async (slug) => clientes[String(slug || "").toLowerCase()] || null };
  }
  if (request.endsWith("/meliCriacaoService")) {
    return {
      obterStatusConta: async () => ({ ok: true, mlUserId: "99", modeloUserProducts: false }),
      obterAtributosCategoria: async () => ({ ok: true, atributos: [] }),
      completarLojaOficial: (d) => d,
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const svc = require("../services/meliAnuncios/meliPedidosSellerService");
Module._load = originalLoad;

function campo(rascunhoId, id, obrigatorio) {
  return { rascunhoId, id, rotulo: id, tipo: "inteiro", unidade: "un", obrigatorio: !!obrigatorio };
}

function camposPadrao(rascunhoId) {
  return svc.camposDasPendencias(rascunhoId, [
    { id: "custo", quem: "seller", bloqueia: false },
    { id: "estoque", quem: "seller", bloqueia: true },
    { id: "atributo:GTIN", quem: "seller", bloqueia: true },
  ]);
}

function resetarTudo() {
  limparBanco();
  rascunhos.clear();
  chamadasAtualizar.length = 0;
  chamadasLerRascunho.length = 0;
}

// -----------------------------------------------------------------------------
// Casos
// -----------------------------------------------------------------------------
async function caso1CriarPedidoNovo() {
  resetarTudo();
  assert.strictEqual(svc.gerarToken().length, 64);
  assert.match(svc.gerarToken(), /^[0-9a-f]{64}$/);

  const pendencias = [
    { id: "custo", quem: "seller", bloqueia: false },
    { id: "estoque", quem: "seller", bloqueia: true },
    { id: "atributo:GTIN", quem: "seller", bloqueia: true },
    { id: "atributo:SELLER_PACKAGE_LENGTH", quem: "seller", bloqueia: true },
    { id: "atributo:SELLER_PACKAGE_WIDTH", quem: "seller", bloqueia: true },
    { id: "atributo:SELLER_PACKAGE_HEIGHT", quem: "seller", bloqueia: true },
    { id: "atributo:SELLER_PACKAGE_WEIGHT", quem: "seller", bloqueia: true },
    { id: "titulo", quem: "operacao", bloqueia: true },
    { id: "atributo:COLOR", quem: "seller", bloqueia: true },
  ];
  const campos = svc.camposDasPendencias(11, pendencias);
  assert.deepStrictEqual(campos.map((c) => c.id), [
    "custo",
    "estoque",
    "atributo:GTIN",
    "atributo:SELLER_PACKAGE_LENGTH",
    "atributo:SELLER_PACKAGE_WIDTH",
    "atributo:SELLER_PACKAGE_HEIGHT",
    "atributo:SELLER_PACKAGE_WEIGHT",
  ]);
  assert.deepStrictEqual(campos[0], {
    rascunhoId: 11,
    id: "custo",
    rotulo: "Quanto você paga por unidade (custo)",
    tipo: "moeda",
    unidade: "R$",
    obrigatorio: false,
  });
  assert.deepStrictEqual(campos[1], {
    rascunhoId: 11,
    id: "estoque",
    rotulo: "Quantas unidades você tem em estoque",
    tipo: "inteiro",
    unidade: "un",
    obrigatorio: true,
  });
  assert.strictEqual(campos[2].rotulo, "Código de barras (EAN)");
  assert.strictEqual(campos[2].tipo, "gtin");
  assert.strictEqual(campos[2].unidade, null);
  assert.strictEqual(campos[3].rotulo, "Comprimento da caixa");
  assert.strictEqual(campos[4].rotulo, "Largura da caixa");
  assert.strictEqual(campos[5].rotulo, "Altura da caixa");
  assert.strictEqual(campos[6].rotulo, "Peso da caixa com o produto");
  assert.strictEqual(campos[6].tipo, "kg");
  assert.strictEqual(campos[6].unidade, "kg");

  const r = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos }],
    userId: 3,
  });
  assert.strictEqual(r.criado, true);
  assert.deepStrictEqual(r.incluidos, [11]);
  const p = r.pedido;
  assert.match(p.token, /^[0-9a-f]{64}$/);
  assert.strictEqual(p.status, "aberto");
  assert.strictEqual(p.clienteSlug, "loja-a");
  assert.deepStrictEqual(p.rascunhoIds, [11]);
  assert.deepStrictEqual(p.campos, campos);
  assert.deepStrictEqual(p.respostas, {});
  assert.strictEqual(p.criadoPor, 3);
  assert.strictEqual(p.respondidoEm, null);
  assert.strictEqual(p.aplicadoEm, null);
  assert.strictEqual(p.caminho, "/pedido-seller.html?token=" + p.token);
  const dias = (new Date(p.expiraEm).getTime() - Date.now()) / 86400000;
  assert.ok(dias > 13.9 && dias < 14.1, "expira em 14 dias");
  assert.strictEqual(banco.pedidos.length, 1);
  console.log("ok — 1 criar pedido novo");
}

async function caso2Ampliar() {
  resetarTudo();
  const c1 = camposPadrao(11).slice(0, 2);
  const primeiro = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: c1 }],
    userId: 3,
  });
  const token = primeiro.pedido.token;
  const id = primeiro.pedido.id;
  assert.strictEqual(primeiro.criado, true);
  const linha = banco.pedidos.find((r) => r.id === id);
  linha.expira_em = novaData(86400000);

  const c2 = camposPadrao(12);
  const segundo = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 12, campos: c2 }],
    userId: 3,
  });
  assert.strictEqual(segundo.criado, false);
  assert.strictEqual(segundo.pedido.token, token, "mesmo token");
  assert.strictEqual(segundo.pedido.id, id);
  assert.deepStrictEqual(segundo.pedido.rascunhoIds, [11, 12], "rascunho novo ao fim");
  assert.deepStrictEqual(segundo.incluidos, [12]);
  assert.strictEqual(segundo.pedido.campos.length, c1.length + c2.length);
  assert.deepStrictEqual(segundo.pedido.campos.slice(0, c1.length), c1);
  assert.deepStrictEqual(segundo.pedido.campos.slice(c1.length), c2);
  const dias = (new Date(segundo.pedido.expiraEm).getTime() - Date.now()) / 86400000;
  assert.ok(dias > 13.9 && dias < 14.1, "expira_em renovado");
  assert.strictEqual(banco.pedidos.length, 1);

  const terceiro = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [
      { rascunhoId: 11, campos: c1 },
      { rascunhoId: 12, campos: c2 },
    ],
    userId: 3,
  });
  assert.strictEqual(terceiro.criado, false);
  assert.deepStrictEqual(terceiro.incluidos, []);
  assert.deepStrictEqual(terceiro.pedido.rascunhoIds, [11, 12]);
  assert.strictEqual(terceiro.pedido.campos.length, c1.length + c2.length, "sem duplicar campos");

  const outro = await svc.criarOuAmpliarPedido({
    clienteId: 2,
    clienteSlug: "loja-b",
    entradas: [{ rascunhoId: 21, campos: camposPadrao(21) }],
    userId: 4,
  });
  assert.strictEqual(outro.criado, true, "cliente diferente tem pedido proprio");
  assert.notStrictEqual(outro.pedido.token, token);
  assert.notStrictEqual(outro.pedido.id, id);
  assert.strictEqual(outro.pedido.clienteSlug, "loja-b");
  assert.strictEqual(banco.pedidos.length, 2);

  linha.status = "respondido";
  linha.respondido_em = new Date();
  const quarto = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 33, campos: camposPadrao(33) }],
    userId: 3,
  });
  assert.strictEqual(quarto.criado, true, "respondido cria pedido novo");
  assert.notStrictEqual(quarto.pedido.token, token);
  assert.notStrictEqual(quarto.pedido.id, id);
  assert.deepStrictEqual(quarto.pedido.rascunhoIds, [33]);
  assert.strictEqual(linha.status, "respondido");
  console.log("ok — 2 ampliar mesmo token, cliente novo, respondido gera novo");
}

async function caso3Corrida23505() {
  resetarTudo();
  inserirLinha({
    id: 1,
    token: "b".repeat(64),
    cliente_id: 1,
    cliente_slug: "loja-a",
    rascunho_ids: [30],
    campos_json: camposPadrao(30).slice(0, 1),
    status: "aberto",
    expira_em: novaData(86400000),
  });
  banco.ocultarAbertoUmaVez = true;
  banco.falharInsert23505 = true;
  const r = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 31, campos: camposPadrao(31).slice(0, 1) }],
    userId: 3,
  });
  assert.strictEqual(r.criado, false, "23505 vira ampliacao");
  assert.strictEqual(r.pedido.token, "b".repeat(64));
  assert.strictEqual(r.pedido.id, 1);
  assert.deepStrictEqual(r.pedido.rascunhoIds, [30, 31]);
  assert.strictEqual(r.pedido.campos.length, 2);
  assert.deepStrictEqual(r.incluidos, [31]);
  assert.strictEqual(banco.pedidos.length, 1);
  assert.ok(
    banco.consultas.some((c) => c.sql.includes("-- PEDIDOS_SELLER_INSERIR")),
    "tentou inserir antes de ampliar"
  );
  console.log("ok — 3 corrida 23505 vira ampliacao");
}

function capturarErro(fn) {
  return Promise.resolve()
    .then(fn)
    .then(
      () => {
        throw new Error("deveria ter lancado erro");
      },
      (err) => err
    );
}

function conferirNaoEncontrado(err) {
  assert.strictEqual(err.statusCode, 404);
  assert.strictEqual(err.codigo, "NAO_ENCONTRADO");
  assert.strictEqual(err.message, "Link inválido ou expirado.");
}

async function caso7Publico404Generico() {
  resetarTudo();
  const aberto = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11) }],
    userId: 3,
  });
  const token = aberto.pedido.token;

  for (const invalido of ["", "abc", "A".repeat(64), "g".repeat(64), token.slice(0, 63), token + "a"]) {
    conferirNaoEncontrado(await capturarErro(() => svc.lerPublico(invalido)));
    conferirNaoEncontrado(await capturarErro(() => svc.responderPublico(invalido, { respostas: {} })));
  }
  conferirNaoEncontrado(await capturarErro(() => svc.lerPublico("f".repeat(64))));
  assert.strictEqual(svc.tokenValido(token), true);
  assert.strictEqual(svc.tokenValido(token.toUpperCase()), false);

  const cancelado = await svc.criarOuAmpliarPedido({
    clienteId: 2,
    clienteSlug: "loja-b",
    entradas: [{ rascunhoId: 21, campos: camposPadrao(21) }],
    userId: 4,
  });
  await svc.cancelarPedido({ id: cancelado.pedido.id, clienteId: 2 });
  conferirNaoEncontrado(await capturarErro(() => svc.lerPublico(cancelado.pedido.token)));
  conferirNaoEncontrado(
    await capturarErro(() => svc.responderPublico(cancelado.pedido.token, { respostas: {} }))
  );

  const linha = banco.pedidos.find((r) => r.token === token);
  linha.status = "expirado";
  conferirNaoEncontrado(await capturarErro(() => svc.lerPublico(token)));

  linha.status = "aberto";
  linha.expira_em = novaData(-60000);
  conferirNaoEncontrado(await capturarErro(() => svc.lerPublico(token)));
  assert.strictEqual(linha.status, "expirado", "gravou expirado de forma preguicosa");

  const outroCliente = await capturarErro(() => svc.lerPedido({ id: aberto.pedido.id, clienteId: 2 }));
  assert.strictEqual(outroCliente.statusCode, 404);
  assert.strictEqual(outroCliente.codigo, "PEDIDO_NAO_ENCONTRADO");
  console.log("ok — 7 404 generico e expiracao persistida");
}

async function casoListarCancelar() {
  resetarTudo();
  const a = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11) }],
  });
  const b = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 12, campos: camposPadrao(12) }],
  });
  assert.strictEqual(b.criado, false, "mesmo cliente amplia o aberto");
  const c = await svc.criarOuAmpliarPedido({
    clienteId: 2,
    clienteSlug: "loja-b",
    entradas: [{ rascunhoId: 21, campos: camposPadrao(21) }],
  });

  const cancelado = await svc.cancelarPedido({ id: b.pedido.id, clienteId: 1 });
  assert.strictEqual(cancelado.status, "cancelado");
  const denovo = await capturarErro(() => svc.cancelarPedido({ id: b.pedido.id, clienteId: 1 }));
  assert.strictEqual(denovo.statusCode, 409);
  assert.strictEqual(denovo.codigo, "PEDIDO_FECHADO");

  const aberto2 = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 13, campos: camposPadrao(13) }],
  });
  assert.strictEqual(aberto2.criado, true, "cancelado nao bloqueia novo pedido");
  banco.pedidos.find((r) => r.id === aberto2.pedido.id).status = "respondido";
  const cancelarRespondido = await svc.cancelarPedido({ id: aberto2.pedido.id, clienteId: 1 });
  assert.strictEqual(cancelarRespondido.status, "cancelado");
  const aplicarCancelado = await capturarErro(() =>
    svc.aplicarPedido({ id: aberto2.pedido.id, clienteId: 1, versoes: {} })
  );
  assert.strictEqual(aplicarCancelado.statusCode, 409);
  assert.strictEqual(aplicarCancelado.codigo, "PEDIDO_NAO_RESPONDIDO");

  const lista = await svc.listarPedidos({ clienteId: 1 });
  assert.deepStrictEqual(lista, [], "padrao exclui cancelado");
  const todos = await svc.listarPedidos({ clienteId: 1, status: "todos" });
  assert.deepStrictEqual(todos, [], "todos exclui cancelado");
  const soCancelados = await svc.listarPedidos({ clienteId: 1, status: "cancelado" });
  assert.strictEqual(soCancelados.length, 2);
  assert.ok(soCancelados[0].id > soCancelados[1].id, "ordem criado_em DESC");
  assert.strictEqual(c.pedido.clienteSlug, "loja-b");
  const listaB = await svc.listarPedidos({ clienteId: 2 });
  assert.strictEqual(listaB.length, 1);
  assert.strictEqual(a.pedido.token, b.pedido.token);
  console.log("ok — listar e cancelar");
}

async function caso8Validacao() {
  resetarTudo();
  const pendencias = [
    { id: "custo", quem: "seller", bloqueia: false },
    { id: "estoque", quem: "seller", bloqueia: true },
    { id: "atributo:GTIN", quem: "seller", bloqueia: true },
    { id: "atributo:SELLER_PACKAGE_LENGTH", quem: "seller", bloqueia: true },
    { id: "atributo:SELLER_PACKAGE_WEIGHT", quem: "seller", bloqueia: true },
  ];
  const campos = svc.camposDasPendencias(11, pendencias);

  const ok = svc.validarRespostas(campos, {
    11: {
      custo: "12,50",
      estoque: "10",
      "atributo:GTIN": { codigo: "7891234567895" },
      "atributo:SELLER_PACKAGE_LENGTH": "12,5",
      "atributo:SELLER_PACKAGE_WEIGHT": "0,35",
    },
  });
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.erros, []);
  assert.deepStrictEqual(ok.respostas, {
    11: {
      custo: 12.5,
      estoque: 10,
      "atributo:GTIN": { codigo: "7891234567895" },
      "atributo:SELLER_PACKAGE_LENGTH": 12.5,
      "atributo:SELLER_PACKAGE_WEIGHT": 0.35,
    },
  });

  const validaCampo = (id, valor) => {
    const c = campos.filter((x) => x.id === id);
    return svc.validarRespostas(c, { 11: { [id]: valor } });
  };

  assert.strictEqual(validaCampo("custo", 0).ok, false, "moeda <= 0");
  assert.strictEqual(validaCampo("custo", -1).ok, false, "moeda negativa");
  assert.strictEqual(validaCampo("custo", 1000000.01).ok, false, "moeda > 1e6");
  assert.strictEqual(validaCampo("custo", 1000000).ok, true, "moeda no limite");
  assert.strictEqual(validaCampo("custo", "abc").ok, false, "moeda texto invalido");
  assert.strictEqual(validaCampo("custo", "12,50").respostas[11].custo, 12.5);

  assert.strictEqual(validaCampo("estoque", 1.5).ok, false, "inteiro 1.5");
  assert.strictEqual(validaCampo("estoque", -1).ok, false, "inteiro -1");
  assert.strictEqual(validaCampo("estoque", 100000).ok, false, "inteiro 100000");
  assert.strictEqual(validaCampo("estoque", "1.5").ok, false, "inteiro texto 1.5");
  assert.strictEqual(validaCampo("estoque", 0).respostas[11].estoque, 0);
  assert.strictEqual(validaCampo("estoque", 99999).ok, true);
  assert.strictEqual(validaCampo("estoque", "10").respostas[11].estoque, 10);

  assert.strictEqual(validaCampo("atributo:SELLER_PACKAGE_LENGTH", 0).ok, false, "cm 0");
  assert.strictEqual(validaCampo("atributo:SELLER_PACKAGE_LENGTH", 301).ok, false, "cm 301");
  assert.strictEqual(validaCampo("atributo:SELLER_PACKAGE_LENGTH", 300).ok, true);
  assert.strictEqual(validaCampo("atributo:SELLER_PACKAGE_WEIGHT", 151).ok, false, "kg 151");
  assert.strictEqual(validaCampo("atributo:SELLER_PACKAGE_WEIGHT", 150).ok, true);
  assert.strictEqual(validaCampo("atributo:SELLER_PACKAGE_WEIGHT", 0.35).respostas[11]["atributo:SELLER_PACKAGE_WEIGHT"], 0.35);

  assert.strictEqual(validaCampo("atributo:GTIN", { codigo: "7891234567895" }).ok, true, "GTIN valido");
  assert.strictEqual(validaCampo("atributo:GTIN", { codigo: "7891234567890" }).ok, false, "GTIN verificador errado");
  assert.strictEqual(validaCampo("atributo:GTIN", { codigo: "123456789" }).ok, false, "GTIN 9 digitos");
  assert.strictEqual(validaCampo("atributo:GTIN", { codigo: "96385074" }).ok, true, "EAN-8 valido");
  assert.strictEqual(validaCampo("atributo:GTIN", { codigo: "012345678905" }).ok, true, "GTIN-12 valido");
  assert.strictEqual(validaCampo("atributo:GTIN", { semCodigo: true }).ok, true);
  assert.deepStrictEqual(validaCampo("atributo:GTIN", { semCodigo: true }).respostas[11]["atributo:GTIN"], { semCodigo: true });
  assert.strictEqual(validaCampo("atributo:GTIN", { semCodigo: false }).ok, false);
  assert.strictEqual(validaCampo("atributo:GTIN", { codigo: "7891234567895", extra: 1 }).ok, false);

  const desconhecido = svc.validarRespostas(campos, { 11: { foo: 1 } });
  assert.strictEqual(desconhecido.ok, false);
  assert.strictEqual(desconhecido.erros[0].campo, "foo");
  const produtoDesconhecido = svc.validarRespostas(campos, { 99: { custo: 1 } });
  assert.strictEqual(produtoDesconhecido.ok, false);
  assert.strictEqual(produtoDesconhecido.erros[0].rascunhoId, "99");

  console.log("ok — 8 validacao de valores");
}

async function caso8bRespostasInvalidas() {
  resetarTudo();
  registrarRascunho(11, { titulo: "Fone" });
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11) }],
    userId: 3,
  });
  const token = criado.pedido.token;
  const linha = banco.pedidos.find((r) => r.token === token);

  for (const [respostas, descricao] of [
    [{ p1: { custo: 12.5, estoque: 1.5 } }, "valor invalido"],
    [{ p1: { foo: 1 } }, "campo desconhecido"],
    [{ p9: { custo: 1 } }, "produto desconhecido"],
    [{ xyz: { custo: 1 } }, "chave de produto invalida"],
    [{ p1: { custo: 12.5 }, p2: { custo: 1 } }, "produto fora do pedido"],
  ]) {
    const err = await capturarErro(() => svc.responderPublico(token, { respostas, enviar: false }));
    assert.strictEqual(err.statusCode, 400, descricao);
    assert.strictEqual(err.codigo, "RESPOSTA_INVALIDA", descricao);
    assert.ok(Array.isArray(err.erros) && err.erros.length >= 1, descricao);
    assert.ok(err.erros[0].chave !== undefined, descricao);
    assert.deepStrictEqual(linha.respostas_json, {}, "invalido nao grava nada (" + descricao + ")");
    assert.strictEqual(linha.status, "aberto");
  }
  const desconhecido = await capturarErro(() =>
    svc.responderPublico(token, { respostas: { p1: { foo: 1 } }, enviar: false })
  );
  assert.strictEqual(desconhecido.erros[0].chave, "p1");
  assert.strictEqual(desconhecido.erros[0].campo, "foo");
  assert.ok(typeof desconhecido.erros[0].motivo === "string" && desconhecido.erros[0].motivo.length > 0);

  const muitosCampos = {};
  for (let i = 0; i < 21; i++) muitosCampos["campo" + i] = i;
  const errCampos = await capturarErro(() =>
    svc.responderPublico(token, { respostas: { p1: muitosCampos }, enviar: false })
  );
  assert.strictEqual(errCampos.statusCode, 400);
  assert.strictEqual(errCampos.codigo, "RESPOSTA_INVALIDA");

  const muitosProdutos = {};
  for (let i = 1; i <= 201; i++) muitosProdutos["p" + i] = {};
  const errProdutos = await capturarErro(() =>
    svc.responderPublico(token, { respostas: muitosProdutos, enviar: false })
  );
  assert.strictEqual(errProdutos.statusCode, 400);
  assert.strictEqual(errProdutos.codigo, "RESPOSTA_INVALIDA");
  assert.deepStrictEqual(linha.respostas_json, {});

  const r1 = await svc.responderPublico(token, { respostas: { p1: { custo: "12,50", estoque: 10 } }, enviar: false });
  assert.strictEqual(r1.produtos[0].respostas.custo, 12.5);
  assert.strictEqual(r1.produtos[0].respostas.estoque, 10);
  const r2 = await svc.responderPublico(token, { respostas: { p1: { custo: null, estoque: "" } }, enviar: false });
  assert.deepStrictEqual(r2.produtos[0].respostas, {}, "null e vazio apagam");
  assert.deepStrictEqual(linha.respostas_json, {});
  console.log("ok — 8b resposta invalida nao grava, null apaga, limites");
}

async function caso9Reenvio() {
  resetarTudo();
  registrarRascunho(11, { titulo: "Fone", versao: 1 });
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11) }],
    userId: 3,
  });
  const token = criado.pedido.token;
  const linha = banco.pedidos.find((r) => r.token === token);

  const g1 = await svc.responderPublico(token, { respostas: { p1: { custo: "12,50" } }, enviar: false });
  assert.strictEqual(g1.status, "aberto");
  assert.strictEqual(g1.respondidoEm, null);
  assert.deepStrictEqual(g1.produtos[0].respostas, { custo: 12.5 });

  const g2 = await svc.responderPublico(token, { respostas: { p1: { estoque: 10 } }, enviar: false });
  assert.deepStrictEqual(g2.produtos[0].respostas, { custo: 12.5, estoque: 10 }, "mescla");

  const g3 = await svc.responderPublico(token, { respostas: { p1: { custo: 15 } }, enviar: false });
  assert.deepStrictEqual(g3.produtos[0].respostas, { custo: 15, estoque: 10 }, "sobrescreve");

  const g4 = await svc.responderPublico(token, { respostas: { p1: { custo: null } }, enviar: false });
  assert.deepStrictEqual(g4.produtos[0].respostas, { estoque: 10 }, "null apaga");

  const antes = JSON.stringify(linha.respostas_json);
  const incompleto = await capturarErro(() =>
    svc.responderPublico(token, { respostas: { p1: { estoque: 10 } }, enviar: true })
  );
  assert.strictEqual(incompleto.statusCode, 400);
  assert.strictEqual(incompleto.codigo, "RESPOSTA_INCOMPLETA");
  assert.ok(incompleto.erros.some((e) => e.campo === "atributo:GTIN" && e.chave === "p1"));
  assert.strictEqual(linha.status, "aberto");
  assert.strictEqual(JSON.stringify(linha.respostas_json), antes, "incompleto nao grava nada");

  const completo = await svc.responderPublico(token, {
    respostas: { p1: { "atributo:GTIN": { semCodigo: true } } },
    enviar: true,
  });
  assert.strictEqual(completo.status, "respondido");
  assert.ok(completo.respondidoEm, "respondidoEm preenchido");
  assert.strictEqual(linha.status, "respondido");
  assert.ok(linha.respondido_em);
  assert.deepStrictEqual(completo.produtos[0].respostas, { estoque: 10, "atributo:GTIN": { semCodigo: true } });

  const ler = await svc.lerPublico(token);
  assert.deepStrictEqual(Object.keys(ler), ["loja", "status", "expiraEm", "respondidoEm", "produtos"]);
  assert.strictEqual(ler.status, "respondido");

  const fechado = await capturarErro(() =>
    svc.responderPublico(token, { respostas: { p1: { estoque: 11 } }, enviar: false })
  );
  assert.strictEqual(fechado.statusCode, 409);
  assert.strictEqual(fechado.codigo, "PEDIDO_FECHADO");
  assert.strictEqual(fechado.message, "Estas respostas já foram enviadas.");
  assert.strictEqual(
    JSON.stringify(linha.respostas_json),
    JSON.stringify({ 11: { estoque: 10, "atributo:GTIN": { semCodigo: true } } }),
    "nao grava depois de fechado"
  );

  linha.status = "aplicado";
  const aplicado = await capturarErro(() =>
    svc.responderPublico(token, { respostas: { p1: { estoque: 11 } }, enviar: true })
  );
  assert.strictEqual(aplicado.statusCode, 409);
  assert.strictEqual(aplicado.codigo, "PEDIDO_FECHADO");
  assert.strictEqual(aplicado.message, "Estas respostas já foram enviadas.");
  const lerAplicado = await svc.lerPublico(token);
  assert.strictEqual(lerAplicado.status, "aplicado");
  console.log("ok — 9 reenvio, mescla, incompleto, fechado");
}

function camposDe(rid, ids) {
  return svc.camposDasPendencias(
    rid,
    ids.map((id) => ({ id, quem: "seller", bloqueia: false }))
  );
}

async function caso10Aplicar() {
  resetarTudo();
  registrarRascunho(11, {
    titulo: "Fone",
    versao: 2,
    dados: {
      title: "Fone",
      custo: 5,
      available_quantity: 1,
      attributes: [
        { id: "BRAND", value_name: "JBL" },
        { id: "GTIN", value_name: "7891234567890" },
        { id: "EMPTY_GTIN_REASON", value_name: "antigo" },
        { id: "COLOR", value_name: "Preto" },
      ],
    },
  });
  registrarRascunho(12, {
    titulo: "Capa",
    versao: 4,
    dados: {
      title: "Capa",
      attributes: [
        { id: "SELLER_PACKAGE_LENGTH", value_name: "1 cm", value_struct: { number: 1, unit: "cm" } },
        { id: "BRAND", value_name: "X" },
        { id: "SELLER_PACKAGE_WIDTH", value_name: "2 cm", value_struct: { number: 2, unit: "cm" } },
      ],
    },
  });
  registrarRascunho(13, {
    titulo: "Kit",
    versao: 1,
    dados: { title: "Kit", attributes: [{ id: "GTIN", value_name: "7891234567895" }, { id: "BRAND", value_name: "Y" }] },
  });

  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [
      { rascunhoId: 11, campos: camposDe(11, ["custo", "estoque", "atributo:GTIN"]) },
      {
        rascunhoId: 12,
        campos: camposDe(12, [
          "atributo:SELLER_PACKAGE_LENGTH",
          "atributo:SELLER_PACKAGE_WIDTH",
          "atributo:SELLER_PACKAGE_HEIGHT",
          "atributo:SELLER_PACKAGE_WEIGHT",
        ]),
      },
      { rascunhoId: 13, campos: camposDe(13, ["atributo:GTIN"]) },
    ],
    userId: 3,
  });
  const token = criado.pedido.token;
  const linha = banco.pedidos.find((r) => r.token === token);

  const naoRespondido = await capturarErro(() =>
    svc.aplicarPedido({ id: criado.pedido.id, clienteId: 1, versoes: {}, userId: 7 })
  );
  assert.strictEqual(naoRespondido.statusCode, 409);
  assert.strictEqual(naoRespondido.codigo, "PEDIDO_NAO_RESPONDIDO");
  assert.strictEqual(chamadasAtualizar.length, 0);

  await svc.responderPublico(token, {
    respostas: {
      p1: { custo: 12.5, estoque: 10, "atributo:GTIN": { codigo: "7891234567895" } },
      p2: {
        "atributo:SELLER_PACKAGE_LENGTH": 12.5,
        "atributo:SELLER_PACKAGE_WIDTH": 5,
        "atributo:SELLER_PACKAGE_HEIGHT": 3.25,
        "atributo:SELLER_PACKAGE_WEIGHT": 0.35,
      },
      p3: { "atributo:GTIN": { semCodigo: true } },
    },
    enviar: true,
  });
  assert.strictEqual(linha.status, "respondido");

  const conflito = await capturarErro(() =>
    svc.aplicarPedido({ id: criado.pedido.id, clienteId: 1, versoes: { 11: 2, 12: 3, 13: 1 }, userId: 7 })
  );
  assert.strictEqual(conflito.statusCode, 409);
  assert.strictEqual(conflito.codigo, "CONFLITO_VERSAO");
  assert.deepStrictEqual(conflito.conflitos, [12]);
  assert.strictEqual(chamadasAtualizar.length, 0, "conflito nao grava nada");
  assert.strictEqual(rascunhos.get(11).versao, 2, "nenhum rascunho alterado");
  assert.strictEqual(linha.status, "respondido");

  const r = await svc.aplicarPedido({
    id: criado.pedido.id,
    clienteId: 1,
    versoes: { 11: 2, 12: 4, 13: 1 },
    userId: 7,
  });
  assert.strictEqual(r.pedido.status, "aplicado");
  assert.ok(r.pedido.aplicadoEm);
  assert.strictEqual(linha.status, "aplicado");
  assert.deepStrictEqual(r.ignorados, []);
  assert.deepStrictEqual(r.aplicados, [
    { rascunhoId: 11, versao: 3, campos: ["custo", "estoque", "atributo:GTIN"], naoAplicados: [] },
    {
      rascunhoId: 12,
      versao: 5,
      campos: [
        "atributo:SELLER_PACKAGE_LENGTH",
        "atributo:SELLER_PACKAGE_WIDTH",
        "atributo:SELLER_PACKAGE_HEIGHT",
        "atributo:SELLER_PACKAGE_WEIGHT",
      ],
      naoAplicados: [],
    },
    { rascunhoId: 13, versao: 2, campos: ["atributo:GTIN"], naoAplicados: [] },
  ]);
  assert.strictEqual(chamadasAtualizar.length, 3);
  assert.strictEqual(chamadasAtualizar[0].clienteId, 1);
  assert.strictEqual(chamadasAtualizar[0].versao, 2);
  assert.strictEqual(chamadasAtualizar[0].userId, 7);

  const d11 = chamadasAtualizar[0].dados;
  assert.strictEqual(d11.custo, 12.5);
  assert.strictEqual(d11.available_quantity, 10);
  assert.deepStrictEqual(d11.attributes, [
    { id: "BRAND", value_name: "JBL" },
    { id: "GTIN", value_name: "7891234567895" },
    { id: "COLOR", value_name: "Preto" },
  ]);

  const d12 = chamadasAtualizar[1].dados;
  assert.deepStrictEqual(d12.attributes, [
    {
      id: "SELLER_PACKAGE_LENGTH",
      value_name: "12.5 cm",
      value_struct: { number: 12.5, unit: "cm" },
    },
    { id: "BRAND", value_name: "X" },
    { id: "SELLER_PACKAGE_WIDTH", value_name: "5 cm", value_struct: { number: 5, unit: "cm" } },
    { id: "SELLER_PACKAGE_HEIGHT", value_name: "3.25 cm", value_struct: { number: 3.25, unit: "cm" } },
    { id: "SELLER_PACKAGE_WEIGHT", value_name: "350 g", value_struct: { number: 350, unit: "g" } },
  ]);

  const d13 = chamadasAtualizar[2].dados;
  assert.deepStrictEqual(d13.attributes, [
    { id: "BRAND", value_name: "Y" },
    { id: "EMPTY_GTIN_REASON", value_name: "O produto não tem código cadastrado" },
  ]);
  console.log("ok — 10 aplicar com conflito, mapeamento e troca GTIN");
}

async function caso10bAplicarIgnorados() {
  resetarTudo();
  registrarRascunho(14, { titulo: "Ativo", versao: 1, dados: { custo: 1, available_quantity: 1 } });
  registrarRascunho(15, { titulo: "Arquivado", versao: 1, dados: { custo: 1, available_quantity: 1 } });
  registrarRascunho(16, { titulo: "Sumiu", versao: 1, dados: { custo: 1, available_quantity: 1 } });
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [
      { rascunhoId: 14, campos: camposDe(14, ["custo"]) },
      { rascunhoId: 15, campos: camposDe(15, ["custo"]) },
      { rascunhoId: 16, campos: camposDe(16, ["custo"]) },
    ],
    userId: 3,
  });
  const token = criado.pedido.token;
  await svc.responderPublico(token, {
    respostas: { p1: { custo: 5 }, p2: { custo: 6 }, p3: { custo: 7 } },
    enviar: true,
  });
  rascunhos.get(15).status = "arquivado";
  rascunhos.delete(16);
  const r = await svc.aplicarPedido({
    id: criado.pedido.id,
    clienteId: 1,
    versoes: { 14: 1, 15: 1, 16: 1 },
    userId: 7,
  });
  assert.strictEqual(r.pedido.status, "aplicado");
  assert.deepStrictEqual(r.aplicados, [{ rascunhoId: 14, versao: 2, campos: ["custo"], naoAplicados: [] }]);
  assert.deepStrictEqual(r.ignorados, [
    { rascunhoId: 15, motivo: "Rascunho não está em edição." },
    { rascunhoId: 16, motivo: "Rascunho não encontrado." },
  ]);
  assert.strictEqual(chamadasAtualizar.length, 1);
  assert.strictEqual(chamadasAtualizar[0].id, 14);
  console.log("ok — 10b aplicar ignora arquivado e sumido");
}

async function caso11RevisaoEMensagem() {
  resetarTudo();
  const campos11 = camposDe(11, [
    "custo",
    "estoque",
    "atributo:GTIN",
    "atributo:SELLER_PACKAGE_LENGTH",
    "atributo:SELLER_PACKAGE_WEIGHT",
  ]);
  const campos12 = camposDe(12, ["atributo:GTIN", "custo"]);
  const pedidoRevisao = {
    id: 5,
    status: "aberto",
    token: "b".repeat(64),
    rascunhoIds: [11, 12],
    campos: [...campos11, ...campos12],
    respostas: {
      11: {
        custo: 12.5,
        estoque: 10,
        "atributo:GTIN": { codigo: "7891234567895" },
        "atributo:SELLER_PACKAGE_LENGTH": 12.5,
        "atributo:SELLER_PACKAGE_WEIGHT": 0.35,
      },
      12: { "atributo:GTIN": { semCodigo: true } },
    },
  };
  const rascunhos = [
    {
      id: 11,
      titulo: "Fone",
      status: "rascunho",
      versao: 2,
      dados: {
        custo: 10,
        available_quantity: 5,
        attributes: [
          { id: "GTIN", value_name: "7891234567890" },
          { id: "SELLER_PACKAGE_LENGTH", value_struct: { number: 12.5, unit: "cm" } },
          { id: "SELLER_PACKAGE_WEIGHT", value_struct: { number: 350, unit: "g" } },
        ],
      },
    },
    { id: 12, titulo: "", status: "arquivado", versao: 3, dados: {} },
  ];
  const revisao = svc.montarRevisao(pedidoRevisao, rascunhos);
  assert.strictEqual(revisao.length, 2);
  assert.deepStrictEqual(revisao[0], {
    rascunhoId: 11,
    titulo: "Fone",
    versao: 2,
    statusRascunho: "rascunho",
    itens: [
      { id: "custo", rotulo: "Quanto você paga por unidade (custo)", de: "R$ 10,00", para: "R$ 12,50", secao: "dados", obrigatorio: false, sobrescreve: true, bloqueado: null },
      { id: "estoque", rotulo: "Quantas unidades você tem em estoque", de: "5 un", para: "10 un", secao: "dados", obrigatorio: false, sobrescreve: true, bloqueado: null },
      { id: "atributo:GTIN", rotulo: "Código de barras (EAN)", de: "7891234567890", para: "7891234567895", secao: "dados", obrigatorio: false, sobrescreve: true, bloqueado: null },
      { id: "atributo:SELLER_PACKAGE_LENGTH", rotulo: "Comprimento da caixa", de: "12,5 cm", para: "12,5 cm", secao: "dados", obrigatorio: false, sobrescreve: false, bloqueado: null },
      { id: "atributo:SELLER_PACKAGE_WEIGHT", rotulo: "Peso da caixa com o produto", de: "0,35 kg", para: "0,35 kg", secao: "dados", obrigatorio: false, sobrescreve: false, bloqueado: null },
    ],
  });
  assert.deepStrictEqual(revisao[1], {
    rascunhoId: 12,
    titulo: "Produto 2",
    versao: 3,
    statusRascunho: "arquivado",
    itens: [
      { id: "atributo:GTIN", rotulo: "Código de barras (EAN)", de: "—", para: "Sem código de barras", secao: "dados", obrigatorio: false, sobrescreve: false, bloqueado: null },
      { id: "custo", rotulo: "Quanto você paga por unidade (custo)", de: "—", para: "—", secao: "dados", obrigatorio: false, sobrescreve: false, bloqueado: null },
    ],
  });

  const campos11msg = camposDe(11, [
    "custo",
    "estoque",
    "atributo:GTIN",
    "atributo:SELLER_PACKAGE_LENGTH",
    "atributo:SELLER_PACKAGE_WIDTH",
    "atributo:SELLER_PACKAGE_HEIGHT",
    "atributo:SELLER_PACKAGE_WEIGHT",
  ]);
  const campos12msg = camposDe(12, [
    "atributo:SELLER_PACKAGE_WIDTH",
    "atributo:SELLER_PACKAGE_WEIGHT",
  ]);
  const campos13msg = camposDe(13, ["estoque"]);
  const token = "c".repeat(64);
  const pedidoMsg = {
    id: 6,
    status: "aberto",
    token,
    rascunhoIds: [11, 12, 13],
    campos: [...campos11msg, ...campos12msg, ...campos13msg],
    respostas: {},
    expiraEm: "2026-12-15T01:30:00.000Z",
  };
  const rascunhosMsg = [
    { id: 11, titulo: "Fone JBL", status: "rascunho", versao: 1, dados: {} },
    { id: 12, titulo: "Capa", status: "rascunho", versao: 1, dados: {} },
  ];

  for (const base of ["ftp://portal.com", "https://portal.com/portal", "", undefined, "https://portal.com?x=1"]) {
    const err = await capturarErro(() => svc.montarMensagem({ pedido: pedidoMsg, rascunhos: rascunhosMsg, base }));
    assert.strictEqual(err.statusCode, 400, "base invalida: " + String(base));
    assert.strictEqual(err.codigo, "BASE_INVALIDA");
  }

  const base = "https://portal.venforce.com.br";
  const link = `${base}/pedido-seller.html?token=${token}`;
  const esperada = [
    "Olá! Para colocar seus produtos à venda no Mercado Livre, precisamos de algumas informações que só você tem:",
    "",
    "• Fone JBL: custo, estoque, código de barras, medidas e peso da caixa",
    "• Capa: medidas e peso da caixa",
    "• Produto 3: estoque",
    "",
    "É só preencher por este link (vale até 14/12/2026):",
    link,
    "",
    "Obrigado!",
  ].join("\n");
  const msg = svc.montarMensagem({ pedido: pedidoMsg, rascunhos: rascunhosMsg, base });
  assert.strictEqual(msg.link, link);
  assert.strictEqual(msg.mensagem, esperada);
  assert.strictEqual(
    (msg.mensagem.match(/medidas e peso da caixa/g) || []).length,
    2,
    "uma vez por produto"
  );

  const fechado = await capturarErro(() =>
    svc.montarMensagem({ pedido: { ...pedidoMsg, status: "respondido" }, rascunhos: rascunhosMsg, base })
  );
  assert.strictEqual(fechado.statusCode, 409);
  assert.strictEqual(fechado.codigo, "PEDIDO_FECHADO");
  console.log("ok — 11 revisao de/para e mensagem exata");
}

async function caso6PublicoSemVazamento() {
  resetarTudo();
  clientes["loja-secreta-slug"] = { id: 555444, slug: "loja-secreta-slug", nome: "Loja A" };
  registrarRascunho(777001, {
    clienteId: 555444,
    titulo: "Meia Esportiva",
    capa: "https://img/1.jpg",
    status: "rascunho",
    dados: {
      title: "Meia Esportiva",
      price: 12345.67,
      custo: 98.76,
      margem: 0.42,
      category_id: "MLB-CAT-999",
      item_id: "MLB-ITEM-888",
      pictures: [{ source: "https://img/1.jpg" }],
    },
  });
  registrarRascunho(777002, {
    clienteId: 555444,
    titulo: "Arquivado",
    capa: "https://img/2.jpg",
    status: "arquivado",
    dados: { price: 999.99, custo: 54321.99, margem: 0.11, category_id: "MLB-CAT-888" },
  });
  const token = "d".repeat(64);
  inserirLinha({
    id: 987654,
    token,
    cliente_id: 555444,
    cliente_slug: "loja-secreta-slug",
    rascunho_ids: [777001, 777002],
    campos_json: [
      ...camposDe(777001, ["estoque"]).map((c) => ({ ...c, obrigatorio: true })),
      ...camposDe(777002, ["estoque"]).map((c) => ({ ...c, obrigatorio: true })),
    ],
    respostas_json: { 777001: { estoque: 10 } },
    criado_por: 4242,
    status: "aberto",
  });

  const pub = await svc.lerPublico(token);
  assert.deepStrictEqual(Object.keys(pub), ["loja", "status", "expiraEm", "respondidoEm", "produtos"]);
  assert.strictEqual(pub.loja, "Loja A");
  assert.strictEqual(pub.produtos.length, 2);

  const p1 = pub.produtos[0];
  assert.deepStrictEqual(Object.keys(p1), ["chave", "titulo", "capa", "campos", "respostas"]);
  assert.strictEqual(p1.chave, "p1");
  assert.strictEqual(p1.titulo, "Meia Esportiva");
  assert.strictEqual(p1.capa, "https://img/1.jpg");
  assert.strictEqual(p1.campos.length, 1);
  assert.deepStrictEqual(Object.keys(p1.campos[0]), ["id", "rotulo", "tipo", "unidade", "obrigatorio"]);
  assert.deepStrictEqual(p1.campos[0], {
    id: "estoque",
    rotulo: "Quantas unidades você tem em estoque",
    tipo: "inteiro",
    unidade: "un",
    obrigatorio: true,
  });
  assert.deepStrictEqual(p1.respostas, { estoque: 10 });

  const p2 = pub.produtos[1];
  assert.strictEqual(p2.chave, "p2");
  assert.strictEqual(p2.titulo, "Produto 2", "arquivado vira Produto n");
  assert.strictEqual(p2.capa, null);

  const cru = JSON.stringify(pub);
  for (const proibido of [
    token,
    "987654",
    "777001",
    "777002",
    "555444",
    "loja-secreta-slug",
    "price",
    "preco",
    "margem",
    "custo",
    "98.76",
    "54321",
    "12345",
    "category_id",
    "MLB-CAT-999",
    "item_id",
    "MLB-ITEM-888",
    "criado_por",
    "4242",
    "rascunhoId",
    "clienteSlug",
    "cliente_id",
    "token",
  ]) {
    assert.ok(!cru.includes(proibido), "resposta publica nao pode conter " + proibido);
  }
  assert.ok(
    chamadasLerRascunho.length >= 2 && chamadasLerRascunho.every((c) => c.clienteId === 555444),
    "le rascunho com o cliente_id do pedido"
  );
  console.log("ok — 6 publico sem vazamento");
}

async function caso12ConcorrenciaRespostas() {
  resetarTudo();
  registrarRascunho(11, { titulo: "Fone" });
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11) }],
    userId: 3,
  });
  const token = criado.pedido.token;
  const linha = banco.pedidos.find((r) => r.token === token);
  let respostaB = null;
  banco.ganchos.POR_TOKEN = {
    umaVez: true,
    fn: async () => {
      respostaB = await svc.responderPublico(token, {
        respostas: { p1: { estoque: 10 } },
        enviar: false,
      });
    },
  };
  const respostaA = await svc.responderPublico(token, {
    respostas: { p1: { custo: 12.5 } },
    enviar: false,
  });
  assert.deepStrictEqual(respostaB.produtos[0].respostas, { estoque: 10 });
  assert.deepStrictEqual(
    respostaA.produtos[0].respostas,
    { custo: 12.5, estoque: 10 },
    "A releu o pedido e mesclou a resposta salva por B"
  );
  assert.deepStrictEqual(linha.respostas_json, { 11: { custo: 12.5, estoque: 10 } }, "as duas respostas ficam");
  assert.strictEqual(
    banco.consultas.filter((c) => c.sql.includes("-- PEDIDOS_SELLER_SALVAR")).length,
    3,
    "A falhou com a versao antiga, releu e gravou de novo"
  );
  console.log("ok — 12 responderPublico com concorrencia otimista preserva as duas respostas");
}

async function caso12bRespostasOcupado() {
  resetarTudo();
  registrarRascunho(11, { titulo: "Fone" });
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11) }],
    userId: 3,
  });
  const token = criado.pedido.token;
  const linha = banco.pedidos.find((r) => r.token === token);
  let tentativas = 0;
  banco.ganchos.POR_TOKEN = {
    umaVez: false,
    fn: async () => {
      tentativas += 1;
      banco.tocarLinha(linha);
    },
  };
  const err = await capturarErro(() =>
    svc.responderPublico(token, { respostas: { p1: { custo: 1 } }, enviar: false })
  );
  assert.strictEqual(err.statusCode, 409);
  assert.strictEqual(err.codigo, "PEDIDO_OCUPADO");
  assert.strictEqual(err.message, "Tente salvar de novo.");
  assert.strictEqual(tentativas, 3, "3 tentativas de leitura/mescla");
  assert.strictEqual(
    banco.consultas.filter((c) => c.sql.includes("-- PEDIDOS_SELLER_SALVAR")).length,
    3,
    "3 tentativas de update"
  );
  console.log("ok — 12b responderPublico apos 3 conflitos devolve PEDIDO_OCUPADO");
}

async function caso13ConcorrenciaAmpliar() {
  resetarTudo();
  const base = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11).slice(0, 1) }],
    userId: 3,
  });
  const token = base.pedido.token;
  const linha = banco.pedidos.find((r) => r.id === base.pedido.id);
  let respostaB = null;
  banco.ganchos.ABERTO = {
    umaVez: true,
    fn: async () => {
      respostaB = await svc.criarOuAmpliarPedido({
        clienteId: 1,
        clienteSlug: "loja-a",
        entradas: [{ rascunhoId: 12, campos: camposPadrao(12).slice(0, 1) }],
        userId: 3,
      });
    },
  };
  const respostaA = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 13, campos: camposPadrao(13).slice(0, 1) }],
    userId: 3,
  });
  assert.strictEqual(respostaB.criado, false);
  assert.strictEqual(respostaA.criado, false);
  assert.strictEqual(respostaA.pedido.token, token);
  assert.deepStrictEqual(respostaA.incluidos, [13]);
  assert.deepStrictEqual(respostaB.incluidos, [12]);
  assert.deepStrictEqual(respostaA.pedido.rascunhoIds, [11, 12, 13], "nenhuma ampliacao perdida");
  assert.deepStrictEqual(
    respostaA.pedido.campos.map((c) => c.rascunhoId),
    [11, 12, 13]
  );
  assert.deepStrictEqual(linha.rascunho_ids, [11, 12, 13]);
  assert.strictEqual(
    banco.consultas.filter((c) => c.sql.includes("-- PEDIDOS_SELLER_AMPLIAR")).length,
    3,
    "A falhou com a versao antiga, releu e ampliou de novo"
  );
  console.log("ok — 13 ampliacoes concorrentes preservam os dois rascunhos");
}

async function caso13bAmpliarOcupado() {
  resetarTudo();
  const base = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11).slice(0, 1) }],
    userId: 3,
  });
  const linha = banco.pedidos.find((r) => r.id === base.pedido.id);
  banco.ganchos.ABERTO = {
    umaVez: false,
    fn: async () => {
      banco.tocarLinha(linha);
    },
  };
  const err = await capturarErro(() =>
    svc.criarOuAmpliarPedido({
      clienteId: 1,
      clienteSlug: "loja-a",
      entradas: [{ rascunhoId: 12, campos: camposPadrao(12).slice(0, 1) }],
      userId: 3,
    })
  );
  assert.strictEqual(err.statusCode, 409);
  assert.strictEqual(err.codigo, "PEDIDO_OCUPADO");
  assert.strictEqual(err.message, "Tente salvar de novo.");
  assert.strictEqual(
    banco.consultas.filter((c) => c.sql.includes("-- PEDIDOS_SELLER_AMPLIAR")).length,
    3,
    "3 tentativas de ampliar"
  );
  console.log("ok — 13b ampliar apos 3 conflitos devolve PEDIDO_OCUPADO");
}

async function caso14AmpliarNaoApagaRespostas() {
  resetarTudo();
  registrarRascunho(11, { titulo: "Fone" });
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 11, campos: camposPadrao(11) }],
    userId: 3,
  });
  const token = criado.pedido.token;
  const linha = banco.pedidos.find((r) => r.id === criado.pedido.id);
  let respostaSeller = null;
  banco.ganchos.ABERTO = {
    umaVez: true,
    fn: async () => {
      respostaSeller = await svc.responderPublico(token, {
        respostas: { p1: { custo: "12,50" } },
        enviar: false,
      });
    },
  };
  const ampliado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 12, campos: camposPadrao(12).slice(0, 1) }],
    userId: 3,
  });
  assert.strictEqual(respostaSeller.produtos[0].respostas.custo, 12.5);
  assert.deepStrictEqual(linha.respostas_json, { 11: { custo: 12.5 } }, "ampliar nao apaga respostas_json");
  assert.deepStrictEqual(ampliado.pedido.respostas, { 11: { custo: 12.5 } });
  assert.deepStrictEqual(ampliado.pedido.rascunhoIds, [11, 12]);
  assert.strictEqual(
    banco.consultas.filter((c) => c.sql.includes("-- PEDIDOS_SELLER_AMPLIAR")).length,
    2,
    "ampliar falhou na versao antiga e refez na nova"
  );

  resetarTudo();
  registrarRascunho(21, { titulo: "Capa" });
  const criado2 = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: [{ rascunhoId: 21, campos: camposPadrao(21) }],
    userId: 3,
  });
  const token2 = criado2.pedido.token;
  const linha2 = banco.pedidos.find((r) => r.id === criado2.pedido.id);
  banco.ganchos.POR_TOKEN = {
    umaVez: true,
    fn: async () => {
      await svc.criarOuAmpliarPedido({
        clienteId: 1,
        clienteSlug: "loja-a",
        entradas: [{ rascunhoId: 22, campos: camposPadrao(22).slice(0, 1) }],
        userId: 3,
      });
    },
  };
  const resposta = await svc.responderPublico(token2, {
    respostas: { p1: { estoque: 7 } },
    enviar: false,
  });
  assert.deepStrictEqual(resposta.produtos[0].respostas, { estoque: 7 });
  assert.deepStrictEqual(linha2.rascunho_ids, [21, 22], "salvar resposta nao apaga a ampliacao concorrente");
  assert.deepStrictEqual(linha2.respostas_json, { 21: { estoque: 7 } });
  console.log("ok — 14 ampliar e salvar concorrentes nao apagam um ao outro");
}

function postergar() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function comTimeout(promise, ms, mensagem) {
  let timer = null;
  const limite = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(mensagem || "timeout")), ms);
  });
  return Promise.race([promise, limite]).finally(() => clearTimeout(timer));
}

async function prepararPedidoRespondido(ids) {
  for (const id of ids) {
    registrarRascunho(id, { titulo: "Produto " + id, versao: 1, dados: { custo: 1 } });
  }
  const criado = await svc.criarOuAmpliarPedido({
    clienteId: 1,
    clienteSlug: "loja-a",
    entradas: ids.map((id) => ({ rascunhoId: id, campos: camposDe(id, ["custo"]) })),
    userId: 3,
  });
  const token = criado.pedido.token;
  const respostas = {};
  ids.forEach((id, i) => {
    respostas["p" + (i + 1)] = { custo: 10 + i };
  });
  await svc.responderPublico(token, { respostas, enviar: true });
  const linha = banco.pedidos.find((r) => r.token === token);
  assert.strictEqual(linha.status, "respondido");
  return { criado, token, linha };
}

async function caso15AplicarAtomicoRollback() {
  resetarTudo();
  const { criado, linha } = await prepararPedidoRespondido([11, 12]);
  const antes11 = clonarDado(rascunhos.get(11));
  const antes12 = clonarDado(rascunhos.get(12));
  banco.erroAoAtualizarRascunho = { id: 12, erro: new Error("falha ao gravar rascunho 12") };
  const err = await capturarErro(() =>
    svc.aplicarPedido({
      id: criado.pedido.id,
      clienteId: 1,
      versoes: { 11: 1, 12: 1 },
      userId: 7,
    })
  );
  assert.strictEqual(err.message, "falha ao gravar rascunho 12");
  assert.deepStrictEqual(rascunhos.get(11), antes11, "1o rascunho nao fica gravado no rollback");
  assert.deepStrictEqual(rascunhos.get(12), antes12, "2o rascunho intacto");
  assert.strictEqual(linha.status, "respondido", "pedido segue respondido");
  assert.strictEqual(linha.aplicado_em, null);
  assert.strictEqual(banco.begins, 1);
  assert.strictEqual(banco.commits, 0);
  assert.strictEqual(banco.rollbacks, 1);
  assert.strictEqual(banco.releases, 1);
  assert.strictEqual(banco.conexoesAbertas, 0);
  assert.ok(
    banco.consultas.some(
      (c) => c.tx && c.sql.includes("-- PEDIDOS_SELLER_LER_APLICAR") && /FOR UPDATE/i.test(c.sql)
    ),
    "leu o pedido com FOR UPDATE dentro da transacao"
  );
  assert.ok(
    chamadasLerRascunho.slice(-2).every((c) => c.transacional && c.bloquear),
    "leu os rascunhos no executor da transacao com FOR UPDATE"
  );
  console.log("ok — 15 aplicar atomico: falha no 2o rascunho desfaz o 1o");
}

async function caso16DoisAplicarSimultaneos() {
  resetarTudo();
  const { criado, linha } = await prepararPedidoRespondido([11]);
  const chegouA = postergar();
  const liberarA = postergar();
  banco.ganchos.TX_APOS_LER_PEDIDO = {
    umaVez: true,
    fn: async () => {
      chegouA.resolve();
      await liberarA.promise;
    },
  };
  const promA = svc.aplicarPedido({
    id: criado.pedido.id,
    clienteId: 1,
    versoes: { 11: 1 },
    userId: 7,
  });
  promA.catch(() => {});
  await comTimeout(chegouA.promise, 500, "aplicar A nao abriu transacao com FOR UPDATE");

  const promB = svc.aplicarPedido({
    id: criado.pedido.id,
    clienteId: 1,
    versoes: { 11: 1 },
    userId: 7,
  });
  promB.catch(() => {});
  await new Promise((r) => setTimeout(r, 25));
  assert.strictEqual(banco.commits, 0, "B esperou o lock de A");
  liberarA.resolve();

  const resA = await promA;
  const errB = await capturarErro(() => promB);
  assert.strictEqual(resA.pedido.status, "aplicado");
  assert.strictEqual(errB.statusCode, 409);
  assert.strictEqual(errB.codigo, "PEDIDO_NAO_RESPONDIDO");
  assert.strictEqual(linha.status, "aplicado");
  assert.strictEqual(chamadasAtualizar.length, 1, "atualizou o rascunho so uma vez");
  assert.strictEqual(banco.commits, 1);
  assert.strictEqual(banco.rollbacks, 1, "B fez rollback ao ver o pedido ja aplicado");
  assert.strictEqual(banco.releases, 2);
  assert.strictEqual(banco.conexoesAbertas, 0);
  console.log("ok — 16 dois aplicar simultaneos: um vence, o outro 409");
}

async function caso17CancelarDuranteAplicar() {
  resetarTudo();
  const { criado, linha } = await prepararPedidoRespondido([11]);
  const chegouA = postergar();
  const liberarA = postergar();
  banco.ganchos.TX_APOS_LER_PEDIDO = {
    umaVez: true,
    fn: async () => {
      chegouA.resolve();
      await liberarA.promise;
    },
  };
  const promA = svc.aplicarPedido({
    id: criado.pedido.id,
    clienteId: 1,
    versoes: { 11: 1 },
    userId: 7,
  });
  promA.catch(() => {});
  await comTimeout(chegouA.promise, 500, "aplicar nao abriu transacao com FOR UPDATE");

  const promC = svc.cancelarPedido({ id: criado.pedido.id, clienteId: 1 });
  promC.catch(() => {});
  let cancelouAntes = false;
  promC.then(
    () => {
      cancelouAntes = true;
    },
    () => {
      cancelouAntes = true;
    }
  );
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(cancelouAntes, false, "cancelar esperou o lock do aplicar");
  liberarA.resolve();

  const resA = await promA;
  const errC = await capturarErro(() => promC);
  assert.strictEqual(resA.pedido.status, "aplicado");
  assert.strictEqual(errC.statusCode, 409);
  assert.strictEqual(errC.codigo, "PEDIDO_FECHADO");
  assert.strictEqual(linha.status, "aplicado", "pedido fica aplicado");
  assert.strictEqual(banco.releases, 1, "so a transacao do aplicar usou o pool");
  assert.strictEqual(banco.conexoesAbertas, 0);
  console.log("ok — 17 cancelar durante aplicar espera o lock e falha com 409");
}

async function caso18ConflitoVersaoRollback() {
  resetarTudo();
  const { criado, linha } = await prepararPedidoRespondido([11, 12]);
  const antes11 = clonarDado(rascunhos.get(11));
  const antes12 = clonarDado(rascunhos.get(12));
  const err = await capturarErro(() =>
    svc.aplicarPedido({
      id: criado.pedido.id,
      clienteId: 1,
      versoes: { 11: 1, 12: 9 },
      userId: 7,
    })
  );
  assert.strictEqual(err.statusCode, 409);
  assert.strictEqual(err.codigo, "CONFLITO_VERSAO");
  assert.deepStrictEqual(err.conflitos, [12]);
  assert.deepStrictEqual(rascunhos.get(11), antes11, "nada gravado no conflito");
  assert.deepStrictEqual(rascunhos.get(12), antes12);
  assert.strictEqual(chamadasAtualizar.length, 0);
  assert.strictEqual(linha.status, "respondido");
  assert.strictEqual(banco.begins, 1);
  assert.strictEqual(banco.commits, 0);
  assert.strictEqual(banco.rollbacks, 1);
  assert.strictEqual(banco.releases, 1);
  assert.strictEqual(banco.conexoesAbertas, 0);
  console.log("ok — 18 conflito de versao faz ROLLBACK e nada e gravado");
}

async function caso19ReleaseSempreChamado() {
  resetarTudo();
  const sucesso = await prepararPedidoRespondido([11]);
  const res = await svc.aplicarPedido({
    id: sucesso.criado.pedido.id,
    clienteId: 1,
    versoes: { 11: 1 },
    userId: 7,
  });
  assert.strictEqual(res.pedido.status, "aplicado");
  assert.strictEqual(banco.releases, 1);
  assert.strictEqual(banco.commits, 1);
  assert.strictEqual(banco.rollbacks, 0);
  assert.strictEqual(banco.conexoesAbertas, 0);

  resetarTudo();
  const falha = await prepararPedidoRespondido([11]);
  banco.erroAoAtualizarRascunho = { id: 11, erro: new Error("boom update") };
  const err = await capturarErro(() =>
    svc.aplicarPedido({
      id: falha.criado.pedido.id,
      clienteId: 1,
      versoes: { 11: 1 },
      userId: 7,
    })
  );
  assert.strictEqual(err.message, "boom update");
  assert.strictEqual(banco.begins, 1);
  assert.strictEqual(banco.rollbacks, 1);
  assert.strictEqual(banco.releases, 1, "release chamado tambem no erro");
  assert.strictEqual(banco.conexoesAbertas, 0);
  console.log("ok — 19 client.release sempre chamado (sucesso e erro)");
}

async function caso20OrdemLocksEUpdatesCrescente() {
  resetarTudo();
  const { criado, linha } = await prepararPedidoRespondido([12, 11]);
  assert.deepStrictEqual(criado.pedido.rascunhoIds, [12, 11], "pedido com rascunhos em ordem decrescente");
  banco.ordemLocks.length = 0;
  banco.ordemUpdates.length = 0;
  const res = await svc.aplicarPedido({
    id: criado.pedido.id,
    clienteId: 1,
    versoes: { 12: 1, 11: 1 },
    userId: 7,
  });
  assert.strictEqual(res.pedido.status, "aplicado");
  assert.deepStrictEqual(
    banco.ordemLocks,
    [11, 12],
    "SELECT ... FOR UPDATE dos rascunhos em ordem crescente de id"
  );
  assert.deepStrictEqual(banco.ordemUpdates, [11, 12], "UPDATEs dos rascunhos em ordem crescente de id");
  assert.deepStrictEqual(
    res.aplicados.map((a) => a.rascunhoId),
    [11, 12],
    "aplicados sai na ordem crescente processada"
  );
  assert.deepStrictEqual(linha.rascunho_ids, [12, 11], "rascunho_ids do pedido nao e reordenado");
  assert.strictEqual(rascunhos.get(12).dados.custo, 10);
  assert.strictEqual(rascunhos.get(11).dados.custo, 11);
  console.log("ok — 20 locks e gravacoes dos rascunhos em ordem crescente de id");
}

(async () => {
  await caso1CriarPedidoNovo();
  await caso2Ampliar();
  await caso3Corrida23505();
  await caso6PublicoSemVazamento();
  await caso7Publico404Generico();
  await casoListarCancelar();
  await caso8Validacao();
  await caso8bRespostasInvalidas();
  await caso9Reenvio();
  await caso10Aplicar();
  await caso10bAplicarIgnorados();
  await caso11RevisaoEMensagem();
  await caso12ConcorrenciaRespostas();
  await caso12bRespostasOcupado();
  await caso13ConcorrenciaAmpliar();
  await caso13bAmpliarOcupado();
  await caso14AmpliarNaoApagaRespostas();
  await caso15AplicarAtomicoRollback();
  await caso16DoisAplicarSimultaneos();
  await caso17CancelarDuranteAplicar();
  await caso18ConflitoVersaoRollback();
  await caso19ReleaseSempreChamado();
  await caso20OrdemLocksEUpdatesCrescente();
  assert.strictEqual(mlChamadas, 0, "nenhum teste tocou mlFetch");
  console.log("TODOS OS TESTES DO SERVICE OK");
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});










