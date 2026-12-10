/* SEO em lote — lista de Anúncios ML.
 *
 * Cópia do fluxo do "SEO em lote" do Lucratto 360 (SeoLote.tsx + Confirmacao.tsx),
 * adaptada à API do VenForce, que gera por anúncio e na hora (sem fila no servidor):
 *
 *   1. Seleção: anúncios selecionados na lista (ctx.mlbs) ou, sem seleção, os ativos
 *      da página, do menor score para o maior, até MAX_LOTE_SEO. Começa marcando quem
 *      está abaixo de 80.
 *   2. Geração: POST /anuncios-meli/:id/seo/titulos (até 6 títulos com score) e, se
 *      pedido, POST /anuncios-meli/:id/seo/descricao — POUCOS EM PARALELO, com o
 *      status de cada linha (Na fila / Gerando… / Pronto / Falhou). Nada muda no ML.
 *   3. Revisão: o operador escolhe o título de cada anúncio (ou mantém o atual) e
 *      decide se a descrição vai junto.
 *   4. Confirmação: antes → depois; só o "Confirmar no Mercado Livre" escreve, UM
 *      anúncio por vez, pelo PATCH /anuncios-meli/:id/conteudo (o mesmo do detalhe).
 *      No fim, se algo foi escrito, ctx.aoTerminar() relê a lista.
 *
 * As rotas de SEO são só de administrador (403 sem `codigo`): o lote para e avisa.
 * Catálogo/família: o título é do Mercado Livre — sem descrição, o anúncio é pulado.
 *
 * Global: window.AMSeoLote.abrir(ctx). CSS: css/pages/anuncios-meli-seo-lote.css.
 */
