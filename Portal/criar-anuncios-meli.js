// Portal/criar-anuncios-meli.js — Upagem de anúncios Mercado Livre (layout B)
//
// Duas vistas na mesma página:
//   · Início  — cliente/conta, "Clonar um anúncio", "Do zero" e a lista de
//               rascunhos em andamento.
//   · Editor  — navegação por seção, formulário, prévia e "Pronto para
//               publicar?" (pendências do servidor). Salva sozinho.
//
// Tudo passa pelos rascunhos do servidor (/anuncios-meli/criacao/rascunhos*):
// o formulário vira `dados` (mesmo formato do POST /criacao/publicar), é salvo
// com `versao` (409 = outra aba salvou antes) e publicado a partir do que está
// salvo. O endereço guarda ?cliente=&rascunho= para o F5 voltar ao mesmo ponto.
(function () {
  "use strict";

  var API_BASE = "https://venforce-server.onrender.com";
  var STORAGE_KEY = "vf-token";
  var SALVAR_APOS_MS = 1200;
  var TITULO_MAX = 60;
  var EMBALAGEM = ["SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WEIGHT"];
  var CAMPOS_EMBALAGEM = [
    { elId: "cam-embalagem-comprimento", attrId: "SELLER_PACKAGE_LENGTH", unidade: "cm" },
    { elId: "cam-embalagem-largura", attrId: "SELLER_PACKAGE_WIDTH", unidade: "cm" },
    { elId: "cam-embalagem-altura", attrId: "SELLER_PACKAGE_HEIGHT", unidade: "cm" },
    { elId: "cam-embalagem-peso", attrId: "SELLER_PACKAGE_WEIGHT", unidade: "kg" },
  ];

  function getToken() {
    var t = localStorage.getItem(STORAGE_KEY);
    if (!t) {
      window.location.replace("index.html");
      return null;
    }
    return t;
  }

  getToken();
  if (typeof initLayout === "function") initLayout();

  // ─── Estado ────────────────────────────────────────────────────────────────
  var CAM = {
    clientes: [],
    clienteSlug: "",
    contasMl: [],
    contaMlId: "",
    conta: null, // resposta de /criacao/status
    listingTypes: [],
    rascunho: null, // { id, versao, status, origem, origemRef, ... }
    dados: {}, // último `dados` conhecido (base para campos não renderizados)
    categoryId: null,
    categoryName: null,
    attrsForm: null,
    attrsCarregados: false,
    saleTermsCarregados: false,
    imagesForm: null,
    varFotos: {},
    variations: [],
    atributosCategoria: [], // atributos da categoria (os de variação vêm daqui)
    varEixos: [], // ids dos atributos que mudam entre as variações
    margem: null, // última resposta de /criacao/margem
    margemSeq: 0,
    margemTimer: null,
    opcoesVenda: null, // última resposta de /criacao/opcoes-venda
    opcoesSeq: 0,
    opcoesTimer: null,
    opcoesCarregando: false,
    promocoes: null, // promoções da conta (carregadas ao ligar a promoção)
    custosPadrao: null,
    wholesaleRanges: [],
    wholesaleRetry: null,
    pendencias: null,
    sugestoes: null, // última resposta de /criacao/sugestoes da categoria atual
    sugestoesSeq: 0,
    salvarTimer: null,
    salvando: null, // Promise do PUT em voo
    sujo: false,
    conflito: false,
    salvoEm: null,
    pendTimer: null,
    pendSeq: 0,
    ocupado: false, // validando/publicando
    carregandoForm: false, // preenchendo o formulário (não salva)
    pedidosSeller: null, // cache da lista de pedidos ao seller do cliente
    pedidoMsg: null, // { pedidoId, link, mensagem }
    pedidoErro: null, // { rascunhoId, motivo }
    avisosFicha: null, // [{ rascunhoId, codigo, motivo }] do último POST /pedidos-seller
    revisaoSeller: null, // { pedido, revisao, aviso }
    revisaoOpener: null,
    modalAnteriorFoco: null,
  };

  function el(id) {
    return document.getElementById(id);
  }

  function escapeHtml(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function emptyState(message, loading) {
    return '<div class="vf-empty cam-empty">' +
      (loading ? '<span class="vf-spinner" aria-hidden="true"></span>' : "") +
      '<p class="vf-empty__description">' + escapeHtml(message) + "</p></div>";
  }

  function texto(v) {
    return v == null ? "" : String(v).trim();
  }

  function numeroOuNull(v) {
    if (v === "" || v == null) return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function formatCurrency(value) {
    var amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) return "R$ —";
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(amount);
  }

  function tempoRelativo(iso) {
    var t = iso ? new Date(iso).getTime() : NaN;
    if (!Number.isFinite(t)) return "—";
    var s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return "agora";
    var m = Math.round(s / 60);
    if (m < 60) return "há " + m + " min";
    var h = Math.round(m / 60);
    if (h < 24) return "há " + h + " h";
    var d = Math.round(h / 24);
    return d === 1 ? "ontem" : "há " + d + " dias";
  }

  // Atributos/termos de venda escondidos (internos do ML ou de promoção).
  var HIDDEN_SALE_TERM_NAMES = new Set([
    "disponibilidade de estoque", "disponibilidad de stock", "faturamento", "facturacion",
    "aceita compra recorrente", "acepta compra recurrente", "preco por compra recorrente",
    "precio por compra recurrente", "envio gratis por compra recorrente",
    "desconto por compra recorrente", "descuento por compra recurrente",
    "preco por ser nivel 1 do loyalty", "preco por ser nivel 2 do loyalty",
    "preco por ser nivel 3 do loyalty", "preco por ser nivel 4 do loyalty",
    "preco por ser nivel 5 do loyalty", "preco por ser nivel 6 do loyalty",
    "precio por nivel 1 de loyalty", "precio por nivel 2 de loyalty", "precio por nivel 3 de loyalty",
    "precio por nivel 4 de loyalty", "precio por nivel 5 de loyalty", "precio por nivel 6 de loyalty",
    "taxa de cambio para checkout", "tasa de cambio para checkout",
    "quantidade minima de compra", "cantidad minima de compra",
    "quantidade maxima de compra", "cantidad maxima de compra",
    "preco do desconto em efetivo", "precio del descuento en efectivo",
    "valor de desconto meli em efetivo", "valor de desconto meli en efetivo",
    "valor de descuento meli en efectivo", "preco do desconto em todos os meios de pagamento",
    "precio del descuento en todos los medios de pago",
    "valor de desconto meli em todos os meios de pagamento",
    "valor de desconto meli en todos os meios de pagamento",
    "valor de descuento meli en todos los medios de pago",
    "preco global", "precio global", "preco original global", "precio original global",
    "tipo de compra", "tipo de promocao", "tipo de promocion", "campanha de parcelas",
    "campana de parcelas", "campana de cuotas", "e 1p motores", "es 1p motores",
    "preco da reserva 1p", "precio de reserva 1p", "plan intercambio",
  ]);
  var HIDDEN_SALE_TERM_IDS = new Set([
    "LOYALTY_LEVEL_1", "LOYALTY_LEVEL_2", "LOYALTY_LEVEL_3",
    "LOYALTY_LEVEL_4", "LOYALTY_LEVEL_5", "LOYALTY_LEVEL_6",
  ]);

  function normalizeSaleTermName(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function shouldRenderSaleTerm(term) {
    if (!term) return false;
    var id = String(term.id || "").trim().toUpperCase();
    return !HIDDEN_SALE_TERM_IDS.has(id) && !HIDDEN_SALE_TERM_NAMES.has(normalizeSaleTermName(term.name));
  }

  async function api(path, options) {
    var opts = options || {};
    var token = getToken();
    try {
      var res = await fetch(API_BASE + path, {
        method: opts.method || "GET",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
      var data = null;
      try {
        data = await res.json();
      } catch (e) {
        data = null;
      }
      return { ok: res.ok, status: res.status, data: data };
    } catch (err) {
      return { ok: false, status: 0, data: { ok: false, motivo: "Sem conexão com o servidor." } };
    }
  }

  function toast(msg, tone) {
    if (window.VF && typeof window.VF.toast === "function") {
      window.VF.toast({ title: msg, tone: tone || "info", duration: 2800 });
      return;
    }
    var n = document.createElement("div");
    n.className = "vf-toast is-" + (tone || "info");
    n.setAttribute("role", "status");
    n.textContent = msg;
    el("cam-toast-stack").appendChild(n);
    setTimeout(function () { n.remove(); }, 2800);
  }

  function qsCliente() {
    return "clienteSlug=" + encodeURIComponent(CAM.clienteSlug);
  }

  function qsClienteConta() {
    return CAM.contaMlId ? "&clienteContaId=" + encodeURIComponent(CAM.contaMlId) : "";
  }

  function uploadFoto(file) {
    if (!CAM.rascunho || !CAM.rascunho.id) {
      return Promise.reject(new Error("Não foi possível enviar a foto."));
    }
    var token = getToken();
    var url = API_BASE + "/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(CAM.rascunho.id) +
      "/fotos?" + qsCliente() + qsClienteConta();
    var fd = new FormData();
    fd.append("file", file);
    return fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: fd,
    }).then(
      function (res) {
        return res.json().catch(function () { return null; }).then(function (data) {
          if (res.ok && data && data.ok && data.picture) return data.picture;
          throw new Error((data && data.motivo) || "Não foi possível enviar a foto.");
        });
      },
      function () {
        throw new Error("Não foi possível enviar a foto.");
      }
    );
  }

  function fotosEnviando() {
    if (CAM.imagesForm && typeof CAM.imagesForm.isBusy === "function" && CAM.imagesForm.isBusy()) return true;
    var insts = CAM.varFotos || {};
    return Object.keys(insts).some(function (k) {
      return !!(insts[k] && typeof insts[k].isBusy === "function" && insts[k].isBusy());
    });
  }

  function modeloUP() {
    return !!(CAM.conta && CAM.conta.modeloUserProducts);
  }

  function atualizarUrl() {
    var p = new URLSearchParams();
    if (CAM.clienteSlug) p.set("cliente", CAM.clienteSlug);
    if (CAM.rascunho && CAM.rascunho.id) p.set("rascunho", String(CAM.rascunho.id));
    var qs = p.toString();
    history.replaceState(null, "", window.location.pathname + (qs ? "?" + qs : ""));
  }

  // ═══ Início: cliente, conta e rascunhos ═════════════════════════════════════

  async function carregarClientes() {
    var sel = el("cam-cliente");
    var resp = await api("/anuncios-meli/clientes");
    if (!resp.ok || !resp.data || !resp.data.ok) {
      sel.innerHTML = '<option value="">Erro ao carregar clientes</option>';
      return;
    }
    CAM.clientes = resp.data.clientes || [];
    if (!CAM.clientes.length) {
      sel.innerHTML = '<option value="">Nenhum cliente ativo</option>';
      return;
    }
    sel.innerHTML =
      '<option value="">Selecione um cliente...</option>' +
      CAM.clientes
        .map(function (c) {
          return '<option value="' + escapeHtml(c.slug) + '">' + (c.mlConectado ? "● " : "○ ") +
            escapeHtml(c.nome) + " (" + escapeHtml(c.slug) + ")</option>";
        })
        .join("");
  }

  function precisaSelecionarContaMl() {
    return CAM.contasMl.length > 1 && !CAM.contaMlId;
  }

  async function carregarContasMl(slug) {
    var wrap = el("cam-conta-ml-wrap");
    var sel = el("cam-conta-ml");
    CAM.contasMl = [];
    if (!slug) { wrap.hidden = true; return; }
    var resp = await api("/clientes/" + encodeURIComponent(slug) + "/contas?marketplace=meli");
    var contas = (resp.data && Array.isArray(resp.data.contas) ? resp.data.contas : [])
      .filter(function (c) { return c.ativo !== false; });
    CAM.contasMl = contas;
    sel.innerHTML = '<option value="">Selecione a conta</option>' + contas.map(function (c) {
      return '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.nome || String(c.id)) + "</option>";
    }).join("");
    wrap.hidden = contas.length <= 1;
    if (CAM.contaMlId && contas.some(function (c) { return String(c.id) === String(CAM.contaMlId); })) {
      sel.value = String(CAM.contaMlId);
    } else {
      CAM.contaMlId = "";
    }
  }

  function setStatusConta(msg, tone) {
    var box = el("cam-ml-status");
    box.textContent = msg;
    box.className = "vf-alert cam-conta-status" + (tone ? " is-" + tone : "");
  }

  function podeComecar() {
    return !!(CAM.clienteSlug && CAM.conta && CAM.conta.mlConectado && CAM.conta.tokenValido && !precisaSelecionarContaMl());
  }

  function atualizarBotoesInicio() {
    var ok = podeComecar();
    el("cam-zero-go").disabled = !ok;
    el("cam-clone-go").disabled = !ok;
  }

  // Lê /criacao/status da conta atual. Devolve o objeto (ou null).
  async function carregarStatusConta() {
    CAM.conta = null;
    CAM.listingTypes = [];
    atualizarBotoesInicio();
    if (!CAM.clienteSlug) {
      setStatusConta("Selecione um cliente para começar.");
      return null;
    }
    if (precisaSelecionarContaMl()) {
      setStatusConta("Este cliente tem mais de uma conta Mercado Livre. Escolha em qual publicar.", "warning");
      return null;
    }
    setStatusConta("Conferindo a conexão com o Mercado Livre...", "info");
    var resp = await api("/anuncios-meli/criacao/status?" + qsCliente() + qsClienteConta());
    if (resp.status === 409 && resp.data && resp.data.code === "MULTIPLE_MARKETPLACE_ACCOUNTS") {
      setStatusConta("Este cliente tem mais de uma conta Mercado Livre. Escolha em qual publicar.", "warning");
      return null;
    }
    var data = resp.data || {};
    CAM.conta = data;
    if (!data.mlConectado) {
      setStatusConta("Conta sem conexão com o Mercado Livre. Conecte em Clientes → Conectar ML.", "danger");
    } else if (!data.tokenValido) {
      setStatusConta("A conexão com o Mercado Livre expirou. Reconecte a conta em Clientes.", "danger");
    } else if (!data.podePublicar) {
      setStatusConta((data.nickname || "Conta") + " está sem permissão para publicar (" + (data.statusConta || "?") + "). Dá para preparar rascunhos, mas não publicar.", "warning");
    } else {
      setStatusConta("Conectado como " + (data.nickname || data.mlUserId || "—") +
        (data.modeloUserProducts ? " · conta no modelo novo do ML (nome do produto, sem variações)" : "") + ".", "success");
    }
    atualizarBotoesInicio();
    return data;
  }

  async function onClienteChange() {
    CAM.clienteSlug = texto(el("cam-cliente").value);
    CAM.contaMlId = "";
    CAM.pedidosSeller = null;
    CAM.pedidoMsg = null;
    CAM.pedidoErro = null;
    CAM.avisosFicha = null;
    CAM.revisaoSeller = null;
    CAM.revisaoOpener = null;
    atualizarUrl();
    await carregarContasMl(CAM.clienteSlug);
    await carregarStatusConta();
    await carregarRascunhos();
  }

  async function onContaChange() {
    CAM.contaMlId = el("cam-conta-ml").value || "";
    await carregarStatusConta();
    await carregarRascunhos();
  }

  function rotuloOrigem(r) {
    if (r.origem === "clone") return "Clonado" + (r.origemRef ? " de " + r.origemRef : "");
    return "Do zero";
  }

  function situacaoRascunho(r) {
    if (r.status === "publicando") return '<span class="vf-tag is-info">Publicando</span>';
    if (r.temErro) return '<span class="vf-tag is-danger">ML recusou</span>';
    return '<span class="vf-tag is-neutral">Em edição</span>';
  }

  async function carregarRascunhos() {
    var box = el("cam-rascunhos");
    var count = el("cam-rascunhos-count");
    count.textContent = "";
    if (!CAM.clienteSlug) {
      box.innerHTML = emptyState("Selecione um cliente para ver os rascunhos.");
      return;
    }
    if (precisaSelecionarContaMl()) {
      box.innerHTML = emptyState("Escolha a conta Mercado Livre para ver os rascunhos.");
      return;
    }
    box.innerHTML = emptyState("Carregando rascunhos...", true);
    var resp = await api("/anuncios-meli/criacao/rascunhos?" + qsCliente() + qsClienteConta());
    if (!resp.ok || !resp.data || !resp.data.ok) {
      box.innerHTML = emptyState((resp.data && resp.data.motivo) || "Não foi possível carregar os rascunhos.");
      return;
    }
    var lista = resp.data.rascunhos || [];
    await carregarPedidosSeller(true);
    count.textContent = lista.length ? lista.length + (lista.length === 1 ? " rascunho" : " rascunhos") : "";
    if (!lista.length) {
      box.innerHTML = emptyState("Nenhum rascunho em andamento. Comece clonando um anúncio ou do zero.");
      return;
    }
    box.innerHTML =
      '<div class="cam-table-wrap"><table class="vf-table cam-rascunhos-table"><thead><tr>' +
      '<th scope="col">Produto</th><th scope="col">Origem</th><th scope="col">Atualizado</th><th scope="col">Situação</th><th scope="col"><span class="vf-visually-hidden">Ações</span></th>' +
      "</tr></thead><tbody>" +
      lista.map(function (r) {
        var nome = r.titulo || "Sem título";
        return "<tr>" +
          '<th scope="row"><div class="cam-rasc-produto">' +
          (r.capa ? '<img src="' + escapeHtml(r.capa) + '" alt="" loading="lazy">' : '<span class="cam-rasc-semfoto" aria-hidden="true"></span>') +
          '<button type="button" class="cam-link-btn cam-rasc-abrir" data-id="' + escapeHtml(r.id) + '">' + escapeHtml(nome) + "</button></div></th>" +
          "<td>" + escapeHtml(rotuloOrigem(r)) + "</td>" +
          '<td title="' + escapeHtml(r.atualizadoEm || "") + '">' + escapeHtml(tempoRelativo(r.atualizadoEm)) + "</td>" +
          "<td>" + situacaoRascunho(r) + (rascunhoTemPedidoRespondido(r.id) ? ' <span class="vf-tag is-info cam-rasc-seller">Seller respondeu</span>' : "") + "</td>" +
          '<td class="cam-rasc-acoes"><button type="button" class="vf-btn vf-btn--ghost vf-btn--sm cam-rasc-descartar" data-id="' + escapeHtml(r.id) + '" aria-label="Descartar rascunho ' + escapeHtml(nome) + '">Descartar</button></td>' +
          "</tr>";
      }).join("") +
      "</tbody></table></div>";
  }

  async function descartarRascunho(id) {
    var ok = true;
    if (window.VF && typeof window.VF.confirm === "function") {
      ok = await window.VF.confirm({
        title: "Descartar rascunho?",
        message: "Ele sai da lista. Nada é apagado no Mercado Livre.",
        confirmLabel: "Descartar",
        cancelLabel: "Manter",
        tone: "danger",
      });
    }
    if (!ok) return;
    var resp = await api("/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(id) + "?" + qsCliente(), { method: "DELETE" });
    if (!resp.ok || !resp.data || !resp.data.ok) {
      toast((resp.data && resp.data.motivo) || "Não foi possível descartar.", "danger");
      return;
    }
    toast("Rascunho descartado.");
    carregarRascunhos();
  }

  async function criarDoZero() {
    if (!podeComecar()) return;
    var btn = el("cam-zero-go");
    btn.disabled = true;
    var dados = { condition: "new", currency_id: "BRL", buying_mode: "buy_it_now" };
    var resp = await api("/anuncios-meli/criacao/rascunhos", {
      method: "POST",
      body: { clienteSlug: CAM.clienteSlug, clienteContaId: CAM.contaMlId || undefined, dados: dados },
    });
    atualizarBotoesInicio();
    if (!resp.ok || !resp.data || !resp.data.ok) {
      toast((resp.data && resp.data.motivo) || "Não foi possível criar o rascunho.", "danger");
      return;
    }
    await abrirEditor(resp.data.rascunho);
  }

  async function clonar(ev) {
    if (ev) ev.preventDefault();
    if (!podeComecar()) return;
    var ref = texto(el("cam-clone-ref").value);
    if (!ref) {
      toast("Cole o código MLB ou o link do anúncio.");
      el("cam-clone-ref").focus();
      return;
    }
    var btn = el("cam-clone-go");
    btn.disabled = true;
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    var resp = await api("/anuncios-meli/criacao/rascunhos/clonar", {
      method: "POST",
      body: { clienteSlug: CAM.clienteSlug, clienteContaId: CAM.contaMlId || undefined, itemId: ref },
    });
    btn.classList.remove("is-loading");
    btn.setAttribute("aria-busy", "false");
    atualizarBotoesInicio();
    if (!resp.ok || !resp.data || !resp.data.ok) {
      toast((resp.data && resp.data.motivo) || "Não foi possível clonar o anúncio.", "danger");
      return;
    }
    el("cam-clone-ref").value = "";
    await abrirEditor(resp.data.rascunho);
  }

  function mostrarInicio() {
    el("cam-editor").hidden = true;
    el("cam-inicio").hidden = false;
    CAM.rascunho = null;
    CAM.avisosFicha = null;
    invalidarSugestoes();
    atualizarUrl();
    carregarRascunhos();
    window.scrollTo(0, 0);
  }

  async function voltarParaInicio() {
    await salvarAgora();
    mostrarInicio();
  }

  // ═══ Editor: abrir e preencher ═════════════════════════════════════════════

  async function abrirRascunhoPorId(id) {
    var resp = await api("/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(id) + "?" + qsCliente());
    if (!resp.ok || !resp.data || !resp.data.ok) {
      toast((resp.data && resp.data.motivo) || "Rascunho não encontrado.", "danger");
      mostrarInicio();
      return;
    }
    await abrirEditor(resp.data.rascunho);
  }

  async function abrirEditor(rascunho) {
    CAM.rascunho = rascunho;
    CAM.dados = Object.assign({}, rascunho.dados || {});
    CAM.conflito = false;
    CAM.sujo = false;
    CAM.salvoEm = rascunho.atualizadoEm || null;
    CAM.pendencias = null;
    CAM.pedidoErro = null;
    CAM.avisosFicha = null;
    CAM.margem = null;
    CAM.promocoes = null;
    atualizarSeloSellerNav();
    el("cam-conflict").hidden = true;
    el("cam-success").hidden = true;
    el("cam-validacao").hidden = true;
    CAM.validacaoRecusada = false;
    window.MercadoLivreApiError.clear(el("cam-errors"));

    // A conta do rascunho manda (pode ter sido criado em outra conta do cliente).
    var contaRascunho = rascunho.clienteContaId ? String(rascunho.clienteContaId) : "";
    if (contaRascunho !== String(CAM.contaMlId || "") || !CAM.conta) {
      CAM.contaMlId = contaRascunho;
      if (CAM.contasMl.length > 1) el("cam-conta-ml").value = contaRascunho;
      await carregarStatusConta();
    }

    aplicarModoConta();
    el("cam-inicio").hidden = true;
    el("cam-editor").hidden = false;
    atualizarUrl();
    window.scrollTo(0, 0);

    preencherCabecalho();
    await preencherFormulario(CAM.dados);
    aplicarModoConta();
    aplicarSomenteLeitura();
    atualizarSaveState();
    atualizarPrevia();
    if (rascunho.ultimoErro && rascunho.status === "rascunho") {
      window.MercadoLivreApiError.render(el("cam-errors"), {
        motivo: "Na última tentativa o Mercado Livre recusou: " + (rascunho.ultimoErro.motivo || "erro sem detalhe"),
        erros: rascunho.ultimoErro.erros || [],
      });
    }
    if (rascunho.status === "publicado") {
      mostrarSucesso({ item_id: rascunho.itemId, permalink: rascunho.permalink, status: "publicado", itens: rascunho.itens, pos: rascunho.pos });
    }
    // Imposto e outros custos: o padrão da Base do cliente, se o rascunho não tem.
    if (!somenteLeitura()) {
      CAM.carregandoForm = true;
      try {
        await aplicarCustosPadrao();
      } finally {
        CAM.carregandoForm = false;
      }
    }
    if (el("cam-promo-enabled").checked) carregarPromocoes();
    calcularMargem();
    agendarOpcoesVenda();
    carregarPendencias();
    carregarPedidosSeller().then(function () {
      if (!CAM.rascunho || String(CAM.rascunho.id) !== String(rascunho.id)) return;
      atualizarSeloSellerNav();
      if (CAM.pendencias) renderPendencias();
    }).catch(function () { /* pedidos não bloqueiam o editor */ });
    // Padrões que a tela aplica (tipo de anúncio, condição, obrigatórios da
    // categoria) entram no rascunho já, para as pendências baterem com a tela.
    if (!somenteLeitura() && jsonEstavel(coletarDados()) !== jsonEstavel(CAM.dados)) {
      CAM.sujo = true;
      salvarAgora();
    }
  }

  function jsonEstavel(v) {
    if (Array.isArray(v)) return "[" + v.map(jsonEstavel).join(",") + "]";
    if (v && typeof v === "object") {
      return "{" + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; })
        .map(function (k) { return JSON.stringify(k) + ":" + jsonEstavel(v[k]); }).join(",") + "}";
    }
    return JSON.stringify(v);
  }

  function preencherCabecalho() {
    var r = CAM.rascunho || {};
    var cliente = CAM.clientes.find(function (c) { return c.slug === CAM.clienteSlug; });
    var fase = r.status === "publicado" ? "Publicado" : r.status === "publicando" ? "Publicando" : "Rascunho";
    var partes = [fase, rotuloOrigem(r), cliente ? cliente.nome : CAM.clienteSlug];
    if (CAM.conta && CAM.conta.nickname) partes.push(CAM.conta.nickname);
    el("cam-ed-eyebrow").textContent = partes.join(" · ");
    atualizarTituloCabecalho();
  }

  function atualizarTituloCabecalho() {
    var t = texto(el("cam-title").value);
    el("cam-ed-title").textContent = t || "Novo anúncio";
  }

  function aplicarModoConta() {
    var up = modeloUP();
    el("cam-title-label").textContent = up ? "Nome do produto" : "Título";
    el("cam-title-hint").textContent = up
      ? "Nome genérico do produto (ex.: Fone JBL Tune 520BT). É ele que agrupa as variações; o Mercado Livre monta o título de cada anúncio."
      : "Use um título claro e objetivo.";
    el("cam-var-desc").textContent = up
      ? "Opcional. Conta no modelo novo do Mercado Livre: cada variação vira um anúncio próprio (MLB), e todas ficam agrupadas na mesma família pelo nome do produto."
      : "Opcional: cor, tamanho, modelo. Preço, estoque e fotos podem ser por variação.";
    renderLojas();

    var elegivel = !!(CAM.conta && CAM.conta.precoAtacadoElegivel === true);
    var toggle = el("cam-wholesale-enabled");
    toggle.disabled = !elegivel || somenteLeitura();
    el("cam-wholesale-eligibility").textContent = elegivel
      ? "Conta aceita preço por quantidade para compradores empresariais."
      : "Esta conta não tem a marcação de empresa (business) exigida para preço de atacado.";
    if (!elegivel && toggle.checked) {
      toggle.checked = false;
      el("cam-wholesale-config").hidden = true;
    }
  }

  // Conta de marca: escolher a loja oficial (uma só já vem marcada).
  function contaMarca() {
    return !!(CAM.conta && CAM.conta.contaMarca);
  }

  function renderLojas(valor) {
    var campo = el("cam-loja-field");
    var sel = el("cam-loja");
    var lojas = (CAM.conta && CAM.conta.lojasOficiais) || [];
    campo.hidden = !contaMarca();
    if (!contaMarca()) return;
    var atual = valor != null ? String(valor) : sel.value || texto(CAM.dados && CAM.dados.official_store_id);
    if (!atual && lojas.length === 1) atual = String(lojas[0].id);
    var opts = lojas.map(function (l) {
      return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nome) + " (" + escapeHtml(l.id) + ")</option>";
    });
    // Loja do rascunho que não veio na lista (ex.: clone): continua escolhida.
    if (atual && !lojas.some(function (l) { return String(l.id) === atual; })) {
      opts.unshift('<option value="' + escapeHtml(atual) + '">Loja ' + escapeHtml(atual) + "</option>");
    }
    sel.innerHTML = '<option value="">Selecione...</option>' + opts.join("");
    sel.value = atual || "";
  }

  function somenteLeitura() {
    return !!(CAM.rascunho && CAM.rascunho.status !== "rascunho");
  }

  // Publicado: tudo só leitura. Ao abrir outro rascunho, só os controles que
  // esta função desligou voltam (os componentes cuidam dos próprios estados).
  function aplicarSomenteLeitura() {
    var ro = somenteLeitura();
    var form = el("cam-ed-form");
    if (ro) {
      form.querySelectorAll("input, select, textarea, button").forEach(function (c) {
        if (c.disabled) return;
        c.disabled = true;
        c.setAttribute("data-cam-ro", "1");
      });
    } else {
      form.querySelectorAll("[data-cam-ro]").forEach(function (c) {
        c.disabled = false;
        c.removeAttribute("data-cam-ro");
      });
      aplicarModoConta();
    }
    el("cam-pend-card").hidden = ro;
    el("cam-validate").hidden = ro;
    el("cam-publish").hidden = ro;
    renderSugestoes();
    preencherCabecalho();
    atualizarBotoesEditor();
    atualizarBotoesCopiarFotos();
  }

  function atualizarBotoesEditor() {
    var ro = somenteLeitura();
    var podePublicar = !!(CAM.conta && CAM.conta.podePublicar);
    var bloqueantes = CAM.pendencias ? CAM.pendencias.bloqueantes : 0;
    var pub = el("cam-publish");
    var recusado = !!CAM.validacaoRecusada;
    pub.disabled = ro || CAM.ocupado || CAM.conflito || !podePublicar || bloqueantes > 0 || recusado;
    pub.title = !podePublicar ? "A conta não está apta a publicar."
      : bloqueantes > 0 ? "Resolva as pendências que bloqueiam a publicação."
      : recusado ? "O Mercado Livre recusou a última validação. Corrija o anúncio e valide de novo." : "";
    el("cam-validate").disabled = ro || CAM.ocupado || CAM.conflito || !(CAM.conta && CAM.conta.tokenValido);
  }

  // Monta os valores iniciais do DynamicAttributesForm a partir de attributes[].
  function valoresIniciaisAtributos(attributes) {
    var out = {};
    (Array.isArray(attributes) ? attributes : []).forEach(function (a) {
      if (!a || !a.id) return;
      var v = { value_id: a.value_id, value_name: a.value_name };
      if (Array.isArray(a.values) && a.values.length) {
        v.values = a.values.map(function (item) {
          if (!item || typeof item !== "object") return item;
          var copia = {};
          if (item.id != null) copia.id = item.id;
          if (item.name != null) copia.name = item.name;
          return copia;
        });
      }
      if (a.value_struct && typeof a.value_struct === "object") {
        v.value_struct = { number: a.value_struct.number, unit: a.value_struct.unit };
        if (a.value_struct.number != null) v.number = a.value_struct.number;
        if (a.value_struct.unit != null) v.unit = a.value_struct.unit;
      }
      var m = texto(a.value_name).match(/^(-?\d+(?:[.,]\d+)?)\s*(\S+)?$/);
      if (m) {
        if (v.number == null) v.number = m[1].replace(",", ".");
        if (!v.unit && m[2]) v.unit = m[2];
      }
      out[a.id] = v;
    });
    return out;
  }

  async function preencherFormulario(d) {
    CAM.carregandoForm = true;
    invalidarSugestoes();
    try {
      el("cam-title").value = texto(modeloUP() ? d.family_name || d.title : d.title || d.family_name);
      el("cam-title-count").textContent = String(el("cam-title").value.length);
      el("cam-sku").value = texto(d.seller_custom_field);
      el("cam-condition").value = d.condition || "new";
      renderLojas(d.official_store_id != null ? d.official_store_id : "");
      el("cam-price").value = d.price != null ? d.price : "";
      el("cam-qty").value = d.available_quantity != null ? d.available_quantity : "";
      el("cam-custo").value = d.custo != null ? d.custo : "";
      el("cam-imposto").value = d.imposto_pct != null ? d.imposto_pct : "";
      el("cam-taxa-fixa").value = d.taxa_fixa != null ? d.taxa_fixa : "";
      var frete = d.frete || (d.shipping && d.shipping.free_shipping === true ? "gratis" : "comprador");
      el(frete === "gratis" ? "cam-frete-gratis" : "cam-frete-comprador").checked = true;
      var promo = d.promocao && d.promocao.id ? d.promocao : null;
      el("cam-promo-enabled").checked = !!promo;
      el("cam-promo-config").hidden = !promo;
      el("cam-promo-preco").value = promo && promo.preco != null ? promo.preco : "";
      renderPromocoes(promo);
      el("cam-description").value = d.description || "";
      el("cam-category-q").value = "";
      el("cam-category-results").hidden = true;

      CAM.imagesForm.setPictures(Array.isArray(d.pictures) ? d.pictures : []);

      CAM.variations = (Array.isArray(d.variations) ? d.variations : []).map(function (v) {
        return {
          id: texto(v.id) || novoIdVariacao(),
          attribute_combinations: v.attribute_combinations || [],
          price: v.price != null ? v.price : null,
          available_quantity: v.available_quantity != null ? v.available_quantity : null,
          seller_custom_field: v.seller_custom_field || "",
          gtin: v.gtin || "",
          pictures: Array.isArray(v.pictures) ? v.pictures : [],
          picture_ids: v.picture_ids,
        };
      });
      CAM.varEixos = eixosDasVariacoes(CAM.variations);
      CAM.atributosCategoria = [];
      CAM.attrsCarregados = false;
      CAM.categoryId = d.category_id || null;
      renderVariations();

      var atacado = d.precoAtacado && d.precoAtacado.habilitado ? d.precoAtacado : null;
      CAM.wholesaleRanges = atacado && Array.isArray(atacado.faixas) ? atacado.faixas.slice() : [];
      el("cam-wholesale-enabled").checked = !!atacado;
      el("cam-wholesale-config").hidden = !atacado;
      renderWholesaleRanges();

      await carregarListingTypes(d.listing_type_id);

      CAM.categoryId = d.category_id || null;
      CAM.categoryName = d.category_name || null;
      mostrarCategoriaSelecionada();
      CAM.attrsCarregados = false;
      CAM.saleTermsCarregados = false;
      if (CAM.categoryId) {
        var categoriaForm = CAM.categoryId;
        await Promise.all([carregarAtributos(categoriaForm, d.attributes), carregarSaleTerms(categoriaForm, d.sale_terms)]);
        if (CAM.categoryId === categoriaForm) carregarSugestoes();
      } else {
        CAM.attrsForm = window.DynamicAttributesForm.mount(el("cam-attrs"), { atributos: [] });
        el("cam-embalagem-box").hidden = true;
        limparEmbalagem();
        el("cam-sale-terms").innerHTML = emptyState("Escolha a categoria para ver as opções de garantia.");
      }
    } finally {
      CAM.carregandoForm = false;
    }
  }

  function pctComissao(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return "";
    return n.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "%";
  }

  function textoComissaoTipo(tipo) {
    if (!CAM.categoryId) return "Escolha a categoria";
    if (CAM.opcoesCarregando) return "Calculando…";
    if (!CAM.opcoesVenda || CAM.opcoesVenda.erro) return "Comissão indisponível";
    var t = (CAM.opcoesVenda.tipos || {})[tipo];
    if (!t || t.motivo != null || (t.comissaoPct == null && t.comissao == null)) return "Comissão indisponível";
    var txt = "Comissão " + (t.comissaoPct != null ? pctComissao(t.comissaoPct) : formatValor(t.comissao));
    if (t.comissaoPct != null && t.comissao != null) {
      txt += " · " + formatValor(t.comissao);
      if (Number(t.comissaoFixa) > 0) txt += " + tarifa fixa " + formatValor(t.comissaoFixa);
    }
    return txt;
  }

  function textoMotivoFrete(motivo) {
    if (motivo === "medidas_embalagem") return "Informe as medidas da embalagem.";
    if (motivo === "preco") return "Informe o preço.";
    return "Sem cotação do Mercado Livre";
  }

  function htmlFreteOpcao(o) {
    if (!o) return "Sem cotação do Mercado Livre";
    if (o.frete == null) return escapeHtml(textoMotivoFrete(o.motivo));
    var html = "Você paga";
    if (o.freteSemDesconto != null) {
      html += ' <s title="Sem o desconto do Mercado Livre">' + escapeHtml(formatValor(o.freteSemDesconto)) + "</s>";
    }
    html += " <strong>" + escapeHtml(formatValor(o.frete)) + "</strong> por envio";
    return html;
  }

  function renderOpcoesVenda() {
    document.querySelectorAll("[data-lt-valor]").forEach(function (span) {
      span.textContent = textoComissaoTipo(span.getAttribute("data-lt-valor"));
    });
    var frete = CAM.opcoesVenda && CAM.opcoesVenda.frete ? CAM.opcoesVenda.frete : null;
    var carregando = CAM.opcoesCarregando;
    var selo = el("cam-frete-selo");
    var pctSelo = null;
    if (CAM.categoryId && !carregando && frete) {
      var opcoes = [frete.gratis, frete.comprador];
      var comDesconto = opcoes.find(function (o) { return o && o.descontoFretePct != null; });
      if (comDesconto && Number.isFinite(Number(comDesconto.descontoFretePct))) pctSelo = Number(comDesconto.descontoFretePct);
    }
    if (selo) {
      if (pctSelo != null) {
        selo.hidden = false;
        selo.textContent = "O Mercado Livre cobre " + pctSelo.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "% do frete";
      } else {
        selo.hidden = true;
        selo.textContent = "";
      }
    }
    ["gratis", "comprador"].forEach(function (chave) {
      var span = document.querySelector('.cam-frete-valor[data-frete="' + chave + '"]');
      if (!span) return;
      if (!CAM.categoryId) {
        span.textContent = "Escolha a categoria";
        return;
      }
      if (carregando) {
        span.textContent = "Calculando…";
        return;
      }
      span.innerHTML = htmlFreteOpcao(frete ? frete[chave] : null);
    });
    var comp = el("cam-frete-comprador");
    var cardComp = comp ? comp.closest(".cam-tipo-card") : null;
    var compOpcao = frete ? frete.comprador : null;
    var bloqueio = CAM.categoryId && !carregando && compOpcao && compOpcao.bloqueio ? String(compOpcao.bloqueio) : "";
    var smallComp = document.querySelector('[data-frete-bloqueio="comprador"]');
    var smallGratis = document.querySelector('[data-frete-bloqueio="gratis"]');
    if (comp) comp.disabled = !!bloqueio || somenteLeitura();
    if (cardComp) cardComp.classList.toggle("is-disabled", !!bloqueio);
    if (smallComp) {
      smallComp.hidden = !bloqueio;
      smallComp.textContent = bloqueio;
    }
    if (smallGratis) {
      smallGratis.hidden = true;
      smallGratis.textContent = "";
    }
    if (bloqueio && comp && comp.checked && !somenteLeitura()) {
      var gratis = el("cam-frete-gratis");
      if (gratis) {
        gratis.checked = true;
        gratis.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  }

  function agendarOpcoesVenda() {
    clearTimeout(CAM.opcoesTimer);
    CAM.opcoesTimer = setTimeout(carregarOpcoesVenda, 600);
  }

  async function carregarOpcoesVenda() {
    if (!CAM.rascunho) return;
    var d = coletarDados();
    var seq = ++CAM.opcoesSeq;
    if (!CAM.conta || !CAM.conta.tokenValido) {
      CAM.opcoesVenda = { faltando: ["conta"], tipos: {}, frete: null };
      CAM.opcoesCarregando = false;
      renderOpcoesVenda();
      return;
    }
    CAM.opcoesCarregando = true;
    renderOpcoesVenda();
    var resp = await api("/anuncios-meli/criacao/opcoes-venda", {
      method: "POST",
      body: {
        clienteSlug: CAM.clienteSlug,
        clienteContaId: CAM.contaMlId || undefined,
        category_id: d.category_id,
        condition: d.condition,
        attributes: d.attributes || [],
        preco: d.price != null ? d.price : null,
        listing_type_id: tipoAnuncioEscolhido() || undefined,
      },
    });
    if (seq !== CAM.opcoesSeq) return;
    CAM.opcoesCarregando = false;
    CAM.opcoesVenda = resp.ok && resp.data && resp.data.ok
      ? resp.data
      : { erro: (resp.data && resp.data.motivo) || "Não foi possível calcular a comissão e o frete agora.", faltando: [], tipos: {}, frete: null };
    renderOpcoesVenda();
  }

  async function carregarListingTypes(atual) {
    var box = el("cam-listing-type");
    var tipos = CAM.listingTypes;
    if (!tipos.length && CAM.conta && CAM.conta.tokenValido) {
      var resp = await api("/anuncios-meli/criacao/listing-types?" + qsCliente() + qsClienteConta());
      if (resp.ok && resp.data && resp.data.ok) tipos = resp.data.listingTypes || [];
    }
    // Só Clássico e Premium (os outros tipos do ML não servem à operação).
    tipos = tipos.filter(function (t) { return t && (t.id === "gold_special" || t.id === "gold_pro"); });
    if (!tipos.length) {
      tipos = [{ id: "gold_special", name: "Clássico" }, { id: "gold_pro", name: "Premium" }];
    }
    CAM.listingTypes = tipos;
    var escolhido = atual || "gold_special";
    if (!tipos.some(function (t) { return t.id === escolhido; })) escolhido = tipos[0].id;
    var desc = { gold_special: "Tarifa menor, sem parcelamento sem juros.", gold_pro: "Parcelamento sem juros; tarifa maior e mais exposição." };
    box.innerHTML = tipos.map(function (t) {
      var id = "cam-lt-" + escapeHtml(t.id);
      return '<label class="cam-tipo-card" for="' + id + '">' +
        '<input type="radio" name="cam-listing-type" id="' + id + '" value="' + escapeHtml(t.id) + '"' + (t.id === escolhido ? " checked" : "") + ">" +
        '<span class="cam-tipo-text"><strong>' + escapeHtml(t.name || t.id) + "</strong>" +
        (desc[t.id] ? "<span>" + escapeHtml(desc[t.id]) + "</span>" : '<span class="vf-mono">' + escapeHtml(t.id) + "</span>") +
        '<span class="cam-tipo-valor" data-lt-valor="' + escapeHtml(t.id) + '">' + escapeHtml(textoComissaoTipo(t.id)) + "</span>" +
        "</span></label>";
    }).join("");
    renderOpcoesVenda();
  }

  function tipoAnuncioEscolhido() {
    var r = document.querySelector('input[name="cam-listing-type"]:checked');
    return r ? r.value : "";
  }

  // ─── Sugestões por histórico (valores já usados na categoria) ─────────────

  function removerSugestoes() {
    Array.prototype.slice.call(document.querySelectorAll(".cam-sug")).forEach(function (n) {
      if (n && n.parentNode) n.parentNode.removeChild(n);
    });
  }

  function dispararMudanca(controle) {
    if (!controle) return;
    controle.dispatchEvent(new Event("input", { bubbles: true }));
    controle.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function textoCondicaoSug(v) {
    var s = texto(v);
    if (s === "new") return "Novo";
    if (s === "used") return "Usado";
    if (s === "not_specified") return "Não especificado";
    return s;
  }

  function textoTipoAnuncioSug(v) {
    var s = texto(v);
    if (s === "gold_special") return "Clássico";
    if (s === "gold_pro") return "Premium";
    return s;
  }

  function textoFreteSug(v) {
    var s = texto(v);
    if (s === "gratis") return "Frete grátis";
    if (s === "comprador") return "Frete pago pelo comprador";
    return s;
  }

  function textoGarantiaSug(item) {
    var partes = [];
    if (item && item.tipo) {
      var tipo = texto(item.tipo.value_name) || texto(item.tipo.value_id);
      if (tipo) partes.push(tipo);
    }
    if (item && item.tempo) {
      var tempo = texto(item.tempo.value_name) || texto(item.tempo.value_id);
      if (tempo) partes.push(tempo);
    }
    return partes.join(" · ");
  }

  function textoGarantiaAtual() {
    var partes = [];
    var sel = el("cam-st-WARRANTY_TYPE");
    if (sel && sel.value) {
      var opt = sel.options[sel.selectedIndex];
      var nome = opt ? texto(opt.getAttribute("data-name") || opt.textContent) : "";
      if (nome) partes.push(nome);
    }
    var num = el("cam-st-WARRANTY_TIME");
    var n = num ? texto(num.value) : "";
    var campo = num && (num.closest(".vf-field") || num.parentNode);
    var escondido = !!(campo && campo.hasAttribute && campo.hasAttribute("hidden"));
    var qtd = Math.floor(Number(n));
    if (n && Number.isFinite(qtd) && qtd >= 1 && !escondido) {
      var unid = document.querySelector(".cam-st-tempo-unid");
      var un = unid ? texto(unid.value) : "dias";
      var plural = un === "meses" ? "meses" : un === "anos" ? "anos" : "dias";
      var rotulo = qtd === 1 ? (plural === "meses" ? "mês" : plural === "anos" ? "ano" : "dia") : plural;
      partes.push(qtd + " " + rotulo);
    }
    return partes.join(" · ");
  }

  function numeroPtBr(v, casas) {
    var n = Number(v);
    if (!Number.isFinite(n)) return "";
    return n.toLocaleString("pt-BR", { maximumFractionDigits: casas == null ? 3 : casas });
  }

  function textoEmbalagemSug(item) {
    if (!item) return "";
    var vals = [item.comprimento, item.largura, item.altura, item.peso];
    if (!vals.every(function (v) { return v != null && v !== "" && Number.isFinite(Number(v)); })) return "";
    return numeroPtBr(item.comprimento, 2) + " × " + numeroPtBr(item.largura, 2) + " × " + numeroPtBr(item.altura, 2) +
      " cm · " + numeroPtBr(item.peso, 3) + " kg";
  }

  function textoAtributoSug(item) {
    return texto(item && (item.value_name || item.value_id));
  }

  function embalagemIgualAtual(item) {
    if (!item) return false;
    var pares = [
      ["cam-embalagem-comprimento", item.comprimento],
      ["cam-embalagem-largura", item.largura],
      ["cam-embalagem-altura", item.altura],
      ["cam-embalagem-peso", item.peso]
    ];
    return pares.every(function (p) {
      var input = el(p[0]);
      if (!input) return false;
      var raw = texto(input.value).replace(",", ".");
      if (raw === "") return false;
      var a = Number(raw);
      var b = Number(p[1]);
      return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.0005;
    });
  }

  function aplicarSugestaoEmbalagem(item) {
    var pares = [
      ["cam-embalagem-comprimento", item.comprimento],
      ["cam-embalagem-largura", item.largura],
      ["cam-embalagem-altura", item.altura],
      ["cam-embalagem-peso", item.peso]
    ];
    pares.forEach(function (p) {
      var input = el(p[0]);
      if (!input) return;
      var n = Number(p[1]);
      if (!Number.isFinite(n)) return;
      input.value = numeroLimpo(n, 3);
      dispararMudanca(input);
    });
  }

  function lerMedidaSugestao(valor) {
    var m = texto(valor).match(/^(-?\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)?\s*$/);
    if (!m) return null;
    var n = Number(m[1].replace(",", "."));
    if (!Number.isFinite(n)) return null;
    return { number: n, unit: m[2] ? m[2].toLowerCase() : "" };
  }

  function opcaoUnidadeSug(unitSel, unidade) {
    if (!unitSel) return null;
    if (!unidade) return unitSel.options[unitSel.selectedIndex] || null;
    var alvo = normalizarUnidade(unidade);
    return Array.prototype.slice.call(unitSel.options).find(function (o) {
      return normalizarUnidade(o.value) === alvo || normalizarUnidade(o.textContent) === alvo;
    }) || null;
  }

  function numberUnitIgualAtual(controle, unitSel, medida) {
    var raw = texto(controle.value).replace(",", ".");
    if (raw === "") return false;
    var atual = Number(raw);
    if (!Number.isFinite(atual) || Math.abs(atual - medida.number) > 0.0005) return false;
    if (!unitSel) return true;
    var opt = opcaoUnidadeSug(unitSel, medida.unit);
    return !!opt && opt.value === unitSel.value;
  }

  function montarBlocoSugestoes(campo, attrId, itens) {
    if (!itens || !itens.length) return null;
    var bloco = document.createElement("div");
    bloco.className = "cam-sug";
    bloco.setAttribute("data-campo", campo);
    if (attrId) bloco.setAttribute("data-attr-id", attrId);
    var rotulo = document.createElement("span");
    rotulo.className = "cam-sug__label";
    rotulo.textContent = "Já usado nesta categoria";
    bloco.appendChild(rotulo);
    var lista = document.createElement("div");
    lista.className = "cam-sug__chips";
    itens.forEach(function (item, idx) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "cam-sug__chip" + (idx === 0 ? " is-first" : "");
      chip.textContent = item.texto + " · " + item.n + "×";
      chip.addEventListener("click", function () {
        if (somenteLeitura() || CAM.conflito) return;
        item.aplicar();
      });
      lista.appendChild(chip);
    });
    bloco.appendChild(lista);
    return bloco;
  }

  function sugestoesDoCampo(campo) {
    var campos = CAM.sugestoes && CAM.sugestoes.campos;
    var lista = campos && campos[campo];
    return Array.isArray(lista) ? lista : [];
  }

  function renderSugestoes() {
    removerSugestoes();
    if (!CAM.sugestoes || !CAM.sugestoes.campos || somenteLeitura() || CAM.conflito) return;

    var condItens = [];
    sugestoesDoCampo("condition").forEach(function (item) {
      if (!item) return;
      var valor = texto(item.valor);
      var rotulo = textoCondicaoSug(valor);
      if (!rotulo || normalizeSaleTermName(valor) === normalizeSaleTermName(el("cam-condition").value)) return;
      condItens.push({
        texto: rotulo,
        n: item.n,
        aplicar: function () {
          var controle = el("cam-condition");
          if (!controle) return;
          controle.value = valor;
          dispararMudanca(controle);
        }
      });
    });
    var blocoCond = montarBlocoSugestoes("condition", null, condItens.slice(0, 5));
    if (blocoCond) {
      var ctlCond = el("cam-condition");
      if (ctlCond && ctlCond.parentNode) ctlCond.insertAdjacentElement("afterend", blocoCond);
    }

    var ltItens = [];
    sugestoesDoCampo("listing_type_id").forEach(function (item) {
      if (!item) return;
      var valor = texto(item.valor);
      if (!valor) return;
      var radio = Array.prototype.slice.call(document.querySelectorAll('input[name="cam-listing-type"]')).find(function (r) {
        return r && r.value === valor;
      });
      if (!radio || radio.checked) return;
      ltItens.push({
        texto: textoTipoAnuncioSug(valor),
        n: item.n,
        aplicar: function () {
          var r = Array.prototype.slice.call(document.querySelectorAll('input[name="cam-listing-type"]')).find(function (x) {
            return x && x.value === valor;
          });
          if (!r || r.disabled) return;
          r.checked = true;
          dispararMudanca(r);
        }
      });
    });
    var blocoLt = montarBlocoSugestoes("listing_type_id", null, ltItens.slice(0, 5));
    if (blocoLt) {
      var gridLt = el("cam-listing-type");
      if (gridLt) gridLt.insertAdjacentElement("afterend", blocoLt);
    }

    var freteItens = [];
    sugestoesDoCampo("frete").forEach(function (item) {
      if (!item) return;
      var valor = texto(item.valor);
      var radio = valor === "gratis" ? el("cam-frete-gratis") : valor === "comprador" ? el("cam-frete-comprador") : null;
      if (!radio || radio.checked) return;
      freteItens.push({
        texto: textoFreteSug(valor),
        n: item.n,
        aplicar: function () {
          var r = valor === "gratis" ? el("cam-frete-gratis") : el("cam-frete-comprador");
          if (!r || r.disabled) return;
          r.checked = true;
          dispararMudanca(r);
        }
      });
    });
    var blocoFrete = montarBlocoSugestoes("frete", null, freteItens.slice(0, 5));
    if (blocoFrete) {
      var gridFrete = el("cam-frete");
      if (gridFrete) gridFrete.insertAdjacentElement("afterend", blocoFrete);
    }

    var boxSale = el("cam-sale-terms");
    var gridSale = boxSale ? boxSale.querySelector(".cam-sale-grid") : null;
    if (gridSale) {
      var garantiaAtual = normalizeSaleTermName(textoGarantiaAtual());
      var garantiaItens = [];
      sugestoesDoCampo("garantia").forEach(function (item) {
        if (!item) return;
        var rotulo = textoGarantiaSug(item);
        if (!rotulo) return;
        if (garantiaAtual && normalizeSaleTermName(rotulo) === garantiaAtual) return;
        garantiaItens.push({
          texto: rotulo,
          n: item.n,
          aplicar: function () {
            var vals = [];
            if (item.tipo) vals.push({ id: "WARRANTY_TYPE", value_id: item.tipo.value_id, value_name: item.tipo.value_name });
            if (item.tempo) vals.push({ id: "WARRANTY_TIME", value_id: item.tempo.value_id, value_name: item.tempo.value_name });
            aplicarValoresSaleTerms(vals);
            var alvo = el("cam-sale-terms");
            if (alvo) dispararMudanca(alvo);
          }
        });
      });
      var blocoGarantia = montarBlocoSugestoes("garantia", null, garantiaItens.slice(0, 5));
      if (blocoGarantia) gridSale.insertAdjacentElement("afterend", blocoGarantia);
    }

    var boxEmb = el("cam-embalagem-box");
    if (boxEmb && !boxEmb.hidden) {
      var embItens = [];
      sugestoesDoCampo("embalagem").forEach(function (item) {
        if (!item) return;
        var rotulo = textoEmbalagemSug(item);
        if (!rotulo || embalagemIgualAtual(item)) return;
        embItens.push({
          texto: rotulo,
          n: item.n,
          aplicar: function () { aplicarSugestaoEmbalagem(item); }
        });
      });
      var blocoEmb = montarBlocoSugestoes("embalagem", null, embItens.slice(0, 5));
      if (blocoEmb) {
        var camposEmb = boxEmb.querySelector(".cam-embalagem-campos");
        if (camposEmb) camposEmb.insertAdjacentElement("afterend", blocoEmb);
        else boxEmb.appendChild(blocoEmb);
      }
    }

    var attrsSug = CAM.sugestoes.campos.atributos;
    if (attrsSug && typeof attrsSug === "object") {
      Array.prototype.slice.call(document.querySelectorAll("#cam-attrs .cam-attr-field")).forEach(function (field) {
        var attrId = field.getAttribute("data-attr-id") || "";
        var lista = Array.isArray(attrsSug[attrId]) ? attrsSug[attrId] : null;
        if (!attrId || !lista || !lista.length) return;
        var controle = field.querySelector(".cam-attr-input");
        if (!controle) return;
        var mode = controle.getAttribute("data-mode") || "string";
        var unitSel = field.querySelector(".cam-attr-unit");
        var itens = [];
        lista.forEach(function (item) {
          if (!item) return;
          var rotulo = textoAtributoSug(item);
          if (!rotulo) return;
          if (mode === "list") {
            if (item.value_id == null || item.value_id === "") return;
            var valorId = String(item.value_id);
            var opt = Array.prototype.slice.call(controle.options || []).find(function (o) { return o.value === valorId; });
            if (!opt || controle.value === opt.value) return;
            itens.push({
              texto: rotulo,
              n: item.n,
              aplicar: function () {
                var o = Array.prototype.slice.call(controle.options || []).find(function (x) { return x.value === valorId; });
                if (!o) return;
                controle.value = o.value;
                dispararMudanca(controle);
              }
            });
          } else if (mode === "number_unit") {
            var medida = lerMedidaSugestao(rotulo);
            if (!medida) return;
            var unidOpt = opcaoUnidadeSug(unitSel, medida.unit);
            if (unitSel && !unidOpt) return;
            if (numberUnitIgualAtual(controle, unitSel, medida)) return;
            itens.push({
              texto: rotulo,
              n: item.n,
              aplicar: function () {
                controle.value = numeroLimpo(medida.number, 6);
                if (unitSel && unidOpt) unitSel.value = unidOpt.value;
                dispararMudanca(controle);
                if (unitSel && unidOpt) unitSel.dispatchEvent(new Event("change", { bubbles: true }));
              }
            });
          } else {
            if (normalizeSaleTermName(controle.value) === normalizeSaleTermName(rotulo)) return;
            itens.push({
              texto: rotulo,
              n: item.n,
              aplicar: function () {
                controle.value = rotulo;
                dispararMudanca(controle);
              }
            });
          }
        });
        var blocoAttr = montarBlocoSugestoes("atributo", attrId, itens.slice(0, 5));
        if (!blocoAttr) return;
        var alvoAttr = (controle.closest && controle.closest(".cam-attr-unit-row")) || controle;
        if (alvoAttr && alvoAttr.parentNode) alvoAttr.insertAdjacentElement("afterend", blocoAttr);
      });
    }
  }

  function invalidarSugestoes() {
    CAM.sugestoesSeq += 1;
    CAM.sugestoes = null;
    renderSugestoes();
  }

  async function carregarSugestoes() {
    var seq = ++CAM.sugestoesSeq;
    var categoria = CAM.categoryId;
    var rascunho = CAM.rascunho;
    CAM.sugestoes = null;
    renderSugestoes();
    if (!categoria || !rascunho || somenteLeitura()) return;
    var rid = rascunho.id;
    var caminho = "/anuncios-meli/criacao/sugestoes?" + qsCliente() +
      "&category_id=" + encodeURIComponent(categoria) +
      (rid != null && rid !== "" ? "&rascunho=" + encodeURIComponent(rid) : "");
    var resp = await api(caminho);
    if (seq !== CAM.sugestoesSeq || categoria !== CAM.categoryId) return;
    if (!CAM.rascunho || CAM.rascunho.id !== rid) return;
    if (somenteLeitura() || CAM.conflito) return;
    if (!resp.ok || !resp.data || !resp.data.ok) {
      CAM.sugestoes = null;
      renderSugestoes();
      return;
    }
    CAM.sugestoes = resp.data;
    renderSugestoes();
  }

  // ─── Categoria ─────────────────────────────────────────────────────────────
  function mostrarCategoriaSelecionada() {
    var sel = el("cam-category-selected");
    if (!CAM.categoryId) {
      sel.textContent = "Nenhuma categoria selecionada";
      sel.className = "vf-field__hint cam-cat-selected";
      return;
    }
    sel.textContent = (CAM.categoryName || "Categoria") + " (" + CAM.categoryId + ")";
    sel.className = "vf-field__hint cam-cat-selected is-set";
  }

  async function buscarCategorias() {
    var q = texto(el("cam-category-q").value);
    var box = el("cam-category-results");
    if (q.length < 2) {
      toast("Digite ao menos 2 letras.");
      return;
    }
    box.hidden = false;
    box.innerHTML = emptyState("Buscando categorias...", true);
    var resp = await api("/anuncios-meli/criacao/categorias?" + qsCliente() + "&q=" + encodeURIComponent(q) + qsClienteConta());
    if (!resp.ok || !resp.data || !resp.data.ok) {
      box.innerHTML = emptyState((resp.data && resp.data.motivo) || "Falha ao buscar.");
      return;
    }
    var cats = resp.data.categorias || [];
    if (!cats.length) {
      box.innerHTML = emptyState("Nenhuma categoria encontrada.");
      return;
    }
    box.innerHTML = cats.map(function (c) {
      return '<button type="button" class="cam-cat-item" role="option" data-id="' + escapeHtml(c.category_id) +
        '" data-name="' + escapeHtml(c.category_name) + '"><strong>' + escapeHtml(c.category_name) + "</strong><span>" +
        escapeHtml(c.category_id) + (c.domain_name ? " · " + escapeHtml(c.domain_name) : "") + "</span></button>";
    }).join("");
  }

  async function selecionarCategoria(categoryId, categoryName) {
    var mudou = categoryId !== CAM.categoryId;
    CAM.categoryId = categoryId;
    CAM.categoryName = categoryName;
    invalidarSugestoes();
    el("cam-category-results").hidden = true;
    el("cam-category-q").value = "";
    mostrarCategoriaSelecionada();
    if (mudou) {
      // Atributos de outra categoria não servem; os que existirem nas duas
      // continuam preenchidos.
      var anteriores = coletarAtributos();
      var termosAnteriores = coletarSaleTerms();
      await Promise.all([carregarAtributos(categoryId, anteriores), carregarSaleTerms(categoryId, termosAnteriores)]);
    }
    agendarOpcoesVenda();
    agendarSalvar();
    carregarSugestoes();
  }

  function normalizarUnidade(v) {
    return String(v == null ? "" : v).toLowerCase().replace(/[^a-z]/g, "");
  }

  function lerMedidaAtributo(attr, unidadePadrao) {
    if (!attr) return null;
    var num = null;
    var unit = "";
    if (attr.value_struct && attr.value_struct.number != null) {
      num = Number(attr.value_struct.number);
      unit = normalizarUnidade(attr.value_struct.unit);
    }
    if (num == null || !Number.isFinite(num)) {
      var m = texto(attr.value_name).match(/^\s*(-?\d+(?:[.,]\d+)?)\s*([a-zA-Z]*)/);
      if (!m) return null;
      num = Number(m[1].replace(",", "."));
      unit = normalizarUnidade(m[2]);
    }
    if (!Number.isFinite(num)) return null;
    if (!unit) unit = normalizarUnidade(unidadePadrao);
    return { number: num, unit: unit };
  }

  function medidaEmCm(attr) {
    var medida = lerMedidaAtributo(attr, "cm");
    if (!medida) return null;
    var n = medida.number;
    if (medida.unit === "mm") n = n / 10;
    else if (medida.unit === "m") n = n * 100;
    return Number.isFinite(n) ? n : null;
  }

  function medidaEmG(attr) {
    var medida = lerMedidaAtributo(attr, "g");
    if (!medida) return null;
    var n = medida.number;
    if (medida.unit === "kg") n = n * 1000;
    return Number.isFinite(n) ? n : null;
  }

  function numeroLimpo(n, casas) {
    if (n == null || !Number.isFinite(n)) return "";
    return String(Number(Number(n).toFixed(casas == null ? 3 : casas)));
  }

  function atualizarAvisoEmbalagem() {
    var aviso = el("cam-embalagem-aviso");
    if (!aviso) return;
    var vals = {};
    var completo = CAMPOS_EMBALAGEM.every(function (campo) {
      var input = el(campo.elId);
      var raw = input ? texto(input.value).replace(",", ".") : "";
      vals[campo.attrId] = raw;
      var n = Number(raw);
      return raw !== "" && Number.isFinite(n) && n > 0;
    });
    if (!completo) {
      aviso.textContent = "Informe as medidas da embalagem para o Mercado Livre cobrar o frete certo.";
      return;
    }
    var c = Number(vals.SELLER_PACKAGE_LENGTH);
    var l = Number(vals.SELLER_PACKAGE_WIDTH);
    var a = Number(vals.SELLER_PACKAGE_HEIGHT);
    var kg = Number(vals.SELLER_PACKAGE_WEIGHT);
    var dim = function (n) { return n.toLocaleString("pt-BR", { maximumFractionDigits: 2 }); };
    var peso = kg.toLocaleString("pt-BR", { maximumFractionDigits: 3 });
    aviso.textContent = "Custo calculado para um pacote de " + dim(c) + "x" + dim(l) + "x" + dim(a) +
      " cm e até " + peso + " kg. Medida errada é frete errado em cada venda.";
  }

  function limparEmbalagem() {
    CAMPOS_EMBALAGEM.forEach(function (campo) {
      var input = el(campo.elId);
      if (input) input.value = "";
    });
    atualizarAvisoEmbalagem();
  }

  function preencherEmbalagem(valores) {
    var porId = {};
    (Array.isArray(valores) ? valores : []).forEach(function (a) {
      if (a && a.id) porId[String(a.id).trim().toUpperCase()] = a;
    });
    CAMPOS_EMBALAGEM.forEach(function (campo) {
      var input = el(campo.elId);
      if (!input) return;
      var attr = porId[campo.attrId];
      if (campo.attrId === "SELLER_PACKAGE_WEIGHT") {
        var g = medidaEmG(attr);
        input.value = g != null ? numeroLimpo(g / 1000, 3) : "";
      } else {
        var cm = medidaEmCm(attr);
        input.value = cm != null ? numeroLimpo(cm, 2) : "";
      }
    });
    atualizarAvisoEmbalagem();
  }

  function coletarEmbalagemAtributos() {
    var out = [];
    CAMPOS_EMBALAGEM.forEach(function (campo) {
      var input = el(campo.elId);
      if (!input) return;
      var raw = texto(input.value).replace(",", ".");
      var n = Number(raw);
      if (raw === "" || !Number.isFinite(n) || n <= 0) return;
      if (campo.attrId === "SELLER_PACKAGE_WEIGHT") {
        var g = Math.round(n * 1000);
        if (g < 1) return;
        out.push({ id: campo.attrId, value_name: g + " g", value_struct: { number: g, unit: "g" } });
      } else {
        var cm = Math.round(n * 100) / 100;
        out.push({ id: campo.attrId, value_name: numeroLimpo(cm, 2) + " cm", value_struct: { number: cm, unit: "cm" } });
      }
    });
    return out;
  }

  async function carregarAtributos(categoryId, valores) {
    var box = el("cam-attrs");
    box.innerHTML = emptyState("Carregando a ficha técnica...", true);
    CAM.attrsCarregados = false;
    var resp = await api("/anuncios-meli/criacao/categorias/" + encodeURIComponent(categoryId) + "/atributos?" + qsCliente() + qsClienteConta());
    if (categoryId !== CAM.categoryId) return;
    if (!resp.ok || !resp.data || !resp.data.ok) {
      box.innerHTML = emptyState((resp.data && resp.data.motivo) || "Não foi possível carregar a ficha técnica. Os valores salvos continuam no rascunho.");
      CAM.attrsForm = null;
      return;
    }
    var atributos = resp.data.atributos || [];
    CAM.attrsForm = window.DynamicAttributesForm.mount(box, {
      atributos: atributos,
      valoresIniciais: valoresIniciaisAtributos(valores),
      excluirIds: EMBALAGEM,
    });
    CAM.attrsCarregados = true;
    CAM.atributosCategoria = atributos;
    var temEmbalagem = atributos.some(function (a) {
      return a && EMBALAGEM.indexOf(String(a.id || "").trim().toUpperCase()) >= 0;
    });
    el("cam-embalagem-box").hidden = !temEmbalagem;
    preencherEmbalagem(valores);
    renderSugestoes();
    if (!CAM.varEixos.length && CAM.variations.length) CAM.varEixos = eixosPadrao();
    renderVariations();
    if (somenteLeitura()) aplicarSomenteLeitura();
  }

  function coletarAtributos() {
    var embalagem = coletarEmbalagemAtributos();
    if (CAM.attrsForm && CAM.attrsCarregados) {
      var ficha = CAM.attrsForm.collect().filter(function (a) {
        return !(a && EMBALAGEM.indexOf(String(a.id || "").trim().toUpperCase()) >= 0);
      });
      return ficha.concat(embalagem);
    }
    var base = Array.isArray(CAM.dados.attributes) ? CAM.dados.attributes.slice() : [];
    if (!embalagem.length) return base;
    var substituidos = {};
    embalagem.forEach(function (a) { substituidos[String(a.id).trim().toUpperCase()] = true; });
    return base.filter(function (a) {
      return !(a && substituidos[String(a.id || "").trim().toUpperCase()]);
    }).concat(embalagem);
  }

  // ─── Garantia e condições (sale_terms) ─────────────────────────────────────
  var IDS_GARANTIA = { WARRANTY_TYPE: true, WARRANTY_TIME: true };

  function acharSaleTerm(terms, id) {
    var alvo = String(id).toUpperCase();
    return (terms || []).find(function (t) {
      return t && shouldRenderSaleTerm(t) && String(t.id || "").trim().toUpperCase() === alvo;
    }) || null;
  }

  function campoTipoGarantia(term) {
    var label = escapeHtml(term && term.name ? term.name : "Tipo de garantia") +
      (term && term.required ? ' <span class="vf-field__required">*</span>' : "");
    var control;
    if (term && Array.isArray(term.values) && term.values.length) {
      control = '<select class="vf-select cam-st-input cam-st-tipo" data-st-id="WARRANTY_TYPE" id="cam-st-WARRANTY_TYPE"><option value="">Selecione...</option>' +
        term.values.map(function (v) {
          return '<option value="' + escapeHtml(v.id) + '" data-name="' + escapeHtml(v.name) + '">' + escapeHtml(v.name) + "</option>";
        }).join("") + "</select>";
    } else {
      control = '<select id="cam-st-WARRANTY_TYPE" class="vf-select cam-st-input cam-st-tipo" data-st-id="WARRANTY_TYPE">' +
        '<option value="">Não informar</option><option value="name:Garantia do vendedor">Garantia do vendedor</option>' +
        '<option value="name:Garantia de fábrica">Garantia de fábrica</option><option value="name:Sem garantia">Sem garantia</option></select>';
    }
    return '<div class="vf-field"><label class="vf-field__label" for="cam-st-WARRANTY_TYPE">' + label + "</label>" + control + "</div>";
  }

  function campoTempoGarantia(term) {
    var label = escapeHtml(term && term.name ? term.name : "Tempo de garantia") +
      (term && term.required ? ' <span class="vf-field__required">*</span>' : "");
    return '<div class="vf-field cam-st-tempo-field"><label class="vf-field__label" for="cam-st-WARRANTY_TIME">' + label + "</label>" +
      '<div class="cam-st-tempo">' +
      '<input type="number" min="1" step="1" class="vf-input cam-st-tempo-num" id="cam-st-WARRANTY_TIME" data-st-id="WARRANTY_TIME" placeholder="Ex.: 90">' +
      '<select class="vf-select cam-st-tempo-unid" id="cam-st-WARRANTY_TIME-unid" aria-label="Unidade do tempo de garantia">' +
      '<option value="dias">dias</option><option value="meses">meses</option><option value="anos">anos</option>' +
      "</select></div></div>";
  }

  function syncGarantiaTempo() {
    var sel = el("cam-st-WARRANTY_TYPE");
    var num = el("cam-st-WARRANTY_TIME");
    var unid = document.querySelector(".cam-st-tempo-unid");
    if (!num) return;
    var campo = num.closest(".vf-field") || num.parentNode;
    var opt = sel && sel.options[sel.selectedIndex];
    var nome = opt ? (opt.getAttribute("data-name") || opt.textContent || "") : "";
    var semGarantia = normalizeSaleTermName(nome) === "sem garantia";
    if (campo) {
      if (semGarantia) campo.setAttribute("hidden", "");
      else campo.removeAttribute("hidden");
    }
    if (semGarantia) {
      num.value = "";
      if (unid) unid.value = "dias";
    }
  }

  function ajustarDoTempo(valor) {
    var raw = texto(valor);
    var num = el("cam-st-WARRANTY_TIME");
    var unid = document.querySelector(".cam-st-tempo-unid");
    if (!num) return;
    if (!raw) {
      num.value = "";
      if (unid) unid.value = "dias";
      return;
    }
    var m = raw.match(/^\s*(\d+)\s*(.*)$/);
    if (!m) {
      num.value = "";
      return;
    }
    num.value = m[1];
    if (!unid) return;
    var u = normalizeSaleTermName(m[2] || "");
    if (u.indexOf("mes") === 0) unid.value = "meses";
    else if (u.indexOf("ano") === 0) unid.value = "anos";
    else unid.value = "dias";
  }

  async function carregarSaleTerms(categoryId, valores) {
    var box = el("cam-sale-terms");
    box.innerHTML = emptyState("Carregando opções de garantia...", true);
    CAM.saleTermsCarregados = false;
    var resp = await api("/anuncios-meli/criacao/categorias/" + encodeURIComponent(categoryId) + "/sale-terms?" + qsCliente() + qsClienteConta());
    if (categoryId !== CAM.categoryId) return;
    var terms = resp.ok && resp.data && resp.data.ok ? resp.data.saleTerms || [] : [];
    box.innerHTML = '<div class="cam-sale-grid">' +
      campoTipoGarantia(acharSaleTerm(terms, "WARRANTY_TYPE")) +
      campoTempoGarantia(acharSaleTerm(terms, "WARRANTY_TIME")) +
      "</div>";
    aplicarValoresSaleTerms(valores);
    CAM.saleTermsCarregados = true;
    renderSugestoes();
    if (somenteLeitura()) aplicarSomenteLeitura();
  }

  function aplicarValoresSaleTerms(valores) {
    (Array.isArray(valores) ? valores : []).forEach(function (t) {
      if (!t || !t.id) return;
      var id = String(t.id).trim().toUpperCase();
      if (id === "WARRANTY_TYPE") {
        var input = el("cam-st-WARRANTY_TYPE");
        if (!input) return;
        var opts = Array.prototype.slice.call(input.options);
        var porId = t.value_id != null && opts.find(function (o) { return o.value === String(t.value_id); });
        var porNome = !porId && t.value_name && opts.find(function (o) {
          return o.value === "name:" + t.value_name || normalizeSaleTermName(o.textContent) === normalizeSaleTermName(t.value_name);
        });
        var escolhida = porId || porNome;
        if (escolhida) input.value = escolhida.value;
      } else if (id === "WARRANTY_TIME") {
        ajustarDoTempo(t.value_name);
      }
    });
    syncGarantiaTempo();
  }

  function coletarSaleTerms() {
    if (!CAM.saleTermsCarregados) {
      return (Array.isArray(CAM.dados.sale_terms) ? CAM.dados.sale_terms : []).filter(function (t) {
        return t && t.id && IDS_GARANTIA[String(t.id).trim().toUpperCase()];
      });
    }
    var out = [];
    var sel = el("cam-st-WARRANTY_TYPE");
    var raw = sel ? texto(sel.value) : "";
    if (raw) {
      if (raw.indexOf("name:") === 0) {
        out.push({ id: "WARRANTY_TYPE", value_name: raw.slice(5) });
      } else {
        var opt = sel.options[sel.selectedIndex];
        out.push({ id: "WARRANTY_TYPE", value_id: raw, value_name: opt ? opt.getAttribute("data-name") || opt.textContent : undefined });
      }
    }
    var num = el("cam-st-WARRANTY_TIME");
    var n = num ? texto(num.value) : "";
    var campo = num && (num.closest(".vf-field") || num.parentNode);
    var escondido = !!(campo && campo.hasAttribute && campo.hasAttribute("hidden"));
    var qtd = Math.floor(Number(n));
    if (n && Number.isFinite(qtd) && qtd >= 1 && !escondido) {
      var unid = document.querySelector(".cam-st-tempo-unid");
      var un = unid ? texto(unid.value) : "dias";
      var plural = un === "meses" ? "meses" : un === "anos" ? "anos" : "dias";
      var rotulo = qtd === 1 ? (plural === "meses" ? "mês" : plural === "anos" ? "ano" : "dia") : plural;
      out.push({ id: "WARRANTY_TIME", value_name: qtd + " " + rotulo });
    }
    return out;
  }

  // ─── Variações ─────────────────────────────────────────────────────────────
  // Cada variação: { id, attribute_combinations[{id,name,value_id,value_name}],
  // price, available_quantity, seller_custom_field, gtin, pictures[{source}] }.
  // Vazio em preço/estoque/fotos = usa o do anúncio principal. No modelo novo
  // do ML cada variação vira um anúncio da família (mesmo nome do produto).
  var EIXOS_PREFERIDOS = ["COLOR", "SIZE"];

  function novoIdVariacao() {
    return "v" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function descreverCombinacao(combos) {
    return (combos || []).filter(function (c) { return c && (texto(c.value_name) || texto(c.value_id)); })
      .map(function (c) { return texto(c.value_name) || texto(c.value_id); }).join(" · ");
  }

  function atributosDeVariacao() {
    return (CAM.atributosCategoria || []).filter(function (a) { return a && a.variationAttribute; });
  }

  function atributoPorId(id) {
    return (CAM.atributosCategoria || []).find(function (a) { return a && a.id === id; }) || null;
  }

  function eixosDasVariacoes(lista) {
    var ids = [];
    (lista || []).forEach(function (v) {
      (v.attribute_combinations || []).forEach(function (c) {
        if (c && c.id && ids.indexOf(c.id) < 0) ids.push(c.id);
      });
    });
    return ids;
  }

  function eixosPadrao() {
    var disp = atributosDeVariacao().map(function (a) { return a.id; });
    var pref = EIXOS_PREFERIDOS.filter(function (id) { return disp.indexOf(id) >= 0; });
    return pref.length ? pref.slice(0, 1) : disp.slice(0, 1);
  }

  function normNome(v) {
    return texto(v).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  }

  function comboDeTexto(attrId, valor, nomeProprio) {
    var nome = texto(valor);
    if (!nome) return null;
    var proprio = texto(nomeProprio);
    var attr = atributoPorId(attrId);
    var achado = attr && (attr.values || []).find(function (v) { return normNome(v.name) === normNome(nome); });
    var out = { id: attrId, name: attr ? attr.name : attrId };
    var base = achado ? achado.name : nome;
    if (achado && achado.id != null) out.value_id = String(achado.id);
    if (proprio && normNome(proprio) !== normNome(base)) {
      out.value_name = proprio;
      out.value_base_name = base;
    } else {
      out.value_name = base;
    }
    return out;
  }

  function valorDoEixo(v, attrId) {
    var c = (v.attribute_combinations || []).find(function (x) { return x && x.id === attrId; });
    if (!c) return "";
    return texto(c.value_base_name) || texto(c.value_name) || texto(c.value_id);
  }

  function nomeDoEixo(v, attrId) {
    var c = (v.attribute_combinations || []).find(function (x) { return x && x.id === attrId; });
    return c && texto(c.value_base_name) ? texto(c.value_name) : "";
  }

  function atualizarResumoVariacao(idx) {
    var card = el("cam-variations").querySelector('.cam-var-card[data-idx="' + idx + '"]');
    if (!card) return;
    var resumoEl = card.querySelector(".cam-var-resumo");
    if (!resumoEl) return;
    var combos = CAM.varEixos.map(function (id) {
      var chave = id.replace(/"/g, "");
      var input = card.querySelector('.cam-var-attr[data-attr="' + chave + '"]');
      var nomeInput = card.querySelector('.cam-var-nome[data-attr="' + chave + '"]');
      return comboDeTexto(id, input ? input.value : "", nomeInput ? nomeInput.value : "");
    }).filter(Boolean);
    resumoEl.textContent = descreverCombinacao(combos);
  }

  function publicadasDaFamilia() {
    var r = CAM.rascunho || {};
    return r.status === "rascunho" && Array.isArray(r.itens) ? r.itens.filter(function (i) { return i && i.item_id; }) : [];
  }

  function destruirVarFotos() {
    var insts = CAM.varFotos || {};
    Object.keys(insts).forEach(function (k) {
      var inst = insts[k];
      try {
        if (inst && typeof inst.destroy === "function") inst.destroy();
      } catch (e) { /* componente já removido */ }
    });
    CAM.varFotos = {};
  }

  var camCopiarMenu = null;

  function rotuloVariacaoCopia(v, idx) {
    return descreverCombinacao(v && v.attribute_combinations) || ("Variação " + (idx + 1));
  }

  function fotosDaVariacaoCopia(idx) {
    var inst = CAM.varFotos && CAM.varFotos[idx];
    if (inst && typeof inst.getPictures === "function") {
      var pics = inst.getPictures();
      return Array.isArray(pics) ? pics : [];
    }
    var v = CAM.variations && CAM.variations[idx];
    return v && Array.isArray(v.pictures) ? v.pictures : [];
  }

  function variacaoOcupadaCopia(idx) {
    var inst = CAM.varFotos && CAM.varFotos[idx];
    return !!(inst && typeof inst.isBusy === "function" && inst.isBusy());
  }

  function outraVariacaoTemFotosCopia(idx) {
    for (var i = 0; i < CAM.variations.length; i++) {
      if (i === idx) continue;
      if (fotosDaVariacaoCopia(i).length) return true;
    }
    return false;
  }

  function fecharMenuCopiarFotos() {
    if (!camCopiarMenu) return;
    var aberto = camCopiarMenu;
    camCopiarMenu = null;
    if (aberto.menu && aberto.menu.parentNode) aberto.menu.parentNode.removeChild(aberto.menu);
    if (aberto.btn && aberto.btn.setAttribute) aberto.btn.setAttribute("aria-expanded", "false");
  }

  function posicionarMenuCopiarFotos(menu, btn) {
    if (!menu || !btn || !menu.parentNode) return;
    var r = btn.getBoundingClientRect();
    var vw = document.documentElement.clientWidth || window.innerWidth || 0;
    var vh = document.documentElement.clientHeight || window.innerHeight || 0;
    var margem = 8;
    var gap = 6;
    menu.style.visibility = "hidden";
    menu.style.left = "0px";
    menu.style.top = "0px";
    menu.style.maxHeight = "";
    var mw = menu.offsetWidth;
    var mh = menu.offsetHeight;
    var left = r.right - mw;
    if (left < margem) left = margem;
    if (left + mw > vw - margem) left = Math.max(margem, vw - margem - mw);
    var top;
    if (r.bottom + gap + mh <= vh - margem) {
      top = r.bottom + gap;
    } else if (r.top - gap - mh >= margem && r.top - gap <= vh - margem) {
      top = r.top - gap - mh;
    } else {
      top = Math.min(vh - margem - mh, Math.max(margem, r.bottom + gap));
      if (top < margem) top = margem;
    }
    menu.style.left = Math.round(left) + "px";
    menu.style.top = Math.round(top) + "px";
    menu.style.visibility = "";
  }

  function abrirMenuCopiarFotos(idx, btn) {
    if (somenteLeitura() || CAM.conflito) return;
    if (CAM.variations.length < 2) return;
    fecharMenuCopiarFotos();
    syncVariationsFromDom();
    var menu = document.createElement("div");
    menu.className = "cam-var-copiar-menu";
    menu.id = "cam-var-copiar-menu-" + idx;
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", "Copiar fotos de");
    var primeiro = null;
    CAM.variations.forEach(function (v, i) {
      if (i === idx) return;
      var qtd = fotosDaVariacaoCopia(i).length;
      var op = document.createElement("button");
      op.type = "button";
      op.className = "cam-var-copiar-op";
      op.setAttribute("data-origem", String(i));
      op.textContent = rotuloVariacaoCopia(v, i) + " · " + (qtd ? (qtd === 1 ? "1 foto" : qtd + " fotos") : "sem fotos");
      if (!qtd) op.disabled = true;
      else if (!primeiro) primeiro = op;
      menu.appendChild(op);
    });
    document.body.appendChild(menu);
    btn.setAttribute("aria-expanded", "true");
    camCopiarMenu = { idx: idx, btn: btn, menu: menu };
    posicionarMenuCopiarFotos(menu, btn);
    menu.addEventListener("click", function (ev) {
      var op = ev.target && ev.target.closest ? ev.target.closest(".cam-var-copiar-op") : null;
      if (!op || op.disabled) return;
      ev.preventDefault();
      ev.stopPropagation();
      var origem = Number(op.getAttribute("data-origem"));
      fecharMenuCopiarFotos();
      if (btn && typeof btn.focus === "function") btn.focus();
      copiarFotosDeVariacao(idx, origem);
    });
    if (primeiro) primeiro.focus();
  }

  function atualizarBotoesCopiarFotos() {
    var box = el("cam-variations");
    if (!box) return;
    var botoes = box.querySelectorAll(".cam-var-copiar");
    var ocultar = somenteLeitura() || CAM.conflito;
    if (ocultar) fecharMenuCopiarFotos();
    Array.prototype.forEach.call(botoes, function (btn) {
      var idx = Number(btn.getAttribute("data-idx"));
      if (ocultar) {
        btn.hidden = true;
        btn.disabled = true;
        btn.removeAttribute("title");
        return;
      }
      btn.hidden = false;
      var tem = outraVariacaoTemFotosCopia(idx);
      btn.disabled = !tem;
      if (tem) btn.removeAttribute("title");
      else btn.setAttribute("title", "Nenhuma outra variação tem fotos");
    });
  }

  function acharIndiceVariacaoPorId(id) {
    for (var i = 0; i < CAM.variations.length; i++) {
      var v = CAM.variations[i];
      if (v && String(v.id) === String(id)) return i;
    }
    return -1;
  }

  async function copiarFotosDeVariacao(destinoIdx, origemIdx) {
    if (!CAM.rascunho || somenteLeitura() || CAM.conflito) return;
    var rascunhoId = CAM.rascunho.id;
    var dest = CAM.variations[destinoIdx];
    var orig = CAM.variations[origemIdx];
    if (!dest || !orig || destinoIdx === origemIdx) return;
    var destId = dest.id;
    var origId = orig.id;
    if (variacaoOcupadaCopia(destinoIdx) || variacaoOcupadaCopia(origemIdx)) {
      toast("Aguarde o envio das fotos terminar.", "warning");
      return;
    }
    var destinoFotos = fotosDaVariacaoCopia(destinoIdx);
    if (!fotosDaVariacaoCopia(origemIdx).length) return;
    if (destinoFotos.length) {
      var ok = true;
      if (window.VF && typeof window.VF.confirm === "function") {
        ok = await window.VF.confirm({
          title: "Substituir fotos?",
          message: "Substituir as " + destinoFotos.length + " foto(s) desta variação pelas da escolhida?",
          confirmLabel: "Substituir",
          cancelLabel: "Manter",
        });
      }
      if (!ok) return;
    }
    if (!CAM.rascunho || CAM.rascunho.id !== rascunhoId) return;
    if (somenteLeitura() || CAM.conflito) return;
    syncVariationsFromDom();
    var di = acharIndiceVariacaoPorId(destId);
    var oi = acharIndiceVariacaoPorId(origId);
    if (di < 0 || oi < 0 || di === oi) return;
    if (variacaoOcupadaCopia(di) || variacaoOcupadaCopia(oi)) {
      toast("Aguarde o envio das fotos terminar.", "warning");
      return;
    }
    var origemFotos = fotosDaVariacaoCopia(oi);
    if (!origemFotos.length) return;
    var copia = origemFotos.slice(0, 10).map(function (p) {
      if (!p || typeof p !== "object") return null;
      if (p.id != null && p.url != null) return { id: p.id, url: p.url };
      if (p.source != null) return { source: p.source };
      return null;
    }).filter(Boolean);
    if (!copia.length) return;
    if (!CAM.varFotos || !CAM.varFotos[di] || typeof CAM.varFotos[di].setPictures !== "function") return;
    var rotulo = rotuloVariacaoCopia(CAM.variations[oi], oi);
    CAM.variations[di].picture_ids = undefined;
    CAM.varFotos[di].setPictures(copia);
    toast("Fotos copiadas de " + rotulo, "success");
    var btnDest = el("cam-variations").querySelector('.cam-var-copiar[data-idx="' + di + '"]');
    if (btnDest && typeof btnDest.focus === "function") btnDest.focus();
  }

  function montarVarFotos(box) {
    CAM.varFotos = {};
    CAM.variations.forEach(function (v, idx) {
      var cont = box.querySelector('.cam-var-fotos-box[data-idx="' + idx + '"]');
      if (!cont) return;
      var inst = window.ProductImagesForm.mount(cont, {
        uploadFn: uploadFoto,
        max: 10,
        compacto: true,
        rotuloVazio: "Vazio = usa as fotos do anúncio.",
        initial: Array.isArray(v.pictures) ? v.pictures : [],
        onError: function (msg) { toast(msg, "warning"); },
        onChange: function () {
          atualizarBotoesCopiarFotos();
          if (CAM.carregandoForm) return;
          agendarSalvar();
        },
      });
      if (inst) CAM.varFotos[idx] = inst;
    });
    atualizarBotoesCopiarFotos();
  }

  function renderVariations() {
    fecharMenuCopiarFotos();
    destruirVarFotos();
    var box = el("cam-variations");
    var addBtn = el("cam-var-add");
    var disponiveis = atributosDeVariacao();
    var temCategoria = !!CAM.categoryId;
    addBtn.hidden = !temCategoria || (CAM.attrsCarregados && !disponiveis.length && !CAM.variations.length);
    if (!temCategoria) {
      box.innerHTML = emptyState("Escolha a categoria para ver o que pode variar (cor, tamanho…).");
      return;
    }
    if (CAM.attrsCarregados && !disponiveis.length && !CAM.variations.length) {
      box.innerHTML = emptyState("Esta categoria não tem atributos de variação no Mercado Livre. O anúncio sai como produto único.");
      return;
    }
    if (!CAM.variations.length) {
      box.innerHTML = emptyState(modeloUP()
        ? "Nenhuma variação. Adicione uma para cada cor, tamanho etc.: cada uma vira um anúncio da mesma família."
        : "Nenhuma variação. O anúncio sai como produto único.");
      return;
    }

    var html = "";
    var publicadas = publicadasDaFamilia();
    if (publicadas.length) {
      html += '<div class="vf-alert is-info cam-var-aviso">' + publicadas.length + " de " + CAM.variations.length +
        " variações já estão no Mercado Livre (" + publicadas.map(function (i) { return escapeHtml(i.item_id); }).join(", ") +
        "). Ao publicar de novo, só as que faltam são enviadas.</div>";
    }
    // O que muda entre as variações (os atributos de variação da categoria).
    var eixosHtml = disponiveis.map(function (a) {
      var marcado = CAM.varEixos.indexOf(a.id) >= 0;
      return '<label class="cam-var-eixo"><input type="checkbox" class="cam-var-eixo-input" value="' + escapeHtml(a.id) + '"' +
        (marcado ? " checked" : "") + "> " + escapeHtml(a.name || a.id) + "</label>";
    }).join("");
    // Eixos de um rascunho antigo que a categoria (ou o ML agora) não listou.
    CAM.varEixos.forEach(function (id) {
      if (disponiveis.some(function (a) { return a.id === id; })) return;
      eixosHtml += '<label class="cam-var-eixo"><input type="checkbox" class="cam-var-eixo-input" value="' + escapeHtml(id) + '" checked> ' + escapeHtml(id) + "</label>";
    });
    if (eixosHtml) {
      html += '<fieldset class="cam-var-eixos"><legend class="vf-field__label">O que muda entre as variações</legend><div class="cam-var-eixos-lista">' + eixosHtml + "</div></fieldset>";
    }
    // Sugestões de valor (o ML aceita texto livre na maioria).
    CAM.varEixos.forEach(function (id) {
      var attr = atributoPorId(id);
      if (!attr || !(attr.values || []).length) return;
      html += '<datalist id="cam-var-dl-' + escapeHtml(id) + '">' +
        attr.values.map(function (v) { return '<option value="' + escapeHtml(v.name) + '"></option>'; }).join("") + "</datalist>";
    });
    var temGtin = !!atributoPorId("GTIN");
    var precoBase = el("cam-price").value;
    var qtdBase = el("cam-qty").value;
    var publicadasPorChave = {};
    publicadas.forEach(function (i) { publicadasPorChave[i.chave] = i; });

    html += CAM.variations.map(function (v, idx) {
      var resumo = descreverCombinacao(v.attribute_combinations);
      var pub = publicadasPorChave[v.id];
      var campos = CAM.varEixos.map(function (id) {
        var attr = atributoPorId(id);
        var fid = "cam-var-" + idx + "-" + id;
        var nid = "cam-var-nome-" + idx + "-" + id;
        var lista = attr && (attr.values || []).length ? ' list="cam-var-dl-' + escapeHtml(id) + '"' : "";
        return '<div class="vf-field"><label class="vf-field__label" for="' + escapeHtml(fid) + '">' + escapeHtml(attr ? attr.name : id) + ' <span class="vf-field__required">*</span></label>' +
          '<input type="text" class="vf-input cam-var-attr" id="' + escapeHtml(fid) + '" data-idx="' + idx + '" data-attr="' + escapeHtml(id) + '"' + lista +
          ' value="' + escapeHtml(valorDoEixo(v, id)) + '" autocomplete="off"></div>' +
          '<div class="vf-field"><label class="vf-field__label" for="' + escapeHtml(nid) + '">Nome da variação</label>' +
          '<input type="text" class="vf-input cam-var-nome" id="' + escapeHtml(nid) + '" data-idx="' + idx + '" data-attr="' + escapeHtml(id) + '" placeholder="Ex.: Azul petróleo" value="' + escapeHtml(nomeDoEixo(v, id)) + '" autocomplete="off"></div>';
      }).join("");
      return '<div class="cam-var-card" data-idx="' + idx + '">' +
        '<div class="cam-var-head"><span>Variação ' + (idx + 1) + ' <span class="cam-var-resumo">' + escapeHtml(resumo) + "</span>" +
        (pub ? ' <span class="vf-tag is-success">' + escapeHtml(pub.item_id) + "</span>" : "") +
        '</span><button type="button" class="vf-btn vf-btn--ghost vf-btn--sm cam-var-remove" data-idx="' + idx + '"' + (pub ? " disabled title=\"Já publicada no Mercado Livre\"" : "") + ">Remover</button></div>" +
        '<div class="cam-grid-3">' + campos +
        '<div class="vf-field"><label class="vf-field__label" for="cam-var-price-' + idx + '">Preço</label><div class="vf-input-group"><span class="vf-input-prefix">R$</span>' +
        '<input type="number" class="vf-input num cam-var-price" id="cam-var-price-' + idx + '" data-idx="' + idx + '" min="0.01" step="0.01" placeholder="' + escapeHtml(precoBase || "Igual ao principal") + '" value="' + escapeHtml(v.price != null ? v.price : "") + '"></div></div>' +
        '<div class="vf-field"><label class="vf-field__label" for="cam-var-qty-' + idx + '">Estoque</label>' +
        '<input type="number" class="vf-input num cam-var-qty" id="cam-var-qty-' + idx + '" data-idx="' + idx + '" min="0" step="1" placeholder="' + escapeHtml(qtdBase || "Igual ao principal") + '" value="' + escapeHtml(v.available_quantity != null ? v.available_quantity : "") + '"></div>' +
        '<div class="vf-field"><label class="vf-field__label" for="cam-var-sku-' + idx + '">SKU</label>' +
        '<input type="text" class="vf-input vf-mono cam-var-sku" id="cam-var-sku-' + idx + '" data-idx="' + idx + '" autocomplete="off" value="' + escapeHtml(v.seller_custom_field || "") + '"></div>' +
        (temGtin ? '<div class="vf-field"><label class="vf-field__label" for="cam-var-gtin-' + idx + '">Código de barras (EAN)</label>' +
          '<input type="text" class="vf-input vf-mono cam-var-gtin" id="cam-var-gtin-' + idx + '" data-idx="' + idx + '" inputmode="numeric" autocomplete="off" value="' + escapeHtml(v.gtin || "") + '"></div>' : "") +
        "</div>" +
        '<div class="vf-field cam-var-fotos"><div class="cam-var-fotos-head"><span class="vf-field__label">Fotos desta variação</span>' +
        (CAM.variations.length > 1 ? '<button type="button" class="vf-btn vf-btn--ghost vf-btn--sm cam-var-copiar" data-idx="' + idx + '" aria-expanded="false" aria-controls="cam-var-copiar-menu-' + idx + '">Copiar fotos de…</button>' : "") +
        '</div><div class="cam-var-fotos-box" data-idx="' + idx + '"></div></div>' +
        "</div>";
    }).join("");
    box.innerHTML = html;
    montarVarFotos(box);
    if (somenteLeitura()) aplicarSomenteLeitura();
    atualizarBotoesCopiarFotos();
  }

  function syncVariationsFromDom() {
    var box = el("cam-variations");
    if (!box.querySelector(".cam-var-card")) return;
    CAM.variations = CAM.variations.map(function (v, idx) {
      var q = function (cls) { return box.querySelector("." + cls + '[data-idx="' + idx + '"]'); };
      // Combinações: só dos eixos marcados; sem a ficha carregada, mantém as salvas.
      var combos = v.attribute_combinations || [];
      if (CAM.varEixos.length) {
        combos = CAM.varEixos.map(function (id) {
          var input = box.querySelector('.cam-var-attr[data-idx="' + idx + '"][data-attr="' + id.replace(/"/g, "") + '"]');
          if (!input) return (v.attribute_combinations || []).find(function (c) { return c && c.id === id; }) || null;
          var nomeInput = box.querySelector('.cam-var-nome[data-idx="' + idx + '"][data-attr="' + id.replace(/"/g, "") + '"]');
          return comboDeTexto(id, input.value, nomeInput ? nomeInput.value : "");
        }).filter(Boolean);
      }
      var priceEl = q("cam-var-price");
      var qtyEl = q("cam-var-qty");
      var skuEl = q("cam-var-sku");
      var gtinEl = q("cam-var-gtin");
      var fotos = CAM.varFotos && CAM.varFotos[idx] ? CAM.varFotos[idx].getPictures() : v.pictures || [];
      return {
        id: v.id || novoIdVariacao(),
        attribute_combinations: combos,
        price: priceEl ? numeroOuNull(priceEl.value) : v.price,
        available_quantity: qtyEl ? numeroOuNull(qtyEl.value) : v.available_quantity,
        seller_custom_field: skuEl ? texto(skuEl.value) : v.seller_custom_field,
        gtin: gtinEl ? texto(gtinEl.value).replace(/\s+/g, "") : v.gtin,
        pictures: fotos,
        picture_ids: v.picture_ids,
      };
    });
  }

  // Variação pronta para o rascunho (sem campos vazios).
  function variacaoParaDados(v) {
    var out = { id: v.id, attribute_combinations: v.attribute_combinations || [] };
    if (v.price != null) out.price = v.price;
    if (v.available_quantity != null) out.available_quantity = v.available_quantity;
    if (texto(v.seller_custom_field)) out.seller_custom_field = texto(v.seller_custom_field);
    if (texto(v.gtin)) out.gtin = texto(v.gtin);
    if (v.pictures && v.pictures.length) out.pictures = v.pictures;
    if (v.picture_ids && v.picture_ids.length) out.picture_ids = v.picture_ids;
    return out;
  }

  // ─── Preço de atacado ──────────────────────────────────────────────────────
  function syncWholesaleFromDom() {
    CAM.wholesaleRanges = CAM.wholesaleRanges.map(function (range, idx) {
      var q = document.querySelector('.cam-wholesale-qty[data-idx="' + idx + '"]');
      var p = document.querySelector('.cam-wholesale-price[data-idx="' + idx + '"]');
      return {
        quantidadeMinima: q ? numeroOuNull(q.value) : range.quantidadeMinima,
        precoUnitario: p ? numeroOuNull(p.value) : range.precoUnitario,
      };
    });
  }

  function renderWholesaleRanges() {
    var box = el("cam-wholesale-ranges");
    if (!CAM.wholesaleRanges.length) {
      box.innerHTML = emptyState("Nenhuma faixa. Adicione ao menos uma para usar preço de atacado.");
    } else {
      box.innerHTML = CAM.wholesaleRanges.map(function (range, idx) {
        return '<div class="cam-wholesale-row" data-idx="' + idx + '"><div class="cam-wholesale-row-title">Faixa ' + (idx + 1) + "</div>" +
          '<div class="vf-field"><label class="vf-field__label" for="cam-wholesale-qty-' + idx + '">A partir de (unidades)</label><input type="number" id="cam-wholesale-qty-' + idx +
          '" class="vf-input cam-wholesale-qty" data-idx="' + idx + '" min="2" step="1" value="' + escapeHtml(range.quantidadeMinima != null ? range.quantidadeMinima : "") + '" placeholder="Ex.: 10"></div>' +
          '<div class="vf-field"><label class="vf-field__label" for="cam-wholesale-price-' + idx + '">Preço por unidade</label><div class="vf-input-group"><span class="vf-input-prefix">R$</span><input type="number" id="cam-wholesale-price-' + idx +
          '" class="vf-input cam-wholesale-price" data-idx="' + idx + '" min="0.01" step="0.01" value="' + escapeHtml(range.precoUnitario != null ? range.precoUnitario : "") + '" placeholder="0,00"></div></div>' +
          '<button type="button" class="vf-btn vf-btn--ghost vf-btn--sm cam-wholesale-remove" data-idx="' + idx + '" aria-label="Remover faixa ' + (idx + 1) + '">Remover</button></div>';
      }).join("");
    }
    var add = el("cam-wholesale-add");
    add.disabled = CAM.wholesaleRanges.length >= 5 || somenteLeitura();
    add.textContent = CAM.wholesaleRanges.length >= 5 ? "Limite de 5 faixas" : "Adicionar faixa";
  }

  function collectWholesaleRanges() {
    syncWholesaleFromDom();
    return CAM.wholesaleRanges.slice().sort(function (a, b) {
      return (a.quantidadeMinima || 0) - (b.quantidadeMinima || 0);
    });
  }

  // ═══ Formulário → dados ════════════════════════════════════════════════════

  function coletarDados() {
    syncVariationsFromDom();
    var d = Object.assign({}, CAM.dados);
    var nome = texto(el("cam-title").value);
    if (modeloUP()) {
      d.family_name = nome;
      d.title = nome;
    } else {
      d.title = nome;
      if (d.family_name) delete d.family_name;
    }
    d.category_id = CAM.categoryId || undefined;
    d.category_name = CAM.categoryName || undefined;
    d.condition = el("cam-condition").value || "new";
    d.currency_id = "BRL";
    d.buying_mode = "buy_it_now";
    d.listing_type_id = tipoAnuncioEscolhido() || undefined;
    d.price = numeroOuNull(el("cam-price").value);
    d.available_quantity = numeroOuNull(el("cam-qty").value);
    d.custo = numeroOuNull(el("cam-custo").value);
    d.imposto_pct = numeroOuNull(el("cam-imposto").value);
    d.taxa_fixa = numeroOuNull(el("cam-taxa-fixa").value);
    d.frete = freteEscolhido();
    d.promocao = promocaoEscolhida() || undefined;
    var sku = texto(el("cam-sku").value);
    d.seller_custom_field = sku || undefined;
    if (contaMarca()) {
      var loja = el("cam-loja").value;
      d.official_store_id = loja ? Number(loja) || loja : undefined;
    }
    d.pictures = CAM.imagesForm ? CAM.imagesForm.getPictures() : d.pictures || [];
    d.attributes = coletarAtributos();
    if (CAM.attrsForm && CAM.attrsCarregados) {
      var req = CAM.attrsForm.getRequiredIds().slice();
      (CAM.atributosCategoria || []).forEach(function (a) {
        if (!a || !a.id) return;
        var aid = String(a.id).trim().toUpperCase();
        if (EMBALAGEM.indexOf(aid) < 0) return;
        if (a.tags && a.tags.read_only) return;
        if (req.indexOf(a.id) < 0) req.push(a.id);
      });
      d.requiredAttributeIds = req;
    }
    d.sale_terms = coletarSaleTerms();
    d.description = el("cam-description").value || "";
    var variacoes = CAM.variations.map(variacaoParaDados);
    d.variations = variacoes.length ? variacoes : undefined;
    d.precoAtacado = el("cam-wholesale-enabled").checked ? { habilitado: true, faixas: collectWholesaleRanges() } : undefined;
    Object.keys(d).forEach(function (k) {
      if (d[k] === undefined || d[k] === null) delete d[k];
    });
    return d;
  }

  function freteEscolhido() {
    var r = document.querySelector('input[name="cam-frete"]:checked');
    return r ? r.value : "comprador";
  }

  // ═══ Margem (cotada no ML) ═════════════════════════════════════════════════

  function formatPct(v) {
    return Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%";
  }

  function formatValor(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return "—";
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(n);
  }

  function tomMargem(pct) {
    if (pct == null) return "";
    if (pct < 0) return "is-danger";
    if (pct < 10) return "is-warning";
    return "is-success";
  }

  // Preços a cotar: o principal, o de cada variação e os da promoção.
  function precosParaMargem(d) {
    var base = numeroOuNull(d.price);
    var lista = [];
    if (base) lista.push(base);
    (d.variations || []).forEach(function (v) { if (numeroOuNull(v.price)) lista.push(Number(v.price)); });
    var promo = d.promocao && numeroOuNull(d.promocao.preco);
    if (promo) {
      lista.slice().forEach(function (p) { lista.push(base ? Math.round(p * (promo / base) * 100) / 100 : promo); });
    }
    return lista.filter(function (p, i) { return lista.indexOf(p) === i; });
  }

  function agendarMargem() {
    clearTimeout(CAM.margemTimer);
    CAM.margemTimer = setTimeout(calcularMargem, 700);
  }

  async function calcularMargem() {
    if (!CAM.rascunho) return;
    var d = coletarDados();
    var precos = precosParaMargem(d);
    var seq = ++CAM.margemSeq;
    if (!CAM.conta || !CAM.conta.tokenValido) {
      CAM.margem = { faltando: ["conta"], resultados: [] };
      renderMargem();
      return;
    }
    if (!precos.length || !d.category_id || !d.listing_type_id) {
      CAM.margem = { faltando: [!precos.length ? "preco" : !d.category_id ? "categoria" : "tipo_anuncio"], resultados: [] };
      renderMargem();
      return;
    }
    el("cam-margem").setAttribute("aria-busy", "true");
    var resp = await api("/anuncios-meli/criacao/margem", {
      method: "POST",
      body: {
        clienteSlug: CAM.clienteSlug,
        clienteContaId: CAM.contaMlId || undefined,
        category_id: d.category_id,
        listing_type_id: d.listing_type_id,
        frete: d.frete,
        condition: d.condition,
        attributes: d.attributes || [],
        custo: d.custo,
        imposto_pct: d.imposto_pct,
        taxa_fixa: d.taxa_fixa,
        precos: precos,
      },
    });
    if (seq !== CAM.margemSeq) return;
    el("cam-margem").removeAttribute("aria-busy");
    CAM.margem = resp.ok && resp.data && resp.data.ok
      ? resp.data
      : { erro: (resp.data && resp.data.motivo) || "Não foi possível calcular a margem agora.", resultados: [], faltando: [] };
    renderMargem();
  }

  var FALTA_TEXTO = {
    conta: "Conecte a conta do Mercado Livre para calcular a margem.",
    preco: "Informe o preço de venda para calcular a margem.",
    categoria: "Escolha a categoria para calcular a comissão.",
    tipo_anuncio: "Escolha Clássico ou Premium.",
    custo: "Informe o custo do produto para ver o lucro.",
    imposto: "Informe o imposto (%) para ver o lucro.",
    medidas_embalagem: "Informe as medidas da embalagem no bloco Frete.",
  };

  function resultadoDoPreco(preco) {
    var lista = (CAM.margem && CAM.margem.resultados) || [];
    var n = Math.round(Number(preco) * 100) / 100;
    return lista.find(function (r) { return Math.abs(r.preco - n) < 0.005; }) || null;
  }

  function htmlComposicao(r, titulo) {
    var linhas = [
      ["Preço de venda", formatValor(r.preco)],
      ["Comissão do ML" + (r.comissaoPct != null ? " (" + formatPct(r.comissaoPct) + (r.comissaoFixa ? " + " + formatValor(r.comissaoFixa) : "") + ")" : ""), r.comissao != null ? "− " + formatValor(r.comissao) : "—"],
      [r.freteGratis ? "Frete grátis (pago pelo vendedor)" : "Frete (pago pelo comprador)", r.frete != null ? (r.frete ? "− " + formatValor(r.frete) : formatValor(0)) : "—"],
      ["Imposto", r.imposto != null ? "− " + formatValor(r.imposto) : "—"],
      ["Custo do produto", r.custo != null ? "− " + formatValor(r.custo) : "—"],
    ];
    if (r.taxaFixa) linhas.push(["Outros custos", "− " + formatValor(r.taxaFixa)]);
    var tom = tomMargem(r.margemPct);
    return '<div class="cam-margem-card">' +
      (titulo ? '<p class="cam-margem-titulo">' + escapeHtml(titulo) + "</p>" : "") +
      '<dl class="cam-margem-linhas">' + linhas.map(function (l) {
        return "<div><dt>" + escapeHtml(l[0]) + "</dt><dd>" + escapeHtml(l[1]) + "</dd></div>";
      }).join("") + "</dl>" +
      '<div class="cam-margem-total ' + tom + '"><span>Lucro por venda <strong>' + escapeHtml(r.lucro != null ? formatValor(r.lucro) : "—") + "</strong></span>" +
      '<span class="cam-margem-pct">' + escapeHtml(r.margemPct != null ? formatPct(r.margemPct) : "—") + "</span></div>" +
      (r.freteObrigatorio && freteEscolhido() === "comprador" ? '<p class="vf-field__hint">Acima de R$ 79 o Mercado Livre obriga o frete grátis: ele entra na conta.</p>' : "") +
      "</div>";
  }

  function htmlFaltando(faltando) {
    var msgs = (faltando || []).map(function (f) { return FALTA_TEXTO[f]; }).filter(Boolean);
    return msgs.length ? '<ul class="cam-margem-falta">' + msgs.map(function (m) { return "<li>" + escapeHtml(m) + "</li>"; }).join("") + "</ul>" : "";
  }

  function renderMargem() {
    var m = CAM.margem;
    var box = el("cam-margem");
    var pv = el("cam-pv-margem");
    if (!m) {
      box.innerHTML = "";
      pv.textContent = "";
      return;
    }
    if (m.erro) {
      box.innerHTML = '<p class="vf-field__hint">' + escapeHtml(m.erro) + "</p>";
      pv.textContent = "";
      renderPromoMargem();
      return;
    }
    var d = coletarDados();
    var base = numeroOuNull(d.price);
    var r = base ? resultadoDoPreco(base) : null;
    var html = "";
    if (r) html += htmlComposicao(r, "Margem no preço de venda");
    // Variações com outro preço: uma linha por preço.
    var outros = [];
    (d.variations || []).forEach(function (v, i) {
      var p = numeroOuNull(v.price);
      if (!p || p === base) return;
      var rv = resultadoDoPreco(p);
      outros.push('<li><span>Variação ' + (i + 1) + (descreverCombinacao(v.attribute_combinations) ? " · " + escapeHtml(descreverCombinacao(v.attribute_combinations)) : "") +
        " · " + escapeHtml(formatValor(p)) + '</span><span class="' + tomMargem(rv && rv.margemPct) + '">' +
        escapeHtml(rv && rv.margemPct != null ? formatPct(rv.margemPct) + " · " + formatValor(rv.lucro) : "—") + "</span></li>");
    });
    if (outros.length) html += '<ul class="cam-margem-variacoes">' + outros.join("") + "</ul>";
    html += htmlFaltando(m.faltando);
    box.innerHTML = html;
    pv.className = "cam-pv-margem " + tomMargem(r && r.margemPct);
    pv.textContent = r && r.margemPct != null ? "Margem " + formatPct(r.margemPct) + " · lucro " + formatValor(r.lucro) : "";
    renderPromoMargem();
  }

  // ═══ Promoção depois de publicar ═══════════════════════════════════════════

  function promocaoEscolhida() {
    if (!el("cam-promo-enabled").checked) return null;
    var id = el("cam-promo-id").value;
    if (!id) {
      // Lista ainda não carregou: mantém a escolha salva.
      var salvo = CAM.dados && CAM.dados.promocao;
      return salvo && salvo.id ? Object.assign({}, salvo, { preco: numeroOuNull(el("cam-promo-preco").value) }) : null;
    }
    var p = (CAM.promocoes || []).find(function (x) { return x.id === id; }) || (CAM.dados.promocao && CAM.dados.promocao.id === id ? CAM.dados.promocao : { id: id });
    return { id: p.id, tipo: p.tipo || null, nome: p.nome || null, preco: numeroOuNull(el("cam-promo-preco").value) };
  }

  function rotuloPromocao(p) {
    var tipo = p.tipo === "DEAL" ? "Oferta" : p.tipo === "SELLER_CAMPAIGN" ? "Campanha do vendedor" : p.tipo || "";
    var status = p.status === "pending" ? "agendada" : p.status === "started" ? "ativa" : "";
    return (p.nome || p.id) + (tipo ? " · " + tipo : "") + (status ? " (" + status + ")" : "");
  }

  function renderPromocoes(escolhida) {
    var sel = el("cam-promo-id");
    var atual = escolhida ? escolhida.id : sel.value || (CAM.dados.promocao && CAM.dados.promocao.id) || "";
    var lista = (CAM.promocoes || []).slice();
    if (atual && !lista.some(function (p) { return p.id === atual; })) {
      var salva = (escolhida && escolhida.id === atual ? escolhida : CAM.dados.promocao) || { id: atual };
      lista.unshift(salva);
    }
    var vazio = CAM.promocoes === null ? "Carregando..." : lista.length ? "Selecione..." : "Nenhuma promoção disponível";
    sel.innerHTML = '<option value="">' + vazio + "</option>" + lista.map(function (p) {
      return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(rotuloPromocao(p)) + "</option>";
    }).join("");
    sel.value = atual || "";
  }

  async function carregarPromocoes() {
    if (CAM.promocoes !== null || !CAM.conta || !CAM.conta.tokenValido) {
      renderPromocoes();
      return;
    }
    var resp = await api("/anuncios-meli/criacao/promocoes?" + qsCliente() + qsClienteConta());
    CAM.promocoes = resp.ok && resp.data && resp.data.ok ? resp.data.promocoes || [] : [];
    if (!(resp.ok && resp.data && resp.data.ok)) {
      el("cam-promo-id-hint").textContent = (resp.data && resp.data.motivo) || "Não foi possível ler as promoções da conta agora.";
    }
    renderPromocoes();
  }

  function renderPromoMargem() {
    var box = el("cam-promo-margem");
    var promo = promocaoEscolhida();
    var preco = promo && numeroOuNull(promo.preco);
    var base = numeroOuNull(el("cam-price").value);
    if (!promo || !preco) {
      box.innerHTML = "";
      return;
    }
    if (base && preco >= base) {
      box.innerHTML = '<div class="vf-alert is-warning">O preço da promoção precisa ser menor que o preço de venda (' + escapeHtml(formatValor(base)) + ").</div>";
      return;
    }
    var r = resultadoDoPreco(preco);
    var desconto = base ? Math.round((1 - preco / base) * 1000) / 10 : null;
    var titulo = "Margem na promoção" + (desconto != null ? " (" + formatPct(desconto) + " de desconto)" : "");
    box.innerHTML = r ? htmlComposicao(r, titulo) : '<p class="vf-field__hint">Calculando a margem na promoção...</p>';
  }

  // ═══ Custos padrão (Base do cliente) ═══════════════════════════════════════

  async function aplicarCustosPadrao() {
    var resp = await api("/anuncios-meli/criacao/custos-padrao?" + qsCliente() + qsClienteConta());
    var data = resp.ok && resp.data && resp.data.ok ? resp.data : null;
    CAM.custosPadrao = data;
    if (!data || !data.base) {
      el("cam-imposto-hint").textContent = "Alíquota do cliente sobre o preço de venda. Sem Base de custos vinculada à conta: informe à mão.";
      return;
    }
    el("cam-imposto-hint").textContent = "Padrão da base de custos (" + (data.base.nome || data.base.slug) + "). Ajuste se este produto for diferente.";
    el("cam-taxa-hint").textContent = "Embalagem, etiqueta e outros custos de cada venda. Padrão da base de custos (" + (data.base.nome || data.base.slug) + ").";
    if (el("cam-imposto").value === "" && data.imposto_pct != null) el("cam-imposto").value = data.imposto_pct;
    if (el("cam-taxa-fixa").value === "" && data.taxa_fixa != null) el("cam-taxa-fixa").value = data.taxa_fixa;
  }

  // ═══ Salvamento automático ═════════════════════════════════════════════════

  function atualizarSaveState(estado) {
    var box = el("cam-save-state");
    box.className = "cam-save-state";
    if (somenteLeitura()) {
      box.textContent = CAM.rascunho.status === "publicado" ? "Publicado" : "Publicando...";
      return;
    }
    if (CAM.conflito) {
      box.textContent = "Não salvo: alterado em outra aba";
      box.classList.add("is-danger");
      return;
    }
    if (estado === "erro") {
      box.textContent = "Não foi possível salvar. Tentando de novo...";
      box.classList.add("is-danger");
      return;
    }
    if (estado === "salvando" || CAM.salvando) {
      box.textContent = "Salvando...";
      return;
    }
    if (CAM.sujo) {
      box.textContent = "Alterações não salvas";
      return;
    }
    box.textContent = CAM.salvoEm ? "Salvo " + tempoRelativo(CAM.salvoEm) : "";
  }

  function agendarSalvar() {
    if (CAM.carregandoForm || !CAM.rascunho || somenteLeitura() || CAM.conflito) return;
    CAM.sujo = true;
    if (CAM.validacaoRecusada) {
      CAM.validacaoRecusada = false;
      atualizarBotoesEditor();
    }
    atualizarSaveState();
    clearTimeout(CAM.salvarTimer);
    CAM.salvarTimer = setTimeout(function () { salvarAgora(); }, SALVAR_APOS_MS);
  }

  // Salva já (se houver mudança). Devolve true quando o servidor tem a
  // versão da tela. Pedidos em sequência: nunca dois PUT em voo.
  async function salvarAgora() {
    clearTimeout(CAM.salvarTimer);
    CAM.salvarTimer = null;
    // Espera o PUT em voo (e qualquer outro que comece enquanto isso).
    while (CAM.salvando) {
      await CAM.salvando;
    }
    if (!CAM.rascunho || somenteLeitura() || CAM.conflito) return !CAM.conflito;
    if (!CAM.sujo) return true;
    CAM.sujo = false;
    var dados = coletarDados();
    var rascunhoId = CAM.rascunho.id;
    atualizarSaveState("salvando");
    CAM.salvando = api("/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(rascunhoId), {
      method: "PUT",
      body: { clienteSlug: CAM.clienteSlug, dados: dados, versao: CAM.rascunho.versao },
    });
    var resp;
    try {
      resp = await CAM.salvando;
    } finally {
      CAM.salvando = null;
    }
    if (!CAM.rascunho || CAM.rascunho.id !== rascunhoId) return false;
    if (resp.ok && resp.data && resp.data.ok) {
      CAM.rascunho = Object.assign({}, CAM.rascunho, resp.data.rascunho, { dados: undefined });
      CAM.dados = dados;
      CAM.salvoEm = resp.data.rascunho.atualizadoEm || new Date().toISOString();
      atualizarSaveState();
      agendarPendencias();
      return true;
    }
    if (resp.status === 409) {
      CAM.conflito = true;
      el("cam-conflict").hidden = false;
      renderSugestoes();
      atualizarSaveState();
      atualizarBotoesEditor();
      atualizarBotoesCopiarFotos();
      return false;
    }
    CAM.sujo = true;
    atualizarSaveState("erro");
    CAM.salvarTimer = setTimeout(function () { salvarAgora(); }, SALVAR_APOS_MS * 4);
    return false;
  }

  async function recarregarAposConflito() {
    if (!CAM.rascunho) return;
    var id = CAM.rascunho.id;
    CAM.conflito = false;
    CAM.sujo = false;
    await abrirRascunhoPorId(id);
  }

  // ═══ Prévia e pendências ═══════════════════════════════════════════════════

  function atualizarPrevia() {
    var titulo = texto(el("cam-title").value);
    el("cam-pv-title").textContent = titulo || "Título do anúncio";
    el("cam-pv-title").classList.toggle("is-placeholder", !titulo);
    el("cam-pv-price").textContent = formatCurrency(el("cam-price").value);
    var fotos = CAM.imagesForm ? CAM.imagesForm.getPictures() : [];
    var box = el("cam-pv-img");
    var capa = fotos.length ? (fotos[0].url || fotos[0].source || "") : "";
    var atual = box.getAttribute("data-src") || "";
    if (capa !== atual) {
      box.setAttribute("data-src", capa);
      box.innerHTML = capa
        ? '<img src="' + escapeHtml(capa) + '" alt="Capa do anúncio">'
        : "<span>Sem foto de capa</span>";
    }
    var tipo = tipoAnuncioEscolhido();
    var meta = [];
    if (tipo === "gold_pro") meta.push("Parcelado sem juros");
    var precoPv = numeroOuNull(el("cam-price").value);
    if (freteEscolhido() === "gratis" || (precoPv && precoPv >= 79)) meta.push("Frete grátis");
    if (CAM.variations.length) meta.push(CAM.variations.length + (CAM.variations.length === 1 ? " variação" : " variações"));
    if (fotos.length) meta.push(fotos.length + (fotos.length === 1 ? " foto" : " fotos"));
    el("cam-pv-meta").textContent = meta.join(" · ");
    atualizarTituloCabecalho();
  }

  function agendarPendencias() {
    clearTimeout(CAM.pendTimer);
    CAM.pendTimer = setTimeout(carregarPendencias, 250);
  }

  async function carregarPendencias() {
    if (!CAM.rascunho) return;
    var seq = ++CAM.pendSeq;
    var id = CAM.rascunho.id;
    var resp = await api("/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(id) + "/pendencias?" + qsCliente());
    if (seq !== CAM.pendSeq || !CAM.rascunho || CAM.rascunho.id !== id) return;
    if (!resp.ok || !resp.data || !resp.data.ok) {
      el("cam-pend-list").innerHTML = '<p class="vf-field__hint">' + escapeHtml((resp.data && resp.data.motivo) || "Não foi possível conferir as pendências.") + "</p>";
      return;
    }
    CAM.pendencias = resp.data;
    renderPendencias();
    atualizarBotoesEditor();
  }

  var SECAO_ALVO = {
    produto: "cam-sec-produto",
    ficha: "cam-sec-ficha",
    fotos: "cam-sec-fotos",
    preco: "cam-sec-preco",
    frete: "cam-sec-garantia",
    variacoes: "cam-sec-variacoes",
    promocao: "cam-sec-promocao",
    descricao: "cam-sec-descricao",
  };

  var CAMPO_ALVO = {
    title: "cam-title",
    family_name: "cam-title",
    category_id: "cam-category-q",
    condition: "cam-condition",
    official_store_id: "cam-loja",
    price: "cam-price",
    available_quantity: "cam-qty",
    custo: "cam-custo",
    imposto_pct: "cam-imposto",
    description: "cam-description",
  };

  // ═══ Pedido ao seller ══════════════════════════════════════════════════════

  function formatarDataBr(iso) {
    if (!iso) return "";
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return "";
      return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
    } catch (e) {
      return "";
    }
  }

  function pedidosDoRascunho(id) {
    if (!id || !Array.isArray(CAM.pedidosSeller)) return [];
    return CAM.pedidosSeller.filter(function (p) {
      return p && Array.isArray(p.rascunhoIds) && p.rascunhoIds.some(function (x) { return String(x) === String(id); });
    });
  }

  function pedidoAtualDoRascunho(id) {
    var lista = pedidosDoRascunho(id);
    return lista.length ? lista[0] : null;
  }

  function rascunhoTemPedidoRespondido(id) {
    return pedidosDoRascunho(id).some(function (p) { return p && p.status === "respondido"; });
  }

  function atualizarPedidoNoCache(pedido) {
    if (!pedido || pedido.id == null) return;
    if (!Array.isArray(CAM.pedidosSeller)) CAM.pedidosSeller = [];
    var achou = false;
    CAM.pedidosSeller = CAM.pedidosSeller.map(function (p) {
      if (p && String(p.id) === String(pedido.id)) { achou = true; return pedido; }
      return p;
    });
    if (!achou) CAM.pedidosSeller.unshift(pedido);
  }

  async function carregarPedidosSeller(recarregar) {
    if (!CAM.clienteSlug) return [];
    if (!recarregar && Array.isArray(CAM.pedidosSeller)) return CAM.pedidosSeller;
    var resp = await api("/anuncios-meli/criacao/pedidos-seller?" + qsCliente());
    if (resp.ok && resp.data && resp.data.ok && Array.isArray(resp.data.pedidos)) {
      CAM.pedidosSeller = resp.data.pedidos;
      return CAM.pedidosSeller;
    }
    return Array.isArray(CAM.pedidosSeller) ? CAM.pedidosSeller : [];
  }

  function temRespostaCampo(v) {
    if (v === false || typeof v === "number") return true;
    if (v == null) return false;
    if (typeof v === "string") return v.trim() !== "";
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === "object") return Object.keys(v).length > 0;
    return true;
  }

  function pedidoTemRespostaFicha(rascunhoId, pedido) {
    if (!pedido || pedido.status !== "respondido") return false;
    var resp = (pedido.respostas && pedido.respostas[String(rascunhoId)]) || {};
    return (Array.isArray(pedido.campos) ? pedido.campos : []).some(function (c) {
      return c && String(c.rascunhoId) === String(rascunhoId) && c.secao === "ficha" && temRespostaCampo(resp[c.id]);
    });
  }

  function rascunhoTemRespostaFichaRespondida(id) {
    return pedidosDoRascunho(id).some(function (p) { return pedidoTemRespostaFicha(id, p); });
  }

  function atualizarSeloSellerNav() {
    var links = document.querySelectorAll('.cam-ed-nav a[data-secao="preco"], .cam-ed-nav a[data-secao="ficha"]');
    if (!links.length) return;
    var id = CAM.rascunho && CAM.rascunho.id;
    var temPreco = !!(id && rascunhoTemPedidoRespondido(id));
    var temFicha = !!(id && rascunhoTemRespostaFichaRespondida(id));
    links.forEach(function (link) {
      var secao = link.getAttribute("data-secao");
      var deve = secao === "ficha" ? temFicha : temPreco;
      var selo = link.querySelector(".cam-nav-badge-seller");
      if (!deve) {
        if (selo) selo.remove();
        return;
      }
      if (!selo) {
        selo = document.createElement("span");
        selo.className = "cam-nav-badge-seller";
        selo.textContent = "Seller respondeu";
        selo.setAttribute("aria-label", "Seller respondeu");
        link.appendChild(selo);
      }
    });
  }

  function motivosAvisosFicha(rascunhoId) {
    var lista = Array.isArray(CAM.avisosFicha) ? CAM.avisosFicha : [];
    return lista.filter(function (a) {
      return a && String(a.rascunhoId) === String(rascunhoId) && (texto(a.motivo) || texto(a.codigo));
    }).map(function (a) {
      var msg = texto(a.motivo);
      if (msg) return msg;
      if (a.codigo === "SEM_CATEGORIA") return "A ficha técnica não entrou: escolha a categoria do anúncio.";
      if (a.codigo === "FICHA_INDISPONIVEL") return "A ficha técnica não entrou: não foi possível ler a categoria no Mercado Livre.";
      return texto(a.codigo);
    });
  }

  function htmlAvisosFicha(rascunhoId) {
    var avisos = motivosAvisosFicha(rascunhoId);
    if (!avisos.length) return "";
    return '<div class="cam-pedido-avisos" role="status">' +
      avisos.map(function (m) {
        return '<p class="cam-pedido-aviso is-warning">' + escapeHtml(m) + "</p>";
      }).join("") + "</div>";
  }

  function resumoFichaPedido(pedido, rascunhoId) {
    if (!pedido || (pedido.status !== "aberto" && pedido.status !== "respondido")) return "";
    var ficha = (Array.isArray(pedido.campos) ? pedido.campos : []).filter(function (c) {
      return c && String(c.rascunhoId) === String(rascunhoId) && c.secao === "ficha";
    });
    if (!ficha.length) return "";
    var obrigatorios = ficha.filter(function (c) { return !!c.obrigatorio; });
    var opcionais = ficha.filter(function (c) { return !c.obrigatorio; });
    if (pedido.status === "aberto") {
      var total = obrigatorios.length + opcionais.length;
      return "Ficha técnica: " + obrigatorios.length + (obrigatorios.length === 1 ? " obrigatório" : " obrigatórios") +
        " e " + opcionais.length + (opcionais.length === 1 ? " opcional" : " opcionais") +
        (total === 1 ? " pedido" : " pedidos");
    }
    var resp = (pedido.respostas && pedido.respostas[String(rascunhoId)]) || {};
    function contarRespondidos(lista) {
      return lista.filter(function (c) { return temRespostaCampo(resp[c.id]); }).length;
    }
    var partes = [];
    if (obrigatorios.length) {
      partes.push(contarRespondidos(obrigatorios) + " de " + obrigatorios.length + (obrigatorios.length === 1 ? " obrigatório" : " obrigatórios"));
    }
    if (opcionais.length) {
      partes.push(contarRespondidos(opcionais) + " de " + opcionais.length + (opcionais.length === 1 ? " opcional" : " opcionais"));
    }
    return "Ficha técnica: " + partes.join(" · ") + " respondidos";
  }

  function htmlBlocoPedidoSeller() {
    var id = CAM.rascunho && CAM.rascunho.id;
    if (!id) return "";
    var pedido = pedidoAtualDoRascunho(id);
    var avisos = htmlAvisosFicha(id);
    var erro = CAM.pedidoErro && String(CAM.pedidoErro.rascunhoId) === String(id) ? CAM.pedidoErro.motivo : "";
    if (!pedido || (pedido.status !== "aberto" && pedido.status !== "respondido")) {
      return '<div class="cam-pend-pedido" id="cam-pend-pedido">' +
        '<button type="button" class="vf-btn vf-btn--secondary vf-btn--sm cam-pedido-pedir">Pedir ao seller</button>' +
        avisos +
        (erro ? '<p class="cam-pedido-aviso is-danger" role="alert">' + escapeHtml(erro) + "</p>" : "") +
        "</div>";
    }
    var resumo = resumoFichaPedido(pedido, id);
    if (pedido.status === "aberto") {
      var msg = CAM.pedidoMsg && String(CAM.pedidoMsg.pedidoId) === String(pedido.id) ? CAM.pedidoMsg : null;
      var ate = formatarDataBr(pedido.expiraEm);
      var html = '<div class="cam-pend-pedido" id="cam-pend-pedido" data-pedido="' + escapeHtml(pedido.id) + '">' +
        '<p class="cam-pedido-status">Aguardando o seller' + (ate ? " · vale até " + escapeHtml(ate) : "") + "</p>" +
        (resumo ? '<p class="cam-pedido-resumo">' + escapeHtml(resumo) + "</p>" : "");
      if (msg && msg.link) {
        html += '<label class="vf-field__label" for="cam-pedido-link">Link para o seller</label>' +
          '<input type="text" id="cam-pedido-link" class="vf-input cam-pedido-link" readonly value="' + escapeHtml(msg.link) + '">';
      }
      html += '<div class="cam-pedido-acoes">' +
        '<button type="button" class="vf-btn vf-btn--secondary vf-btn--sm cam-pedido-copiar" data-pedido="' + escapeHtml(pedido.id) + '">Copiar mensagem</button>' +
        (msg && msg.link
          ? '<a class="vf-btn vf-btn--secondary vf-btn--sm cam-pedido-abrir" href="' + escapeHtml(msg.link) + '" target="_blank" rel="noopener">Abrir link</a>'
          : "") +
        '<button type="button" class="vf-btn vf-btn--ghost vf-btn--sm cam-pedido-cancelar" data-pedido="' + escapeHtml(pedido.id) + '">Cancelar pedido</button>' +
        "</div>" +
        avisos +
        (erro ? '<p class="cam-pedido-aviso is-danger" role="alert">' + escapeHtml(erro) + "</p>" : "") +
        "</div>";
      return html;
    }
    return '<div class="cam-pend-pedido" id="cam-pend-pedido" data-pedido="' + escapeHtml(pedido.id) + '">' +
      '<p class="cam-pedido-status">O seller respondeu</p>' +
      (resumo ? '<p class="cam-pedido-resumo">' + escapeHtml(resumo) + "</p>" : "") +
      '<button type="button" class="vf-btn vf-btn--primary vf-btn--sm cam-pedido-revisar" data-pedido="' + escapeHtml(pedido.id) + '">Revisar e aplicar</button>' +
      avisos +
      "</div>";
  }

  async function pedirAoSeller(btn) {
    if (!CAM.rascunho) return;
    var id = CAM.rascunho.id;
    if (btn) { btn.disabled = true; btn.classList.add("is-loading"); btn.setAttribute("aria-busy", "true"); }
    CAM.pedidoErro = null;
    try {
      var salvo = await salvarAgora();
      if (!salvo) return;
      var resp = await api("/anuncios-meli/criacao/pedidos-seller", {
        method: "POST",
        body: { clienteSlug: CAM.clienteSlug, rascunhoIds: [id] },
      });
      var data = resp.data || {};
      if (Array.isArray(data.avisosFicha)) CAM.avisosFicha = data.avisosFicha;
      if (!resp.ok || !data.ok) {
        CAM.pedidoErro = { rascunhoId: id, motivo: data.motivo || "Não foi possível pedir ao seller." };
        renderPendencias();
        return;
      }
      if (!Array.isArray(data.avisosFicha)) CAM.avisosFicha = [];
      var ignorados = Array.isArray(data.ignorados) ? data.ignorados : [];
      var ignorado = ignorados.find(function (x) { return x && String(x.rascunhoId) === String(id); });
      if (ignorado) {
        if (data.pedido) atualizarPedidoNoCache(data.pedido);
        CAM.pedidoErro = { rascunhoId: id, motivo: ignorado.motivo || "Este rascunho ficou de fora do pedido." };
        renderPendencias();
        return;
      }
      var pedido = data.pedido;
      if (!pedido || pedido.id == null) {
        CAM.pedidoErro = { rascunhoId: id, motivo: "Não foi possível criar o pedido ao seller." };
        renderPendencias();
        return;
      }
      atualizarPedidoNoCache(pedido);
      var msgResp = await api("/anuncios-meli/criacao/pedidos-seller/" + encodeURIComponent(pedido.id) + "/mensagem?" + qsCliente() + "&base=" + encodeURIComponent(window.location.origin));
      var msgData = msgResp.data || {};
      if (msgResp.ok && msgData.ok && msgData.link && msgData.mensagem) {
        CAM.pedidoMsg = { pedidoId: pedido.id, link: msgData.link, mensagem: msgData.mensagem };
      } else {
        CAM.pedidoErro = { rascunhoId: id, motivo: msgData.motivo || "Pedido criado, mas não foi possível gerar a mensagem." };
      }
      if (CAM.rascunho && String(CAM.rascunho.id) === String(id)) renderPendencias();
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.classList.remove("is-loading");
        btn.removeAttribute("aria-busy");
      }
    }
  }

  async function obterMensagemPedido(pedidoId) {
    if (CAM.pedidoMsg && String(CAM.pedidoMsg.pedidoId) === String(pedidoId) && CAM.pedidoMsg.mensagem) return CAM.pedidoMsg;
    var resp = await api("/anuncios-meli/criacao/pedidos-seller/" + encodeURIComponent(pedidoId) + "/mensagem?" + qsCliente() + "&base=" + encodeURIComponent(window.location.origin));
    var data = resp.data || {};
    if (!resp.ok || !data.ok || !data.link || !data.mensagem) return { motivo: data.motivo || "Não foi possível gerar a mensagem." };
    CAM.pedidoMsg = { pedidoId: pedidoId, link: data.link, mensagem: data.mensagem };
    return CAM.pedidoMsg;
  }

  async function copiarMensagemSeller(btn) {
    var pedidoId = btn && btn.getAttribute("data-pedido");
    if (!pedidoId) {
      var atual = pedidoAtualDoRascunho(CAM.rascunho && CAM.rascunho.id);
      if (!atual) return;
      pedidoId = atual.id;
    }
    var msg = await obterMensagemPedido(pedidoId);
    if (!msg || msg.motivo) {
      toast((msg && msg.motivo) || "Não foi possível copiar a mensagem.", "danger");
      return;
    }
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      toast("Não foi possível copiar.", "danger");
      return;
    }
    navigator.clipboard.writeText(msg.mensagem).then(
      function () { toast("Mensagem copiada."); },
      function () { toast("Não foi possível copiar."); }
    );
  }

  async function cancelarPedidoSeller(btn) {
    var pedidoId = btn && btn.getAttribute("data-pedido");
    if (!pedidoId) return;
    var ok = true;
    if (window.VF && typeof window.VF.confirm === "function") {
      ok = await window.VF.confirm({
        title: "Cancelar pedido ao seller?",
        message: "O link enviado deixa de funcionar.",
        confirmLabel: "Cancelar pedido",
        cancelLabel: "Voltar",
        tone: "danger",
      });
    }
    if (!ok) return;
    var resp = await api("/anuncios-meli/criacao/pedidos-seller/" + encodeURIComponent(pedidoId) + "/cancelar", {
      method: "POST",
      body: { clienteSlug: CAM.clienteSlug },
    });
    var data = resp.data || {};
    if (!resp.ok || !data.ok) {
      toast(data.motivo || "Não foi possível cancelar o pedido.", "danger");
      return;
    }
    if (data.pedido) atualizarPedidoNoCache(data.pedido);
    CAM.pedidoMsg = null;
    CAM.pedidoErro = null;
    CAM.avisosFicha = null;
    toast("Pedido ao seller cancelado.");
    if (CAM.pendencias) renderPendencias();
    else atualizarSeloSellerNav();
  }

  function revisaoTextoValor(v) {
    return v == null || v === "" ? "—" : String(v);
  }

  function revisaoSemResposta(v) {
    return revisaoTextoValor(v).trim() === "—";
  }

  function htmlRevisaoItem(it) {
    var de = revisaoTextoValor(it.de);
    var para = revisaoTextoValor(it.para);
    var marcas = "";
    if (it.sobrescreve) marcas += '<span class="cam-revisao-marca">Substitui o valor atual</span>';
    if (it.bloqueado) marcas += '<span class="cam-revisao-bloqueado">Não será aplicado: ' + escapeHtml(it.bloqueado) + "</span>";
    return '<div class="cam-revisao-item">' +
      '<dt class="cam-revisao-rotulo">' + escapeHtml(it.rotulo || it.id || "") + "</dt>" +
      '<dd class="cam-revisao-valores"><span class="cam-revisao-de">' + escapeHtml(de) +
      '</span><span class="cam-revisao-seta" aria-hidden="true"> → </span><span class="cam-revisao-para">' + escapeHtml(para) + "</span>" +
      marcas + "</dd></div>";
  }

  function renderRevisaoSeller() {
    var box = el("cam-pedido-revisao");
    if (!box) return;
    var rev = CAM.revisaoSeller;
    if (!rev || !rev.pedido) { box.innerHTML = ""; return; }
    var atualId = CAM.rascunho && CAM.rascunho.id;
    var grupos = (Array.isArray(rev.revisao) ? rev.revisao : []).slice();
    grupos.sort(function (a, b) {
      var aa = String(a && a.rascunhoId) === String(atualId) ? 0 : 1;
      var bb = String(b && b.rascunhoId) === String(atualId) ? 0 : 1;
      return aa - bb;
    });
    var html = "";
    if (rev.aviso) html += '<p class="cam-revisao-aviso vf-alert is-warning" role="alert">' + escapeHtml(rev.aviso) + "</p>";
    if (!grupos.length) html += '<p class="vf-field__hint">Nenhuma resposta para aplicar.</p>';
    html += grupos.map(function (g) {
      var atual = String(g && g.rascunhoId) === String(atualId);
      var itens = Array.isArray(g && g.itens) ? g.itens.filter(function (it) { return it && typeof it === "object"; }) : [];
      var dados = itens.filter(function (it) { return it.secao !== "ficha"; });
      var ficha = itens.filter(function (it) { return it.secao === "ficha"; });
      var conteudo = "";
      if (dados.length) {
        conteudo += '<dl class="cam-revisao-itens">' + dados.map(htmlRevisaoItem).join("") + "</dl>";
      }
      if (ficha.length) {
        var obrigatorios = ficha.filter(function (it) { return !!it.obrigatorio; });
        var opcionais = ficha.filter(function (it) { return !it.obrigatorio; });
        var opcionaisRespondidos = opcionais.filter(function (it) { return !revisaoSemResposta(it.para); });
        var semResposta = opcionais.length - opcionaisRespondidos.length;
        var fichaHtml = '<div class="cam-revisao-ficha"><h4 class="cam-revisao-ficha-titulo">Ficha técnica</h4>';
        if (obrigatorios.length) {
          fichaHtml += '<h5 class="cam-revisao-subtitulo">Obrigatórios</h5>' +
            '<dl class="cam-revisao-itens">' + obrigatorios.map(htmlRevisaoItem).join("") + "</dl>";
        }
        if (opcionais.length) {
          fichaHtml += '<h5 class="cam-revisao-subtitulo">Opcionais</h5>';
          if (opcionaisRespondidos.length) {
            fichaHtml += '<dl class="cam-revisao-itens">' + opcionaisRespondidos.map(htmlRevisaoItem).join("") + "</dl>";
          }
          if (semResposta > 0) {
            fichaHtml += '<p class="cam-revisao-opcionais-vazios">' + semResposta +
              (semResposta === 1 ? " opcional sem resposta" : " opcionais sem resposta") + "</p>";
          }
        }
        fichaHtml += "</div>";
        conteudo += fichaHtml;
      }
      if (!itens.length) conteudo = '<p class="vf-field__hint">Nenhuma resposta.</p>';
      return '<section class="cam-revisao-grupo" data-rascunho-id="' + escapeHtml(g && g.rascunhoId) + '">' +
        '<div class="cam-revisao-titulo"><h3>' + escapeHtml((g && g.titulo) || "Sem título") + "</h3>" +
        (atual ? '<span class="vf-tag is-info">Este anúncio</span>' : "") + "</div>" +
        conteudo +
        "</section>";
    }).join("");
    box.innerHTML = html;
  }

  function abrirModalRevisao() {
    var modal = el("cam-pedido-modal");
    if (!modal) return;
    if (modal.hidden) {
      CAM.modalAnteriorFoco = document.activeElement;
      modal.hidden = false;
    }
    var dlg = modal.querySelector('[role="dialog"]');
    if (dlg && typeof dlg.focus === "function") dlg.focus();
  }

  function fecharModalRevisao() {
    var modal = el("cam-pedido-modal");
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    CAM.revisaoSeller = null;
    var alvo = CAM.revisaoOpener;
    CAM.revisaoOpener = null;
    if (alvo && !alvo.isConnected) {
      alvo = document.querySelector(".cam-pedido-revisar, .cam-pedido-pedir, .cam-pedido-cancelar") || null;
    }
    if (alvo && alvo.isConnected && typeof alvo.focus === "function") alvo.focus();
    else if (CAM.modalAnteriorFoco && CAM.modalAnteriorFoco.isConnected && typeof CAM.modalAnteriorFoco.focus === "function") CAM.modalAnteriorFoco.focus();
    CAM.modalAnteriorFoco = null;
  }

  async function salvarPendenteAntesDeRevisao() {
    if (!CAM.rascunho) return true;
    if (!(CAM.sujo || CAM.salvarTimer != null || CAM.salvando || CAM.conflito)) return true;
    return (await salvarAgora()) === true;
  }

  function avisarFalhaSalvarRevisao(texto) {
    toast(texto || "Não foi possível salvar suas alterações antes de revisar.", CAM.conflito ? "warning" : "danger");
  }

  async function carregarRevisaoSeller(pedidoId, aviso) {
    if (!(await salvarPendenteAntesDeRevisao())) {
      avisarFalhaSalvarRevisao(CAM.conflito
        ? "Este rascunho foi alterado em outra aba. Recarregue antes de revisar as respostas."
        : "Não foi possível salvar suas alterações antes de revisar as respostas.");
      return false;
    }
    var resp = await api("/anuncios-meli/criacao/pedidos-seller/" + encodeURIComponent(pedidoId) + "?" + qsCliente());
    var data = resp.data || {};
    if (!resp.ok || !data.ok) {
      toast(data.motivo || "Não foi possível carregar a revisão.", "danger");
      return false;
    }
    CAM.revisaoSeller = { pedido: data.pedido, revisao: Array.isArray(data.revisao) ? data.revisao : [], aviso: aviso || "" };
    if (data.pedido) atualizarPedidoNoCache(data.pedido);
    renderRevisaoSeller();
    abrirModalRevisao();
    return true;
  }

  async function abrirRevisaoSeller(btn) {
    var pedidoId = btn && btn.getAttribute("data-pedido");
    if (!pedidoId) {
      var atual = pedidoAtualDoRascunho(CAM.rascunho && CAM.rascunho.id);
      if (!atual) return;
      pedidoId = atual.id;
    }
    CAM.revisaoOpener = btn || document.activeElement || null;
    var ok = await carregarRevisaoSeller(pedidoId, "");
    if (!ok) CAM.revisaoOpener = null;
  }

  async function recarregarRascunhoAposAplicar() {
    if (!CAM.rascunho) return;
    var id = CAM.rascunho.id;
    clearTimeout(CAM.salvarTimer);
    CAM.salvarTimer = null;
    CAM.sujo = false;
    try {
      if (CAM.salvando) await CAM.salvando;
    } catch (e) { /* ignora */ }
    if (!CAM.rascunho || String(CAM.rascunho.id) !== String(id)) return;
    var resp = await api("/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(id) + "?" + qsCliente());
    if (!resp.ok || !resp.data || !resp.data.ok) {
      toast((resp.data && resp.data.motivo) || "Não foi possível recarregar o rascunho.");
      return;
    }
    CAM.sujo = false;
    CAM.conflito = false;
    await abrirEditor(resp.data.rascunho);
  }

  async function aplicarRespostasSeller(btn) {
    var rev = CAM.revisaoSeller;
    if (!rev || !rev.pedido || rev.pedido.id == null) return;
    var pedidoId = rev.pedido.id;
    if (btn) { btn.disabled = true; btn.classList.add("is-loading"); btn.setAttribute("aria-busy", "true"); }
    try {
      if (!(await salvarPendenteAntesDeRevisao())) {
        var msgSalvar = CAM.conflito
          ? "Este rascunho foi alterado em outra aba. Recarregue o rascunho antes de aplicar."
          : "Não foi possível salvar suas alterações antes de aplicar. Tente de novo.";
        if (CAM.revisaoSeller) {
          CAM.revisaoSeller = Object.assign({}, CAM.revisaoSeller, { aviso: msgSalvar });
          renderRevisaoSeller();
        }
        toast(msgSalvar, CAM.conflito ? "warning" : "danger");
        return;
      }
      var atual = CAM.revisaoSeller || rev;
      var versoes = {};
      (atual.revisao || rev.revisao || []).forEach(function (r) {
        if (r && r.rascunhoId != null) versoes[String(r.rascunhoId)] = r.versao;
      });
      var resp = await api("/anuncios-meli/criacao/pedidos-seller/" + encodeURIComponent(pedidoId) + "/aplicar", {
        method: "POST",
        body: { clienteSlug: CAM.clienteSlug, versoes: versoes },
      });
      var data = resp.data || {};
      if (resp.ok && data.ok) {
        if (data.pedido) atualizarPedidoNoCache(data.pedido);
        fecharModalRevisao();
        CAM.sujo = false;
        clearTimeout(CAM.salvarTimer);
        CAM.salvarTimer = null;
        var naoAplicados = 0;
        (Array.isArray(data.aplicados) ? data.aplicados : []).forEach(function (a) {
          if (a && Array.isArray(a.naoAplicados)) naoAplicados += a.naoAplicados.length;
        });
        if (naoAplicados > 0) {
          toast("Respostas do seller aplicadas. " + naoAplicados +
            (naoAplicados === 1 ? " campo não foi aplicado." : " campos não foram aplicados."), "warning");
        } else {
          toast("Respostas do seller aplicadas.");
        }
        await recarregarRascunhoAposAplicar();
        return;
      }
      if (resp.status === 409 && (data.codigo === "CONFLITO_VERSAO" || data.code === "CONFLITO_VERSAO")) {
        await carregarRevisaoSeller(pedidoId, "Este rascunho mudou depois da revisão. Revise de novo.");
        return;
      }
      if (resp.status === 409 && (data.codigo === "PEDIDO_NAO_RESPONDIDO" || data.code === "PEDIDO_NAO_RESPONDIDO")) {
        toast(data.motivo || "Este pedido não está mais aguardando aplicar.", "warning");
        fecharModalRevisao();
        await carregarPedidosSeller(true);
        if (CAM.rascunho) atualizarSeloSellerNav();
        if (CAM.pendencias) renderPendencias();
        return;
      }
      toast(data.motivo || "Não foi possível aplicar as respostas.", "danger");
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.classList.remove("is-loading");
        btn.removeAttribute("aria-busy");
      }
    }
  }

  function renderPendencias() {
    var p = CAM.pendencias;
    var itens = (p && p.itens) || [];
    var resumo = el("cam-pend-resumo");
    var bloq = p ? p.bloqueantes : 0;
    if (!itens.length) {
      resumo.textContent = "Tudo certo";
      resumo.className = "cam-pend-resumo is-ok";
    } else if (bloq) {
      resumo.textContent = bloq + (bloq === 1 ? " bloqueia" : " bloqueiam");
      resumo.className = "cam-pend-resumo is-bloq";
    } else {
      resumo.textContent = itens.length + (itens.length === 1 ? " recomendação" : " recomendações");
      resumo.className = "cam-pend-resumo is-warn";
    }
    var progresso = Math.max(0, Math.min(100, Number(p && p.progresso) || 0));
    el("cam-pend-bar").style.width = progresso + "%";
    document.querySelector(".cam-pend-progress").setAttribute("aria-valuenow", String(progresso));

    var grupos = [
      { quem: "operacao", titulo: "A operação resolve" },
      { quem: "seller", titulo: "Só o seller sabe" },
    ];
    var html = "";
    grupos.forEach(function (g) {
      var doGrupo = itens.filter(function (i) { return i.quem === g.quem; });
      if (!doGrupo.length) return;
      html += '<div class="cam-pend-grupo"><h3 class="cam-pend-grupo-title">' + escapeHtml(g.titulo) + " <span>" + doGrupo.length + "</span></h3><ul>" +
        doGrupo.map(function (i) {
          return '<li class="' + (i.bloqueia ? "is-bloq" : "is-rec") + '"><span class="cam-pend-mark" aria-hidden="true">' + (i.bloqueia ? "!" : "·") + "</span>" +
            '<span class="cam-pend-text"><button type="button" class="cam-link-btn cam-pend-ir" data-secao="' + escapeHtml(i.secao || "") + '" data-campo="' + escapeHtml(i.campo || "") +
            '" data-atributo="' + escapeHtml(i.atributoId || "") + '">' + escapeHtml(i.rotulo) + "</button>" +
            (i.bloqueia ? '<span class="vf-visually-hidden"> (bloqueia a publicação)</span>' : "") +
            (i.detalhe ? '<span class="cam-pend-detalhe">' + escapeHtml(i.detalhe) + "</span>" : "") + "</span></li>";
        }).join("") + "</ul></div>";
    });
    var pedidoAtual = CAM.rascunho ? pedidoAtualDoRascunho(CAM.rascunho.id) : null;
    var temPedidoSeller = !!(pedidoAtual && (pedidoAtual.status === "aberto" || pedidoAtual.status === "respondido"));
    var temSeller = itens.some(function (i) { return i && i.quem === "seller"; });
    var temItemFicha = itens.some(function (i) { return i && i.secao === "ficha"; });
    var mostrarBlocoPedido = !!(CAM.rascunho && !somenteLeitura() && (
      temSeller || temItemFicha || (p && Number(p.opcionaisVazios) > 0) || temPedidoSeller
    ));
    var blocoPedido = mostrarBlocoPedido ? htmlBlocoPedidoSeller() : "";
    if (!itens.length) html = '<p class="cam-pend-ok">Nada pendente. Valide no ML para conferir antes de publicar.</p>';
    if (blocoPedido) html += blocoPedido;
    if (p && !p.fichaCarregada && CAM.categoryId) {
      html += '<p class="vf-field__hint">A ficha técnica da categoria não pôde ser conferida agora.</p>';
    }
    if (p && p.opcionaisVazios) {
      html += '<p class="vf-field__hint">' + p.opcionaisVazios + " campos opcionais da ficha estão vazios. Preencher melhora a busca.</p>";
    }
    el("cam-pend-list").innerHTML = html;

    // Selos da navegação lateral.
    var porSecao = {};
    itens.forEach(function (i) {
      var s = i.secao || "";
      porSecao[s] = porSecao[s] || { bloq: 0, rec: 0 };
      porSecao[s][i.bloqueia ? "bloq" : "rec"] += 1;
    });
    document.querySelectorAll(".cam-ed-nav a").forEach(function (a) {
      var s = a.getAttribute("data-secao");
      var badge = a.querySelector(".cam-nav-badge");
      var info = porSecao[s];
      if (!info) {
        badge.textContent = "✓";
        badge.className = "cam-nav-badge is-ok";
        badge.setAttribute("aria-label", "ok");
      } else if (info.bloq) {
        badge.textContent = String(info.bloq + info.rec);
        badge.className = "cam-nav-badge is-bloq";
        badge.setAttribute("aria-label", (info.bloq + info.rec) + " pendências");
      } else {
        badge.textContent = String(info.rec);
        badge.className = "cam-nav-badge is-rec";
        badge.setAttribute("aria-label", info.rec + " recomendações");
      }
    });
    atualizarSeloSellerNav();
  }

  function irParaPendencia(btn) {
    var secao = btn.getAttribute("data-secao");
    var campo = btn.getAttribute("data-campo");
    var atributo = btn.getAttribute("data-atributo");
    var alvo = null;
    if (atributo) {
      var aid = String(atributo).trim().toUpperCase();
      if (EMBALAGEM.indexOf(aid) >= 0) {
        var boxEmb = el("cam-embalagem-box");
        if (boxEmb) boxEmb.hidden = false;
        alvo = document.querySelector('#cam-embalagem-box [data-pkg="' + aid.replace(/"/g, "") + '"]');
      } else {
        alvo = document.getElementById("cam-attr-" + atributo);
      }
    }
    if (!alvo && CAMPO_ALVO[campo]) alvo = el(CAMPO_ALVO[campo]);
    if (!alvo && campo === "pictures") alvo = document.querySelector("#cam-images .pif-drop, #cam-images .cam-drop-zone") || el("cam-images");
    if (!alvo && campo === "listing_type_id") alvo = document.querySelector('input[name="cam-listing-type"]');
    var sec = el(SECAO_ALVO[secao] || "");
    if (alvo && alvo.closest("details")) alvo.closest("details").open = true;
    (sec || alvo || el("cam-ed-form")).scrollIntoView({ behavior: "smooth", block: "start" });
    if (alvo && typeof alvo.focus === "function") setTimeout(function () { alvo.focus({ preventScroll: true }); }, 300);
  }

  // ═══ Validar e publicar ════════════════════════════════════════════════════

  function setOcupado(sim) {
    CAM.ocupado = sim;
    atualizarBotoesEditor();
  }

  async function validarNoMl() {
    if (CAM.ocupado) return;
    if (fotosEnviando()) {
      toast("Aguarde o envio das fotos terminar.", "warning");
      return;
    }
    setOcupado(true);
    var btn = el("cam-validate");
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    var box = el("cam-validacao");
    window.MercadoLivreApiError.clear(el("cam-errors"));
    try {
      var salvo = await salvarAgora();
      if (!salvo) return;
      var resp = await api("/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(CAM.rascunho.id) + "/validar", {
        method: "POST",
        body: { clienteSlug: CAM.clienteSlug },
      });
      var data = resp.data || {};
      box.hidden = false;
      // Recusa do ML (ou validação local) trava Publicar até mudar algo ou
      // validar de novo; falha de conexão/servidor (5xx) não trava.
      var aceito = !!(resp.ok && data.ok && data.valido);
      CAM.validacaoRecusada = !aceito && (data.valido === false || (resp.status >= 400 && resp.status < 500));
      if (resp.ok && data.ok && data.valido) {
        var avisos = (data.avisos || []).filter(function (a) { return a && a.mensagem; });
        box.innerHTML = '<div class="vf-alert is-success">O Mercado Livre aceitaria este anúncio como está.' +
          (avisos.length
            ? '<br><small>Avisos do ML (não impedem a publicação): ' +
              avisos.map(function (a) { return escapeHtml(a.mensagem); }).join(" · ") + "</small>"
            : "") +
          "</div>";
        window.MercadoLivreApiError.highlightFields(el("cam-root"), []);
        return;
      }
      var erros = data.erros || [];
      box.innerHTML = "";
      box.hidden = true;
      window.MercadoLivreApiError.render(el("cam-errors"), {
        motivo: data.motivo || "O Mercado Livre recusaria este anúncio.",
        erros: erros,
      });
      var titulo = el("cam-errors").querySelector(".vf-banner__title");
      if (titulo) titulo.textContent = "O Mercado Livre recusaria";
      window.MercadoLivreApiError.highlightFields(el("cam-root"), erros);
    } finally {
      btn.classList.remove("is-loading");
      btn.setAttribute("aria-busy", "false");
      setOcupado(false);
    }
  }

  async function publicar() {
    if (CAM.ocupado || somenteLeitura()) return;
    if (fotosEnviando()) {
      toast("Aguarde o envio das fotos terminar.", "warning");
      return;
    }
    setOcupado(true);
    var btn = el("cam-publish");
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    el("cam-validacao").hidden = true;
    window.MercadoLivreApiError.clear(el("cam-errors"));
    try {
      var salvo = await salvarAgora();
      if (!salvo) return;
      var dadosEnviados = CAM.dados;
      var resp = await api("/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(CAM.rascunho.id) + "/publicar", {
        method: "POST",
        body: { clienteSlug: CAM.clienteSlug },
      });
      var data = resp.data || {};
      if (!resp.ok || !data.ok) {
        if (Array.isArray(data.itens) && data.itens.length) {
          // Parte da família já foi criada: guarda para não recriar.
          CAM.rascunho = Object.assign({}, CAM.rascunho, { itens: data.itens });
          renderVariations();
        }
        var publicadas = Array.isArray(data.itens) ? data.itens.length : 0;
        window.MercadoLivreApiError.render(el("cam-errors"), {
          motivo: (data.motivo || "Falha ao publicar o anúncio.") +
            (publicadas ? " " + publicadas + (publicadas === 1 ? " variação já foi publicada" : " variações já foram publicadas") + "; ao publicar de novo, só as que faltam são enviadas." : ""),
          erros: data.erros || [],
        });
        window.MercadoLivreApiError.highlightFields(el("cam-root"), data.erros || []);
        el("cam-errors").scrollIntoView({ behavior: "smooth", block: "nearest" });
        return;
      }
      CAM.rascunho = Object.assign({}, CAM.rascunho, data.rascunho || {}, { status: "publicado", dados: undefined });
      aplicarSomenteLeitura();
      atualizarSaveState();
      mostrarSucesso(data, dadosEnviados);
      var qtd = Array.isArray(data.itens) ? data.itens.length : 1;
      toast(qtd > 1 ? qtd + " anúncios publicados na mesma família." : "Anúncio publicado: " + data.item_id, "success");
    } finally {
      btn.classList.remove("is-loading");
      btn.setAttribute("aria-busy", "false");
      setOcupado(false);
    }
  }

  function mostrarSucesso(data, dados) {
    var box = el("cam-success");
    box.hidden = false;
    el("cam-success-id").textContent = data.item_id || "—";
    el("cam-success-status").textContent = data.status || "—";
    var link = data.permalink || "";
    el("cam-open-link").href = link || "#";
    el("cam-open-link").hidden = !link;
    el("cam-copy-link").hidden = !link;
    var nota = el("cam-success-desc");
    nota.hidden = !(data.descricaoSalva === false);
    nota.textContent = data.descricaoSalva === false
      ? "A descrição não foi aceita: " + ((data.descricaoErro && (data.descricaoErro.motivo || data.descricaoErro)) || "erro do ML") + ". Ajuste pela tela de Anúncios."
      : "";
    renderItensPublicados(data.itens || []);
    renderPosPublicacao(data.pos || null);

    var pediuAtacado = data.precoAtacadoSolicitado === true || !!(dados && dados.precoAtacado);
    var result = el("cam-wholesale-result");
    var retry = el("cam-wholesale-retry");
    if (!pediuAtacado || !data.item_id) {
      result.hidden = true;
      CAM.wholesaleRetry = null;
    } else {
      var salvo = data.precoAtacadoSalvo === true;
      result.hidden = false;
      result.className = "vf-alert cam-wholesale-result " + (salvo ? "is-success" : "is-warning");
      retry.hidden = salvo;
      el("cam-wholesale-result-title").textContent = salvo ? "Preços de atacado cadastrados." : "Anúncio criado, mas o preço de atacado não entrou.";
      var erro = data.precoAtacadoErro;
      el("cam-wholesale-result-description").textContent = salvo ? "" :
        ((erro && (erro.motivo || erro.mensagem || erro)) || "Dá para tentar de novo sem recriar o anúncio.");
      CAM.wholesaleRetry = salvo ? null : {
        itemId: data.item_id,
        faixas: (dados && dados.precoAtacado && dados.precoAtacado.faixas) || [],
      };
    }
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  // Família publicada: um MLB por variação, com link.
  function renderItensPublicados(itens) {
    var box = el("cam-success-itens");
    var lista = (itens || []).filter(function (i) { return i && i.item_id; });
    if (lista.length < 2) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    box.innerHTML = '<p class="cam-success-sub">' + lista.length + " anúncios na mesma família:</p><ul>" + lista.map(function (i) {
      return "<li>" + (i.permalink ? '<a href="' + escapeHtml(i.permalink) + '" target="_blank" rel="noopener" class="vf-mono">' + escapeHtml(i.item_id) + "</a>" : '<span class="vf-mono">' + escapeHtml(i.item_id) + "</span>") +
        (i.rotulo ? " · " + escapeHtml(i.rotulo) : "") + (i.preco ? " · " + escapeHtml(formatValor(i.preco)) : "") + "</li>";
    }).join("") + "</ul>";
  }

  var STATUS_PROMO = { ok: "entrou", aguardando: "aguardando o ML", erro: "não entrou" };

  function renderPosPublicacao(pos) {
    var box = el("cam-success-pos");
    if (!pos) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    var html = "";
    var custo = pos.custo;
    if (custo && custo.salvo) {
      html += '<p class="cam-success-note">Custo salvo na base de custos' + (custo.base && custo.base.nome ? " (" + escapeHtml(custo.base.nome) + ")" : "") + ", para a margem aparecer na lista de anúncios.</p>";
    } else if (custo && custo.motivo === "sem_base") {
      html += '<p class="cam-success-note">O custo não foi para a Base: a conta não tem Base de custos vinculada.</p>';
    }
    var promo = pos.promocao;
    if (promo && Array.isArray(promo.itens) && promo.itens.length) {
      var pendentes = promo.itens.filter(function (r) { return r.status !== "ok"; });
      html += '<div class="vf-alert ' + (pendentes.length ? "is-warning" : "is-success") + ' cam-promo-resultado"><div><strong>Promoção ' + escapeHtml(promo.nome || promo.id) + "</strong><ul>" +
        promo.itens.map(function (r) {
          return '<li><span class="vf-mono">' + escapeHtml(r.item_id) + "</span>" + (r.preco ? " · " + escapeHtml(formatValor(r.preco)) : "") +
            " · " + escapeHtml(STATUS_PROMO[r.status] || r.status) + (r.status !== "ok" && r.motivo ? ": " + escapeHtml(r.motivo) : "") + "</li>";
        }).join("") + "</ul></div>" +
        (pendentes.length ? '<button type="button" class="vf-btn vf-btn--secondary vf-btn--sm" id="cam-promo-retry">Tentar a promoção de novo</button>' : "") + "</div>";
    }
    box.hidden = !html;
    box.innerHTML = html;
  }

  async function tentarPromocaoDeNovo(btn) {
    if (!CAM.rascunho) return;
    btn.disabled = true;
    btn.classList.add("is-loading");
    var resp = await api("/anuncios-meli/criacao/rascunhos/" + encodeURIComponent(CAM.rascunho.id) + "/promocao", {
      method: "POST",
      body: { clienteSlug: CAM.clienteSlug },
    });
    btn.disabled = false;
    btn.classList.remove("is-loading");
    var data = resp.data || {};
    if (!resp.ok || !data.ok) {
      toast(data.motivo || "Não foi possível enviar para a promoção.", "danger");
      return;
    }
    if (data.rascunho) CAM.rascunho = Object.assign({}, CAM.rascunho, data.rascunho, { dados: undefined });
    renderPosPublicacao(data.pos);
    var faltam = ((data.pos && data.pos.promocao && data.pos.promocao.itens) || []).filter(function (r) { return r.status !== "ok"; }).length;
    toast(faltam ? "Ainda faltam " + faltam + " na promoção." : "Tudo na promoção.", faltam ? "warning" : "success");
  }

  async function retryWholesalePrices() {
    if (!CAM.wholesaleRetry) return;
    var retry = el("cam-wholesale-retry");
    retry.disabled = true;
    retry.classList.add("is-loading");
    var r = CAM.wholesaleRetry;
    var resp = await api("/anuncios-meli/criacao/" + encodeURIComponent(r.itemId) + "/precos-atacado", {
      method: "POST",
      body: { clienteSlug: CAM.clienteSlug, clienteContaId: CAM.contaMlId || undefined, faixas: r.faixas },
    });
    retry.disabled = false;
    retry.classList.remove("is-loading");
    var data = resp.data || {};
    var ok = resp.ok && data.ok && data.precoAtacadoSalvo === true;
    mostrarSucesso({
      item_id: r.itemId,
      permalink: el("cam-open-link").getAttribute("href") !== "#" ? el("cam-open-link").getAttribute("href") : "",
      status: el("cam-success-status").textContent,
      precoAtacadoSolicitado: true,
      precoAtacadoSalvo: ok,
      precoAtacadoErro: ok ? null : data.precoAtacadoErro || data.motivo,
    }, { precoAtacado: { faixas: r.faixas } });
    toast(ok ? "Preços de atacado cadastrados." : "O preço de atacado ainda não entrou.", ok ? "success" : "warning");
  }

  // ═══ Ligações ══════════════════════════════════════════════════════════════

  function bind() {
    el("cam-cliente").addEventListener("change", onClienteChange);
    el("cam-conta-ml").addEventListener("change", onContaChange);
    el("cam-clone-form").addEventListener("submit", clonar);
    el("cam-zero-go").addEventListener("click", criarDoZero);
    el("cam-rascunhos").addEventListener("click", function (ev) {
      var abrir = ev.target.closest(".cam-rasc-abrir");
      if (abrir) return abrirRascunhoPorId(abrir.getAttribute("data-id"));
      var desc = ev.target.closest(".cam-rasc-descartar");
      if (desc) return descartarRascunho(desc.getAttribute("data-id"));
    });

    el("cam-ed-back").addEventListener("click", voltarParaInicio);
    el("cam-conflict-reload").addEventListener("click", recarregarAposConflito);
    el("cam-validate").addEventListener("click", validarNoMl);
    el("cam-publish").addEventListener("click", publicar);
    el("cam-wholesale-retry").addEventListener("click", retryWholesalePrices);
    el("cam-new-listing").addEventListener("click", mostrarInicio);
    el("cam-copy-link").addEventListener("click", function () {
      var link = el("cam-open-link").getAttribute("href");
      if (!link || link === "#") return;
      navigator.clipboard.writeText(link).then(
        function () { toast("Link copiado."); },
        function () { toast("Não foi possível copiar."); }
      );
    });

    el("cam-category-search").addEventListener("click", buscarCategorias);
    el("cam-category-q").addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        buscarCategorias();
      }
    });
    el("cam-category-results").addEventListener("click", function (ev) {
      var btn = ev.target.closest(".cam-cat-item");
      if (btn) selecionarCategoria(btn.getAttribute("data-id"), btn.getAttribute("data-name"));
    });
    el("cam-sale-terms").addEventListener("change", function (ev) {
      var tipo = ev.target && ev.target.closest ? ev.target.closest(".cam-st-tipo") : null;
      if (tipo) syncGarantiaTempo();
    });

    el("cam-title").addEventListener("input", function () {
      el("cam-title-count").textContent = String(el("cam-title").value.length);
    });

    // Qualquer mudança no formulário: prévia na hora, salvamento em seguida.
    var form = el("cam-ed-form");
    function aoMudar(ev) {
      if (ev && ev.target && ev.target.id === "cam-category-q") return;
      if (ev && ev.target && ev.target.id === "cam-image-url") return;
      renderSugestoes();
      atualizarPrevia();
      agendarSalvar();
    }
    form.addEventListener("input", aoMudar);
    form.addEventListener("change", aoMudar);
    // Margem: recalcula ao mudar preço, custo, imposto, tipo, frete, ficha
    // (medidas da embalagem), variações ou promoção.
    form.addEventListener("input", function (ev) {
      if (ev && ev.target && (ev.target.id === "cam-category-q" || ev.target.id === "cam-image-url")) return;
      if (!CAM.carregandoForm) {
        agendarMargem();
        agendarOpcoesVenda();
      }
    });
    form.addEventListener("change", function (ev) {
      if (ev && ev.target && ev.target.id === "cam-category-q") return;
      if (!CAM.carregandoForm) {
        agendarMargem();
        agendarOpcoesVenda();
      }
    });
    el("cam-embalagem-box").addEventListener("input", atualizarAvisoEmbalagem);
    el("cam-embalagem-box").addEventListener("change", atualizarAvisoEmbalagem);

    el("cam-promo-enabled").addEventListener("change", function () {
      var on = el("cam-promo-enabled").checked;
      el("cam-promo-config").hidden = !on;
      if (on) carregarPromocoes();
    });
    el("cam-success-pos").addEventListener("click", function (ev) {
      var btn = ev.target.closest("#cam-promo-retry");
      if (btn) tentarPromocaoDeNovo(btn);
    });

    el("cam-wholesale-enabled").addEventListener("change", function () {
      var on = el("cam-wholesale-enabled").checked;
      el("cam-wholesale-config").hidden = !on;
      if (on && !CAM.wholesaleRanges.length) CAM.wholesaleRanges.push({ quantidadeMinima: null, precoUnitario: null });
      renderWholesaleRanges();
    });
    el("cam-wholesale-add").addEventListener("click", function () {
      syncWholesaleFromDom();
      if (CAM.wholesaleRanges.length >= 5) return;
      CAM.wholesaleRanges.push({ quantidadeMinima: null, precoUnitario: null });
      renderWholesaleRanges();
    });
    el("cam-wholesale-ranges").addEventListener("click", function (ev) {
      var btn = ev.target.closest(".cam-wholesale-remove");
      if (!btn) return;
      syncWholesaleFromDom();
      CAM.wholesaleRanges.splice(Number(btn.getAttribute("data-idx")), 1);
      renderWholesaleRanges();
      agendarSalvar();
    });

    el("cam-var-add").addEventListener("click", function () {
      syncVariationsFromDom();
      if (!CAM.varEixos.length) CAM.varEixos = eixosPadrao();
      CAM.variations.push({ id: novoIdVariacao(), attribute_combinations: [], price: null, available_quantity: null, pictures: [] });
      renderVariations();
      var ultimo = el("cam-variations").querySelector('.cam-var-card:last-of-type .vf-input');
      if (ultimo) ultimo.focus();
      agendarSalvar();
    });
    el("cam-variations").addEventListener("click", function (ev) {
      var copiar = ev.target.closest(".cam-var-copiar");
      if (copiar) {
        ev.preventDefault();
        var cidx = Number(copiar.getAttribute("data-idx"));
        if (camCopiarMenu && camCopiarMenu.idx === cidx && camCopiarMenu.btn === copiar) fecharMenuCopiarFotos();
        else abrirMenuCopiarFotos(cidx, copiar);
        return;
      }
      var btn = ev.target.closest(".cam-var-remove");
      if (!btn) return;
      syncVariationsFromDom();
      CAM.variations.splice(Number(btn.getAttribute("data-idx")), 1);
      renderVariations();
      agendarSalvar();
      agendarMargem();
      agendarOpcoesVenda();
    });
    document.addEventListener("keydown", function (ev) {
      if (!camCopiarMenu) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        var btn = camCopiarMenu.btn;
        fecharMenuCopiarFotos();
        if (btn && typeof btn.focus === "function") btn.focus();
        return;
      }
      if (ev.key === "Tab" && camCopiarMenu.menu) {
        var ativo = document.activeElement;
        if (!ativo || !camCopiarMenu.menu.contains(ativo)) return;
        var opcoes = Array.prototype.slice.call(camCopiarMenu.menu.querySelectorAll(".cam-var-copiar-op:not([disabled])"));
        if (!opcoes.length) return;
        var primeira = opcoes[0];
        var ultima = opcoes[opcoes.length - 1];
        if ((!ev.shiftKey && ativo === ultima) || (ev.shiftKey && ativo === primeira)) {
          ev.preventDefault();
          var btnSaida = camCopiarMenu.btn;
          fecharMenuCopiarFotos();
          if (btnSaida && typeof btnSaida.focus === "function") btnSaida.focus();
        }
      }
    });
    document.addEventListener("click", function (ev) {
      if (!camCopiarMenu) return;
      var alvo = ev.target;
      if (camCopiarMenu.menu && camCopiarMenu.menu.contains(alvo)) return;
      if (camCopiarMenu.btn && camCopiarMenu.btn.contains(alvo)) return;
      fecharMenuCopiarFotos();
    });
    function aoRolarOuRedimensionarMenuCopiar(ev) {
      if (!camCopiarMenu) return;
      if (ev && ev.type === "scroll" && ev.target && ev.target.nodeType && camCopiarMenu.menu && camCopiarMenu.menu.contains(ev.target)) return;
      var r = camCopiarMenu.btn.getBoundingClientRect();
      var vh = document.documentElement.clientHeight || window.innerHeight || 0;
      if (r.bottom <= 0 || r.top >= vh) {
        fecharMenuCopiarFotos();
        return;
      }
      posicionarMenuCopiarFotos(camCopiarMenu.menu, camCopiarMenu.btn);
    }
    window.addEventListener("resize", aoRolarOuRedimensionarMenuCopiar);
    window.addEventListener("scroll", aoRolarOuRedimensionarMenuCopiar, true);
    el("cam-variations").addEventListener("input", function (ev) {
      var alvo = ev.target && ev.target.closest ? ev.target.closest(".cam-var-attr, .cam-var-nome") : null;
      if (!alvo) return;
      var idx = Number(alvo.getAttribute("data-idx"));
      if (Number.isFinite(idx)) atualizarResumoVariacao(idx);
    });
    el("cam-variations").addEventListener("change", function (ev) {
      var eixo = ev.target.closest(".cam-var-eixo-input");
      if (!eixo) return;
      syncVariationsFromDom();
      var id = eixo.value;
      if (eixo.checked && CAM.varEixos.indexOf(id) < 0) CAM.varEixos.push(id);
      if (!eixo.checked) CAM.varEixos = CAM.varEixos.filter(function (x) { return x !== id; });
      // Sem o eixo, a combinação dele sai de todas as variações.
      CAM.variations.forEach(function (v) {
        v.attribute_combinations = (v.attribute_combinations || []).filter(function (c) { return c && CAM.varEixos.indexOf(c.id) >= 0; });
      });
      renderVariations();
    });

    el("cam-pend-list").addEventListener("click", function (ev) {
      var btn = ev.target.closest(".cam-pend-ir");
      if (btn) return irParaPendencia(btn);
      var pedir = ev.target.closest(".cam-pedido-pedir");
      if (pedir) return pedirAoSeller(pedir);
      var copiar = ev.target.closest(".cam-pedido-copiar");
      if (copiar) return copiarMensagemSeller(copiar);
      var cancelar = ev.target.closest(".cam-pedido-cancelar");
      if (cancelar) return cancelarPedidoSeller(cancelar);
      var revisar = ev.target.closest(".cam-pedido-revisar");
      if (revisar) return abrirRevisaoSeller(revisar);
    });

    el("cam-pedido-modal").addEventListener("click", function (ev) {
      if (ev.target.closest("[data-cam-modal-fechar], .cam-modal-fechar, .cam-modal-cancelar")) return fecharModalRevisao();
      var btnAplicar = ev.target.closest(".cam-revisao-aplicar");
      if (btnAplicar) return aplicarRespostasSeller(btnAplicar);
    });
    document.addEventListener("keydown", function (ev) {
      var modal = el("cam-pedido-modal");
      if (!modal || modal.hidden) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        fecharModalRevisao();
        return;
      }
      if (ev.key === "Tab") {
        var focaveis = modal.querySelectorAll('button:not([disabled]):not([hidden]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])');
        if (!focaveis.length) { ev.preventDefault(); return; }
        var primeiro = focaveis[0];
        var ultimo = focaveis[focaveis.length - 1];
        var dlg = modal.querySelector('[role="dialog"]');
        if (ev.shiftKey) {
          if (document.activeElement === primeiro || document.activeElement === dlg) { ev.preventDefault(); ultimo.focus(); }
        } else if (document.activeElement === ultimo) {
          ev.preventDefault();
          primeiro.focus();
        }
      }
    });

    CAM.imagesForm = window.ProductImagesForm.mount(el("cam-images"), {
      uploadFn: uploadFoto,
      max: 10,
      onError: function (msg) { toast(msg, "warning"); },
      // Adicionar/remover/ordenar foto não dispara "input" no formulário.
      onChange: function () {
        if (CAM.carregandoForm) return;
        atualizarPrevia();
        agendarSalvar();
      },
    });
    window.DynamicAttributesForm.mount(el("cam-attrs"), { atributos: [] });
    renderVariations();
    renderWholesaleRanges();
    renderOpcoesVenda();

    // Sair com mudança não salva: salva na hora e avisa o navegador.
    window.addEventListener("beforeunload", function (ev) {
      if (CAM.sujo && CAM.rascunho && !CAM.conflito) {
        salvarAgora();
        ev.preventDefault();
        ev.returnValue = "";
      }
    });
    setInterval(function () { if (!el("cam-editor").hidden) atualizarSaveState(); }, 30000);
  }

  // ─── Boot ──────────────────────────────────────────────────────────────────
  async function boot() {
    bind();
    el("cam-rascunhos").innerHTML = emptyState("Selecione um cliente para ver os rascunhos.");
    await carregarClientes();
    var params = new URLSearchParams(window.location.search);
    var slug = params.get("cliente");
    if (slug && CAM.clientes.some(function (c) { return c.slug === slug; })) {
      el("cam-cliente").value = slug;
      await onClienteChange();
      var rid = params.get("rascunho");
      if (rid) await abrirRascunhoPorId(rid);
    }
  }

  boot();
})();
