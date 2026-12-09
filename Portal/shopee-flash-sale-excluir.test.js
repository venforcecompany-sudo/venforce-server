"use strict";

// RED offline da lixeira na linha de ofertas relâmpago Shopee.
//
// Contrato alvo (UI implementada pelo Claude):
//   • a linha de oferta futura (type 1) com status 1/2 tem um botão
//     [data-acao="excluir"] com aria-label "Excluir oferta", logo após o Duplicar;
//   • ofertas de outro tipo/status não mostram a lixeira;
//   • cancelar a confirmação ou digitar outro flash_sale_id não chama POST;
//   • confirmado envia POST /contas/<conta>/ofertas/<id da própria linha>/excluir
//     com { confirmar: true }, recarrega a lista e não abre o detalhe.
//
// Sem rede e sem navegador: VM com DOM mínimo + fetch espião em memória.
// Rodar: node --test Portal/shopee-flash-sale-excluir.test.js

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const DIR = __dirname;
const FONTE_RECORRENCIA = fs.readFileSync(path.join(DIR, "shopee-flash-sale-recorrencia.js"), "utf8");
const FONTE_UI = fs.readFileSync(path.join(DIR, "shopee-flash-sale.js"), "utf8");

const CONTA = 48;
const LISTA_PATH = "/shopee/live/flash-sale/contas/" + CONTA + "/ofertas";

// ---------- DOM mínimo (só o que a tela de ofertas usa) ----------

class FakeNode {
  constructor(doc, nodeType) {
    this.ownerDocument = doc;
    this.nodeType = nodeType;
    this.childNodes = [];
    this.parentNode = null;
  }

  get textContent() {
    return this.childNodes.map(function (n) { return n.textContent; }).join("");
  }

  set textContent(valor) {
    this.childNodes.slice().forEach(function (n) { n.parentNode = null; });
    this.childNodes = [];
    const texto = String(valor == null ? "" : valor);
    if (texto !== "") {
      const t = new FakeText(this.ownerDocument, texto);
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }

  get children() {
    return this.childNodes.filter(function (n) { return n.nodeType === 1; });
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  get nextElementSibling() {
    if (!this.parentNode) return null;
    const irmaos = this.parentNode.childNodes;
    let i = irmaos.indexOf(this) + 1;
    for (; i < irmaos.length; i++) if (irmaos[i].nodeType === 1) return irmaos[i];
    return null;
  }

  appendChild(node) {
    if (node == null) return node;
    if (node.nodeType === 11) {
      node.childNodes.slice().forEach((filho) => this.appendChild(filho));
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }

  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i >= 0) {
      this.childNodes.splice(i, 1);
      node.parentNode = null;
    }
    return node;
  }
}

class FakeText extends FakeNode {
  constructor(doc, texto) {
    super(doc, 3);
    this.data = String(texto);
  }

  get textContent() { return this.data; }
  set textContent(valor) { this.data = String(valor == null ? "" : valor); }
}

class FakeFragment extends FakeNode {
  constructor(doc) { super(doc, 11); }
}

class FakeElement extends FakeNode {
  constructor(doc, tag) {
    super(doc, 1);
    this.tagName = String(tag || "div").toUpperCase();
    this.attributes = Object.create(null);
    this.listeners = Object.create(null);
    this.classes = new Set();
    this._id = "";
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.checked = false;
    this.indeterminate = false;
    this.title = "";
    this.type = "";
    this.colSpan = 0;
    this.min = "";
    this.step = "";
    this.offsetWidth = 0;
    this.classList = {
      add: (...nomes) => nomes.forEach((n) => { if (n) this.classes.add(String(n)); }),
      remove: (...nomes) => nomes.forEach((n) => this.classes.delete(String(n))),
      contains: (nome) => this.classes.has(String(nome)),
      toggle: (nome, forcar) => {
        const n = String(nome);
        const ligar = forcar === undefined ? !this.classes.has(n) : Boolean(forcar);
        if (ligar) this.classes.add(n); else this.classes.delete(n);
        return ligar;
      },
    };
  }

  get id() { return this._id; }

