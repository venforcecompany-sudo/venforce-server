// Portal/shopee-flash-sale.js — ofertas relâmpago Shopee LIVE (ShopFlashSale).
// Nunca exibe/loga token. Todo dado da API entra via textContent.
(function () {
  "use strict";

  var STORAGE_KEY = "vf-token";
  var API_BASE = "https://venforce-server.onrender.com";
  var FS_BASE = "/shopee/live/flash-sale";

  var token = localStorage.getItem(STORAGE_KEY);
  if (!token) { window.location.replace("index.html"); return; }

  var $ = function (id) { return document.getElementById(id); };
  // Guarda de geração (M1): cada seção tem o seu contador, e a troca de conta invalida
  // todas. Uma carga só é descartada por outra carga da MESMA seção ou por troca de conta.
  function novaCarga(k) { return { k: k, n: ++state.seq[k], c: state.contaGen }; }
  function vigente(t) { return t.n === state.seq[t.k] && t.c === state.contaGen; }
  var state = {
    contaGen: 0,
    aba: "ofertas",
    seq: { contas: 0, ofertas: 0, detalhe: 0, itens: 0, horarios: 0, janela: 0, base: 0, dup: 0, dupHorarios: 0, recServ: 0, recAcao: 0, recPrevia: 0, recHist: 0 },
    contas: [],
    contaId: null,
    ofertas: { lista: [], total: 0, offset: 0, limit: 20, type: 0 },
    detalhe: { aberto: false, flashSaleId: null, oferta: null, itens: [], modelos: [], total: 0, offset: 0, limit: 50, selecionados: {} },
    horarios: [],
    buscouHorarios: false,
    agenda: null,
    criandoOferta: null,
    // Recorrência (V1). porConta = rascunho por conta (o que está nos campos); servidor =
    // configuração salva, prévia e histórico da API de recorrência (RECORRENCIA-CONTRATO.md).
    rec: {
      porConta: {},
      servidor: null,
      janela: { ofertas: [], horarios: [], criterios: null, carregada: false, erro: null },
      base: { id: null, dados: null, carregando: false, erro: null },
      previaFiltro: "todos", diaSel: null,
    },
    dup: { origem: null, base: null, carregando: false, horarios: [], enviando: false },
  };

  var STATUS_OFERTA = { 0: "Excluída", 1: "Habilitada", 2: "Desabilitada", 3: "Rejeitada pelo sistema" };
  var TIPO_OFERTA = { 1: "Próxima", 2: "Em andamento", 3: "Encerrada" };
  var STATUS_ITEM = { 0: "Desabilitado", 1: "Habilitado", 2: "Excluído", 4: "Rejeitado pelo sistema", 5: "Rejeitado manualmente" };
  var TEXTO_PRECO_ESTOQUE = "Para mudar preço/estoque, desabilite e salve; depois reabilite com o novo valor.";

  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text != null) e.textContent = String(text);
    if (cls) e.className = cls;
    return e;
  }
  function limpar(node) { if (node) node.textContent = ""; }
  // Mensagem = vf-banner compacto do design system. tipo: err | ok | warn | info.
  var TOM_MSG = { err: "is-danger", ok: "is-success", warn: "is-warning", info: "is-info" };
  function msg(texto, tipo) {
    var d = el("div", texto, "vf-banner vf-banner--compact sfs-msg " + (TOM_MSG[tipo] || ""));
    if (tipo === "err") d.setAttribute("role", "alert");
    return d;
  }
  function btn(texto, variante) {
    var b = el("button", texto, "vf-btn vf-btn--sm vf-btn--" + (variante || "secondary"));
    b.type = "button";
    return b;
  }
  // Campo rotulado no padrão do design system (label.vf-field > rótulo + controle).
  function campo(rotulo, controle) {
    var l = el("label", null, "vf-field");
    l.appendChild(el("span", rotulo, "vf-field__label"));
    l.appendChild(controle);
    return l;
  }
  function inputNum(cls, min, step) {
    var i = document.createElement("input");
    i.type = "number";
    i.className = "vf-input vf-input--sm " + (cls || "");
    if (min != null) i.min = String(min);
    if (step != null) i.step = String(step);
    return i;
  }
  function selectSm() { var s = document.createElement("select"); s.className = "vf-select vf-select--sm"; return s; }

  // Miniatura do anúncio. A Shopee devolve em `image` o id da imagem (hash do CDN);
  // a URL é montada no CDN público da Shopee Brasil. Sem imagem ou se o CDN falhar,
  // fica o ícone neutro — nunca um quadrado vazio.
  var CDN_IMAGEM = "https://down-br.img.susercontent.com/file/";
  function urlImagem(id) {
    var s = String(id == null ? "" : id).trim();
    if (!s) return null;
    if (/^https:\/\//i.test(s)) return s;
    if (!/^[A-Za-z0-9_-]{6,120}$/.test(s)) return null;
    return CDN_IMAGEM + s + "_tn";
  }
  function thumb(imagemId, pequena) {
    var box = el("span", null, "sfs-thumb" + (pequena ? " sfs-thumb--sm" : ""));
    box.setAttribute("aria-hidden", "true");
    var u = urlImagem(imagemId);
    if (!u) { box.classList.add("is-vazia"); return box; }
    var img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", function () {
      // 1ª falha: tenta a imagem cheia (sem o sufixo de miniatura); 2ª: ícone neutro.
      if (/_tn$/.test(img.src)) { img.src = img.src.replace(/_tn$/, ""); return; }
      if (img.parentNode) img.parentNode.removeChild(img);
      box.classList.add("is-vazia");
    });
    img.src = u;
    box.appendChild(img);
    return box;
  }
  // Produto: miniatura + nome inteiro (quebra linha, nunca corta) + linha de apoio.
  function produto(imagemId, nome, sub, opts) {
    opts = opts || {};
    var d = el("div", null, "sfs-produto" + (opts.variacao ? " sfs-produto--variacao" : ""));
    if (!opts.variacao) d.appendChild(thumb(imagemId, opts.pequena));
    var info = el("div", null, "sfs-produto__info");
    info.appendChild(el("div", nome, "sfs-produto__nome"));
    if (sub) {
      var s = el("span", null, "sfs-sub");
      (Array.isArray(sub) ? sub : [sub]).forEach(function (p, i) {
        if (i) s.appendChild(document.createTextNode(" · "));
        if (p && p.mono) s.appendChild(el("span", p.mono, "vf-mono"));
        else s.appendChild(document.createTextNode(String(p)));
      });
      info.appendChild(s);
    }
    d.appendChild(info);
    return d;
  }
  function td(conteudo, cls, rotulo) {
    var c = el("td", null, cls || null);
    if (rotulo) c.setAttribute("data-label", rotulo);
    if (conteudo == null) return c;
    if (typeof conteudo === "string" || typeof conteudo === "number") c.textContent = String(conteudo);
    else c.appendChild(conteudo);
    return c;
  }
  function comSub(principal, sub) {
    var f = document.createDocumentFragment();
    f.appendChild(el("span", principal));
    if (sub) f.appendChild(el("span", sub, "sfs-sub"));
    return f;
  }
  function linhaVazia(corpo, colunas, texto) {
    var tr = el("tr");
    var c = el("td", texto, "sfs-vazio");
    c.colSpan = colunas;
    tr.appendChild(c);
    corpo.appendChild(tr);
  }
  // Preço promocional em destaque; original riscado + desconto embaixo. O preço "com
  // imposto" da Shopee só aparece quando difere do digitado (no Brasil costuma ser igual).
  function precoCelula(original, promo, comImposto) {
    var d = el("div", null, "sfs-preco");
    var p = promo == null || promo === "" ? null : Number(promo);
    var o = original == null || original === "" ? null : Number(original);
    d.appendChild(el("span", p == null || !isFinite(p) ? "—" : brl(p), "sfs-preco__promo num"));
    if (o != null && isFinite(o) && o > 0) {
      var linha = el("span", null, "sfs-preco__linha");
      linha.appendChild(el("span", brl(o), "sfs-riscado num"));
      if (p != null && isFinite(p) && p < o) linha.appendChild(el("span", "−" + pct(1 - p / o), "sfs-tag is-success"));
      d.appendChild(linha);
    }
    var t = comImposto == null || comImposto === "" ? null : Number(comImposto);
    if (t != null && isFinite(t) && p != null && Math.abs(t - p) >= 0.005) d.appendChild(el("span", "com imposto " + brl(t), "sfs-sub num"));
    return d;
  }
  // "qui 11/12/2026 · 00:00–23:59" (mesmo dia) ou "11/12 22:00 → 12/12 02:00".
  function fmtPeriodo(ini, fim) {
    var a = typeof ini === "number" && isFinite(ini) ? new Date(ini * 1000) : null;
    var b = typeof fim === "number" && isFinite(fim) ? new Date(fim * 1000) : null;
    if (!a || isNaN(a.getTime())) return "—";
    var hm = function (d) { return pad2(d.getHours()) + ":" + pad2(d.getMinutes()); };
    var dia = function (d) { return pad2(d.getDate()) + "/" + pad2(d.getMonth() + 1); };
    if (!b || isNaN(b.getTime())) return WD[a.getDay()] + " " + dia(a) + "/" + a.getFullYear() + " · " + hm(a);
    if (a.toDateString() === b.toDateString()) return WD[a.getDay()] + " " + dia(a) + "/" + a.getFullYear() + " · " + hm(a) + "–" + hm(b);
    return dia(a) + " " + hm(a) + " → " + dia(b) + " " + hm(b);
  }
  function addOption(sel, valor, texto) {
    var o = document.createElement("option");
    o.value = valor;
    o.textContent = texto;
    sel.appendChild(o);
  }

  function idNumero(v) {
    var s = String(v == null ? "" : v).trim();
    if (!s || !/^\d+$/.test(s)) return null;
    var n = Number(s);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  function fmtTs(sec) {
    if (typeof sec !== "number" || !isFinite(sec)) return "—";
    var d = new Date(sec * 1000);
    return isNaN(d.getTime()) ? "—" : d.toLocaleString("pt-BR");
  }
  // Lista: dd/mm/aaaa hh:mm, sem segundos (o detalhe continua com fmtTs completo).
  function fmtCurto(sec) {
    if (typeof sec !== "number" || !isFinite(sec)) return "—";
    var d = new Date(sec * 1000);
    if (isNaN(d.getTime())) return "—";
    return pad2(d.getDate()) + "/" + pad2(d.getMonth() + 1) + "/" + d.getFullYear() + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function paraInputLocal(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function inputParaSegundos(v) {
    var d = new Date(v);
    return isNaN(d.getTime()) ? null : Math.floor(d.getTime() / 1000);
  }
  // Estado por FORMA + texto (vf-status), nunca só cor.
  var TOM_TIPO = { 1: "is-info", 2: "is-success", 3: "is-empty" };
  var TOM_STATUS_OFERTA = { 0: "", 1: "is-success", 2: "", 3: "is-danger" };
  var TOM_STATUS_ITEM = { 0: "is-empty", 1: "is-success", 2: "is-empty", 4: "is-danger", 5: "is-danger" };
  function statusEl(texto, tom) { return el("span", texto, "vf-status " + (tom || "")); }
  function textoStatusOferta(s) { return STATUS_OFERTA[s] || (s == null ? "—" : "Status " + s); }
  function textoTipoOferta(t) { return TIPO_OFERTA[t] || (t == null ? "—" : "Tipo " + t); }
  function textoStatusItem(s) { return STATUS_ITEM[s] || (s == null ? "—" : "Status " + s); }
  function duasCasas(n) {
    var c = n * 100;
    return Math.abs(c - Math.round(c)) < 1e-6;
  }
  function rotuloConta(id) {
    var c = state.contas.filter(function (x) { return Number(x.clienteContaId) === Number(id); })[0];
    if (!c) return "conta " + id;
    var shopId = c.grant && c.grant.shopId;
    return (c.cliente || "Cliente") + " — " + (c.conta || "Conta") + (shopId ? " (" + shopId + ")" : "");
  }

  function textosUnqualified(cond) {
    var lista = [];
    if (!cond) return lista;
    var arr = Array.isArray(cond) ? cond : [cond];
    arr.forEach(function (c) {
      if (!c) return;
      var t = c.unqualified_msg ? String(c.unqualified_msg) : "";
      if (c.unqualified_code != null && t) t = "[" + c.unqualified_code + "] " + t;
      if (t) lista.push(t);
    });
    return lista;
  }
  function textoMotivo(obj) {
    var partes = [];
    if (obj && obj.reject_reason) partes.push(String(obj.reject_reason));
    textosUnqualified(obj && obj.unqualified_conditions).forEach(function (m) { partes.push(m); });
    return partes.length ? partes.join(" · ") : "—";
  }

  async function api(path, opts) {
    opts = opts || {};
    var res;
    try {
      res = await fetch(API_BASE + path, {
        method: opts.method || "GET",
        headers: Object.assign({ Authorization: "Bearer " + token }, opts.body ? { "Content-Type": "application/json" } : {}),
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
    } catch (e) {
      return { ok: false, httpStatus: 0, erro: "Falha de rede ao falar com o servidor." };
    }
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (res.status === 401) {
      return { ok: false, httpStatus: 401, erro: "Sessão expirada. Entre novamente no Portal." };
    }
    if (res.status === 403) {
      return { ok: false, httpStatus: 403, erro: "Acesso negado a esta tela." };
    }
    if (!data) return { ok: false, httpStatus: res.status, erro: "Resposta inválida do servidor (HTTP " + res.status + ")." };
    data.httpStatus = res.status;
    if (!res.ok && data.ok !== false) data.ok = false;
    return data;
  }

  function erroTexto(r) {
    r = r || {};
    var t = (r.code ? "[" + r.code + "] " : "") + (r.erro || "Erro desconhecido.");
    if (r.causa) t += " Causa: " + r.causa + ".";
    if (r.shopeeError) t += " Shopee: " + r.shopeeError + ".";
    if (r.shopeeMensagem) t += " Mensagem Shopee: " + r.shopeeMensagem + ".";
    if (r.shopeeRequestId) t += " request_id: " + r.shopeeRequestId + ".";
    if (r.gatewayCode) t += " Gateway: " + r.gatewayCode + ".";
    if (r.dica) t += " Dica: " + r.dica;
    if (Array.isArray(r.faltando) && r.faltando.length) t += " Faltando: " + r.faltando.join(", ") + ".";
    return t;
  }

  function renderResultado(container, r, prefixo) {
    prefixo = prefixo || "";
    if (!r || r.ok !== true) {
      container.appendChild(msg(prefixo + erroTexto(r), "err"));
      return;
    }
    container.appendChild(msg(prefixo + "Operação concluída." + (r.shopeeRequestId ? " request_id: " + r.shopeeRequestId + "." : ""), "ok"));
    if (r.aviso) container.appendChild(msg("Aviso da Shopee: " + r.aviso, "warn"));
    var falhas = r.dados && Array.isArray(r.dados.failed_items) ? r.dados.failed_items : [];
    if (falhas.length) {
      var box = msg("Itens não aceitos pela Shopee:", "warn");
      var ul = el("ul");
      falhas.forEach(function (f) {
        var li = el("li");
        var ref = "item_id " + (f.item_id == null ? "—" : f.item_id);
        if (f.model_id != null && Number(f.model_id) !== 0) ref += ", model_id " + f.model_id;
        li.appendChild(el("div", ref + ": " + (f.err_msg || "sem mensagem")));
        textosUnqualified(f.unqualified_conditions).forEach(function (t) {
          li.appendChild(el("div", "• " + t, "sfs-sub"));
        });
        ul.appendChild(li);
      });
      box.appendChild(ul);
      container.appendChild(box);
    }
  }

  // ---------- Conta (vem SÓ da sidebar) ----------
  // Escopo CONTA no Shell V3 (data-vf-scope="account"): cliente e loja são escolhidos na
  // sidebar e chegam por window.VF.context / evento DOM `vf:context`, como em Ads e
  // Automações. A tela não tem seletor próprio. O clienteContaId do contexto é o MESMO id
  // das rotas /shopee/live/flash-sale/contas/:contaId. O vf-context lista contas de
  // qualquer marketplace e não conhece o grant Shopee LIVE, então a tela valida sozinha:
  // marketplace "shopee" (getAccountMeta) + grant LIVE ativo
  // (GET /shopee/live/flash-sale/contas/:contaId/autorizacao, usado só para validar
  // e rotular — nunca para escolher conta).
  var autorizacoesPromessas = {};
  function autorizacaoDaConta(contaId) {
    if (!autorizacoesPromessas[contaId]) {
      autorizacoesPromessas[contaId] = api(FS_BASE + "/contas/" + contaId + "/autorizacao");
    }
    return autorizacoesPromessas[contaId];
  }

  function lerContexto() {
    var vc = window.VF && window.VF.context;
    if (!vc) return { pronto: false, id: null, meta: null, cliente: null };
    var estado = typeof vc.getState === "function" ? vc.getState() : "READY";
    var ctx = typeof vc.getContext === "function" ? vc.getContext() : null;
    var meta = typeof vc.getAccountMeta === "function" ? vc.getAccountMeta() : null;
    var snap = typeof vc.getSnapshot === "function" ? vc.getSnapshot() : null;
    var cliente = snap && snap.cliente && snap.cliente.nome ? String(snap.cliente.nome) : null;
    return {
      pronto: estado === "READY",
      id: ctx && ctx.clienteContaId ? Number(ctx.clienteContaId) : null,
      meta: meta,
      cliente: cliente,
    };
  }

  function mostrarConteudo(sim) { $("conteudoLoja").hidden = !sim; }
  function avisoLoja(texto, tipo) {
    limpar($("avisoTopo"));
    if (texto) $("avisoTopo").appendChild(msg(texto, tipo || "warn"));
  }

  // Guarda por chave: `vf:context` também dispara por motivos que não trocam a conta.
  var chaveContexto = Symbol("contexto-nao-aplicado");
  function aoMudarContexto() {
    var c = lerContexto();
    var chave = c.pronto && c.id ? c.id + ":" + (c.meta ? c.meta.marketplace : "") : "";
    if (chave === chaveContexto) return;
    chaveContexto = chave;
    validarConta(c);
  }

  async function validarConta(c) {
    // definirConta(null) ANTES da guarda: ele incrementa contaGen, e a guarda criada antes
    // disso ficaria vencida — a troca direta entre duas lojas Shopee travava em "Verificando".
    definirConta(null);
    var g = novaCarga("contas");
    mostrarConteudo(false);
    $("lojaRotulo").textContent = "Crie, acompanhe e repita as ofertas relâmpago da loja.";
    if (!c.pronto || !c.id) { avisoLoja(""); return; } // o Shell mostra o estado do contexto
    if (!c.meta || c.meta.marketplace !== "shopee") {
      avisoLoja("Esta conta não é uma loja Shopee. Escolha uma operação Shopee na barra lateral para operar ofertas relâmpago.", "warn");
      return;
    }
    avisoLoja("Verificando a autorização Shopee desta loja…", "warn");
    var r = await autorizacaoDaConta(c.id);
    if (!vigente(g)) return;
    if (!r.ok) {
      delete autorizacoesPromessas[c.id]; // permite tentar de novo na próxima troca
      avisoLoja(erroTexto(r), "err");
      if (r.httpStatus === 401) setTimeout(function () { window.location.replace("index.html"); }, 2500);
      return;
    }
    state.contas = [{
      clienteContaId: c.id,
      cliente: c.cliente || null,
      conta: c.meta && c.meta.nome ? c.meta.nome : null,
      grant: { status: r.grantStatus || null },
    }];
    if (r.autorizada !== true) {
      avisoLoja("Esta loja Shopee não está autorizada na API LIVE (sem grant ativo). Autorize a loja antes de operar ofertas relâmpago.", "warn");
      return;
    }
    limpar($("avisoTopo"));
    $("lojaRotulo").textContent = "Loja " + rotuloConta(c.id) + ". Crie, acompanhe e repita as ofertas relâmpago.";
    mostrarConteudo(true);
    definirConta(c.id);
  }

  function definirConta(id) {
    var novo = id == null ? null : id;
    if (state.contaId === novo) return;
    state.contaGen++;
    state.contaId = novo;
    fecharDetalhe();
    fecharCriar();
    $("btnNovaOferta").disabled = !novo;
    state.horarios = [];
    state.buscouHorarios = false;
    limpar($("listaHorarios"));
    limpar($("avisoHorarios"));
    limpar($("avisoOfertas"));
    state.ofertas.offset = 0;
    fecharDuplicar();
    reiniciarRecorrencia();
    if (novo) {
      state.ofertas.lista = [];
      state.ofertas.total = 0;
      renderOfertas();
      carregarOfertas(true);
      carregarJanela();
      var cfg = configDaConta();
      if (cfg.baseId) carregarBase(cfg.baseId);
      carregarRecServidor();
      carregarHistorico();
    } else {
      state.ofertas.lista = [];
      state.ofertas.total = 0;
      renderOfertas();
      atualizaBotoesOfertas();
    }
  }

  // ---------- Ofertas ----------
  async function carregarOfertas(limparAviso) {
    if (!state.contaId) { renderOfertas(); atualizaBotoesOfertas(); return; }
    var g = novaCarga("ofertas");
    var conta = state.contaId;
    var o = state.ofertas;
    if (limparAviso) limpar($("avisoOfertas"));
    $("ofertasInfo").textContent = "Carregando…";
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas?type=" + o.type + "&offset=" + o.offset + "&limit=" + o.limit);
    if (!vigente(g)) return;
    if (!r.ok) {
      $("avisoOfertas").appendChild(msg(erroTexto(r), "err"));
      o.lista = [];
      o.total = 0;
      renderOfertas();
      atualizaBotoesOfertas();
      return;
    }
    var dados = r.dados || {};
    o.lista = Array.isArray(dados.flash_sale_list) ? dados.flash_sale_list : [];
    o.total = Number(dados.total_count) || 0;
    if (o.offset > 0 && o.offset >= o.total) {
      o.offset = Math.max(0, o.offset - o.limit);
      await carregarOfertas(false);
      return;
    }
    if (r.aviso) $("avisoOfertas").appendChild(msg("Aviso da Shopee: " + r.aviso, "warn"));
    renderOfertas();
    atualizaBotoesOfertas();
    atualizarPainel(); // o seletor de oferta-base usa a página atual da lista
  }

  function atualizaBotoesOfertas() {
    var o = state.ofertas;
    var ini = o.total ? o.offset + 1 : 0;
    var fim = Math.min(o.offset + o.limit, o.total);
    $("ofertasInfo").textContent = !state.contaId ? "" : (o.total ? ini + "–" + fim + " de " + o.total : "Nenhuma oferta");
    $("tabOfertasTotal").hidden = !state.contaId || !o.total;
    $("tabOfertasTotal").textContent = String(o.total || 0);
    $("btnOfertasAnterior").disabled = o.offset <= 0;
    $("btnOfertasProxima").disabled = o.offset + o.limit >= o.total || o.offset + o.limit > 1000;
  }

  function renderOfertas() {
    var corpo = $("corpoOfertas");
    limpar(corpo);
    var o = state.ofertas;
    if (!state.contaId) { linhaVazia(corpo, 7, "Selecione uma conta para ver as ofertas."); return; }
    if (!o.lista.length) { linhaVazia(corpo, 7, "Nenhuma oferta encontrada neste filtro."); return; }
    var contaDaLista = state.contaId;
    o.lista.forEach(function (of) {
      var tr = el("tr");
      tr.setAttribute("data-fs", String(of.flash_sale_id));
      if (state.rec.base.id != null && Number(of.flash_sale_id) === Number(state.rec.base.id)) tr.className = "is-base";
      var oferta = document.createDocumentFragment();
      oferta.appendChild(el("div", fmtPeriodo(Number(of.start_time), Number(of.end_time)), "sfs-oferta__periodo"));
      var idl = el("span", null, "sfs-sub");
      idl.appendChild(document.createTextNode("ID "));
      idl.appendChild(el("span", of.flash_sale_id, "vf-mono"));
      oferta.appendChild(idl);
      tr.appendChild(td(oferta, null, "Oferta"));
      tr.appendChild(td(celulaSituacao(of), null, "Situação"));
      tr.appendChild(td((of.enabled_item_count == null ? "—" : of.enabled_item_count) + " / " + (of.item_count == null ? "—" : of.item_count), "num", "Itens ativos"));
      tr.appendChild(td(of.remindme_count == null ? "—" : String(of.remindme_count), "num", "Lembretes"));
      tr.appendChild(td(of.click_count == null ? "—" : String(of.click_count), "num", "Cliques"));
      tr.appendChild(celulaRecorrencia(of));
      var box = el("div", null, "sfs-acoes-linha");
      var bd = btn("Detalhe", "secondary");
      bd.addEventListener("click", function () { abrirDetalhe(Number(of.flash_sale_id)); });
      box.appendChild(bd);
      var bdup = btn("Duplicar", "ghost");
      bdup.setAttribute("data-acao", "duplicar");
      bdup.disabled = !(Number(of.item_count) > 0) || Number(of.status) === 0;
      if (bdup.disabled) bdup.title = "Oferta sem itens ou excluída: nada a copiar.";
      bdup.addEventListener("click", function () { abrirDuplicar(of); });
      box.appendChild(bdup);
      // Lixeira direta: mesma regra do botão "Excluir oferta" do Detalhe (futura, status 1/2).
      if (Number(of.type) === 1 && (Number(of.status) === 1 || Number(of.status) === 2)) {
        box.appendChild(botaoExcluirLinha(of, contaDaLista));
      }
      tr.appendChild(td(box, "sfs-col-acoes"));
      corpo.appendChild(tr);
    });
  }

  var SVG_NS = "http://www.w3.org/2000/svg";
  function iconeLixeira() {
    if (typeof document.createElementNS !== "function") return null;
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6", "M10 11v6", "M14 11v6"].forEach(function (d) {
      var p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    });
    return svg;
  }

  // Botão de lixeira da linha: reaproveita excluirOferta (confirmação + digitação do ID).
  function botaoExcluirLinha(of, contaDaLista) {
    var b = el("button", null, "vf-btn vf-btn--sm vf-btn--ghost vf-btn--icon sfs-perigo");
    b.type = "button";
    b.setAttribute("data-acao", "excluir");
    b.setAttribute("aria-label", "Excluir oferta");
    b.title = "Excluir oferta " + of.flash_sale_id;
    var ic = iconeLixeira();
    if (ic) b.appendChild(ic); else b.textContent = "🗑";
    b.addEventListener("click", function () {
      // Lista desatualizada (conta trocada depois da renderização): não exclui nada.
      if (state.contaId == null || state.contaId !== contaDaLista) return;
      excluirOferta(of, b, $("avisoOfertas"));
    });
    return b;
  }

  // Situação = fase da oferta (próxima/em andamento/encerrada) + estado só quando foge do normal.
  function celulaSituacao(of) {
    var box = el("div", null, "sfs-situacao");
    box.appendChild(statusEl(textoTipoOferta(of.type), TOM_TIPO[of.type]));
    if (Number(of.status) !== 1) box.appendChild(el("span", textoStatusOferta(of.status), "sfs-tag " + (Number(of.status) === 3 ? "is-danger" : "")));
    return box;
  }

  async function alterarStatusOferta(flashSaleId, status, btn, avisoEl) {
    if (!state.contaId) return;
    if (status === 2 && !window.confirm("Desabilitar esta oferta desabilita todos os itens dela. Continuar?")) return;
    var g = state.contaGen;
    var conta = state.contaId;
    var rotulo = "Conta: " + rotuloConta(conta) + ". ";
    avisoEl = avisoEl || $("avisoOfertas");
    if (btn) btn.disabled = true;
    limpar(avisoEl);
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + flashSaleId + "/status", {
      method: "POST",
      body: { status: status },
    });
    if (btn) btn.disabled = false;
    if (g !== state.contaGen) return;
    renderResultado(avisoEl, r, rotulo);
    await carregarOfertas(false);
    if (state.detalhe.aberto && Number(state.detalhe.flashSaleId) === Number(flashSaleId)) await carregarDetalhe();
  }

  async function excluirOferta(of, btn, avisoEl) {
    if (!state.contaId) return;
    var id = Number(of.flash_sale_id);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    avisoEl = avisoEl || $("avisoOfertas");
    if (!window.confirm("Excluir a oferta " + id + "? Esta ação não pode ser desfeita.")) return;
    var digitado = window.prompt("Para confirmar, digite o flash_sale_id exato:\n" + id);
    if (digitado == null) return;
    if (String(digitado).trim() !== String(id)) {
      avisoEl.appendChild(msg("Exclusão cancelada: o flash_sale_id digitado não confere.", "warn"));
      return;
    }
    var g = state.contaGen;
    var conta = state.contaId;
    var rotulo = "Conta: " + rotuloConta(conta) + ". ";
    if (btn) btn.disabled = true;
    limpar(avisoEl);
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + id + "/excluir", {
      method: "POST",
      body: { confirmar: true },
    });
    if (btn) btn.disabled = false;
    if (g !== state.contaGen) return;
    if (r.ok && state.detalhe.aberto && Number(state.detalhe.flashSaleId) === id) {
      fecharDetalhe(); // o resultado vai para a lista, que é o que fica visível
      avisoEl = $("avisoOfertas");
      limpar(avisoEl);
    }
    renderResultado(avisoEl, r, rotulo);
    await carregarOfertas(false);
  }

  // ---------- Detalhe ----------
  async function abrirDetalhe(flashSaleId) {
    var id = Number(flashSaleId);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    state.seq.detalhe++; state.seq.itens++;
    state.detalhe.aberto = true;
    state.detalhe.flashSaleId = id;
    state.detalhe.oferta = null;
    state.detalhe.itens = [];
    state.detalhe.modelos = [];
    state.detalhe.total = 0;
    state.detalhe.offset = 0;
    state.detalhe.selecionados = {};
    abrirDrawer("cardDetalhe");
    $("detalheId").textContent = String(id);
    $("detalheSub").textContent = "";
    $("btnDetalheDuplicar").hidden = true;
    limpar($("detalheCabecalho"));
    limpar($("avisoDetalhe"));
    limpar($("corpoItens"));
    $("itensInfo").textContent = "Carregando…";
    fecharFormEdicao();
    fecharFormAdd();
    await carregarDetalhe();
  }

  // ---------- Drawers (um por vez, backdrop compartilhado, Esc fecha) ----------
  var drawerAberto = null;
  var origemFoco = null;
  function fecharDrawerAtual() {
    var f = { cardDetalhe: fecharDetalhe, cardCriar: fecharCriar, cardDuplicar: fecharDuplicar }[drawerAberto];
    if (f) f();
  }
  function abrirDrawer(id) {
    if (drawerAberto && drawerAberto !== id) fecharDrawerAtual();
    var d = $(id);
    if (drawerAberto !== id) origemFoco = document.activeElement;
    d.hidden = false;
    void d.offsetWidth; // aplica o estado fechado antes de animar a entrada
    d.classList.add("is-open");
    $("sfsBackdrop").classList.add("is-open");
    drawerAberto = id;
    if (typeof d.focus === "function") d.focus({ preventScroll: true });
  }
  function esconderDrawer(id) {
    var d = $(id);
    if (!d) return;
    d.classList.remove("is-open");
    d.hidden = true;
    if (drawerAberto === id) {
      drawerAberto = null;
      $("sfsBackdrop").classList.remove("is-open");
      if (origemFoco && document.contains(origemFoco) && typeof origemFoco.focus === "function") origemFoco.focus({ preventScroll: true });
      origemFoco = null;
    }
  }

  async function carregarDetalhe() {
    var d = state.detalhe;
    if (!d.aberto || !d.flashSaleId || !state.contaId) return;
    var g = novaCarga("detalhe");
    var r = await api(FS_BASE + "/contas/" + state.contaId + "/ofertas/" + d.flashSaleId);
    if (!vigente(g)) return;
    if (!r.ok) {
      limpar($("detalheCabecalho"));
      $("avisoDetalhe").appendChild(msg(erroTexto(r), "err"));
      return;
    }
    d.oferta = r.dados || {};
    renderDetalheCabecalho();
    renderDetalheBotoes();
    await carregarItens();
  }

  function renderDetalheCabecalho() {
    var of = state.detalhe.oferta || {};
    var box = $("detalheCabecalho");
    limpar(box);
    $("detalheId").textContent = of.flash_sale_id == null ? "—" : String(of.flash_sale_id);
    $("detalheSub").textContent = fmtPeriodo(Number(of.start_time), Number(of.end_time));
    function item(rotulo, valor, mono) {
      var d = el("div", null, "sfs-resumo__item");
      d.appendChild(el("span", rotulo, "sfs-resumo__rotulo"));
      var v = el("span", null, "sfs-resumo__valor" + (mono ? " vf-mono" : ""));
      if (valor && valor.nodeType) v.appendChild(valor); else v.textContent = valor == null || valor === "" ? "—" : String(valor);
      d.appendChild(v);
      box.appendChild(d);
    }
    item("Início", fmtTs(Number(of.start_time)));
    item("Fim", fmtTs(Number(of.end_time)));
    item("Situação", statusEl(textoTipoOferta(of.type), TOM_TIPO[of.type]));
    item("Status na Shopee", statusEl(textoStatusOferta(of.status), TOM_STATUS_OFERTA[of.status]));
    item("Itens ativos", (of.enabled_item_count == null ? "—" : of.enabled_item_count) + " de " + (of.item_count == null ? "—" : of.item_count));
    item("Horário (timeslot)", of.timeslot_id == null ? "—" : of.timeslot_id, true);
  }

  function renderDetalheBotoes() {
    var of = state.detalhe.oferta || {};
    var podeEditar = of.status === 1 || of.status === 2;
    var bs = $("btnDetalheStatus");
    if (podeEditar) {
      bs.hidden = false;
      bs.textContent = of.status === 1 ? "Desabilitar" : "Habilitar";
    } else {
      bs.hidden = true;
      bs.textContent = "";
    }
    $("btnDetalheExcluir").hidden = !(of.type === 1 && podeEditar);
    $("btnDetalheDuplicar").hidden = !(Number(of.item_count) > 0) || Number(of.status) === 0;
  }

  async function carregarItens() {
    var d = state.detalhe;
    if (!d.aberto || !d.flashSaleId || !state.contaId) return;
    var g = novaCarga("itens");
    var conta = state.contaId;
    d.selecionados = {};
    $("itensInfo").textContent = "Carregando…";
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + d.flashSaleId + "/itens?offset=" + d.offset + "&limit=" + d.limit);
    if (!vigente(g)) return;
    if (!r.ok) {
      $("avisoDetalhe").appendChild(msg(erroTexto(r), "err"));
      d.itens = [];
      d.modelos = [];
      d.total = 0;
      renderItens();
      atualizaBotoesItens();
      return;
    }
    var dados = r.dados || {};
    d.itens = Array.isArray(dados.item_info) ? dados.item_info : [];
    d.modelos = Array.isArray(dados.models) ? dados.models : [];
    d.total = Number(dados.total_count) || 0;
    if (d.offset > 0 && d.offset >= d.total) {
      d.offset = Math.max(0, d.offset - d.limit);
      await carregarItens();
      return;
    }
    if (r.aviso) $("avisoDetalhe").appendChild(msg("Aviso da Shopee: " + r.aviso, "warn"));
    renderItens();
    atualizaBotoesItens();
  }

  function atualizaBotoesItens() {
    var d = state.detalhe;
    var of = d.oferta || {};
    var podeEditar = of.status === 1 || of.status === 2;
    var n = Object.keys(d.selecionados).length;
    $("btnRemoverItens").disabled = n === 0 || !podeEditar;
    $("btnRemoverItens").textContent = "Remover selecionados" + (n ? " (" + n + ")" : "");
    var ini = d.total ? d.offset + 1 : 0;
    var fim = Math.min(d.offset + d.limit, d.total);
    $("itensInfo").textContent = d.total ? "Itens " + ini + "–" + fim + " de " + d.total : "Nenhum item";
    $("btnItensAnterior").disabled = d.offset <= 0;
    $("btnItensProxima").disabled = d.offset + d.limit >= d.total || d.offset + d.limit > 1000;
    $("btnAbrirAdd").disabled = !d.flashSaleId || !podeEditar;
  }

  function faixaPreco(lista, campo) {
    var v = lista.map(function (m) { return Number(m[campo]); }).filter(function (n) { return isFinite(n) && n > 0; });
    if (!v.length) return null;
    return { min: Math.min.apply(null, v), max: Math.max.apply(null, v) };
  }
  function somaCampo(lista, campo) {
    var v = lista.map(function (m) { return m[campo]; }).filter(function (x) { return x != null && x !== "" && isFinite(Number(x)); });
    return v.length ? v.reduce(function (s, x) { return s + Number(x); }, 0) : null;
  }
  function celulaStatusItem(st, obj) {
    var f = document.createDocumentFragment();
    f.appendChild(statusEl(textoStatusItem(st), TOM_STATUS_ITEM[st]));
    var mot = textoMotivo(obj);
    if (mot !== "—") f.appendChild(el("span", mot, "sfs-sub"));
    return f;
  }
  function celulaEstoque(campanha, saldo) {
    return comSub(campanha == null ? "—" : String(campanha), saldo == null ? null : "de " + saldo + " em estoque");
  }

  function renderItens() {
    var corpo = $("corpoItens");
    limpar(corpo);
    var d = state.detalhe;
    var of = d.oferta || {};
    var podeEditar = of.status === 1 || of.status === 2;
    if (!d.itens.length) {
      linhaVazia(corpo, 7, "Nenhum item nesta oferta.");
      $("chkTodosItens").checked = false;
      $("chkTodosItens").indeterminate = false;
      return;
    }
    d.itens.forEach(function (item) {
      var itemId = Number(item.item_id);
      var modelos = d.modelos.filter(function (m) { return Number(m.item_id) === itemId; });
      var tr = el("tr");

      var lc = el("label", null, "vf-check");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!d.selecionados[itemId];
      cb.setAttribute("aria-label", "Selecionar " + (item.item_name || "item " + itemId));
      cb.addEventListener("change", function () {
        if (cb.checked) d.selecionados[itemId] = true;
        else delete d.selecionados[itemId];
        atualizaBotoesItens();
        sincronizaChkTodos();
      });
      lc.appendChild(cb);
      tr.appendChild(td(lc, "sfs-col-chk"));

      var sub = [{ mono: "ID " + itemId }];
      if (modelos.length) sub.push(modelos.length + (modelos.length === 1 ? " variação" : " variações"));
      tr.appendChild(td(produto(item.image, item.item_name || "(sem nome)", sub), "sfs-col-produto"));

      if (modelos.length) {
        // Anúncio com variação: a linha-mãe resume as variações (faixa de preço, soma do estoque).
        var fp = faixaPreco(modelos, "input_promotion_price");
        var precoTxt = !fp ? "—" : fp.min === fp.max ? brl(fp.min) : brl(fp.min) + " – " + brl(fp.max);
        tr.appendChild(td(comSub(precoTxt, "ver variações"), "num", "Preço promocional"));
        tr.appendChild(td(celulaEstoque(somaCampo(modelos, "campaign_stock"), somaCampo(modelos, "stock")), "num", "Estoque na oferta"));
        tr.appendChild(td(comSub(item.purchase_limit == null ? "—" : String(item.purchase_limit), "por comprador"), "num", "Limite"));
        var ativas = modelos.filter(function (m) { return Number(m.status) === 1; }).length;
        var fs = document.createDocumentFragment();
        fs.appendChild(statusEl(ativas + " de " + modelos.length + " ativas", ativas ? "is-success" : "is-empty"));
        if (textoMotivo(item) !== "—") fs.appendChild(el("span", textoMotivo(item), "sfs-sub"));
        tr.appendChild(td(fs, null, "Status"));
      } else {
        tr.appendChild(td(precoCelula(item.original_price, item.input_promotion_price, item.promotion_price_with_tax), "num", "Preço promocional"));
        tr.appendChild(td(celulaEstoque(item.campaign_stock, item.stock), "num", "Estoque na oferta"));
        tr.appendChild(td(comSub(item.purchase_limit == null ? "—" : String(item.purchase_limit), "por comprador"), "num", "Limite"));
        tr.appendChild(td(celulaStatusItem(item.item_status, item), null, "Status"));
      }

      var tda = td(null, "sfs-col-acoes");
      if (podeEditar) {
        var be = btn("Editar", "secondary");
        be.addEventListener("click", function () { abrirFormEdicao(item, modelos); });
        tda.appendChild(be);
      }
      tr.appendChild(tda);
      corpo.appendChild(tr);

      modelos.forEach(function (m) {
        var trm = el("tr", null, "is-variacao");
        trm.appendChild(td(null, "sfs-col-chk"));
        trm.appendChild(td(produto(null, m.model_name || "(sem nome)", [{ mono: "Variação " + m.model_id }], { variacao: true }), "sfs-col-produto"));
        trm.appendChild(td(precoCelula(m.original_price, m.input_promotion_price, m.promotion_price_with_tax), "num", "Preço promocional"));
        trm.appendChild(td(celulaEstoque(m.campaign_stock, m.stock), "num", "Estoque na oferta"));
        trm.appendChild(td(m.purchase_limit == null ? "" : String(m.purchase_limit), "num", m.purchase_limit == null ? null : "Limite"));
        trm.appendChild(td(celulaStatusItem(m.status, m), null, "Status"));
        trm.appendChild(td(null, "sfs-col-acoes"));
        corpo.appendChild(trm);
      });
    });
    sincronizaChkTodos();
  }

  function sincronizaChkTodos() {
    var d = state.detalhe;
    var total = d.itens.length;
    var marcados = d.itens.filter(function (it) { return d.selecionados[Number(it.item_id)]; }).length;
    $("chkTodosItens").checked = total > 0 && marcados === total;
    $("chkTodosItens").indeterminate = marcados > 0 && marcados < total;
  }

  function fecharDetalhe() {
    state.seq.detalhe++; state.seq.itens++;
    state.detalhe.aberto = false;
    state.detalhe.flashSaleId = null;
    state.detalhe.oferta = null;
    state.detalhe.itens = [];
    state.detalhe.modelos = [];
    state.detalhe.total = 0;
    state.detalhe.offset = 0;
    state.detalhe.selecionados = {};
    esconderDrawer("cardDetalhe");
    limpar($("detalheCabecalho"));
    limpar($("avisoDetalhe"));
    limpar($("corpoItens"));
    fecharFormEdicao();
    fecharFormAdd();
  }

  // ---------- Remover itens ----------
  async function removerItensSelecionados(btn) {
    var d = state.detalhe;
    if (!state.contaId || !d.flashSaleId) return;
    var ids = Object.keys(d.selecionados).map(Number).filter(function (n) { return Number.isSafeInteger(n) && n > 0; });
    if (!ids.length) return;
    if (ids.length > 50) {
      $("avisoDetalhe").appendChild(msg("Selecione no máximo 50 itens por exclusão.", "err"));
      return;
    }
    if (!window.confirm("Remover " + ids.length + " item(ns) desta oferta? Os modelos desses itens também serão removidos.")) return;
    var digitado = window.prompt("Para confirmar, digite EXCLUIR:");
    if (digitado == null) return;
    if (String(digitado).trim() !== "EXCLUIR") {
      $("avisoDetalhe").appendChild(msg("Exclusão cancelada: digite EXCLUIR para confirmar.", "warn"));
      return;
    }
    var g = state.contaGen;
    var conta = state.contaId;
    var fsId = d.flashSaleId;
    var rotulo = "Conta: " + rotuloConta(conta) + ". ";
    btn.disabled = true;
    limpar($("avisoDetalhe"));
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + fsId + "/itens/excluir", {
      method: "POST",
      body: { itemIds: ids, confirmar: true },
    });
    btn.disabled = false;
    if (g !== state.contaGen) return;
    renderResultado($("avisoDetalhe"), r, rotulo);
    if (r.ok) d.selecionados = {};
    await carregarItens();
    await carregarOfertas(false);
  }

  // ---------- Adicionar itens (rota 7) ----------
  function abrirFormAdd() {
    if (!state.detalhe.flashSaleId) return;
    $("formAdicionar").hidden = false;
    if (!$("linhasItens").children.length) adicionarLinhaItem();
    limpar($("avisoAdd"));
    if (typeof $("formAdicionar").scrollIntoView === "function") {
      $("formAdicionar").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }
  function fecharFormAdd() {
    $("formAdicionar").hidden = true;
    limpar($("linhasItens"));
    limpar($("avisoAdd"));
  }

  function adicionarLinhaItem() {
    var box = el("div", null, "itemlinha sfs-item-novo");
    var topo = el("div", null, "sfs-form-linha");
    var inId = document.createElement("input");
    inId.type = "text";
    inId.inputMode = "numeric";
    inId.className = "vf-input vf-input--sm campoId";
    inId.placeholder = "ex.: 3744623870";
    var inLim = inputNum("campoLimite sfs-input-curto", 0, 1);
    inLim.value = "0";
    var selModo = selectSm();
    addOption(selModo, "simples", "Sem variação");
    addOption(selModo, "modelos", "Com variação");
    var btnDel = btn("Remover item", "ghost");
    btnDel.classList.add("sfs-perigo");
    btnDel.addEventListener("click", function () { if (box.parentNode) box.parentNode.removeChild(box); });
    topo.appendChild(campo("ID do item", inId));
    topo.appendChild(campo("Limite por comprador", inLim));
    topo.appendChild(campo("Tipo", selModo));
    topo.appendChild(el("span", null, "sfs-grow"));
    topo.appendChild(btnDel);
    box.appendChild(topo);
    var corpo = el("div", null, "sfs-stack");
    box.appendChild(corpo);

    var listaModelos = [];

    function criarCamposSimples() {
      var r = el("div", null, "sfs-form-linha");
      var p = inputNum("campoPreco", "0.01", "0.01");
      var s = inputNum("campoEstoque sfs-input-curto", 1, 1);
      r.appendChild(campo("Preço promocional (R$)", p));
      r.appendChild(campo("Estoque na oferta", s));
      return { el: r, preco: p, estoque: s };
    }

    function criarLinhaModelo() {
      var r = el("div", null, "sfs-form-linha modelolinha");
      var mi = document.createElement("input");
      mi.type = "text";
      mi.inputMode = "numeric";
      mi.className = "vf-input vf-input--sm campoModelId";
      var mp = inputNum("campoPreco", "0.01", "0.01");
      var ms = inputNum("campoEstoque sfs-input-curto", 1, 1);
      var del = btn("Remover variação", "ghost");
      var obj = { el: r, modelId: mi, preco: mp, estoque: ms };
      del.addEventListener("click", function () {
        if (r.parentNode) r.parentNode.removeChild(r);
        var i = listaModelos.indexOf(obj);
        if (i >= 0) listaModelos.splice(i, 1);
      });
      r.appendChild(campo("ID da variação", mi));
      r.appendChild(campo("Preço promocional (R$)", mp));
      r.appendChild(campo("Estoque na oferta", ms));
      r.appendChild(del);
      return obj;
    }

    function renderCorpo() {
      limpar(corpo);
      listaModelos = [];
      if (selModo.value === "modelos") {
        var boxModelos = el("div");
        var add = btn("+ Variação", "secondary");
        add.addEventListener("click", function () {
          var m = criarLinhaModelo();
          listaModelos.push(m);
          boxModelos.appendChild(m.el);
        });
        corpo.appendChild(boxModelos);
        corpo.appendChild(add);
        add.click();
      } else {
        corpo.appendChild(criarCamposSimples().el);
      }
    }
    selModo.addEventListener("change", renderCorpo);
    renderCorpo();
    $("linhasItens").appendChild(box);
  }

  function lerLinhaItem(box) {
    var id = idNumero(box.querySelector(".campoId").value);
    if (!id) throw new Error("item_id inválido (use um número inteiro positivo).");
    var limRaw = String(box.querySelector(".campoLimite").value || "").trim();
    var lim = limRaw === "" ? 0 : Number(limRaw);
    if (!Number.isInteger(lim) || lim < 0) throw new Error("limite por comprador do item " + id + " deve ser inteiro >= 0.");
    var modo = box.querySelector("select").value;
    var item = { item_id: id, purchase_limit: lim };
    if (modo === "modelos") {
      var linhas = box.querySelectorAll(".modelolinha");
      if (!linhas.length) throw new Error("item " + id + ": informe ao menos um modelo.");
      var models = [];
      var vistos = {};
      Array.prototype.forEach.call(linhas, function (linha) {
        var mid = idNumero(linha.querySelector(".campoModelId").value);
        if (!mid) throw new Error("model_id inválido no item " + id + ".");
        if (vistos[mid]) throw new Error("model_id repetido no item " + id + ": " + mid + ".");
        vistos[mid] = true;
        var preco = Number(linha.querySelector(".campoPreco").value);
        if (!isFinite(preco) || preco <= 0) throw new Error("preço promocional do modelo " + mid + " deve ser maior que zero.");
        if (!duasCasas(preco)) throw new Error("preço promocional do modelo " + mid + " deve ter no máximo 2 casas decimais.");
        var estoque = Number(linha.querySelector(".campoEstoque").value);
        if (!Number.isInteger(estoque) || estoque < 1) throw new Error("estoque do modelo " + mid + " deve ser inteiro >= 1.");
        models.push({ model_id: mid, input_promo_price: preco, stock: estoque });
      });
      if (models.length > 50) throw new Error("item " + id + ": no máximo 50 modelos.");
      item.models = models;
    } else {
      var precoItem = Number(box.querySelector(".campoPreco").value);
      if (!isFinite(precoItem) || precoItem <= 0) throw new Error("preço promocional do item " + id + " deve ser maior que zero.");
      if (!duasCasas(precoItem)) throw new Error("preço promocional do item " + id + " deve ter no máximo 2 casas decimais.");
      var estoqueItem = Number(box.querySelector(".campoEstoque").value);
      if (!Number.isInteger(estoqueItem) || estoqueItem < 1) throw new Error("estoque do item " + id + " deve ser inteiro >= 1.");
      item.item_input_promo_price = precoItem;
      item.item_stock = estoqueItem;
    }
    return item;
  }

  async function enviarItens(btn) {
    if (!state.contaId || !state.detalhe.flashSaleId) return;
    limpar($("avisoAdd"));
    var linhas = $("linhasItens").querySelectorAll(".itemlinha");
    if (!linhas.length) {
      $("avisoAdd").appendChild(msg("Adicione ao menos um item.", "err"));
      return;
    }
    if (linhas.length > 50) {
      $("avisoAdd").appendChild(msg("Envie no máximo 50 itens por vez.", "err"));
      return;
    }
    var items = [];
    var vistos = {};
    try {
      Array.prototype.forEach.call(linhas, function (linha) {
        var item = lerLinhaItem(linha);
        if (vistos[item.item_id]) throw new Error("item_id repetido: " + item.item_id + ".");
        vistos[item.item_id] = true;
        items.push(item);
      });
    } catch (e) {
      $("avisoAdd").appendChild(msg(e.message, "err"));
      return;
    }
    var g = state.contaGen;
    var conta = state.contaId;
    var fsId = state.detalhe.flashSaleId;
    var rotulo = "Conta: " + rotuloConta(conta) + ". ";
    btn.disabled = true;
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + fsId + "/itens", {
      method: "POST",
      body: { items: items },
    });
    btn.disabled = false;
    if (g !== state.contaGen) return;
    limpar($("avisoDetalhe"));
    renderResultado($("avisoDetalhe"), r, rotulo);
    if (r.ok) {
      fecharFormAdd();
      await carregarDetalhe();
      await carregarOfertas(false);
    }
  }

  // ---------- Editar item (rota 9) ----------
  function fecharFormEdicao() {
    $("formEdicao").hidden = true;
    limpar($("formEdicao"));
  }

  // Campos de edição de um item sem variação (tipo "item", status em item_status) ou de
  // uma variação (tipo "modelo", status em status). Preço/estoque só vão ao reabilitar.
  function criarCampoEdicao(obj, tipo, container) {
    var st = tipo === "item" ? obj.item_status : obj.status;
    var statusAtual = st == null ? null : Number(st);
    var editavel = statusAtual === 0 || statusAtual === 1;
    var linha = el("div", null, "sfs-form-linha edit-linha");
    if (tipo === "modelo") linha.appendChild(el("span", (obj.model_name || "(sem nome)") + " · variação " + obj.model_id, "sfs-edit-alvo"));
    var sel = selectSm();
    if (editavel) {
      addOption(sel, "0", "Desabilitado");
      addOption(sel, "1", "Habilitado");
      sel.value = statusAtual === 1 ? "1" : "0";
    } else {
      addOption(sel, String(statusAtual), textoStatusItem(statusAtual));
      sel.value = String(statusAtual);
      sel.disabled = true;
    }
    var preco = inputNum("", "0.01", "0.01");
    preco.value = obj.input_promotion_price == null ? "" : String(obj.input_promotion_price);
    if (obj.input_promotion_price == null) preco.placeholder = "—";
    var estoque = inputNum("sfs-input-curto", 1, 1);
    estoque.value = obj.campaign_stock == null ? "" : String(obj.campaign_stock);
    if (obj.campaign_stock == null) estoque.placeholder = "—";
    linha.appendChild(campo("Status", sel));
    linha.appendChild(campo("Preço promocional (R$)", preco));
    linha.appendChild(campo("Estoque na oferta", estoque));
    function sincroniza() {
      var podeCampos = editavel && statusAtual === 0 && sel.value === "1";
      preco.disabled = !podeCampos;
      estoque.disabled = !podeCampos;
      var t = statusAtual === 1 ? TEXTO_PRECO_ESTOQUE
        : !editavel ? "Edição indisponível para este status."
        : podeCampos ? "" : "Preço e estoque só podem ser enviados ao reabilitar um item desabilitado.";
      preco.title = t;
      estoque.title = t;
    }
    sel.addEventListener("change", sincroniza);
    sincroniza();
    if (statusAtual === 1) linha.appendChild(el("p", TEXTO_PRECO_ESTOQUE, "sfs-hint"));
    else if (!editavel) linha.appendChild(el("p", "Status " + textoStatusItem(statusAtual) + ": edição indisponível.", "sfs-hint"));
    container.appendChild(linha);
    return { tipo: tipo, sel: sel, preco: preco, estoque: estoque, obj: obj, editavel: editavel, statusAtual: statusAtual };
  }

  function abrirFormEdicao(item, modelos) {
    var temModelos = modelos && modelos.length > 0;
    if (!temModelos && item.item_status == null) {
      fecharFormEdicao();
      $("avisoDetalhe").appendChild(msg("Variação sem modelos na resposta: edição indisponível.", "warn"));
      return;
    }
    var box = $("formEdicao");
    limpar(box);
    $("formAdicionar").hidden = true;
    box.appendChild(produto(item.image, "Editar: " + (item.item_name || "item " + item.item_id), [{ mono: "ID " + item.item_id }], { pequena: true }));
    var campos = el("div", null, "sfs-horarios");
    box.appendChild(campos);
    var refs = [];
    if (temModelos) modelos.forEach(function (m) { refs.push(criarCampoEdicao(m, "modelo", campos)); });
    else refs.push(criarCampoEdicao(item, "item", campos));
    var rowLim = el("div", null, "sfs-form-linha");
    var inLim = inputNum("sfs-input-curto", 0, 1);
    inLim.value = item.purchase_limit == null ? "" : String(item.purchase_limit);
    if (item.purchase_limit == null) inLim.placeholder = "—";
    var algumHabilitado = temModelos
      ? modelos.some(function (m) { return m.status === 1; })
      : item.item_status === 1;
    inLim.disabled = algumHabilitado;
    rowLim.appendChild(campo("Limite por comprador", inLim));
    if (algumHabilitado) rowLim.appendChild(el("p", "O limite só pode ser alterado com o item desabilitado.", "sfs-hint"));
    box.appendChild(rowLim);

    var acoes = el("div", null, "sfs-acoes");
    var bSalvar = btn("Salvar item", "primary");
    var bCancelar = btn("Cancelar", "ghost");
    bCancelar.addEventListener("click", fecharFormEdicao);
    bSalvar.addEventListener("click", function () { salvarEdicao(item, refs, inLim, bSalvar); });
    acoes.appendChild(el("span", null, "sfs-grow"));
    acoes.appendChild(bCancelar);
    acoes.appendChild(bSalvar);
    box.appendChild(acoes);
    box.hidden = false;
    if (typeof box.scrollIntoView === "function") box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function lerNumeroOpcional(input) {
    var v = String(input.value == null ? "" : input.value).trim();
    if (v === "") return null;
    var n = Number(v);
    return isFinite(n) ? n : NaN;
  }

  async function salvarEdicao(item, refs, inLim, btn) {
    var aviso = $("avisoDetalhe");
    limpar(aviso);
    var payload = { item_id: Number(item.item_id) };
    try {
      var temModelos = refs.length && refs[0].tipo === "modelo";
      if (temModelos) {
        payload.models = [];
        refs.forEach(function (ref) {
          if (!ref.editavel) return;
          var m = ref.obj;
          var st = Number(ref.sel.value);
          var alvo = { model_id: Number(m.model_id), status: st };
          if (ref.statusAtual === 0 && st === 1) {
            var preco = lerNumeroOpcional(ref.preco);
            if (preco !== null) {
              if (!(preco > 0)) throw new Error("preço promocional do modelo " + m.model_id + " deve ser maior que zero.");
              if (!duasCasas(preco)) throw new Error("preço promocional do modelo " + m.model_id + " deve ter no máximo 2 casas decimais.");
              if (m.input_promotion_price == null || preco !== Number(m.input_promotion_price)) alvo.input_promo_price = preco;
            }
            var estoque = lerNumeroOpcional(ref.estoque);
            if (estoque !== null) {
              if (!Number.isInteger(estoque) || estoque < 1) throw new Error("estoque do modelo " + m.model_id + " deve ser inteiro >= 1.");
              if (m.campaign_stock == null || estoque !== Number(m.campaign_stock)) alvo.stock = estoque;
            }
          }
          payload.models.push(alvo);
        });
        if (!payload.models.length) throw new Error("Nenhum modelo editável nesta oferta.");
        if (payload.models.length > 50) throw new Error("Envie no máximo 50 modelos por atualização.");
      } else {
        var refItem = refs[0];
        if (!refItem.editavel) throw new Error("Item com status " + textoStatusItem(refItem.statusAtual) + ": edição indisponível.");
        var stItem = Number(refItem.sel.value);
        payload.item_status = stItem;
        if (refItem.statusAtual === 0 && stItem === 1) {
          var p = lerNumeroOpcional(refItem.preco);
          if (p !== null) {
            if (!(p > 0)) throw new Error("preço promocional deve ser maior que zero.");
            if (!duasCasas(p)) throw new Error("preço promocional deve ter no máximo 2 casas decimais.");
            if (item.input_promotion_price == null || p !== Number(item.input_promotion_price)) payload.item_input_promo_price = p;
          }
          var s = lerNumeroOpcional(refItem.estoque);
          if (s !== null) {
            if (!Number.isInteger(s) || s < 1) throw new Error("estoque deve ser inteiro >= 1.");
            if (item.campaign_stock == null || s !== Number(item.campaign_stock)) payload.item_stock = s;
          }
        }
      }
      if (!inLim.disabled) {
        var limTxt = String(inLim.value == null ? "" : inLim.value).trim();
        if (limTxt !== "") {
          var lim = Number(limTxt);
          if (!Number.isInteger(lim) || lim < 0) throw new Error("limite por comprador deve ser inteiro >= 0.");
          if (item.purchase_limit == null || lim !== Number(item.purchase_limit)) payload.purchase_limit = lim;
        }
      }
    } catch (e) {
      aviso.appendChild(msg(e.message, "err"));
      return;
    }
    if (!state.contaId || !state.detalhe.flashSaleId) return;
    var g = state.contaGen;
    var conta = state.contaId;
    var fsId = state.detalhe.flashSaleId;
    var rotulo = "Conta: " + rotuloConta(conta) + ". ";
    btn.disabled = true;
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + fsId + "/itens/atualizar", {
      method: "POST",
      body: { items: [payload] },
    });
    btn.disabled = false;
    if (g !== state.contaGen) return;
    limpar(aviso);
    renderResultado(aviso, r, rotulo);
    if (r.ok) {
      fecharFormEdicao();
      await carregarDetalhe();
      await carregarOfertas(false);
    }
  }

  // ---------- Agenda da Nova oferta (7 dias, America/Sao_Paulo) ----------
  // A conta e o grant vêm do Shell (VF.context); nenhuma leitura nova acontece
  // por clique em dia: a abertura/atualização já traz ofertas e horários.
  var TZ_AGENDA = "America/Sao_Paulo";
  var DIAS_AGENDA = 7;
  var WD_AGENDA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  var agendaFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ_AGENDA, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  function agendaPartes(ms) {
    var p = {};
    agendaFmt.formatToParts(new Date(ms)).forEach(function (x) {
      if (x.type !== "literal") p[x.type] = Number(x.value);
    });
    return { ano: p.year, mes: p.month, dia: p.day, hora: p.hour, minuto: p.minute, segundo: p.second };
  }
  function agendaOffset(ms) {
    var p = agendaPartes(ms);
    return Date.UTC(p.ano, p.mes - 1, p.dia, p.hora, p.minuto, p.segundo) - Math.floor(ms / 1000) * 1000;
  }
  function agendaInstante(ano, mes, dia, hora, minuto, segundo) {
    var palpite = Date.UTC(ano, mes - 1, dia, hora, minuto, segundo);
    var primeiro = palpite - agendaOffset(palpite);
    return palpite - agendaOffset(primeiro);
  }
  function agendaInicioDia(ms) {
    var p = agendaPartes(ms);
    return agendaInstante(p.ano, p.mes, p.dia, 0, 0, 0);
  }
  function agendaAdicionarDias(ms, n) {
    var p = agendaPartes(ms);
    var d = new Date(Date.UTC(p.ano, p.mes - 1, p.dia + n));
    return agendaInstante(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, 0, 0);
  }
  function agendaFimDia(ms) { return agendaAdicionarDias(ms, 1) - 1000; }
  function agendaDiaSemana(ms) {
    var p = agendaPartes(ms);
    return new Date(Date.UTC(p.ano, p.mes - 1, p.dia)).getUTCDay();
  }
  function agendaRotulo(ms) {
    var p = agendaPartes(ms);
    return WD_AGENDA[agendaDiaSemana(ms)] + " " + pad2(p.dia) + "/" + pad2(p.mes);
  }
  function agendaRotuloCompleto(ms) {
    var p = agendaPartes(ms);
    return WD_AGENDA[agendaDiaSemana(ms)] + ", " + pad2(p.dia) + "/" + pad2(p.mes) + "/" + p.ano;
  }
  function agendaHora(seg) {
    var p = agendaPartes(Number(seg) * 1000);
    return pad2(p.hora) + ":" + pad2(p.minuto);
  }
  function agendaPeriodo(inicioSeg, fimSeg) {
    var a = agendaPartes(Number(inicioSeg) * 1000);
    var b = agendaPartes(Number(fimSeg) * 1000);
    if (a.ano === b.ano && a.mes === b.mes && a.dia === b.dia) {
      return agendaHora(inicioSeg) + "–" + agendaHora(fimSeg);
    }
    return pad2(a.dia) + "/" + pad2(a.mes) + " " + agendaHora(inicioSeg)
      + " → " + pad2(b.dia) + "/" + pad2(b.mes) + " " + agendaHora(fimSeg);
  }
  function agendaInputData(ms) {
    var p = agendaPartes(ms);
    return p.ano + "-" + pad2(p.mes) + "-" + pad2(p.dia);
  }
  function agendaValorParaMs(valor) {
    var v = String(valor || "").trim();
    var data = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (data) return agendaInstante(Number(data[1]), Number(data[2]), Number(data[3]), 0, 0, 0);
    var hora = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
    if (hora) return agendaInstante(Number(hora[1]), Number(hora[2]), Number(hora[3]), Number(hora[4]), Number(hora[5]), 0);
    return null;
  }
  function agendaIntegral(h) {
    var ini = Number(h && h.start_time), fim = Number(h && h.end_time);
    if (!isFinite(ini) || !isFinite(fim) || fim <= ini) return false;
    var p = agendaPartes(ini * 1000);
    return p.hora === 0 && p.minuto === 0 && fim * 1000 >= agendaFimDia(ini * 1000);
  }

  var AGENDA_ESTADOS = {
    carregando: ["Carregando…", "t-neutral", "…"],
    em_andamento: ["Em andamento", "t-info", "▶"],
    agendada: ["Agendada", "t-primary", "●"],
    disponivel: ["Disponível", "t-success", "◆"],
    encerrada: ["Encerrada", "t-neutral", "■"],
    sem_horarios: ["Sem horários liberados", "t-warning", "–"],
    indisponivel: ["Indisponível para consultar", "t-danger", "✕"],
  };
  function agendaEstado(s) { return AGENDA_ESTADOS[s] || [s || "—", "t-neutral", "?"]; }
  function tomStatusOfertaAgenda(status) {
    var n = Number(status);
    return n === 1 ? "t-success" : n === 2 ? "t-warning" : n === 3 ? "t-danger" : "t-neutral";
  }
  function novaAgenda() {
    return {
      carregando: false, completo: false, erro: null, dias: [], janela: null, custom: false,
      diaSel: null, carga: null, conta: null, slotsConcluidos: {},
    };
  }
  function invalidarAgenda() {
    state.seq.horarios++;
    state.agenda = novaAgenda();
    state.horarios = [];
    state.buscouHorarios = false;
    limpar($("listaHorarios"));
    limpar($("agendaDetalhe"));
    limpar($("avisoHorarios"));
  }
  function janelaAgendaPadrao(agoraMs) {
    var inicioDiaMs = agendaInicioDia(agoraMs);
    var fimDiaMs = agendaAdicionarDias(inicioDiaMs, DIAS_AGENDA - 1);
    return {
      inicioMs: agoraMs, fimMs: agendaFimDia(fimDiaMs),
      inicioDiaMs: inicioDiaMs, fimDiaMs: fimDiaMs, dias: DIAS_AGENDA, custom: false,
    };
  }
  function janelaAgendaCustom(inicioMs, fimMs) {
    var inicioDiaMs = agendaInicioDia(inicioMs);
    var fimDiaMs = agendaInicioDia(fimMs);
    var dias = Math.round((fimDiaMs - inicioDiaMs) / 86400000) + 1;
    return {
      inicioMs: inicioMs, fimMs: agendaFimDia(fimDiaMs),
      inicioDiaMs: inicioDiaMs, fimDiaMs: fimDiaMs, dias: dias, custom: true,
    };
  }
  function esqueletoDiasAgenda(janela) {
    var out = [];
    for (var off = 0; off < janela.dias; off++) {
      out.push({ off: off, dataMs: agendaAdicionarDias(janela.inicioDiaMs, off), status: "carregando", ofertas: [], slotsLivres: [] });
    }
    return out;
  }
  function faseOfertaAgenda(o, agoraMs) {
    var ini = Number(o.start_time) * 1000;
    var fim = Number(o.end_time) * 1000;
    var ativa = Number(o.status) === 1;
    if (fim <= agoraMs) return ["Encerrada", "t-neutral", "■"];
    if (ini <= agoraMs) return ativa ? ["Em andamento", "t-info", "▶"] : ["Janela atual", "t-neutral", "·"];
    return ativa ? ["Agendada", "t-primary", "●"] : ["Ainda não começou", "t-neutral", "◇"];
  }
  function montarDiasAgenda(janela, ofertas, horarios, agoraMs, completo) {
    var validas = (ofertas || []).filter(function (o) {
      var ini = Number(o && o.start_time), fim = Number(o && o.end_time);
      return isFinite(ini) && isFinite(fim) && fim > ini && Number(o.status) !== 0;
    });
    var slots = (horarios || []).filter(function (h) {
      var ini = Number(h && h.start_time), fim = Number(h && h.end_time);
      return isFinite(ini) && isFinite(fim) && fim > ini;
    });
    var out = [];
    for (var off = 0; off < janela.dias; off++) {
      var diaIniMs = agendaAdicionarDias(janela.inicioDiaMs, off);
      var diaFimMs = agendaAdicionarDias(janela.inicioDiaMs, off + 1);
      var diaIniSeg = Math.floor(diaIniMs / 1000);
      var diaFimSeg = Math.floor(diaFimMs / 1000);
      var doDia = validas.filter(function (o) {
        return Number(o.start_time) < diaFimSeg && Number(o.end_time) > diaIniSeg;
      }).sort(function (a, b) { return Number(a.start_time) - Number(b.start_time); });
      var livres = [];
      if (completo) {
        slots.forEach(function (h) {
          var hIni = Number(h.start_time) * 1000;
          if (hIni < diaIniMs || hIni >= diaFimMs || hIni <= agoraMs) return;
          var colide = validas.some(function (o) {
            return Number(o.start_time) * 1000 < Number(h.end_time) * 1000
              && Number(o.end_time) * 1000 > hIni;
          });
          if (!colide) livres.push(h);
        });
        livres.sort(function (a, b) { return Number(a.start_time) - Number(b.start_time); });
      }
      var status;
      if (!completo) status = "indisponivel";
      else if (doDia.some(function (o) {
        return Number(o.status) === 1 && Number(o.start_time) * 1000 <= agoraMs && Number(o.end_time) * 1000 > agoraMs;
      })) status = "em_andamento";
      else if (doDia.some(function (o) {
        return Number(o.status) === 1 && Number(o.start_time) * 1000 > agoraMs;
      })) status = "agendada";
      else if (livres.length) status = "disponivel";
      else if (doDia.some(function (o) { return Number(o.end_time) * 1000 <= agoraMs; })) status = "encerrada";
      else status = "sem_horarios";
      out.push({ off: off, dataMs: diaIniMs, status: status, ofertas: doDia, slotsLivres: livres });
    }
    return out;
  }
  function escolherDiaAgenda(dias, anterior) {
    if (anterior != null && dias[anterior]) return anterior;
    for (var i = 0; i < dias.length; i++) if (dias[i].status === "disponivel") return i;
    for (var j = 0; j < dias.length; j++) if (dias[j].status === "agendada" || dias[j].status === "em_andamento") return j;
    return 0;
  }

  async function lerOfertasAgenda(conta, tipo, inicioSeg, fimSeg, g) {
    var lista = [];
    var total = null;
    var offset = 0;
    for (var pagina = 0; pagina < 5; pagina++) {
      var qs = "?type=" + tipo + "&offset=" + offset + "&limit=100";
      if (inicioSeg != null) qs += "&startTime=" + inicioSeg + "&endTime=" + fimSeg;
      var r = await api(FS_BASE + "/contas/" + conta + "/ofertas" + qs);
      if (!vigente(g)) return { cancelado: true };
      if (!r.ok) return { erro: erroTexto(r) };
      var d = r.dados || {};
      var lote = Array.isArray(d.flash_sale_list) ? d.flash_sale_list : null;
      if (!lote) return { incompleto: true };
      lote.forEach(function (o) { if (o && o.flash_sale_id != null) lista.push(o); });
      var t = Number(d.total_count);
      if (isFinite(t)) total = t;
      if (!lote.length) break;
      if (total != null && lista.length >= total) break;
      offset += 100;
      if (offset > 400) return { incompleto: true };
    }
    if (total == null || lista.length < total) return { incompleto: true };
    return { ok: true, lista: lista };
  }

  async function carregarAgendaCriar(opcoes) {
    opcoes = opcoes || {};
    if (!state.contaId || !$("cardCriar") || $("cardCriar").hidden) return;
    var conta = state.contaId;
    var agoraMs = Date.now();
    var janela = opcoes.custom
      ? janelaAgendaCustom(opcoes.inicioMs, opcoes.fimMs)
      : janelaAgendaPadrao(agoraMs);
    var g = novaCarga("horarios");
    var anterior = state.agenda && state.agenda.diaSel;
    state.agenda = {
      carregando: true, completo: false, erro: null, dias: esqueletoDiasAgenda(janela),
      janela: janela, custom: !!janela.custom, diaSel: anterior, carga: g, conta: conta, agoraMs: agoraMs,
      slotsConcluidos: {},
    };
    state.horarios = [];
    state.buscouHorarios = false;
    limpar($("avisoHorarios"));
    renderAgendaCriar();

    var erro = null;
    var incompleto = false;
    var ofertas = [];
    var horarios = [];

    var inicioOfertas = Math.floor(janela.inicioDiaMs / 1000);
    var fimOfertas = Math.floor(agendaAdicionarDias(janela.fimDiaMs, 1) / 1000) - 1;
    var inicioSlots = Math.floor(Math.max(janela.inicioMs, agoraMs - 30000) / 1000);

    var base = await lerOfertasAgenda(conta, 0, inicioOfertas, fimOfertas, g);
    if (base.cancelado) return;
    if (base.erro || base.incompleto) erro = base.erro || null;
    incompleto = incompleto || !!base.incompleto;
    if (base.ok) ofertas = ofertas.concat(base.lista);

    if (!erro && !incompleto) {
      // type=2 sem janela complementa ofertas que começaram antes e atravessam o dia.
      var andamento = await lerOfertasAgenda(conta, 2, null, null, g);
      if (andamento.cancelado) return;
      if (andamento.erro || andamento.incompleto) erro = andamento.erro || null;
      incompleto = incompleto || !!andamento.incompleto;
      if (andamento.ok) ofertas = ofertas.concat(andamento.lista);
    }

    if (!erro && !incompleto) {
      var r = await api(FS_BASE + "/contas/" + conta + "/horarios?startTime=" + inicioSlots + "&endTime=" + fimOfertas);
      if (!vigente(g)) return;
      if (!r.ok) erro = erroTexto(r);
      else if (!Array.isArray(r.dados)) incompleto = true;
      else horarios = r.dados;
    }

    if (!vigente(g)) return;
    var mapa = {};
    ofertas.forEach(function (o) { if (o && o.flash_sale_id != null) mapa[String(o.flash_sale_id)] = o; });
    var finais = Object.keys(mapa).map(function (k) { return mapa[k]; });
    var completo = !erro && !incompleto;
    state.agenda.carregando = false;
    state.agenda.completo = completo;
    state.agenda.agoraMs = agoraMs;
    state.agenda.erro = erro || (incompleto ? "A leitura da agenda ficou incompleta; a criação está desabilitada até a próxima atualização." : null);
    state.agenda.dias = montarDiasAgenda(janela, finais, horarios, agoraMs, completo);
    state.agenda.diaSel = escolherDiaAgenda(state.agenda.dias, anterior);
    state.agenda.carga = g;
    if (completo) {
      state.horarios = [];
      state.agenda.dias.forEach(function (d) { state.horarios = state.horarios.concat(d.slotsLivres); });
      state.buscouHorarios = true;
    }
    renderAgendaCriar();
    if (!completo) {
      $("avisoHorarios").appendChild(msg(state.agenda.erro, "err"));
      var tentar = btn("Tentar novamente", "secondary");
      tentar.addEventListener("click", atualizarAgendaCriar);
      $("avisoHorarios").appendChild(tentar);
    }
  }

  function renderAgendaCriar() {
    var a = state.agenda;
    if (!a) return;
    if ($("btnAtualizarAgenda")) $("btnAtualizarAgenda").disabled = !!a.carregando;
    if ($("agendaInfo")) {
      if (a.carregando) $("agendaInfo").textContent = "Carregando agenda da loja…";
      else if (!a.completo) $("agendaInfo").textContent = "Consulta incompleta: a criação fica desabilitada até a leitura ser concluída.";
      else $("agendaInfo").textContent = "Agenda completa (" + TZ_AGENDA + "). Clique num dia para ver ofertas e horários liberados.";
    }
    var box = $("listaHorarios");
    limpar(box);
    (a.dias || []).forEach(function (d) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "sfs-agenda__dia";
      b.setAttribute("data-agenda-dia", String(d.off));
      b.setAttribute("data-dia", String(d.off));
      b.setAttribute("data-status", d.status);
      b.setAttribute("aria-pressed", a.diaSel === d.off ? "true" : "false");
      var data = el("span", null, "sfs-agenda__dia-data");
      data.appendChild(el("b", agendaRotulo(d.dataMs)));
      data.appendChild(el("span", "Dia " + (d.off + 1)));
      b.appendChild(data);
      var est = agendaEstado(d.status);
      b.appendChild(badge(est[1], est[2], est[0]));
      b.addEventListener("click", function () {
        state.agenda.diaSel = d.off;
        renderAgendaCriar();
      });
      box.appendChild(b);
    });
    renderAgendaDetalhe();
  }

  function renderAgendaDetalhe() {
    var box = $("agendaDetalhe");
    if (!box) return;
    limpar(box);
    var a = state.agenda;
    var d = a && a.dias ? a.dias[a.diaSel] : null;
    if (!d) {
      box.appendChild(el("p", "Selecione um dia para ver a agenda.", "sfs-hint"));
      return;
    }
    var topo = el("div", null, "sfs-agenda__detalhe-topo");
    topo.appendChild(el("h4", agendaRotuloCompleto(d.dataMs)));
    var est = agendaEstado(d.status);
    topo.appendChild(badge(est[1], est[2], est[0]));
    box.appendChild(topo);
    if (a.carregando) {
      box.appendChild(el("p", "Lendo a agenda da loja…", "sfs-hint"));
      return;
    }
    if (!a.completo) {
      box.appendChild(el("p", "Não foi possível confirmar os horários deste dia. A criação fica desabilitada até a leitura ser concluída.", "sfs-hint"));
      return;
    }
    if (d.ofertas.length) {
      box.appendChild(el("h5", "Ofertas neste dia", "sfs-agenda__subtitulo"));
      d.ofertas.forEach(function (o) { box.appendChild(linhaOfertaAgenda(o, Date.now())); });
    }
    if (d.slotsLivres.length) {
      box.appendChild(el("h5", "Horários liberados para criar", "sfs-agenda__subtitulo"));
      var cargaBotao = a.carga;
      d.slotsLivres.forEach(function (h) {
        var concluido = !!(a.slotsConcluidos && a.slotsConcluidos[String(h.timeslot_id)]);
        var b = btn(concluido ? "Atualizar agenda" : "Criar oferta", concluido ? "secondary" : "primary");
        b.setAttribute("data-criar-timeslot", String(h.timeslot_id));
        b.setAttribute("data-slot-concluido", concluido ? "true" : "false");
        b.addEventListener("click", function () { criarOferta(h, b, cargaBotao); });
        var tags = concluido ? [badge("t-success", "✓", "Oferta criada agora")] : [];
        box.appendChild(linhaHorarioAgenda(h, b, tags));
      });
    }
    if (!d.ofertas.length && !d.slotsLivres.length) {
      box.appendChild(el("p", "Nenhuma oferta e nenhum horário futuro liberado neste dia.", "sfs-hint"));
    }
  }

  function linhaOfertaAgenda(o, agoraMs) {
    var linha = el("div", null, "sfs-agenda__oferta");
    var info = el("div", null, "sfs-agenda__oferta-info");
    info.appendChild(el("div", agendaPeriodo(o.start_time, o.end_time), "sfs-agenda__oferta-periodo"));
    var sub = el("div", null, "sfs-sub");
    sub.appendChild(document.createTextNode("Oferta "));
    sub.appendChild(el("span", String(o.flash_sale_id), "vf-mono"));
    info.appendChild(sub);
    linha.appendChild(info);
    var tags = el("div", null, "sfs-chips");
    var fase = faseOfertaAgenda(o, agoraMs);
    tags.appendChild(badge(fase[1], fase[2], fase[0]));
    tags.appendChild(badge(tomStatusOfertaAgenda(o.status), null, textoStatusOferta(Number(o.status))));
    linha.appendChild(tags);
    return linha;
  }

  function linhaHorarioAgenda(h, botao, tags) {
    var linha = el("div", null, "sfs-horario");
    var t = el("div", null, "sfs-horario__texto");
    t.appendChild(el("div", agendaPeriodo(h.start_time, h.end_time), "sfs-horario__periodo"));
    var sub = el("span", null, "sfs-sub");
    sub.appendChild(document.createTextNode("Horário "));
    sub.appendChild(el("span", h.timeslot_id, "vf-mono"));
    t.appendChild(sub);
    linha.appendChild(t);
    if (agendaIntegral(h)) linha.appendChild(el("span", "Dia inteiro", "sfs-tag is-info"));
    (tags || []).forEach(function (x) { linha.appendChild(x); });
    linha.appendChild(botao);
    return linha;
  }

  function buscarHorarios() {
    if (!state.contaId) return;
    var ini = agendaValorParaMs($("novoInicio").value);
    var fim = agendaValorParaMs($("novoFim").value);
    limpar($("avisoHorarios"));
    if (ini == null || fim == null) {
      $("avisoHorarios").appendChild(msg("Informe o início e o fim do intervalo.", "err"));
      return;
    }
    var hojeDia = agendaInicioDia(Date.now());
    if (agendaInicioDia(ini) < hojeDia || agendaInicioDia(fim) < hojeDia) {
      $("avisoHorarios").appendChild(msg("O período não pode começar no passado.", "err"));
      return;
    }
    if (!(ini <= fim)) {
      $("avisoHorarios").appendChild(msg("O início deve ser anterior ou igual ao fim.", "err"));
      return;
    }
    var dias = Math.round((agendaInicioDia(fim) - agendaInicioDia(ini)) / 86400000) + 1;
    if (dias > DIAS_AGENDA) {
      $("avisoHorarios").appendChild(msg("O período pode abranger no máximo 7 dias.", "err"));
      return;
    }
    carregarAgendaCriar({ custom: true, inicioMs: agendaInicioDia(ini), fimMs: agendaFimDia(fim) });
  }

  function atualizarAgendaCriar() {
    if (!state.contaId || (state.agenda && state.agenda.carregando)) return;
    if (state.agenda && state.agenda.custom && state.agenda.janela) {
      carregarAgendaCriar({ custom: true, inicioMs: state.agenda.janela.inicioMs, fimMs: state.agenda.janela.fimMs });
    } else {
      carregarAgendaCriar();
    }
  }

  // Um horário liberado pela Shopee: período em destaque, timeslot como identificador.
  function linhaHorario(h, botao, tags) {
    var linha = el("div", null, "sfs-horario");
    var t = el("div", null, "sfs-horario__texto");
    t.appendChild(el("div", fmtPeriodo(Number(h.start_time), Number(h.end_time)), "sfs-horario__periodo"));
    var sub = el("span", null, "sfs-sub");
    sub.appendChild(document.createTextNode("Horário "));
    sub.appendChild(el("span", h.timeslot_id, "vf-mono"));
    t.appendChild(sub);
    linha.appendChild(t);
    if (R && R.janelaIntegral(h)) linha.appendChild(el("span", "Dia inteiro", "sfs-tag is-info"));
    (tags || []).forEach(function (x) { linha.appendChild(x); });
    linha.appendChild(botao);
    return linha;
  }

  function abrirCriar() {
    if (!state.contaId) return;
    invalidarAgenda();
    var agoraMs = Date.now();
    $("novoInicio").value = agendaInputData(agoraMs);
    $("novoFim").value = agendaInputData(agendaAdicionarDias(agoraMs, DIAS_AGENDA - 1));
    abrirDrawer("cardCriar");
    carregarAgendaCriar();
  }
  function fecharCriar() {
    invalidarAgenda();
    esconderDrawer("cardCriar");
  }

  async function criarOferta(h, botao, carga) {
    if (!state.contaId) return;
    var timeslotId = idNumero(h.timeslot_id);
    if (!timeslotId) {
      $("avisoHorarios").appendChild(msg("timeslot_id inválido para este horário.", "err"));
      return;
    }
    var agendaAtual = state.agenda;
    if (!agendaAtual || !agendaAtual.completo || !carga
      || carga !== agendaAtual.carga || carga.n !== state.seq.horarios || carga.c !== state.contaGen
      || drawerAberto !== "cardCriar") {
      $("avisoHorarios").appendChild(msg("A agenda mudou; atualize antes de criar.", "err"));
      return;
    }
    if (agendaAtual.slotsConcluidos && agendaAtual.slotsConcluidos[String(timeslotId)]) {
      // Oferta criada por um POST que terminou depois de fechar/reabrir: não
      // repete a escrita; relê a agenda atual (mesmo período e mesma conta).
      atualizarAgendaCriar();
      return;
    }
    if (state.criandoOferta) {
      $("avisoHorarios").appendChild(msg("Já existe uma criação em andamento; aguarde a resposta antes de tentar de novo.", "err"));
      return;
    }
    var atual = null;
    (agendaAtual.dias || []).forEach(function (d) {
      d.slotsLivres.forEach(function (s) {
        if (String(s.timeslot_id) === String(timeslotId)) atual = s;
      });
    });
    if (!atual) {
      $("avisoHorarios").appendChild(msg("Este horário não está mais disponível na busca atual.", "err"));
      return;
    }
    // O drawer pode ficar aberto até o slot começar: revalida no clique.
    if (!(Number(atual.start_time) * 1000 > Date.now())) {
      agendaAtual.dias.forEach(function (d) {
        d.slotsLivres = d.slotsLivres.filter(function (x) { return String(x.timeslot_id) !== String(timeslotId); });
      });
      renderAgendaCriar();
      $("avisoHorarios").appendChild(msg("Este horário já começou; atualize a agenda antes de criar.", "err"));
      return;
    }
    var token = {
      n: carga.n, c: carga.c, conta: state.contaId,
      timeslotId: timeslotId, agenda: agendaAtual, drawer: "cardCriar",
    };
    state.criandoOferta = token;
    var conta = token.conta;
    var rotulo = "Conta: " + rotuloConta(conta) + ". ";
    botao.disabled = true;
    limpar($("avisoHorarios"));
    var r;
    try {
      r = await api(FS_BASE + "/contas/" + conta + "/ofertas", {
        method: "POST",
        body: { timeslotId: timeslotId },
      });
    } finally {
      if (state.criandoOferta === token) state.criandoOferta = null;
      if (botao && botao.isConnected) botao.disabled = false;
    }
    // Fechar/reabrir, trocar de conta ou atualizar a agenda invalida o retorno.
    var corrente = state.contaGen === token.c
      && state.seq.horarios === token.n
      && state.agenda === token.agenda
      && drawerAberto === token.drawer
      && state.contaId === token.conta;
    if (!corrente) {
      // Sem ressuscitar feedback/detalhe antigo. Se a MESMA conta está com o
      // drawer aberto, o slot criado fica inválido na busca atual; o clique
      // nele apenas relê a agenda, nunca dispara outro POST.
      if (r && r.ok && state.contaId === token.conta && state.contaGen === token.c
        && drawerAberto === "cardCriar" && state.agenda) {
        if (!state.agenda.slotsConcluidos) state.agenda.slotsConcluidos = {};
        state.agenda.slotsConcluidos[String(token.timeslotId)] = true;
        if (!state.agenda.carregando) renderAgendaCriar();
      }
      return;
    }
    renderResultado($("avisoHorarios"), r, rotulo);
    if (!r.ok) return;
    var novoId = r.dados && idNumero(r.dados.flash_sale_id);
    agendaAtual.dias.forEach(function (d) {
      d.slotsLivres = d.slotsLivres.filter(function (x) { return String(x.timeslot_id) !== String(timeslotId); });
    });
    renderAgendaCriar();
    carregarJanela();
    await carregarOfertas(false);
    if (novoId && state.contaId === conta && state.contaGen === token.c
      && state.seq.horarios === token.n && state.agenda === token.agenda
      && drawerAberto === token.drawer) {
      abrirDetalhe(novoId);
    }
  }

  // ---------- Recorrência diária (V1 · painel integrado) ----------
  // A prévia local lê oferta-base, saldo, preços, critérios e janelas nas rotas existentes
  // (3, 1, 4, 5). Salvar, ligar/pausar, a prévia do servidor e o histórico usam a API de
  // recorrência do backend (RECORRENCIA-CONTRATO.md §1–§5). Nenhuma rota daqui cria oferta:
  // a execução é só do worker do servidor (flag desligada por padrão).
  function recPath(conta, sufixo) { return FS_BASE + "/contas/" + conta + "/recorrencia" + (sufixo || ""); }
  var R = window.VFRecorrenciaFS;
  var HIST_LIMITE = 20;
  var DIAS_JANELA = 7;
  var WD = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  var DSTATUS = {
    ocupado: ["Dia ocupado", "t-warning", "■"],
    sem_periodo: ["Sem período integral", "t-warning", "▲"],
    sem_itens: ["Sem itens elegíveis", "t-danger", "✕"],
    pausado: ["Não agendado", "t-neutral", "‖"],
    hoje_livre: ["Fora da janela", "t-neutral", "–"],
    sem_base: ["Sem oferta-base", "t-neutral", "○"],
    proxima: ["Próxima criação", "t-primary", "◆"],
    pendente: ["Aguardando confirmação", "t-warning", "◌"],
    pulada: ["Dia pulado", "t-neutral", "–"],
    planejado: ["Planejado", "t-neutral", "◇"],
    agendado: ["Agendado pela recorrência", "t-success", "●"],
    em_andamento: ["Em andamento (recorrência)", "t-info", "▶"],
  };
  function dstatus(s) { return DSTATUS[s] || [s || "?", "t-neutral", "?"]; }
  var TOM_EXEC = {
    criada: "t-success", reconciliada: "t-success",
    parcial: "t-warning", sem_itens: "t-warning", itens_pendentes: "t-warning", incerta: "t-warning",
    falhou: "t-danger", pulada: "t-neutral", pendente: "t-neutral", criando: "t-info",
  };
  var MOTIVO = {
    saldo0: ["Saldo 0", "t-danger"],
    arred0: ["Arredondou para 0", "t-warning"],
    fixo_maior: ["Fixo maior que o saldo da variação", "t-warning"],
    limite: ["Limite do anúncio atingido", "t-neutral"],
    revalidar: ["Revalidar desconto", "t-warning"],
    excluido: ["Excluído pela operação", "t-neutral"],
    inativa: ["Inativa na base", "t-neutral"],
    regra_invalida: ["Regra inválida", "t-danger"],
    desconto_acima: ["Desconto acima do máximo", "t-warning"],
  };

  function badge(tom, glifo, texto) {
    // Tons "t-*" das tabelas acima viram a tag semântica do design system (is-*).
    var b = el("span", null, "sfs-tag " + String(tom || "").replace(/^t-/, "is-"));
    if (glifo) { var i = el("span", glifo); i.setAttribute("aria-hidden", "true"); b.appendChild(i); }
    b.appendChild(document.createTextNode(texto));
    return b;
  }
  function brl(n) { return n == null ? "—" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); }
  function pct(x) { return x == null ? "—" : (Math.round(x * 1000) / 10).toLocaleString("pt-BR") + "%"; }
  function fmtDia(d, off) {
    var r = off === 0 ? " (hoje)" : off === 1 ? " (amanhã)" : "";
    return WD[d.getDay()] + " " + pad2(d.getDate()) + "/" + pad2(d.getMonth() + 1) + r;
  }
  function novaConfig() { return { baseId: null, regra: { modo: "pct", valor: "50" }, rascunhos: { pct: "50", fixo: "10" }, excecoes: {}, sujo: false }; }
  function novoServidor() {
    return { carregando: false, carregado: false, erro: null, rec: null, salvando: false, alternando: false, acao: null,
      previa: null, hist: { carregando: false, erro: null, dados: null } };
  }
  function marcarSujo() { configDaConta().sujo = true; }
  function versaoSnap(rec) { var v = rec && rec.base ? rec.base.snapshotVersao : null; return v == null ? "snapshot (versão não informada)" : "snapshot v" + v; }
  function dataIso(iso) { var d = iso ? new Date(iso) : null; return d && !isNaN(d.getTime()) ? fmtCurto(Math.floor(d.getTime() / 1000)) : "—"; }
  // Previsão de agendamento é do servidor: formata no fuso configurado, nunca
  // no fuso do navegador de quem está olhando.
  function dataIsoNoFuso(iso, timeZone) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return null;
    try {
      var partes = new Intl.DateTimeFormat("pt-BR", {
        timeZone: timeZone || "America/Sao_Paulo",
        day: "2-digit", month: "2-digit", year: "numeric",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).formatToParts(d);
      var p = {};
      partes.forEach(function (x) { p[x.type] = x.value; });
      return p.day + "/" + p.month + "/" + p.year + " " + p.hour + ":" + p.minute;
    } catch (_) {
      return null;
    }
  }
  function diaBr(s) { var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(String(s || "")); return m ? m[3] + "/" + m[2] + "/" + m[1] : (s || "—"); }
  // Contrato aditivo: worker.modo "por_vigencia" liga o texto novo (ao ligar/virada do dia,
  // sem janela fixa de 09:00). Sem o campo, a UI legada continua idêntica.
  function modoPorVigencia() {
    var rec = state.rec.servidor && state.rec.servidor.rec;
    return !!(rec && rec.worker && rec.worker.modo === "por_vigencia");
  }
  // "Última tentativa" é o instante da tentativa (finalizadoEm) ou, sem ele, o dia civil
  // em que ela correu (diaExecucao). Nunca usa `dia`, que é a vigência registrada.
  function dataTentativa(x) {
    if (!x) return "—";
    if (x.finalizadoEm) {
      var rec = state.rec.servidor && state.rec.servidor.rec;
      var tz = rec && rec.worker && rec.worker.timezone;
      return dataIsoNoFuso(x.finalizadoEm, tz) || dataIso(x.finalizadoEm);
    }
    if (x.diaExecucao) return diaBr(x.diaExecucao);
    return "em andamento";
  }
  // Falha e pendência em destaque no modo novo; o legado mantém os tons anteriores.
  function tomExecucao(x, porVigencia) {
    var s = x && x.status;
    if (porVigencia) {
      if (s === "falhou") return "t-danger";
      if (s === "incerta" || s === "itens_pendentes" || s === "criando" || s === "pendente") return "t-warning";
    }
    return TOM_EXEC[s] || "t-neutral";
  }
  // Confirmação só vale se o bruto for o MESMO dia e a MESMA oferta do item exibido.
  function mesmoDiaDoBruto(data, bruto) {
    if (!data || !bruto) return false;
    var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(String(bruto.data || ""));
    if (!m) return false;
    return Number(m[1]) === data.getFullYear() && Number(m[2]) === data.getMonth() + 1 && Number(m[3]) === data.getDate();
  }
  // Dias da prévia do servidor. No modo novo, "agendado" só vale com confirmação ao vivo
  // (confirmadaAoVivo === true) do mesmo dia/oferta. Índice repetido ou data divergente
  // fica ambíguo e não confirma; status legado/histórico também não confirmam.
  function diasDaPrevia(pv) {
    var plano = R.diasDoServidor(pv && pv.dias);
    if (!modoPorVigencia()) return plano;
    var porIndice = {};
    (Array.isArray(pv && pv.dias) ? pv.dias : []).forEach(function (d, i) {
      var k = d && d.indice != null ? Number(d.indice) : i;
      var chave = Number.isSafeInteger(k) ? String(k) : "?" + i;
      (porIndice[chave] || (porIndice[chave] = [])).push(d || {});
    });
    plano.forEach(function (x) {
      var lista = Number.isSafeInteger(x.off) ? porIndice[String(x.off)] || [] : [];
      var b = lista.length === 1 && mesmoDiaDoBruto(x.data, lista[0]) ? lista[0] : null;
      var mesmaOferta = !!(b && b.ofertaExistente && x.oferta &&
        b.ofertaExistente.flashSaleId != null &&
        String(b.ofertaExistente.flashSaleId) === String(x.oferta.flash_sale_id));
      x.confirmadaAoVivo = !!(mesmaOferta && b.confirmadaAoVivo === true);
      x.motivoCodigo = b && b.motivoCodigo != null ? String(b.motivoCodigo) : null;
      if (x.status === "agendado" && !(x.confirmadaAoVivo && x.oferta)) x.status = "pendente";
    });
    return plano;
  }

  function configDaConta() {
    var id = state.contaId;
    if (!id) return novaConfig();
    if (!state.rec.porConta[id]) state.rec.porConta[id] = novaConfig();
    return state.rec.porConta[id];
  }

  function reiniciarRecorrencia() {
    state.seq.janela++; state.seq.base++;
    state.seq.recServ++; state.seq.recAcao++; state.seq.recPrevia++; state.seq.recHist++;
    state.rec.servidor = novoServidor();
    state.rec.janela = { ofertas: [], horarios: [], criterios: null, carregada: false, erro: null };
    state.rec.base = { id: null, dados: null, carregando: false, erro: null };
    state.rec.diaSel = null;
    renderRecorrencia();
  }

  function limitesJanela() {
    var hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    var fim = new Date(hoje.getTime()); fim.setDate(fim.getDate() + DIAS_JANELA);
    return { inicioDia: Math.floor(hoje.getTime() / 1000), fim: Math.floor(fim.getTime() / 1000) - 1 };
  }

  async function carregarJanela() {
    if (!state.contaId) return;
    var g = novaCarga("janela");
    var conta = state.contaId;
    var lim = limitesJanela();
    var agora = Math.floor(Date.now() / 1000);
    var rs = await Promise.all([
      api(FS_BASE + "/contas/" + conta + "/ofertas?type=0&offset=0&limit=100&startTime=" + lim.inicioDia + "&endTime=" + lim.fim),
      api(FS_BASE + "/contas/" + conta + "/horarios?startTime=" + agora + "&endTime=" + lim.fim),
      api(FS_BASE + "/contas/" + conta + "/criterios"),
    ]);
    if (!vigente(g)) return;
    var j = state.rec.janela;
    var erros = [];
    if (rs[0].ok) j.ofertas = rs[0].dados && Array.isArray(rs[0].dados.flash_sale_list) ? rs[0].dados.flash_sale_list : [];
    else erros.push("ofertas da semana: " + erroTexto(rs[0]));
    if (rs[1].ok) j.horarios = Array.isArray(rs[1].dados) ? rs[1].dados : [];
    else erros.push("horários da Shopee: " + erroTexto(rs[1]));
    j.criterios = rs[2].ok ? rs[2].dados || null : null;
    j.carregada = rs[0].ok && rs[1].ok;
    j.erro = erros.length ? erros.join(" · ") : null;
    renderRecorrencia();
  }

  async function carregarBase(id) {
    var fsId = idNumero(id);
    if (!state.contaId || !fsId) return;
    var g = novaCarga("base");
    var conta = state.contaId;
    state.rec.base = { id: fsId, dados: null, carregando: true, erro: null };
    renderRecorrencia();
    renderOfertas();
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + fsId + "/itens?offset=0&limit=100");
    if (!vigente(g)) return;
    state.rec.base.carregando = false;
    if (!r.ok) state.rec.base.erro = erroTexto(r);
    else state.rec.base.dados = R.normalizarBase(r.dados || {});
    renderRecorrencia();
  }

  function usarComoBase(of) {
    var cfg = configDaConta();
    var id = idNumero(of.flash_sale_id);
    if (!id || !R.podeSerBase(of).ok) return;
    if (cfg.baseId !== id) { cfg.baseId = id; cfg.excecoes = {}; cfg.sujo = true; }
    carregarBase(id);
  }

  function celulaRecorrencia(of) {
    var c = td(null, null, "Recorrência");
    var id = Number(of.flash_sale_id);
    if (state.rec.base.id != null && id === Number(state.rec.base.id)) { c.appendChild(badge("t-primary", "◆", "Oferta-base")); return c; }
    var pb = R.podeSerBase(of);
    if (!pb.ok) { c.appendChild(el("span", pb.motivo, "sfs-sub")); return c; }
    var b = btn("Usar como base", "ghost");
    b.setAttribute("data-acao", "usar-base");
    b.title = "Usar esta oferta como modelo da recorrência diária";
    b.addEventListener("click", function () { usarComoBase(of); mostrarAba("recorrencia"); });
    c.appendChild(b);
    return c;
  }

  function simulacaoAtual() {
    var cfg = configDaConta();
    var b = state.rec.base;
    if (!cfg.baseId || !b.dados || b.id !== cfg.baseId) return null;
    var cr = state.rec.janela.criterios;
    return R.simular(b.dados, cfg, { descontoMinimo: R.descontoMinimoDosCriterios(cr), descontoMaximo: R.descontoMaximoDosCriterios(cr) });
  }

  // Com a prévia do servidor vigente (mesmo rascunho), os dias são os dele (sabe o que a
  // recorrência já agendou); senão, plano local com as janelas reais da Shopee.
  function planoAtual(sim) {
    var pv = previaServidorVigente();
    if (pv) return diasDaPrevia(pv);
    var j = state.rec.janela;
    if (!j.carregada) return [];
    var rec = state.rec.servidor && state.rec.servidor.rec;
    return R.planejarDias({
      agora: new Date(), dias: DIAS_JANELA, ofertas: j.ofertas, horarios: j.horarios,
      ligada: !!(rec && rec.ativa && rec.worker && rec.worker.habilitado && !configDaConta().sujo),
      temItens: !!(sim && sim.variacoesOk > 0 && !sim.bloqueio), semBase: !sim,
    });
  }

  // ---------- API de recorrência (contrato do backend) ----------
  async function carregarRecServidor() {
    if (!state.contaId) return;
    var g = novaCarga("recServ");
    var conta = state.contaId;
    state.rec.servidor.carregando = true;
    var r = await api(recPath(conta));
    if (!vigente(g)) return;
    var sv = state.rec.servidor;
    sv.carregando = false;
    if (!r.ok) { sv.erro = erroTexto(r); sv.carregado = false; atualizarPainel(); return; }
    aplicarRec(r);
  }

  // Resposta no shape do GET (§1): guarda o estado salvo e, se o rascunho não tem edição
  // pendente, alinha os campos à configuração salva.
  function aplicarRec(r) {
    var sv = state.rec.servidor;
    sv.carregado = true;
    sv.erro = null;
    sv.rec = r.recorrencia || null;
    var cfg = configDaConta();
    var h = R.configDoServidor(sv.rec);
    if (h && h.baseId && !cfg.sujo) {
      cfg.baseId = h.baseId; cfg.regra = h.regra; cfg.rascunhos = h.rascunhos; cfg.excecoes = h.excecoes;
      if (state.rec.base.id !== h.baseId) carregarBase(h.baseId);
      renderOfertas();
      carregarPreviaServidor();
    }
    atualizarPainel();
  }

  async function salvarRecorrencia() {
    var sv = state.rec.servidor;
    var p = R.payloadConfig(configDaConta());
    if (!state.contaId || !p.ok || sv.salvando || sv.alternando || !sv.carregado) return;
    var g = novaCarga("recAcao");
    var conta = state.contaId;
    var enviado = JSON.stringify(p.body);
    sv.salvando = true;
    sv.acao = null;
    atualizarPainel();
    var r = await api(recPath(conta), { method: "PUT", body: p.body });
    if (!vigente(g)) return;
    sv.salvando = false;
    if (!r.ok) {
      sv.acao = { tipo: "err", texto: "Não foi salvo: " + erroTexto(r) };
      atualizarPainel();
      return;
    }
    // Só limpa o "não salvo" se ninguém mexeu nos campos enquanto o PUT corria.
    var atual = R.payloadConfig(configDaConta());
    if (atual.ok && JSON.stringify(atual.body) === enviado) configDaConta().sujo = false;
    sv.acao = { tipo: "ok", texto: "Configuração salva. Nenhuma oferta foi criada e a oferta-base não foi alterada." };
    aplicarRec(r);
    carregarHistorico();
  }

  async function alternarRecorrencia() {
    var sv = state.rec.servidor;
    if (!state.contaId || !sv || !sv.rec || sv.alternando || sv.salvando) return;
    var pausar = !!sv.rec.ativa;
    if (!pausar) {
      var w = sv.rec.worker || {};
      var t = "Ligar a recorrência diária desta loja com a configuração salva (oferta-base " + sv.rec.base.flashSaleId + ", " + versaoSnap(sv.rec) + ")?";
      if (modoPorVigencia()) {
        t += w.habilitado
          ? "\n\nA execução automática está habilitada. Ao ligar e na virada do dia, a recorrência tenta manter uma próxima diária agendada (" + (w.timezone || "") + ")."
          : "\n\nA execução automática está desligada no servidor: nada é criado até ela ser habilitada.";
      } else {
        t += w.habilitado
          ? "\n\nA execução automática está habilitada no servidor: a partir de " + (w.horaLocal || "—") + " (" + (w.timezone || "") + ") ela cria 1 oferta por dia livre."
          : "\n\nA execução automática está desligada no servidor: nada é criado até ela ser habilitada.";
      }
      t += "\nPausar depois não cancela ofertas já criadas.";
      if (configDaConta().sujo) t += "\n\nAtenção: as alterações não salvas dos campos NÃO entram.";
      if (!window.confirm(t)) return;
    }
    var g = novaCarga("recAcao");
    var conta = state.contaId;
    sv.alternando = true;
    sv.acao = null;
    atualizarPainel();
    var r = await api(recPath(conta, "/pausa"), { method: "POST", body: { pausada: pausar } });
    if (!vigente(g)) return;
    sv.alternando = false;
    if (!r.ok) {
      sv.acao = { tipo: "err", texto: (pausar ? "Não pausou: " : "Não ligou: ") + erroTexto(r) };
      atualizarPainel();
      return;
    }
    sv.rec = r.recorrencia || null;
    sv.acao = { tipo: "ok", texto: pausar ? "Recorrência pausada. Ofertas já criadas ou agendadas continuam valendo." : "Recorrência ligada." };
    atualizarPainel();
    carregarPreviaServidor();
    carregarHistorico();
  }

  // Prévia do servidor (§4): somente leitura, com o rascunho atual dos campos.
  async function carregarPreviaServidor() {
    var p = R.payloadPrevia(configDaConta(), DIAS_JANELA);
    var sv = state.rec.servidor;
    if (!state.contaId || !p.ok || !sv.carregado) return;
    var g = novaCarga("recPrevia");
    var conta = state.contaId;
    sv.previa = { chave: JSON.stringify(p.body), dados: null, erro: null, carregando: true };
    atualizarPainel();
    var r = await api(recPath(conta, "/previa"), { method: "POST", body: p.body });
    if (!vigente(g)) return;
    sv.previa.carregando = false;
    if (!r.ok) sv.previa.erro = erroTexto(r);
    else sv.previa.dados = r;
    atualizarPainel();
  }

  function previaServidorVigente() {
    var sv = state.rec.servidor;
    if (!sv || !sv.previa || !sv.previa.dados) return null;
    var p = R.payloadPrevia(configDaConta(), DIAS_JANELA);
    return p.ok && JSON.stringify(p.body) === sv.previa.chave ? sv.previa.dados : null;
  }

  async function carregarHistorico() {
    if (!state.contaId) return;
    var g = novaCarga("recHist");
    var conta = state.contaId;
    var h = state.rec.servidor.hist;
    h.carregando = true;
    var r = await api(recPath(conta, "/historico?offset=0&limit=" + HIST_LIMITE));
    if (!vigente(g)) return;
    h = state.rec.servidor.hist;
    h.carregando = false;
    h.erro = r.ok ? null : erroTexto(r);
    if (r.ok) h.dados = r;
    atualizarPainel();
  }

  function textoServidor() {
    var sv = state.rec.servidor;
    var cfg = configDaConta();
    if (!sv || (!sv.carregado && !sv.erro)) return ["Lendo a recorrência salva desta loja…", "info"];
    if (sv.erro) return ["Não foi possível ler a recorrência salva desta loja: " + sv.erro + " Os campos abaixo são um rascunho que não é salvo; nada é agendado.", "err"];
    var rec = sv.rec;
    if (!rec) return ["Nenhuma recorrência salva nesta loja. Configure e salve: salvar não cria oferta e a recorrência começa pausada." + (cfg.sujo ? " Há alterações não salvas." : ""), "warn"];
    var w = rec.worker || {};
    var porVigencia = modoPorVigencia();
    var t, tom;
    if (!rec.ativa) {
      t = "Recorrência salva (" + versaoSnap(rec) + ") e pausada: nenhuma oferta nova é criada. Ofertas já criadas continuam valendo.";
      if (porVigencia) t += " Ao ligar e na virada do dia, ela tenta manter uma próxima diária agendada.";
      tom = "info";
    }
    else if (!w.habilitado) { t = "Recorrência ligada, mas a execução automática está desligada no servidor: nenhuma oferta é criada até ela ser habilitada."; tom = "warn"; }
    else if (porVigencia) {
      t = "Recorrência ligada. Ao ligar e na virada do dia, a recorrência tenta manter uma próxima diária agendada (" + (w.timezone || "America/Sao_Paulo") + ").";
      tom = "ok";
    }
    else if (w.aguardandoTentativaHoje) { t = "Recorrência ligada. Aguardando tentativa de agendamento hoje, para um dia futuro."; tom = "ok"; }
    else {
      var prox = dataIsoNoFuso(w.proximaExecucaoEm, w.timezone);
      if (prox) {
        t = "Recorrência ligada. Próxima janela de agendamento: " + prox + " (" + (w.timezone || "") + ").";
        tom = "ok";
      } else {
        t = "Recorrência ligada. Não foi possível exibir a próxima janela de agendamento no fuso configurado; confira o fuso do servidor.";
        tom = "warn";
      }
    }
    if (cfg.sujo) { t += " Há alterações não salvas: a execução usa a configuração salva."; tom = "warn"; }
    return [t, tom];
  }

  function renderSwitch() {
    var sv = state.rec.servidor;
    var rec = sv && sv.rec;
    var sw = $("recSwitch");
    sw.disabled = !rec || !!sv.alternando || !!sv.salvando || !state.contaId;
    sw.setAttribute("aria-checked", rec && rec.ativa ? "true" : "false");
    var txt = !rec ? "Desligada" : rec.ativa ? "Ligada" : "Pausada";
    $("recSwitchTxt").textContent = txt;
    sw.title = !state.contaId ? "" : !rec ? "Salve a configuração para poder ligar." : rec.ativa ? "Pausar: para de criar dias novos, sem cancelar ofertas." : (modoPorVigencia() ? "Ligar com a configuração salva: tenta agendar ao ligar e na virada do dia." : "Ligar com a configuração salva.");
    var ts = $("tabRecStatus");
    ts.textContent = txt;
    ts.className = "vf-status " + (!rec ? "is-empty" : rec.ativa ? "is-success" : "is-warning");
  }

  // Cartão padrão da recorrência: cabeçalho (título + apoio + ações) e corpo.
  function cartao(titulo, apoio, id) {
    var c = el("section", null, "vf-card");
    if (id) c.id = id;
    var h = el("div", null, "vf-card__header");
    var tt = el("div");
    tt.appendChild(el("h3", titulo, "vf-card__title"));
    if (apoio) tt.appendChild(el("p", apoio, "sfs-hint"));
    h.appendChild(tt);
    c.appendChild(h);
    var b = el("div", null, "vf-card__body");
    c.appendChild(b);
    return { el: c, header: h, body: b };
  }

  function renderPreviaServidor(col) {
    var sv = state.rec.servidor;
    var c = cartao("Conferência no servidor", "Somente leitura: não grava nem cria oferta.");
    var box = el("div", null, "sfs-horarios");
    box.id = "recPreviaServidor";
    var pv = previaServidorVigente();
    var p = R.payloadPrevia(configDaConta(), DIAS_JANELA);
    if (sv.previa && sv.previa.carregando) box.appendChild(el("p", "Conferindo no servidor (somente leitura)…", "sfs-hint"));
    else if (sv.previa && sv.previa.erro) box.appendChild(msg("A conferência no servidor falhou: " + sv.previa.erro, "err"));
    else if (pv) {
      var si = pv.simulacao || {};
      var d = pv.desconto || {};
      var dl = el("dl", null, "sfs-dl");
      var par = function (t, v) { dl.appendChild(el("dt", t)); dl.appendChild(el("dd", v, "num")); };
      par("Anúncios", (si.anunciosOk == null ? "?" : si.anunciosOk) + " / " + R.MAX_ANUNCIOS);
      par("Variações", (si.variacoesOk == null ? "?" : si.variacoesOk) + " / " + (si.variacoesTotal == null ? "?" : si.variacoesTotal));
      par("Unidades", (si.unidades == null ? "?" : si.unidades) + " un.");
      par("Desconto aceito", (d.minimo == null ? "—" : pct(d.minimo)) + " a " + (d.maximo == null ? "—" : pct(d.maximo)));
      box.appendChild(el("p", "Servidor (somente leitura, " + (pv.timezone || "") + ")", "sfs-hint"));
      box.appendChild(dl);
      if (si.bloqueio) box.appendChild(msg("Bloqueio do servidor: " + si.bloqueio + ".", "err"));
      (Array.isArray(pv.avisos) ? pv.avisos : []).forEach(function (a) { box.appendChild(msg(String(a), "warn")); });
    } else if (sv.previa && sv.previa.dados) {
      box.appendChild(el("p", "Os campos mudaram desde a última conferência no servidor.", "sfs-hint"));
    } else {
      box.appendChild(el("p", "Confira a regra com os dados do servidor antes de ligar.", "sfs-hint"));
    }
    var b = btn(pv ? "Conferir de novo" : "Conferir no servidor", "secondary");
    b.id = "btnConferirServidor";
    b.disabled = !p.ok || !sv.carregado || !!(sv.previa && sv.previa.carregando);
    b.addEventListener("click", function () { carregarPreviaServidor(); });
    c.header.appendChild(b);
    c.body.appendChild(box);
    col.appendChild(c.el);
  }

  function renderHistorico(col) {
    var h = state.rec.servidor.hist;
    var c = cartao("Histórico de execuções", "O que a recorrência criou ou pulou, dia a dia.", "recHistorico");
    var b = btn("Atualizar", "ghost");
    b.disabled = h.carregando;
    b.addEventListener("click", function () { carregarHistorico(); });
    c.header.appendChild(b);
    if (h.erro) c.body.appendChild(msg("Não foi possível ler o histórico: " + h.erro, "err"));
    else if (!h.dados) c.body.appendChild(el("p", h.carregando ? "Carregando histórico…" : "Histórico ainda não carregado.", "sfs-hint"));
    else {
      var ex = Array.isArray(h.dados.execucoes) ? h.dados.execucoes : [];
      if (!ex.length) c.body.appendChild(el("p", "Nenhuma execução registrada nesta loja.", "sfs-hint"));
      var porVigencia = modoPorVigencia();
      var ul = el("ul", null, "sfs-hist");
      ex.forEach(function (x) {
        var li = el("li");
        if (porVigencia) {
          li.setAttribute("data-exec-status", x.status || "");
          li.setAttribute("data-exec-tom", tomExecucao(x, true).replace(/^t-/, ""));
        }
        var topo = el("div", null, "sfs-hist__topo");
        topo.appendChild(el("span", porVigencia ? "Vigência registrada: " + diaBr(x.dia) : "Dia " + diaBr(x.dia)));
        topo.appendChild(badge(tomExecucao(x, porVigencia), null, x.statusLabel || x.status || "—"));
        li.appendChild(topo);
        if (porVigencia) li.appendChild(el("span", "Última tentativa: " + dataTentativa(x), "sfs-sub"));
        var partes = [];
        if (x.flashSaleId) partes.push("oferta " + x.flashSaleId);
        if (x.itens) partes.push(x.itens.anuncios + " anúncios · " + x.itens.unidades + " un." + (x.itens.ignorados ? " · " + x.itens.ignorados + " ignorada(s)" : ""));
        if (x.erroCodigo) partes.push(x.erroCodigo);
        if (!porVigencia) partes.push("registrada " + dataIso(x.criadoEm));
        if (partes.length) li.appendChild(el("span", partes.join(" · "), "sfs-sub"));
        ul.appendChild(li);
      });
      if (ex.length) c.body.appendChild(ul);
      if (Number(h.dados.total) > ex.length) c.body.appendChild(el("p", "Mostrando as " + ex.length + " mais recentes de " + h.dados.total + ".", "sfs-hint"));
    }
    col.appendChild(c.el);
  }

  function explicarDia(x) {
    var t;
    switch (x.status) {
      case "ocupado": t = x.oferta ? "Já existe a oferta " + x.oferta.flash_sale_id + " (" + fmtTs(Number(x.oferta.start_time)) + " → " + fmtTs(Number(x.oferta.end_time)) + "). A recorrência não cria outra oferta no mesmo dia." : "Já existe oferta neste dia. A recorrência não cria outra."; break;
      case "agendado": t = "Oferta " + (x.oferta ? x.oferta.flash_sale_id + " (" + fmtTs(Number(x.oferta.start_time)) + " → " + fmtTs(Number(x.oferta.end_time)) + ")" : "") + " criada pela recorrência para este dia. Pausar não a cancela."; break;
      case "em_andamento": t = "Oferta " + (x.oferta ? x.oferta.flash_sale_id : "") + " da recorrência em andamento."; break;
      case "proxima": t = "Primeiro dia livre que a recorrência criaria" + (x.timeslotId ? " (timeslot " + x.timeslotId + ")" : "") + "."; break;
      case "planejado": t = "Dia seguinte da sequência, se nada mudar" + (x.timeslotId ? " (timeslot " + x.timeslotId + ")" : "") + "."; break;
      case "pendente": t = x.motivoCodigo === "LEITURA_INCOMPLETA"
        ? "A consulta de horários da Shopee veio incompleta. Aguardando nova consulta."
        : "A oferta deste dia ainda não foi confirmada ao vivo na conferência. Não trate como agendada até a confirmação do servidor."; break;
      case "pulada": t = "O servidor pulou este dia na execução; o motivo registrado está abaixo."; break;
      case "sem_periodo": t = "A Shopee não ofereceu janela integral (00:00–23:59) neste dia. O dia seria pulado."; break;
      case "hoje_livre": t = "A janela integral de hoje já começou. A recorrência só cria dias futuros."; break;
      case "sem_base": t = "Escolha uma oferta-base para simular este dia (timeslot " + x.timeslotId + " disponível)."; break;
      case "sem_itens": t = "Nenhuma variação passa nas regras atuais. O dia seria pulado."; break;
      case "pausado": t = "Janela integral disponível" + (x.timeslotId ? " (timeslot " + x.timeslotId + ")" : "") + ", mas nada é criado: a recorrência está pausada, sem configuração salva ou com a execução automática desligada no servidor."; break;
      default: t = "";
    }
    if (x.motivoCodigo) t += (t ? " " : "") + "Motivo informado pelo servidor: " + x.motivoCodigo + ".";
    return t;
  }

  function regraTexto(regra) {
    if (!regra || regra.modo === "excluir") return "excluído";
    if (regra.valor == null) return "regra inválida";
    return (regra.modo === "pct" ? regra.valor + "% do saldo por variação" : "fixo " + regra.valor + " un. por variação") + (regra.herdada ? "" : " (exceção)");
  }

  // Redesenha preservando o foco e o cursor do campo em edição (chave estável data-k).
  function comFoco(fn) {
    var a = document.activeElement;
    var k = a && a.getAttribute ? a.getAttribute("data-k") : null;
    var ini = null, fim = null;
    try { ini = a.selectionStart; fim = a.selectionEnd; } catch (_) { /* select/checkbox */ }
    fn();
    if (!k) return;
    var n = document.querySelector('[data-k="' + k + '"]');
    if (!n || n === a) return;
    n.focus({ preventScroll: true });
    try { if (ini != null) n.setSelectionRange(ini, fim); } catch (_) { /* sem seleção */ }
  }

  var TOM_BANNER = { ok: "is-success", info: "is-info", warn: "is-warning", err: "is-danger" };

  function renderRecorrencia() {
    if (!$("painelRecorrencia") || !R) return;
    if (!state.rec.servidor) state.rec.servidor = novoServidor();
    comFoco(desenharRecorrencia);
  }
  function atualizarPainel() { renderRecorrencia(); }

  function desenharRecorrencia() {
    renderSwitch();
    var corpo = $("recCorpo");
    limpar(corpo);
    if (!state.contaId) { $("recServidor").textContent = ""; $("recServidor").hidden = true; return; }
    var ts = textoServidor();
    $("recServidor").hidden = false;
    $("recServidor").className = "vf-banner vf-banner--compact sfs-rec__estado " + (TOM_BANNER[ts[1]] || "");
    $("recServidor").textContent = ts[0];
    var sim = simulacaoAtual();
    var colA = el("div", null, "sfs-rec__col");
    var colB = el("div", null, "sfs-rec__col");
    renderConfig(colA, sim);
    renderAnuncios(colA, sim);
    renderResumo(colB, sim);
    renderDias(colB, sim);
    renderPreviaServidor(colB);
    renderHistorico(colB);
    corpo.appendChild(colA);
    corpo.appendChild(colB);
  }

  // 1. Oferta-base + regra geral de estoque + salvar.
  function renderConfig(col, sim) {
    var cfg = configDaConta();
    var sv = state.rec.servidor;
    var c = cartao("Configuração", "Escolha a oferta que serve de modelo e quanto estoque cada dia recebe.");
    var grid = el("div", null, "sfs-config-grid");
    grid.id = "recConfig";

    var sel = selectSm();
    sel.id = "recBaseSelect";
    sel.setAttribute("data-k", "base");
    addOption(sel, "", "Escolha uma oferta-base");
    var vistos = {};
    state.ofertas.lista.forEach(function (of) {
      var pb = R.podeSerBase(of);
      var id = Number(of.flash_sale_id);
      vistos[id] = true;
      var o = document.createElement("option");
      o.value = String(id);
      o.textContent = fmtPeriodo(Number(of.start_time), Number(of.end_time)) + " · " + (of.item_count == null ? "?" : of.item_count) + " anúncios · ID " + id + (pb.ok ? "" : " (" + pb.motivo + ")");
      o.disabled = !pb.ok;
      sel.appendChild(o);
    });
    if (cfg.baseId && !vistos[cfg.baseId]) addOption(sel, String(cfg.baseId), "ID " + cfg.baseId + " (fora desta página da lista)");
    sel.value = cfg.baseId ? String(cfg.baseId) : "";
    sel.addEventListener("change", function () {
      var id = idNumero(sel.value);
      var cc = configDaConta();
      if (!id) {
        cc.baseId = null; cc.excecoes = {}; cc.sujo = true; state.seq.base++;
        state.rec.base = { id: null, dados: null, carregando: false, erro: null };
        renderRecorrencia(); renderOfertas();
        return;
      }
      var of = state.ofertas.lista.filter(function (x) { return Number(x.flash_sale_id) === id; })[0];
      if (of) usarComoBase(of);
    });
    var fb = campo("Oferta-base", sel);
    fb.appendChild(el("span", "Itens, variações e preços promocionais vêm daqui; a base nunca é alterada. Máx. " + R.MAX_ANUNCIOS + " anúncios.", "vf-field__hint"));
    grid.appendChild(fb);

    var fr = el("div", null, "vf-field");
    fr.appendChild(el("span", "Estoque por dia · regra geral", "vf-field__label"));
    var linha = el("div", null, "sfs-regra");
    var seg = el("div", null, "vf-segmented");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Tipo de regra de estoque");
    [["pct", "% do saldo"], ["fixo", "Quantidade fixa"]].forEach(function (m) {
      var bt = el("button", m[1], "vf-segmented__item" + (cfg.regra.modo === m[0] ? " is-active" : ""));
      bt.type = "button";
      bt.setAttribute("data-acao", "regra-" + m[0]);
      bt.setAttribute("data-k", "regra-" + m[0]);
      bt.setAttribute("aria-pressed", cfg.regra.modo === m[0] ? "true" : "false");
      bt.addEventListener("click", function () {
        var cc = configDaConta();
        if (cc.regra.modo === m[0]) return;
        cc.rascunhos[cc.regra.modo] = cc.regra.valor;
        cc.regra = { modo: m[0], valor: cc.rascunhos[m[0]] };
        cc.sujo = true;
        renderRecorrencia();
      });
      seg.appendChild(bt);
    });
    linha.appendChild(seg);
    var inp = document.createElement("input");
    inp.type = "text";
    inp.inputMode = "numeric";
    inp.id = "recRegraValor";
    inp.className = "vf-input vf-input--sm";
    inp.setAttribute("data-k", "regra-valor");
    inp.value = cfg.regra.valor;
    inp.setAttribute("aria-label", cfg.regra.modo === "pct" ? "Percentual do saldo por variação" : "Quantidade fixa por variação");
    var vr = R.validarRegra(cfg.regra);
    inp.setAttribute("aria-invalid", vr.ok ? "false" : "true");
    inp.addEventListener("input", function () {
      configDaConta().regra.valor = inp.value.trim();
      marcarSujo();
      renderRecorrencia();
    });
    linha.appendChild(inp);
    linha.appendChild(el("span", cfg.regra.modo === "pct" ? "% por variação" : "un. por variação", "sfs-hint"));
    fr.appendChild(linha);
    if (!vr.ok) { var er = el("span", vr.erro, "vf-field__error"); er.setAttribute("role", "alert"); fr.appendChild(er); }
    fr.appendChild(el("span", cfg.regra.modo === "pct"
      ? "Sobre o saldo de cada variação, arredondado para baixo; saldo 0 nunca entra."
      : "A mesma quantidade em cada variação; se o saldo da variação for menor, entra todo o saldo dela.", "vf-field__hint"));
    grid.appendChild(fr);
    c.body.appendChild(grid);

    var pc = R.payloadConfig(cfg);
    var rod = el("div", null, "sfs-rodape-salvar");
    var bs = btn(sv.salvando ? "Salvando…" : "Salvar configuração", "primary");
    bs.id = "btnSalvarRec";
    bs.disabled = !pc.ok || sv.salvando || sv.alternando || !sv.carregado || !!(sim && sim.bloqueio);
    bs.addEventListener("click", function () { salvarRecorrencia(); });
    rod.appendChild(bs);
    rod.appendChild(el("span", !pc.ok ? pc.erro : !sv.carregado ? "Salvar depende do servidor." : cfg.sujo ? "Há alterações não salvas. Salvar não cria oferta." : "Salvar grava a configuração e um retrato da base; não cria oferta.", "sfs-hint"));
    c.body.appendChild(rod);
    if (sv.acao) c.body.appendChild(msg(sv.acao.texto, sv.acao.tipo));
    col.appendChild(c.el);
  }

  // 2. Anúncios da base: regra por anúncio (exceção), resultado e variações.
  function renderAnuncios(col, sim) {
    var cfg = configDaConta();
    var b = state.rec.base;
    var c = cartao("Anúncios da oferta-base", "Quanto de cada anúncio entra por dia. Ajuste um anúncio específico na coluna de regra.", "recAnuncios");
    if (sim && !sim.bloqueio) {
      var seg = el("div", null, "vf-segmented");
      seg.setAttribute("role", "group");
      seg.setAttribute("aria-label", "Filtrar variações");
      [["todos", "Tudo"], ["ok", "Elegíveis"], ["ign", "Ignoradas"]].forEach(function (f) {
        var on = state.rec.previaFiltro === f[0];
        var bt = el("button", f[1], "vf-segmented__item" + (on ? " is-active" : ""));
        bt.type = "button";
        bt.setAttribute("data-previa-filtro", f[0]);
        bt.setAttribute("aria-pressed", on ? "true" : "false");
        bt.addEventListener("click", function () { state.rec.previaFiltro = f[0]; renderRecorrencia(); });
        seg.appendChild(bt);
      });
      c.header.appendChild(seg);
    }
    var vazio = function (titulo, texto) {
      var v = el("div", null, "sfs-vazio-bloco");
      v.appendChild(el("b", titulo));
      v.appendChild(el("span", texto));
      c.body.appendChild(v);
    };
    if (!cfg.baseId) vazio("Sem oferta-base", "Escolha a oferta-base acima ou use “Usar como base” na lista de ofertas. A recorrência copia itens, variações e preços promocionais dela, sem alterá-la.");
    else if (b.carregando) c.body.appendChild(el("p", "Carregando itens da oferta-base…", "sfs-hint"));
    else if (b.erro) c.body.appendChild(msg("Não foi possível ler a oferta-base: " + b.erro, "err"));
    else if (sim && sim.bloqueio) c.body.appendChild(msg("A oferta-base tem " + sim.anunciosTotal + " anúncios: o limite é " + R.MAX_ANUNCIOS + ". Escolha outra base.", "err"));
    else if (sim) {
      var f = state.rec.previaFiltro;
      var ul = el("ul", null, "sfs-anuncios");
      ul.id = "previaLista";
      sim.anuncios.forEach(function (a) {
        var vis = a.variacoes.filter(function (x) { return f === "ok" ? x.codigo === "ok" : f === "ign" ? x.codigo !== "ok" : true; });
        if (!vis.length) return;
        var li = el("li", null, "sfs-anuncio" + (a.ok ? "" : " is-fora"));
        var topo = el("div", null, "sfs-anuncio__topo");
        var sub = [{ mono: "ID " + a.itemId }, a.variacoesOk + "/" + a.variacoes.length + (a.variacoes.length === 1 ? " variação elegível" : " variações elegíveis"), "limite " + a.limite + "/comprador"];
        topo.appendChild(produto(a.imagem, a.nome || ("item " + a.itemId), sub));
        topo.appendChild(controleExcecao(cfg, a));
        var q = a.ok ? el("span", a.qtd + " un.", "sfs-anuncio__qtd num") : el("span", null, "sfs-anuncio__qtd");
        if (!a.ok) q.appendChild(badge("t-neutral", "✕", "Fora"));
        q.title = regraTexto(a.regra);
        topo.appendChild(q);
        li.appendChild(topo);
        var vl = el("ul", null, "sfs-vars");
        vis.forEach(function (x) {
          var v = el("li", null, "sfs-var");
          v.appendChild(el("span", x.nome || (x.modelId ? "Variação " + x.modelId : "Sem variação"), "sfs-var__nome"));
          v.appendChild(el("span", "saldo " + x.saldo, "num"));
          v.appendChild(el("span", brl(x.precoPromo) + " · " + pct(x.desconto) + " off", "num"));
          var qv = el("span", x.codigo === "ok" ? x.qtd + " un." : "—", "sfs-var__qtd num");
          if (x.calculo && x.calculo !== "—") qv.title = x.calculo;
          v.appendChild(qv);
          var mm = x.codigo === "ok" ? ["Elegível", "t-success"] : (MOTIVO[x.codigo] || [x.codigo, "t-neutral"]);
          var tg = badge(mm[1], x.codigo === "ok" ? "✓" : "✕", mm[0]);
          tg.classList.add("sfs-var__motivo");
          v.appendChild(tg);
          vl.appendChild(v);
        });
        li.appendChild(vl);
        ul.appendChild(li);
      });
      if (!ul.children.length) c.body.appendChild(el("p", f === "ign" ? "Nenhuma variação ignorada." : "Nenhuma variação elegível.", "sfs-hint"));
      else c.body.appendChild(ul);
      c.body.appendChild(el("p", "Simulação sobre a oferta-base real. A Shopee pode recusar itens, horários ou descontos na criação; saldo e desconto são revalidados no momento da criação.", "sfs-hint"));
    } else c.body.appendChild(el("p", "Carregando itens da oferta-base…", "sfs-hint"));
    col.appendChild(c.el);
  }

  // Regra própria de um anúncio: herda a geral, % próprio, fixo próprio ou excluir.
  function controleExcecao(cfg, a) {
    var ctl = el("div", null, "sfs-anuncio__regra");
    var e = cfg.excecoes[a.itemId] || { modo: "herdar" };
    var s = selectSm();
    s.setAttribute("data-excecao", String(a.itemId));
    s.setAttribute("data-k", "exc-" + a.itemId);
    s.setAttribute("aria-label", "Regra de " + (a.nome || "item " + a.itemId));
    [["herdar", "Regra geral"], ["pct", "% próprio"], ["fixo", "Fixo próprio"], ["excluir", "Excluir"]].forEach(function (o) { addOption(s, o[0], o[1]); });
    s.value = e.modo;
    s.addEventListener("change", function () {
      var cc = configDaConta();
      if (s.value === "herdar") delete cc.excecoes[a.itemId];
      else if (s.value === "excluir") cc.excecoes[a.itemId] = { modo: "excluir" };
      else cc.excecoes[a.itemId] = { modo: s.value, valor: s.value === "pct" ? cc.rascunhos.pct : cc.rascunhos.fixo };
      cc.sujo = true;
      renderRecorrencia();
    });
    ctl.appendChild(s);
    if (e.modo === "pct" || e.modo === "fixo") {
      var iv = document.createElement("input");
      iv.type = "text";
      iv.inputMode = "numeric";
      iv.className = "vf-input vf-input--sm";
      iv.setAttribute("data-k", "excv-" + a.itemId);
      iv.value = e.valor;
      iv.setAttribute("aria-label", e.modo === "pct" ? "Percentual próprio" : "Fixo próprio por variação");
      iv.setAttribute("aria-invalid", R.validarRegra(e).ok ? "false" : "true");
      iv.addEventListener("input", function () {
        e.valor = iv.value.trim();
        marcarSujo();
        renderRecorrencia();
      });
      ctl.appendChild(iv);
      ctl.appendChild(el("span", e.modo === "pct" ? "%" : "un.", "sfs-hint"));
    }
    return ctl;
  }

  // Resumo: o que está configurado e o que a simulação dá por dia.
  function renderResumo(col, sim) {
    var cfg = configDaConta();
    var sv = state.rec.servidor;
    var c = cartao("Resumo por dia", null, "recResumo");
    var dl = el("dl", null, "sfs-dl");
    var par = function (t, v) { dl.appendChild(el("dt", t)); dl.appendChild(el("dd", v)); };
    var rec = sv.rec, w = rec && rec.worker || {};
    var porVigencia = modoPorVigencia();
    par("Oferta-base", cfg.baseId ? "ID " + cfg.baseId + (sim ? " · " + sim.anunciosTotal + " anúncios" : "") : "nenhuma");
    par("Agendamento", !rec ? (sv.erro ? "indisponível (servidor)" : "sem configuração salva")
      : !w.habilitado ? "desligado no servidor"
      : porVigencia ? "Ao ligar e na virada do dia (" + (w.timezone || "America/Sao_Paulo") + ")"
      : "a partir das " + (w.horaLocal || "—") + " (" + (w.timezone || "") + ")");
    par("Vigência da oferta", "1 oferta por dia, das 00:00 às 23:59");
    var vg = R.validarRegra(cfg.regra);
    var nExc = Object.keys(cfg.excecoes).length;
    par("Estoque", (vg.ok ? regraTexto({ modo: cfg.regra.modo, valor: vg.valor, herdada: true }) : "regra inválida") + (nExc ? " · " + nExc + " exceção(ões)" : ""));
    if (rec) par("Salva", versaoSnap(rec) + " da base " + rec.base.flashSaleId + " · " + dataIso(rec.base.snapshotCriadoEm));
    if (rec && rec.ultimaExecucao) {
      var ue = rec.ultimaExecucao;
      if (porVigencia) {
        par("Última tentativa", dataTentativa(ue) + " · " + (ue.statusLabel || ue.status || "—"));
        par("Vigência registrada", diaBr(ue.dia));
      } else {
        par("Última execução", diaBr(ue.dia) + " · " + (ue.statusLabel || ue.status));
      }
    }
    c.body.appendChild(dl);
    if (sim && !sim.bloqueio) {
      var k = el("div", null, "sfs-kpis");
      var kpi = function (id, v, t) {
        var d = el("div", null, "vf-kpi");
        d.appendChild(el("span", t, "vf-kpi__label"));
        var vv = el("span", v, "vf-kpi__value");
        vv.id = id;
        d.appendChild(vv);
        k.appendChild(d);
      };
      kpi("recKpiAnuncios", sim.anunciosOk + " / " + R.MAX_ANUNCIOS, "Anúncios");
      kpi("recKpiVariacoes", sim.variacoesOk + " / " + sim.variacoesTotal, "Variações elegíveis");
      kpi("recKpiUnidades", String(sim.unidades), "Unidades por dia");
      kpi("recKpiIgnoradas", String(sim.variacoesTotal - sim.variacoesOk), "Variações ignoradas");
      c.body.appendChild(k);
      var mot = el("div", null, "sfs-chips");
      mot.id = "recMotivos";
      var ks = Object.keys(sim.porMotivo);
      if (!ks.length) mot.appendChild(el("span", "Nenhuma variação ignorada.", "sfs-hint"));
      ks.forEach(function (kk) { var mm = MOTIVO[kk] || [kk, "t-neutral"]; mot.appendChild(badge(mm[1], "✕", mm[0] + " · " + sim.porMotivo[kk])); });
      c.body.appendChild(mot);
      var dm = R.descontoMinimoDosCriterios(state.rec.janela.criterios);
      c.body.appendChild(el("p", dm == null
        ? "Desconto mínimo da Shopee não informado nos critérios: o desconto é conferido só na criação."
        : "O preço promocional é o da oferta-base (o desconto nunca é aumentado). Abaixo de " + pct(dm) + " de desconto a variação fica fora para revalidar.", "sfs-hint"));
    }
    col.appendChild(c.el);
  }

  // Próximos 7 dias com as janelas reais da Shopee (ou os dias da conferência do servidor).
  function renderDias(col, sim) {
    var c = cartao("Próximos " + DIAS_JANELA + " dias", "Clique num dia para ver o que acontece nele.");
    var j = state.rec.janela;
    if (j.erro) c.body.appendChild(msg("Não foi possível ler a semana na Shopee (" + j.erro + "). Dias não confirmados.", "err"));
    if (!j.carregada && !j.erro) c.body.appendChild(el("p", "Carregando janelas da Shopee…", "sfs-hint"));
    var plano = planoAtual(sim);
    var doDia = function (off) { return plano.filter(function (x) { return x.off === off; })[0]; };
    if (plano.length) {
      if (state.rec.diaSel == null || !doDia(state.rec.diaSel)) {
        var pref = plano.filter(function (x) { return ["pausado", "sem_base", "sem_itens", "proxima", "agendado", "pendente"].indexOf(x.status) >= 0; })[0];
        state.rec.diaSel = pref ? pref.off : plano[Math.min(1, plano.length - 1)].off;
      }
      var strip = el("div", null, "sfs-dias");
      strip.id = "recDias";
      strip.setAttribute("role", "group");
      strip.setAttribute("aria-label", "Próximos " + DIAS_JANELA + " dias");
      plano.forEach(function (x) {
        var m = dstatus(x.status);
        var bt = el("button", null, "sfs-dia");
        bt.type = "button";
        bt.setAttribute("data-dia", String(x.off));
        bt.setAttribute("data-status", x.status);
        bt.setAttribute("data-k", "dia-" + x.off);
        bt.setAttribute("aria-pressed", state.rec.diaSel === x.off ? "true" : "false");
        bt.setAttribute("aria-label", fmtDia(x.data, x.off) + ": " + m[0]);
        bt.title = m[0];
        bt.appendChild(el("span", WD[x.data.getDay()]));
        bt.appendChild(el("b", pad2(x.data.getDate())));
        var gi = badge(m[1], null, m[2]);
        gi.setAttribute("aria-hidden", "true");
        bt.appendChild(gi);
        bt.addEventListener("click", function () { state.rec.diaSel = x.off; renderRecorrencia(); });
        strip.appendChild(bt);
      });
      c.body.appendChild(strip);
      var dSel = doDia(state.rec.diaSel);
      var pd = el("p", null, "sfs-dia-explica");
      pd.appendChild(el("strong", fmtDia(dSel.data, dSel.off) + " · " + dstatus(dSel.status)[0] + ": "));
      pd.appendChild(document.createTextNode(explicarDia(dSel)));
      c.body.appendChild(pd);
    }
    col.appendChild(c.el);
  }

  // ---------- Duplicar oferta (rotas 3, 4, 6, 7) ----------
  function fecharDuplicar() {
    state.seq.dup++; state.seq.dupHorarios++;
    state.dup = { origem: null, base: null, carregando: false, horarios: [], enviando: false };
    if (!$("cardDuplicar")) return;
    esconderDrawer("cardDuplicar");
    limpar($("dupResumo"));
    limpar($("dupHorarios"));
    limpar($("avisoDuplicar"));
  }

  async function abrirDuplicar(of) {
    var id = idNumero(of.flash_sale_id);
    if (!state.contaId || !id) return;
    fecharDuplicar();
    var g = novaCarga("dup");
    var conta = state.contaId;
    state.dup.origem = id;
    state.dup.carregando = true;
    abrirDrawer("cardDuplicar");
    $("dupOrigem").textContent = String(id);
    $("dupResumo").appendChild(el("p", "Lendo os itens da oferta " + id + "…", "sfs-hint"));
    var info = [], models = [], offset = 0, total = 0;
    for (;;) {
      var r = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + id + "/itens?offset=" + offset + "&limit=100");
      if (!vigente(g)) return;
      if (!r.ok) {
        state.dup.carregando = false;
        limpar($("dupResumo"));
        $("dupResumo").appendChild(msg("Não foi possível ler os itens da oferta: " + erroTexto(r), "err"));
        return;
      }
      var d = r.dados || {};
      var lote = Array.isArray(d.item_info) ? d.item_info : [];
      info = info.concat(lote);
      models = models.concat(Array.isArray(d.models) ? d.models : []);
      total = Number(d.total_count) || 0;
      offset += 100;
      if (!lote.length || offset >= total || offset > 1000) break;
    }
    state.dup.carregando = false;
    state.dup.base = R.normalizarBase({ item_info: info, models: models });
    renderDupResumo(total);
  }

  function renderDupResumo(total) {
    var box = $("dupResumo");
    limpar(box);
    var c = R.itensParaDuplicar(state.dup.base);
    var nVar = c.items.reduce(function (s, it) { return s + (it.models ? it.models.length : 1); }, 0);
    var t = c.items.length + " anúncios · " + nVar + " variações copiáveis";
    if (c.ignorados.length) t += " · " + c.ignorados.length + " variação(ões) fora (saldo 0 ou inativa na origem)";
    box.appendChild(msg(t, "info"));
    if (total > state.dup.base.anuncios.length) box.appendChild(msg("A origem tem " + total + " itens, mas só " + state.dup.base.anuncios.length + " puderam ser lidos (limite de paginação da Shopee).", "warn"));
    if (!c.items.length) box.appendChild(msg("Nada a copiar: nenhuma variação ativa com saldo.", "warn"));
  }

  function ofertaNoPeriodo(h) {
    var a = Number(h.start_time), b = Number(h.end_time);
    var todas = state.ofertas.lista.concat(state.rec.janela.ofertas);
    return todas.filter(function (o) { return Number(o.status) !== 0 && Number(o.start_time) < b && Number(o.end_time) > a; })[0] || null;
  }

  async function buscarHorariosDuplicar(botao) {
    if (!state.contaId || !state.dup.base) return;
    limpar($("avisoDuplicar"));
    var agora = Math.floor(Date.now() / 1000);
    var ini = inputParaSegundos($("dupInicio").value);
    if (ini == null || ini < agora) { $("dupInicio").value = paraInputLocal(new Date()); ini = agora; }
    var fim = inputParaSegundos($("dupFim").value);
    if (fim == null || !(ini < fim)) { $("avisoDuplicar").appendChild(msg("Informe um intervalo válido (início antes do fim).", "err")); return; }
    var g = novaCarga("dupHorarios");
    var conta = state.contaId;
    botao.disabled = true;
    var r = await api(FS_BASE + "/contas/" + conta + "/horarios?startTime=" + ini + "&endTime=" + fim);
    botao.disabled = false;
    if (!vigente(g)) return;
    var box = $("dupHorarios");
    limpar(box);
    if (!r.ok) { $("avisoDuplicar").appendChild(msg(erroTexto(r), "err")); return; }
    state.dup.horarios = Array.isArray(r.dados) ? r.dados : [];
    if (!state.dup.horarios.length) { box.appendChild(el("p", "Nenhum horário disponível no intervalo.", "sfs-hint")); return; }
    var copiavel = R.itensParaDuplicar(state.dup.base).items.length > 0;
    state.dup.horarios.forEach(function (h) {
      var occ = ofertaNoPeriodo(h);
      var b = btn("Criar cópia", "primary");
      b.setAttribute("data-timeslot", String(h.timeslot_id));
      b.disabled = !copiavel;
      b.addEventListener("click", function () { duplicarNoHorario(h, occ); });
      box.appendChild(linhaHorario(h, b, occ ? [badge("t-warning", "■", "já existe a oferta " + occ.flash_sale_id)] : []));
    });
  }

  function travarHorariosDup(sim) {
    Array.prototype.forEach.call($("dupHorarios").querySelectorAll("button"), function (b) { b.disabled = sim; });
  }

  async function duplicarNoHorario(h, occ) {
    if (!state.contaId || !state.dup.base || state.dup.enviando) return;
    var timeslotId = idNumero(h.timeslot_id);
    if (!timeslotId) return;
    var c = R.itensParaDuplicar(state.dup.base);
    if (!c.items.length) return;
    var origem = state.dup.origem;
    var texto = "Criar uma cópia da oferta " + origem + " em " + fmtTs(Number(h.start_time)) + " → " + fmtTs(Number(h.end_time)) + " com " + c.items.length + " anúncio(s)?\nPreços promocionais e limites da origem; a origem não é alterada.";
    if (occ) texto += "\n\nAtenção: este período já tem a oferta " + occ.flash_sale_id + ".";
    if (!window.confirm(texto)) return;
    var g = state.contaGen;
    var conta = state.contaId;
    var rotulo = "Conta: " + rotuloConta(conta) + ". ";
    var aviso = $("avisoDuplicar");
    state.dup.enviando = true;
    travarHorariosDup(true);
    limpar(aviso);
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas", { method: "POST", body: { timeslotId: timeslotId } });
    var novoId = r.ok && r.dados ? idNumero(r.dados.flash_sale_id) : null;
    if (!r.ok || !novoId) {
      state.dup.enviando = false;
      if (g !== state.contaGen) return;
      renderResultado(aviso, r.ok ? { ok: false, erro: "A Shopee não devolveu o flash_sale_id da nova oferta. Confira a lista antes de tentar de novo." } : r, rotulo + "Criação da cópia: ");
      travarHorariosDup(false);
      return;
    }
    // A oferta nova existe: os lotes seguem na MESMA conta (capturada) mesmo se a tela trocar.
    var resultados = [];
    var lotes = R.lotes(c.items, 50);
    var falhou = null, motivo = null;
    for (var i = 0; i < lotes.length; i++) {
      var ri = await api(FS_BASE + "/contas/" + conta + "/ofertas/" + novoId + "/itens", { method: "POST", body: { items: lotes[i] } });
      resultados.push(ri);
      // Para no 1º lote com erro OU com failed_items (HTTP ok, itens recusados): sem retry
      // cego e sem seguir enviando; o operador confere a oferta antes de continuar.
      var st = R.statusDoLote(ri);
      if (st !== "ok") { falhou = i; motivo = st; break; }
    }
    state.dup.enviando = false;
    if (g !== state.contaGen) return;
    aviso.appendChild(msg(rotulo + "Oferta " + novoId + " criada como cópia de " + origem + ".", "ok"));
    resultados.forEach(function (ri, k) { renderResultado(aviso, ri, "Itens, lote " + (k + 1) + " de " + lotes.length + ": "); });
    if (falhou != null) {
      aviso.appendChild(msg("O envio parou no lote " + (falhou + 1) + (motivo === "recusados" ? ": itens recusados pela Shopee nesse lote (lista acima)" : "") + "." + (falhou < lotes.length - 1 ? " Os " + (lotes.length - falhou - 1) + " lote(s) seguintes NÃO foram enviados." : "") + " Abra a oferta " + novoId + " e confira antes de tentar de novo.", "warn"));
    }
    if (c.ignorados.length) aviso.appendChild(msg(c.ignorados.length + " variação(ões) da origem ficaram fora (saldo 0 ou inativa).", "info"));
    await carregarOfertas(false);
    carregarJanela();
  }

  // ---------- Carga / eventos ----------
  // ---------- Eventos ----------
  function ligarEventos() {
    $("recSwitch").addEventListener("click", function () { alternarRecorrencia(); });

    Array.prototype.forEach.call($("filtroType").querySelectorAll("[data-filtro]"), function (b) {
      b.addEventListener("click", function () {
        var tipo = Number(b.getAttribute("data-filtro")) || 0;
        Array.prototype.forEach.call($("filtroType").querySelectorAll("[data-filtro]"), function (x) {
          var on = x === b;
          x.classList.toggle("is-active", on);
          x.setAttribute("aria-pressed", on ? "true" : "false");
        });
        if (state.ofertas.type === tipo) return;
        state.seq.ofertas++;
        state.ofertas.type = tipo;
        state.ofertas.offset = 0;
        limpar($("avisoOfertas"));
        carregarOfertas(true);
      });
    });

    // Abas (setas esquerda/direita alternam, como no padrão de tablist).
    var abas = Array.prototype.slice.call(document.querySelectorAll("[data-aba]"));
    abas.forEach(function (t, i) {
      t.addEventListener("click", function () { mostrarAba(t.getAttribute("data-aba")); });
      t.addEventListener("keydown", function (e) {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        e.preventDefault();
        var n = abas[(i + (e.key === "ArrowRight" ? 1 : abas.length - 1)) % abas.length];
        mostrarAba(n.getAttribute("data-aba"));
        n.focus();
      });
    });

    $("btnNovaOferta").addEventListener("click", abrirCriar);
    $("sfsBackdrop").addEventListener("click", fecharDrawerAtual);
    Array.prototype.forEach.call(document.querySelectorAll("[data-fechar-drawer]"), function (b) { b.addEventListener("click", fecharDrawerAtual); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && drawerAberto && !e.defaultPrevented) fecharDrawerAtual();
    });
    $("btnDetalheDuplicar").addEventListener("click", function () {
      var of = state.detalhe.oferta;
      if (of) abrirDuplicar(of);
    });
    $("btnOfertasAnterior").addEventListener("click", function () {
      if (state.ofertas.offset <= 0) return;
      state.seq.ofertas++;
      state.ofertas.offset = Math.max(0, state.ofertas.offset - state.ofertas.limit);
      carregarOfertas(true);
    });
    $("btnOfertasProxima").addEventListener("click", function () {
      if (state.ofertas.offset + state.ofertas.limit >= state.ofertas.total) return;
      if (state.ofertas.offset + state.ofertas.limit > 1000) return;
      state.seq.ofertas++;
      state.ofertas.offset += state.ofertas.limit;
      carregarOfertas(true);
    });

    $("btnDetalheFechar").addEventListener("click", fecharDetalhe);
    $("btnDetalheAtualizar").addEventListener("click", async function () {
      var btn = $("btnDetalheAtualizar");
      btn.disabled = true;
      limpar($("avisoDetalhe"));
      await carregarDetalhe();
      btn.disabled = false;
    });
    $("btnDetalheStatus").addEventListener("click", function () {
      var of = state.detalhe.oferta;
      if (!of) return;
      var status = of.status === 1 ? 2 : 1;
      alterarStatusOferta(Number(of.flash_sale_id), status, $("btnDetalheStatus"), $("avisoDetalhe"));
    });
    $("btnDetalheExcluir").addEventListener("click", function () {
      var of = state.detalhe.oferta;
      if (!of) return;
      excluirOferta(of, $("btnDetalheExcluir"), $("avisoDetalhe"));
    });

    $("btnItensAnterior").addEventListener("click", function () {
      if (state.detalhe.offset <= 0) return;
      state.seq.itens++;
      state.detalhe.selecionados = {};
      state.detalhe.offset = Math.max(0, state.detalhe.offset - state.detalhe.limit);
      carregarItens();
    });
    $("btnItensProxima").addEventListener("click", function () {
      if (state.detalhe.offset + state.detalhe.limit >= state.detalhe.total) return;
      if (state.detalhe.offset + state.detalhe.limit > 1000) return;
      state.seq.itens++;
      state.detalhe.selecionados = {};
      state.detalhe.offset += state.detalhe.limit;
      carregarItens();
    });
    $("chkTodosItens").addEventListener("change", function (e) {
      var d = state.detalhe;
      d.itens.forEach(function (it) {
        if (e.target.checked) d.selecionados[Number(it.item_id)] = true;
        else delete d.selecionados[Number(it.item_id)];
      });
      renderItens();
      atualizaBotoesItens();
    });
    $("btnRemoverItens").addEventListener("click", function () { removerItensSelecionados($("btnRemoverItens")); });

    $("btnAbrirAdd").addEventListener("click", abrirFormAdd);
    $("btnNovaLinhaItem").addEventListener("click", adicionarLinhaItem);
    $("btnEnviarItens").addEventListener("click", function () { enviarItens($("btnEnviarItens")); });
    $("btnCancelarAdd").addEventListener("click", fecharFormAdd);

    $("btnBuscarHorarios").addEventListener("click", function () { buscarHorarios($("btnBuscarHorarios")); });
    $("btnAtualizarAgenda").addEventListener("click", atualizarAgendaCriar);

    $("btnDupFechar").addEventListener("click", fecharDuplicar);
    $("btnDupHorarios").addEventListener("click", function () { buscarHorariosDuplicar($("btnDupHorarios")); });
  }

  function mostrarAba(aba) {
    state.aba = aba;
    var paineis = { ofertas: "abaOfertas", recorrencia: "abaRecorrencia" };
    Array.prototype.forEach.call(document.querySelectorAll("[data-aba]"), function (t) {
      var on = t.getAttribute("data-aba") === aba;
      t.classList.toggle("is-active", on);
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
    });
    Object.keys(paineis).forEach(function (k) { $(paineis[k]).hidden = k !== aba; });
  }

  function iniciar() {
    var agora = new Date();
    var depois = new Date(agora.getTime() + 7 * 24 * 60 * 60 * 1000);
    $("novoInicio").value = agendaInputData(Date.now());
    $("novoFim").value = agendaInputData(agendaAdicionarDias(Date.now(), DIAS_AGENDA - 1));
    $("dupInicio").value = paraInputLocal(agora);
    $("dupFim").value = paraInputLocal(depois);
    ligarEventos();
    // Registrado ANTES do vf-shell.js (module, deferido): nenhum emit de vf:context se perde.
    document.addEventListener("vf:context", aoMudarContexto);
    aoMudarContexto();
  }

  iniciar();
})();
