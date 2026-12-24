/* pedido-seller.js — VenForce: tela pública do seller (sem login, sem shell) */
(function () {
  "use strict";

  var API_BASE = "https://venforce-server.onrender.com";
  var MSG_LINK_INVALIDO = "Link inválido ou expirado.";
  var MSG_MUITAS_TENTATIVAS = "Muitas tentativas. Tente de novo em alguns minutos.";
  var MSG_CONFIRMACAO = "Respostas enviadas. Obrigado! A equipe vai conferir e seguir com os anúncios.";
  var MSG_EMBALAGEM = "Caixa em que o produto é enviado";
  var MSG_REDE = "Não foi possível conectar. Verifique sua internet e tente de novo.";
  var GRUPO_EMBALAGEM = {
    "atributo:SELLER_PACKAGE_LENGTH": true,
    "atributo:SELLER_PACKAGE_WIDTH": true,
    "atributo:SELLER_PACKAGE_HEIGHT": true,
    "atributo:SELLER_PACKAGE_WEIGHT": true
  };

  var state = {
    token: "",
    pedido: null,
    nos: {},
    ordemNos: [],
    lendo: false,
    enviando: false,
    retryAviso: null,
    datalists: null,
    datalistBox: null
  };

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === "text") { node.textContent = String(v); return; }
        if (k === "className") { node.className = String(v); return; }
        if (v === true) { node.setAttribute(k, ""); return; }
        node.setAttribute(k, String(v));
      });
    }
    if (children !== null && children !== undefined) {
      var lista = Array.isArray(children) ? children : [children];
      lista.forEach(function (c) {
        if (c === null || c === undefined || c === false) return;
        if (typeof c === "string" || typeof c === "number") node.appendChild(document.createTextNode(String(c)));
        else node.appendChild(c);
      });
    }
    return node;
  }

  function limpar(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function rootEl() { return document.getElementById("ps-root"); }

  function substitutoRaiz(node) {
    var root = rootEl();
    if (!root) return;
    limpar(root);
    root.appendChild(node);
  }

  function slugId(s) {
    var out = String(s == null ? "" : s).replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    return out || "x";
  }

  function chaveDoNo(chave, campo) {
    return String(chave) + "\u0000" + String(campo);
  }

  function acharNo(chave, campo) {
    return state.nos[chaveDoNo(chave, campo)] || null;
  }

  function urlGet() {
    return API_BASE + "/public/pedidos-seller/" + encodeURIComponent(state.token);
  }

  function urlResponder() {
    return urlGet() + "/responder";
  }

  function dataBR(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" });
    } catch (_) {
      return d.toLocaleDateString("pt-BR");
    }
  }

  function gtinValido(codigo) {
    if (!/^\d+$/.test(codigo)) return false;
    if ([8, 12, 13, 14].indexOf(codigo.length) < 0) return false;
    var soma = 0;
    var peso = 3;
    for (var i = codigo.length - 2; i >= 0; i--) {
      soma += Number(codigo.charAt(i)) * peso;
      peso = peso === 3 ? 1 : 3;
    }
    var dv = (10 - (soma % 10)) % 10;
    return dv === Number(codigo.charAt(codigo.length - 1));
  }

  function validarGtinTexto(raw) {
    if (!raw) return { vazio: true };
    if (!/^\d+$/.test(raw)) return { erro: "Digite apenas números, sem espaços ou traços." };
    if ([8, 12, 13, 14].indexOf(raw.length) < 0) return { erro: "O código de barras deve ter 8, 12, 13 ou 14 números." };
    if (!gtinValido(raw)) return { erro: "Código de barras inválido. Confira os números." };
    return { codigo: raw };
  }

  var TIPOS_FICHA = { lista: true, texto: true, numero: true, numero_unidade: true, booleano: true, multi: true };
  var RE_CONTROLE = /[\u0000-\u001F\u007F-\u009F]/;
  var MSG_CONTROLE = "Use apenas texto normal, sem caracteres de controle.";
  var LIMITE_NUMERO = 999999999;

  function maxDoCampo(campo) {
    var m = campo && campo.max !== null && campo.max !== undefined ? Number(campo.max) : NaN;
    if (isFinite(m) && m > 0) return Math.floor(m);
    return 255;
  }

  function opcoesDaLista(campo, listas) {
    var out = [];
    if (!campo || campo.lista === null || campo.lista === undefined) return out;
    var bruto = listas && typeof listas === "object" ? listas[String(campo.lista)] : null;
    if (!Array.isArray(bruto)) return out;
    bruto.forEach(function (o) {
      if (!o || typeof o !== "object" || o.id === null || o.id === undefined) return;
      out.push({ id: String(o.id), nome: o.nome === null || o.nome === undefined ? String(o.id) : String(o.nome) });
    });
    return out;
  }

  function unidadesDoCampo(campo) {
    var out = [];
    var bruto = campo && Array.isArray(campo.unidades) ? campo.unidades : [];
    bruto.forEach(function (u) {
      if (!u || typeof u !== "object" || u.id === null || u.id === undefined) return;
      out.push({ id: String(u.id), nome: u.nome === null || u.nome === undefined ? String(u.id) : String(u.nome) });
    });
    return out;
  }

  function acharUnidade(unidades, id) {
    for (var i = 0; i < unidades.length; i++) if (String(unidades[i].id) === String(id)) return unidades[i];
    return null;
  }

  function unidadePadraoDe(campo, unidades) {
    if (campo && campo.unidadePadrao !== null && campo.unidadePadrao !== undefined) {
      var u = acharUnidade(unidades, campo.unidadePadrao);
      if (u) return u.id;
    }
    return unidades.length ? unidades[0].id : "";
  }

  function formatarNumeroFicha(n) {
    return String(Number(n)).replace(".", ",");
  }

  function numeroDeResposta(resposta) {
    var n;
    if (typeof resposta === "number") {
      n = resposta;
    } else if (typeof resposta === "string") {
      var s = resposta.trim();
      if (!s || !/^-?\d+(?:[.,]\d+)?$/.test(s)) return null;
      n = Number(s.replace(",", "."));
    } else {
      return null;
    }
    if (!isFinite(n) || Math.abs(n) > LIMITE_NUMERO) return null;
    var arred = Math.round(n * 10000) / 10000;
    return arred === 0 ? 0 : arred;
  }

  function lerNumeroTexto(raw) {
    var s = String(raw === null || raw === undefined ? "" : raw).trim();
    if (!s) return { vazio: true };
    if (!/^-?\d+(?:[.,]\d+)?$/.test(s)) return { erro: "Digite um número válido, com vírgula ou ponto. Ex.: 12,5 ou -3." };
    var n = Number(s.replace(",", "."));
    if (!isFinite(n)) return { erro: "Digite um número válido, com vírgula ou ponto. Ex.: 12,5 ou -3." };
    if (Math.abs(n) > LIMITE_NUMERO) return { erro: "O número deve estar entre -999.999.999 e 999.999.999." };
    var arred = Math.round(n * 10000) / 10000;
    return { valor: arred === 0 ? 0 : arred };
  }

  function acharOpcaoPorId(opcoes, id) {
    for (var i = 0; i < opcoes.length; i++) if (String(opcoes[i].id) === String(id)) return opcoes[i];
    return null;
  }

  function acharOpcaoPorNome(opcoes, nome) {
    var alvo = String(nome).trim().toLowerCase();
    for (var i = 0; i < opcoes.length; i++) {
      if (String(opcoes[i].nome).trim().toLowerCase() === alvo) return opcoes[i];
    }
    return null;
  }

  function normalizarItemLista(item, opcoes, livre) {
    if (item === null || item === undefined) return null;
    if (typeof item === "string") {
      var s = item.trim();
      if (!s) return null;
      var opS = acharOpcaoPorNome(opcoes, s);
      if (opS) return { valorId: opS.id, nome: opS.nome };
      return livre ? { nome: s } : null;
    }
    if (typeof item !== "object" || Array.isArray(item)) return null;
    var temId = item.valorId !== null && item.valorId !== undefined && String(item.valorId) !== "";
    if (temId) {
      var op = acharOpcaoPorId(opcoes, item.valorId);
      if (!op) return null;
      return { valorId: op.id, nome: op.nome };
    }
    if (item.nome !== null && item.nome !== undefined) {
      var nome = String(item.nome).trim();
      if (!nome) return null;
      var opN = acharOpcaoPorNome(opcoes, nome);
      if (opN) return { valorId: opN.id, nome: opN.nome };
      return livre ? { nome: nome } : null;
    }
    return null;
  }

  function mesmoItemLista(a, b) {
    if (a.valorId !== undefined && b.valorId !== undefined) return String(a.valorId) === String(b.valorId);
    if (a.valorId !== undefined || b.valorId !== undefined) return false;
    return String(a.nome).trim().toLowerCase() === String(b.nome).trim().toLowerCase();
  }

  function adicionarItemUnico(lista, item) {
    for (var i = 0; i < lista.length; i++) if (mesmoItemLista(lista[i], item)) return false;
    lista.push(item);
    return true;
  }

  function objetoOrdenado(v) {
    if (Array.isArray(v)) return v.map(objetoOrdenado);
    if (v && typeof v === "object") {
      var out = {};
      Object.keys(v).sort().forEach(function (k) { out[k] = objetoOrdenado(v[k]); });
      return out;
    }
    return v;
  }

  function canonicoDoValor(valor) {
    if (valor === undefined || valor === null) return "";
    if (Array.isArray(valor)) {
      var itens = valor.map(function (v) { return JSON.stringify(objetoOrdenado(v)); });
      itens.sort();
      return "[" + itens.join(",") + "]";
    }
    return JSON.stringify(objetoOrdenado(valor));
  }

  function validarTextoCurto(s, max, msgMax) {
    if (RE_CONTROLE.test(s)) return { erro: MSG_CONTROLE };
    if (max && s.length > max) return { erro: msgMax || ("Use no máximo " + max + " caracteres.") };
    return null;
  }

  function lerCampo(node) {
    var tipo = node.tipo;
    if (tipo === "gtin") {
      if (node.checkbox && node.checkbox.checked) return { valor: { semCodigo: true } };
      var raw = String(node.input.value == null ? "" : node.input.value).trim();
      var g = validarGtinTexto(raw);
      if (g.erro) return { erro: g.erro };
      if (g.vazio) return { vazio: true };
      return { valor: { codigo: g.codigo } };
    }
    if (tipo === "inteiro") {
      var si = String(node.input.value == null ? "" : node.input.value).trim();
      if (!si) return { vazio: true };
      if (!/^\d+$/.test(si)) return { erro: "Digite um número inteiro, sem vírgula. Ex.: 10." };
      var ni = Number(si);
      if (!isFinite(ni) || ni < 0 || ni > 99999) return { erro: "O estoque deve estar entre 0 e 99.999." };
      return { valor: ni };
    }
    if (tipo === "moeda" || tipo === "cm" || tipo === "kg") {
      var sm = String(node.input.value == null ? "" : node.input.value).trim();
      if (!sm) return { vazio: true };
      if (!/^\d+(?:[.,]\d+)?$/.test(sm)) return { erro: "Digite só números. Ex.: " + (tipo === "kg" ? "0,35" : tipo === "cm" ? "20" : "12,50") + "." };
      var vm = Number(sm.replace(",", "."));
      if (!isFinite(vm) || !(vm > 0)) return { erro: "Informe um valor maior que zero." };
      if (tipo === "moeda") {
        if (vm > 1000000) return { erro: "O valor máximo é R$ 1.000.000,00." };
        return { valor: Math.round(vm * 100) / 100 };
      }
      if (tipo === "cm") {
        if (vm > 300) return { erro: "A medida máxima é 300 cm." };
        return { valor: Math.round(vm * 100) / 100 };
      }
      if (vm > 150) return { erro: "O peso máximo é 150 kg." };
      return { valor: Math.round(vm * 1000) / 1000 };
    }
    if (tipo === "texto") {
      var st = String(node.input.value == null ? "" : node.input.value).trim();
      if (!st) return { vazio: true };
      var vt = validarTextoCurto(st, node.max, "Use no máximo " + node.max + " caracteres.");
      if (vt) return vt;
      return { valor: st };
    }
    if (tipo === "lista") {
      if (node.livre) {
        var sl = String(node.input.value == null ? "" : node.input.value).trim();
        if (!sl) return { vazio: true };
        var vl = validarTextoCurto(sl, node.max, "Use no máximo " + node.max + " caracteres.");
        if (vl) return vl;
        var opL = acharOpcaoPorNome(node.opcoes || [], sl);
        if (opL) return { valor: { valorId: opL.id, nome: opL.nome } };
        return { valor: { nome: sl } };
      }
      var idSel = String(node.input.value == null ? "" : node.input.value);
      if (!idSel) return { vazio: true };
      var opSel = acharOpcaoPorId(node.opcoes || [], idSel);
      if (!opSel) return { erro: "Escolha uma opção da lista." };
      return { valor: { valorId: opSel.id, nome: opSel.nome } };
    }
    if (tipo === "numero") {
      var rn = lerNumeroTexto(node.input.value);
      if (rn.erro) return { erro: rn.erro };
      if (rn.vazio) return { vazio: true };
      return { valor: rn.valor };
    }
    if (tipo === "numero_unidade") {
      var rnu = lerNumeroTexto(node.input.value);
      if (rnu.erro) return { erro: rnu.erro };
      if (rnu.vazio) return { vazio: true };
      var un = "";
      if (node.unitSelect) un = String(node.unitSelect.value || "");
      else if (node.unidades && node.unidades.length) un = String(node.unidades[0].id);
      if (!un) return { erro: "Escolha uma unidade." };
      if (node.unidades && node.unidades.length && !acharUnidade(node.unidades, un)) return { erro: "Escolha uma unidade da lista." };
      return { valor: { numero: rnu.valor, unidade: un } };
    }
    if (tipo === "booleano") {
      var vb = String(node.input.value == null ? "" : node.input.value);
      if (!vb) return { vazio: true };
      if (vb === "true") return { valor: true };
      if (vb === "false") return { valor: false };
      return { erro: "Escolha Sim ou Não." };
    }
    if (tipo === "multi") {
      if (node.livre) {
        var rawMulti = String(node.input.value == null ? "" : node.input.value);
        if (node.valorCarregadoMulti && rawMulti === node.textoCarregadoMulti) {
          return { valor: node.valorCarregadoMulti };
        }
        var smu = rawMulti.trim();
        if (!smu) return { vazio: true };
        var opInteira = acharOpcaoPorNome(node.opcoes || [], smu);
        if (opInteira) return { valor: [{ valorId: opInteira.id, nome: opInteira.nome }] };
        var brutos = smu.split(",").map(function (p) { return p.trim(); }).filter(function (p) { return !!p; });
        if (!brutos.length) return { vazio: true };
        if (brutos.length > 10) return { erro: "Informe no máximo 10 itens." };
        var outM = [];
        for (var im = 0; im < brutos.length; im++) {
          var vtm = validarTextoCurto(brutos[im], node.max, "Cada item pode ter no máximo " + node.max + " caracteres.");
          if (vtm) return vtm;
          var normM = normalizarItemLista({ nome: brutos[im] }, node.opcoes || [], true);
          if (normM) adicionarItemUnico(outM, normM);
        }
        if (!outM.length) return { vazio: true };
        return { valor: outM };
      }
      var checks = node.checks || [];
      var outC = [];
      for (var ic = 0; ic < checks.length; ic++) {
        if (!checks[ic].checked) continue;
        var opC = checks[ic]._opcao;
        if (opC) outC.push({ valorId: opC.id, nome: opC.nome });
      }
      if (!outC.length) return { vazio: true };
      if (outC.length > 10) return { erro: "Escolha no máximo 10 opções." };
      return { valor: outC };
    }
    return { erro: "Tipo de campo não suportado." };
  }

  function canonicoDeLeitura(leitura) {
    if (leitura.vazio) return "";
    return canonicoDoValor(leitura.valor);
  }

  function valorParaEnvio(node, leitura) {
    if (leitura.vazio) return node && node.secao === "ficha" ? null : "";
    return leitura.valor;
  }

  function arredondarPorTipo(tipo, n) {
    if (tipo === "inteiro") return Math.round(n);
    if (tipo === "moeda" || tipo === "cm") return Math.round(n * 100) / 100;
    if (tipo === "kg") return Math.round(n * 1000) / 1000;
    return n;
  }

  function formatarParaInput(tipo, n) {
    if (tipo === "inteiro") return String(Math.round(n));
    if (tipo === "moeda") return Number(n).toFixed(2).replace(".", ",");
    var dec = tipo === "kg" ? 3 : 2;
    return String(Number(Number(n).toFixed(dec))).replace(".", ",");
  }

  function vazioResposta() {
    return { valor: undefined, inputValue: "", semCodigo: false, canonico: "", unidadeValue: "", selecionados: [] };
  }

  function valorDeResposta(campo, resposta, listas) {
    var tipo = typeof campo.tipo === "string" ? campo.tipo : "";
    var vazio = vazioResposta();
    if (resposta === null || resposta === undefined || resposta === "") return vazio;
    if (tipo === "gtin") {
      if (typeof resposta === "object") {
        if (resposta.semCodigo === true) {
          return { valor: { semCodigo: true }, inputValue: "", semCodigo: true, canonico: canonicoDoValor({ semCodigo: true }), unidadeValue: "", selecionados: [] };
        }
        if (resposta.codigo !== null && resposta.codigo !== undefined && String(resposta.codigo) !== "") {
          var cod = String(resposta.codigo);
          return { valor: { codigo: cod }, inputValue: cod, semCodigo: false, canonico: canonicoDoValor({ codigo: cod }), unidadeValue: "", selecionados: [] };
        }
        return vazio;
      }
      if (typeof resposta === "string") {
        var c2 = resposta.trim();
        if (!c2) return vazio;
        return { valor: { codigo: c2 }, inputValue: c2, semCodigo: false, canonico: canonicoDoValor({ codigo: c2 }), unidadeValue: "", selecionados: [] };
      }
      return vazio;
    }
    if (tipo === "texto") {
      if (typeof resposta !== "string") return vazio;
      var txt = resposta.trim();
      if (!txt) return vazio;
      return { valor: txt, inputValue: txt, semCodigo: false, canonico: canonicoDoValor(txt), unidadeValue: "", selecionados: [] };
    }
    if (tipo === "lista") {
      var opcoesL = opcoesDaLista(campo, listas);
      var itemL = normalizarItemLista(resposta, opcoesL, !!campo.livre);
      if (!itemL) return vazio;
      var inputL = campo.livre ? itemL.nome : (itemL.valorId || "");
      return { valor: itemL, inputValue: inputL, semCodigo: false, canonico: canonicoDoValor(itemL), unidadeValue: "", selecionados: [] };
    }
    if (tipo === "numero") {
      var num = numeroDeResposta(resposta);
      if (num === null) return vazio;
      return { valor: num, inputValue: formatarNumeroFicha(num), semCodigo: false, canonico: canonicoDoValor(num), unidadeValue: "", selecionados: [] };
    }
    if (tipo === "numero_unidade") {
      if (typeof resposta !== "object" || Array.isArray(resposta)) return vazio;
      var numU = numeroDeResposta(resposta.numero);
      if (numU === null) return vazio;
      var unidades = unidadesDoCampo(campo);
      var unid = resposta.unidade !== null && resposta.unidade !== undefined ? String(resposta.unidade) : "";
      if (!unid) unid = unidadePadraoDe(campo, unidades);
      if (!unid) return vazio;
      if (unidades.length && !acharUnidade(unidades, unid)) return vazio;
      var valU = { numero: numU, unidade: unid };
      return { valor: valU, inputValue: formatarNumeroFicha(numU), semCodigo: false, canonico: canonicoDoValor(valU), unidadeValue: unid, selecionados: [] };
    }
    if (tipo === "booleano") {
      if (typeof resposta !== "boolean") return vazio;
      return { valor: resposta, inputValue: resposta ? "true" : "false", semCodigo: false, canonico: canonicoDoValor(resposta), unidadeValue: "", selecionados: [] };
    }
    if (tipo === "multi") {
      if (!Array.isArray(resposta) || !resposta.length) return vazio;
      var opcoesM = opcoesDaLista(campo, listas);
      var outM = [];
      resposta.forEach(function (it) {
        var norm = normalizarItemLista(it, opcoesM, !!campo.livre);
        if (norm) adicionarItemUnico(outM, norm);
      });
      if (!outM.length) return vazio;
      var sel = [];
      outM.forEach(function (it) { if (it.valorId !== undefined) sel.push(it.valorId); });
      var textoM = outM.map(function (it) { return it.nome; }).join(", ");
      return { valor: outM, inputValue: campo.livre ? textoM : "", semCodigo: false, canonico: canonicoDoValor(outM), unidadeValue: "", selecionados: sel };
    }
    var n = typeof resposta === "number" ? resposta : Number(String(resposta).replace(",", "."));
    if (!isFinite(n)) return vazio;
    var arred = arredondarPorTipo(tipo, n);
    return { valor: arred, inputValue: formatarParaInput(tipo, arred), semCodigo: false, canonico: canonicoDoValor(arred), unidadeValue: "", selecionados: [] };
  }

  function elementosAria(node) {
    if (!node) return [];
    if (node.ariaEls && node.ariaEls.length) return node.ariaEls;
    return node.input ? [node.input] : [];
  }

  function atualizarAria(node) {
    var temErro = !!(node.erroEl && node.erroEl.textContent);
    var ids = [];
    if (node.dicaId) ids.push(node.dicaId);
    if (temErro && node.erroEl.id) ids.push(node.erroEl.id);
    elementosAria(node).forEach(function (elA) {
      if (!elA) return;
      if (temErro) elA.setAttribute("aria-invalid", "true");
      else elA.removeAttribute("aria-invalid");
      if (ids.length) elA.setAttribute("aria-describedby", ids.join(" "));
      else elA.removeAttribute("aria-describedby");
    });
  }

  function abrirDetalhesDoNode(node) {
    if (!node || !node.wrap) return;
    var atual = node.wrap;
    while (atual && atual !== document) {
      if (atual.tagName === "DETAILS") { try { atual.open = true; } catch (_) { atual.setAttribute("open", ""); } }
      atual = atual.parentNode;
    }
  }

  function mostrarErroCampo(node, msg) {
    if (!node) return;
    abrirDetalhesDoNode(node);
    node.erroEl.textContent = typeof msg === "string" && msg ? msg : "Valor inválido.";
    if (node.statusEl) node.statusEl.textContent = "";
    atualizarAria(node);
  }

  function limparErroCampo(node) {
    if (!node) return;
    if (node.erroEl.textContent) node.erroEl.textContent = "";
    atualizarAria(node);
  }

  function focarNode(node) {
    if (!node) return;
    var alvo = node.focoEl || node.input || (node.checks && node.checks[0]);
    if (!alvo) return;
    abrirDetalhesDoNode(node);
    try { alvo.scrollIntoView({ block: "center", behavior: "auto" }); } catch (_) { /* ignora */ }
    try { alvo.focus({ preventScroll: true }); } catch (_) { alvo.focus(); }
  }

  function podeEditar() {
    return !!(state.pedido && state.pedido.status === "aberto");
  }

  function mostrarCarregando() {
    var box = el("div", { className: "ps-loading", role: "status", "aria-live": "polite" }, [
      el("div", { className: "ps-spinner", "aria-hidden": "true" }),
      el("span", { text: "Carregando…" })
    ]);
    substitutoRaiz(box);
  }

  function renderErroTela(msg, opts) {
    var sub = document.getElementById("ps-subtitulo");
    if (sub) sub.textContent = "Informações para anunciar seus produtos";
    var caixa = el("div", { className: "ps-erro-tela" }, [
      el("p", { className: "ps-erro-msg", role: "alert", text: msg })
    ]);
    if (opts && typeof opts.retry === "function") {
      var botao = el("button", { type: "button", className: "ps-btn ps-btn-tentar", text: "Tentar de novo" });
      botao.addEventListener("click", function () {
        if (state.lendo) return;
        mostrarCarregando();
        opts.retry();
      });
      caixa.appendChild(botao);
    }
    substitutoRaiz(caixa);
  }

  function limparAviso() {
    var aviso = document.getElementById("ps-aviso");
    var texto = document.getElementById("ps-aviso-texto");
    var botao = document.getElementById("ps-aviso-retry");
    if (texto) texto.textContent = "";
    if (botao) botao.hidden = true;
    if (aviso) aviso.hidden = true;
    state.retryAviso = null;
  }

  function mostrarAvisoCampo(node, msg, retryFn) {
    if (!node || !node.avisoCampoEl) return;
    node.avisoCampoTexto.textContent = typeof msg === "string" && msg ? msg : "Tente salvar de novo.";
    node.retryCampo = typeof retryFn === "function" ? retryFn : null;
    if (node.statusEl) node.statusEl.textContent = "";
    node.avisoCampoEl.hidden = false;
    try { node.avisoCampoEl.scrollIntoView({ block: "nearest", behavior: "auto" }); } catch (_) { /* ignora */ }
  }

  function limparAvisoCampo(node) {
    if (!node || !node.avisoCampoEl) return;
    if (node.avisoCampoEl.hidden && !node.retryCampo && !node.avisoCampoTexto.textContent) return;
    node.avisoCampoEl.hidden = true;
    node.avisoCampoTexto.textContent = "";
    node.retryCampo = null;
  }

  function mostrarAviso(msg, retryFn) {
    var aviso = document.getElementById("ps-aviso");
    var texto = document.getElementById("ps-aviso-texto");
    var botao = document.getElementById("ps-aviso-retry");
    if (!aviso || !texto) return;
    texto.textContent = typeof msg === "string" && msg ? msg : "Não foi possível concluir. Tente de novo.";
    state.retryAviso = typeof retryFn === "function" ? retryFn : null;
    if (botao) botao.hidden = !state.retryAviso;
    aviso.hidden = false;
    try { aviso.scrollIntoView({ block: "nearest", behavior: "auto" }); } catch (_) { /* ignora */ }
  }

  function criarAviso() {
    var texto = el("span", { className: "ps-aviso-texto", id: "ps-aviso-texto" });
    var botao = el("button", { type: "button", className: "ps-btn ps-btn-tentar", id: "ps-aviso-retry", text: "Tentar de novo" });
    botao.hidden = true;
    botao.addEventListener("click", function () {
      var fn = state.retryAviso;
      if (!fn) return;
      limparAviso();
      fn();
    });
    var aviso = el("div", { className: "ps-aviso", id: "ps-aviso", role: "alert", hidden: true }, [texto, botao]);
    return aviso;
  }

  function svgIconeCapa() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "24");
    svg.setAttribute("height", "24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    var rect = document.createElementNS(ns, "rect");
    rect.setAttribute("x", "3"); rect.setAttribute("y", "3");
    rect.setAttribute("width", "18"); rect.setAttribute("height", "18"); rect.setAttribute("rx", "3");
    var circ = document.createElementNS(ns, "circle");
    circ.setAttribute("cx", "8.5"); circ.setAttribute("cy", "8.5"); circ.setAttribute("r", "1.5");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M21 15l-5-5L5 21");
    svg.appendChild(rect); svg.appendChild(circ); svg.appendChild(path);
    return svg;
  }

  function criarPlaceholderCapa() {
    var div = el("div", { className: "ps-capa ps-capa--vazia", "aria-hidden": "true" });
    div.appendChild(svgIconeCapa());
    return div;
  }

  function capaSegura(url) {
    if (typeof url !== "string") return "";
    var s = url.trim();
    if (!s) return "";
    if (/^https?:\/\//i.test(s) || /^data:image\//i.test(s)) return s;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return "";
    return s;
  }

  function criarCapa(capa) {
    var url = capaSegura(capa);
    if (!url) return criarPlaceholderCapa();
    var img = document.createElement("img");
    img.className = "ps-capa";
    img.alt = "";
    img.width = 64;
    img.height = 64;
    img.decoding = "async";
    img.addEventListener("error", function () {
      if (img.parentNode) img.parentNode.replaceChild(criarPlaceholderCapa(), img);
    });
    img.src = url;
    return img;
  }

  function adicionarSelo(container, obrigatorio) {
    container.appendChild(document.createTextNode(" "));
    container.appendChild(el("span", { className: obrigatorio ? "ps-req" : "ps-opc", text: obrigatorio ? "obrigatório" : "opcional" }));
  }

  function obterDatalist(campo, listas) {
    if (!campo || campo.lista === null || campo.lista === undefined) return "";
    var chaveLista = String(campo.lista);
    if (!state.datalists) state.datalists = {};
    if (state.datalists[chaveLista]) return state.datalists[chaveLista].id;
    var dlId = "ps-dl-" + slugId(chaveLista);
    var dl = el("datalist", { id: dlId });
    opcoesDaLista(campo, listas).forEach(function (op) {
      dl.appendChild(el("option", { value: op.nome, text: op.nome }));
    });
    if (state.datalistBox) state.datalistBox.appendChild(dl);
    state.datalists[chaveLista] = { id: dlId, el: dl };
    return dlId;
  }

  function criarCampo(produto, campo, respostas, somenteLeitura, listas) {
    var chave = String(produto.chave === null || produto.chave === undefined ? "" : produto.chave);
    var campoId = String(campo.id === null || campo.id === undefined ? "" : campo.id);
    var tipo = typeof campo.tipo === "string" ? campo.tipo : "";
    var ehFicha = campo.secao === "ficha";
    var ehMultiFechado = ehFicha && tipo === "multi" && !campo.livre;
    var sufixo = slugId(chave) + "-" + slugId(campoId);
    var inputId = "ps-f-" + sufixo;
    var erroId = "ps-e-" + sufixo;
    var statusId = "ps-s-" + sufixo;
    var dicaTexto = "";
    if (tipo === "gtin" && !ehFicha) dicaTexto = "Digite os números embaixo das barras.";
    else if (ehFicha && tipo === "lista" && campo.livre) dicaTexto = "Escolha uma sugestão ou escreva";
    else if (ehFicha && tipo === "multi" && campo.livre) dicaTexto = "Separe por vírgula";
    var dicaId = dicaTexto ? "ps-d-" + sufixo : "";
    var wrap = el("div", { className: "ps-campo", "data-chave": chave, "data-campo": campoId, "data-tipo": tipo, "data-secao": ehFicha ? "ficha" : "dados" });
    var rotulo = typeof campo.rotulo === "string" && campo.rotulo ? campo.rotulo : campoId;
    var fieldsetMulti = null;
    if (ehMultiFechado) {
      fieldsetMulti = el("fieldset", { className: "ps-fieldset-multi" });
      var legendMulti = el("legend", { className: "ps-label ps-legend-multi" }, rotulo);
      adicionarSelo(legendMulti, !!campo.obrigatorio);
      fieldsetMulti.appendChild(legendMulti);
      wrap.appendChild(fieldsetMulti);
    } else {
      var label = el("label", { className: "ps-label", for: inputId }, rotulo);
      adicionarSelo(label, !!campo.obrigatorio);
      wrap.appendChild(label);
    }
    if (dicaId) wrap.appendChild(el("p", { className: "ps-dica", id: dicaId, text: dicaTexto }));

    var input = null;
    var inputWrap = null;
    var checkbox = null;
    var checks = null;
    var unitSelect = null;
    var unidadeFixa = "";
    var ariaEls = [];
    var focoEl = null;
    var opcoes = [];
    var unidades = [];
    var unidadePadrao = "";
    var max = maxDoCampo(campo);

    if (ehFicha && TIPOS_FICHA[tipo]) {
      if (tipo === "lista" && !campo.livre) {
        opcoes = opcoesDaLista(campo, listas);
        input = el("select", { id: inputId, className: "ps-input ps-select" });
        input.appendChild(el("option", { value: "", text: "Selecione…" }));
        opcoes.forEach(function (op) { input.appendChild(el("option", { value: op.id, text: op.nome })); });
        wrap.appendChild(input);
      } else if (tipo === "lista" && campo.livre) {
        opcoes = opcoesDaLista(campo, listas);
        input = el("input", { id: inputId, className: "ps-input", type: "text", autocomplete: "off", spellcheck: "false" });
        if (max) input.setAttribute("maxlength", String(max));
        var dlL = obterDatalist(campo, listas);
        if (dlL) input.setAttribute("list", dlL);
        inputWrap = el("div", { className: "ps-input-wrap" }, [input]);
        wrap.appendChild(inputWrap);
      } else if (tipo === "texto") {
        input = el("input", { id: inputId, className: "ps-input", type: "text", autocomplete: "off", spellcheck: "false" });
        if (max) input.setAttribute("maxlength", String(max));
        inputWrap = el("div", { className: "ps-input-wrap" }, [input]);
        wrap.appendChild(inputWrap);
      } else if (tipo === "numero") {
        input = el("input", { id: inputId, className: "ps-input", type: "text", autocomplete: "off", spellcheck: "false" });
        input.setAttribute("inputmode", "decimal");
        inputWrap = el("div", { className: "ps-input-wrap" }, [input]);
        wrap.appendChild(inputWrap);
      } else if (tipo === "numero_unidade") {
        unidades = unidadesDoCampo(campo);
        unidadePadrao = unidadePadraoDe(campo, unidades);
        input = el("input", { id: inputId, className: "ps-input", type: "text", autocomplete: "off", spellcheck: "false" });
        input.setAttribute("inputmode", "decimal");
        if (unidades.length > 1) {
          unitSelect = el("select", { id: "ps-u-" + sufixo, className: "ps-input ps-select ps-select-unidade", "aria-label": "Unidade de " + rotulo });
          unidades.forEach(function (u) { unitSelect.appendChild(el("option", { value: u.id, text: u.nome })); });
          unitSelect.value = unidadePadrao;
          inputWrap = el("div", { className: "ps-input-wrap ps-input-wrap--unidade" }, [input, unitSelect]);
          ariaEls = [input, unitSelect];
        } else if (unidades.length === 1) {
          unidadeFixa = unidades[0].id;
          input.classList.add("ps-input--com-sufixo");
          inputWrap = el("div", { className: "ps-input-wrap" }, [input, el("span", { className: "ps-unidade ps-unidade--sufixo", text: unidades[0].nome })]);
          ariaEls = [input];
        } else {
          inputWrap = el("div", { className: "ps-input-wrap" }, [input]);
          ariaEls = [input];
        }
        wrap.appendChild(inputWrap);
      } else if (tipo === "booleano") {
        input = el("select", { id: inputId, className: "ps-input ps-select" });
        input.appendChild(el("option", { value: "", text: "Selecione…" }));
        input.appendChild(el("option", { value: "true", text: "Sim" }));
        input.appendChild(el("option", { value: "false", text: "Não" }));
        wrap.appendChild(input);
      } else if (tipo === "multi" && campo.livre) {
        opcoes = opcoesDaLista(campo, listas);
        input = el("input", { id: inputId, className: "ps-input", type: "text", autocomplete: "off", spellcheck: "false" });
        var dlM = obterDatalist(campo, listas);
        if (dlM) input.setAttribute("list", dlM);
        inputWrap = el("div", { className: "ps-input-wrap" }, [input]);
        wrap.appendChild(inputWrap);
      } else if (tipo === "multi" && !campo.livre) {
        opcoes = opcoesDaLista(campo, listas);
        checks = [];
        var listaBox = el("div", { className: "ps-multi-lista" });
        opcoes.forEach(function (op, idx) {
          var cbId = inputId + "-" + idx;
          var cb = el("input", { id: cbId, type: "checkbox" });
          cb.value = op.id;
          cb._opcao = op;
          var labOp = el("label", { className: "ps-check", for: cbId }, [cb, el("span", { className: "ps-check-nome", text: op.nome })]);
          listaBox.appendChild(labOp);
          checks.push(cb);
        });
        if (fieldsetMulti) fieldsetMulti.appendChild(listaBox);
        input = checks[0] || null;
        ariaEls = checks.slice();
        focoEl = input;
      }
    } else {
      input = el("input", { id: inputId, className: "ps-input", type: "text", autocomplete: "off", spellcheck: "false" });
      input.setAttribute("inputmode", (tipo === "inteiro" || tipo === "gtin") ? "numeric" : "decimal");
      var placeholder = tipo === "moeda" ? "0,00" : tipo === "inteiro" ? "10" : tipo === "cm" ? "20" : tipo === "kg" ? "0,35" : tipo === "gtin" ? "7891234567895" : "";
      if (placeholder) input.setAttribute("placeholder", placeholder);
      if (tipo === "gtin") input.setAttribute("maxlength", "14");

      var unidade = typeof campo.unidade === "string" ? campo.unidade : "";
      var prefixo = tipo === "moeda" && !!unidade;
      if (unidade) input.classList.add(prefixo ? "ps-input--com-prefixo" : "ps-input--com-sufixo");
      inputWrap = el("div", { className: "ps-input-wrap" });
      if (unidade && prefixo) inputWrap.appendChild(el("span", { className: "ps-unidade ps-unidade--prefixo", "aria-hidden": "true", text: unidade }));
      inputWrap.appendChild(input);
      if (unidade && !prefixo) inputWrap.appendChild(el("span", { className: "ps-unidade ps-unidade--sufixo", "aria-hidden": "true", text: unidade }));
      wrap.appendChild(inputWrap);

      if (tipo === "gtin") {
        var cbIdG = "ps-c-" + sufixo;
        checkbox = el("input", { id: cbIdG, type: "checkbox" });
        var cbLabel = el("label", { className: "ps-sem-codigo", for: cbIdG }, [checkbox, "Este produto não tem código de barras"]);
        wrap.appendChild(cbLabel);
      }
    }

    var erroEl = el("p", { className: "ps-erro", id: erroId, role: "alert" });
    var statusEl = el("p", { className: "ps-status", id: statusId, role: "status", "aria-live": "polite" });
    var avisoCampoTexto = el("span", { className: "ps-aviso-campo-texto" });
    var avisoCampoBotao = el("button", { type: "button", className: "ps-btn ps-btn-tentar", text: "Tentar de novo" });
    var avisoCampoEl = el("div", { className: "ps-aviso-campo", role: "alert", hidden: true }, [avisoCampoTexto, avisoCampoBotao]);
    wrap.appendChild(erroEl);
    wrap.appendChild(statusEl);
    wrap.appendChild(avisoCampoEl);

    var resposta = respostas && Object.prototype.hasOwnProperty.call(respostas, campoId) ? respostas[campoId] : undefined;
    var inicial = valorDeResposta(campo, resposta, listas);
    var textoCarregadoMulti = "";
    var valorCarregadoMulti = null;
    if (ehFicha && tipo === "multi" && campo.livre && inicial.canonico !== "") {
      textoCarregadoMulti = inicial.inputValue || "";
      valorCarregadoMulti = inicial.valor || null;
    }
    if (ehFicha) {
      if (tipo === "multi" && !campo.livre && checks) {
        checks.forEach(function (cb) { cb.checked = inicial.selecionados.indexOf(String(cb.value)) >= 0; });
      } else if (input) {
        input.value = inicial.inputValue || "";
      }
      if (unitSelect && inicial.unidadeValue) unitSelect.value = inicial.unidadeValue;
    } else if (tipo === "gtin" && inicial.semCodigo) {
      if (checkbox) checkbox.checked = true;
      input.value = "";
      input.disabled = true;
    } else {
      input.value = inicial.inputValue || "";
    }

    var node = {
      chave: chave,
      campoId: campoId,
      tipo: tipo,
      secao: ehFicha ? "ficha" : "dados",
      obrigatorio: !!campo.obrigatorio,
      input: input,
      focoEl: focoEl || input,
      ariaEls: ariaEls.length ? ariaEls : (input ? [input] : []),
      checkbox: checkbox,
      checks: checks,
      unitSelect: unitSelect,
      unidades: unidades,
      unidadePadrao: unidadePadrao,
      unidadeFixa: unidadeFixa,
      livre: !!campo.livre,
      max: max,
      opcoes: opcoes,
      textoCarregadoMulti: textoCarregadoMulti,
      valorCarregadoMulti: valorCarregadoMulti,
      erroEl: erroEl,
      statusEl: statusEl,
      wrap: wrap,
      dicaId: dicaId,
      salvo: inicial.canonico,
      jaRespondeu: inicial.canonico !== "",
      enviandoDraft: false,
      pendenteDraft: false,
      avisoCampoEl: avisoCampoEl,
      avisoCampoTexto: avisoCampoTexto,
      retryCampo: null
    };
    state.nos[chaveDoNo(chave, campoId)] = node;
    state.ordemNos.push(node);
    atualizarAria(node);
    avisoCampoBotao.addEventListener("click", function () {
      var fn = node.retryCampo;
      limparAvisoCampo(node);
      if (typeof fn === "function") fn();
    });

    function aoEditar() {
      limparErroCampo(node);
      limparAvisoCampo(node);
      node.statusEl.textContent = "";
    }
    function aoAlterar() {
      aoEditar();
      salvarCampo(node);
    }

    if (somenteLeitura) {
      if (checks && checks.length) {
        checks.forEach(function (cb) { cb.disabled = true; });
      } else if (input) {
        input.disabled = true;
        if (input.tagName === "INPUT" && input.type !== "checkbox") input.readOnly = true;
      }
      if (unitSelect) unitSelect.disabled = true;
      if (checkbox) checkbox.disabled = true;
    } else if (ehFicha) {
      if (input) {
        if (input.tagName === "SELECT") {
          input.addEventListener("change", aoAlterar);
          input.addEventListener("blur", function () { salvarCampo(node); });
        } else {
          input.addEventListener("input", aoEditar);
          input.addEventListener("change", function () { salvarCampo(node); });
          input.addEventListener("blur", function () { salvarCampo(node); });
        }
      }
      if (unitSelect) {
        unitSelect.addEventListener("change", aoAlterar);
        unitSelect.addEventListener("blur", function () { salvarCampo(node); });
      }
      if (checks) {
        checks.forEach(function (cb) {
          cb.addEventListener("change", aoAlterar);
          cb.addEventListener("blur", function () { salvarCampo(node); });
        });
      }
    } else {
      input.addEventListener("input", aoEditar);
      input.addEventListener("change", function () { salvarCampo(node); });
      input.addEventListener("blur", function () { salvarCampo(node); });
      if (checkbox) {
        checkbox.addEventListener("change", function () {
          aoEditar();
          if (checkbox.checked) {
            input.value = "";
            input.disabled = true;
          } else {
            input.disabled = false;
          }
          salvarCampo(node);
        });
      }
    }
    return wrap;
  }

  function campoFichaSuportado(campo) {
    if (!campo || !TIPOS_FICHA[campo.tipo]) return false;
    if (campo.tipo === "numero_unidade" && !unidadesDoCampo(campo).length) return false;
    return true;
  }

  function respostaDaFichaTemValor(campo, resposta, listas) {
    return valorDeResposta(campo, resposta, listas).canonico !== "";
  }

  function criarSecaoFicha(produto, camposFicha, respostas, somenteLeitura, listas) {
    var suportados = camposFicha.filter(campoFichaSuportado);
    if (!suportados.length) return null;
    var obrigatorios = [];
    var opcionais = [];
    suportados.forEach(function (campo) {
      if (campo.obrigatorio) obrigatorios.push(campo);
      else opcionais.push(campo);
    });
    var chave = String(produto.chave === null || produto.chave === undefined ? "" : produto.chave);
    var secao = el("section", { className: "ps-ficha", "data-chave": chave, "aria-label": "Ficha técnica" });
    secao.appendChild(el("h3", { className: "ps-ficha-titulo", text: "Ficha técnica" }));
    if (obrigatorios.length) {
      var blocoObr = el("section", { className: "ps-ficha-bloco ps-ficha-obrigatorios" });
      blocoObr.appendChild(el("h4", { className: "ps-ficha-bloco-titulo", text: "Obrigatórios (" + obrigatorios.length + ")" }));
      var camposObr = el("div", { className: "ps-ficha-campos" });
      obrigatorios.forEach(function (campo) {
        camposObr.appendChild(criarCampo(produto, campo, respostas, somenteLeitura, listas));
      });
      blocoObr.appendChild(camposObr);
      secao.appendChild(blocoObr);
    }
    if (opcionais.length) {
      var algumRespondido = opcionais.some(function (campo) {
        var rid = String(campo.id);
        var resp = respostas && Object.prototype.hasOwnProperty.call(respostas, rid) ? respostas[rid] : undefined;
        return respostaDaFichaTemValor(campo, resp, listas);
      });
      var aberto = !(opcionais.length > 6 && !algumRespondido);
      var blocoOpc = el("details", { className: "ps-ficha-bloco ps-ficha-opcionais", open: aberto ? true : null });
      blocoOpc.appendChild(el("summary", { className: "ps-ficha-summary", text: "Opcionais — pode deixar em branco (" + opcionais.length + ")" }));
      var camposOpc = el("div", { className: "ps-ficha-campos" });
      opcionais.forEach(function (campo) {
        camposOpc.appendChild(criarCampo(produto, campo, respostas, somenteLeitura, listas));
      });
      blocoOpc.appendChild(camposOpc);
      secao.appendChild(blocoOpc);
    }
    return secao;
  }

  function criarCardProduto(produto, somenteLeitura, listas) {
    var p = produto && typeof produto === "object" ? produto : {};
    var chave = String(p.chave === null || p.chave === undefined ? "" : p.chave);
    var titulo = typeof p.titulo === "string" ? p.titulo : (p.titulo === null || p.titulo === undefined ? "" : String(p.titulo));
    if (!titulo.trim()) titulo = "Produto";
    var tituloId = "ps-titulo-" + slugId(chave);
    var card = el("section", { className: "ps-produto", "data-chave": chave, "aria-labelledby": tituloId });
    var cab = el("div", { className: "ps-produto-cab" });
    cab.appendChild(criarCapa(p.capa));
    cab.appendChild(el("h2", { className: "ps-titulo", id: tituloId, text: titulo }));
    card.appendChild(cab);

    var corpo = el("div", { className: "ps-campos" });
    var campos = Array.isArray(p.campos) ? p.campos : [];
    var respostas = (p.respostas && typeof p.respostas === "object" && !Array.isArray(p.respostas)) ? p.respostas : {};
    var comuns = [];
    var embalagem = [];
    var ficha = [];
    campos.forEach(function (campo) {
      if (!campo || typeof campo !== "object" || campo.id === null || campo.id === undefined) return;
      if (campo.secao === "ficha") ficha.push(campo);
      else if (GRUPO_EMBALAGEM[String(campo.id)]) embalagem.push(campo);
      else comuns.push(campo);
    });
    comuns.forEach(function (campo) {
      corpo.appendChild(criarCampo(produto, campo, respostas, somenteLeitura, listas));
    });
    if (embalagem.length) {
      var fs = el("fieldset", { className: "ps-grupo-embalagem" }, [
        el("legend", { className: "ps-legend", text: MSG_EMBALAGEM })
      ]);
      embalagem.forEach(function (campo) {
        fs.appendChild(criarCampo(produto, campo, respostas, somenteLeitura, listas));
      });
      corpo.appendChild(fs);
    }
    if (ficha.length) {
      var secaoFicha = criarSecaoFicha(p, ficha, respostas, somenteLeitura, listas);
      if (secaoFicha) corpo.appendChild(secaoFicha);
    }
    card.appendChild(corpo);
    return card;
  }

  function renderPedido() {
    state.nos = {};
    state.ordemNos = [];
    state.retryAviso = null;
    state.datalists = {};
    state.datalistBox = null;
    var pedido = state.pedido && typeof state.pedido === "object" ? state.pedido : {};
    var status = typeof pedido.status === "string" ? pedido.status : "aberto";
    var somenteLeitura = status !== "aberto";
    var listas = (pedido.listas && typeof pedido.listas === "object" && !Array.isArray(pedido.listas)) ? pedido.listas : {};

    var sub = document.getElementById("ps-subtitulo");
    var loja = typeof pedido.loja === "string" ? pedido.loja : (pedido.loja === null || pedido.loja === undefined ? "" : String(pedido.loja));
    if (sub) sub.textContent = loja ? "Informações para anunciar seus produtos — " + loja : "Informações para anunciar seus produtos";

    var conteudo = el("div", { className: "ps-conteudo" });
    state.datalistBox = el("div", { className: "ps-datalists" });
    conteudo.appendChild(state.datalistBox);
    conteudo.appendChild(criarAviso());
    if (somenteLeitura) {
      conteudo.appendChild(el("div", { className: "ps-confirmacao", role: "status" }, [
        el("p", { className: "ps-confirmacao-texto", text: MSG_CONFIRMACAO })
      ]));
    }
    var validade = dataBR(pedido.expiraEm);
    if (validade) {
      conteudo.appendChild(el("p", { className: "ps-validade", text: "Este link vale até " + validade }));
    }

    if (!somenteLeitura) {
      var form = el("form", { className: "ps-form", novalidate: true });
      var produtos = Array.isArray(pedido.produtos) ? pedido.produtos : [];
      produtos.forEach(function (produto) {
        form.appendChild(criarCardProduto(produto, false, listas));
      });
      var botao = el("button", { id: "ps-enviar", type: "submit", className: "ps-btn ps-btn-enviar", text: "Enviar respostas" });
      form.appendChild(el("div", { className: "ps-acoes" }, [botao]));
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        enviarTudo();
      });
      conteudo.appendChild(form);
    } else {
      var produtosRo = Array.isArray(pedido.produtos) ? pedido.produtos : [];
      var listaRo = el("div", { className: "ps-form" });
      produtosRo.forEach(function (produto) {
        listaRo.appendChild(criarCardProduto(produto, true, listas));
      });
      conteudo.appendChild(listaRo);
    }
    substitutoRaiz(conteudo);
  }

  async function chamarPedido() {
    var resp = await fetch(urlGet(), { method: "GET", headers: { "Accept": "application/json" } });
    var status = resp.status;
    var data = null;
    try { data = await resp.json(); } catch (_) { data = null; }
    return { status: status, data: data || {} };
  }

  async function chamarResponder(respostas, enviar) {
    var resp = await fetch(urlResponder(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ respostas: respostas, enviar: !!enviar })
    });
    var status = resp.status;
    var data = null;
    try { data = await resp.json(); } catch (_) { data = null; }
    return { status: status, data: data || {} };
  }

  async function carregar(opts) {
    if (state.lendo) return;
    state.lendo = true;
    var forcarLeitura = !!(opts && opts.forcarLeitura);
    try {
      var res;
      try { res = await chamarPedido(); }
      catch (errRede) {
        renderErroTela(MSG_REDE, { retry: function () { return carregar(); } });
        return;
      }
      var status = res.status;
      var data = res.data || {};
      if (status === 404 || data.codigo === "NAO_ENCONTRADO") { renderErroTela(MSG_LINK_INVALIDO); return; }
      if (status === 429 || data.codigo === "LIMITE_TENTATIVAS") { renderErroTela(MSG_MUITAS_TENTATIVAS); return; }
      if (status !== 200 || !data.ok || !data.pedido) {
        renderErroTela("Não foi possível carregar o pedido. Verifique sua internet e tente de novo.", { retry: function () { return carregar(); } });
        return;
      }
      var pedido = data.pedido;
      if (forcarLeitura && pedido && pedido.status === "aberto") {
        pedido = Object.assign({}, pedido, { status: "respondido" });
      }
      state.pedido = pedido;
      renderPedido();
    } finally {
      state.lendo = false;
    }
  }

  function aplicarErrosServidor(data) {
    var erros = Array.isArray(data && data.erros) ? data.erros : [];
    var total = 0;
    var primeiro = null;
    erros.forEach(function (e) {
      if (!e) return;
      var node = acharNo(e.chave, e.campo);
      if (!node) return;
      total += 1;
      mostrarErroCampo(node, typeof e.motivo === "string" && e.motivo ? e.motivo : "Valor inválido.");
      if (!primeiro || state.ordemNos.indexOf(node) < state.ordemNos.indexOf(primeiro)) primeiro = node;
    });
    return { total: total, primeiro: primeiro };
  }

  async function tratarFalhaPost(res, opts) {
    var data = res.data || {};
    if (res.status === 404 || data.codigo === "NAO_ENCONTRADO") {
      renderErroTela(MSG_LINK_INVALIDO);
      return;
    }
    if (data.codigo === "PEDIDO_FECHADO") {
      await carregar({ forcarLeitura: true });
      return;
    }
    if (data.codigo === "PEDIDO_OCUPADO") {
      var msgOcupado = typeof data.motivo === "string" && data.motivo ? data.motivo : "Tente salvar de novo.";
      if (opts && opts.node && typeof opts.retry === "function") {
        mostrarAvisoCampo(opts.node, msgOcupado, opts.retry);
      } else {
        mostrarAviso(msgOcupado, opts && opts.retry);
      }
      return;
    }
    if (res.status === 429 || data.codigo === "LIMITE_TENTATIVAS") {
      mostrarAviso(MSG_MUITAS_TENTATIVAS, null);
      return;
    }
    if (res.status === 400 || data.codigo === "RESPOSTA_INVALIDA" || data.codigo === "RESPOSTA_INCOMPLETA") {
      var aplicados = aplicarErrosServidor(data);
      if (opts && opts.focar && aplicados.primeiro) focarNode(aplicados.primeiro);
      if (!aplicados.total) mostrarAviso(typeof data.motivo === "string" && data.motivo ? data.motivo : "Confira os campos e tente de novo.", null);
      return;
    }
    if (res.status === 413 || data.codigo === "CORPO_GRANDE") {
      mostrarAviso(typeof data.motivo === "string" && data.motivo ? data.motivo : "Respostas grandes demais.", null);
      return;
    }
    if (opts && typeof opts.retry === "function") {
      mostrarAviso(typeof data.motivo === "string" && data.motivo ? data.motivo : "Não foi possível salvar. Tente de novo.", opts.retry);
    } else {
      mostrarAviso("Não foi possível salvar. Tente de novo.", null);
    }
  }

  function salvarCampo(node) {
    if (!node || !podeEditar()) return Promise.resolve();
    var leitura = lerCampo(node);
    if (leitura.erro) {
      limparAvisoCampo(node);
      mostrarErroCampo(node, leitura.erro);
      return Promise.resolve();
    }
    var canon = canonicoDeLeitura(leitura);
    if (canon === node.salvo) return Promise.resolve();
    if (node.enviandoDraft) {
      node.pendenteDraft = true;
      return Promise.resolve();
    }
    limparAvisoCampo(node);
    node.enviandoDraft = true;
    node.pendenteDraft = false;
    var enviado = canon;
    if (node.secao === "ficha" && enviado !== "") node.jaRespondeu = true;
    var payload = {};
    payload[node.chave] = {};
    payload[node.chave][node.campoId] = valorParaEnvio(node, leitura);
    var sucesso = false;
    return (async function () {
      try {
        var res = await chamarResponder(payload, false);
        if (res.status === 200 && res.data && res.data.ok) {
          sucesso = true;
          node.salvo = enviado;
          if (podeEditar()) node.statusEl.textContent = "Salvo";
        } else {
          node.salvo = null;
          await tratarFalhaPost(res, { focar: false, node: node, retry: function () { return salvarCampo(node); } });
        }
      } catch (errRede) {
        node.salvo = null;
        mostrarAviso("Não foi possível salvar. Verifique sua internet e tente de novo.", function () { return salvarCampo(node); });
      } finally {
        node.enviandoDraft = false;
        if (node.pendenteDraft) {
          node.pendenteDraft = false;
          if (sucesso && podeEditar()) {
            var agora = lerCampo(node);
            if (!agora.erro && canonicoDeLeitura(agora) !== node.salvo) salvarCampo(node);
          }
        }
      }
    })();
  }

  async function enviarTudo() {
    if (!podeEditar() || state.enviando) return;
    limparAviso();
    state.ordemNos.forEach(function (node) { limparAvisoCampo(node); });
    var erros = [];
    state.ordemNos.forEach(function (node) {
      var leitura = lerCampo(node);
      if (leitura.erro) {
        mostrarErroCampo(node, leitura.erro);
        erros.push(node);
      } else if (leitura.vazio) {
        if (node.obrigatorio) {
          mostrarErroCampo(node, "Este campo é obrigatório.");
          erros.push(node);
        }
      }
    });
    state.ordemNos.forEach(function (node) {
      if (erros.indexOf(node) < 0) limparErroCampo(node);
    });
    if (erros.length) {
      focarNode(erros[0]);
      return;
    }

    var produtos = (state.pedido && Array.isArray(state.pedido.produtos)) ? state.pedido.produtos : [];
    var respostas = {};
    produtos.forEach(function (produto) {
      var p = produto && typeof produto === "object" ? produto : {};
      var chave = String(p.chave === null || p.chave === undefined ? "" : p.chave);
      var campos = Array.isArray(p.campos) ? p.campos : [];
      var obj = {};
      campos.forEach(function (campo) {
        if (!campo || typeof campo !== "object" || campo.id === null || campo.id === undefined) return;
        var node = acharNo(chave, campo.id);
        if (!node) return;
        var leitura = lerCampo(node);
        if (node.secao === "ficha" && leitura.vazio) {
          if (!node.jaRespondeu) return;
          obj[String(campo.id)] = null;
        } else {
          if (node.secao === "ficha") node.jaRespondeu = true;
          obj[String(campo.id)] = valorParaEnvio(node, leitura);
        }
      });
      respostas[chave] = obj;
    });

    state.enviando = true;
    var botao = document.getElementById("ps-enviar");
    if (botao) { botao.disabled = true; botao.textContent = "Enviando..."; }
    try {
      var res = await chamarResponder(respostas, true);
      if (res.status === 200 && res.data && res.data.ok && res.data.pedido) {
        var novo = res.data.pedido;
        if (!novo.status || novo.status === "aberto") novo = Object.assign({}, novo, { status: "respondido" });
        state.pedido = novo;
        renderPedido();
        return;
      }
      await tratarFalhaPost(res, { focar: true, retry: function () { return enviarTudo(); } });
      var b2 = document.getElementById("ps-enviar");
      if (b2) { b2.disabled = false; b2.textContent = "Enviar respostas"; }
    } catch (errRede) {
      mostrarAviso("Não foi possível enviar. Verifique sua internet e tente de novo.", function () { return enviarTudo(); });
      var b3 = document.getElementById("ps-enviar");
      if (b3) { b3.disabled = false; b3.textContent = "Enviar respostas"; }
    } finally {
      state.enviando = false;
    }
  }

  function lerToken() {
    try { return String(new URLSearchParams(window.location.search).get("token") || "").trim(); }
    catch (_) { return ""; }
  }

  function iniciar() {
    state.token = lerToken();
    if (!state.token) {
      renderErroTela(MSG_LINK_INVALIDO);
      return;
    }
    carregar();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
