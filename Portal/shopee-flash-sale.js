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
    seq: { contas: 0, ofertas: 0, detalhe: 0, itens: 0, horarios: 0, criterios: 0, janela: 0, base: 0, dup: 0, dupHorarios: 0, recServ: 0, recAcao: 0, recPrevia: 0, recHist: 0 },
    contas: [],
    contaId: null,
    ofertas: { lista: [], total: 0, offset: 0, limit: 20, type: 0 },
    detalhe: { aberto: false, flashSaleId: null, oferta: null, itens: [], modelos: [], total: 0, offset: 0, limit: 50, selecionados: {} },
    horarios: [],
    buscouHorarios: false,
    criteriosCarregados: false,
    // Recorrência (V1). porConta = rascunho por conta (o que está nos campos); servidor =
    // configuração salva, prévia e histórico da API de recorrência (RECORRENCIA-CONTRATO.md).
    rec: {
      porConta: {},
      servidor: null,
      histAberto: false,
      janela: { ofertas: [], horarios: [], criterios: null, carregada: false, erro: null },
      base: { id: null, dados: null, carregando: false, erro: null },
      cfgAberta: false, previaAberta: false, previaFiltro: "todos", diaSel: null,
    },
    dup: { origem: null, base: null, carregando: false, horarios: [], enviando: false },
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
    // definirConta(null) ANTES da guarda: ele incrementa contaGen, e a guarda criada antes
    // disso ficaria vencida — a troca direta entre duas lojas Shopee travava em "Verificando".
    definirConta(null);
    var g = novaCarga("contas");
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
    fecharDuplicar();
    reiniciarRecorrencia();
    if (novo) {
      state.ofertas.lista = [];
      state.ofertas.total = 0;
      renderOfertas();
      carregarOfertas(true);
      if ($("cardCriterios").open) carregarCriterios();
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
      td0.colSpan = 10;
      tr0.appendChild(td0);
      corpo.appendChild(tr0);
      return;
    }
    if (!o.lista.length) {
      var trv = el("tr");
      var tdv = el("td", "Nenhuma oferta encontrada.");
      tdv.colSpan = 10;
      trv.appendChild(tdv);
      corpo.appendChild(trv);
      return;
    }
    o.lista.forEach(function (of) {
      var tr = el("tr");
      tr.setAttribute("data-fs", String(of.flash_sale_id));
      if (state.rec.base.id != null && Number(of.flash_sale_id) === Number(state.rec.base.id)) tr.className = "is-base";
      tr.appendChild(el("td", of.flash_sale_id, "mono"));
      tr.appendChild(el("td", fmtCurto(Number(of.start_time)), "num"));
      tr.appendChild(el("td", fmtCurto(Number(of.end_time)), "num"));
      tr.appendChild(el("td", textoStatusOferta(of.status)));
      tr.appendChild(el("td", textoTipoOferta(of.type)));
      tr.appendChild(el("td", (of.enabled_item_count == null ? "—" : of.enabled_item_count) + " / " + (of.item_count == null ? "—" : of.item_count)));
      tr.appendChild(el("td", of.remindme_count == null ? "—" : String(of.remindme_count)));
      tr.appendChild(el("td", of.click_count == null ? "—" : String(of.click_count)));
      tr.appendChild(celulaRecorrencia(of));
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
      var bdup = el("button", "Duplicar");
      bdup.type = "button";
      bdup.setAttribute("data-acao", "duplicar");
      bdup.disabled = !(Number(of.item_count) > 0) || Number(of.status) === 0;
      if (bdup.disabled) bdup.title = "Oferta sem itens ou excluída: nada a copiar.";
      bdup.addEventListener("click", function () { abrirDuplicar(of); });
      box.appendChild(bdup);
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
    fixo_maior: ["Fixo maior que o saldo do anúncio", "t-warning"],
    limite: ["Limite do anúncio atingido", "t-neutral"],
    revalidar: ["Revalidar desconto", "t-warning"],
    excluido: ["Excluído pela operação", "t-neutral"],
    inativa: ["Inativa na base", "t-neutral"],
    regra_invalida: ["Regra inválida", "t-danger"],
    desconto_acima: ["Desconto acima do máximo", "t-warning"],
  };

  function badge(tom, glifo, texto) {
    var b = el("span", null, "badge " + tom);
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
  function diaBr(s) { var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(String(s || "")); return m ? m[3] + "/" + m[2] + "/" + m[1] : (s || "—"); }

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
    state.rec.cfgAberta = false;
    state.rec.previaAberta = false;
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
    state.rec.previaAberta = false;
    carregarBase(id);
  }

  function celulaRecorrencia(of) {
    var td = el("td");
    var id = Number(of.flash_sale_id);
    if (state.rec.base.id != null && id === Number(state.rec.base.id)) { td.appendChild(badge("t-primary", "◆", "Base")); return td; }
    var pb = R.podeSerBase(of);
    if (!pb.ok) { td.appendChild(el("span", pb.motivo, "muted")); return td; }
    var b = el("button", "Usar como base", "sm");
    b.type = "button";
    b.setAttribute("data-acao", "usar-base");
    b.addEventListener("click", function () { usarComoBase(of); });
    td.appendChild(b);
    return td;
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
    if (pv) return R.diasDoServidor(pv.dias);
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
    if (!state.contaId || !p.ok || sv.salvando || !sv.carregado) return;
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
    if (!state.contaId || !sv || !sv.rec || sv.alternando) return;
    var pausar = !!sv.rec.ativa;
    if (!pausar) {
      var w = sv.rec.worker || {};
      var t = "Ligar a recorrência diária desta loja com a configuração salva (oferta-base " + sv.rec.base.flashSaleId + ", " + versaoSnap(sv.rec) + ")?";
      t += w.habilitado
        ? "\n\nA execução automática está habilitada no servidor: a partir de " + (w.horaLocal || "—") + " (" + (w.timezone || "") + ") ela cria 1 oferta por dia livre."
        : "\n\nA execução automática está desligada no servidor: nada é criado até ela ser habilitada.";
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
    var t, tom;
    if (!rec.ativa) { t = "Recorrência salva (" + versaoSnap(rec) + ") e pausada: nenhuma oferta nova é criada. Ofertas já criadas continuam valendo."; tom = "info"; }
    else if (!w.habilitado) { t = "Recorrência ligada, mas a execução automática está desligada no servidor: nenhuma oferta é criada até ela ser habilitada."; tom = "warn"; }
    else { t = "Recorrência ligada. Próxima execução: " + dataIso(w.proximaExecucaoEm) + " (" + (w.timezone || "") + ")."; tom = "ok"; }
    if (cfg.sujo) { t += " Há alterações não salvas: a execução usa a configuração salva."; tom = "warn"; }
    return [t, tom];
  }

  function renderSwitch() {
    var sv = state.rec.servidor;
    var rec = sv && sv.rec;
    var sw = $("recSwitch");
    sw.disabled = !rec || !!sv.alternando || !state.contaId;
    sw.setAttribute("aria-checked", rec && rec.ativa ? "true" : "false");
    $("recSwitchTxt").textContent = !rec ? "Desligada" : rec.ativa ? "Ligada" : "Pausada";
    sw.title = !state.contaId ? "" : !rec ? "Salve a configuração para poder ligar." : rec.ativa ? "Pausar: para de criar dias novos, sem cancelar ofertas." : "Ligar com a configuração salva.";
  }

  function renderPreviaServidor(corpo) {
    var sv = state.rec.servidor;
    var box = el("div", null, "stack");
    box.id = "recPreviaServidor";
    var pv = previaServidorVigente();
    var p = R.payloadPrevia(configDaConta(), DIAS_JANELA);
    if (sv.previa && sv.previa.carregando) box.appendChild(el("p", "Conferindo no servidor (somente leitura)…", "hint"));
    else if (sv.previa && sv.previa.erro) box.appendChild(msg("A conferência no servidor falhou: " + sv.previa.erro, "err"));
    else if (pv) {
      var si = pv.simulacao || {};
      var d = pv.desconto || {};
      box.appendChild(el("p", "Servidor (somente leitura, " + (pv.timezone || "") + "): " + (si.anunciosOk == null ? "?" : si.anunciosOk) + " / " + R.MAX_ANUNCIOS + " anúncios · " +
        (si.variacoesOk == null ? "?" : si.variacoesOk) + " / " + (si.variacoesTotal == null ? "?" : si.variacoesTotal) + " variações · " + (si.unidades == null ? "?" : si.unidades) + " un." +
        " · desconto aceito " + (d.minimo == null ? "—" : pct(d.minimo)) + " a " + (d.maximo == null ? "—" : pct(d.maximo)) + ".", "num"));
      if (si.bloqueio) box.appendChild(msg("Bloqueio do servidor: " + si.bloqueio + ".", "err"));
      (Array.isArray(pv.avisos) ? pv.avisos : []).forEach(function (a) { box.appendChild(msg(String(a), "warn")); });
    } else if (sv.previa && sv.previa.dados) {
      box.appendChild(el("p", "Os campos mudaram desde a última conferência no servidor.", "hint"));
    } else {
      box.appendChild(el("p", "Confira a regra com os dados do servidor (somente leitura: não grava nem cria oferta).", "hint"));
    }
    var b = el("button", pv ? "Conferir de novo" : "Conferir no servidor", "sm");
    b.type = "button";
    b.id = "btnConferirServidor";
    b.disabled = !p.ok || !sv.carregado || !!(sv.previa && sv.previa.carregando);
    b.addEventListener("click", function () { carregarPreviaServidor(); });
    box.appendChild(b);
    corpo.appendChild(box);
  }

  function renderHistorico(corpo) {
    var h = state.rec.servidor.hist;
    var det = document.createElement("details");
    det.id = "recHistorico";
    det.open = state.rec.histAberto;
    det.addEventListener("toggle", function () { state.rec.histAberto = det.open; });
    det.appendChild(el("summary", "Histórico de execuções"));
    if (h.erro) det.appendChild(msg("Não foi possível ler o histórico: " + h.erro, "err"));
    else if (!h.dados) det.appendChild(el("p", h.carregando ? "Carregando histórico…" : "Histórico ainda não carregado.", "hint"));
    else {
      var ex = Array.isArray(h.dados.execucoes) ? h.dados.execucoes : [];
      if (!ex.length) det.appendChild(el("p", "Nenhuma execução registrada nesta loja.", "hint"));
      var ul = el("ul", null, "plist");
      ex.forEach(function (x) {
        var li = el("li");
        var topo = el("div", null, "row");
        topo.appendChild(el("strong", "Dia " + diaBr(x.dia)));
        topo.appendChild(badge(TOM_EXEC[x.status] || "t-neutral", null, x.statusLabel || x.status || "—"));
        li.appendChild(topo);
        var partes = [];
        if (x.flashSaleId) partes.push("oferta " + x.flashSaleId);
        if (x.itens) partes.push(x.itens.anuncios + " anúncios · " + x.itens.unidades + " un." + (x.itens.ignorados ? " · " + x.itens.ignorados + " ignorada(s)" : ""));
        if (x.erroCodigo) partes.push(x.erroCodigo);
        partes.push("registrada " + dataIso(x.criadoEm));
        li.appendChild(el("div", partes.join(" · "), "muted"));
        ul.appendChild(li);
      });
      if (ex.length) det.appendChild(ul);
      if (Number(h.dados.total) > ex.length) det.appendChild(el("p", "Mostrando as " + ex.length + " mais recentes de " + h.dados.total + ".", "hint"));
    }
    var b = el("button", "Atualizar histórico", "sm");
    b.type = "button";
    b.disabled = h.carregando;
    b.addEventListener("click", function () { carregarHistorico(); });
    det.appendChild(b);
    corpo.appendChild(det);
  }

  function explicarDia(x) {
    switch (x.status) {
      case "ocupado": return x.oferta ? "Já existe a oferta " + x.oferta.flash_sale_id + " (" + fmtTs(Number(x.oferta.start_time)) + " → " + fmtTs(Number(x.oferta.end_time)) + "). A recorrência não cria outra oferta no mesmo dia." : "Já existe oferta neste dia. A recorrência não cria outra.";
      case "agendado": return "Oferta " + (x.oferta ? x.oferta.flash_sale_id + " (" + fmtTs(Number(x.oferta.start_time)) + " → " + fmtTs(Number(x.oferta.end_time)) + ")" : "") + " criada pela recorrência para este dia. Pausar não a cancela.";
      case "em_andamento": return "Oferta " + (x.oferta ? x.oferta.flash_sale_id : "") + " da recorrência em andamento.";
      case "proxima": return "Primeiro dia livre que a recorrência criaria" + (x.timeslotId ? " (timeslot " + x.timeslotId + ")" : "") + ".";
      case "planejado": return "Dia seguinte da sequência, se nada mudar" + (x.timeslotId ? " (timeslot " + x.timeslotId + ")" : "") + ".";
      case "sem_periodo": return "A Shopee não ofereceu janela integral (00:00–23:59) neste dia. O dia seria pulado.";
      case "hoje_livre": return "A janela integral de hoje já começou. A recorrência só cria dias futuros.";
      case "sem_base": return "Escolha uma oferta-base para simular este dia (timeslot " + x.timeslotId + " disponível).";
      case "sem_itens": return "Nenhuma variação passa nas regras atuais. O dia seria pulado.";
      case "pausado": return "Janela integral disponível" + (x.timeslotId ? " (timeslot " + x.timeslotId + ")" : "") + ", mas nada é criado: a recorrência está pausada, sem configuração salva ou com a execução automática desligada no servidor.";
      default: return "";
    }
  }

  function regraTexto(regra) {
    if (!regra || regra.modo === "excluir") return "excluído";
    if (regra.valor == null) return "regra inválida";
    return (regra.modo === "pct" ? regra.valor + "% do saldo por variação" : "fixo " + regra.valor + " un. por anúncio") + (regra.herdada ? "" : " (exceção)");
  }

  function renderRecorrencia() {
    var painel = $("painelRecorrencia");
    if (!painel || !R) return;
    if (!state.rec.servidor) state.rec.servidor = novoServidor();
    renderSwitch();
    var corpo = $("recCorpo");
    limpar(corpo);
    if (!state.contaId) { $("recServidor").textContent = ""; $("recServidor").hidden = true; return; }
    var ts = textoServidor();
    $("recServidor").hidden = false;
    $("recServidor").className = "msg " + ts[1];
    $("recServidor").textContent = ts[0];
    var sv = state.rec.servidor;
    var cfg = configDaConta();
    var b = state.rec.base;
    var sim = simulacaoAtual();

    var dl = el("dl", null, "dl");
    function par(t, v) { dl.appendChild(el("dt", t)); dl.appendChild(el("dd", v)); }
    par("Oferta-base", cfg.baseId ? String(cfg.baseId) + (sim ? " · " + sim.anunciosTotal + " anúncios" : "") : "nenhuma");
    par("Período", "1 por dia · janela integral 00:00–23:59 oferecida pela Shopee");
    var vg = R.validarRegra(cfg.regra);
    var nExc = Object.keys(cfg.excecoes).length;
    par("Estoque", (vg.ok ? regraTexto({ modo: cfg.regra.modo, valor: vg.valor, herdada: true }) : "regra inválida") + (nExc ? " · " + nExc + " exceção(ões)" : ""));
    var rec = sv.rec, w = rec && rec.worker || {};
    if (rec) par("Salva", versaoSnap(rec) + " da base " + rec.base.flashSaleId + " · " + dataIso(rec.base.snapshotCriadoEm));
    par("Execução", !rec ? (sv.erro ? "indisponível (servidor)" : "sem configuração salva")
      : w.habilitado ? "automática às " + (w.horaLocal || "—") + " (" + (w.timezone || "") + ")" : "automática desligada no servidor");
    if (rec && rec.ultimaExecucao) par("Última execução", diaBr(rec.ultimaExecucao.dia) + " · " + (rec.ultimaExecucao.statusLabel || rec.ultimaExecucao.status));
    corpo.appendChild(dl);

    var bc = el("button", (state.rec.cfgAberta ? "▾ " : "▸ ") + "Configurar OR base", "primary");
    bc.type = "button";
    bc.id = "btnConfigurarBase";
    bc.setAttribute("aria-expanded", state.rec.cfgAberta ? "true" : "false");
    bc.setAttribute("aria-controls", "recConfig");
    bc.addEventListener("click", function () { state.rec.cfgAberta = !state.rec.cfgAberta; renderRecorrencia(); });
    corpo.appendChild(bc);
    corpo.appendChild(renderConfig(cfg, sim));

    var pc = R.payloadConfig(cfg);
    var acoes = el("div", null, "row");
    var bs = el("button", sv.salvando ? "Salvando…" : "Salvar configuração", "primary");
    bs.type = "button";
    bs.id = "btnSalvarRec";
    bs.disabled = !pc.ok || sv.salvando || !sv.carregado || !!(sim && sim.bloqueio);
    bs.addEventListener("click", function () { salvarRecorrencia(); });
    acoes.appendChild(bs);
    acoes.appendChild(el("span", !pc.ok ? pc.erro : !sv.carregado ? "Salvar depende do servidor." : "Grava a config e um snapshot da base; não cria oferta.", "hint"));
    corpo.appendChild(acoes);
    if (sv.acao) corpo.appendChild(msg(sv.acao.texto, sv.acao.tipo));

    corpo.appendChild(el("h3", "Prévia por dia"));
    var j = state.rec.janela;
    if (j.erro) corpo.appendChild(msg("Não foi possível ler a semana na Shopee (" + j.erro + "). Dias não confirmados.", "err"));
    if (!j.carregada && !j.erro) corpo.appendChild(el("p", "Carregando janelas da Shopee…", "hint"));
    var plano = planoAtual(sim);
    var doDia = function (off) { return plano.filter(function (x) { return x.off === off; })[0]; };
    if (plano.length) {
      if (state.rec.diaSel == null || !doDia(state.rec.diaSel)) {
        var pref = plano.filter(function (x) { return ["pausado", "sem_base", "sem_itens", "proxima", "agendado"].indexOf(x.status) >= 0; })[0];
        state.rec.diaSel = pref ? pref.off : plano[Math.min(1, plano.length - 1)].off;
      }
      var strip = el("div", null, "strip");
      strip.id = "recDias";
      strip.setAttribute("role", "group");
      strip.setAttribute("aria-label", "Próximos " + DIAS_JANELA + " dias");
      plano.forEach(function (x) {
        var m = dstatus(x.status);
        var bt = el("button");
        bt.type = "button";
        bt.setAttribute("data-dia", String(x.off));
        bt.setAttribute("data-status", x.status);
        bt.setAttribute("aria-pressed", state.rec.diaSel === x.off ? "true" : "false");
        bt.setAttribute("aria-label", fmtDia(x.data, x.off) + ": " + m[0]);
        bt.title = m[0];
        bt.appendChild(el("span", WD[x.data.getDay()]));
        bt.appendChild(el("b", pad2(x.data.getDate())));
        var gi = el("span", m[2], "badge " + m[1]);
        gi.setAttribute("aria-hidden", "true");
        bt.appendChild(gi);
        bt.addEventListener("click", function () { state.rec.diaSel = x.off; renderRecorrencia(); });
        strip.appendChild(bt);
      });
      corpo.appendChild(strip);
      var dSel = doDia(state.rec.diaSel);
      var pd = el("p", null, "hint");
      pd.appendChild(el("strong", fmtDia(dSel.data, dSel.off) + " · " + dstatus(dSel.status)[0] + ": "));
      pd.appendChild(document.createTextNode(explicarDia(dSel)));
      corpo.appendChild(pd);
    }

    if (!cfg.baseId) {
      var vazio = el("div", null, "empty");
      vazio.appendChild(el("b", "Sem oferta-base"));
      vazio.appendChild(el("span", "A recorrência copia itens, variações e preços promocionais de uma oferta existente, sem alterá-la. Use \"Usar como base\" na lista ou \"Configurar OR base\"."));
      corpo.appendChild(vazio);
    } else if (b.carregando) {
      corpo.appendChild(el("p", "Carregando itens da oferta-base…", "hint"));
    } else if (b.erro) {
      corpo.appendChild(msg("Não foi possível ler a oferta-base: " + b.erro, "err"));
    } else if (sim && sim.bloqueio) {
      corpo.appendChild(msg("A oferta-base tem " + sim.anunciosTotal + " anúncios: o limite é " + R.MAX_ANUNCIOS + ". Escolha outra base.", "err"));
    } else if (sim) {
      var mini = el("div", null, "mini");
      var kpi = function (id, v, t) { var d = el("div"); var bb = el("b", v); bb.id = id; d.appendChild(bb); d.appendChild(el("span", t)); mini.appendChild(d); };
      kpi("recKpiAnuncios", sim.anunciosOk + " / " + R.MAX_ANUNCIOS, "anúncios (" + sim.anunciosTotal + " na base)");
      kpi("recKpiVariacoes", sim.variacoesOk + " / " + sim.variacoesTotal, "variações elegíveis");
      kpi("recKpiUnidades", String(sim.unidades), "unidades na campanha");
      kpi("recKpiIgnoradas", String(sim.variacoesTotal - sim.variacoesOk), "variações ignoradas");
      corpo.appendChild(mini);
      var mot = el("div", null, "chips");
      mot.id = "recMotivos";
      var ks = Object.keys(sim.porMotivo);
      if (!ks.length) mot.appendChild(el("span", "Nenhuma variação ignorada.", "hint"));
      ks.forEach(function (k) { var mm = MOTIVO[k] || [k, "t-neutral"]; mot.appendChild(badge(mm[1], "✕", mm[0] + " · " + sim.porMotivo[k])); });
      corpo.appendChild(mot);
      var dm = R.descontoMinimoDosCriterios(state.rec.janela.criterios);
      corpo.appendChild(el("p", dm == null
        ? "Desconto mínimo da Shopee não informado nos critérios: o desconto é conferido só na criação."
        : "Preço promocional = o da oferta-base (o desconto nunca é aumentado). Abaixo de " + pct(dm) + " de desconto (menor mínimo dos critérios; pode ser maior por categoria) a variação fica fora para revalidar.", "hint"));
      var bp = el("button", "Ver itens elegíveis e ignorados");
      bp.type = "button";
      bp.id = "btnVerPrevia";
      bp.addEventListener("click", function () {
        state.rec.previaAberta = true;
        renderPrevia();
        if (typeof $("cardPrevia").scrollIntoView === "function") $("cardPrevia").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      corpo.appendChild(bp);
    }

    corpo.appendChild(el("h3", "Conferência no servidor"));
    renderPreviaServidor(corpo);
    renderHistorico(corpo);
    renderPrevia();
  }

  function renderConfig(cfg, sim) {
    var box = el("div", null, "cfg");
    box.id = "recConfig";
    box.hidden = !state.rec.cfgAberta;
    // Oferta-base: ofertas elegíveis da página atual da lista (+ a base escolhida).
    var lb = el("label", null, "field");
    lb.appendChild(el("span", "Oferta-base", "lbl"));
    var sel = document.createElement("select");
    sel.id = "recBaseSelect";
    addOption(sel, "", "— Escolha uma oferta-base —");
    var vistos = {};
    state.ofertas.lista.forEach(function (of) {
      var pb = R.podeSerBase(of);
      var id = Number(of.flash_sale_id);
      vistos[id] = true;
      var o = document.createElement("option");
      o.value = String(id);
      o.textContent = id + " · " + fmtTs(Number(of.start_time)) + " · " + (of.item_count == null ? "?" : of.item_count) + " anúncios" + (pb.ok ? "" : " — " + pb.motivo);
      o.disabled = !pb.ok;
      sel.appendChild(o);
    });
    if (cfg.baseId && !vistos[cfg.baseId]) addOption(sel, String(cfg.baseId), String(cfg.baseId) + " (fora desta página da lista)");
    sel.value = cfg.baseId ? String(cfg.baseId) : "";
    sel.addEventListener("change", function () {
      var id = idNumero(sel.value);
      var c = configDaConta();
      if (!id) {
        c.baseId = null; c.excecoes = {}; c.sujo = true; state.seq.base++;
        state.rec.base = { id: null, dados: null, carregando: false, erro: null };
        renderRecorrencia(); renderOfertas();
        return;
      }
      var of = state.ofertas.lista.filter(function (x) { return Number(x.flash_sale_id) === id; })[0];
      if (of) usarComoBase(of);
    });
    lb.appendChild(sel);
    lb.appendChild(el("span", "Cópia por referência: itens, variações e preços promocionais vêm da base, que nunca é alterada. Máx. " + R.MAX_ANUNCIOS + " anúncios. Lista da página atual de ofertas.", "hint"));
    box.appendChild(lb);

    // Regra geral de estoque
    var fr = el("div", null, "field");
    fr.appendChild(el("span", "Estoque da campanha · regra geral", "lbl"));
    var linha = el("div", null, "row");
    var seg = el("div", null, "seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Tipo de regra de estoque");
    [["pct", "% do saldo"], ["fixo", "Quantidade fixa"]].forEach(function (m) {
      var bt = el("button", m[1]);
      bt.type = "button";
      bt.setAttribute("data-acao", "regra-" + m[0]);
      bt.setAttribute("aria-pressed", cfg.regra.modo === m[0] ? "true" : "false");
      bt.addEventListener("click", function () {
        var c = configDaConta();
        if (c.regra.modo === m[0]) return;
        c.rascunhos[c.regra.modo] = c.regra.valor;
        c.regra = { modo: m[0], valor: c.rascunhos[m[0]] };
        c.sujo = true;
        renderRecorrencia();
      });
      seg.appendChild(bt);
    });
    linha.appendChild(seg);
    var inp = document.createElement("input");
    inp.type = "text";
    inp.inputMode = "numeric";
    inp.id = "recRegraValor";
    inp.style.width = "72px";
    inp.value = cfg.regra.valor;
    inp.setAttribute("aria-label", cfg.regra.modo === "pct" ? "Percentual do saldo por variação" : "Quantidade fixa por anúncio");
    var erroRegra = el("span", null, "msg err");
    erroRegra.setAttribute("role", "alert");
    var syncErro = function () {
      var v = R.validarRegra(configDaConta().regra);
      inp.setAttribute("aria-invalid", v.ok ? "false" : "true");
      erroRegra.hidden = v.ok;
      erroRegra.textContent = v.ok ? "" : v.erro;
    };
    inp.addEventListener("input", function () {
      configDaConta().regra.valor = inp.value.trim();
      marcarSujo();
      syncErro();
      renderResumoSemConfig();
    });
    linha.appendChild(inp);
    linha.appendChild(el("span", cfg.regra.modo === "pct" ? "% por variação" : "un. por anúncio", "muted"));
    fr.appendChild(linha);
    fr.appendChild(erroRegra);
    fr.appendChild(el("span", cfg.regra.modo === "pct"
      ? "Sobre o saldo de cada variação, arredondado para baixo; saldo 0 nunca entra."
      : "Teto total do anúncio, distribuído entre as variações sem passar do saldo; se o saldo elegível for menor, o anúncio é pulado.", "hint"));
    syncErro();
    box.appendChild(fr);

    // Exceções por anúncio
    var fe = el("div", null, "field");
    fe.appendChild(el("span", "Exceções por anúncio", "lbl"));
    if (!sim) fe.appendChild(el("span", cfg.baseId ? "Disponível depois de carregar a oferta-base." : "Escolha a oferta-base.", "hint"));
    else sim.anuncios.forEach(function (a) {
      var ln = el("div", null, "exc");
      var nm = el("span", a.nome || ("item " + a.itemId));
      nm.title = a.nome || "";
      ln.appendChild(nm);
      var ctl = el("span", null, "row");
      var e = cfg.excecoes[a.itemId] || { modo: "herdar" };
      var s = document.createElement("select");
      s.setAttribute("data-excecao", String(a.itemId));
      s.setAttribute("aria-label", "Regra de " + (a.nome || a.itemId));
      [["herdar", "Regra geral"], ["pct", "% próprio"], ["fixo", "Fixo próprio"], ["excluir", "Excluir"]].forEach(function (o) { addOption(s, o[0], o[1]); });
      s.value = e.modo;
      s.addEventListener("change", function () {
        var c = configDaConta();
        if (s.value === "herdar") delete c.excecoes[a.itemId];
        else if (s.value === "excluir") c.excecoes[a.itemId] = { modo: "excluir" };
        else c.excecoes[a.itemId] = { modo: s.value, valor: s.value === "pct" ? c.rascunhos.pct : c.rascunhos.fixo };
        c.sujo = true;
        renderRecorrencia();
      });
      ctl.appendChild(s);
      if (e.modo === "pct" || e.modo === "fixo") {
        var iv = document.createElement("input");
        iv.type = "text";
        iv.inputMode = "numeric";
        iv.style.width = "56px";
        iv.value = e.valor;
        iv.setAttribute("aria-label", e.modo === "pct" ? "Percentual próprio" : "Fixo próprio por anúncio");
        iv.setAttribute("aria-invalid", R.validarRegra(e).ok ? "false" : "true");
        iv.addEventListener("input", function () {
          e.valor = iv.value.trim();
          marcarSujo();
          iv.setAttribute("aria-invalid", R.validarRegra(e).ok ? "false" : "true");
          renderResumoSemConfig();
        });
        ctl.appendChild(iv);
      }
      ln.appendChild(ctl);
      fe.appendChild(ln);
    });
    box.appendChild(fe);
    return box;
  }

  function atualizarPainel() {
    var cfgEl = $("recConfig");
    if (cfgEl && cfgEl.contains(document.activeElement)) renderResumoSemConfig();
    else renderRecorrencia();
  }

  // Re-render sem destruir a configuração (mantém o foco do campo que está sendo digitado).
  function renderResumoSemConfig() {
    var cfgEl = $("recConfig");
    if (!cfgEl) { renderRecorrencia(); return; }
    var foco = document.activeElement;
    renderRecorrencia();
    var novo = $("recConfig");
    if (novo && novo !== cfgEl) novo.parentNode.replaceChild(cfgEl, novo);
    if (foco && typeof foco.focus === "function" && document.contains(foco)) foco.focus();
  }

  function renderPrevia() {
    var card = $("cardPrevia");
    var sim = simulacaoAtual();
    if (!state.rec.previaAberta || !sim || sim.bloqueio) { card.hidden = true; return; }
    card.hidden = false;
    var f = state.rec.previaFiltro;
    Array.prototype.forEach.call(card.querySelectorAll("[data-previa-filtro]"), function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-previa-filtro") === f ? "true" : "false");
    });
    $("previaTitulo").textContent = "Prévia · oferta-base " + configDaConta().baseId;
    var ul = $("previaLista");
    limpar(ul);
    sim.anuncios.forEach(function (a) {
      var vis = a.variacoes.filter(function (x) { return f === "ok" ? x.codigo === "ok" : f === "ign" ? x.codigo !== "ok" : true; });
      if (!vis.length) return;
      var li = el("li");
      var topo = el("div", null, "row");
      var nome = el("div", null, "grow");
      nome.appendChild(el("strong", a.nome || ("item " + a.itemId)));
      nome.appendChild(el("div", "item_id " + a.itemId + " · " + a.variacoesOk + "/" + a.variacoes.length + " variações · " + regraTexto(a.regra) + " · limite " + a.limite + "/comprador", "muted"));
      topo.appendChild(nome);
      topo.appendChild(a.ok ? el("strong", a.qtd + " un.", "num") : badge("t-neutral", "✕", "fora"));
      li.appendChild(topo);
      var vl = el("ul", null, "vlist");
      vis.forEach(function (x) {
        var vli = el("li");
        vli.appendChild(el("strong", x.nome || (x.modelId ? "model_id " + x.modelId : "Sem variação")));
        vli.appendChild(el("span", "saldo " + x.saldo + " · " + brl(x.precoPromo) + " (desconto " + pct(x.desconto) + ")", "muted"));
        vli.appendChild(el("span", x.codigo === "ok" ? x.qtd + " un." : "—", "num"));
        if (x.calculo && x.calculo !== "—") vli.appendChild(el("span", x.calculo, "mono"));
        var mm = x.codigo === "ok" ? ["Elegível", "t-success"] : (MOTIVO[x.codigo] || [x.codigo, "t-neutral"]);
        vli.appendChild(badge(mm[1], x.codigo === "ok" ? "✓" : "✕", mm[0]));
        vl.appendChild(vli);
      });
      li.appendChild(vl);
      ul.appendChild(li);
    });
    if (!ul.children.length) ul.appendChild(el("li", f === "ign" ? "Nenhuma variação ignorada." : "Nenhuma variação elegível.", "empty"));
  }

  // ---------- Duplicar oferta (rotas 3, 4, 6, 7) ----------
  function fecharDuplicar() {
    state.seq.dup++; state.seq.dupHorarios++;
    state.dup = { origem: null, base: null, carregando: false, horarios: [], enviando: false };
    if (!$("cardDuplicar")) return;
    $("cardDuplicar").hidden = true;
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
    $("cardDuplicar").hidden = false;
    $("dupOrigem").textContent = String(id);
    $("dupResumo").appendChild(el("p", "Lendo os itens da oferta " + id + "…", "hint"));
    if (typeof $("cardDuplicar").scrollIntoView === "function") $("cardDuplicar").scrollIntoView({ behavior: "smooth", block: "start" });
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
    box.appendChild(el("p", t, "num"));
    if (total > state.dup.base.anuncios.length) box.appendChild(msg("A origem tem " + total + " itens, mas só " + state.dup.base.anuncios.length + " puderam ser lidos (limite de paginação da Shopee).", "warn"));
    if (!c.items.length) box.appendChild(msg("Nada a copiar: nenhuma variação ativa com saldo.", "warn"));
  }

  function ofertaNoPeriodo(h) {
    var a = Number(h.start_time), b = Number(h.end_time);
    var todas = state.ofertas.lista.concat(state.rec.janela.ofertas);
    return todas.filter(function (o) { return Number(o.status) !== 0 && Number(o.start_time) < b && Number(o.end_time) > a; })[0] || null;
  }

  async function buscarHorariosDuplicar(btn) {
    if (!state.contaId || !state.dup.base) return;
    limpar($("avisoDuplicar"));
    var agora = Math.floor(Date.now() / 1000);
    var ini = inputParaSegundos($("dupInicio").value);
    if (ini == null || ini < agora) { $("dupInicio").value = paraInputLocal(new Date()); ini = agora; }
    var fim = inputParaSegundos($("dupFim").value);
    if (fim == null || !(ini < fim)) { $("avisoDuplicar").appendChild(msg("Informe um intervalo válido (início antes do fim).", "err")); return; }
    var g = novaCarga("dupHorarios");
    var conta = state.contaId;
    btn.disabled = true;
    var r = await api(FS_BASE + "/contas/" + conta + "/horarios?startTime=" + ini + "&endTime=" + fim);
    btn.disabled = false;
    if (!vigente(g)) return;
    var box = $("dupHorarios");
    limpar(box);
    if (!r.ok) { $("avisoDuplicar").appendChild(msg(erroTexto(r), "err")); return; }
    state.dup.horarios = Array.isArray(r.dados) ? r.dados : [];
    if (!state.dup.horarios.length) { box.appendChild(el("p", "Nenhum horário disponível no intervalo.", "hint")); return; }
    var copiavel = R.itensParaDuplicar(state.dup.base).items.length > 0;
    state.dup.horarios.forEach(function (h) {
      var linha = el("div", null, "horario");
      linha.appendChild(el("span", fmtTs(Number(h.start_time)) + " → " + fmtTs(Number(h.end_time))));
      linha.appendChild(el("span", "timeslot_id " + h.timeslot_id, "mono"));
      if (R.janelaIntegral(h)) linha.appendChild(badge("t-info", null, "dia inteiro"));
      var occ = ofertaNoPeriodo(h);
      if (occ) linha.appendChild(badge("t-warning", "■", "já existe a oferta " + occ.flash_sale_id));
      var b = el("button", "Criar cópia neste horário", "primary");
      b.type = "button";
      b.setAttribute("data-timeslot", String(h.timeslot_id));
      b.disabled = !copiavel;
      b.addEventListener("click", function () { duplicarNoHorario(h, occ); });
      linha.appendChild(b);
      box.appendChild(linha);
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

    $("btnFecharPrevia").addEventListener("click", function () { state.rec.previaAberta = false; renderPrevia(); });
    Array.prototype.forEach.call(document.querySelectorAll("[data-previa-filtro]"), function (b) {
      b.addEventListener("click", function () { state.rec.previaFiltro = b.getAttribute("data-previa-filtro"); renderPrevia(); });
    });
    $("btnDupFechar").addEventListener("click", fecharDuplicar);
    $("btnDupHorarios").addEventListener("click", function () { buscarHorariosDuplicar($("btnDupHorarios")); });

    $("cardCriterios").addEventListener("toggle", function () {
      if ($("cardCriterios").open) carregarCriterios();
    });
  }

  function iniciar() {
    var agora = new Date();
    var depois = new Date(agora.getTime() + 7 * 24 * 60 * 60 * 1000);
    $("novoInicio").value = paraInputLocal(agora);
    $("novoFim").value = paraInputLocal(depois);
    $("dupInicio").value = paraInputLocal(agora);
    $("dupFim").value = paraInputLocal(depois);
    ligarEventos();
    // Registrado ANTES do vf-shell.js (module, deferido): nenhum emit de vf:context se perde.
    document.addEventListener("vf:context", aoMudarContexto);
    aoMudarContexto();
  }

  iniciar();
})();
