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
    seq: { contas: 0, ofertas: 0, detalhe: 0, itens: 0, horarios: 0, criterios: 0 },
    contas: [],
    contaId: null,
    ofertas: { lista: [], total: 0, offset: 0, limit: 20, type: 0 },
    detalhe: { aberto: false, flashSaleId: null, oferta: null, itens: [], modelos: [], total: 0, offset: 0, limit: 50, selecionados: {} },
    horarios: [],
    buscouHorarios: false,
    criteriosCarregados: false,
  };

  var STATUS_OFERTA = { 0: "Excluída", 1: "Habilitada", 2: "Desabilitada", 3: "Rejeitada pelo sistema" };
  var TIPO_OFERTA = { 1: "Próxima", 2: "Em andamento", 3: "Encerrada" };
  var STATUS_ITEM = { 0: "Desabilitado", 1: "Habilitado", 2: "Excluído", 4: "Rejeitado pelo sistema", 5: "Rejeitado manualmente" };
  var TEXTO_PRECO_ESTOQUE = "Para mudar preço/estoque, desabilite e salve; depois reabilite com o novo valor.";
  var CRITERIOS_ROTULOS = {
    min_product_rating: "Avaliação mínima do produto",
    min_likes: "Curtidas mínimas",
    must_not_pre_order: "Não pode ser pré-venda",
    min_order_total: "Pedidos mínimos nos últimos 30 dias",
    max_days_to_ship: "Máximo de dias para envio",
    min_repetition_day: "Repetição: não repetir nos últimos N dias",
    min_promo_stock: "Estoque promocional mínimo",
    max_promo_stock: "Estoque promocional máximo",
    min_discount: "Desconto mínimo (%)",
    max_discount: "Desconto máximo (%)",
    min_discount_price: "Preço mínimo com desconto",
    max_discount_price: "Preço máximo com desconto",
    need_lowest_price: "Preço precisa ser o menor dos últimos 7 dias",
  };

  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text != null) e.textContent = String(text);
    if (cls) e.className = cls;
    return e;
  }
  function limpar(node) { if (node) node.textContent = ""; }
  function msg(texto, tipo) { return el("div", texto, "msg " + (tipo || "")); }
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
  function fmtNumero(v) {
    if (v == null || v === "") return "—";
    var n = Number(v);
    if (!isFinite(n)) return String(v);
    return n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function paraInputLocal(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function inputParaSegundos(v) {
    var d = new Date(v);
    return isNaN(d.getTime()) ? null : Math.floor(d.getTime() / 1000);
  }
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
    return (c.cliente || "Cliente") + " — " + (c.conta || "Conta") + " (" + (c.grant && c.grant.shopId ? c.grant.shopId : "?") + ")";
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
  function linhaInfo(rotulo, valor) {
    var d = el("div");
    d.appendChild(el("strong", rotulo + ": "));
    d.appendChild(document.createTextNode(valor == null || valor === "" ? "—" : String(valor)));
    return d;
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
      return { ok: false, httpStatus: 403, erro: "Acesso negado: esta tela exige perfil ADMIN." };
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
          li.appendChild(el("div", "• " + t, "muted"));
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
  // marketplace "shopee" (getAccountMeta) + grant LIVE ativo (GET /shopee/live/contas,
  // usado só para validar e rotular — nunca para escolher conta).
  var contasLivePromessa = null;
  function contasLive() {
    if (!contasLivePromessa) contasLivePromessa = api("/shopee/live/contas");
    return contasLivePromessa;
  }

  function lerContexto() {
    var vc = window.VF && window.VF.context;
    if (!vc) return { pronto: false, id: null, meta: null };
    var estado = typeof vc.getState === "function" ? vc.getState() : "READY";
    var ctx = typeof vc.getContext === "function" ? vc.getContext() : null;
    var meta = typeof vc.getAccountMeta === "function" ? vc.getAccountMeta() : null;
    return {
      pronto: estado === "READY",
      id: ctx && ctx.clienteContaId ? Number(ctx.clienteContaId) : null,
      meta: meta,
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
    var g = novaCarga("contas");
    definirConta(null);
    mostrarConteudo(false);
    if (!c.pronto || !c.id) { avisoLoja(""); return; } // o Shell mostra o estado do contexto
    if (!c.meta || c.meta.marketplace !== "shopee") {
      avisoLoja("Esta conta não é uma loja Shopee. Escolha uma operação Shopee na barra lateral para operar ofertas relâmpago.", "warn");
      return;
    }
    avisoLoja("Verificando a autorização Shopee desta loja…", "warn");
    var r = await contasLive();
    if (!vigente(g)) return;
    if (!r.ok) {
      contasLivePromessa = null; // permite tentar de novo na próxima troca
      avisoLoja(erroTexto(r), "err");
      if (r.httpStatus === 401) setTimeout(function () { window.location.replace("index.html"); }, 2500);
      return;
    }
    state.contas = Array.isArray(r.contas) ? r.contas : [];
    var conta = state.contas.filter(function (x) { return x && Number(x.clienteContaId) === c.id; })[0];
    if (!conta || !conta.grant || conta.grant.status !== "active") {
      avisoLoja("Esta loja Shopee não está autorizada na API LIVE (sem grant ativo). Autorize a loja antes de operar ofertas relâmpago.", "warn");
      return;
    }
    limpar($("avisoTopo"));
    $("avisoTopo").appendChild(el("div", "Loja: " + rotuloConta(c.id), "muted"));
    mostrarConteudo(true);
    definirConta(c.id);
  }

  function definirConta(id) {
    var novo = id == null ? null : id;
    if (state.contaId === novo) return;
    state.contaGen++;
    state.contaId = novo;
    fecharDetalhe();
    state.horarios = [];
    state.buscouHorarios = false;
    limpar($("listaHorarios"));
    limpar($("avisoHorarios"));
    limpar($("avisoOfertas"));
    state.criteriosCarregados = false;
    limpar($("corpoCriterios"));
    limpar($("avisoCriterios"));
    state.ofertas.offset = 0;
    if (novo) {
      state.ofertas.lista = [];
      state.ofertas.total = 0;
      renderOfertas();
      carregarOfertas(true);
      if ($("cardCriterios").open) carregarCriterios();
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
  }

  function atualizaBotoesOfertas() {
    var o = state.ofertas;
    var ini = o.total ? o.offset + 1 : 0;
    var fim = Math.min(o.offset + o.limit, o.total);
    $("ofertasInfo").textContent = !state.contaId ? "" : (o.total ? "Ofertas " + ini + "–" + fim + " de " + o.total : "Nenhuma oferta");
    $("btnOfertasAnterior").disabled = o.offset <= 0;
    $("btnOfertasProxima").disabled = o.offset + o.limit >= o.total || o.offset + o.limit > 1000;
  }

  function renderOfertas() {
    var corpo = $("corpoOfertas");
    limpar(corpo);
    var o = state.ofertas;
    if (!state.contaId) {
      var tr0 = el("tr");
      var td0 = el("td", "Selecione uma conta para ver as ofertas.");
      td0.colSpan = 9;
      tr0.appendChild(td0);
      corpo.appendChild(tr0);
      return;
    }
    if (!o.lista.length) {
      var trv = el("tr");
      var tdv = el("td", "Nenhuma oferta encontrada.");
      tdv.colSpan = 9;
      trv.appendChild(tdv);
      corpo.appendChild(trv);
      return;
    }
    o.lista.forEach(function (of) {
      var tr = el("tr");
      tr.appendChild(el("td", of.flash_sale_id, "mono"));
      tr.appendChild(el("td", fmtTs(Number(of.start_time))));
      tr.appendChild(el("td", fmtTs(Number(of.end_time))));
      tr.appendChild(el("td", textoStatusOferta(of.status)));
      tr.appendChild(el("td", textoTipoOferta(of.type)));
      tr.appendChild(el("td", (of.enabled_item_count == null ? "—" : of.enabled_item_count) + " / " + (of.item_count == null ? "—" : of.item_count)));
      tr.appendChild(el("td", of.remindme_count == null ? "—" : String(of.remindme_count)));
      tr.appendChild(el("td", of.click_count == null ? "—" : String(of.click_count)));
      var tda = el("td");
      var box = el("div", null, "actions");
      var bd = el("button", "Detalhe");
      bd.type = "button";
      bd.addEventListener("click", function () { abrirDetalhe(Number(of.flash_sale_id)); });
      box.appendChild(bd);
      var podeAcoes = of.status === 1 || of.status === 2;
      if (podeAcoes) {
        var novoStatus = of.status === 1 ? 2 : 1;
        var bs = el("button", novoStatus === 2 ? "Desabilitar" : "Habilitar");
        bs.type = "button";
        bs.addEventListener("click", function () { alterarStatusOferta(Number(of.flash_sale_id), novoStatus, bs, $("avisoOfertas")); });
        box.appendChild(bs);
      }
      if (of.type === 1 && podeAcoes) {
        var be = el("button", "Excluir");
        be.type = "button";
        be.className = "danger";
        be.addEventListener("click", function () { excluirOferta(of, be, $("avisoOfertas")); });
        box.appendChild(be);
      }
      tda.appendChild(box);
      tr.appendChild(tda);
      corpo.appendChild(tr);
    });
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
    renderResultado(avisoEl, r, rotulo);
    if (r.ok && state.detalhe.aberto && Number(state.detalhe.flashSaleId) === id) fecharDetalhe();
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
    $("cardDetalhe").hidden = false;
    $("detalheId").textContent = String(id);
    limpar($("detalheCabecalho"));
    limpar($("avisoDetalhe"));
    limpar($("corpoItens"));
    $("itensInfo").textContent = "Carregando…";
    fecharFormEdicao();
    fecharFormAdd();
    await carregarDetalhe();
    if (typeof $("cardDetalhe").scrollIntoView === "function") {
      $("cardDetalhe").scrollIntoView({ behavior: "smooth", block: "start" });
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
    limpar($("detalheCabecalho"));
    $("detalheId").textContent = of.flash_sale_id == null ? "—" : String(of.flash_sale_id);
    $("detalheCabecalho").appendChild(linhaInfo("Timeslot", of.timeslot_id == null ? "—" : of.timeslot_id));
    $("detalheCabecalho").appendChild(linhaInfo("Início", fmtTs(Number(of.start_time))));
    $("detalheCabecalho").appendChild(linhaInfo("Fim", fmtTs(Number(of.end_time))));
    $("detalheCabecalho").appendChild(linhaInfo("Status", textoStatusOferta(of.status)));
    $("detalheCabecalho").appendChild(linhaInfo("Situação", textoTipoOferta(of.type)));
    $("detalheCabecalho").appendChild(linhaInfo("Itens habilitados/total", (of.enabled_item_count == null ? "—" : of.enabled_item_count) + " / " + (of.item_count == null ? "—" : of.item_count)));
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

  function renderItens() {
    var corpo = $("corpoItens");
    limpar(corpo);
    var d = state.detalhe;
    var of = d.oferta || {};
    var podeEditar = of.status === 1 || of.status === 2;
    if (!d.itens.length) {
      var tr = el("tr");
      var td = el("td", "Nenhum item nesta oferta.");
      td.colSpan = 12;
      tr.appendChild(td);
      corpo.appendChild(tr);
      $("chkTodosItens").checked = false;
      $("chkTodosItens").indeterminate = false;
      return;
    }
    d.itens.forEach(function (item) {
      var itemId = Number(item.item_id);
      var modelos = d.modelos.filter(function (m) { return Number(m.item_id) === itemId; });
      var tr = el("tr");

      var tdc = el("td");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!d.selecionados[itemId];
      cb.setAttribute("aria-label", "Selecionar item " + itemId);
      cb.addEventListener("change", function () {
        if (cb.checked) d.selecionados[itemId] = true;
        else delete d.selecionados[itemId];
        atualizaBotoesItens();
        sincronizaChkTodos();
      });
      tdc.appendChild(cb);
      tr.appendChild(tdc);

      var tdn = el("td");
      tdn.appendChild(el("div", item.item_name || "(sem nome)"));
      tdn.appendChild(el("div", "item_id " + itemId, "mono"));
      tr.appendChild(tdn);
      tr.appendChild(el("td", item.image == null || item.image === "" ? "—" : String(item.image), "mono"));
      tr.appendChild(el("td", fmtNumero(item.original_price)));
      tr.appendChild(el("td", fmtNumero(item.input_promotion_price)));
      tr.appendChild(el("td", fmtNumero(item.promotion_price_with_tax)));
      tr.appendChild(el("td", item.campaign_stock == null ? "—" : String(item.campaign_stock)));
      tr.appendChild(el("td", item.stock == null ? "—" : String(item.stock)));
      tr.appendChild(el("td", item.purchase_limit == null ? "—" : String(item.purchase_limit)));
      tr.appendChild(el("td", modelos.length && item.item_status == null ? "— (variação)" : textoStatusItem(item.item_status)));
      tr.appendChild(el("td", textoMotivo(item)));

      var tda = el("td");
      var box = el("div", null, "actions");
      if (podeEditar) {
        var be = el("button", "Editar");
        be.type = "button";
        be.addEventListener("click", function () { abrirFormEdicao(item, modelos); });
        box.appendChild(be);
      }
      tda.appendChild(box);
      tr.appendChild(tda);
      corpo.appendChild(tr);

      modelos.forEach(function (m) {
        var trm = el("tr", null, "detail");
        trm.appendChild(el("td"));
        var tdnm = el("td");
        tdnm.appendChild(el("div", "↳ " + (m.model_name || "(sem nome)")));
        tdnm.appendChild(el("div", "model_id " + m.model_id, "mono"));
        trm.appendChild(tdnm);
        trm.appendChild(el("td", "—"));
        trm.appendChild(el("td", fmtNumero(m.original_price)));
        trm.appendChild(el("td", fmtNumero(m.input_promotion_price)));
        trm.appendChild(el("td", fmtNumero(m.promotion_price_with_tax)));
        trm.appendChild(el("td", m.campaign_stock == null ? "—" : String(m.campaign_stock)));
        trm.appendChild(el("td", m.stock == null ? "—" : String(m.stock)));
        trm.appendChild(el("td", m.purchase_limit == null ? "—" : String(m.purchase_limit)));
        trm.appendChild(el("td", textoStatusItem(m.status)));
        trm.appendChild(el("td", textoMotivo(m)));
        trm.appendChild(el("td", "—"));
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
    $("cardDetalhe").hidden = true;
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
    var box = el("div", null, "itemlinha");
    var topo = el("div", null, "row");
    var lId = el("label", "item_id ");
    var inId = document.createElement("input");
    inId.type = "text";
    inId.inputMode = "numeric";
    inId.className = "campoId";
    inId.placeholder = "ex.: 3744623870";
    lId.appendChild(inId);
    var lLim = el("label", "limite/comprador ");
    var inLim = document.createElement("input");
    inLim.type = "number";
    inLim.min = "0";
    inLim.step = "1";
    inLim.value = "0";
    inLim.className = "campoLimite";
    inLim.style.width = "90px";
    lLim.appendChild(inLim);
    var lModo = el("label", "modo ");
    var selModo = document.createElement("select");
    var oSimples = document.createElement("option");
    oSimples.value = "simples";
    oSimples.textContent = "Sem variação";
    selModo.appendChild(oSimples);
    var oModelos = document.createElement("option");
    oModelos.value = "modelos";
    oModelos.textContent = "Com variação (modelos)";
    selModo.appendChild(oModelos);
    lModo.appendChild(selModo);
    var grow = el("div", null, "grow");
    var btnDel = el("button", "Remover item");
    btnDel.type = "button";
    btnDel.className = "danger";
    btnDel.addEventListener("click", function () { if (box.parentNode) box.parentNode.removeChild(box); });
    topo.appendChild(lId);
    topo.appendChild(lLim);
    topo.appendChild(lModo);
    topo.appendChild(grow);
    topo.appendChild(btnDel);
    box.appendChild(topo);
    var corpo = el("div");
    box.appendChild(corpo);

    var listaModelos = [];

    function criarCamposSimples() {
      var r = el("div", null, "row");
      var l1 = el("label", "preço promo ");
      var p = document.createElement("input");
      p.type = "number";
      p.min = "0.01";
      p.step = "0.01";
      p.className = "campoPreco";
      l1.appendChild(p);
      var l2 = el("label", "estoque ");
      var s = document.createElement("input");
      s.type = "number";
      s.min = "1";
      s.step = "1";
      s.className = "campoEstoque";
      l2.appendChild(s);
      r.appendChild(l1);
      r.appendChild(l2);
      return { el: r, preco: p, estoque: s };
    }

    function criarLinhaModelo() {
      var r = el("div", null, "row modelolinha");
      var l1 = el("label", "model_id ");
      var mi = document.createElement("input");
      mi.type = "text";
      mi.inputMode = "numeric";
      mi.className = "campoModelId";
      l1.appendChild(mi);
      var l2 = el("label", "preço promo ");
      var mp = document.createElement("input");
      mp.type = "number";
      mp.min = "0.01";
      mp.step = "0.01";
      mp.className = "campoPreco";
      l2.appendChild(mp);
      var l3 = el("label", "estoque ");
      var ms = document.createElement("input");
      ms.type = "number";
      ms.min = "1";
      ms.step = "1";
      ms.className = "campoEstoque";
      l3.appendChild(ms);
      var growM = el("div", null, "grow");
      var del = el("button", "Remover modelo");
      del.type = "button";
      var obj = { el: r, modelId: mi, preco: mp, estoque: ms };
      del.addEventListener("click", function () {
        if (r.parentNode) r.parentNode.removeChild(r);
        var i = listaModelos.indexOf(obj);
        if (i >= 0) listaModelos.splice(i, 1);
      });
      r.appendChild(l1);
      r.appendChild(l2);
      r.appendChild(l3);
      r.appendChild(growM);
      r.appendChild(del);
      return obj;
    }

    function renderCorpo() {
      limpar(corpo);
      listaModelos = [];
      if (selModo.value === "modelos") {
        var boxModelos = el("div");
        var rAdd = el("div", null, "row");
        var add = el("button", "+ Modelo");
        add.type = "button";
        add.addEventListener("click", function () {
          var m = criarLinhaModelo();
          listaModelos.push(m);
          boxModelos.appendChild(m.el);
        });
        rAdd.appendChild(add);
        corpo.appendChild(boxModelos);
        corpo.appendChild(rAdd);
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

  function criarCampoEdicaoItem(item, container) {
    var statusAtual = item.item_status == null ? null : Number(item.item_status);
    var editavel = statusAtual === 0 || statusAtual === 1;
    var linha = el("div", null, "edit-linha");
    var r = el("div", null, "row");
    var lStatus = el("label", "status ");
    var sel = document.createElement("select");
    if (editavel) {
      addOption(sel, "0", "Desabilitado");
      addOption(sel, "1", "Habilitado");
      sel.value = statusAtual === 1 ? "1" : "0";
    } else {
      addOption(sel, String(statusAtual), textoStatusItem(statusAtual));
      sel.value = String(statusAtual);
      sel.disabled = true;
    }
    lStatus.appendChild(sel);
    var lPreco = el("label", "preço promo ");
    var preco = document.createElement("input");
    preco.type = "number";
    preco.min = "0.01";
    preco.step = "0.01";
    preco.value = item.input_promotion_price == null ? "" : String(item.input_promotion_price);
    if (item.input_promotion_price == null) preco.placeholder = "—";
    lPreco.appendChild(preco);
    var lEst = el("label", "estoque campanha ");
    var estoque = document.createElement("input");
    estoque.type = "number";
    estoque.min = "1";
    estoque.step = "1";
    estoque.value = item.campaign_stock == null ? "" : String(item.campaign_stock);
    if (item.campaign_stock == null) estoque.placeholder = "—";
    lEst.appendChild(estoque);
    r.appendChild(lStatus);
    r.appendChild(lPreco);
    r.appendChild(lEst);
    function sincroniza() {
      var podeCampos = editavel && statusAtual === 0 && sel.value === "1";
      preco.disabled = !podeCampos;
      estoque.disabled = !podeCampos;
      if (statusAtual === 1) {
        preco.title = TEXTO_PRECO_ESTOQUE;
        estoque.title = TEXTO_PRECO_ESTOQUE;
      } else if (!editavel) {
        preco.title = "Edição indisponível para este status.";
        estoque.title = "Edição indisponível para este status.";
      } else {
        preco.title = podeCampos ? "" : "Preço só pode ser enviado ao reabilitar um item desabilitado.";
        estoque.title = podeCampos ? "" : "Estoque só pode ser enviado ao reabilitar um item desabilitado.";
      }
    }
    sel.addEventListener("change", sincroniza);
    sincroniza();
    if (statusAtual === 1) r.appendChild(el("span", TEXTO_PRECO_ESTOQUE, "muted"));
    else if (!editavel) r.appendChild(el("span", "Status " + textoStatusItem(statusAtual) + ": edição indisponível.", "muted"));
    linha.appendChild(r);
    container.appendChild(linha);
    return { tipo: "item", sel: sel, preco: preco, estoque: estoque, obj: item, editavel: editavel, statusAtual: statusAtual };
  }

  function criarCampoEdicaoModelo(m, container) {
    var statusAtual = m.status == null ? null : Number(m.status);
    var editavel = statusAtual === 0 || statusAtual === 1;
    var linha = el("div", null, "edit-linha");
    var r = el("div", null, "row");
    r.appendChild(el("span", (m.model_name || "(sem nome)") + " · model_id " + m.model_id, "muted"));
    var lStatus = el("label", "status ");
    var sel = document.createElement("select");
    if (editavel) {
      addOption(sel, "0", "Desabilitado");
      addOption(sel, "1", "Habilitado");
      sel.value = statusAtual === 1 ? "1" : "0";
    } else {
      addOption(sel, String(statusAtual), textoStatusItem(statusAtual));
      sel.value = String(statusAtual);
      sel.disabled = true;
    }
    lStatus.appendChild(sel);
    var lPreco = el("label", "preço promo ");
    var preco = document.createElement("input");
    preco.type = "number";
    preco.min = "0.01";
    preco.step = "0.01";
    preco.value = m.input_promotion_price == null ? "" : String(m.input_promotion_price);
    if (m.input_promotion_price == null) preco.placeholder = "—";
    lPreco.appendChild(preco);
    var lEst = el("label", "estoque campanha ");
    var estoque = document.createElement("input");
    estoque.type = "number";
    estoque.min = "1";
    estoque.step = "1";
    estoque.value = m.campaign_stock == null ? "" : String(m.campaign_stock);
    if (m.campaign_stock == null) estoque.placeholder = "—";
    lEst.appendChild(estoque);
    r.appendChild(lStatus);
    r.appendChild(lPreco);
    r.appendChild(lEst);
    function sincroniza() {
      var podeCampos = editavel && statusAtual === 0 && sel.value === "1";
      preco.disabled = !podeCampos;
      estoque.disabled = !podeCampos;
      if (statusAtual === 1) {
        preco.title = TEXTO_PRECO_ESTOQUE;
        estoque.title = TEXTO_PRECO_ESTOQUE;
      } else if (!editavel) {
        preco.title = "Edição indisponível para este status.";
        estoque.title = "Edição indisponível para este status.";
      } else {
        preco.title = podeCampos ? "" : "Preço só pode ser enviado ao reabilitar um item desabilitado.";
        estoque.title = podeCampos ? "" : "Estoque só pode ser enviado ao reabilitar um item desabilitado.";
      }
    }
    sel.addEventListener("change", sincroniza);
    sincroniza();
    if (statusAtual === 1) r.appendChild(el("span", TEXTO_PRECO_ESTOQUE, "muted"));
    else if (!editavel) r.appendChild(el("span", "Status " + textoStatusItem(statusAtual) + ": edição indisponível.", "muted"));
    linha.appendChild(r);
    container.appendChild(linha);
    return { tipo: "modelo", sel: sel, preco: preco, estoque: estoque, obj: m, editavel: editavel, statusAtual: statusAtual };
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
    box.appendChild(el("strong", "Editar item " + item.item_id + (item.item_name ? " — " + item.item_name : "")));
    var campos = el("div");
    box.appendChild(campos);
    var refs = [];
    if (temModelos) {
      modelos.forEach(function (m) { refs.push(criarCampoEdicaoModelo(m, campos)); });
    } else {
      refs.push(criarCampoEdicaoItem(item, campos));
    }
    var rowLim = el("div", null, "row");
    var lLim = el("label", "limite por comprador ");
    var inLim = document.createElement("input");
    inLim.type = "number";
    inLim.min = "0";
    inLim.step = "1";
    inLim.value = item.purchase_limit == null ? "" : String(item.purchase_limit);
    if (item.purchase_limit == null) inLim.placeholder = "—";
    var algumHabilitado = temModelos
      ? modelos.some(function (m) { return m.status === 1; })
      : item.item_status === 1;
    inLim.disabled = algumHabilitado;
    lLim.appendChild(inLim);
    rowLim.appendChild(lLim);
    if (algumHabilitado) rowLim.appendChild(el("span", "Limite só pode ser alterado com o item desabilitado.", "muted"));
    box.appendChild(rowLim);

    var acoes = el("div", null, "row");
    var bSalvar = el("button", "Salvar item");
    bSalvar.type = "button";
    bSalvar.className = "primary";
    var bCancelar = el("button", "Cancelar");
    bCancelar.type = "button";
    bCancelar.addEventListener("click", fecharFormEdicao);
    bSalvar.addEventListener("click", function () { salvarEdicao(item, refs, inLim, bSalvar); });
    acoes.appendChild(bSalvar);
    acoes.appendChild(bCancelar);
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

  // ---------- Criar oferta (rotas 4 e 6) ----------
  async function buscarHorarios(btn) {
    if (!state.contaId) return;
    limpar($("avisoHorarios"));
    var agora = Math.floor(Date.now() / 1000);
    var ini = inputParaSegundos($("novoInicio").value);
    if (ini == null || ini < agora) {
      $("novoInicio").value = paraInputLocal(new Date());
      ini = agora;
    }
    var fim = inputParaSegundos($("novoFim").value);
    if (ini == null || fim == null) {
      $("avisoHorarios").appendChild(msg("Informe o início e o fim do intervalo.", "err"));
      return;
    }
    if (!(ini < fim)) {
      $("avisoHorarios").appendChild(msg("O início deve ser anterior ao fim.", "err"));
      return;
    }
    var g = novaCarga("horarios");
    var conta = state.contaId;
    btn.disabled = true;
    var r = await api(FS_BASE + "/contas/" + conta + "/horarios?startTime=" + ini + "&endTime=" + fim);
    btn.disabled = false;
    if (!vigente(g)) return;
    if (!r.ok) {
      state.horarios = [];
      state.buscouHorarios = false;
      renderHorarios();
      $("avisoHorarios").appendChild(msg(erroTexto(r), "err"));
      return;
    }
    if (r.aviso) $("avisoHorarios").appendChild(msg("Aviso da Shopee: " + r.aviso, "warn"));
    state.horarios = Array.isArray(r.dados) ? r.dados : [];
    state.buscouHorarios = true;
    renderHorarios();
  }

  function renderHorarios() {
    var box = $("listaHorarios");
    limpar(box);
    if (!state.horarios.length) {
      if (state.buscouHorarios) box.appendChild(el("p", "Nenhum horário disponível no intervalo.", "muted"));
      return;
    }
    state.horarios.forEach(function (h) {
      var linha = el("div", null, "horario");
      linha.appendChild(el("span", fmtTs(Number(h.start_time)) + " → " + fmtTs(Number(h.end_time))));
      linha.appendChild(el("span", "timeslot_id " + h.timeslot_id, "mono"));
      var b = el("button", "Criar oferta neste horário");
      b.type = "button";
      b.className = "primary";
      b.addEventListener("click", function () { criarOferta(h, b); });
      linha.appendChild(b);
      box.appendChild(linha);
    });
  }

  async function criarOferta(h, btn) {
    if (!state.contaId) return;
    var timeslotId = idNumero(h.timeslot_id);
    if (!timeslotId) {
      $("avisoHorarios").appendChild(msg("timeslot_id inválido para este horário.", "err"));
      return;
    }
    var g = state.contaGen;
    var conta = state.contaId;
    var rotulo = "Conta: " + rotuloConta(conta) + ". ";
    btn.disabled = true;
    limpar($("avisoHorarios"));
    var r = await api(FS_BASE + "/contas/" + conta + "/ofertas", {
      method: "POST",
      body: { timeslotId: timeslotId },
    });
    btn.disabled = false;
    if (g !== state.contaGen) return;
    renderResultado($("avisoHorarios"), r, rotulo);
    if (!r.ok) return;
    var novoId = r.dados && idNumero(r.dados.flash_sale_id);
    state.horarios = state.horarios.filter(function (x) { return String(x.timeslot_id) !== String(timeslotId); });
    renderHorarios();
    await carregarOfertas(false);
    if (novoId && state.contaId === conta) abrirDetalhe(novoId);
  }

  // ---------- Critérios (rota 5) ----------
  async function carregarCriterios() {
    if (!state.contaId || state.criteriosCarregados) return;
    var g = novaCarga("criterios");
    var conta = state.contaId;
    limpar($("avisoCriterios"));
    $("corpoCriterios").textContent = "Carregando…";
    var r = await api(FS_BASE + "/contas/" + conta + "/criterios");
    if (!vigente(g)) return;
    if (!r.ok) {
      limpar($("corpoCriterios"));
      $("avisoCriterios").appendChild(msg(erroTexto(r), "err"));
      return;
    }
    state.criteriosCarregados = true;
    if (r.aviso) $("avisoCriterios").appendChild(msg("Aviso da Shopee: " + r.aviso, "warn"));
    renderCriterios(r.dados || {});
  }

  function valorCriterio(campo, v) {
    if (v === -1) return "sem limite";
    if (v === -1.0) return "sem limite";
    if (typeof v === "boolean") return v ? "Sim" : "Não";
    if (campo === "min_discount_price" || campo === "max_discount_price") {
      var n = Number(v);
      return isFinite(n) ? (n / 100000).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v);
    }
    if (typeof v === "number") return String(v);
    return v == null || v === "" ? "—" : String(v);
  }

  function renderCriterios(dados) {
    var corpo = $("corpoCriterios");
    limpar(corpo);
    var criterios = Array.isArray(dados.criteria) ? dados.criteria : [];
    var pares = Array.isArray(dados.pair_ids) ? dados.pair_ids : [];
    if (!criterios.length) corpo.appendChild(el("p", "Nenhum critério retornado.", "muted"));
    criterios.forEach(function (c) {
      var box = el("div", null, "criterio");
      box.appendChild(el("strong", "Critério " + (c.criteria_id == null ? "—" : c.criteria_id)));
      Object.keys(CRITERIOS_ROTULOS).forEach(function (campo) {
        if (!(campo in c)) return;
        box.appendChild(linhaInfo(CRITERIOS_ROTULOS[campo], valorCriterio(campo, c[campo])));
      });
      var par = pares.filter(function (p) { return Number(p.criteria_id) === Number(c.criteria_id); })[0];
      if (par && Array.isArray(par.category_list) && par.category_list.length) {
        var cats = par.category_list.map(function (cat) {
          var nome = Number(cat.category_id) === 0 ? "Todas as categorias" : (cat.name || "Categoria");
          return nome + " (" + cat.category_id + ")";
        });
        box.appendChild(el("div", "Categorias: " + cats.join("; "), "muted"));
      }
      corpo.appendChild(box);
    });
    if (Array.isArray(dados.overlap_block_category_ids) && dados.overlap_block_category_ids.length) {
      corpo.appendChild(el("div", "Categorias bloqueadas por regulação: " + dados.overlap_block_category_ids.join(", "), "muted"));
    }
  }

  // ---------- Carga / eventos ----------
  // ---------- Eventos ----------
  function ligarEventos() {

    $("filtroType").addEventListener("change", function () {
      state.seq.ofertas++;
      state.ofertas.type = Number($("filtroType").value) || 0;
      state.ofertas.offset = 0;
      limpar($("avisoOfertas"));
      carregarOfertas(true);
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
      excluirOferta(of, $("btnDetalheExcluir"), $("avisoOfertas"));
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

    $("cardCriterios").addEventListener("toggle", function () {
      if ($("cardCriterios").open) carregarCriterios();
    });
  }

  function iniciar() {
    var agora = new Date();
    var depois = new Date(agora.getTime() + 7 * 24 * 60 * 60 * 1000);
    $("novoInicio").value = paraInputLocal(agora);
    $("novoFim").value = paraInputLocal(depois);
    ligarEventos();
    // Registrado ANTES do vf-shell.js (module, deferido): nenhum emit de vf:context se perde.
    document.addEventListener("vf:context", aoMudarContexto);
    aoMudarContexto();
  }

  iniciar();
})();