(function () {
  "use strict";

  var MAX_LOTE_SEO = 50;
  var PARALELO = 2;
  var LIMITE_MEDIO = 60;
  var LIMITE_MUITO_BOM = 80;

  var ROTULO = {
    fila: "Na fila", gerando: "Gerando…", ok: "Pronto", alerta: "Pronto, com alertas",
    falhou: "Falhou", pulado: "Pulado", parado: "Não gerado",
  };
  var MSG_ADMIN = "A geração de SEO com IA é restrita a administradores. Peça a um administrador para rodar o lote.";
  var MSG_TRAVADO = "Título definido pelo Mercado Livre (catálogo ou família): não dá para trocar.";

  var S = null; // estado do assistente aberto (um por vez)

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function plural(n, um, varios) { return n + " " + (n === 1 ? um : varios); }
  function num(v) { var n = Number(v); return v == null || v === "" || !isFinite(n) ? null : n; }
  function travado(a) { return !!(a && (a.catalog_listing === true || a.family_name)); }

  // ---------------------------------------------------------------------------
  // Montagem das linhas
  // ---------------------------------------------------------------------------
  function linhaDe(a, mlb) {
    a = a || {};
    return {
      mlb: mlb, titulo: a.titulo || mlb, sku: a.sku || "", score: num(a.score_venforce),
      travado: travado(a), marcado: false,
      estado: null, erro: "", notas: [], sugestoes: [], limite: 60, escolha: -1,
      descricao: null, aplicar: false, aplicarDescricao: false, verDescricao: false, resultado: null,
    };
  }

  function montarLinhas(ctx) {
    var anuncios = Array.isArray(ctx.anuncios) ? ctx.anuncios : [];
    var porMlb = {};
    anuncios.forEach(function (a) { if (a && a.item_id) porMlb[a.item_id] = a; });
    var cortados = 0;
    var linhas;
    var origem;
    if (Array.isArray(ctx.mlbs) && ctx.mlbs.length) {
      var vistos = {};
      var mlbs = ctx.mlbs.filter(function (m) { if (!m || vistos[m]) return false; vistos[m] = true; return true; });
      cortados = Math.max(0, mlbs.length - MAX_LOTE_SEO);
      linhas = mlbs.slice(0, MAX_LOTE_SEO).map(function (m) { return linhaDe(porMlb[m], m); });
      linhas.forEach(function (l) { l.marcado = true; }); // o operador já escolheu
      origem = "selecao";
    } else {
      // Pior score primeiro: é onde a otimização mais ajuda; sem score vai depois.
      var ativos = anuncios.filter(function (a) { return a && a.item_id && a.status === "active"; })
        .map(function (a) { return linhaDe(a, a.item_id); })
        .sort(function (x, y) { return (x.score == null ? 101 : x.score) - (y.score == null ? 101 : y.score); });
      cortados = Math.max(0, ativos.length - MAX_LOTE_SEO);
      linhas = ativos.slice(0, MAX_LOTE_SEO);
      linhas.forEach(function (l) { l.marcado = (l.score == null ? 0 : l.score) < LIMITE_MUITO_BOM; });
      origem = "pagina";
    }
    return { linhas: linhas, cortados: cortados, origem: origem };
  }

  // ---------------------------------------------------------------------------
  // Abrir / fechar (foco preso, Esc, devolve o foco)
  // ---------------------------------------------------------------------------
  function abrir(ctx) {
    if (!ctx || typeof ctx.api !== "function") throw new Error("AMSeoLote.abrir: ctx.api é obrigatório.");
    if (S) fechar(true);
    var m = montarLinhas(ctx);
    S = {
      ctx: ctx, fase: "selecao", linhas: m.linhas, cortados: m.cortados, origem: m.origem,
      incluirDescricao: false, gerando: false, parar: false, bloqueadoAdmin: false,
      enviando: false, progresso: null, resumoEnvio: null, alvos: [], escreveu: false,
      origemFoco: document.activeElement, raiz: null, vivo: true,
    };
    var raiz = document.createElement("div");
    raiz.className = "amsl-overlay";
    raiz.innerHTML = '<div class="amsl-modal" role="dialog" aria-modal="true" aria-labelledby="amsl-titulo" tabindex="-1"></div>';
    document.body.appendChild(raiz);
    S.raiz = raiz;
    raiz.addEventListener("click", onClique);
    raiz.addEventListener("change", onMudanca);
    raiz.addEventListener("keydown", onTecla);
    render();
    var primeiro = raiz.querySelector("[data-amsl-primeiro]") || raiz.querySelector(".amsl-modal");
    primeiro.focus();
  }

  function fechar(forcar) {
    if (!S) return;
    if (S.enviando && !forcar) return; // o resultado do envio tem de aparecer aqui
    var st = S;
    st.vivo = false;
    st.parar = true;
    S = null;
    if (st.raiz && st.raiz.parentNode) st.raiz.parentNode.removeChild(st.raiz);
    if (st.origemFoco && typeof st.origemFoco.focus === "function" && document.contains(st.origemFoco)) {
      try { st.origemFoco.focus(); } catch (e) { /* elemento sumiu */ }
    }
  }

  function focaveis() {
    return Array.prototype.filter.call(
      S.raiz.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'),
      function (el) { return !el.disabled && el.offsetParent !== null; });
  }

  function onTecla(e) {
    if (!S) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); fechar(); return; }
    if (e.key !== "Tab") return;
    var lista = focaveis();
    if (!lista.length) { e.preventDefault(); return; }
    var primeiro = lista[0], ultimo = lista[lista.length - 1];
    if (e.shiftKey && (document.activeElement === primeiro || !S.raiz.contains(document.activeElement))) {
      e.preventDefault(); ultimo.focus();
    } else if (!e.shiftKey && document.activeElement === ultimo) {
      e.preventDefault(); primeiro.focus();
    }
  }

  // ---------------------------------------------------------------------------
  // Render (reconstrói o conteúdo e devolve o foco ao mesmo controle)
  // ---------------------------------------------------------------------------
  function render() {
    if (!S) return;
    var modal = S.raiz.querySelector(".amsl-modal");
    var ativo = document.activeElement;
    var chave = ativo && modal.contains(ativo) ? ativo.getAttribute("data-k") : null;
    var rolagem = modal.querySelector(".amsl-rolagem");
    var topo = rolagem ? rolagem.scrollTop : 0;
    modal.innerHTML = S.fase === "confirmar" ? htmlConfirmacao() : htmlPrincipal();
    var novaRolagem = modal.querySelector(".amsl-rolagem");
    if (novaRolagem) novaRolagem.scrollTop = topo;
    if (chave) {
      var alvo = modal.querySelector('[data-k="' + chave + '"]');
      if (alvo && !alvo.disabled) alvo.focus();
      else modal.focus();
    } else if (ativo && ativo !== document.body && !document.contains(ativo)) {
      modal.focus();
    }
  }

  function selo(l) {
    if (l.score == null) return '<span class="amsl-score is-vazio">–</span>';
    var cls = l.score < LIMITE_MEDIO ? "is-baixo" : l.score < LIMITE_MUITO_BOM ? "is-medio" : "is-bom";
    var txt = l.score < LIMITE_MEDIO ? "baixo" : l.score < LIMITE_MUITO_BOM ? "médio" : "muito bom";
    return '<span class="amsl-score ' + cls + '" title="Score ' + txt + '">' + esc(l.score) +
      '<span class="amsl-oculto"> (' + txt + ")</span></span>";
  }

  function celulaAnuncio(l) {
    return '<th scope="row" class="amsl-anuncio"><span class="amsl-anuncio__titulo">' + esc(l.titulo) + "</span>" +
      "<small>" + esc(l.mlb) + (l.sku ? " · SKU " + esc(l.sku) : "") + "</small></th>";
  }

  function marcadosSelecao() {
    return S.linhas.filter(function (l) { return l.marcado && (!l.travado || S.incluirDescricao); });
  }

  function htmlCabecalho(sub) {
    return '<header class="amsl-cabecalho"><div><h2 id="amsl-titulo">SEO em lote</h2><p>' + sub + "</p></div>" +
      '<button type="button" class="vf-btn vf-btn--ghost vf-btn--sm" data-acao="fechar" data-k="fechar"' +
      (S.enviando ? " disabled" : "") + ">Fechar</button></header>";
  }

  function htmlPrincipal() {
    var sub = S.origem === "selecao"
      ? "Anúncios selecionados na lista (até " + MAX_LOTE_SEO + ")"
      : "Anúncios ativos da página atual, do menor score para o maior (até " + MAX_LOTE_SEO + ")";
    var h = htmlCabecalho(sub);
    if (!S.linhas.length) {
      return h + '<p class="amsl-vazio">Nenhum anúncio ativo nesta página.</p>';
    }
    if (S.cortados) {
      h += '<p class="amsl-nota amsl-nota--aviso">' + plural(S.cortados, "anúncio ficou", "anúncios ficaram") +
        " de fora: o lote vai até " + MAX_LOTE_SEO + ".</p>";
    }
    h += S.fase === "selecao" ? htmlAcoesSelecao() : htmlAcoesResultados();
    if (S.bloqueadoAdmin) h += '<p class="amsl-erro" role="alert">' + esc(MSG_ADMIN) + "</p>";
    h += '<div class="amsl-rolagem"><table class="amsl-tabela"><caption class="amsl-oculto">Anúncios do lote</caption><thead><tr>' +
      '<th scope="col" class="amsl-col-marca"><span class="amsl-oculto">' + (S.fase === "selecao" ? "Incluir" : "Aplicar") + "</span></th>" +
      '<th scope="col">Anúncio</th><th scope="col" class="amsl-col-score">Score</th><th scope="col">Situação</th></tr></thead><tbody>' +
      (S.fase === "selecao" ? S.linhas.map(linhaSelecao) : linhasDoLote().map(linhaResultado)).join("") +
      "</tbody></table></div>";
    return h;
  }

  function htmlAcoesSelecao() {
    var n = marcadosSelecao().length;
    // As contagens são do que de fato entra no lote (catálogo sem descrição não entra).
    var elegiveis = S.linhas.filter(function (l) { return !l.travado || S.incluirDescricao; });
    var baixo = elegiveis.filter(function (l) { return l.score != null && l.score < LIMITE_MEDIO; }).length;
    var abaixo = elegiveis.filter(function (l) { return (l.score == null ? 0 : l.score) < LIMITE_MUITO_BOM; }).length;
    return '<div class="amsl-acoes">' +
      '<button type="button" class="vf-btn vf-btn--primary" data-acao="gerar" data-k="gerar" data-amsl-primeiro' + (n ? "" : " disabled") + ">" +
        "Gerar SEO de " + plural(n, "anúncio", "anúncios") + "</button>" +
      '<button type="button" class="vf-btn vf-btn--secondary vf-btn--sm" data-acao="faixa" data-faixa="baixo" data-k="f-baixo">Só score baixo (' + baixo + ")</button>" +
      '<button type="button" class="vf-btn vf-btn--secondary vf-btn--sm" data-acao="faixa" data-faixa="abaixo" data-k="f-abaixo">Abaixo de ' + LIMITE_MUITO_BOM + " (" + abaixo + ")</button>" +
      '<button type="button" class="vf-btn vf-btn--secondary vf-btn--sm" data-acao="faixa" data-faixa="todos" data-k="f-todos">Todos (' + elegiveis.length + ")</button>" +
      '<button type="button" class="vf-btn vf-btn--secondary vf-btn--sm" data-acao="faixa" data-faixa="nenhum" data-k="f-nenhum"' + (n ? "" : " disabled") + ">Nenhum</button>" +
      '<label class="amsl-opcao"><input type="checkbox" data-campo="incluir-descricao" data-k="incluir-descricao"' + (S.incluirDescricao ? " checked" : "") + "> Gerar também a descrição</label>" +
      '<span class="amsl-nota">Gerar não altera nada no Mercado Livre. Cada anúncio leva alguns segundos.</span>' +
      "</div>";
  }

  function linhaSelecao(l, i) {
    var bloqueado = l.travado && !S.incluirDescricao;
    var situacao = l.travado
      ? '<span class="amsl-situacao is-aviso">' + (bloqueado ? "Catálogo: título não editável. Marque “Gerar também a descrição” para incluir." : "Catálogo: só a descrição será gerada.") + "</span>"
      : "";
    return "<tr" + (bloqueado ? ' class="is-inativa"' : "") + '><td class="amsl-col-marca"><input type="checkbox" data-campo="marcar" data-i="' + i + '" data-k="m-' + i + '"' +
      (l.marcado && !bloqueado ? " checked" : "") + (bloqueado ? " disabled" : "") +
      ' aria-label="Incluir ' + esc(l.titulo) + '"></td>' + celulaAnuncio(l) + '<td class="amsl-col-score">' + selo(l) + "</td><td>" + situacao + "</td></tr>";
  }

  function linhasDoLote() { return S.linhas.filter(function (l) { return l.estado !== null; }); }

  function contagem() {
    var lote = linhasDoLote();
    var prontos = lote.filter(function (l) { return l.estado === "ok" || l.estado === "alerta"; }).length;
    var pendentes = lote.filter(function (l) { return l.estado === "fila" || l.estado === "gerando"; }).length;
    return { total: lote.length, prontos: prontos, pendentes: pendentes };
  }

  function tituloNovo(l) {
    var s = l.escolha >= 0 ? l.sugestoes[l.escolha] : null;
    return s && s.titulo !== l.titulo ? s.titulo : null;
  }
  function descricaoNova(l) {
    return l.aplicarDescricao && l.descricao && l.descricao.estado === "ok" ? l.descricao.texto : null;
  }
  function temMudanca(l) { return !!(tituloNovo(l) || descricaoNova(l)); }
  function paraAplicar() {
    return linhasDoLote().filter(function (l) {
      return (l.estado === "ok" || l.estado === "alerta") && l.aplicar && temMudanca(l) && !(l.resultado && l.resultado.ok);
    });
  }

  function htmlAcoesResultados() {
    var c = contagem();
    var n = paraAplicar().length;
    var h = '<div class="amsl-acoes">' +
      '<p class="amsl-progresso" role="status">' + (c.pendentes ? "Gerando" : "Lote concluído") + ": " +
        c.prontos + " de " + c.total + " " + (c.total === 1 ? "pronto" : "prontos") + "</p>";
    if (c.pendentes) {
      h += '<button type="button" class="vf-btn vf-btn--secondary" data-acao="parar" data-k="parar"' + (S.parar ? " disabled" : "") + ">" +
        (S.parar ? "Parando…" : "Parar") + "</button>";
    }
    h += '<button type="button" class="vf-btn vf-btn--primary" data-acao="revisar" data-k="revisar" data-amsl-primeiro' + (n && !S.enviando ? "" : " disabled") + ">" +
        "Aplicar no Mercado Livre (" + n + ")</button>" +
      '<button type="button" class="vf-btn vf-btn--ghost" data-acao="voltar" data-k="voltar"' + (S.gerando ? " disabled" : "") + ">Voltar à seleção</button>";
    if (S.resumoEnvio) {
      h += '<p class="amsl-nota ' + (S.resumoEnvio.erro ? "amsl-nota--erro" : "amsl-nota--ok") + '" role="status">' + esc(S.resumoEnvio.texto) + "</p>";
    }
    return h + "</div>";
  }

  function htmlSugestoes(l, i) {
    if (!l.sugestoes.length) return "";
    var nome = "amsl-t-" + i;
    var bloqueado = !!(l.resultado && l.resultado.ok);
    var itens = l.sugestoes.map(function (s, j) {
      return '<li><label><input type="radio" name="' + nome + '" data-campo="titulo" data-i="' + i + '" data-j="' + j + '" data-k="t-' + i + "-" + j + '"' +
        (l.escolha === j ? " checked" : "") + (bloqueado ? " disabled" : "") + ">" +
        '<span class="amsl-sug__score" title="Score calculado pelos dados do anúncio">' + esc(s.score) + "</span>" +
        '<span class="amsl-sug__texto">' + esc(s.titulo) + "</span>" +
        '<span class="amsl-sug__chars">' + esc(s.chars != null ? s.chars : s.titulo.length) + "/" + esc(l.limite) + "</span></label></li>";
    }).join("");
    itens += '<li><label><input type="radio" name="' + nome + '" data-campo="titulo" data-i="' + i + '" data-j="-1" data-k="t-' + i + '-x"' +
      (l.escolha === -1 ? " checked" : "") + (bloqueado ? " disabled" : "") + '><span class="amsl-sug__texto">Manter o título atual</span></label></li>';
    return '<fieldset class="amsl-sug"><legend>Título</legend><ul>' + itens + "</ul></fieldset>";
  }

  function htmlDescricao(l, i) {
    var d = l.descricao;
    if (!d) return "";
    if (d.estado === "erro") return '<p class="amsl-situacao is-erro">Descrição: ' + esc(d.motivo) + "</p>";
    var bloqueado = !!(l.resultado && l.resultado.ok);
    var h = '<div class="amsl-desc">';
    if (d.estado === "ok") {
      h += '<label class="amsl-opcao"><input type="checkbox" data-campo="aplicar-descricao" data-i="' + i + '" data-k="d-' + i + '"' +
        (l.aplicarDescricao ? " checked" : "") + (bloqueado ? " disabled" : "") + "> Trocar a descrição (" + esc(d.chars) + " caracteres)</label>";
    } else {
      h += '<p class="amsl-situacao is-aviso">Descrição com alertas: ' + esc(d.motivo) + " Revise no detalhe do anúncio; ela não vai no lote.</p>";
    }
    h += ' <button type="button" class="vf-btn vf-btn--ghost vf-btn--sm" data-acao="ver-descricao" data-i="' + i + '" data-k="vd-' + i + '" aria-expanded="' + (l.verDescricao ? "true" : "false") + '">' +
      (l.verDescricao ? "Ocultar descrição" : "Ver descrição") + "</button>";
    if (l.verDescricao) h += '<pre class="amsl-texto" tabindex="0">' + esc(d.texto) + "</pre>";
    return h + "</div>";
  }

  function linhaResultado(l) {
    var i = S.linhas.indexOf(l);
    var estadoCls = { fila: "is-espera", gerando: "is-espera", ok: "is-ok", alerta: "is-aviso", falhou: "is-erro", pulado: "is-neutro", parado: "is-neutro" }[l.estado];
    var pronto = l.estado === "ok" || l.estado === "alerta";
    var feito = l.resultado;
    var marca = pronto && temMudanca(l) && !(feito && feito.ok)
      ? '<input type="checkbox" data-campo="aplicar" data-i="' + i + '" data-k="a-' + i + '"' + (l.aplicar ? " checked" : "") +
        (S.enviando ? " disabled" : "") + ' aria-label="Aplicar ' + esc(l.titulo) + '">'
      : "";
    var texto = ROTULO[l.estado] + (l.estado === "falhou" && l.erro ? ": " + l.erro : l.estado === "pulado" && l.erro ? ": " + l.erro : "");
    var situacao = '<div class="amsl-situacao ' + estadoCls + '">' +
      (l.estado === "gerando" ? '<span class="amsl-giro" aria-hidden="true"></span>' : "") + "<span>" + esc(texto) + "</span></div>";
    l.notas.forEach(function (n) { situacao += '<p class="amsl-situacao is-aviso">' + esc(n) + "</p>"; });
    if (pronto) situacao += htmlSugestoes(l, i) + htmlDescricao(l, i);
    if (pronto && !temMudanca(l) && !feito) situacao += '<p class="amsl-nota">Nada a trocar neste anúncio.</p>';
    if (feito) situacao += '<div class="amsl-situacao ' + (feito.ok ? "is-ok" : feito.andando ? "is-espera" : "is-erro") + '" role="status">' + esc(feito.texto) + "</div>";
    return '<tr data-amsl-mlb="' + esc(l.mlb) + '" data-estado="' + esc(l.estado) + '"><td class="amsl-col-marca">' + marca + "</td>" + celulaAnuncio(l) +
      '<td class="amsl-col-score">' + selo(l) + "</td><td>" + situacao + "</td></tr>";
  }

  function htmlConfirmacao() {
    var alvos = S.alvos;
    var h = '<div class="amsl-confirmacao"><h2 id="amsl-titulo">Aplicar SEO em ' + plural(alvos.length, "anúncio", "anúncios") + "</h2>" +
      '<div class="amsl-rolagem"><table class="amsl-tabela amsl-tabela--confirma"><thead><tr><th scope="col">Anúncio</th><th scope="col">Antes</th><th scope="col">Depois</th></tr></thead><tbody>' +
      alvos.map(function (l) {
        var t = tituloNovo(l);
        var d = descricaoNova(l);
        var depois = (t ? esc(t) : '<span class="amsl-nota">Título sem mudança</span>') +
          (d ? '<small class="amsl-confirma-desc">+ descrição nova (' + esc(l.descricao.chars) + " caracteres)</small>" : "");
        return '<tr><th scope="row">' + esc(l.mlb) + "</th><td>" + esc(l.titulo) + "</td><td>" + depois + "</td></tr>";
      }).join("") + "</tbody></table></div>" +
      '<p class="amsl-nota amsl-nota--aviso">O título (e a descrição, quando marcada) de cada anúncio será trocado pelo texto escolhido. ' +
      "Cada anúncio e cada campo são enviados separadamente: o Mercado Livre pode recusar alguns (por exemplo, o título de um anúncio com vendas), e os outros continuam valendo.</p>" +
      '<p class="amsl-nota">A alteração é feita no anúncio do Mercado Livre.</p>';
    if (S.progresso) {
      var p = S.progresso;
      h += '<div class="amsl-andamento" role="status"><p><span class="amsl-giro" aria-hidden="true"></span>Enviando ' +
        Math.min(p.feitos + 1, p.total) + " de " + p.total + ": " + esc(p.texto) + "</p>" +
        '<div class="amsl-barra" role="progressbar" aria-label="Andamento do envio" aria-valuemin="0" aria-valuemax="' + p.total + '" aria-valuenow="' + p.feitos + '">' +
        '<span style="width:' + (p.total ? Math.round(p.feitos / p.total * 100) : 0) + '%"></span></div></div>';
    }
    h += '<div class="amsl-acoes amsl-acoes--fim">' +
      '<button type="button" class="vf-btn vf-btn--secondary" data-acao="cancelar-envio" data-k="cancelar-envio"' + (S.enviando ? " disabled" : "") + ">Cancelar</button>" +
      '<button type="button" class="vf-btn vf-btn--primary" data-acao="confirmar" data-k="confirmar" data-amsl-primeiro' + (S.enviando ? " disabled aria-busy=\"true\"" : "") + ">" +
        (S.enviando ? "Enviando ao Mercado Livre…" : "Confirmar no Mercado Livre") + "</button></div></div>";
    return h;
  }

  // ---------------------------------------------------------------------------
  // Eventos
  // ---------------------------------------------------------------------------
  function onClique(e) {
    if (!S) return;
    if (e.target === S.raiz) { fechar(); return; } // clique fora do modal
    var b = e.target.closest ? e.target.closest("[data-acao]") : null;
    if (!b || b.disabled) return;
    var acao = b.getAttribute("data-acao");
    var i = Number(b.getAttribute("data-i"));
    if (acao === "fechar") fechar();
    else if (acao === "faixa") marcarFaixa(b.getAttribute("data-faixa"));
    else if (acao === "gerar") iniciarGeracao();
    else if (acao === "parar") { S.parar = true; render(); }
    else if (acao === "voltar") voltarSelecao();
    else if (acao === "ver-descricao") { S.linhas[i].verDescricao = !S.linhas[i].verDescricao; render(); }
    else if (acao === "revisar") { S.alvos = paraAplicar(); if (S.alvos.length) { S.fase = "confirmar"; S.resumoEnvio = null; render(); focarPrimeiro(); } }
    else if (acao === "cancelar-envio") { S.fase = "resultados"; render(); focarPrimeiro(); }
    else if (acao === "confirmar") enviar();
  }

  function focarPrimeiro() {
    var alvo = S && S.raiz.querySelector("[data-amsl-primeiro]:not([disabled])");
    if (alvo) alvo.focus();
  }

  function onMudanca(e) {
    if (!S) return;
    var t = e.target;
    var campo = t.getAttribute("data-campo");
    var l = S.linhas[Number(t.getAttribute("data-i"))];
    if (campo === "incluir-descricao") S.incluirDescricao = t.checked;
    else if (campo === "marcar" && l) l.marcado = t.checked;
    else if (campo === "aplicar" && l) l.aplicar = t.checked;
    else if (campo === "aplicar-descricao" && l) l.aplicarDescricao = t.checked;
    else if (campo === "titulo" && l) l.escolha = Number(t.getAttribute("data-j"));
    else return;
    render();
  }

  function marcarFaixa(f) {
    S.linhas.forEach(function (l) {
      var sc = l.score == null ? 0 : l.score;
      l.marcado = f === "todos" ? true : f === "nenhum" ? false
        : f === "baixo" ? (l.score != null && l.score < LIMITE_MEDIO) : sc < LIMITE_MUITO_BOM;
    });
    render();
  }

  function voltarSelecao() {
    S.fase = "selecao";
    S.bloqueadoAdmin = false;
    S.resumoEnvio = null;
    S.linhas.forEach(function (l) {
      l.estado = null; l.erro = ""; l.notas = []; l.sugestoes = []; l.escolha = -1; l.descricao = null;
      l.aplicar = false; l.aplicarDescricao = false; l.verDescricao = false; l.resultado = null;
    });
    render();
    focarPrimeiro();
  }

  // ---------------------------------------------------------------------------
  // Geração (poucos em paralelo; nada é escrito no ML)
  // ---------------------------------------------------------------------------
  function corpoBase() {
    var c = { clienteSlug: S.ctx.clienteSlug };
    if (S.ctx.contaMlId) c.clienteContaId = S.ctx.contaMlId;
    return c;
  }

  function chamar(path, opts) {
    return Promise.resolve().then(function () { return S.ctx.api(path, opts); }).then(function (r) {
      return r && typeof r === "object" ? r : { status: 0, data: { ok: false, motivo: "Sem resposta do servidor." } };
    }, function () {
      return { status: 0, data: { ok: false, motivo: "Falha de rede. Tente de novo." } };
    });
  }

  function negadoAdmin(r) { return r.status === 403 && !(r.data && r.data.codigo); }

  function iniciarGeracao() {
    var alvo = marcadosSelecao();
    if (!alvo.length || S.gerando) return;
    S.fase = "resultados";
    S.parar = false;
    S.bloqueadoAdmin = false;
    alvo.forEach(function (l) { l.estado = "fila"; });
    S.gerando = true;
    render();
    focarPrimeiro();
    var st = S;
    var workers = [];
    for (var k = 0; k < PARALELO; k++) workers.push(trabalhar(st));
    Promise.all(workers).then(function () {
      if (!st.vivo) return;
      st.gerando = false;
      st.linhas.forEach(function (l) { if (l.estado === "fila") l.estado = "parado"; });
      var c = contagem();
      render();
      if (!st.bloqueadoAdmin) st.ctx.toast && st.ctx.toast("SEO gerado: " + c.prontos + " de " + c.total + " " + (c.total === 1 ? "pronto" : "prontos") + ". Revise e aplique.", c.prontos ? "is-info" : "is-warning");
    });
  }

  function trabalhar(st) {
    function proximo() {
      if (!st.vivo || st.parar) return Promise.resolve();
      var l = null;
      for (var i = 0; i < st.linhas.length; i++) { if (st.linhas[i].estado === "fila") { l = st.linhas[i]; break; } }
      if (!l) return Promise.resolve();
      l.estado = "gerando";
      if (S === st) render();
      return gerarLinha(st, l).then(function () { if (S === st) render(); return proximo(); });
    }
    return proximo();
  }

  function gerarLinha(st, l) {
    var base = "/anuncios-meli/" + encodeURIComponent(l.mlb) + "/seo/";
    var erros = [];
    var passoTitulo = l.travado ? Promise.resolve() : chamar(base + "titulos", { method: "POST", body: corpoBase() }).then(function (r) {
      if (negadoAdmin(r)) throw { admin: true };
      var d = r.data || {};
      if (d.ok && Array.isArray(d.sugestoes) && d.sugestoes.length) {
        l.sugestoes = d.sugestoes.filter(function (s) { return s && typeof s.titulo === "string" && s.titulo.trim(); })
          .sort(function (a, b) { return (Number(b.score) || 0) - (Number(a.score) || 0); });
        l.limite = d.limite || 60;
        l.escolha = l.sugestoes.length ? 0 : -1;
        if (d.aviso) l.notas.push(String(d.aviso));
      } else if (d.codigo === "TITULO_NAO_EDITAVEL") {
        l.travado = true;
      } else {
        erros.push(d.motivo || "Não foi possível gerar títulos.");
      }
    });
    return passoTitulo.then(function () {
      if (!st.vivo) return;
      if (!st.incluirDescricao) return;
      return chamar(base + "descricao", { method: "POST", body: corpoBase() }).then(function (r) {
        if (negadoAdmin(r)) throw { admin: true };
        var d = r.data || {};
        var temTexto = typeof d.descricao === "string" && d.descricao.trim().length > 0;
        var advisory = !d.ok && d.codigo === "DESCRICAO_INVALIDA";
        if (r.status < 200 || r.status >= 300 || (!d.ok && !advisory) || !temTexto) {
          l.descricao = { estado: "erro", motivo: d.motivo || "Não foi possível gerar a descrição." };
          return;
        }
        l.descricao = {
          estado: advisory ? "aviso" : "ok", texto: d.descricao, chars: d.chars || d.descricao.length,
          motivo: advisory ? (d.motivo || "Revise o texto antes de usar.") : "",
        };
      });
    }).then(function () {
      var temTitulo = l.sugestoes.length > 0;
      var descOk = !!(l.descricao && l.descricao.estado !== "erro");
      if (l.travado && !st.incluirDescricao) { l.estado = "pulado"; l.erro = MSG_TRAVADO; return; }
      if (l.travado) l.notas.push(MSG_TRAVADO);
      if (!temTitulo && !descOk) {
        if (l.descricao && l.descricao.estado === "erro") erros.push(l.descricao.motivo);
        l.estado = "falhou"; l.erro = erros.join(" · ") || "Não foi possível gerar agora.";
        return;
      }
      erros.forEach(function (m) { l.notas.push(m); });
      l.estado = erros.length || (l.descricao && l.descricao.estado !== "ok") ? "alerta" : "ok";
      l.aplicarDescricao = !!(l.descricao && l.descricao.estado === "ok");
      l.aplicar = temMudanca(l);
    }, function (err) {
      if (err && err.admin) {
        st.bloqueadoAdmin = true;
        st.parar = true;
        l.estado = "falhou";
        l.erro = "Restrito a administradores.";
        return;
      }
      l.estado = "falhou";
      l.erro = "Erro inesperado ao gerar.";
    });
  }

  // ---------------------------------------------------------------------------
  // Escrita no ML — um anúncio por vez, pelo PATCH /conteudo do detalhe
  // ---------------------------------------------------------------------------
  var ROTULO_CAMPO = { titulo: "Título", descricao: "Descrição" };

  function aplicarLinha(l) {
    var corpo = corpoBase();
    var t = tituloNovo(l);
    var d = descricaoNova(l);
    if (t) corpo.titulo = t;
    if (d) corpo.descricao = d;
    if (!t && !d) return Promise.resolve({ ok: true, texto: "Já estava igual no Mercado Livre", campos: {} });
    return chamar("/anuncios-meli/" + encodeURIComponent(l.mlb) + "/conteudo", { method: "PATCH", body: corpo }).then(function (r) {
      var dd = r.data || {};
      if (!dd.resultados) {
        return { ok: false, texto: dd.motivo || (r.status === 0 ? "Falha de rede. Tente de novo." : "Não foi possível salvar no Mercado Livre.") };
      }
      var campos = Object.keys(dd.resultados);
      var okCampos = {};
      var falhas = [];
      campos.forEach(function (c) {
        var res = dd.resultados[c] || {};
        if (res.ok) okCampos[c] = true;
        else falhas.push((ROTULO_CAMPO[c] || c) + ": " + (res.motivo || "recusado pelo Mercado Livre"));
      });
      if (!falhas.length) return { ok: true, texto: "Aplicado no Mercado Livre", campos: okCampos };
      var parte = falhas.length < campos.length;
      return { ok: parte, parcial: parte, texto: (parte ? "Aplicado em parte" : "Recusado") + ": " + falhas.join(" · "), campos: okCampos };
    });
  }

  function enviar() {
    if (S.enviando || !S.alvos.length) return;
    var st = S;
    var alvos = st.alvos.slice();
    st.enviando = true;
    var oks = 0, falhas = 0, primeiroErro = "";
    var i = 0;
    function passo() {
      if (i >= alvos.length) return Promise.resolve();
      var l = alvos[i];
      st.progresso = { feitos: i, total: alvos.length, texto: l.titulo };
      l.resultado = { ok: false, andando: true, texto: "Aplicando…" };
      if (S === st) render();
      return aplicarLinha(l).then(function (res) {
        // O que o ML confirmou vira o "atual" desta linha.
        if (res.campos && res.campos.titulo && tituloNovo(l)) l.titulo = tituloNovo(l);
        if (res.campos && res.campos.descricao) l.aplicarDescricao = false;
        l.resultado = res;
        if (res.ok) { oks++; st.escreveu = true; } else { falhas++; primeiroErro = primeiroErro || res.texto; }
        i++;
        return passo();
      });
    }
    passo().then(function () {
      st.enviando = false;
      st.progresso = null;
      st.resumoEnvio = falhas
        ? { erro: true, texto: oks + " de " + alvos.length + " aplicados. " + primeiroErro }
        : { erro: false, texto: plural(oks, "anúncio aplicado", "anúncios aplicados") + " no Mercado Livre." };
      if (S === st) { st.fase = "resultados"; render(); focarPrimeiro(); }
      if (st.ctx.toast) st.ctx.toast(st.resumoEnvio.texto, falhas ? (oks ? "is-warning" : "is-danger") : "is-success");
      if (oks && typeof st.ctx.aoTerminar === "function") st.ctx.aoTerminar();
    });
  }

  window.AMSeoLote = { abrir: abrir, fechar: function () { fechar(); }, MAX_LOTE_SEO: MAX_LOTE_SEO };
})();
