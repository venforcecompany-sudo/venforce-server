/* Anúncios ML — "Enviar para promoção" (cópia do assistente do Lucratto 360,
   apps/web/src/telas/anuncios/EnvioPromocao.tsx, adaptada ao VenForce).

   window.AMEnvioPromocao.abrir(ctx) abre um modal em passos:
     0. Ação       enviar para uma promoção OU transferir de uma para outra
                   (a segunda fecha este modal e chama ctx.abrirTransferencia());
     1. Escolher   promoção (só as que o vendedor define o preço) + margem alvo +
                   anúncios, com a prévia do servidor (comissão e frete de hoje);
     2. Conferindo o servidor cota o preço de cada anúncio no ML (job, só leitura);
     3. Confirmar  antes → depois com os números conferidos; o que não fecha fica
                   de fora com o motivo. Só o clique em "Enviar" escreve no ML;
     4. Resultado  um anúncio por vez, com "Tentar de novo as falhas".
   Nenhuma conta de margem aqui: preço e margem vêm sempre do servidor (Motor de
   Margem). Script clássico, sem dependências. */
(function () {
  "use strict";

  var INTERVALO_MS = 1500;
  var ESPERA_DIGITACAO_MS = 350;
  var MAX_ANUNCIOS = 1000;
  var TIPOS_PRECO = { DEAL: true, SELLER_CAMPAIGN: true };
  var STATUS_PROMO = { started: true, active: true, pending: true };
  var ROTULO_TIPO = { DEAL: "Oferta do dia", SELLER_CAMPAIGN: "Campanha própria" };
  var MOTIVO_PREVIA = {
    SEM_CUSTO: "Sem custo cadastrado",
    COTACAO_INDISPONIVEL: "Sem comissão e frete lidos",
    NAO_CHEGA: "Não chega na margem",
    DESCONTO_PEQUENO: "Desconto abaixo do mínimo",
  };
  var FOCAVEIS = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

  var est = null; // estado do modal aberto (um por vez)

  // ─── Utilitários ──────────────────────────────────────────────────────────

  function el(tag, attrs, filhos) {
    var n = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), v);
        else if (k === "checked" || k === "disabled" || k === "value" || k === "indeterminate") n[k] = v;
        else n.setAttribute(k, v === true ? "" : String(v));
      });
    }
    (filhos || []).forEach(function (f) {
      if (f === null || f === undefined || f === false) return;
      n.appendChild(typeof f === "string" || typeof f === "number" ? document.createTextNode(String(f)) : f);
    });
    return n;
  }

  function reais(v) {
    if (v === null || v === undefined || !isFinite(v)) return "–";
    return Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  }

  function pct(v) {
    if (v === null || v === undefined || !isFinite(v)) return "–";
    return Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%";
  }

  function dataCurta(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (!isFinite(d.getTime())) return "";
    return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  }

  function plural(n, um, varios) { return n === 1 ? "1 " + um : n + " " + varios; }

  function nomePromo(p) { return (p && (p.nome || p.id)) || "a promoção"; }

  function normalizar(s) {
    return String(s || "").toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[̀-ͯ]/g, "");
  }

  function ok(r) { return r && r.data && r.data.ok === true; }

  function motivoDe(r, padrao) {
    return (r && r.data && r.data.motivo) || padrao;
  }

  function query(extra) {
    var p = ["clienteSlug=" + encodeURIComponent(est.ctx.clienteSlug || "")];
    if (est.ctx.contaMlId) p.push("clienteContaId=" + encodeURIComponent(est.ctx.contaMlId));
    Object.keys(extra || {}).forEach(function (k) { p.push(k + "=" + encodeURIComponent(extra[k])); });
    return "?" + p.join("&");
  }

  function corpo(extra) {
    var b = { clienteSlug: est.ctx.clienteSlug };
    if (est.ctx.contaMlId) b.clienteContaId = est.ctx.contaMlId;
    Object.keys(extra || {}).forEach(function (k) { b[k] = extra[k]; });
    return b;
  }

  function lerNumero(txt) {
    var s = String(txt == null ? "" : txt).trim().replace("%", "").replace(/\s/g, "").replace(",", ".");
    if (s === "") return null;
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }

  function tomMargem(m, meta) {
    if (m < 0) return "negativa";
    if (meta !== null && m < meta - 0.005) return "baixa";
    return "ok";
  }

  function selo(valor, meta) {
    if (valor === null || valor === undefined) return el("span", { class: "amep-nada", text: "–" });
    return el("span", { class: "amep-selo amep-selo--" + tomMargem(valor, meta), text: pct(valor) });
  }

  function miniatura(src) {
    return src && /^https?:\/\//i.test(src)
      ? el("img", { class: "amep-foto", src: src, alt: "", loading: "lazy" })
      : el("span", { class: "amep-foto", "aria-hidden": "true" });
  }

  function anuncioCel(titulo, itemId, thumb, extra) {
    return el("div", { class: "amep-anuncio" }, [
      miniatura(thumb),
      el("div", null, [
        el("span", { class: "amep-titulo", title: titulo || itemId, text: titulo || itemId }),
        el("small", { class: "amep-mlb" }, [itemId, extra ? el("span", { class: "amep-ja", text: " · " + extra }) : null]),
      ]),
    ]);
  }

  function mlbsDoCtx(ctx) {
    var lista = Array.isArray(ctx.mlbs) && ctx.mlbs.length
      ? ctx.mlbs
      : (ctx.anuncios || []).map(function (a) { return a && a.item_id; });
    var vistos = {};
    var saida = [];
    lista.forEach(function (id) {
      var m = String(id || "").trim().toUpperCase();
      if (!/^MLB\d+$/.test(m) || vistos[m]) return;
      vistos[m] = true;
      saida.push(m);
    });
    return saida.slice(0, MAX_ANUNCIOS);
  }

  // ─── Modal ────────────────────────────────────────────────────────────────

  function abrir(ctx) {
    if (!ctx || typeof ctx.api !== "function") throw new Error("AMEnvioPromocao.abrir: ctx.api é obrigatório.");
    if (est) fechar();
    var titulo = el("h2", { id: "amep-titulo", class: "amep-cabeca__titulo", text: "Enviar para promoção" });
    var conteudo = el("div", { class: "amep-conteudo" });
    var box = el("div", { class: "amep-box", role: "dialog", "aria-modal": "true", "aria-labelledby": "amep-titulo" }, [
      el("header", { class: "amep-cabeca" }, [
        titulo,
        el("button", { type: "button", class: "amep-fechar", "aria-label": "Fechar", onclick: function () { fechar(); } }, ["×"]),
      ]),
      conteudo,
    ]);
    var overlay = el("div", { class: "amep-overlay" }, [box]);
    overlay.addEventListener("mousedown", function (e) { if (e.target === overlay) fechar(); });
    overlay.addEventListener("keydown", aoTeclar);

    est = {
      ctx: ctx,
      mlbs: mlbsDoCtx(ctx),
      origem: document.activeElement,
      overflow: document.body.style.overflow,
      overlay: overlay, titulo: titulo, conteudo: conteudo,
      passo: "acao",
      promocoes: null, promocoesErro: null, promoId: null,
      meta: undefined, metaPadrao: 10,
      previa: null, previaPromoId: null, previaCarregando: false, previaErro: null, seq: 0, tempo: null,
      busca: "", desmarcados: {}, marcadosNa: {},
      envioId: null, job: null, jobErro: null, timer: null, pollSeq: 0,
      ocupado: false, erroAcao: null,
      rodadaAvisada: false, enviouAlgo: false, terminouAvisado: false,
    };
    document.body.appendChild(overlay);
    document.body.style.overflow = "hidden";
    render();
    focarPrimeiro('[data-amep-acao="enviar"]:not([disabled])');
    return { fechar: fechar };
  }

  function fechar() {
    if (!est) return;
    var e = est;
    est = null;
    if (e.timer) clearTimeout(e.timer);
    if (e.tempo) clearTimeout(e.tempo);
    if (e.overlay.parentNode) e.overlay.parentNode.removeChild(e.overlay);
    document.body.style.overflow = e.overflow || "";
    // Fechou no meio de um envio: a lista relê o que já entrou.
    if (e.enviouAlgo && !e.terminouAvisado && typeof e.ctx.aoTerminar === "function") e.ctx.aoTerminar();
    if (e.origem && typeof e.origem.focus === "function" && document.contains(e.origem)) {
      try { e.origem.focus(); } catch (_) { /* elemento sumiu */ }
    }
  }

  function aoTeclar(ev) {
    if (!est) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      fechar();
      return;
    }
    if (ev.key !== "Tab") return;
    var lista = Array.prototype.filter.call(est.overlay.querySelectorAll(FOCAVEIS), function (n) {
      return n.offsetParent !== null || n === document.activeElement;
    });
    if (!lista.length) { ev.preventDefault(); return; }
    var primeiro = lista[0];
    var ultimo = lista[lista.length - 1];
    if (ev.shiftKey && (document.activeElement === primeiro || !est.overlay.contains(document.activeElement))) {
      ev.preventDefault(); ultimo.focus();
    } else if (!ev.shiftKey && (document.activeElement === ultimo || !est.overlay.contains(document.activeElement))) {
      ev.preventDefault(); primeiro.focus();
    }
  }

  function focarPrimeiro(seletor) {
    if (!est) return;
    var alvo = (seletor && est.overlay.querySelector(seletor)) || est.overlay.querySelector(".amep-conteudo " + FOCAVEIS.split(",")[1]) || est.overlay.querySelector(".amep-fechar");
    if (alvo) alvo.focus();
  }

  function irPara(passo, foco) {
    est.passo = passo;
    est.erroAcao = null;
    render();
    focarPrimeiro(foco);
  }

  function render() {
    if (!est) return;
    var c = est.conteudo;
    c.textContent = "";
    c.setAttribute("data-passo", est.passo);
    est.titulo.textContent = tituloDoPasso();
    if (est.passo === "acao") renderAcao(c);
    else if (est.passo === "escolher") renderEscolher(c);
    else if (est.passo === "conferindo") renderConferindo(c);
    else if (est.passo === "confirmar") renderConfirmar(c);
    else if (est.passo === "resultado") renderResultado(c);
  }

  function tituloDoPasso() {
    var job = est.job;
    if (est.passo === "acao") return "Promoções";
    if (est.passo === "confirmar" && job) {
      var n = prontos().length;
      return "Enviar " + plural(n, "anúncio", "anúncios") + " para " + nomePromo(job.promocao) + "?";
    }
    if (est.passo === "resultado" && job && job.status !== "processando" && job.execucao) {
      var itens = job.execucao.itens;
      var oks = itens.filter(function (x) { return x.status === "ok"; }).length;
      return oks + " de " + itens.length + " entraram na " + nomePromo(job.promocao);
    }
    return "Enviar para promoção";
  }

  function rodape(esquerda, botoes) {
    return el("footer", { class: "amep-rodape" }, [
      el("span", { class: "amep-apoio", "data-amep-rodape-info": "" }, esquerda ? [esquerda] : []),
      el("div", { class: "amep-acoes" }, botoes),
    ]);
  }

  function botao(rotulo, tipo, onclick, extra) {
    var attrs = { type: "button", class: "vf-btn amep-botao" + (tipo === "primario" ? " vf-btn--primary amep-botao--primario" : ""), onclick: onclick };
    Object.keys(extra || {}).forEach(function (k) { attrs[k] = extra[k]; });
    return el("button", attrs, [rotulo]);
  }

  function erroCaixa(msg) {
    return msg ? el("p", { class: "amep-erro", role: "alert", text: msg }) : null;
  }

  // ─── Passo 0: o que fazer ─────────────────────────────────────────────────

  function renderAcao(c) {
    var n = est.mlbs.length;
    var quem = Array.isArray(est.ctx.mlbs) && est.ctx.mlbs.length
      ? plural(n, "anúncio selecionado", "anúncios selecionados")
      : plural(n, "anúncio desta página", "anúncios desta página");
    c.appendChild(el("div", { class: "amep-corpo amep-corpo--acao" }, [
      el("p", { class: "amep-intro", text: "O que você quer fazer?" }),
      el("div", { class: "amep-opcoes", role: "group", "aria-label": "O que você quer fazer" }, [
        el("button", {
          type: "button", class: "amep-opcao", "data-amep-acao": "enviar", disabled: n === 0,
          onclick: function () { irPara("escolher", "#amep-promo"); carregarPromocoes(); },
        }, [
          el("span", { class: "amep-opcao__titulo", text: "Enviar para uma promoção" }),
          el("span", { class: "amep-opcao__texto", text: "Escolha a promoção e a margem. O VenForce calcula o preço de cada anúncio e confere no Mercado Livre antes de enviar." }),
          el("span", { class: "amep-opcao__apoio", text: n ? quem : "Nenhum anúncio para enviar." }),
        ]),
        el("button", {
          type: "button", class: "amep-opcao", "data-amep-acao": "transferir",
          disabled: typeof est.ctx.abrirTransferencia !== "function",
          onclick: function () {
            var ctx = est.ctx;
            fechar();
            ctx.abrirTransferencia();
          },
        }, [
          el("span", { class: "amep-opcao__titulo", text: "Transferir de uma promoção para outra" }),
          el("span", { class: "amep-opcao__texto", text: "Mova os anúncios que estão numa promoção para outra, no mesmo preço. Bom para a virada do mês." }),
        ]),
      ]),
    ]));
    c.appendChild(rodape(null, [botao("Cancelar", null, function () { fechar(); })]));
  }

  // ─── Passo 1: escolher ────────────────────────────────────────────────────

  function carregarPromocoes() {
    if (est.promocoes) { pedirPrevia(true); return; }
    var meu = est;
    est.ctx.api("/anuncios-meli/promocoes-transferir/promocoes" + query()).then(function (r) {
      if (est !== meu) return;
      if (!ok(r)) {
        est.promocoes = [];
        est.promocoesErro = motivoDe(r, "Não foi possível ler as promoções no Mercado Livre.");
      } else {
        est.promocoes = (r.data.referencias || []).filter(function (p) {
          return p && TIPOS_PRECO[String(p.tipo || "").toUpperCase()] && STATUS_PROMO[String(p.status || "").toLowerCase()];
        }).sort(function (a, b) {
          var ra = a.status === "pending" ? 1 : 0;
          var rb = b.status === "pending" ? 1 : 0;
          return ra !== rb ? ra - rb : String(a.inicio || "").localeCompare(String(b.inicio || ""));
        });
        est.promocoesErro = null;
        if (est.promocoes.length) est.promoId = est.promocoes[0].id + "::" + est.promocoes[0].tipo;
      }
      if (est.passo === "escolher") { render(); focarPrimeiro("#amep-promo"); }
      pedirPrevia(true);
    });
  }

  function promoEscolhida() {
    if (!est.promocoes) return null;
    for (var i = 0; i < est.promocoes.length; i++) {
      var p = est.promocoes[i];
      if (p.id + "::" + p.tipo === est.promoId) return p;
    }
    return null;
  }

  function metaEfetiva() {
    return typeof est.meta === "number" ? est.meta : est.meta === undefined ? est.metaPadrao : null;
  }

  function pedirPrevia(imediato) {
    if (!est) return;
    if (est.tempo) clearTimeout(est.tempo);
    var promo = promoEscolhida();
    if (!promo || est.meta === null || !est.mlbs.length) { atualizarEscolher(); return; }
    var fazer = function () {
      var meu = est;
      if (!meu) return;
      var seq = ++meu.seq;
      var trocouPromo = meu.previaPromoId !== meu.promoId;
      meu.previaCarregando = true;
      meu.previaErro = null;
      if (trocouPromo) meu.previa = null;
      atualizarEscolher();
      var b = { promocao: { id: promo.id, tipo: promo.tipo }, itemIds: meu.mlbs };
      if (typeof meu.meta === "number") b.metaPct = meu.meta;
      meu.ctx.api("/anuncios-meli/promocoes-envio/previa", { method: "POST", body: corpo(b) }).then(function (r) {
        if (est !== meu || seq !== meu.seq) return;
        meu.previaCarregando = false;
        if (!ok(r)) {
          meu.previaErro = motivoDe(r, "Não foi possível ler os anúncios da promoção.");
        } else {
          meu.previa = r.data;
          meu.previaPromoId = meu.promoId;
          if (typeof r.data.metaPadraoPct === "number") meu.metaPadrao = r.data.metaPadraoPct;
          var campo = meu.overlay.querySelector("#amep-meta");
          if (meu.meta === undefined && campo && document.activeElement !== campo) campo.value = String(meu.metaPadrao).replace(".", ",");
        }
        atualizarEscolher();
      });
    };
    if (imediato) fazer(); else est.tempo = setTimeout(fazer, ESPERA_DIGITACAO_MS);
  }

  function linhasPrevia() {
    var p = est.previa;
    if (!p || est.previaPromoId !== est.promoId) return [];
    return (p.anuncios || []).map(function (a) {
      var podeIr = Boolean(a.previa && a.previa.ok);
      var marcado = podeIr && (a.situacao === "participa" ? Boolean(est.marcadosNa[a.itemId]) : !est.desmarcados[a.itemId]);
      return { a: a, podeIr: podeIr, marcado: marcado };
    });
  }

  function visiveis(linhas) {
    var termo = normalizar(est.busca.trim());
    if (!termo) return linhas;
    return linhas.filter(function (l) {
      return normalizar(l.a.titulo).indexOf(termo) >= 0 || normalizar(l.a.itemId).indexOf(termo) >= 0;
    });
  }

  function selecionados() {
    return linhasPrevia().filter(function (l) { return l.marcado; }).map(function (l) { return l.a.itemId; });
  }

  function alternar(a) {
    var mapa = a.situacao === "participa" ? est.marcadosNa : est.desmarcados;
    if (mapa[a.itemId]) delete mapa[a.itemId]; else mapa[a.itemId] = true;
    atualizarEscolher();
  }

  function alternarTodos() {
    var vis = visiveis(linhasPrevia()).filter(function (l) { return l.podeIr; });
    var todos = vis.length > 0 && vis.every(function (l) { return l.marcado; });
    vis.forEach(function (l) {
      if (l.a.situacao === "participa") { if (todos) delete est.marcadosNa[l.a.itemId]; else est.marcadosNa[l.a.itemId] = true; }
      else if (todos) est.desmarcados[l.a.itemId] = true; else delete est.desmarcados[l.a.itemId];
    });
    atualizarEscolher();
  }

  function renderEscolher(c) {
    var promos = est.promocoes;
    var select = el("select", {
      id: "amep-promo", class: "amep-select", disabled: !promos || !promos.length,
      onchange: function (e) {
        est.promoId = e.target.value;
        est.desmarcados = {};
        est.marcadosNa = {};
        pedirPrevia(true);
      },
    });
    if (!promos) select.appendChild(el("option", { value: "", text: "Carregando…" }));
    else if (!promos.length) select.appendChild(el("option", { value: "", text: "Nenhuma promoção" }));
    else promos.forEach(function (p) {
      var partes = [nomePromo(p), ROTULO_TIPO[p.tipo] || p.tipoLabel || p.tipo];
      if (p.status === "pending") partes.push("agendada");
      if (p.fim) partes.push("até " + dataCurta(p.fim));
      var chave = p.id + "::" + p.tipo;
      select.appendChild(el("option", { value: chave, text: partes.join(" · ") }));
      if (chave === est.promoId) select.value = chave;
    });
    if (est.promoId) select.value = est.promoId;

    var metaTxt = est.meta === undefined ? String(est.metaPadrao).replace(".", ",") : est.meta === null ? "" : String(est.meta).replace(".", ",");
    var meta = el("input", {
      id: "amep-meta", class: "amep-input amep-num", type: "text", inputmode: "decimal", autocomplete: "off",
      value: metaTxt, "aria-describedby": "amep-meta-ajuda",
      oninput: function (e) {
        var n = lerNumero(e.target.value);
        var valido = n !== null && !isNaN(n) && n >= 0 && n <= 80;
        est.meta = valido ? Math.round(n * 100) / 100 : null;
        e.target.setAttribute("aria-invalid", valido ? "false" : "true");
        pedirPrevia(false);
      },
    });

    c.appendChild(el("div", { class: "amep-escolhas" }, [
      el("div", { class: "amep-campo amep-campo--promo" }, [el("label", { for: "amep-promo", text: "Promoção" }), select]),
      el("div", { class: "amep-campo amep-campo--meta" }, [
        el("label", { for: "amep-meta", text: "Margem alvo" }),
        el("div", { class: "amep-sufixo" }, [meta, el("span", { "aria-hidden": "true", text: "%" })]),
        el("small", { id: "amep-meta-ajuda", class: "amep-oculto", text: "Entre 0 e 80%." }),
      ]),
    ]));

    var busca = el("input", {
      id: "amep-busca", type: "search", placeholder: "Buscar anúncio", value: est.busca, autocomplete: "off",
      oninput: function (e) { est.busca = e.target.value; atualizarEscolher(); },
    });
    c.appendChild(el("div", { class: "amep-corpo" }, [
      el("div", { "data-amep-avisos": "" }),
      el("label", { class: "amep-busca", "data-amep-bloco-busca": "" }, [el("span", { class: "amep-oculto", text: "Buscar anúncio" }), busca]),
      el("div", { class: "amep-tabela", "data-amep-tabela": "" }),
      el("p", { class: "amep-nota", "data-amep-nota": "" }),
      el("p", { class: "amep-oculto", role: "status", "aria-live": "polite", "data-amep-status": "" }),
    ]));
    c.appendChild(rodape(null, [
      botao("Voltar", null, function () { irPara("acao", '[data-amep-acao="enviar"]'); }),
      botao("Continuar", "primario", iniciar, { "data-amep-continuar": "" }),
    ]));
    atualizarEscolher();
  }

  /** Atualiza tabela, avisos e rodapé sem recriar os campos (não perde o foco de quem digita). */
  function atualizarEscolher() {
    if (!est || est.passo !== "escolher") return;
    var c = est.conteudo;
    var avisos = c.querySelector("[data-amep-avisos]");
    var tabela = c.querySelector("[data-amep-tabela]");
    var nota = c.querySelector("[data-amep-nota]");
    var status = c.querySelector("[data-amep-status]");
    var blocoBusca = c.querySelector("[data-amep-bloco-busca]");
    var info = c.querySelector("[data-amep-rodape-info]");
    var continuar = c.querySelector("[data-amep-continuar]");
    if (!avisos) return;

    avisos.textContent = "";
    if (!est.mlbs.length) avisos.appendChild(el("p", { class: "amep-vazio", text: "Nenhum anúncio para enviar. Selecione anúncios na lista." }));
    if (est.promocoesErro) avisos.appendChild(erroCaixa(est.promocoesErro));
    if (est.promocoes && !est.promocoes.length && !est.promocoesErro) {
      avisos.appendChild(el("p", { class: "amep-vazio", text: "Nenhuma promoção ativa ou agendada em que você define o preço. Crie uma campanha no Mercado Livre e volte aqui." }));
    }
    if (est.previaErro) avisos.appendChild(erroCaixa(est.previaErro));
    if (est.erroAcao) avisos.appendChild(erroCaixa(est.erroAcao));

    var temPromo = Boolean(promoEscolhida());
    blocoBusca.hidden = !temPromo;
    tabela.hidden = !temPromo;
    nota.hidden = !temPromo;

    var meta = metaEfetiva();
    var linhas = linhasPrevia();
    var vis = visiveis(linhas);
    var podem = vis.filter(function (l) { return l.podeIr; });
    var todos = podem.length > 0 && podem.every(function (l) { return l.marcado; });
    var carregandoTudo = est.previaCarregando && !est.previa;

    tabela.textContent = "";
    tabela.setAttribute("aria-busy", est.previaCarregando ? "true" : "false");
    if (temPromo) {
      var tbody = el("tbody");
      if (carregandoTudo || (!est.previa && !est.previaErro)) {
        tbody.appendChild(el("tr", null, [el("td", { colspan: "6", class: "amep-aviso-linha", text: "Lendo os anúncios da promoção…" })]));
      } else if (est.previa && !vis.length) {
        tbody.appendChild(el("tr", null, [el("td", { colspan: "6", class: "amep-aviso-linha", text: est.busca.trim() ? "Nenhum anúncio com essa busca." : "Nenhum anúncio pode entrar nesta promoção." })]));
      }
      vis.forEach(function (l) {
        var a = l.a;
        var pv = a.previa || {};
        tbody.appendChild(el("tr", { class: l.podeIr ? null : "amep-linha--fora", "data-amep-item": a.itemId }, [
          el("td", { class: "amep-check" }, [el("input", {
            type: "checkbox", checked: l.marcado, disabled: !l.podeIr, "aria-label": "Selecionar " + (a.titulo || a.itemId),
            onchange: function () { alternar(a); },
          })]),
          el("td", { class: "amep-esq" }, [anuncioCel(a.titulo, a.itemId, a.thumbnail, a.situacao === "participa" ? "já está, por " + reais(a.precoNaPromocao) : null)]),
          el("td", { class: "amep-num", text: reais(a.precoHoje) }),
          el("td", null, [selo(a.margemHojePct, meta)]),
          el("td", { class: "amep-divisa" }, [pv.ok
            ? el("strong", { class: "amep-num", text: reais(pv.preco) })
            : el("span", { class: "amep-motivo", title: pv.motivoTexto || null, text: MOTIVO_PREVIA[pv.motivo] || pv.motivoTexto || "Não entra" })]),
          el("td", null, [pv.ok ? selo(pv.margemPct, meta) : null]),
        ]));
      });
      tabela.appendChild(el("table", null, [
        el("thead", null, [el("tr", null, [
          el("th", { scope: "col", class: "amep-check" }, [el("input", {
            type: "checkbox", checked: todos, disabled: !podem.length, "aria-label": "Selecionar todos que entram",
            onchange: alternarTodos, "data-amep-todos": "",
          })]),
          el("th", { scope: "col", class: "amep-esq", text: "Anúncio" }),
          el("th", { scope: "col", text: "Preço hoje" }),
          el("th", { scope: "col", text: "Margem hoje" }),
          el("th", { scope: "col", class: "amep-divisa amep-forte", text: "Na promoção" }),
          el("th", { scope: "col", class: "amep-forte", text: "Margem" }),
        ])]),
        tbody,
      ]));
    }

    var fora = est.previa && est.previaPromoId === est.promoId ? Number(est.previa.foraDaPromocao) || 0 : 0;
    nota.textContent = "Prévia com a comissão e o frete de hoje. Ao continuar, o VenForce confere cada preço no Mercado Livre." +
      (fora > 0 ? " " + (fora === 1 ? "1 dos anúncios não pode" : fora + " dos anúncios não podem") + " entrar nesta promoção." : "");
    status.textContent = est.previaCarregando && est.previa ? "Recalculando a prévia…" : "";

    var sel = selecionados();
    info.textContent = "";
    info.appendChild(el("span", { class: "amep-num", text: String(sel.length) }));
    info.appendChild(document.createTextNode(sel.length === 1 ? " selecionado" : " selecionados"));
    continuar.disabled = !sel.length || est.meta === null || est.previaCarregando || est.ocupado;
    continuar.textContent = est.ocupado ? "Começando…" : "Continuar";
  }

  function iniciar() {
    var promo = promoEscolhida();
    var sel = selecionados();
    if (!promo || !sel.length || est.meta === null || est.ocupado) return;
    var meu = est;
    meu.ocupado = true;
    meu.erroAcao = null;
    atualizarEscolher();
    meu.ctx.api("/anuncios-meli/promocoes-envio/envios", {
      method: "POST",
      body: corpo({ promocao: { id: promo.id, tipo: promo.tipo }, metaPct: metaEfetiva(), itemIds: sel }),
    }).then(function (r) {
      if (est !== meu) return;
      meu.ocupado = false;
      var d = (r && r.data) || {};
      // Já há um rodando para este cliente (o modal foi fechado no meio): acompanha o que está lá.
      var envioId = ok(r) ? d.envioId : d.codigo === "ENVIO_EM_ANDAMENTO" && d.envioId ? d.envioId : null;
      if (!envioId) {
        meu.erroAcao = motivoDe(r, "Não foi possível começar.");
        atualizarEscolher();
        return;
      }
      acompanhar(envioId);
    });
  }

  // ─── Acompanhamento do job ────────────────────────────────────────────────

  function acompanhar(envioId) {
    est.envioId = envioId;
    est.job = null;
    est.jobErro = null;
    irPara("conferindo");
    ler();
  }

  function agendarLeitura() {
    if (!est) return;
    if (est.timer) clearTimeout(est.timer);
    est.timer = setTimeout(ler, INTERVALO_MS);
  }

  function ler() {
    if (!est || !est.envioId) return;
    var meu = est;
    var seq = ++meu.pollSeq;
    meu.ctx.api("/anuncios-meli/promocoes-envio/envios/" + encodeURIComponent(meu.envioId) + query()).then(function (r) {
      if (est !== meu || seq !== meu.pollSeq) return;
      if (!ok(r) || !r.data.envio) {
        meu.jobErro = r && r.status === 404
          ? "O envio não foi encontrado. Se o servidor reiniciou, comece de novo."
          : motivoDe(r, "Não foi possível acompanhar o envio.");
        render();
        return;
      }
      var job = r.data.envio;
      meu.job = job;
      meu.jobErro = job.status === "erro" ? job.erro || "O envio foi interrompido." : null;
      if (meu.passo === "conferindo") {
        if (job.fase === "envio") { meu.enviouAlgo = true; irPara("resultado"); }
        else if (job.status === "concluido") { irPara("confirmar"); return; }
        else render();
      } else if (meu.passo === "resultado") {
        render();
      }
      if (job.status === "processando") { agendarLeitura(); return; }
      if (meu.passo === "resultado" && job.fase === "envio" && !meu.rodadaAvisada) {
        meu.rodadaAvisada = true;
        var algumOk = (job.execucao && job.execucao.itens || []).some(function (x) { return x.status === "ok"; });
        if (algumOk && typeof meu.ctx.aoTerminar === "function") {
          meu.terminouAvisado = true;
          meu.ctx.aoTerminar();
        }
      }
    });
  }

  function prontos() {
    return ((est.job && est.job.itens) || []).filter(function (i) { return i.status === "pronto"; });
  }

  function voltarParaEscolher() {
    if (est.timer) clearTimeout(est.timer);
    est.envioId = null;
    est.job = null;
    est.jobErro = null;
    irPara("escolher", "#amep-promo");
    pedirPrevia(true);
  }

  // ─── Passo 2: conferindo ──────────────────────────────────────────────────

  function renderConferindo(c) {
    var job = est.job;
    var total = job ? job.progresso.total : 0;
    var feitos = job ? job.progresso.processados : 0;
    var corpoEl = el("div", { class: "amep-corpo amep-centro" });
    if (est.jobErro) {
      corpoEl.appendChild(erroCaixa(est.jobErro));
    } else {
      corpoEl.appendChild(el("div", { class: "amep-progresso" }, [
        el("p", { class: "amep-destaque", text: "Conferindo os preços no Mercado Livre" }),
        el("p", { role: "status", "data-amep-progresso": "", text: total ? feitos + " de " + total + " anúncios" : "Começando…" }),
        total ? barra(feitos, total, "Progresso da conferência") : null,
        el("p", { class: "amep-nota", text: "Para cada anúncio, a comissão e o frete são cotados no preço da promoção. Pode fechar: a conferência continua." }),
      ]));
    }
    c.appendChild(corpoEl);
    c.appendChild(rodape(null, [
      est.jobErro ? botao("Voltar", null, voltarParaEscolher) : null,
      botao("Fechar", null, function () { fechar(); }),
    ]));
  }

  function barra(feitos, total, rotulo) {
    var p = total ? Math.round((feitos / total) * 100) : 0;
    return el("div", { class: "amep-barra", role: "progressbar", "aria-label": rotulo, "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(p) }, [
      el("span", { style: "width:" + p + "%" }),
    ]);
  }

  // ─── Passo 3: confirmar ───────────────────────────────────────────────────

  function renderConfirmar(c) {
    var job = est.job;
    var lista = prontos();
    var fora = (job.itens || []).filter(function (i) { return i.status === "fora"; });
    var corpoEl = el("div", { class: "amep-corpo" });
    corpoEl.appendChild(el("p", {
      class: "amep-intro",
      text: "O preço muda para o comprador assim que cada um entrar" +
        (job.promocao && job.promocao.fim ? ". Volta ao normal quando a promoção acabar, em " + dataCurta(job.promocao.fim) : "") + ".",
    }));
    if (lista.length) {
      var tbody = el("tbody");
      lista.forEach(function (i) {
        tbody.appendChild(el("tr", { "data-amep-item": i.itemId }, [
          el("td", { class: "amep-esq" }, [anuncioCel(i.titulo, i.itemId, i.thumbnail, i.situacao === "participa" ? "já está na promoção" : null)]),
          el("td", { class: "amep-num amep-antes-depois" }, [
            el("span", { class: "amep-antes", text: reais(i.precoHoje) }),
            el("span", { class: "amep-seta", "aria-label": "para", text: "→" }),
            el("strong", { text: reais(i.preco) }),
          ]),
          el("td", { class: "amep-antes-depois" }, [
            selo(i.margemHojePct, job.metaPct),
            el("span", { class: "amep-seta", "aria-label": "para", text: "→" }),
            selo(i.margemPct, job.metaPct),
          ]),
        ]));
      });
      corpoEl.appendChild(el("div", { class: "amep-tabela" }, [el("table", null, [
        el("thead", null, [el("tr", null, [
          el("th", { scope: "col", class: "amep-esq", text: "Anúncio" }),
          el("th", { scope: "col", text: "Preço" }),
          el("th", { scope: "col", text: "Margem" }),
        ])]),
        tbody,
      ])]));
    } else {
      corpoEl.appendChild(el("p", { class: "amep-vazio", text: "Com os preços conferidos no Mercado Livre, nenhum anúncio fecha a margem de " + pct(job.metaPct) + " nesta promoção." }));
    }
    if (fora.length) {
      corpoEl.appendChild(el("details", { class: "amep-fora" }, [
        el("summary", { text: fora.length === 1 ? "1 ficou de fora" : fora.length + " ficaram de fora" }),
        el("ul", null, fora.map(function (i) {
          return el("li", { "data-amep-fora": i.itemId }, [el("strong", { text: i.titulo || i.itemId }), ": " + (i.motivoTexto || "não entra")]);
        })),
      ]));
    }
    if (est.erroAcao) corpoEl.appendChild(erroCaixa(est.erroAcao));
    c.appendChild(corpoEl);
    c.appendChild(rodape(null, [
      botao("Voltar", null, voltarParaEscolher, { disabled: est.ocupado }),
      botao(est.ocupado ? "Enviando…" : "Enviar", "primario", function () {
        enviar(lista.map(function (i) { return i.itemId; }));
      }, { disabled: !lista.length || est.ocupado, "data-amep-enviar": "" }),
    ]));
  }

  /** ESCRITA REAL: só daqui (botão "Enviar" do passo Confirmar ou "Tentar de novo as falhas"). */
  function enviar(itemIds) {
    if (!itemIds.length || est.ocupado) return;
    var meu = est;
    meu.ocupado = true;
    meu.erroAcao = null;
    render();
    meu.ctx.api("/anuncios-meli/promocoes-envio/envios/" + encodeURIComponent(meu.envioId) + "/enviar", {
      method: "POST",
      body: corpo({ itemIds: itemIds }),
    }).then(function (r) {
      if (est !== meu) return;
      meu.ocupado = false;
      if (!ok(r)) {
        meu.erroAcao = motivoDe(r, meu.passo === "resultado" ? "Não foi possível tentar de novo." : "Não foi possível começar o envio.");
        render();
        return;
      }
      meu.enviouAlgo = true;
      meu.rodadaAvisada = false;
      meu.terminouAvisado = false;
      if (meu.job) meu.job = Object.assign({}, meu.job, { fase: "envio", status: "processando", execucao: {
        total: itemIds.length, processados: 0,
        itens: itemIds.map(function (id) { return { itemId: id, status: "pendente", codigo: null, motivo: null, precoConfirmado: null }; }),
      } });
      irPara("resultado");
      ler();
    });
  }

  // ─── Passo 4: resultado ───────────────────────────────────────────────────

  function renderResultado(c) {
    var job = est.job;
    var processando = !job || job.status === "processando";
    var itens = (job && job.execucao && job.execucao.itens) || [];
    var porId = {};
    ((job && job.itens) || []).forEach(function (i) { porId[i.itemId] = i; });
    var feitos = itens.filter(function (x) { return x.status !== "pendente"; }).length;
    var falhas = !processando ? itens.filter(function (x) { return x.status === "falha"; }).map(function (x) { return x.itemId; }) : [];

    var corpoEl = el("div", { class: "amep-corpo" });
    if (est.jobErro) corpoEl.appendChild(erroCaixa(est.jobErro));
    if (processando) {
      corpoEl.appendChild(el("div", { class: "amep-progresso" }, [
        el("p", { role: "status", "data-amep-progresso": "", text: "Enviando, um anúncio por vez: " + feitos + " de " + itens.length }),
        barra(feitos, itens.length, "Progresso do envio"),
      ]));
    }
    corpoEl.appendChild(el("ul", { class: "amep-resultado" }, itens.map(function (x) {
      var it = porId[x.itemId];
      return el("li", { class: "amep-res amep-res--" + x.status, "data-amep-res": x.itemId }, [
        el("i", { "aria-hidden": "true" }),
        el("div", null, [
          el("span", { class: "amep-titulo", text: (it && it.titulo) || x.itemId }),
          x.status === "falha" ? el("small", { class: "amep-falha", text: x.motivo || "Não foi possível enviar." }) : null,
        ]),
        el("span", { class: "amep-num", text: x.status === "ok" ? reais(x.precoConfirmado != null ? x.precoConfirmado : it && it.preco) : x.status === "pendente" ? "na fila" : "" }),
        el("span", { class: "amep-oculto", text: x.status === "ok" ? "entrou" : x.status === "falha" ? "não entrou" : "na fila" }),
      ]);
    })));
    if (est.erroAcao) corpoEl.appendChild(erroCaixa(est.erroAcao));
    c.appendChild(corpoEl);
    c.appendChild(rodape(
      processando ? "Pode fechar: o envio continua." : "A lista de anúncios é atualizada com os preços novos.",
      [
        falhas.length ? botao(est.ocupado ? "Enviando…" : "Tentar de novo as falhas (" + falhas.length + ")", null, function () { enviar(falhas); }, { disabled: est.ocupado, "data-amep-retry": "" }) : null,
        botao("Fechar", "primario", function () { fechar(); }),
      ]
    ));
  }

  window.AMEnvioPromocao = { abrir: abrir, fechar: fechar };
})();
