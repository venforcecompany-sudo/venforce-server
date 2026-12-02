"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const html = fs.readFileSync(path.join(__dirname, "configuracoes.html"), "utf8");
const js = fs.readFileSync(path.join(__dirname, "configuracoes.js"), "utf8");
let checks = 0;
const pendingChecks = [];
function check(name, fn) {
  pendingChecks.push(Promise.resolve().then(fn).then(() => {
    checks += 1; console.log(`ok ${checks} - ${name}`);
  }));
}

check("Formulários falham de modo seguro sem JavaScript e liberam controles só no módulo", () => {
  assert.match(html, /<form id="perfil-form"[^>]*method="post"/);
  assert.match(html, /<form id="senha-form"[^>]*method="post"/);
  for (const id of ["perfil-form", "senha-form"]) {
    const form = html.match(new RegExp(`<form id="${id}"[\\s\\S]*?<\\/form>`))[0];
    assert.match(form, /<fieldset[^>]*disabled/);
    assert.match(form, /type="submit"[^>]*disabled/);
  }
  assert.match(html, /<noscript>[\s\S]*?<\/noscript>/);
  assert.doesNotMatch(html, /maxlength=/);
  assert.doesNotMatch(html, /atÃ© 120 caracteres|até 120 caracteres/i);
  assert.match(js, /senhaFieldset\.disabled\s*=\s*false/);
});

check("Módulo preserva contratos e trata erros seguros da API", () => {
  assert.match(js, /vfApi\.get\("\/me\/perfil"\)/);
  assert.match(js, /vfApi\.patch\("\/me\/perfil",\s*\{ body: \{ nome \} \}\)/);
  assert.match(js, /vfApi\.put\("\/me\/senha",\s*\{ body: \{ senhaAtual, novaSenha \} \}\)/);
  assert.doesNotMatch(js, /error\.status\s*===\s*422/);
  assert.match(js, /Array\.from\(nome\)\.length\s*>\s*120/);
});

function makeDom() {
  const elements = new Map();
  const make = (id) => {
    const e = { id, value: "", disabled: true, textContent: "", dataset: {}, focused: false,
      focus() { this.focused = true; } };
    elements.set(id, e); return e;
  };
  const forms = {};
  for (const name of ["perfil", "senha"]) {
    forms[name] = make(`${name}-form`);
    forms[name].listeners = {};
    forms[name].fieldset = { disabled: true };
    forms[name].querySelector = (selector) => selector === "fieldset" ? forms[name].fieldset : make(`${name}-submit`);
    forms[name].addEventListener = (event, handler) => { forms[name].listeners[event] = handler; };
    forms[name].reset = () => {};
  }
  ["perfil-nome", "perfil-email", "perfil-status", "senha-status", "senha-atual", "senha-nova", "senha-confirmacao"].forEach(make);
  forms.perfil.querySelector = (selector) => selector === "fieldset" ? forms.perfil.fieldset : elements.get("perfil-submit");
  forms.senha.querySelector = (selector) => selector === "fieldset" ? forms.senha.fieldset : elements.get("senha-submit");
  make("perfil-submit"); make("senha-submit");
  const document = { getElementById: (id) => elements.get(id) || null };
  return { document, elements, forms };
}

async function loadUi({ get = async () => ({ ok: true, perfil: { nome: "Ana", email: "ana@example.test" } }), patch = async () => ({ ok: true, perfil: { nome: "Ana", email: "ana@example.test" } }), put = async () => ({ ok: true }) } = {}) {
  const dom = makeDom(); const calls = { get: 0, patch: [], put: [] };
  const vfApi = {
    get: async (...args) => { calls.get++; return get(...args); },
    patch: async (...args) => { calls.patch.push(args); return patch(...args); },
    put: async (...args) => { calls.put.push(args); return put(...args); },
  };
  const source = js.replace(/^import\s+\{\s*vfApi\s*\}\s+from\s+["']\.\/vf-api\.js["'];?\s*/m, "");
  vm.runInNewContext(source, { document: dom.document, vfApi, localStorage: { getItem: () => null, setItem() {} }, TextEncoder, Array, JSON });
  await new Promise((resolve) => setImmediate(resolve));
  return { ...dom, calls };
}

check("Perfil valida 120 pontos de código e bloqueia edição enquanto salva", async () => {
  let resolvePatch;
  const ui = await loadUi({ patch: () => new Promise((resolve) => { resolvePatch = resolve; }) });
  const name = ui.elements.get("perfil-nome"); const submit = ui.elements.get("perfil-submit");
  name.value = "😀".repeat(121);
  let prevented = false;
  await ui.forms.perfil.listeners.submit({ preventDefault() { prevented = true; } });
  assert(prevented); assert.strictEqual(ui.calls.patch.length, 0);
  assert.match(ui.elements.get("perfil-status").textContent, /120/);
  assert(name.focused);
  name.value = "Nome válido";
  const pending = ui.forms.perfil.listeners.submit({ preventDefault() {} });
  assert.strictEqual(submit.disabled, true);
  assert.strictEqual(ui.forms.perfil.fieldset.disabled, true);
  resolvePatch({ ok: true, perfil: { nome: "Nome válido", email: "ana@example.test" } });
  await pending;
  assert.strictEqual(submit.disabled, false);
  assert.strictEqual(ui.forms.perfil.fieldset.disabled, false);
});

check("422 de perfil e senha exibem a mensagem segura fornecida pela API", async () => {
  const ui = await loadUi({
    patch: async () => { throw Object.assign(new Error("Informe um nome válido (até 120 caracteres)."), { status: 422, code: "HTTP_422" }); },
    put: async () => { throw Object.assign(new Error("A nova senha deve ser diferente da senha atual."), { status: 422, code: "HTTP_422" }); },
  });
  ui.elements.get("perfil-nome").value = "Nome válido";
  await ui.forms.perfil.listeners.submit({ preventDefault() {} });
  assert.strictEqual(ui.elements.get("perfil-status").textContent, "Informe um nome válido (até 120 caracteres).");
  Object.assign(ui.elements.get("senha-atual"), { value: "senha atual" });
  Object.assign(ui.elements.get("senha-nova"), { value: "Senha Nova 123" });
  Object.assign(ui.elements.get("senha-confirmacao"), { value: "Senha Nova 123" });
  await ui.forms.senha.listeners.submit({ preventDefault() {} });
  assert.strictEqual(ui.elements.get("senha-status").textContent, "A nova senha deve ser diferente da senha atual.");
});

check("Carregamento habilita formulários apenas depois de instalar os handlers", () => {
  const perfil = js.indexOf('perfilForm.addEventListener("submit"');
  const senha = js.indexOf('senhaForm.addEventListener("submit"');
  assert(perfil >= 0 && senha > perfil);
  assert.match(js, /async function carregarPerfil[\s\S]*?nomeInput\.disabled\s*=\s*false[\s\S]*?perfilFieldset\.disabled\s*=\s*false/);
  assert.match(js, /senhaForm\.addEventListener\("submit"[\s\S]*?\}\);\s*\n\s*\/\/ Mantém[\s\S]*?senhaFieldset\.disabled\s*=\s*false/);
});

Promise.all(pendingChecks).then(() => {
  console.log(`\n${checks} verificações da página Minha conta`);
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