  set id(valor) {
    const novo = String(valor == null ? "" : valor);
    if (this._id && this.ownerDocument._byId.get(this._id) === this) this.ownerDocument._byId.delete(this._id);
    this._id = novo;
    if (novo) this.ownerDocument._byId.set(novo, this);
  }

  get className() { return Array.from(this.classes).join(" "); }

  set className(valor) {
    this.classes = new Set(String(valor || "").split(/\s+/).filter(Boolean));
  }

  setAttribute(nome, valor) {
    if (nome === "class") { this.className = valor; return; }
    this.attributes[nome] = String(valor);
  }

  getAttribute(nome) {
    if (nome === "class") return this.className;
    return Object.prototype.hasOwnProperty.call(this.attributes, nome) ? this.attributes[nome] : null;
  }

  addEventListener(tipo, fn) {
    (this.listeners[tipo] = this.listeners[tipo] || []).push(fn);
  }

  removeEventListener(tipo, fn) {
    const lista = this.listeners[tipo] || [];
    const i = lista.indexOf(fn);
    if (i >= 0) lista.splice(i, 1);
  }

  click() {
    const evento = {
      type: "click",
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
    };
    (this.listeners.click || []).slice().forEach((fn) => fn.call(this, evento));
  }

  focus() { this.ownerDocument.activeElement = this; }

  scrollIntoView() {}

  querySelector(seletor) { return this.querySelectorAll(seletor)[0] || null; }

