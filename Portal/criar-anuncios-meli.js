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
    variations: [],
    atributosCategoria: [], // atributos da categoria (os de variação vêm daqui)
    varEixos: [], // ids dos atributos que mudam entre as variações
    margem: null, // última resposta de /criacao/margem
    margemSeq: 0,
    margemTimer: null,
    promocoes: null, // promoções da conta (carregadas ao ligar a promoção)
    custosPadrao: null,
    wholesaleRanges: [],
    wholesaleRetry: null,
    pendencias: null,
    salvarTimer: null,
    salvando: null, // Promise do PUT em voo
    sujo: false,
    conflito: false,
    salvoEm: null,
    pendTimer: null,
    pendSeq: 0,
    ocupado: false, // validando/publicando
    carregandoForm: false, // preenchendo o formulário (não salva)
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
          "<td>" + situacaoRascunho(r) + "</td>" +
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
    CAM.margem = null;
    CAM.promocoes = null;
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
    carregarPendencias();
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
    preencherCabecalho();
    atualizarBotoesEditor();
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
      var m = texto(a.value_name).match(/^(-?\d+(?:[.,]\d+)?)\s*(\S+)?$/);
      if (m) {
        v.number = m[1].replace(",", ".");
        if (m[2]) v.unit = m[2];
      }
      out[a.id] = v;
    });
    return out;
  }

  async function preencherFormulario(d) {
    CAM.carregandoForm = true;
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
        await Promise.all([carregarAtributos(CAM.categoryId, d.attributes), carregarSaleTerms(CAM.categoryId, d.sale_terms)]);
      } else {
        CAM.attrsForm = window.DynamicAttributesForm.mount(el("cam-attrs"), { atributos: [] });
        el("cam-sale-terms").innerHTML = emptyState("Escolha a categoria para ver as opções de garantia.");
      }
    } finally {
      CAM.carregandoForm = false;
    }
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
        "</span></label>";
    }).join("");
  }

  function tipoAnuncioEscolhido() {
    var r = document.querySelector('input[name="cam-listing-type"]:checked');
    return r ? r.value : "";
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
    agendarSalvar();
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
    CAM.attrsForm = window.DynamicAttributesForm.mount(box, {
      atributos: resp.data.atributos || [],
      valoresIniciais: valoresIniciaisAtributos(valores),
    });
    CAM.attrsCarregados = true;
    CAM.atributosCategoria = resp.data.atributos || [];
    if (!CAM.varEixos.length && CAM.variations.length) CAM.varEixos = eixosPadrao();
    renderVariations();
    if (somenteLeitura()) aplicarSomenteLeitura();
  }

  function coletarAtributos() {
    if (CAM.attrsForm && CAM.attrsCarregados) return CAM.attrsForm.collect();
    return Array.isArray(CAM.dados.attributes) ? CAM.dados.attributes : [];
  }

  // ─── Garantia e condições (sale_terms) ─────────────────────────────────────
  async function carregarSaleTerms(categoryId, valores) {
    var box = el("cam-sale-terms");
    box.innerHTML = emptyState("Carregando opções de garantia...", true);
    CAM.saleTermsCarregados = false;
    var resp = await api("/anuncios-meli/criacao/categorias/" + encodeURIComponent(categoryId) + "/sale-terms?" + qsCliente() + qsClienteConta());
    if (categoryId !== CAM.categoryId) return;
    var terms = resp.ok && resp.data && resp.data.ok ? resp.data.saleTerms || [] : [];
    var visiveis = terms.filter(shouldRenderSaleTerm);
    box.innerHTML = visiveis.length ? renderSaleTerms(visiveis) : renderSaleTermsFallback();
    aplicarValoresSaleTerms(valores);
    CAM.saleTermsCarregados = true;
    if (somenteLeitura()) aplicarSomenteLeitura();
  }

  function renderSaleTerms(terms) {
    return '<div class="cam-sale-grid">' + terms.map(function (t) {
      var id = "cam-st-" + escapeHtml(t.id);
      var label = escapeHtml(t.name || t.id) + (t.required ? ' <span class="vf-field__required">*</span>' : "");
      var control;
      if (Array.isArray(t.values) && t.values.length) {
        control = '<select class="vf-select cam-st-input" data-st-id="' + escapeHtml(t.id) + '" id="' + id + '"><option value="">Selecione...</option>' +
          t.values.map(function (v) {
            return '<option value="' + escapeHtml(v.id) + '" data-name="' + escapeHtml(v.name) + '">' + escapeHtml(v.name) + "</option>";
          }).join("") + "</select>";
      } else {
        control = '<input type="text" class="vf-input cam-st-input" data-st-id="' + escapeHtml(t.id) + '" id="' + id + '" placeholder="' + escapeHtml(t.name || "") + '">';
      }
      return '<div class="vf-field"><label class="vf-field__label" for="' + id + '">' + label + "</label>" + control + "</div>";
    }).join("") + "</div>";
  }

  function renderSaleTermsFallback() {
    return '<div class="cam-sale-grid">' +
      '<div class="vf-field"><label class="vf-field__label" for="cam-st-WARRANTY_TYPE">Tipo de garantia</label>' +
      '<select id="cam-st-WARRANTY_TYPE" class="vf-select cam-st-input" data-st-id="WARRANTY_TYPE">' +
      '<option value="">Não informar</option><option value="name:Garantia do vendedor">Garantia do vendedor</option>' +
      '<option value="name:Garantia de fábrica">Garantia de fábrica</option><option value="name:Sem garantia">Sem garantia</option></select></div>' +
      '<div class="vf-field"><label class="vf-field__label" for="cam-st-WARRANTY_TIME">Tempo de garantia</label>' +
      '<input type="text" id="cam-st-WARRANTY_TIME" class="vf-input cam-st-input" data-st-id="WARRANTY_TIME" placeholder="Ex.: 90 dias"></div></div>';
  }

  function aplicarValoresSaleTerms(valores) {
    (Array.isArray(valores) ? valores : []).forEach(function (t) {
      if (!t || !t.id) return;
      var input = el("cam-sale-terms").querySelector('[data-st-id="' + String(t.id).replace(/"/g, "") + '"]');
      if (!input) return;
      if (input.tagName === "SELECT") {
        var opts = Array.prototype.slice.call(input.options);
        var porId = t.value_id != null && opts.find(function (o) { return o.value === String(t.value_id); });
        var porNome = !porId && t.value_name && opts.find(function (o) {
          return o.value === "name:" + t.value_name || normalizeSaleTermName(o.textContent) === normalizeSaleTermName(t.value_name);
        });
        var escolhida = porId || porNome;
        if (escolhida) input.value = escolhida.value;
        return;
      }
      input.value = t.value_name || "";
    });
  }

  function coletarSaleTerms() {
    if (!CAM.saleTermsCarregados) return Array.isArray(CAM.dados.sale_terms) ? CAM.dados.sale_terms : [];
    var out = [];
    el("cam-sale-terms").querySelectorAll(".cam-st-input").forEach(function (input) {
      var id = input.getAttribute("data-st-id");
      var raw = texto(input.value);
      if (!id || !raw) return;
      if (input.tagName === "SELECT") {
        if (raw.indexOf("name:") === 0) {
          out.push({ id: id, value_name: raw.slice(5) });
        } else {
          var opt = input.options[input.selectedIndex];
          out.push({ id: id, value_id: raw, value_name: opt ? opt.getAttribute("data-name") || opt.textContent : undefined });
        }
        return;
      }
      out.push({ id: id, value_name: raw });
    });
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

  function comboDeTexto(attrId, valor) {
    var nome = texto(valor);
    if (!nome) return null;
    var attr = atributoPorId(attrId);
    var achado = attr && (attr.values || []).find(function (v) { return normNome(v.name) === normNome(nome); });
    var out = { id: attrId, name: attr ? attr.name : attrId, value_name: achado ? achado.name : nome };
    if (achado && achado.id != null) out.value_id = String(achado.id);
    return out;
  }

  function valorDoEixo(v, attrId) {
    var c = (v.attribute_combinations || []).find(function (x) { return x && x.id === attrId; });
    return c ? texto(c.value_name) || texto(c.value_id) : "";
  }

  function publicadasDaFamilia() {
    var r = CAM.rascunho || {};
    return r.status === "rascunho" && Array.isArray(r.itens) ? r.itens.filter(function (i) { return i && i.item_id; }) : [];
  }

  function renderVariations() {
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
        var lista = attr && (attr.values || []).length ? ' list="cam-var-dl-' + escapeHtml(id) + '"' : "";
        return '<div class="vf-field"><label class="vf-field__label" for="' + escapeHtml(fid) + '">' + escapeHtml(attr ? attr.name : id) + ' <span class="vf-field__required">*</span></label>' +
          '<input type="text" class="vf-input cam-var-attr" id="' + escapeHtml(fid) + '" data-idx="' + idx + '" data-attr="' + escapeHtml(id) + '"' + lista +
          ' value="' + escapeHtml(valorDoEixo(v, id)) + '" autocomplete="off"></div>';
      }).join("");
      var fotos = (v.pictures || []).map(function (p) { return p && p.source; }).filter(Boolean).join("\n");
      return '<div class="cam-var-card" data-idx="' + idx + '">' +
        '<div class="cam-var-head"><span>Variação ' + (idx + 1) + (resumo ? ' <span class="cam-var-resumo">' + escapeHtml(resumo) + "</span>" : "") +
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
        '<div class="vf-field cam-var-fotos"><label class="vf-field__label" for="cam-var-fotos-' + idx + '">Fotos desta variação</label>' +
        '<textarea class="vf-textarea cam-var-fotos-input" id="cam-var-fotos-' + idx + '" data-idx="' + idx + '" rows="2" placeholder="Uma URL por linha. Vazio = usa as fotos do anúncio.">' + escapeHtml(fotos) + "</textarea></div>" +
        "</div>";
    }).join("");
    box.innerHTML = html;
    if (somenteLeitura()) aplicarSomenteLeitura();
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
          return comboDeTexto(id, input.value);
        }).filter(Boolean);
      }
      var priceEl = q("cam-var-price");
      var qtyEl = q("cam-var-qty");
      var skuEl = q("cam-var-sku");
      var gtinEl = q("cam-var-gtin");
      var fotosEl = q("cam-var-fotos-input");
      return {
        id: v.id || novoIdVariacao(),
        attribute_combinations: combos,
        price: priceEl ? numeroOuNull(priceEl.value) : v.price,
        available_quantity: qtyEl ? numeroOuNull(qtyEl.value) : v.available_quantity,
        seller_custom_field: skuEl ? texto(skuEl.value) : v.seller_custom_field,
        gtin: gtinEl ? texto(gtinEl.value).replace(/\s+/g, "") : v.gtin,
        pictures: fotosEl
          ? fotosEl.value.split(/\s*\n\s*/).map(texto).filter(function (u) { return /^https?:\/\//i.test(u); }).map(function (u) { return { source: u }; })
          : v.pictures || [],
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
    if (CAM.attrsForm && CAM.attrsCarregados) d.requiredAttributeIds = CAM.attrsForm.getRequiredIds();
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
    medidas_embalagem: "Preencha as medidas da embalagem (na Ficha técnica) para cotar o frete.",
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
      atualizarSaveState();
      atualizarBotoesEditor();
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
    var capa = fotos.length ? fotos[0].source : "";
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
    if (!itens.length) html = '<p class="cam-pend-ok">Nada pendente. Valide no ML para conferir antes de publicar.</p>';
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
  }

  function irParaPendencia(btn) {
    var secao = btn.getAttribute("data-secao");
    var campo = btn.getAttribute("data-campo");
    var atributo = btn.getAttribute("data-atributo");
    var alvo = null;
    if (atributo) alvo = document.getElementById("cam-attr-" + atributo);
    if (!alvo && CAMPO_ALVO[campo]) alvo = el(CAMPO_ALVO[campo]);
    if (!alvo && campo === "pictures") alvo = el("cam-image-url");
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

    el("cam-title").addEventListener("input", function () {
      el("cam-title-count").textContent = String(el("cam-title").value.length);
    });

    // Qualquer mudança no formulário: prévia na hora, salvamento em seguida.
    var form = el("cam-ed-form");
    function aoMudar(ev) {
      if (ev && ev.target && ev.target.id === "cam-category-q") return;
      if (ev && ev.target && ev.target.id === "cam-image-url") return;
      atualizarPrevia();
      agendarSalvar();
    }
    form.addEventListener("input", aoMudar);
    form.addEventListener("change", aoMudar);
    // Margem: recalcula ao mudar preço, custo, imposto, tipo, frete, ficha
    // (medidas da embalagem), variações ou promoção.
    form.addEventListener("input", function (ev) {
      if (ev && ev.target && (ev.target.id === "cam-category-q" || ev.target.id === "cam-image-url")) return;
      if (!CAM.carregandoForm) agendarMargem();
    });
    form.addEventListener("change", function () { if (!CAM.carregandoForm) agendarMargem(); });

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
      var btn = ev.target.closest(".cam-var-remove");
      if (!btn) return;
      syncVariationsFromDom();
      CAM.variations.splice(Number(btn.getAttribute("data-idx")), 1);
      renderVariations();
      agendarSalvar();
      agendarMargem();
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
      if (btn) irParaPendencia(btn);
    });

    CAM.imagesForm = window.ProductImagesForm.mount(el("cam-images"), {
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
