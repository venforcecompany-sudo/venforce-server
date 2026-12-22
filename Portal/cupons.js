// Portal/cupons.js — tela "Cupons" (Mercado Livre + Shopee), escopo CONTA no Shell V3.
// Nunca exibe/loga token. Todo dado da API entra via textContent/createElement (zero innerHTML).
// A conta vem SÓ da sidebar (window.VF.context + evento vf:context); a tela não tem seletor.
// Contrato: C:/Users/vicap/venforce-cupons/agentes/_CONTRATO-ONDA23.md (§A-§D, §G).
(function () {
  "use strict";

  var STORAGE_KEY = "vf-token";
  var API_BASE = "https://venforce-server.onrender.com";
  var CUPONS_BASE = "/api/cupons";
  var NOTA_ESCRITA_OFF = "Edição de cupons ainda não liberada neste ambiente";
  var AVISO_MARGEM = "O cupom se soma às promoções ativas; confira a margem.";
  var AVISO_INCERTO = "Pode ter sido aplicado; confira a lista antes de tentar de novo.";
  var AVISO_PARCIAL = "Período com muitos pedidos: valores parciais.";
  var AVISO_NAO_ASSOCIADO = "Não foi possível associar o desconto do período a cada cupom (a confirmar)";
  var AVISO_PERIODO_SHOPEE = "Período indisponível na Shopee";
  var COLUNAS = 11;

  var token = localStorage.getItem(STORAGE_KEY);
  if (!token) { window.location.replace("index.html"); return; }

  var $ = function (id) { return document.getElementById(id); };

  // Guarda de geração por seção + geração da conta: troca de conta invalida tudo.
  function novaCarga(k) { return { k: k, n: ++state.seq[k], c: state.contaGen }; }
  function vigente(t) { return t.n === state.seq[t.k] && t.c === state.contaGen; }

  var state = {
    contaGen: 0,
    seq: { status: 0, lista: 0, detalhe: 0, op: 0, desempenho: 0 },
    contaId: null,
    marketplace: null,
    pronto: false,
    escritaHabilitada: false,
    escrita: null,
    filtros: { status: "", tipo: "", audiencia: "", exclusivo: "", busca: "" },
    buscaTimer: null,
    cupons: [],
    resumoTotal: null,
    avisosLista: [],
    truncado: false,
    erroLista: false,
    listaCarregada: false,
    periodo: { de: null, ate: null },
    periodoErro: null,
    desempenho: null,
    desempenhoPendente: false,
    desempenhoCtl: null,
    detalheId: null,
    detalhe: null,
    op: null,
  };

  var STATUS_LABEL = { agendado: "Agendado", ativo: "Ativo", encerrado: "Encerrado", excluido: "Excluído", desconhecido: "Desconhecido" };
  var STATUS_TOM = { agendado: "is-info", ativo: "is-success", encerrado: "is-empty", excluido: "is-empty", desconhecido: "is-warning" };
  var AUDIENCIA_LABEL = {
    todos: "Todos os clientes",
    carrinho_abandonado: "Carrinho abandonado",
    novos_seguidores: "Novos seguidores",
    seguidores: "Seguidores",
    recompra: "Recompra",
    live: "Live",
    video: "Vídeo",
    afiliados: "Afiliados",
    desconhecida: "Outro tipo",
  };
  var TITULO_ACAO = { criar: "Criar cupom", editar: "Editar cupom", encerrar: "Encerrar cupom", excluir: "Excluir cupom" };
  var TITULO_ACAO_FEITO = { criar: "Cupom criado", editar: "Cupom editado", encerrar: "Cupom encerrado", excluir: "Cupom excluído" };
  var ROTULO_CAMPO = {
    nome: "Nome",
    codigo: "Código",
    tipo: "Tipo",
    valor: "Valor",
    desconto_maximo: "Teto",
    valor_minimo: "Mínimo da compra",
    orcamento: "Orçamento",
    limite_usos: "Limite de usos",
    inicio: "Início",
    fim: "Fim",
    status_exibicao: "Status",
    audiencia: "Audiência",
    exclusivo_minha_pagina: "Exclusivo Minha página",
    aplicacao: "Aplicação",
    renovacao_automatica: "Renovação automática",
    todos_anuncios: "Todos os anúncios",
    itens_total: "Itens",
    saldo: "Saldo",
    usos: "Usos",
    publico: "Público",
    escopo: "Escopo",
  };

  // Campos da entrada canônica (contrato §D) que a tela sabe editar/criar.
  var CAMPOS = {
    nome: { label: "Nome", tipo: "texto", obrigatorio: true, max: 60, hint: "Nome exibido para o cliente (1 a 60 caracteres)." },
    codigo: { label: "Código", tipo: "texto", obrigatorio: false, hint: "Só letras maiúsculas e números. Deixe vazio para cupom sem código." },
    tipo: { label: "Tipo de desconto", tipo: "select", opcoes: [["valor", "Valor fixo (R$)"], ["percentual", "Percentual (%)"]], obrigatorio: true },
    valor: { label: "Valor do desconto", tipo: "numero", obrigatorio: true, min: 0.01, step: "0.01", hint: "Em reais (valor fixo) ou pontos percentuais (percentual)." },
    desconto_maximo: { label: "Teto (desconto máximo)", tipo: "numero", obrigatorio: false, min: 0, step: "0.01", hint: "Valor máximo de desconto em R$ para cupons percentuais." },
    valor_minimo: { label: "Mínimo da compra", tipo: "numero", obrigatorio: true, min: 0, step: "0.01", hint: "Valor mínimo do pedido em R$." },
    orcamento: { label: "Orçamento", tipo: "numero", obrigatorio: false, min: 0, step: "0.01", hint: "Limite total em R$ (deixe vazio se não houver)." },
    limite_usos: { label: "Limite de usos", tipo: "inteiro", obrigatorio: false, min: 1, step: "1", hint: "Quantidade máxima de usos (deixe vazio se não houver)." },
    inicio: { label: "Início", tipo: "datahora", obrigatorio: true, hint: "Data e hora de início." },
    fim: { label: "Fim", tipo: "datahora", obrigatorio: true, hint: "Data e hora de término." },
  };
  var ORDEM_CAMPOS = ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "orcamento", "limite_usos", "inicio", "fim"];

  // ---------- DOM helpers ----------
  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text != null) e.textContent = String(text);
    if (cls) e.className = cls;
    return e;
  }
  function limpar(node) { if (node) node.textContent = ""; }
  var TOM_MSG = { err: "is-danger", ok: "is-success", warn: "is-warning", info: "is-info" };
  function msg(texto, tipo) {
    var d = el("div", texto, "vf-banner vf-banner--compact cpn-msg " + (TOM_MSG[tipo] || ""));
    if (tipo === "err") d.setAttribute("role", "alert");
    return d;
  }
  function btn(texto, variante) {
    var b = el("button", texto, "vf-btn vf-btn--sm vf-btn--" + (variante || "secondary"));
    b.type = "button";
    return b;
  }
  function td(conteudo, cls, rotulo) {
    var c = el("td", null, cls || null);
    if (rotulo) c.setAttribute("data-label", rotulo);
    if (conteudo == null) return c;
    if (typeof conteudo === "string" || typeof conteudo === "number") c.textContent = String(conteudo);
    else if (conteudo.nodeType) c.appendChild(conteudo);
    return c;
  }
  function linhaVazia(corpo, colunas, texto) {
    var tr = el("tr");
    var c = el("td", texto, "cpn-vazio");
    c.colSpan = colunas;
    tr.appendChild(c);
    corpo.appendChild(tr);
  }
  function linhaCarregando(corpo, colunas, texto) {
    var tr = el("tr", null, "vf-table__loading");
    var c = el("td");
    c.colSpan = colunas;
    c.appendChild(el("span", null, "vf-spinner vf-spinner--sm"));
    c.appendChild(document.createTextNode(" " + texto));
    tr.appendChild(c);
    corpo.appendChild(tr);
  }
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function inputLocalDe(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function isoParaInputLocal(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return inputLocalDe(d);
  }

  // ---------- período (datas de calendário em America/Sao_Paulo) ----------
  function hojeBrtIso() {
    try {
      var partes = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
      }).format(new Date());
      if (/^\d{4}-\d{2}-\d{2}$/.test(partes)) return partes;
    } catch (e) { /* fallback abaixo */ }
    var agora = new Date();
    return agora.getFullYear() + "-" + pad2(agora.getMonth() + 1) + "-" + pad2(agora.getDate());
  }
  function dataIsoReal(iso) {
    if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    var p = iso.split("-");
    var y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
    if (!isFinite(y) || !isFinite(m) || !isFinite(d)) return false;
    var dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  function addDiasIso(iso, delta) {
    var p = iso.split("-");
    var dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + delta));
    return dt.getUTCFullYear() + "-" + pad2(dt.getUTCMonth() + 1) + "-" + pad2(dt.getUTCDate());
  }
  function diffDiasIso(de, ate) {
    var pd = de.split("-"), pa = ate.split("-");
    var a = Date.UTC(Number(pd[0]), Number(pd[1]) - 1, Number(pd[2]));
    var b = Date.UTC(Number(pa[0]), Number(pa[1]) - 1, Number(pa[2]));
    return Math.round((b - a) / 86400000);
  }
  function atalhoParaPeriodo(atalho, hoje) {
    if (atalho === "7") return { de: addDiasIso(hoje, -6), ate: hoje };
    if (atalho === "15") return { de: addDiasIso(hoje, -14), ate: hoje };
    if (atalho === "mes") return { de: hoje.slice(0, 8) + "01", ate: hoje };
    return { de: addDiasIso(hoje, -29), ate: hoje };
  }
  function periodoPadrao() { return atalhoParaPeriodo("30", hojeBrtIso()); }
  function validarPeriodo(de, ate) {
    if (!dataIsoReal(de) || !dataIsoReal(ate)) return { ok: false, erro: "Informe datas válidas (de e até)." };
    if (de > ate) return { ok: false, erro: "A data inicial deve ser igual ou anterior à data final." };
    var hoje = hojeBrtIso();
    if (ate > hoje) return { ok: false, erro: "A data final não pode ser futura." };
    if (diffDiasIso(de, ate) > 89) return { ok: false, erro: "O período máximo é de 90 dias." };
    return { ok: true };
  }
  function chavePeriodo(contaId) { return "vf:cupons:periodo:" + String(contaId); }
  function carregarPeriodoSalvo(contaId) {
    try {
      var bruto = window.sessionStorage.getItem(chavePeriodo(contaId));
      if (!bruto) return null;
      var obj = JSON.parse(bruto);
      if (!obj || !obj.de || !obj.ate) return null;
      if (!validarPeriodo(obj.de, obj.ate).ok) return null;
      return { de: String(obj.de), ate: String(obj.ate) };
    } catch (e) { return null; }
  }
  function salvarPeriodo(contaId, periodo) {
    try {
      window.sessionStorage.setItem(chavePeriodo(contaId), JSON.stringify({ de: periodo.de, ate: periodo.ate }));
    } catch (e) { /* armazenamento indisponível */ }
  }
  function dataIsoTexto(iso) {
    if (!dataIsoReal(iso)) return "—";
    var p = iso.split("-");
    try {
      return new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" })
        .format(new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]))));
    } catch (e) { return p[2] + "/" + p[1] + "/" + p[0]; }
  }
  function rotuloPeriodo(periodo) {
    if (!periodo || !dataIsoReal(periodo.de) || !dataIsoReal(periodo.ate)) return "—";
    return dataIsoTexto(periodo.de) + " a " + dataIsoTexto(periodo.ate);
  }
  function atalhoAtivoPeriodo(periodo) {
    if (!periodo || !dataIsoReal(periodo.de) || !dataIsoReal(periodo.ate)) return null;
    var hoje = hojeBrtIso();
    var chaves = ["7", "15", "30", "mes"];
    for (var i = 0; i < chaves.length; i++) {
      var p = atalhoParaPeriodo(chaves[i], hoje);
      if (p.de === periodo.de && p.ate === periodo.ate) return chaves[i];
    }
    return "personalizado";
  }

  // ---------- números / datas / rótulos (null NUNCA vira 0) ----------
  function num(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function brl(v) {
    var n = num(v);
    if (n === null) return "—";
    try { return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); } catch (e) { return "R$ " + n.toFixed(2).replace(".", ","); }
  }
  function pct(v) {
    var n = num(v);
    if (n === null) return "—";
    try { return n.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "%"; } catch (e) { return String(n).replace(".", ",") + "%"; }
  }
  function inteiro(v) {
    var n = num(v);
    if (n === null) return "—";
    try { return n.toLocaleString("pt-BR"); } catch (e) { return String(n); }
  }
  function textoOu(v) {
    if (v === null || v === undefined || v === "") return "—";
    return String(v);
  }
  function boolTexto(v) {
    return v === true ? "Sim" : v === false ? "Não" : "—";
  }
  function aplicacaoTexto(v) {
    if (v === "codigo") return "Código";
    if (v === "automatica") return "Automática";
    return v === null || v === undefined || v === "" ? "—" : String(v);
  }
  function fmtData(iso) {
    if (iso === null || iso === undefined || iso === "") return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    return pad2(d.getDate()) + "/" + pad2(d.getMonth() + 1) + "/" + d.getFullYear() + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function vigenciaTexto(c) {
    var ini = fmtData(c && c.inicio);
    var fim = fmtData(c && c.fim);
    if (ini === "—" && fim === "—") return "—";
    if (ini !== "—" && fim !== "—") return "de " + ini + " até " + fim;
    return ini !== "—" ? "de " + ini : "até " + fim;
  }
  function textoAudiencia(c) {
    if (!c || !c.audiencia) return "—";
    var base = AUDIENCIA_LABEL[c.audiencia] || "Outro tipo";
    if (c.audiencia === "desconhecida" && c.audiencia_bruta) base += " (" + String(c.audiencia_bruta) + ")";
    if (c.audiencia_origem === "nome") base += " (provável)";
    return base;
  }
  function statusEl(c) {
    var st = c && c.status_exibicao ? String(c.status_exibicao) : "desconhecido";
    var s = el("span", STATUS_LABEL[st] || "Desconhecido", "vf-status " + (STATUS_TOM[st] || "is-empty"));
    s.setAttribute("data-status", st);
    return s;
  }
  function seloAudiencia(c) {
    if (!c || !c.audiencia || c.audiencia === "todos") return null;
    var base = AUDIENCIA_LABEL[c.audiencia] || "Outro tipo";
    var texto = c.audiencia_origem === "nome" ? base + " (provável)" : base;
    var s = el("span", texto, "vf-tag is-info cpn-selo cpn-selo-audiencia");
    return s;
  }
  function celulaDesconto(c) {
    var n = num(c && c.valor);
    if (n === null) return document.createTextNode("—");
    var wrap = el("div", null, "cpn-valor");
    wrap.appendChild(el("span", c.tipo === "percentual" ? pct(n) : brl(n), "cpn-valor__principal num"));
    wrap.appendChild(el("span", c.tipo === "percentual" ? "Percentual" : c.tipo === "valor" ? "Valor fixo" : "Outro tipo", "cpn-sub"));
    return wrap;
  }
  function textoDesconto(c) {
    var n = num(c && c.valor);
    if (n === null) {
      if (c && (c.tipo === "valor" || c.tipo === "percentual")) return "—";
      return "—";
    }
    if (c.tipo === "percentual") return pct(n) + " (percentual)";
    if (c.tipo === "valor") return brl(n) + " (valor fixo)";
    return String(n);
  }
  function celulaOrcamento(c) {
    var orc = num(c && c.orcamento);
    var saldo = num(c && c.saldo);
    if (orc === null && saldo === null) return document.createTextNode("—");
    var wrap = el("div", null, "cpn-orcamento");
    wrap.appendChild(el("span", orc === null ? "—" : brl(orc), "cpn-valor__principal num"));
    wrap.appendChild(el("span", saldo === null ? "saldo —" : "saldo " + brl(saldo), "cpn-sub"));
    return wrap;
  }
  function celulaUsos(c) {
    var u = num(c && c.usos);
    var l = num(c && c.limite_usos);
    if (u === null && l === null) return document.createTextNode("—");
    if (u === null) return document.createTextNode("— / " + inteiro(l));
    if (l === null) return document.createTextNode(inteiro(u));
    return document.createTextNode(inteiro(u) + " / " + inteiro(l));
  }
  function celulaVigencia(c) {
    var ini = fmtData(c && c.inicio);
    var fim = fmtData(c && c.fim);
    if (ini === "—" && fim === "—") return document.createTextNode("—");
    var wrap = el("div", null, "cpn-vigencia");
    if (ini !== "—") wrap.appendChild(el("span", "de " + ini, "cpn-data"));
    if (fim !== "—") wrap.appendChild(el("span", "até " + fim, "cpn-data"));
    return wrap;
  }
  function celulaDescontoConcedido(c) {
    var d = num(c && c.desconto_concedido);
    var u = num(c && c.usos);
    if (d === null && u === null) return document.createTextNode("—");
    var wrap = el("div", null, "cpn-valor cpn-desconto-concedido");
    wrap.setAttribute("title", "desde o início do cupom");
    var principal = el("span", d === null ? "—" : brl(d), "cpn-valor__principal num");
    principal.setAttribute("title", "desde o início do cupom");
    wrap.appendChild(principal);
    if (u !== null) wrap.appendChild(el("span", inteiro(u) + (u === 1 ? " uso" : " usos"), "cpn-sub"));
    return wrap;
  }

  // ---------- desempenho por período (GET .../desempenho) ----------
  function chavesDoCupom(c) {
    var out = [];
    if (!c || c.id === null || c.id === undefined) return out;
    var exato = String(c.id);
    if (exato) out.push(exato);
    var digitos = exato.replace(/\D/g, "");
    if (digitos && out.indexOf(digitos) < 0) out.push(digitos);
    return out;
  }
  function chavesAssociadasDoCupom(c, por) {
    var out = [];
    if (!por || typeof por !== "object") return out;
    chavesDoCupom(c).forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(por, k)) out.push(k);
    });
    return out;
  }
  function contagemChavesAssociadas(d) {
    var contagem = {};
    if (!d || !d.por_cupom || typeof d.por_cupom !== "object") return contagem;
    var por = d.por_cupom;
    var lista = Array.isArray(state.cupons) ? state.cupons : [];
    lista.forEach(function (c) {
      chavesAssociadasDoCupom(c, por).forEach(function (k) {
        contagem[k] = (contagem[k] || 0) + 1;
      });
    });
    return contagem;
  }
  function entradaDesempenhoDoCupom(c, d) {
    if (!d || !d.por_cupom || typeof d.por_cupom !== "object") return null;
    var por = d.por_cupom;
    var ks = chavesAssociadasDoCupom(c, por);
    if (!ks.length) return null;
    var contagem = contagemChavesAssociadas(d);
    for (var i = 0; i < ks.length; i++) {
      // Chave compartilhada por 2+ cupons da lista → associação ambígua: ninguém recebe o valor.
      if ((contagem[ks[i]] || 0) > 1) return null;
    }
    var e = por[ks[0]];
    return e && typeof e === "object" ? e : null;
  }
  function analiseAssociacao(d) {
    var analise = { algumAssociado: false, totalAssociado: 0, podeZeroReal: false, ambiguo: false };
    if (!d || d.erro || d.disponivel === false) return analise;
    var por = d.por_cupom && typeof d.por_cupom === "object" ? d.por_cupom : {};
    var contagem = contagemChavesAssociadas(d);
    var usadas = {};
    var todosValidos = true;
    Object.keys(contagem).forEach(function (k) {
      if (contagem[k] > 1) analise.ambiguo = true;
      analise.algumAssociado = true;
      if (usadas[k]) return;
      usadas[k] = true;
      var e = por[k] && typeof por[k] === "object" ? por[k] : null;
      var v = e ? num(e.desconto_periodo) : null;
      if (v === null) todosValidos = false;
      else analise.totalAssociado += v;
    });
    var totalDesc = d.total && typeof d.total === "object" ? num(d.total.desconto_periodo) : null;
    analise.podeZeroReal = !analise.ambiguo && d.parcial !== true && totalDesc !== null && todosValidos
      && Math.abs(analise.totalAssociado - totalDesc) < 0.005;
    return analise;
  }
  function celulaPeriodo(c) {
    var d = state.desempenho;
    if (!state.contaId || !d) return document.createTextNode("—");
    if (d.carregando) return el("span", "carregando…", "cpn-carregando-periodo");
    if (d.erro) return document.createTextNode("—");
    if (d.disponivel === false) {
      if (d.marketplace === "shopee" || state.marketplace === "shopee") return el("span", AVISO_PERIODO_SHOPEE, "cpn-indisponivel");
      return document.createTextNode("—");
    }
    var entrada = entradaDesempenhoDoCupom(c, d);
    if (entrada) {
      var desc = num(entrada.desconto_periodo);
      var ped = num(entrada.pedidos_periodo);
      if (desc === null) return document.createTextNode("—");
      var wrap = el("div", null, "cpn-valor cpn-periodo-valor");
      wrap.appendChild(el("span", brl(desc), "cpn-valor__principal num"));
      if (ped !== null) wrap.appendChild(el("span", inteiro(ped) + (ped === 1 ? " pedido" : " pedidos"), "cpn-sub"));
      return wrap;
    }
    if (analiseAssociacao(d).podeZeroReal) {
      var zero = el("div", null, "cpn-valor cpn-periodo-valor");
      zero.appendChild(el("span", brl(0), "cpn-valor__principal num"));
      zero.appendChild(el("span", "0 pedidos", "cpn-sub"));
      return zero;
    }
    return document.createTextNode("—");
  }

  // ---------- API ----------
  async function api(path, opts) {
    opts = opts || {};
    var res;
    try {
      res = await fetch(API_BASE + path, {
        method: opts.method || "GET",
        headers: Object.assign({ Authorization: "Bearer " + token }, opts.body ? { "Content-Type": "application/json" } : {}),
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: opts.signal,
      });
    } catch (e) {
      if (e && e.name === "AbortError") return { ok: false, abortado: true, httpStatus: 0, erro: "Requisição cancelada." };
      return { ok: false, httpStatus: 0, erro: "Falha de rede ao falar com o servidor." };
    }
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (res.status === 401) {
      return { ok: false, httpStatus: 401, erro: "Sessão expirada. Entre novamente no Portal." };
    }
    if (!data) {
      if (res.status === 403) return { ok: false, httpStatus: 403, erro: "Acesso negado a esta tela." };
      return { ok: false, httpStatus: res.status, erro: "Resposta inválida do servidor (HTTP " + res.status + ")." };
    }
    data.httpStatus = res.status;
    if (!res.ok && data.ok !== false) data.ok = false;
    return data;
  }

  function erroTexto(r) {
    r = r || {};
    var t = (r.code ? "[" + r.code + "] " : "") + (r.erro || "Erro desconhecido.");
    if (r.campo) t += " Campo: " + r.campo + ".";
    if (r.dica) t += " Dica: " + r.dica;
    if (Array.isArray(r.faltando) && r.faltando.length) t += " Faltando: " + r.faltando.join(", ") + ".";
    return t;
  }

  // ---------- flag/escrita ----------
  function camposCriar() {
    var e = state.escrita;
    return e && Array.isArray(e.campos_criar) ? e.campos_criar.filter(function (x) { return typeof x === "string" && x; }) : [];
  }
  function camposEditaveis(status) {
    var e = state.escrita;
    var m = e && e.campos_editaveis && typeof e.campos_editaveis === "object" ? e.campos_editaveis : null;
    var arr = m && Array.isArray(m[status]) ? m[status] : [];
    return arr.filter(function (x) { return typeof x === "string" && x; });
  }
  function acoesDoCupom(c) {
    if (!c || !Array.isArray(c.acoes)) return [];
    return c.acoes.filter(function (a) { return a === "editar" || a === "encerrar" || a === "excluir"; });
  }
  function aplicarEscritaNaTela() {
    var habilitada = state.escritaHabilitada === true;
    var podeCriar = state.pronto === true && habilitada && camposCriar().length > 0;
    $("btnCriarCupom").disabled = !podeCriar;
    var nota = $("notaEscrita");
    nota.textContent = NOTA_ESCRITA_OFF;
    nota.hidden = !(state.pronto === true && habilitada !== true);
  }

  // ---------- conta (vem SÓ da sidebar) ----------
  function lerContexto() {
    var vc = window.VF && window.VF.context;
    if (!vc) return { pronto: false, id: null, meta: null };
    var estado = typeof vc.getState === "function" ? vc.getState() : "READY";
    var ctx = typeof vc.getContext === "function" ? vc.getContext() : null;
    var meta = typeof vc.getAccountMeta === "function" ? vc.getAccountMeta() : null;
    var id = null;
    if (ctx && ctx.clienteContaId !== undefined && ctx.clienteContaId !== null && ctx.clienteContaId !== "") {
      var n = Number(ctx.clienteContaId);
      id = isFinite(n) ? n : null;
    }
    return { pronto: estado === "READY", id: id, meta: meta };
  }

  function mostrarConteudo(sim) { $("conteudoCupons").hidden = !sim; }
  function avisoTopo(texto, tipo) {
    limpar($("avisoTopo"));
    if (texto) $("avisoTopo").appendChild(msg(texto, tipo || "warn"));
  }

  var chaveContexto = Symbol("contexto-nao-aplicado");
  function aoMudarContexto() {
    var c = lerContexto();
    var chave = c.pronto && c.id ? c.id + ":" + (c.meta ? c.meta.marketplace : "") : "";
    if (chave === chaveContexto) return;
    chaveContexto = chave;
    validarConta(c);
  }

  async function validarConta(c) {
    // definirConta(null) ANTES da guarda: incrementa contaGen e invalida o que estava em voo.
    definirConta(null);
    var g = novaCarga("status");
    mostrarConteudo(false);
    $("cuponsRotulo").textContent = "Acompanhe e gerencie os cupons da conta.";
    if (!c.pronto || !c.id) { avisoTopo(""); return; } // o Shell mostra o estado do contexto
    var mk = c.meta && c.meta.marketplace ? String(c.meta.marketplace) : "";
    if (mk !== "meli" && mk !== "shopee") {
      avisoTopo("Cupons não estão disponíveis para este marketplace.", "warn");
      return;
    }
    avisoTopo("Verificando os cupons desta conta…", "info");
    var r = await api(CUPONS_BASE + "/contas/" + encodeURIComponent(c.id) + "/status");
    if (!vigente(g)) return;
    if (!r.ok) {
      avisoTopo(erroTexto(r), "err");
      if (r.httpStatus === 401) setTimeout(function () { window.location.replace("index.html"); }, 2500);
      return;
    }
    if (r.pronto !== true) {
      var texto = (r.code ? "[" + r.code + "] " : "") + (r.mensagem || r.erro || "Cupons indisponíveis para esta conta.");
      if (r.dica) texto += " Dica: " + r.dica;
      avisoTopo(texto, "warn");
      return;
    }
    limpar($("avisoTopo"));
    state.marketplace = mk;
    state.pronto = true;
    state.escritaHabilitada = r.escrita_habilitada === true;
    state.escrita = r.escrita && typeof r.escrita === "object" ? r.escrita : null;
    aplicarEscritaNaTela();
    var nome = c.meta && c.meta.nome ? String(c.meta.nome) : null;
    $("cuponsRotulo").textContent = nome ? "Cupons da conta " + nome + "." : "Acompanhe e gerencie os cupons da conta.";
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
    state.cupons = [];
    state.resumoTotal = null;
    state.avisosLista = [];
    state.truncado = false;
    state.erroLista = false;
    state.listaCarregada = false;
    cancelarDesempenho();
    state.desempenho = null;
    state.desempenhoPendente = false;
    state.periodo = { de: null, ate: null };
    state.periodoErro = null;
    limpar($("avisoOperacao"));
    limpar($("avisoLista"));
    limpar($("avisoDesempenho"));
    limpar($("corpoCupons"));
    limpar($("resumoCupons"));
    limpar($("periodoErro"));
    $("periodoErro").hidden = true;
    $("vazioCupons").hidden = true;
    if (novo) {
      state.periodo = carregarPeriodoSalvo(novo) || periodoPadrao();
      state.desempenhoPendente = true;
      preencherInputsPeriodo();
      renderPeriodoUI();
      renderResumo();
      renderDesempenhoAvisos();
      renderCarregandoLista();
      carregarLista(true);
    } else {
      state.pronto = false;
      state.marketplace = null;
      state.escritaHabilitada = false;
      state.escrita = null;
      aplicarEscritaNaTela();
      preencherInputsPeriodo();
      renderPeriodoUI();
      renderResumo();
      renderLista();
    }
  }

  // ---------- período (UI + persistência por conta em sessionStorage) ----------
  function preencherInputsPeriodo() {
    var p = state.periodo || {};
    $("periodoDe").value = dataIsoReal(p.de) ? p.de : "";
    $("periodoAte").value = dataIsoReal(p.ate) ? p.ate : "";
  }
  function renderPeriodoErro() {
    var box = $("periodoErro");
    if (state.periodoErro) {
      box.textContent = state.periodoErro;
      box.hidden = false;
    } else {
      box.textContent = "";
      box.hidden = true;
    }
  }
  function renderPeriodoUI() {
    var p = state.periodo || {};
    $("periodoRotulo").textContent = rotuloPeriodo(p);
    var ativo = atalhoAtivoPeriodo(p);
    var botoes = document.querySelectorAll("#periodoAtalhos [data-periodo]");
    Array.prototype.forEach.call(botoes, function (b) {
      var chave = b.getAttribute("data-periodo");
      var marcado = chave === ativo;
      b.setAttribute("aria-pressed", marcado ? "true" : "false");
      if (marcado) b.classList.add("is-ativo"); else b.classList.remove("is-ativo");
    });
    renderPeriodoErro();
  }
  function dispararDesempenhoDoPeriodo() {
    if (!state.contaId) return;
    if (state.listaCarregada) {
      carregarDesempenho();
    } else {
      state.desempenhoPendente = true;
    }
  }
  function definirPeriodo(de, ate) {
    if (!state.contaId) return;
    state.periodo = { de: de, ate: ate };
    state.periodoErro = null;
    salvarPeriodo(state.contaId, state.periodo);
    preencherInputsPeriodo();
    renderPeriodoUI();
    dispararDesempenhoDoPeriodo();
  }
  function aplicarAtalhoPeriodo(chave) {
    if (!state.contaId) return;
    if (chave === "personalizado") {
      var inp = $("periodoDe");
      if (inp && typeof inp.focus === "function") inp.focus();
      return;
    }
    var p = atalhoParaPeriodo(chave, hojeBrtIso());
    definirPeriodo(p.de, p.ate);
  }
  function aplicarPeriodoPersonalizado() {
    if (!state.contaId) return;
    var de = String($("periodoDe").value || "");
    var ate = String($("periodoAte").value || "");
    var v = validarPeriodo(de, ate);
    if (!v.ok) {
      state.periodoErro = v.erro;
      renderPeriodoErro();
      return;
    }
    definirPeriodo(de, ate);
  }

  // ---------- lista ----------
  function parametrosLista(f) {
    return "status=" + encodeURIComponent(f.status || "")
      + "&tipo=" + encodeURIComponent(f.tipo || "")
      + "&audiencia=" + encodeURIComponent(f.audiencia || "")
      + "&exclusivo=" + encodeURIComponent(f.exclusivo || "")
      + "&busca=" + encodeURIComponent(f.busca || "");
  }

  async function carregarLista(limparAviso) {
    if (!state.contaId) { renderLista(); return; }
    var g = novaCarga("lista");
    var contaId = state.contaId;
    if (limparAviso) { limpar($("avisoLista")); state.avisosLista = []; state.truncado = false; }
    state.erroLista = false;
    renderCarregandoLista();
    var r = await api(CUPONS_BASE + "/contas/" + encodeURIComponent(contaId) + "/cupons?" + parametrosLista(state.filtros));
    if (!vigente(g)) return;
    state.listaCarregada = true;
    if (!r.ok) {
      state.erroLista = true;
      state.cupons = [];
      renderLista();
      $("avisoLista").appendChild(msg(erroTexto(r), "err"));
      dispararDesempenhoSePendente();
      return;
    }
    state.cupons = Array.isArray(r.cupons) ? r.cupons : [];
    state.resumoTotal = r.resumoTotal && typeof r.resumoTotal === "object" ? r.resumoTotal : null;
    state.avisosLista = Array.isArray(r.avisos) ? r.avisos : [];
    state.truncado = r.truncado === true;
    renderResumo();
    renderAvisosLista();
    renderLista();
    dispararDesempenhoSePendente();
  }
  function dispararDesempenhoSePendente() {
    if (!state.contaId || !state.desempenhoPendente) return;
    state.desempenhoPendente = false;
    carregarDesempenho();
  }
  function cancelarDesempenho() {
    if (state.desempenhoCtl) {
      try { state.desempenhoCtl.abort(); } catch (e) { /* já encerrado */ }
      state.desempenhoCtl = null;
    }
  }
  async function carregarDesempenho() {
    if (!state.contaId) return;
    var p = state.periodo;
    if (!p || !dataIsoReal(p.de) || !dataIsoReal(p.ate)) return;
    state.desempenhoPendente = false;
    cancelarDesempenho();
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    state.desempenhoCtl = ctl;
    var g = novaCarga("desempenho");
    var contaId = state.contaId;
    var de = p.de, ate = p.ate;
    state.desempenho = {
      carregando: true, erro: null, disponivel: null, marketplace: state.marketplace,
      periodo: { de: de, ate: ate }, por_cupom: {}, total: null, parcial: false, avisos: [],
    };
    renderDesempenho();
    var r = await api(
      CUPONS_BASE + "/contas/" + encodeURIComponent(contaId) + "/desempenho?de=" + encodeURIComponent(de) + "&ate=" + encodeURIComponent(ate),
      { signal: ctl ? ctl.signal : undefined }
    );
    if (!vigente(g) || state.contaId !== contaId) return;
    if (!state.periodo || state.periodo.de !== de || state.periodo.ate !== ate) return;
    if (state.desempenhoCtl === ctl) state.desempenhoCtl = null;
    if (r.abortado) return;
    if (!r.ok) {
      state.desempenho = {
        carregando: false, erro: r, disponivel: null, marketplace: state.marketplace,
        periodo: { de: de, ate: ate }, por_cupom: {}, total: null, parcial: false, avisos: [],
      };
      renderDesempenho();
      return;
    }
    var por = r.por_cupom && typeof r.por_cupom === "object" && !Array.isArray(r.por_cupom) ? r.por_cupom : {};
    var disponivel = r.disponivel !== false;
    var total = disponivel && r.total && typeof r.total === "object" && !Array.isArray(r.total) ? r.total : null;
    state.desempenho = {
      carregando: false,
      erro: null,
      disponivel: disponivel,
      marketplace: r.marketplace === "shopee" ? "shopee" : (r.marketplace === "meli" ? "meli" : state.marketplace),
      periodo: { de: de, ate: ate },
      por_cupom: disponivel ? por : {},
      total: total,
      parcial: r.parcial === true,
      avisos: Array.isArray(r.avisos) ? r.avisos.filter(function (x) { return x !== null && x !== undefined && x !== ""; }).map(function (x) { return String(x); }) : [],
    };
    renderDesempenho();
  }
  function renderDesempenho() {
    renderResumo();
    renderDesempenhoAvisos();
    atualizarCelulasPeriodo();
  }
  function renderDesempenhoAvisos() {
    var box = $("avisoDesempenho");
    limpar(box);
    if (!state.contaId) return;
    var d = state.desempenho;
    if (!d || d.carregando) return;
    if (d.erro) {
      box.appendChild(msg(erroTexto(d.erro), "err"));
      return;
    }
    var temParcial = false;
    (d.avisos || []).forEach(function (a) {
      if (/parcial/i.test(a)) temParcial = true;
      box.appendChild(msg(a, "warn"));
    });
    if (d.parcial === true && !temParcial) box.appendChild(msg(AVISO_PARCIAL, "warn"));
    if (d.disponivel === false) {
      if (!(d.avisos || []).length) {
        box.appendChild(msg(d.marketplace === "shopee" || state.marketplace === "shopee"
          ? AVISO_PERIODO_SHOPEE + ": só o acumulado do cupom."
          : "Período indisponível.", "warn"));
      }
      return;
    }
    var analise = analiseAssociacao(d);
    var totalDesc = d.total && typeof d.total === "object" ? num(d.total.desconto_periodo) : null;
    if (analise.ambiguo || (totalDesc !== null && totalDesc > 0 && !analise.algumAssociado)) {
      box.appendChild(msg(AVISO_NAO_ASSOCIADO, "warn"));
    }
  }
  function atualizarCelulasPeriodo() {
    var linhas = document.querySelectorAll("#corpoCupons tr[data-cupom-id]");
    Array.prototype.forEach.call(linhas, function (tr) {
      var id = tr.getAttribute("data-cupom-id");
      var cupom = null;
      var lista = Array.isArray(state.cupons) ? state.cupons : [];
      for (var i = 0; i < lista.length; i++) {
        if (lista[i] && lista[i].id !== null && lista[i].id !== undefined && String(lista[i].id) === id) { cupom = lista[i]; break; }
      }
      var celula = tr.querySelector("td.cpn-col-periodo");
      if (!celula || !cupom) return;
      limpar(celula);
      var conteudo = celulaPeriodo(cupom);
      if (conteudo && conteudo.nodeType) celula.appendChild(conteudo);
      else celula.textContent = conteudo == null ? "—" : String(conteudo);
    });
  }

  function renderCarregandoLista() {
    $("vazioCupons").hidden = true;
    var corpo = $("corpoCupons");
    limpar(corpo);
    linhaCarregando(corpo, COLUNAS, "Carregando cupons…");
  }

  function renderResumo() {
    var box = $("resumoCupons");
    limpar(box);
    var r = state.resumoTotal;
    var itens = [
      ["total", "Total", r ? r.total : null],
      ["ativos", "Ativos", r ? r.ativos : null],
      ["agendados", "Agendados", r ? r.agendados : null],
      ["encerrados", "Encerrados", r ? r.encerrados : null],
    ];
    itens.forEach(function (par) {
      var card = el("div", null, "vf-kpi cpn-kpi");
      card.setAttribute("data-kpi", par[0]);
      card.appendChild(el("span", par[1], "vf-kpi__label"));
      card.appendChild(el("span", par[2] === null || par[2] === undefined ? "—" : String(par[2]), "vf-kpi__value"));
      box.appendChild(card);
    });
    var cardPeriodo = el("div", null, "vf-kpi cpn-kpi cpn-kpi--periodo");
    cardPeriodo.setAttribute("data-kpi", "desconto_periodo");
    cardPeriodo.appendChild(el("span", "Desconto concedido no período", "vf-kpi__label"));
    var d = state.desempenho;
    var valor = "—";
    if (state.contaId && d && !d.carregando && !d.erro && d.disponivel !== false && d.total && typeof d.total === "object") {
      var n = num(d.total.desconto_periodo);
      if (n !== null) valor = brl(n);
    }
    cardPeriodo.appendChild(el("span", valor, "vf-kpi__value"));
    var rotulo = rotuloPeriodo(state.periodo);
    var sub = el("span", rotulo, "cpn-sub cpn-kpi__sub");
    if (rotulo !== "—") sub.setAttribute("title", "Período: " + rotulo);
    cardPeriodo.appendChild(sub);
    box.appendChild(cardPeriodo);
  }

  function renderAvisosLista() {
    var box = $("avisoLista");
    limpar(box);
    var avisos = state.avisosLista || [];
    var temAvisoTruncado = false;
    avisos.forEach(function (a) {
      if (a === null || a === undefined || a === "") return;
      var t = String(a);
      if (/truncad/i.test(t)) temAvisoTruncado = true;
      box.appendChild(msg(t, "warn"));
    });
    if (state.truncado === true && !temAvisoTruncado) {
      box.appendChild(msg("Lista truncada: alguns cupons podem não aparecer.", "warn"));
    }
  }

  function montarLinha(c) {
    var tr = el("tr");
    tr.setAttribute("data-cupom-id", c.id == null ? "" : String(c.id));

    var nomeWrap = el("div", null, "cpn-cupom");
    nomeWrap.appendChild(el("span", textoOu(c.nome), "cpn-cupom__nome"));
    var selos = el("div", null, "cpn-selos");
    if (c.exclusivo_minha_pagina === true) selos.appendChild(el("span", "Exclusivo Minha página", "vf-tag is-primary cpn-selo cpn-selo-exclusivo"));
    var seloAud = seloAudiencia(c);
    if (seloAud) selos.appendChild(seloAud);
    if (selos.childNodes.length) nomeWrap.appendChild(selos);
    if (c.motivo_somente_leitura) nomeWrap.appendChild(el("span", String(c.motivo_somente_leitura), "cpn-nota-somente-leitura"));
    tr.appendChild(td(nomeWrap, null, "Cupom"));

    var cod = celulaDescontoConcedido(c);
    tr.appendChild(td(cod, "num cpn-col-desconto-concedido", "Desconto concedido"));
    tr.appendChild(td(celulaDesconto(c), null, "Desconto"));
    tr.appendChild(td(brl(c.valor_minimo), "num", "Mínimo"));
    tr.appendChild(td(brl(c.desconto_maximo), "num", "Teto"));
    tr.appendChild(td(celulaOrcamento(c), "num", "Orçamento / saldo"));
    tr.appendChild(td(celulaUsos(c), "num", "Usos"));
    tr.appendChild(td(celulaPeriodo(c), "num cpn-col-periodo", "No período"));
    tr.appendChild(td(celulaVigencia(c), null, "Vigência"));
    var stTd = td(null, null, "Status");
    stTd.appendChild(statusEl(c));
    tr.appendChild(stTd);

    var acTd = td(null, "cpn-col-acoes");
    var bDet = btn("Detalhe", "secondary");
    bDet.className += " cpn-btn-detalhe";
    bDet.setAttribute("data-acao", "detalhe");
    bDet.addEventListener("click", function () { abrirDetalhe(c.id); });
    acTd.appendChild(bDet);
    tr.appendChild(acTd);
    return tr;
  }

  function renderLista() {
    var corpo = $("corpoCupons");
    limpar(corpo);
    var vazio = $("vazioCupons");
    if (!state.contaId) {
      vazio.hidden = true;
      linhaVazia(corpo, COLUNAS, "Selecione uma conta para ver os cupons.");
      return;
    }
    if (state.erroLista) {
      vazio.hidden = true;
      linhaVazia(corpo, COLUNAS, "Não foi possível carregar os cupons.");
      renderDesempenhoAvisos();
      return;
    }
    var lista = Array.isArray(state.cupons) ? state.cupons : [];
    if (!lista.length) {
      linhaVazia(corpo, COLUNAS, "Nenhum cupom encontrado.");
      vazio.hidden = false;
      renderDesempenhoAvisos();
      return;
    }
    vazio.hidden = true;
    lista.forEach(function (c) {
      if (!c || typeof c !== "object") return;
      corpo.appendChild(montarLinha(c));
    });
    renderDesempenhoAvisos();
  }

  // ---------- drawers ----------
  var drawerAberto = null;
  var origemFoco = null;
  function abrirDrawer(id) {
    if (drawerAberto && drawerAberto !== id) fecharDrawerAtual();
    var d = $(id);
    if (!d) return;
    if (drawerAberto !== id) origemFoco = document.activeElement;
    d.hidden = false;
    void d.offsetWidth;
    d.classList.add("is-open");
    $("cpnBackdrop").classList.add("is-open");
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
      $("cpnBackdrop").classList.remove("is-open");
      if (origemFoco && document.contains(origemFoco) && typeof origemFoco.focus === "function") origemFoco.focus({ preventScroll: true });
      origemFoco = null;
    }
  }
  function fecharDrawerAtual() {
    if (drawerAberto === "cardDetalhe") fecharDetalhe();
    else if (drawerAberto === "cardCriar") fecharCriar();
  }
  function fecharDetalhe() {
    esconderDrawer("cardDetalhe");
    state.seq.detalhe++;
    state.seq.op++;
    state.detalheId = null;
    state.detalhe = null;
    state.op = null;
    limpar($("opPainel"));
    $("opPainel").hidden = true;
    limpar($("detalheCabecalho"));
    limpar($("avisoDetalhe"));
    limpar($("detalheNotaLeitura"));
    $("detalheNotaLeitura").hidden = true;
    limpar($("detalheId"));
    limpar($("detalheSub"));
  }
  function fecharCriar() {
    esconderDrawer("cardCriar");
    state.seq.op++;
    state.op = null;
    limpar($("criarPainel"));
  }

  // ---------- detalhe ----------
  function adicionarItemDetalhe(box, rotulo, valor, extraCls) {
    var item = el("div", null, "cpn-resumo__item");
    item.appendChild(el("span", rotulo, "cpn-resumo__rotulo"));
    var v = el("span", null, "cpn-resumo__valor" + (extraCls ? " " + extraCls : ""));
    if (valor != null && valor.nodeType) v.appendChild(valor);
    else v.textContent = valor === null || valor === undefined ? "—" : String(valor);
    item.appendChild(v);
    box.appendChild(item);
  }

  function renderDetalhe() {
    var c = state.detalhe;
    var box = $("detalheCabecalho");
    limpar(box);
    var nota = $("detalheNotaLeitura");
    limpar(nota);
    if (!c) {
      $("detalheSub").textContent = "";
      nota.hidden = true;
      renderDetalheAcoes();
      return;
    }
    $("detalheId").textContent = c.id == null ? "—" : String(c.id);
    var mk = c.marketplace === "meli" ? "Mercado Livre" : c.marketplace === "shopee" ? "Shopee" : (c.marketplace ? String(c.marketplace) : "—");
    $("detalheSub").textContent = textoOu(c.nome) + " · " + mk;
    adicionarItemDetalhe(box, "Nome", textoOu(c.nome));
    adicionarItemDetalhe(box, "Código", textoOu(c.codigo), "vf-mono");
    adicionarItemDetalhe(box, "Status", statusEl(c));
    adicionarItemDetalhe(box, "Desconto", textoDesconto(c));
    adicionarItemDetalhe(box, "Mínimo da compra", brl(c.valor_minimo));
    adicionarItemDetalhe(box, "Teto", brl(c.desconto_maximo));
    adicionarItemDetalhe(box, "Orçamento", brl(c.orcamento));
    adicionarItemDetalhe(box, "Saldo", brl(c.saldo));
    adicionarItemDetalhe(box, "Usos", celulaUsos(c));
    adicionarItemDetalhe(box, "Limite de usos", c.limite_usos === null || c.limite_usos === undefined ? "—" : inteiro(c.limite_usos));
    adicionarItemDetalhe(box, "Início", fmtData(c.inicio));
    adicionarItemDetalhe(box, "Fim", fmtData(c.fim));
    adicionarItemDetalhe(box, "Audiência", textoAudiencia(c));
    adicionarItemDetalhe(box, "Exclusivo Minha página", boolTexto(c.exclusivo_minha_pagina));
    adicionarItemDetalhe(box, "Aplicação", aplicacaoTexto(c.aplicacao));
    adicionarItemDetalhe(box, "Renovação automática", boolTexto(c.renovacao_automatica));
    adicionarItemDetalhe(box, "Todos os anúncios", boolTexto(c.todos_anuncios));
    adicionarItemDetalhe(box, "Itens", c.itens_total === null || c.itens_total === undefined ? "—" : inteiro(c.itens_total));
    if (c.motivo_somente_leitura) {
      nota.appendChild(el("span", "Somente leitura", "cpn-leitura__rotulo"));
      nota.appendChild(el("span", String(c.motivo_somente_leitura)));
      nota.hidden = false;
    } else {
      nota.hidden = true;
    }
    renderDetalheAcoes();
  }

  function renderDetalheAcoes() {
    var c = state.detalhe;
    var habilitada = state.escritaHabilitada === true;
    var acoes = habilitada ? acoesDoCupom(c) : [];
    $("detalheAcoes").hidden = acoes.length === 0;
    $("btnDetalheEditar").hidden = acoes.indexOf("editar") < 0;
    $("btnDetalheEncerrar").hidden = acoes.indexOf("encerrar") < 0;
    $("btnDetalheExcluir").hidden = acoes.indexOf("excluir") < 0;
    if (acoes.length === 0 && !state.op) {
      limpar($("opPainel"));
      $("opPainel").hidden = true;
    }
  }

  async function abrirDetalhe(cupomId) {
    if (!state.contaId || cupomId === null || cupomId === undefined || cupomId === "") return;
    var id = String(cupomId);
    state.seq.detalhe++;
    state.seq.op++;
    state.op = null;
    state.detalheId = id;
    state.detalhe = null;
    abrirDrawer("cardDetalhe");
    $("detalheId").textContent = id;
    $("detalheSub").textContent = "";
    limpar($("avisoDetalhe"));
    limpar($("detalheCabecalho"));
    limpar($("detalheNotaLeitura"));
    $("detalheNotaLeitura").hidden = true;
    $("detalheAcoes").hidden = true;
    limpar($("opPainel"));
    $("opPainel").hidden = true;
    $("detalheCabecalho").appendChild(el("p", "Carregando detalhe do cupom…", "cpn-hint"));
    var g = novaCarga("detalhe");
    var contaId = state.contaId;
    var r = await api(CUPONS_BASE + "/contas/" + encodeURIComponent(contaId) + "/cupons/" + encodeURIComponent(id));
    if (!vigente(g) || state.detalheId !== id) return;
    if (!r.ok) {
      limpar($("detalheCabecalho"));
      $("avisoDetalhe").appendChild(msg(erroTexto(r), "err"));
      return;
    }
    state.detalhe = r.cupom && typeof r.cupom === "object" ? r.cupom : null;
    renderDetalhe();
  }

  // ---------- operações de escrita (criar / editar / encerrar / excluir) ----------
  function painelDaOp(op) {
    return $(op && op.escopo === "criar" ? "criarPainel" : "opPainel");
  }
  function gerarIdempotencyKey() {
    var alfabeto = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    var aleatorio = "";
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      var buf = new Uint8Array(12);
      window.crypto.getRandomValues(buf);
      for (var i = 0; i < buf.length; i++) aleatorio += alfabeto.charAt(buf[i] % alfabeto.length);
    } else {
      for (var j = 0; j < 16; j++) aleatorio += alfabeto.charAt(Math.floor(Math.random() * alfabeto.length));
    }
    return "cpn-" + Date.now().toString(36) + "-" + aleatorio;
  }
  function rotuloCampo(k) { return ROTULO_CAMPO[k] || String(k); }
  function camposDoForm(op) {
    var lista = op.acao === "criar" ? (op.campos || camposCriar()) : (op.editaveis || camposEditaveis(op.cupom && op.cupom.status_exibicao));
    return lista.slice().sort(function (a, b) {
      var ia = ORDEM_CAMPOS.indexOf(a);
      var ib = ORDEM_CAMPOS.indexOf(b);
      if (ia < 0) ia = 100;
      if (ib < 0) ib = 100;
      return ia - ib;
    });
  }
  function inputsIniciaisCriar(campos) {
    var out = {};
    campos.forEach(function (k) { out[k] = ""; });
    if (campos.indexOf("tipo") >= 0) out.tipo = "valor";
    if (campos.indexOf("inicio") >= 0) out.inicio = inputLocalDe(new Date());
    if (campos.indexOf("fim") >= 0) out.fim = inputLocalDe(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
    return out;
  }
  function inputDoCupom(c, k) {
    var v = c ? c[k] : null;
    if (v === null || v === undefined) return "";
    if (k === "inicio" || k === "fim") return isoParaInputLocal(v);
    return String(v);
  }
  function inputsIniciaisEdicao(cupom, editaveis) {
    var out = {};
    editaveis.forEach(function (k) { out[k] = inputDoCupom(cupom, k); });
    return out;
  }
  function tipoSelecionado(op, escopoEl) {
    var sel = escopoEl ? escopoEl.querySelector('[data-campo="tipo"]') : null;
    if (sel) return sel.value;
    if (op && op.cupom && op.cupom.tipo) return op.cupom.tipo;
    if (op && op.inputs && op.inputs.tipo) return op.inputs.tipo;
    return "valor";
  }
  function atualizarVisibilidadeTeto(op, escopoEl) {
    var wrap = escopoEl ? escopoEl.querySelector('[data-campo-wrap="desconto_maximo"]') : null;
    if (!wrap) return;
    var mostrar = tipoSelecionado(op, escopoEl) === "percentual";
    wrap.hidden = !mostrar;
    var input = wrap.querySelector('[data-campo="desconto_maximo"]');
    if (input) {
      input.disabled = !mostrar;
      if (!mostrar && input.getAttribute("aria-invalid") === "true") {
        input.removeAttribute("aria-invalid");
      }
    }
  }
  function sincronizarInputs(op, painel) {
    if (!op.inputs) op.inputs = {};
    var ctrls = painel.querySelectorAll("[data-campo]");
    Array.prototype.forEach.call(ctrls, function (c) {
      var k = c.getAttribute("data-campo");
      if (k) op.inputs[k] = c.value;
    });
  }

  function abrirCriar() {
    if (!state.contaId || state.escritaHabilitada !== true) return;
    var campos = camposCriar();
    if (!campos.length) return;
    state.seq.op++;
    state.op = {
      escopo: "criar",
      acao: "criar",
      cupomId: null,
      cupom: null,
      etapa: "form",
      campos: campos,
      editaveis: null,
      inputs: inputsIniciaisCriar(campos),
      inputsIniciais: null,
      valores: null,
      preparo: null,
      idempotencyKey: null,
      erro: null,
      errosCampo: null,
      executando: false,
      enviandoPreparo: false,
      confirmoReforcado: false,
    };
    abrirDrawer("cardCriar");
    renderOp();
  }

  function iniciarEdicao() {
    var c = state.detalhe;
    if (!c || state.escritaHabilitada !== true) return;
    if (acoesDoCupom(c).indexOf("editar") < 0) return;
    var editaveis = camposEditaveis(c.status_exibicao);
    state.seq.op++;
    if (!editaveis.length) {
      state.op = {
        escopo: "detalhe", acao: "editar", cupomId: c.id, cupom: c, etapa: "inicial",
        inputs: {}, valores: null, preparo: null, idempotencyKey: null,
        erro: { ok: false, erro: "Este cupom não tem campos editáveis." }, errosCampo: null,
        executando: false, enviandoPreparo: false, confirmoReforcado: false,
      };
      renderOp();
      return;
    }
    var inputs = inputsIniciaisEdicao(c, editaveis);
    state.op = {
      escopo: "detalhe",
      acao: "editar",
      cupomId: c.id,
      cupom: c,
      etapa: "form",
      campos: null,
      editaveis: editaveis,
      inputs: inputs,
      inputsIniciais: Object.assign({}, inputs),
      valores: null,
      preparo: null,
      idempotencyKey: null,
      erro: null,
      errosCampo: null,
      executando: false,
      enviandoPreparo: false,
      confirmoReforcado: false,
    };
    renderOp();
  }

  function iniciarAcaoSimples(acao) {
    var c = state.detalhe;
    if (!c || state.escritaHabilitada !== true) return;
    if (acoesDoCupom(c).indexOf(acao) < 0) return;
    var op = {
      escopo: "detalhe",
      acao: acao,
      cupomId: c.id,
      cupom: c,
      etapa: "inicial",
      campos: null,
      editaveis: null,
      inputs: {},
      inputsIniciais: null,
      valores: {},
      preparo: null,
      idempotencyKey: null,
      erro: null,
      errosCampo: null,
      executando: false,
      enviandoPreparo: false,
      confirmoReforcado: false,
    };
    state.seq.op++;
    state.op = op;
    prepararDireto(op);
  }

  async function prepararDireto(op) {
    if (!op || op !== state.op || op.enviandoPreparo) return;
    if (!op.cupomId || !state.contaId) return;
    op.enviandoPreparo = true;
    op.erro = null;
    op.etapa = "preparando";
    var seqOp = ++state.seq.op;
    var gConta = state.contaGen;
    var contaId = state.contaId;
    renderOp();
    var r = await api(CUPONS_BASE + "/contas/" + encodeURIComponent(contaId) + "/preparar", {
      method: "POST",
      body: { acao: op.acao, cupomId: op.cupomId },
    });
    op.enviandoPreparo = false;
    if (gConta !== state.contaGen || state.seq.op !== seqOp || state.op !== op) return;
    if (!aplicarPreparo(op, r)) {
      op.etapa = "inicial";
      renderOp();
      return;
    }
    renderOp();
  }

  function aplicarPreparo(op, r) {
    if (!r || r.ok !== true || r.operacaoId === undefined || r.operacaoId === null || !r.fingerprint) {
      op.preparo = null;
      op.idempotencyKey = null;
      op.erro = r && r.ok === false ? r : { ok: false, erro: "Resposta de preparação incompleta do servidor." };
      return false;
    }
    op.preparo = {
      operacaoId: String(r.operacaoId),
      fingerprint: String(r.fingerprint),
      acao: r.acao || op.acao,
      marketplace: r.marketplace || state.marketplace,
      cupomId: r.cupomId !== undefined && r.cupomId !== null ? String(r.cupomId) : op.cupomId,
      de: r.de && typeof r.de === "object" && !Array.isArray(r.de) ? r.de : null,
      para: r.para && typeof r.para === "object" && !Array.isArray(r.para) ? r.para : {},
      riscos: Array.isArray(r.riscos) ? r.riscos.map(function (x) { return String(x); }) : [],
      avisos: Array.isArray(r.avisos) ? r.avisos.map(function (x) { return String(x); }) : [],
      confirmacaoReforcada: r.confirmacao_reforcada === true,
      expiraEm: r.expiraEm ? String(r.expiraEm) : null,
    };
    op.erro = null;
    op.errosCampo = null;
    op.confirmoReforcado = false;
    op.etapa = "revisao";
    op.idempotencyKey = gerarIdempotencyKey();
    return true;
  }

  function coletarFormulario(op, painel) {
    sincronizarInputs(op, painel);
    var campos = camposDoForm(op);
    var erros = {};
    var valores = {};
    var brutos = {};
    var tipo = tipoSelecionado(op, painel);
    campos.forEach(function (key) {
      var meta = CAMPOS[key] || { label: key, tipo: "texto", obrigatorio: false };
      var ctrl = painel.querySelector('[data-campo="' + key + '"]');
      var bruto = ctrl ? String(ctrl.value == null ? "" : ctrl.value) : "";
      brutos[key] = bruto;
      var limpo = bruto.trim();
      if (key === "desconto_maximo") {
        if (tipo !== "percentual" || limpo === "") { valores[key] = null; return; }
        var nTeto = Number(limpo);
        if (!isFinite(nTeto)) { erros[key] = "Informe um número válido."; return; }
        if (nTeto < 0) { erros[key] = "Informe um número maior ou igual a zero."; return; }
        valores[key] = nTeto;
        return;
      }
      if (meta.tipo === "numero" || meta.tipo === "inteiro") {
        if (limpo === "") {
          if (meta.obrigatorio) { erros[key] = "Campo obrigatório."; return; }
          valores[key] = null;
          return;
        }
        var n = Number(limpo);
        if (!isFinite(n)) { erros[key] = "Informe um número válido."; return; }
        if (meta.tipo === "inteiro" && (!Number.isInteger(n) || n < 1)) { erros[key] = "Informe um número inteiro maior ou igual a 1."; return; }
        if (key === "valor" && n <= 0) { erros[key] = "Informe um valor maior que zero."; return; }
        if (key === "valor_minimo" && n < 0) { erros[key] = "Informe um valor maior ou igual a zero."; return; }
        if (key === "orcamento" && n < 0) { erros[key] = "Informe um valor maior ou igual a zero."; return; }
        valores[key] = n;
        return;
      }
      if (meta.tipo === "datahora") {
        if (limpo === "") {
          if (meta.obrigatorio) { erros[key] = "Campo obrigatório."; return; }
          valores[key] = null;
          return;
        }
        var d = new Date(limpo);
        if (isNaN(d.getTime())) { erros[key] = "Informe uma data e hora válidas."; return; }
        valores[key] = d.toISOString();
        return;
      }
      if (meta.tipo === "select") {
        if (!limpo) {
          if (meta.obrigatorio) { erros[key] = "Campo obrigatório."; return; }
          valores[key] = null;
          return;
        }
        valores[key] = limpo;
        return;
      }
      if (key === "nome") {
        if (!limpo) { erros[key] = "Informe o nome do cupom."; return; }
        if (limpo.length > 60) { erros[key] = "O nome deve ter no máximo 60 caracteres."; return; }
        valores[key] = limpo;
        return;
      }
      if (key === "codigo") {
        valores[key] = limpo === "" ? null : limpo;
        return;
      }
      if (!limpo && meta.obrigatorio) { erros[key] = "Campo obrigatório."; return; }
      valores[key] = limpo === "" ? null : limpo;
    });

    if (Object.keys(erros).length) {
      op.errosCampo = erros;
      return { ok: false };
    }
    op.errosCampo = null;

    if (op.acao === "editar") {
      var iniciais = op.inputsIniciais || {};
      var alterados = {};
      campos.forEach(function (key) {
        var antesBruto = Object.prototype.hasOwnProperty.call(iniciais, key) ? String(iniciais[key] == null ? "" : iniciais[key]) : "";
        if (brutos[key] !== antesBruto) alterados[key] = normalizarParaComparar(key, valores[key]);
      });
      // Trocou o tipo para "valor": o teto perde sentido e vai como null (limpa o antigo).
      if (campos.indexOf("desconto_maximo") >= 0 && tipo !== "percentual") {
        var tetoAtual = num(op.cupom ? op.cupom.desconto_maximo : null);
        if (tetoAtual !== null && !Object.prototype.hasOwnProperty.call(alterados, "desconto_maximo")) {
          alterados.desconto_maximo = null;
        }
      }
      return { ok: true, valores: alterados };
    }
    return { ok: true, valores: valores };
  }

  function normalizarParaComparar(key, v) {
    if (v === undefined) return null;
    return v;
  }

  async function prepararFormulario(op) {
    if (!op || op !== state.op || op.enviandoPreparo) return;
    var painel = painelDaOp(op);
    if (!painel) return;
    var coleta = coletarFormulario(op, painel);
    if (!coleta.ok) { renderOp(); return; }
    if (op.acao === "editar" && Object.keys(coleta.valores).length === 0) {
      op.erro = { ok: false, erro: "Altere ao menos um campo antes de preparar a edição." };
      renderOp();
      return;
    }
    if (!state.contaId) return;
    op.enviandoPreparo = true;
    op.erro = null;
    op.valores = coleta.valores;
    op.etapa = "preparando";
    var seqOp = ++state.seq.op;
    var gConta = state.contaGen;
    var contaId = state.contaId;
    renderOp();
    var body = { acao: op.acao };
    if (op.acao === "criar") body.valores = coleta.valores;
    else if (op.acao === "editar") { body.cupomId = op.cupomId; body.valores = coleta.valores; }
    var r = await api(CUPONS_BASE + "/contas/" + encodeURIComponent(contaId) + "/preparar", { method: "POST", body: body });
    op.enviandoPreparo = false;
    if (gConta !== state.contaGen || state.seq.op !== seqOp || state.op !== op) return;
    if (!aplicarPreparo(op, r)) {
      op.etapa = "form";
      renderOp();
      return;
    }
    renderOp();
  }

  function voltarDaRevisao(op) {
    if (!op || op !== state.op || op.executando) return;
    state.seq.op++;
    op.preparo = null;
    op.idempotencyKey = null;
    op.confirmoReforcado = false;
    op.erro = null;
    op.etapa = op.acao === "criar" || op.acao === "editar" ? "form" : "inicial";
    renderOp();
  }

  async function executarOp(op) {
    if (!op || op !== state.op) return;
    if (op.executando) return;
    var prep = op.preparo;
    if (!prep || !prep.operacaoId || !prep.fingerprint) return;
    if (prep.confirmacaoReforcada === true && op.confirmoReforcado !== true) return;
    if (!op.idempotencyKey) op.idempotencyKey = gerarIdempotencyKey();
    if (!state.contaId) return;
    op.executando = true;
    op.erro = null;
    var seqOp = ++state.seq.op;
    var gConta = state.contaGen;
    var contaId = state.contaId;
    var painel = painelDaOp(op);
    if (painel) {
      var botoes = painel.querySelectorAll("[data-cpn-acao]");
      Array.prototype.forEach.call(botoes, function (b) { b.disabled = true; });
    }
    var corpoExec = { operacaoId: prep.operacaoId, fingerprint: prep.fingerprint, idempotencyKey: op.idempotencyKey };
    if (prep.confirmacaoReforcada === true) corpoExec.confirmacaoReforcada = true;
    var r = await api(CUPONS_BASE + "/contas/" + encodeURIComponent(contaId) + "/executar", {
      method: "POST",
      body: corpoExec,
    });
    op.executando = false;
    if (gConta !== state.contaGen || state.seq.op !== seqOp || state.op !== op) return;
    if (r.ok === true) {
      var avisos = Array.isArray(r.avisos) ? r.avisos.map(function (x) { return String(x); }) : [];
      var feito = TITULO_ACAO_FEITO[op.acao] || "Operação concluída";
      fecharDetalhe();
      fecharCriar();
      limpar($("avisoOperacao"));
      $("avisoOperacao").appendChild(msg(feito + ".", "ok"));
      avisos.forEach(function (a) { $("avisoOperacao").appendChild(msg(a, "warn")); });
      carregarLista(false);
      return;
    }
    if (r.httpStatus === 504 || r.code === "ESCRITA_INCERTA") {
      op.etapa = "incerto";
      op.erro = null;
      op.preparo = null;
      op.idempotencyKey = null;
      op.incerto = AVISO_INCERTO;
      renderOp();
      carregarLista(false);
      return;
    }
    if (r.httpStatus === 409 && (r.code === "OPERACAO_DIVERGENTE" || r.code === "OPERACAO_EXPIRADA")) {
      op.preparo = null;
      op.idempotencyKey = null;
      op.erro = r;
      op.etapa = op.acao === "criar" || op.acao === "editar" ? "form" : "inicial";
      renderOp();
      return;
    }
    op.erro = r;
    renderOp();
  }

  // ---------- renderização do painel de operação ----------
  function renderOp() {
    var op = state.op;
    if (!op) return;
    var painel = painelDaOp(op);
    if (!painel) return;
    limpar(painel);
    painel.hidden = false;
    if (op.erro) painel.appendChild(msg(erroTexto(op.erro), "err"));
    if (op.etapa === "inicial") {
      if (!op.erro) { painel.hidden = true; return; }
      painel.appendChild(el("p", "Prepare a operação novamente usando os botões acima.", "cpn-hint"));
      return;
    }
    if (op.etapa === "preparando") {
      painel.appendChild(el("p", "Preparando a operação…", "cpn-hint"));
      return;
    }
    if (op.etapa === "form") { renderForm(op, painel); return; }
    if (op.etapa === "revisao") { renderRevisao(op, painel); return; }
    if (op.etapa === "incerto") { renderIncerto(op, painel); return; }
  }

  function criarControle(key, meta, id, op, form) {
    var valor = op.inputs && Object.prototype.hasOwnProperty.call(op.inputs, key) ? op.inputs[key] : "";
    var controle;
    if (meta.tipo === "select") {
      controle = document.createElement("select");
      controle.className = "vf-select";
      (meta.opcoes || []).forEach(function (par) {
        var o = document.createElement("option");
        o.value = par[0];
        o.textContent = par[1];
        controle.appendChild(o);
      });
      var padrao = meta.opcoes && meta.opcoes[0] ? meta.opcoes[0][0] : "";
      controle.value = valor !== "" && valor != null ? String(valor) : padrao;
    } else if (meta.tipo === "numero" || meta.tipo === "inteiro") {
      controle = document.createElement("input");
      controle.type = "number";
      controle.className = "vf-input";
      if (meta.min != null) controle.min = String(meta.min);
      if (meta.step != null) controle.step = String(meta.step);
      controle.setAttribute("inputmode", meta.tipo === "inteiro" ? "numeric" : "decimal");
      controle.value = valor == null ? "" : String(valor);
    } else if (meta.tipo === "datahora") {
      controle = document.createElement("input");
      controle.type = "datetime-local";
      controle.className = "vf-input";
      controle.value = valor == null ? "" : String(valor);
    } else {
      controle = document.createElement("input");
      controle.type = "text";
      controle.className = "vf-input";
      if (meta.max != null) controle.maxLength = meta.max;
      controle.autocomplete = "off";
      controle.value = valor == null ? "" : String(valor);
    }
    controle.id = id;
    controle.name = key;
    controle.setAttribute("data-campo", key);
    controle.addEventListener("input", function () {
      if (!op.inputs) op.inputs = {};
      op.inputs[key] = controle.value;
    });
    controle.addEventListener("change", function () {
      if (!op.inputs) op.inputs = {};
      op.inputs[key] = controle.value;
      if (key === "tipo") atualizarVisibilidadeTeto(op, form);
    });
    return controle;
  }

  function renderForm(op, painel) {
    var campos = camposDoForm(op);
    var painelAtual = painel;
    var form = document.createElement("form");
    form.className = "cpn-form";
    form.setAttribute("novalidate", "novalidate");
    form.setAttribute("data-cpn-form", op.acao);
    if (op.acao === "editar") {
      form.appendChild(el("p", "Altere somente os campos que precisam mudar; a revisão mostra o antes e o depois.", "cpn-hint"));
    }
    var grid = el("div", null, "vf-form-grid cpn-form-grid");
    var erros = op.errosCampo || {};
    campos.forEach(function (key) {
      var meta = CAMPOS[key] || { label: key, tipo: "texto", obrigatorio: false };
      var wrap = el("div", null, "vf-field cpn-campo");
      wrap.setAttribute("data-campo-wrap", key);
      var id = "cpn_" + op.escopo + "_" + key;
      var label = el("label", null, "vf-field__label");
      label.setAttribute("for", id);
      label.appendChild(document.createTextNode(meta.label));
      if (meta.obrigatorio) label.appendChild(el("span", " *", "vf-field__required"));
      wrap.appendChild(label);
      var controle = criarControle(key, meta, id, op, painelAtual);
      if (erros[key]) {
        controle.setAttribute("aria-invalid", "true");
        var erroEl = el("span", erros[key], "vf-field__error");
        erroEl.setAttribute("role", "alert");
        erroEl.setAttribute("data-erro-campo", key);
        wrap.appendChild(controle);
        wrap.appendChild(erroEl);
      } else {
        wrap.appendChild(controle);
      }
      if (meta.hint) wrap.appendChild(el("span", meta.hint, "vf-field__hint"));
      grid.appendChild(wrap);
    });
    form.appendChild(grid);
    var acoes = el("div", null, "cpn-acoes cpn-form-acoes");
    var cancelar = btn(op.acao === "criar" ? "Cancelar" : "Cancelar", "ghost");
    cancelar.setAttribute("data-cpn-acao", "cancelar");
    cancelar.addEventListener("click", function () {
      if (op !== state.op) return;
      if (op.escopo === "criar") { fecharCriar(); return; }
      state.seq.op++;
      state.op = null;
      limpar($("opPainel"));
      $("opPainel").hidden = true;
      renderDetalheAcoes();
    });
    var preparar = btn("Revisar", "primary");
    preparar.setAttribute("data-cpn-acao", "preparar");
    preparar.type = "submit";
    acoes.appendChild(cancelar);
    acoes.appendChild(preparar);
    form.appendChild(acoes);
    form.addEventListener("submit", function (e) { e.preventDefault(); prepararFormulario(op); });
    painelAtual.appendChild(form);
    atualizarVisibilidadeTeto(op, form);
  }

  function formatarCampoComparacao(key, valor, tipoCtx) {
    if (valor === null || valor === undefined || valor === "") return "—";
    if (key === "valor") {
      if (tipoCtx === "percentual") return pct(valor);
      if (tipoCtx === "valor") return brl(valor);
      return String(valor);
    }
    if (key === "desconto_maximo" || key === "valor_minimo" || key === "orcamento" || key === "saldo") return brl(valor);
    if (key === "limite_usos" || key === "usos" || key === "itens_total") return inteiro(valor);
    if (key === "inicio" || key === "fim") return fmtData(valor);
    if (key === "tipo") return valor === "percentual" ? "Percentual" : valor === "valor" ? "Valor fixo" : String(valor);
    if (key === "status_exibicao") return STATUS_LABEL[valor] || String(valor);
    if (key === "audiencia") return AUDIENCIA_LABEL[valor] || String(valor);
    if (key === "exclusivo_minha_pagina" || key === "renovacao_automatica" || key === "todos_anuncios" || key === "somente_leitura" || key === "criado_pela_plataforma") return boolTexto(valor);
    if (key === "aplicacao") return aplicacaoTexto(valor);
    if (typeof valor === "boolean") return boolTexto(valor);
    if (typeof valor === "number" || typeof valor === "string") return String(valor);
    try { return JSON.stringify(valor); } catch (e) { return String(valor); }
  }

  function montarNovoCupom(para) {
    var box = el("div", null, "cpn-revisao");
    box.appendChild(el("p", "Novo cupom", "cpn-revisao__frase"));
    var dl = el("dl", null, "cpn-dl");
    var chaves = [];
    ORDEM_CAMPOS.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(para, k)) chaves.push(k); });
    Object.keys(para || {}).forEach(function (k) { if (chaves.indexOf(k) < 0) chaves.push(k); });
    var tipoCtx = para && para.tipo ? para.tipo : null;
    chaves.forEach(function (key) {
      dl.appendChild(el("dt", rotuloCampo(key), "cpn-dl__rotulo"));
      dl.appendChild(el("dd", formatarCampoComparacao(key, para[key], tipoCtx), "cpn-dl__valor"));
    });
    if (!chaves.length) box.appendChild(el("p", "Nenhum campo informado.", "cpn-hint"));
    else box.appendChild(dl);
    return box;
  }

  function montarResumoAlvo(c) {
    var dl = el("dl", null, "cpn-dl");
    dl.appendChild(el("dt", "Nome", "cpn-dl__rotulo"));
    dl.appendChild(el("dd", textoOu(c && c.nome), "cpn-dl__valor"));
    dl.appendChild(el("dt", "Código", "cpn-dl__rotulo"));
    dl.appendChild(el("dd", textoOu(c && c.codigo), "cpn-dl__valor"));
    dl.appendChild(el("dt", "Status", "cpn-dl__rotulo"));
    dl.appendChild(el("dd", c && c.status_exibicao ? (STATUS_LABEL[c.status_exibicao] || "Desconhecido") : "—", "cpn-dl__valor"));
    dl.appendChild(el("dt", "Vigência", "cpn-dl__rotulo"));
    dl.appendChild(el("dd", vigenciaTexto(c), "cpn-dl__valor"));
    return dl;
  }

  function montarComparacao(de, para, tipoCtx) {
    var box = el("div", null, "cpn-revisao");
    var deObj = de && typeof de === "object" ? de : {};
    var paraObj = para && typeof para === "object" ? para : {};
    var chaves = [];
    ORDEM_CAMPOS.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(paraObj, k)) chaves.push(k); });
    Object.keys(paraObj).forEach(function (k) { if (chaves.indexOf(k) < 0) chaves.push(k); });
    if (!chaves.length) {
      box.appendChild(el("p", "Nenhuma alteração informada.", "cpn-hint"));
      return box;
    }
    var tipo = tipoCtx || (paraObj && paraObj.tipo) || (deObj && deObj.tipo) || null;
    var tabela = el("table", null, "vf-table cpn-compare");
    var thead = el("thead");
    var trh = el("tr");
    trh.appendChild(el("th", "Campo"));
    trh.appendChild(el("th", "Antes"));
    trh.appendChild(el("th", "Depois"));
    thead.appendChild(trh);
    tabela.appendChild(thead);
    var tbody = el("tbody");
    chaves.forEach(function (key) {
      var antes = Object.prototype.hasOwnProperty.call(deObj, key) ? deObj[key] : undefined;
      var depois = paraObj[key];
      var tr = el("tr");
      tr.appendChild(el("td", rotuloCampo(key), "cpn-compare__campo"));
      tr.appendChild(el("td", formatarCampoComparacao(key, antes, tipo), "cpn-compare__antes"));
      tr.appendChild(el("td", formatarCampoComparacao(key, depois, tipo), "cpn-compare__depois"));
      if (String(antes === undefined ? "" : JSON.stringify(antes)) !== String(JSON.stringify(depois))) tr.className = "is-alterado";
      tbody.appendChild(tr);
    });
    tabela.appendChild(tbody);
    box.appendChild(tabela);
    return box;
  }

  function renderRevisao(op, painel) {
    var prep = op.preparo;
    if (!prep) return;
    painel.appendChild(el("h3", "Revisão: " + (TITULO_ACAO[op.acao] || op.acao), "cpn-op-titulo"));
    if (op.acao === "criar") {
      painel.appendChild(montarNovoCupom(prep.para));
    } else if (op.acao === "editar") {
      painel.appendChild(montarComparacao(prep.de, prep.para, null));
    } else {
      var box = el("div", null, "cpn-revisao");
      box.appendChild(el("p", op.acao === "encerrar" ? "O cupom será encerrado." : "O cupom será excluído.", "cpn-revisao__frase"));
      box.appendChild(montarResumoAlvo(prep.de || op.cupom));
      painel.appendChild(box);
      if (prep.para && Object.keys(prep.para).length) painel.appendChild(montarComparacao(prep.de, prep.para, null));
    }
    if (prep.riscos.length) {
      var riscos = el("div", null, "vf-banner is-warning cpn-riscos");
      var cont = el("div", null, "vf-banner__content");
      cont.appendChild(el("p", "Riscos", "vf-banner__title"));
      var ul = el("ul", null, "cpn-lista");
      prep.riscos.forEach(function (t) { ul.appendChild(el("li", t)); });
      cont.appendChild(ul);
      riscos.appendChild(cont);
      painel.appendChild(riscos);
    }
    prep.avisos.forEach(function (a) { painel.appendChild(msg(a, "info")); });
    if (prep.expiraEm) {
      var exp = fmtData(prep.expiraEm);
      if (exp !== "—") painel.appendChild(el("p", "Esta confirmação vale até " + exp + ".", "cpn-hint"));
    }
    var checkReforcado = null;
    if (prep.confirmacaoReforcada === true) {
      var blocoRef = el("div", null, "cpn-confirmacao-reforcada");
      var labRef = el("label", null, "cpn-check");
      labRef.setAttribute("for", "cpnConfirmoReforcado");
      var chk = document.createElement("input");
      chk.type = "checkbox";
      chk.id = "cpnConfirmoReforcado";
      chk.checked = op.confirmoReforcado === true;
      chk.setAttribute("data-cpn-confirmo", "true");
      labRef.appendChild(chk);
      labRef.appendChild(el("span", "Entendo que esta alteração afeta compradores reais", "cpn-check__texto"));
      blocoRef.appendChild(labRef);
      painel.appendChild(blocoRef);
      checkReforcado = chk;
    }
    var acoes = el("div", null, "cpn-acoes");
    var voltar = btn(op.acao === "criar" || op.acao === "editar" ? "Voltar" : "Cancelar", "ghost");
    voltar.setAttribute("data-cpn-acao", "voltar");
    voltar.addEventListener("click", function () { voltarDaRevisao(op); });
    var confirmar = btn("Confirmar", "primary");
    confirmar.setAttribute("data-cpn-acao", "confirmar");
    if (prep.confirmacaoReforcada === true && op.confirmoReforcado !== true) confirmar.disabled = true;
    confirmar.addEventListener("click", function () { executarOp(op); });
    if (checkReforcado) {
      checkReforcado.addEventListener("change", function () {
        op.confirmoReforcado = checkReforcado.checked === true;
        confirmar.disabled = prep.confirmacaoReforcada === true && op.confirmoReforcado !== true;
      });
    }
    acoes.appendChild(voltar);
    acoes.appendChild(confirmar);
    painel.appendChild(acoes);
  }

  function renderIncerto(op, painel) {
    var box = msg(op.incerto || AVISO_INCERTO, "warn");
    box.setAttribute("data-escrita-incerta", "true");
    box.setAttribute("role", "alert");
    painel.appendChild(box);
    var acoes = el("div", null, "cpn-acoes");
    var fechar = btn("Fechar", "secondary");
    fechar.setAttribute("data-cpn-acao", "fechar-incerto");
    fechar.addEventListener("click", function () { fecharDrawerAtual(); });
    acoes.appendChild(fechar);
    painel.appendChild(acoes);
  }

  // ---------- filtros / eventos ----------
  function dispararFiltro() {
    if (!state.contaId) return;
    limpar($("avisoOperacao"));
    carregarLista(true);
  }
  function sincronizarBusca() {
    if (state.buscaTimer) { clearTimeout(state.buscaTimer); state.buscaTimer = null; }
    state.filtros.busca = $("filtroBusca").value.trim();
  }
  function limparFiltros() {
    state.filtros = { status: "", tipo: "", audiencia: "", exclusivo: "", busca: "" };
    $("filtroStatus").value = "";
    $("filtroTipo").value = "";
    $("filtroAudiencia").value = "";
    $("filtroExclusivo").value = "";
    $("filtroBusca").value = "";
    if (state.buscaTimer) { clearTimeout(state.buscaTimer); state.buscaTimer = null; }
    dispararFiltro();
  }

  function ligarEventos() {
    $("filtroStatus").addEventListener("change", function () {
      state.filtros.status = $("filtroStatus").value;
      sincronizarBusca();
      dispararFiltro();
    });
    $("filtroTipo").addEventListener("change", function () {
      state.filtros.tipo = $("filtroTipo").value;
      sincronizarBusca();
      dispararFiltro();
    });
    $("filtroAudiencia").addEventListener("change", function () {
      state.filtros.audiencia = $("filtroAudiencia").value;
      sincronizarBusca();
      dispararFiltro();
    });
    $("filtroExclusivo").addEventListener("change", function () {
      state.filtros.exclusivo = $("filtroExclusivo").value;
      sincronizarBusca();
      dispararFiltro();
    });
    $("filtroBusca").addEventListener("input", function () {
      if (state.buscaTimer) clearTimeout(state.buscaTimer);
      state.buscaTimer = setTimeout(function () {
        state.buscaTimer = null;
        state.filtros.busca = $("filtroBusca").value.trim();
        dispararFiltro();
      }, 300);
    });
    $("btnLimparFiltros").addEventListener("click", limparFiltros);
    $("btnVazioLimpar").addEventListener("click", limparFiltros);

    Array.prototype.forEach.call(document.querySelectorAll("#periodoAtalhos [data-periodo]"), function (b) {
      b.addEventListener("click", function () { aplicarAtalhoPeriodo(b.getAttribute("data-periodo")); });
    });
    $("btnAplicarPeriodo").addEventListener("click", aplicarPeriodoPersonalizado);
    ["periodoDe", "periodoAte"].forEach(function (id) {
      $(id).addEventListener("change", function () {
        if (state.periodoErro) { state.periodoErro = null; renderPeriodoErro(); }
      });
      $(id).addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); aplicarPeriodoPersonalizado(); }
      });
    });

    $("btnCriarCupom").addEventListener("click", abrirCriar);

    $("btnDetalheFechar").addEventListener("click", fecharDetalhe);
    $("btnDetalheEditar").addEventListener("click", iniciarEdicao);
    $("btnDetalheEncerrar").addEventListener("click", function () { iniciarAcaoSimples("encerrar"); });
    $("btnDetalheExcluir").addEventListener("click", function () { iniciarAcaoSimples("excluir"); });

    $("cpnBackdrop").addEventListener("click", fecharDrawerAtual);
    Array.prototype.forEach.call(document.querySelectorAll("[data-fechar-drawer]"), function (b) {
      b.addEventListener("click", fecharDrawerAtual);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && drawerAberto && !e.defaultPrevented) fecharDrawerAtual();
    });
  }

  function iniciar() {
    ligarEventos();
    aplicarEscritaNaTela();
    // Registrado ANTES do vf-shell.js (module, deferido): nenhum emit de vf:context se perde.
    document.addEventListener("vf:context", aoMudarContexto);
    aoMudarContexto();
  }

  iniciar();
})();