  querySelectorAll(seletor) { return this.ownerDocument._selecionar(this, seletor); }
}

function casaComposto(el, composto) {
  if (!el || el.nodeType !== 1) return false;
  let resto = composto;
  const attrs = [];
  resto = resto.replace(/\[([^\]]+)\]/g, function (_m, corpo) {
    attrs.push(corpo);
    return "";
  });
  const id = /#([\w-]+)/.exec(resto);
  if (id && el.id !== id[1]) return false;
  const classes = Array.from(resto.matchAll(/\.([\w-]+)/g)).map((m) => m[1]);
  for (const cls of classes) if (!el.classList.contains(cls)) return false;
  const tag = /^[a-zA-Z][\w-]*/.exec(resto);
  if (tag && el.tagName !== tag[0].toUpperCase()) return false;
  for (const attr of attrs) {
    const m = /^([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/.exec(attr.trim());
    if (!m) return false;
    const valor = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
    if (valor === undefined) {
      if (el.getAttribute(m[1]) == null) return false;
    } else if (el.getAttribute(m[1]) !== valor) return false;
  }
  return true;
}

function casaSeletor(el, tokens) {
  let i = tokens.length - 1;
  if (!casaComposto(el, tokens[i])) return false;
  let atual = el.parentNode;
  i--;
  while (i >= 0) {
    let achou = false;
    while (atual) {
      if (atual.nodeType === 1 && casaComposto(atual, tokens[i])) { achou = true; break; }
      atual = atual.parentNode;
    }
    if (!achou) return false;
    atual = atual.parentNode;
    i--;
  }
  return true;
}

class FakeDocument extends FakeNode {
  constructor() {
    super(null, 9);
    this.ownerDocument = this;
    this._byId = new Map();
    this._listeners = Object.create(null);
    this.activeElement = null;
  }

  createElement(tag) { return new FakeElement(this, tag); }
  createTextNode(texto) { return new FakeText(this, texto); }
  createDocumentFragment() { return new FakeFragment(this); }

  getElementById(id) {
    // O painel de recorrência é irrelevante para este contrato; mantê-lo fora
    // do DOM mínimo evita renderizar a tela inteira no teste.
    if (String(id) === "painelRecorrencia") return null;
    const existente = this._byId.get(String(id));
    if (existente) return existente;
    const el = this.createElement("div");
    el.id = String(id);
    return el;
  }

  addEventListener(tipo, fn) {
    (this._listeners[tipo] = this._listeners[tipo] || []).push(fn);
  }

  contains(node) {
    while (node) {
      if (node === this) return true;
      node = node.parentNode;
    }
    return false;
  }

  querySelector(seletor) { return this.querySelectorAll(seletor)[0] || null; }

  querySelectorAll(seletor) { return this._selecionar(this, seletor); }

  _selecionar(raiz, seletor) {
    const grupos = String(seletor).split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.split(/\s+/));
    const achados = [];
    const visitar = (node) => {
      node.childNodes.forEach(function (filho) {
        if (filho.nodeType !== 1) return;
        if (grupos.some((tokens) => casaSeletor(filho, tokens))) achados.push(filho);
        visitar(filho);
      });
    };
    visitar(raiz);
    return achados;
  }
}

// ---------- Dados e API espiã ----------

function inicioDia(off, h, m) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + off);
  d.setHours(h || 0, m || 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

function ofertasDeTeste() {
  return [
    { flash_sale_id: 900, timeslot_id: 11, status: 1, start_time: inicioDia(1), end_time: inicioDia(1, 23, 59), type: 1, enabled_item_count: 2, item_count: 2, remindme_count: 0, click_count: 0 },
    { flash_sale_id: 901, timeslot_id: 12, status: 2, start_time: inicioDia(2), end_time: inicioDia(2, 23, 59), type: 1, enabled_item_count: 1, item_count: 1, remindme_count: 0, click_count: 0 },
    { flash_sale_id: 902, timeslot_id: 13, status: 3, start_time: inicioDia(3), end_time: inicioDia(3, 23, 59), type: 1, enabled_item_count: 1, item_count: 1, remindme_count: 0, click_count: 0 },
    { flash_sale_id: 903, timeslot_id: 14, status: 0, start_time: inicioDia(4), end_time: inicioDia(4, 23, 59), type: 1, enabled_item_count: 1, item_count: 1, remindme_count: 0, click_count: 0 },
    { flash_sale_id: 904, timeslot_id: 15, status: 1, start_time: inicioDia(-1), end_time: inicioDia(1, 23, 59), type: 2, enabled_item_count: 1, item_count: 1, remindme_count: 0, click_count: 0 },
    { flash_sale_id: 905, timeslot_id: 16, status: 2, start_time: inicioDia(-5), end_time: inicioDia(-5, 23, 59), type: 3, enabled_item_count: 1, item_count: 1, remindme_count: 0, click_count: 0 },
  ];
}

function criarApi() {
  const chamadas = [];
  const excluidas = new Set();

  function responder(chamada) {
    const u = new URL(chamada.url);
    const p = chamada.pathname;

    if (p === "/shopee/live/contas") {
      return { ok: true, contas: [{ clienteContaId: CONTA, cliente: "Loja Teste", conta: "Shopee", grant: { status: "active", shopId: 4801 } }] };
    }

    if (p === LISTA_PATH && chamada.method === "GET") {
      const tipo = Number(u.searchParams.get("type") || 0);
      const lista = ofertasDeTeste()
        .filter((of) => !excluidas.has(Number(of.flash_sale_id)))
        .filter((of) => !tipo || Number(of.type) === tipo);
      return { ok: true, dados: { flash_sale_list: lista, total_count: lista.length } };
    }

    const mExcluir = /^\/shopee\/live\/flash-sale\/contas\/48\/ofertas\/(\d+)\/excluir$/.exec(p);
    if (mExcluir && chamada.method === "POST") {
      excluidas.add(Number(mExcluir[1]));
      return { ok: true, shopeeRequestId: "req-excluir-" + mExcluir[1] };
    }

    const mDetalhe = /^\/shopee\/live\/flash-sale\/contas\/48\/ofertas\/(\d+)$/.exec(p);
    if (mDetalhe && chamada.method === "GET") {
      const of = ofertasDeTeste().filter((x) => Number(x.flash_sale_id) === Number(mDetalhe[1]))[0] || {};
      return { ok: true, dados: of };
    }

    if (p === "/shopee/live/flash-sale/contas/48/horarios") return { ok: true, dados: [] };
    if (p === "/shopee/live/flash-sale/contas/48/criterios") return { ok: true, dados: { criteria: [], pair_ids: [] } };
    if (p === "/shopee/live/flash-sale/contas/48/recorrencia") return { ok: true, recorrencia: null };
    if (p === "/shopee/live/flash-sale/contas/48/recorrencia/historico") {
      return { ok: true, total: 0, offset: 0, limit: 20, execucoes: [] };
    }
    return { ok: true };
  }

  async function fetchEspiao(url, opts) {
    const opcoes = opts || {};
    const chamada = {
      url: String(url),
      pathname: new URL(String(url)).pathname,
      search: new URL(String(url)).search,
      method: String(opcoes.method || "GET").toUpperCase(),
      body: opcoes.body != null ? JSON.parse(opcoes.body) : null,
    };
    chamadas.push(chamada);
    const corpo = responder(chamada);
    return {
      status: 200,
      ok: true,
      async json() { return corpo; },
    };
  }

  return {
    chamadas,
    fetch: fetchEspiao,
    exclusoes: () => chamadas.filter((c) => c.method === "POST" && c.pathname.endsWith("/excluir")),
    recargasDeLista: () => chamadas.filter((c) => c.method === "GET" && c.pathname === LISTA_PATH && !c.search.includes("startTime")),
    detalhes: () => chamadas.filter((c) => c.method === "GET" && /^\/shopee\/live\/flash-sale\/contas\/48\/ofertas\/\d+$/.test(c.pathname)),
  };
}

// ---------- Ambiente ----------

function pausa(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function esperar(condicao, mensagem, timeout) {
  const limite = Date.now() + (timeout || 2000);
  while (Date.now() < limite) {
    if (condicao()) return;
    await pausa(5);
  }
  assert.fail("timeout: " + mensagem);
}

function corpoDeOfertas(doc) {
  return doc.getElementById("corpoOfertas");
}

function linha(doc, id) {
  return corpoDeOfertas(doc).querySelector('tr[data-fs="' + id + '"]');
}

function exigirLinha(doc, id) {
  const tr = linha(doc, id);
  assert.ok(tr, "linha da oferta " + id + " não renderizou");
  return tr;
}

function exigirLixeira(doc, id) {
  const tr = exigirLinha(doc, id);
  const lixo = tr.querySelector('[data-acao="excluir"]');
  assert.ok(lixo, "linha " + id + ": lixeira [data-acao=\"excluir\"] ausente");
  return lixo;
}

async function montarAmbiente() {
  const doc = new FakeDocument();
  const api = criarApi();
  const controle = { confirmar: true, digitado: null, confirmacoes: [], prompts: [] };
  const sandbox = {
    document: doc,
    localStorage: { getItem: () => "token-de-teste" },
    fetch: api.fetch,
    setTimeout,
    clearTimeout,
    console,
    location: { replace() {} },
    VF: {
      context: {
        getState: () => "READY",
        getContext: () => ({ clienteContaId: CONTA }),
        getAccountMeta: () => ({ marketplace: "shopee" }),
      },
    },
    confirm(texto) {
      controle.confirmacoes.push(String(texto));
      return controle.confirmar;
    },
    prompt(texto) {
      controle.prompts.push(String(texto));
      return controle.digitado;
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(FONTE_RECORRENCIA, sandbox, { filename: "shopee-flash-sale-recorrencia.js" });
  vm.runInContext(FONTE_UI, sandbox, { filename: "shopee-flash-sale.js" });

  await esperar(function () {
    const corpo = corpoDeOfertas(doc);
    return corpo && corpo.querySelector("tr[data-fs]");
  }, "lista de ofertas não renderizou (a VM precisa das linhas antes do clique)");

  return { doc, api, controle };
}

// ---------- Testes ----------

test("linha futura (type 1) com status 1/2 mostra a lixeira 'Excluir oferta' logo após Duplicar", async () => {
  const { doc } = await montarAmbiente();

  for (const id of [900, 901]) {
    const tr = exigirLinha(doc, id);
    const duplicar = tr.querySelector('[data-acao="duplicar"]');
    const lixo = exigirLixeira(doc, id);

    assert.ok(duplicar, "linha " + id + ": botão Duplicar ausente");
    assert.equal(lixo.tagName, "BUTTON", "linha " + id + ": lixeira deve ser um <button>");
    assert.equal(lixo.getAttribute("aria-label"), "Excluir oferta", "linha " + id + ": nome acessível da lixeira");
    assert.equal(lixo.hidden, false, "linha " + id + ": lixeira não pode estar oculta");
    assert.equal(lixo.disabled, false, "linha " + id + ": lixeira não pode estar desabilitada");
    assert.equal(duplicar.parentNode, lixo.parentNode, "linha " + id + ": lixeira fora do grupo de ações da linha");
    assert.equal(duplicar.nextElementSibling, lixo, "linha " + id + ": lixeira deve vir imediatamente após Duplicar");
  }

  for (const id of [902, 903, 904, 905]) {
    const tr = exigirLinha(doc, id);
    const lixo = tr.querySelector('[data-acao="excluir"]');
    assert.ok(!lixo || lixo.hidden === true, "linha " + id + ": lixeira não deveria aparecer (type/status fora de 1/1 ou 1/2)");
  }
});

test("cancelar a confirmação não chama POST de exclusão nem recarrega a lista", async () => {
  const { doc, api, controle } = await montarAmbiente();
  const lixo = exigirLixeira(doc, 900);

  controle.confirmar = false;
  const postsAntes = api.exclusoes().length;
  const listasAntes = api.recargasDeLista().length;
  lixo.click();
  await pausa(30);

  assert.equal(api.exclusoes().length, postsAntes, "POST de exclusão saiu mesmo com a confirmação cancelada");
  assert.equal(api.recargasDeLista().length, listasAntes, "lista recarregou mesmo com a confirmação cancelada");
  assert.equal(controle.confirmacoes.length, 1, "deve pedir confirmação antes de excluir");
  assert.match(controle.confirmacoes[0], /900/, "confirmação deve identificar a oferta da própria linha");
  assert.equal(controle.prompts.length, 0, "não deve pedir o ID quando a confirmação foi cancelada");
});

test("ID digitado diferente do flash_sale_id da linha não chama POST", async () => {
  const { doc, api, controle } = await montarAmbiente();
  const lixo = exigirLixeira(doc, 900);

  controle.confirmar = true;
  controle.digitado = "111";
  const postsAntes = api.exclusoes().length;
  const listasAntes = api.recargasDeLista().length;
  lixo.click();
  await esperar(() => controle.prompts.length === 1, "prompt de confirmação do ID não abriu");
  await pausa(30);

  assert.equal(api.exclusoes().length, postsAntes, "POST de exclusão saiu com o ID errado");
  assert.equal(api.recargasDeLista().length, listasAntes, "lista recarregou mesmo com o ID errado");
  assert.match(controle.prompts[0], /900/, "o prompt deve pedir o flash_sale_id da própria linha");
});

test("confirmado envia POST para a oferta da própria linha com confirmar:true, recarrega a lista e não abre o detalhe", async () => {
  const { doc, api, controle } = await montarAmbiente();
  const lixo = exigirLixeira(doc, 901);

  controle.confirmar = true;
  controle.digitado = "901";
  const postsAntes = api.exclusoes().length;
  const listasAntes = api.recargasDeLista().length;
  const detalhesAntes = api.detalhes().length;

  lixo.click();

  await esperar(() => api.exclusoes().length > postsAntes, "POST de exclusão não saiu após confirmar o ID");
  const post = api.exclusoes()[api.exclusoes().length - 1];
  assert.equal(post.method, "POST");
  assert.equal(post.pathname, "/shopee/live/flash-sale/contas/" + CONTA + "/ofertas/901/excluir", "POST deve ir para a oferta da própria linha e para a conta do contexto");
  assert.deepEqual(post.body, { confirmar: true }, "corpo do POST deve confirmar a exclusão");
  assert.equal(api.exclusoes().length, postsAntes + 1, "deve sair exatamente um POST");
  assert.equal(api.exclusoes().some((c) => c.pathname.indexOf("/ofertas/900/") >= 0), false, "não pode excluir outra oferta da lista");

  await esperar(() => api.recargasDeLista().length > listasAntes, "lista não recarregou após a exclusão");
  assert.equal(api.detalhes().length, detalhesAntes, "abriu o detalhe da oferta em vez de só recarregar a lista");
  assert.equal(doc.getElementById("cardDetalhe").hidden, true, "drawer de detalhe abriu após a exclusão");
  await esperar(() => !linha(doc, 901), "linha excluída continuou na lista após a recarga");
  assert.match(controle.confirmacoes[0], /901/, "confirmação deve identificar a oferta da própria linha");
  assert.match(controle.prompts[0], /901/, "o prompt deve pedir o flash_sale_id da própria linha");
});
