// Portal/shopee-flash-sale-recorrencia.js — núcleo puro da recorrência e da duplicação de
// ofertas relâmpago Shopee (V1 · painel integrado). Sem DOM, sem rede, sem estado global:
// recebe dados no formato real da Shopee (snake_case da doc) e devolve estruturas prontas
// para a tela. Usado no navegador (window.VFRecorrenciaFS) e nos testes (require).
//
// Semântica (aprovada no protótipo V1):
// • % vale POR VARIAÇÃO, sobre o saldo atual daquela variação; arredonda para baixo;
//   saldo 0 nunca entra; resultado 0 não entra.
// • Fixo é teto TOTAL POR ANÚNCIO: soma o saldo das variações elegíveis; se for menor
//   que o fixo, o anúncio é pulado; senão distribui em ordem, sem passar do saldo.
// • Preço promocional vem da oferta-base e nunca é alterado aqui. Se o desconto atual
//   (original × promo) ficou abaixo do mínimo dos critérios, a variação fica fora
//   ("revalidar") — o desconto nunca é aumentado automaticamente.
// • Máximo de 20 anúncios distintos por base; variações não contam.
(function (raiz, fabrica) {
  "use strict";
  var api = fabrica();
  if (typeof module === "object" && module.exports) module.exports = api;
  else raiz.VFRecorrenciaFS = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MAX_ANUNCIOS = 20;
  var LIMITES = { pct: [1, 100], fixo: [1, 9999] };

  function num(v) {
    if (v == null || v === "") return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function inteiroNaoNeg(v) {
    var n = num(v);
    return n != null && n >= 0 ? Math.floor(n) : 0;
  }
  function soma(arr, f) { return arr.reduce(function (s, x) { return s + f(x); }, 0); }

  // ---------- Base (resposta de get_shop_flash_sale_items) ----------
  function variacaoDe(obj, modelId, nome, statusCampo) {
    var promo = num(obj.input_promotion_price);
    var status = obj[statusCampo];
    return {
      modelId: modelId,
      nome: nome,
      saldo: inteiroNaoNeg(obj.stock),
      estoqueCampanha: num(obj.campaign_stock),
      precoPromo: promo,
      precoOriginal: num(obj.original_price),
      status: status == null ? null : Number(status),
      ativa: Number(status) === 1 && promo != null && promo > 0,
    };
  }

  function normalizarBase(dados) {
    dados = dados || {};
    var info = Array.isArray(dados.item_info) ? dados.item_info : [];
    var models = Array.isArray(dados.models) ? dados.models : [];
    var anuncios = info.map(function (it) {
      var itemId = Number(it.item_id);
      var dele = models.filter(function (m) { return Number(m.item_id) === itemId; });
      var variacoes = dele.length
        ? dele.map(function (m) { return variacaoDe(m, Number(m.model_id), m.model_name || null, "status"); })
        : [variacaoDe(it, 0, null, "item_status")];
      return {
        itemId: itemId,
        nome: it.item_name || null,
        imagem: it.image || null,
        limite: inteiroNaoNeg(it.purchase_limit),
        comVariacao: dele.length > 0,
        variacoes: variacoes,
      };
    });
    return { anuncios: anuncios };
  }

  // Oferta (linha de get_shop_flash_sale_list) pode servir de base?
  function podeSerBase(of) {
    if (!of) return { ok: false, motivo: "oferta ausente" };
    var st = Number(of.status);
    if (st === 0) return { ok: false, motivo: "oferta excluída" };
    if (st === 3) return { ok: false, motivo: "rejeitada pelo sistema" };
    var n = num(of.item_count);
    if (n == null || n < 1) return { ok: false, motivo: "sem anúncios" };
    if (n > MAX_ANUNCIOS) return { ok: false, motivo: n + " anúncios — acima do limite de " + MAX_ANUNCIOS };
    return { ok: true, motivo: "" };
  }

  // ---------- Regras ----------
  function validarRegra(r) {
    r = r || {};
    var lim = LIMITES[r.modo];
    if (!lim) return { ok: false, erro: "Escolha % do saldo ou quantidade fixa." };
    var txt = String(r.valor == null ? "" : r.valor).trim();
    var n = Number(txt);
    if (!/^\d+$/.test(txt) || n < lim[0] || n > lim[1]) {
      return { ok: false, erro: "Informe um inteiro de " + lim[0] + " a " + lim[1] + "." };
    }
    return { ok: true, valor: n };
  }

  function regraDoAnuncio(config, itemId) {
    var e = config.excecoes && config.excecoes[itemId];
    if (e && e.modo === "excluir") return { modo: "excluir", valor: null, herdada: false };
    if (e && (e.modo === "pct" || e.modo === "fixo")) {
      var v = validarRegra(e);
      if (v.ok) return { modo: e.modo, valor: v.valor, herdada: false };
    }
    var g = validarRegra(config.regra);
    return { modo: config.regra && config.regra.modo, valor: g.ok ? g.valor : null, herdada: true };
  }

  function descontoMinimoDosCriterios(dados) {
    var cr = dados && Array.isArray(dados.criteria) ? dados.criteria : [];
    var vals = cr.map(function (c) { return num(c && c.min_discount); }).filter(function (n) { return n != null && n > 0; });
    if (!vals.length) return null;
    return Math.min.apply(null, vals) / 100;
  }

  // Menor max_discount positivo (%) → fração; o mesmo critério global do backend (§4).
  function descontoMaximoDosCriterios(dados) {
    var cr = dados && Array.isArray(dados.criteria) ? dados.criteria : [];
    var vals = cr.map(function (c) { return num(c && c.max_discount); }).filter(function (n) { return n != null && n > 0; });
    if (!vals.length) return null;
    return Math.min.apply(null, vals) / 100;
  }

  // ---------- Simulação ----------
  function avaliar(v, regra, descMin, descMax) {
    var r = {
      modelId: v.modelId, nome: v.nome, saldo: v.saldo, precoPromo: v.precoPromo, precoOriginal: v.precoOriginal,
      desconto: v.precoOriginal && v.precoPromo != null ? 1 - v.precoPromo / v.precoOriginal : null,
      qtd: 0, codigo: "", calculo: "—", elegivelFixo: false,
    };
    if (regra.modo === "excluir") { r.codigo = "excluido"; return r; }
    if (!v.ativa) { r.codigo = "inativa"; return r; }
    if (v.saldo <= 0) { r.codigo = "saldo0"; r.calculo = "saldo 0"; return r; }
    if (descMin != null && (r.desconto == null || r.desconto < descMin - 1e-9)) { r.codigo = "revalidar"; return r; }
    if (descMax != null && r.desconto != null && r.desconto > descMax + 1e-9) { r.codigo = "desconto_acima"; return r; }
    if (regra.valor == null) { r.codigo = "regra_invalida"; return r; }
    if (regra.modo === "pct") {
      var bruto = v.saldo * regra.valor / 100;
      var q = Math.floor(bruto + 1e-9);
      r.calculo = regra.valor + "% × " + v.saldo + " → " + q;
      if (q < 1) { r.codigo = "arred0"; return r; }
      r.qtd = q; r.codigo = "ok"; return r;
    }
    r.elegivelFixo = true;
    return r;
  }

  function alocarFixo(vars, fixo) {
    var el = vars.filter(function (x) { return x.elegivelFixo; });
    if (!el.length) return;
    var total = soma(el, function (x) { return x.saldo; });
    if (total < fixo) {
      el.forEach(function (x) { x.codigo = "fixo_maior"; x.calculo = "fixo " + fixo + " > saldo elegível " + total; });
      return;
    }
    var resta = fixo;
    el.forEach(function (x) {
      var q = Math.min(x.saldo, resta);
      if (q < 1) { x.codigo = "limite"; x.calculo = "teto " + fixo + " já atingido"; return; }
      x.qtd = q; x.codigo = "ok"; x.calculo = q + " de " + x.saldo + " (teto " + fixo + ")"; resta -= q;
    });
  }

  function simular(base, config, opts) {
    opts = opts || {};
    config = config || {};
    var descMin = opts.descontoMinimo == null ? null : opts.descontoMinimo;
    var descMax = opts.descontoMaximo == null ? null : opts.descontoMaximo;
    var anuncios = (base && base.anuncios || []).map(function (a) {
      var regra = regraDoAnuncio(config, a.itemId);
      var vars = a.variacoes.map(function (v) { return avaliar(v, regra, descMin, descMax); });
      if (regra.modo === "fixo" && regra.valor != null) alocarFixo(vars, regra.valor);
      var ok = vars.filter(function (x) { return x.codigo === "ok"; });
      return {
        itemId: a.itemId, nome: a.nome, imagem: a.imagem || null, limite: a.limite, regra: regra, variacoes: vars,
        ok: ok.length > 0, variacoesOk: ok.length, qtd: soma(ok, function (x) { return x.qtd; }),
      };
    });
    var todas = [];
    anuncios.forEach(function (a) { todas = todas.concat(a.variacoes); });
    var porMotivo = {};
    todas.forEach(function (x) { if (x.codigo !== "ok") porMotivo[x.codigo] = (porMotivo[x.codigo] || 0) + 1; });
    return {
      bloqueio: anuncios.length > MAX_ANUNCIOS ? "acima_de_20" : null,
      anuncios: anuncios,
      anunciosOk: anuncios.filter(function (a) { return a.ok; }).length,
      anunciosTotal: anuncios.length,
      variacoesOk: todas.filter(function (x) { return x.codigo === "ok"; }).length,
      variacoesTotal: todas.length,
      unidades: soma(anuncios, function (a) { return a.qtd; }),
      porMotivo: porMotivo,
    };
  }

  // ---------- Dias e janelas reais (get_time_slot_id + lista de ofertas) ----------
  function inicioDoDia(d) { var x = new Date(d.getTime()); x.setHours(0, 0, 0, 0); return x; }
  function somaDias(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }

  // Janela integral = começa 00:00 local e vai até pelo menos 23:59 do mesmo dia.
  function janelaIntegral(h) {
    var ini = num(h && h.start_time), fim = num(h && h.end_time);
    if (ini == null || fim == null) return false;
    var d = new Date(ini * 1000);
    if (d.getHours() !== 0 || d.getMinutes() !== 0) return false;
    var limite = new Date(d.getTime()); limite.setHours(23, 59, 0, 0);
    return fim * 1000 >= limite.getTime();
  }

  function planejarDias(p) {
    var agora = p.agora || new Date();
    var hoje = inicioDoDia(agora);
    var ofertas = (p.ofertas || []).filter(function (o) { return Number(o.status) !== 0; });
    var horarios = p.horarios || [];
    var out = [], achou = false;
    for (var off = 0; off < (p.dias || 7); off++) {
      var ini = somaDias(hoje, off), fim = somaDias(hoje, off + 1);
      var a = ini.getTime() / 1000, b = fim.getTime() / 1000;
      var occ = ofertas.filter(function (o) { return num(o.start_time) < b && num(o.end_time) > a; })[0] || null;
      var slot = horarios.filter(function (h) { var s = num(h.start_time); return s >= a && s < b && janelaIntegral(h); })[0] || null;
      var s;
      if (occ) s = "ocupado";
      else if (off === 0) s = "hoje_livre";
      else if (!slot) s = "sem_periodo";
      else if (p.semBase) s = "sem_base";
      else if (!p.ligada) s = "pausado";
      else if (!p.temItens) s = "sem_itens";
      else if (!achou) { s = "proxima"; achou = true; }
      else s = "planejado";
      out.push({ off: off, data: ini, status: s, oferta: occ, timeslotId: slot ? Number(slot.timeslot_id) : null, janela: slot });
    }
    return out;
  }

  // ---------- Duplicação (rotas existentes: criar oferta + adicionar itens) ----------
  function itensParaDuplicar(base) {
    var items = [], ignorados = [];
    (base && base.anuncios || []).forEach(function (a) {
      var linhas = [];
      a.variacoes.forEach(function (v) {
        var motivo = !v.ativa ? "inativa" : v.saldo <= 0 ? "saldo0" : "";
        if (motivo) { ignorados.push({ itemId: a.itemId, modelId: v.modelId, motivo: motivo }); return; }
        var est = v.estoqueCampanha != null && v.estoqueCampanha >= 1 ? Math.floor(v.estoqueCampanha) : v.saldo;
        linhas.push({ v: v, stock: Math.min(est, v.saldo) });
      });
      if (!linhas.length) return;
      if (a.comVariacao) {
        items.push({
          item_id: a.itemId, purchase_limit: a.limite,
          models: linhas.map(function (l) { return { model_id: l.v.modelId, input_promo_price: l.v.precoPromo, stock: l.stock }; }),
        });
      } else {
        items.push({ item_id: a.itemId, purchase_limit: a.limite, item_input_promo_price: linhas[0].v.precoPromo, item_stock: linhas[0].stock });
      }
    });
    return { items: items, ignorados: ignorados };
  }

  function lotes(arr, n) {
    var out = [];
    for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  }

  // Lote de add_shop_flash_sale_items: "ok", "erro" (HTTP/envelope) ou "recusados" (HTTP ok,
  // mas a Shopee devolveu failed_items). Os dois últimos param o envio dos lotes seguintes.
  function statusDoLote(r) {
    if (!r || r.ok !== true) return "erro";
    var f = r.dados && Array.isArray(r.dados.failed_items) ? r.dados.failed_items : [];
    return f.length ? "recusados" : "ok";
  }

  // ---------- Contrato do backend (RECORRENCIA-CONTRATO.md) ----------
  function idSeguro(v) {
    var s = String(v == null ? "" : v).trim();
    if (!/^[0-9]{1,16}$/.test(s)) return null;
    var n = Number(s);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  // Body do PUT /recorrencia (§2). Sem "ativa": ligar/pausar é só pela rota de pausa (§3).
  function payloadConfig(cfg) {
    cfg = cfg || {};
    var id = idSeguro(cfg.baseId);
    if (!id) return { ok: false, erro: "Escolha a oferta-base." };
    var g = validarRegra(cfg.regra);
    if (!g.ok) return { ok: false, erro: "Regra geral: " + g.erro };
    var exc = {}, ids = Object.keys(cfg.excecoes || {});
    for (var i = 0; i < ids.length; i++) {
      var k = ids[i], e = cfg.excecoes[k];
      if (!idSeguro(k)) return { ok: false, erro: "Exceção com item inválido (" + k + ")." };
      if (e && e.modo === "excluir") { exc[k] = { modo: "excluir" }; continue; }
      var v = validarRegra(e);
      if (!v.ok) return { ok: false, erro: "Exceção do item " + k + ": " + v.erro };
      exc[k] = { modo: e.modo, valor: v.valor };
    }
    return { ok: true, body: { baseFlashSaleId: String(id), regra: { modo: cfg.regra.modo, valor: g.valor }, excecoes: exc } };
  }

  // Body do POST /recorrencia/previa (§4): rascunho atual + dias (1..14).
  function payloadPrevia(cfg, dias) {
    var p = payloadConfig(cfg);
    if (!p.ok) return p;
    p.body.dias = dias;
    return p;
  }

  // GET /recorrencia → rascunho do painel (valores como texto dos campos).
  function configDoServidor(rec) {
    if (!rec || !rec.base) return null;
    var modo = rec.regra && rec.regra.modo === "fixo" ? "fixo" : "pct";
    var valor = rec.regra && rec.regra.valor != null ? String(rec.regra.valor) : "";
    var rasc = { pct: "50", fixo: "10" };
    rasc[modo] = valor;
    var exc = {};
    Object.keys(rec.excecoes || {}).forEach(function (k) {
      var e = rec.excecoes[k];
      if (!e || !idSeguro(k)) return;
      if (e.modo === "excluir") exc[k] = { modo: "excluir" };
      else if (e.modo === "pct" || e.modo === "fixo") exc[k] = { modo: e.modo, valor: e.valor == null ? "" : String(e.valor) };
    });
    return { baseId: idSeguro(rec.base.flashSaleId), regra: { modo: modo, valor: valor }, rascunhos: rasc, excecoes: exc };
  }

  // dias[] da prévia do servidor → mesmo formato de planejarDias (data local de "AAAA-MM-DD").
  function diasDoServidor(dias) {
    return (Array.isArray(dias) ? dias : []).map(function (d, i) {
      var m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(String(d && d.data || ""));
      var data = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
      var o = d && d.ofertaExistente;
      return {
        off: d && d.indice != null ? Number(d.indice) : i,
        data: data,
        status: String(d && d.status || ""),
        timeslotId: d && d.timeslotId != null ? d.timeslotId : null,
        oferta: o ? { flash_sale_id: o.flashSaleId, start_time: o.startTime, end_time: o.endTime, origem: o.origem } : null,
      };
    }).filter(function (x) { return x.data; });
  }

  return {
    MAX_ANUNCIOS: MAX_ANUNCIOS,
    descontoMaximoDosCriterios: descontoMaximoDosCriterios,
    statusDoLote: statusDoLote,
    payloadConfig: payloadConfig,
    payloadPrevia: payloadPrevia,
    configDoServidor: configDoServidor,
    diasDoServidor: diasDoServidor,
    normalizarBase: normalizarBase,
    podeSerBase: podeSerBase,
    validarRegra: validarRegra,
    regraDoAnuncio: regraDoAnuncio,
    descontoMinimoDosCriterios: descontoMinimoDosCriterios,
    simular: simular,
    janelaIntegral: janelaIntegral,
    planejarDias: planejarDias,
    itensParaDuplicar: itensParaDuplicar,
    lotes: lotes,
  };
});
