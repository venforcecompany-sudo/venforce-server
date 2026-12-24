/* Upagem de anúncios ML (criar-anuncios-meli.html, layout B) — teste de UI no
   Chrome headless via CDP. Serve a página real sem o shell (vf-shell.js) e com
   um fetch falso no navegador, no contrato das rotas
   /anuncios-meli/criacao/rascunhos* (criar, clonar, salvar com versão,
   pendências, validar, publicar, descartar). Harness copiado de
   anuncios-meli-seo-lote-ui.test.js. */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const USER_DATA_DIR = path.join(os.platform() === "win32" ? "C:\\tmp" : "/tmp", `vf-upagem-${process.pid}`);

// Backend falso. F.db guarda os rascunhos; F.chamadas registra tudo.
const FAKE = `<script>
(function () {
  localStorage.setItem("vf-token", "tk");
  var F = window.F = { chamadas: [], up: sessionStorage.getItem("up") === "1", lojas: JSON.parse(sessionStorage.getItem("lojas") || "null"), conflito: false, validarErros: null, seq: 3, db: {}, uploadSeq: 0, atrasoFotos: 0, pedidos: [], pedidoSeq: 2, ultimaMensagem: null, ignorarRascunho: false,
    sugestoesPorCat: {}, sugestoesErro: false, sugestoesAtraso: 0, sugestoesAtrasoPorCat: {}, semCamposPedido: false, avisosFicha: null, camposSellerExtra: null,
    atributosExtra: (function () { try { return JSON.parse(sessionStorage.getItem("fatribs") || "null"); } catch (e) { return null; } })() };
  if (sessionStorage.getItem("fdb") === "1") {
    try { var dbSalvo = JSON.parse(sessionStorage.getItem("fdb-dados") || "{}"); if (dbSalvo && typeof dbSalvo === "object") F.db = dbSalvo; } catch (e) { /* ignora */ }
  }
  F.db[1] = { id: 1, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null, titulo: "Garrafa térmica",
    status: "rascunho", versao: 3, temErro: true, ultimoErro: { motivo: "Atributo inválido", erros: [] },
    atualizadoEm: new Date(Date.now() - 3600e3).toISOString(),
    dados: { title: "Garrafa térmica", category_id: "MLB1", category_name: "Garrafas", condition: "new", listing_type_id: "gold_pro",
      price: 50, available_quantity: 3, pictures: [{ source: "https://img.test/g.jpg" }], attributes: [{ id: "BRAND", value_name: "Stanley" }] } };
  F.db[2] = { id: 2, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null, titulo: "Produto completo",
    status: "rascunho", versao: 1, atualizadoEm: new Date(Date.now() - 7200e3).toISOString(),
    dados: { title: "Produto completo", category_id: "MLB1", category_name: "Garrafas", condition: "new", listing_type_id: "gold_special",
      price: 80, available_quantity: 5, custo: 10, opcionaisVazios: 0, pictures: [{ source: "https://img.test/c.jpg" }],
      attributes: [{ id: "BRAND", value_name: "Marca X" }, { id: "MODEL", value_name: "M1" }] } };
  F.pedidos = [{
    id: 1, status: "respondido", token: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    caminho: "/pedido-seller.html?token=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    clienteSlug: "loja", rascunhoIds: [1],
    campos: [{ rascunhoId: 1, id: "custo", rotulo: "Quanto você paga por unidade (custo)", tipo: "moeda", unidade: "R$", obrigatorio: false }],
    respostas: { "1": { custo: 25 } },
    criadoEm: "2026-12-01T12:00:00.000Z", expiraEm: "2026-12-15T12:00:00.000Z", respondidoEm: "2026-12-02T12:00:00.000Z", aplicadoEm: null, criadoPor: 3
  }];
  if (sessionStorage.getItem("fpedidos") === "1") {
    try { var pedsSalvos = JSON.parse(sessionStorage.getItem("fpedidos-dados") || "null"); if (Array.isArray(pedsSalvos)) F.pedidos = pedsSalvos; } catch (e) { /* ignora */ }
  }
  var ATRIBUTOS = [
    { id: "BRAND", name: "Marca", required: true, value_type: "string" },
    { id: "MODEL", name: "Modelo", required: true, value_type: "string" },
    { id: "COLOR", name: "Cor", value_type: "string", variationAttribute: true, values: [{ id: "52049", name: "Preto" }, { id: "52028", name: "Azul" }] },
    { id: "SIZE", name: "Tamanho", value_type: "string", variationAttribute: true },
    { id: "MATERIAL", name: "Material", value_type: "list", values: [{ id: "100", name: "Inox" }, { id: "200", name: "Plástico" }] },
    { id: "CAPACITY", name: "Capacidade", value_type: "number_unit", allowed_units: [{ id: "ml", name: "ml" }, { id: "l", name: "l" }] },
    { id: "SELLER_PACKAGE_HEIGHT", name: "Altura da embalagem", value_type: "number_unit", tags: { hidden: true }, allowed_units: [{ id: "cm", name: "cm" }, { id: "mm", name: "mm" }] },
    { id: "SELLER_PACKAGE_WIDTH", name: "Largura da embalagem", value_type: "number_unit", tags: { hidden: true }, allowed_units: [{ id: "cm", name: "cm" }, { id: "mm", name: "mm" }] },
    { id: "SELLER_PACKAGE_LENGTH", name: "Comprimento da embalagem", value_type: "number_unit", tags: { hidden: true }, allowed_units: [{ id: "cm", name: "cm" }, { id: "mm", name: "mm" }] },
    { id: "SELLER_PACKAGE_WEIGHT", name: "Peso da embalagem", value_type: "number_unit", tags: { hidden: true }, allowed_units: [{ id: "g", name: "g" }, { id: "kg", name: "kg" }] },
  ];
  function resumo(r) { var o = Object.assign({}, r); delete o.dados; return o; }
  function pendencias(d) {
    var itens = [];
    var attrs = {}; (d.attributes || []).forEach(function (a) { if (a.value_name || a.value_id) attrs[a.id] = 1; });
    if (!(d.title || d.family_name)) itens.push({ id: "titulo", secao: "produto", campo: "title", rotulo: "Título", quem: "operacao", bloqueia: true });
    if (d.category_id) ["BRAND", "MODEL"].forEach(function (id) {
      if (!attrs[id]) itens.push({ id: "atributo:" + id, secao: "ficha", campo: "attributes", atributoId: id, rotulo: id === "BRAND" ? "Marca" : "Modelo", quem: "operacao", bloqueia: true });
    });
    if (!(d.price > 0)) itens.push({ id: "preco", secao: "preco", campo: "price", rotulo: "Preço de venda", quem: "operacao", bloqueia: true });
    if (!(d.available_quantity > 0)) itens.push({ id: "estoque", secao: "preco", campo: "available_quantity", rotulo: "Estoque disponível", quem: "seller", bloqueia: true });
    if (!(d.custo > 0)) itens.push({ id: "custo", secao: "preco", campo: "custo", rotulo: "Custo do produto", quem: "seller", detalhe: "Sem custo não há margem." });
    var bloq = itens.filter(function (i) { return i.bloqueia; }).length;
    return { ok: true, itens: itens, total: itens.length, bloqueantes: bloq, porQuem: {}, opcionaisVazios: d.opcionaisVazios != null ? Number(d.opcionaisVazios) : 1, fichaCarregada: true, progresso: Math.round(100 * (6 - bloq) / 6) };
  }
  function mapaCamposSeller() {
    return {
      custo: { tipo: "moeda", unidade: "R$", rotulo: "Quanto você paga por unidade (custo)" },
      estoque: { tipo: "inteiro", unidade: "un", rotulo: "Quantas unidades você tem em estoque" },
      "atributo:GTIN": { tipo: "gtin", unidade: null, rotulo: "Código de barras (EAN)" },
      "atributo:SELLER_PACKAGE_LENGTH": { tipo: "cm", unidade: "cm", rotulo: "Comprimento da caixa" },
      "atributo:SELLER_PACKAGE_WIDTH": { tipo: "cm", unidade: "cm", rotulo: "Largura da caixa" },
      "atributo:SELLER_PACKAGE_HEIGHT": { tipo: "cm", unidade: "cm", rotulo: "Altura da caixa" },
      "atributo:SELLER_PACKAGE_WEIGHT": { tipo: "kg", unidade: "kg", rotulo: "Peso da caixa com o produto" },
    };
  }
  function camposDoRascunho(id) {
    var r = F.db[id];
    if (!r || r.status !== "rascunho") return [];
    var mapa = mapaCamposSeller();
    var base = pendencias(r.dados || {}).itens.filter(function (i) { return i.quem === "seller" && mapa[i.id]; }).map(function (i) {
      var m = mapa[i.id];
      return { rascunhoId: Number(id), id: i.id, rotulo: m.rotulo, tipo: m.tipo, unidade: m.unidade, obrigatorio: !!i.bloqueia };
    });
    var extras = (F.camposSellerExtra && F.camposSellerExtra[id]) || [];
    return base.concat(extras.map(function (c) { return Object.assign({ rascunhoId: Number(id) }, c); }));
  }
  function pedidoPorId(id) {
    return F.pedidos.find(function (p) { return String(p.id) === String(id); }) || null;
  }
  function formatarValorFake(tipo, v) {
    if (v == null || v === "") return "—";
    if (tipo === "moeda") return "R$ " + Number(v).toFixed(2).replace(".", ",");
    if (tipo === "inteiro") return String(v) + " un";
    if (tipo === "cm") return String(Number(v)).replace(".", ",") + " cm";
    if (tipo === "kg") return String(Number(v)).replace(".", ",") + " kg";
    if (tipo === "gtin") { if (v && v.semCodigo) return "Sem código de barras"; return String((v && v.codigo) || v); }
    if (tipo === "lista") return String((v && (v.nome || v.valorId)) || v);
    if (tipo === "texto") return String(v);
    if (tipo === "numero") return String(v).replace(".", ",");
    if (tipo === "numero_unidade") return String(v.numero).replace(".", ",") + " " + String(v.unidade || "");
    if (tipo === "booleano") return v === true ? "Sim" : "Não";
    if (tipo === "multi") return Array.isArray(v) ? v.map(function (x) { return x && x.nome; }).join(", ") : String(v);
    return String(v);
  }
  function normalizarAtributoFichaFake(campo, v) {
    var aid = String(campo.id).replace(/^atributo:/, "");
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) return null;
    if (campo.tipo === "lista") {
      if (v.valorId != null) return { id: aid, value_id: String(v.valorId), value_name: String(v.nome || v.valorId) };
      return { id: aid, value_name: String(v.nome != null ? v.nome : v) };
    }
    if (campo.tipo === "texto") return { id: aid, value_name: String(v) };
    if (campo.tipo === "numero") return { id: aid, value_name: String(v) };
    if (campo.tipo === "numero_unidade") return { id: aid, value_name: String(v.numero) + " " + String(v.unidade), value_struct: { number: Number(v.numero), unit: String(v.unidade) } };
    if (campo.tipo === "booleano") {
      var sim = campo.sim || { value_id: "242084", value_name: "Sim" };
      var nao = campo.nao || { value_id: "242085", value_name: "Não" };
      var op = v === true ? sim : nao;
      return { id: aid, value_id: String(op.value_id), value_name: String(op.value_name) };
    }
    if (campo.tipo === "multi") {
      var itens = Array.isArray(v) ? v : [];
      if (itens.length === 1) {
        var it = itens[0];
        return it.valorId != null ? { id: aid, value_id: String(it.valorId), value_name: String(it.nome || it.valorId) } : { id: aid, value_name: String(it.nome || "") };
      }
      var nomes = itens.map(function (x) { return String(x.nome || ""); });
      return { id: aid, value_name: nomes.join(", "), values: itens.map(function (x) { return x.valorId != null ? { id: String(x.valorId), name: String(x.nome) } : { name: String(x.nome) }; }) };
    }
    return { id: aid, value_name: String(v) };
  }
  function valorAtualFake(r, campoId) {
    var d = (r && r.dados) || {};
    if (campoId === "custo") return d.custo > 0 ? formatarValorFake("moeda", d.custo) : "—";
    if (campoId === "estoque") return d.available_quantity > 0 ? formatarValorFake("inteiro", d.available_quantity) : "—";
    var aid = campoId.replace(/^atributo:/, "");
    var a = (d.attributes || []).find(function (x) { return x && String(x.id).toUpperCase() === aid.toUpperCase(); });
    return a && a.value_name ? String(a.value_name) : "—";
  }
  function montarRevisaoFake(pedido) {
    return (pedido.rascunhoIds || []).map(function (rid) {
      var r = F.db[rid];
      var resp = (pedido.respostas || {})[String(rid)] || {};
      var campos = (pedido.campos || []).filter(function (c) { return String(c.rascunhoId) === String(rid); });
      return {
        rascunhoId: Number(rid),
        titulo: (r && (r.titulo || (r.dados && r.dados.title))) || ("Produto " + rid),
        versao: r ? r.versao : 1,
        statusRascunho: r ? r.status : "arquivado",
        itens: campos.map(function (c) {
          var de = c.de !== undefined ? c.de : valorAtualFake(r, c.id);
          var para = c.para !== undefined ? c.para : formatarValorFake(c.tipo, resp[c.id]);
          var item = {
            id: c.id, rotulo: c.rotulo, de: de, para: para,
            sobrescreve: c.sobrescreve !== undefined ? !!c.sobrescreve : (de !== "—" && para !== "—" && de !== para),
            bloqueado: c.bloqueado !== undefined ? c.bloqueado : null,
          };
          if (c.secao === null) return item;
          item.secao = c.secao || "dados";
          item.obrigatorio = !!c.obrigatorio;
          return item;
        }),
      };
    });
  }
  function rota(metodo, url, corpo) {
    var u = new URL(url);
    var p = u.pathname, qs = u.searchParams;
    if (p === "/anuncios-meli/clientes") return [200, { ok: true, clientes: [{ slug: "loja", nome: "Loja <b>X</b>", mlConectado: true }] }];
    if (p === "/clientes/loja/contas") return [200, { contas: [{ id: 7, nome: "Conta 7" }] }];
    if (p === "/anuncios-meli/criacao/status") return [200, { ok: true, mlConectado: true, tokenValido: true, podePublicar: true, nickname: "LOJAX", mlUserId: "99", contaId: 7, precoAtacadoElegivel: false, modeloUserProducts: F.up, contaMarca: !!F.lojas, lojasOficiais: F.lojas || [] }];
    if (p === "/anuncios-meli/criacao/listing-types") return [200, { ok: true, listingTypes: [{ id: "free", name: "Grátis" }, { id: "gold_special", name: "Clássico" }, { id: "gold_pro", name: "Premium" }] }];
    if (p === "/anuncios-meli/criacao/custos-padrao") return [200, { ok: true, base: { slug: "base-loja", nome: "Base Loja" }, imposto_pct: 8.5, taxa_fixa: 2 }];
    if (p === "/anuncios-meli/criacao/promocoes") return [200, { ok: true, promocoes: [{ id: "P1", tipo: "SELLER_CAMPAIGN", nome: "Black Friday", status: "started" }] }];
    if (p === "/anuncios-meli/criacao/opcoes-venda") {
      var oPreco = corpo && corpo.preco != null && corpo.preco !== "" ? Number(corpo.preco) : null;
      var oAttrs = (corpo && corpo.attributes) || [];
      function oMedida(id, padrao) {
        var a = oAttrs.find(function (x) { return x && String(x.id).toUpperCase() === id; });
        if (!a) return null;
        var n = null, u = "";
        if (a.value_struct && a.value_struct.number != null) {
          n = Number(a.value_struct.number);
          u = String(a.value_struct.unit || "").toLowerCase();
        } else if (a.value_name) {
          var m = String(a.value_name).match(/^\\s*(\\d+(?:[.,]\\d+)?)\\s*([a-zA-Z]+)?/);
          if (m) { n = Number(m[1].replace(",", ".")); u = String(m[2] || padrao).toLowerCase(); }
        }
        if (!isFinite(n)) return null;
        if (id === "SELLER_PACKAGE_WEIGHT") return u === "kg" ? n * 1000 : n;
        if (u === "mm") return n / 10;
        if (u === "m") return n * 100;
        return n;
      }
      var oEmb = {
        alturaCm: oMedida("SELLER_PACKAGE_HEIGHT", "cm"),
        larguraCm: oMedida("SELLER_PACKAGE_WIDTH", "cm"),
        comprimentoCm: oMedida("SELLER_PACKAGE_LENGTH", "cm"),
        pesoG: oMedida("SELLER_PACKAGE_WEIGHT", "g"),
      };
      var oTemMedidas = oEmb.alturaCm != null && oEmb.larguraCm != null && oEmb.comprimentoCm != null && oEmb.pesoG != null;
      if (!corpo || !corpo.category_id) {
        return [200, { ok: true, faltando: ["categoria"],
          tipos: {
            gold_special: { comissao: null, comissaoPct: null, comissaoFixa: null, motivo: "categoria" },
            gold_pro: { comissao: null, comissaoPct: null, comissaoFixa: null, motivo: "categoria" },
          },
          frete: {
            gratis: { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "categoria" },
            comprador: { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "categoria", bloqueio: null },
          },
          embalagem: oTemMedidas ? oEmb : null, logistica: "drop_off", limiteFreteGratis: 79 }];
      }
      var oFaltando = [];
      if (oPreco == null) oFaltando.push("preco");
      if (!oTemMedidas) oFaltando.push("medidas_embalagem");
      function oTipo(pct) {
        return { comissao: oPreco != null ? Math.round(oPreco * pct / 100 * 100) / 100 : null, comissaoPct: pct, comissaoFixa: 0, motivo: null };
      }
      var oBloqueio = oPreco != null && oPreco >= 79 ? "O Mercado Livre exige frete grátis neste anúncio (a partir de R$ 79 é obrigatório)." : null;
      var oGratis, oComprador;
      if (oPreco == null) {
        oGratis = { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "preco" };
        oComprador = { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "preco", bloqueio: null };
      } else if (!oTemMedidas) {
        oGratis = { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "medidas_embalagem" };
        oComprador = { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: "medidas_embalagem", bloqueio: oBloqueio };
      } else if (oPreco >= 79) {
        oGratis = { frete: 20.45, freteSemDesconto: 40.9, descontoFretePct: 50, motivo: null };
        oComprador = { frete: null, freteSemDesconto: null, descontoFretePct: null, motivo: null, bloqueio: oBloqueio };
      } else {
        oGratis = { frete: 20.45, freteSemDesconto: 40.9, descontoFretePct: 50, motivo: null };
        oComprador = { frete: 5.5, freteSemDesconto: null, descontoFretePct: null, motivo: null, bloqueio: null };
      }
      return [200, { ok: true, faltando: oFaltando,
        tipos: { gold_special: oTipo(12), gold_pro: oTipo(17) },
        frete: { gratis: oGratis, comprador: oComprador },
        embalagem: oTemMedidas ? oEmb : null, logistica: "drop_off", limiteFreteGratis: 79 }];
    }
    if (p === "/anuncios-meli/criacao/margem") {
      return [200, { ok: true, faltando: corpo.custo > 0 ? [] : ["custo"], resultados: (corpo.precos || []).map(function (preco) {
        var com = Math.round(preco * 0.14 * 100) / 100;
        var frete = corpo.frete === "gratis" || preco >= 79 ? 20 : 0;
        var imp = Math.round(preco * (corpo.imposto_pct || 0) / 100 * 100) / 100;
        var lucro = corpo.custo > 0 ? Math.round((preco - com - frete - imp - corpo.custo - (corpo.taxa_fixa || 0)) * 100) / 100 : null;
        return { preco: preco, freteGratis: frete > 0, freteObrigatorio: preco >= 79, comissao: com, comissaoPct: 14, frete: frete, imposto: imp, custo: corpo.custo || null,
          taxaFixa: corpo.taxa_fixa || 0, lucro: lucro, margemPct: lucro == null ? null : Math.round(lucro / preco * 10000) / 100, motivos: [] };
      }) }];
    }
    if (p === "/anuncios-meli/criacao/categorias") return [200, { ok: true, categorias: [{ category_id: "MLB2", category_name: "Fones", domain_name: "Fones" }, { category_id: "MLB3", category_name: "Canecas", domain_name: "Canecas" }] }];
    if (p === "/anuncios-meli/criacao/sugestoes" && metodo === "GET") {
      if (F.sugestoesErro) return [500, { ok: false, codigo: "ERRO_INTERNO", motivo: "Falha ao consultar o histórico." }];
      var catSug = qs.get("category_id") || "";
      var respSug = (F.sugestoesPorCat && F.sugestoesPorCat[catSug]) || { ok: true, categoria: catSug, base: 0, campos: {} };
      return [200, respSug];
    }
    if (/\\/atributos$/.test(p)) {
      var attrsResp = ATRIBUTOS.slice();
      if (Array.isArray(F.atributosExtra)) attrsResp = attrsResp.concat(F.atributosExtra);
      return [200, { ok: true, atributos: attrsResp }];
    }
    if (/\\/sale-terms$/.test(p)) return [200, { ok: true, saleTerms: [
      { id: "WARRANTY_TYPE", name: "Tipo de garantia", values: [{ id: "2230280", name: "Garantia do vendedor" }, { id: "2230279", name: "Garantia de fábrica" }, { id: "2230281", name: "Sem garantia" }] },
      { id: "WARRANTY_TIME", name: "Tempo de garantia" },
      { id: "DESCONTO_EFETIVO", name: "Preço do desconto en efetivo" },
      { id: "DESCONTO_TODOS", name: "Preço do desconto en todos os meios de pagamento" },
      { id: "DESCONTO_VOLUME", name: "Com desconto por volume" }] }];
    if (p === "/anuncios-meli/criacao/rascunhos" && metodo === "GET") {
      return [200, { ok: true, rascunhos: Object.keys(F.db).map(function (k) { return F.db[k]; }).filter(function (r) { return r.status === "rascunho"; }).map(resumo) }];
    }
    if (p === "/anuncios-meli/criacao/rascunhos" && metodo === "POST") {
      var id = F.seq++;
      F.db[id] = { id: id, clienteSlug: "loja", clienteContaId: corpo.clienteContaId ? Number(corpo.clienteContaId) : 7, origem: "zero", status: "rascunho", versao: 1, dados: corpo.dados, atualizadoEm: new Date().toISOString() };
      return [201, { ok: true, rascunho: F.db[id] }];
    }
    if (p === "/anuncios-meli/criacao/rascunhos/clonar") {
      if (!/MLB-?\\d{6,}/.test(String(corpo.itemId).toUpperCase())) return [400, { ok: false, codigo: "MLB_INVALIDO", motivo: "Informe um código MLB ou o link do anúncio." }];
      var cid = F.seq++;
      F.db[cid] = { id: cid, clienteSlug: "loja", clienteContaId: 7, origem: "clone", origemRef: "MLB1234567", status: "rascunho", versao: 1, atualizadoEm: new Date().toISOString(),
        dados: { title: "Fone JBL Tune 520BT Preto", category_id: "MLB2", category_name: "Fones", condition: "new", listing_type_id: "gold_pro", currency_id: "BRL", buying_mode: "buy_it_now",
          price: 199.9, pictures: [{ source: "https://img.test/a.jpg" }, { source: "https://img.test/b.jpg" }],
          attributes: [{ id: "BRAND", value_name: "JBL" }], sale_terms: [{ id: "WARRANTY_TYPE", value_id: "2230279", value_name: "Garantia de fábrica" }, { id: "WARRANTY_TIME", value_name: "12 meses" }],
          description: "Fone sem fio." } };
      return [201, { ok: true, rascunho: F.db[cid] }];
    }
    var m = p.match(/^\\/anuncios-meli\\/criacao\\/rascunhos\\/(\\d+)(?:\\/(\\w+))?$/);
    if (m) {
      var r = F.db[m[1]];
      if (!r) return [404, { ok: false, codigo: "RASCUNHO_NAO_ENCONTRADO", motivo: "Rascunho não encontrado." }];
      var acao = m[2];
      if (acao === "fotos" && metodo === "POST") {
        if (!qs.get("clienteSlug")) return [400, { ok: false, codigo: "SEM_CLIENTE", motivo: "clienteSlug obrigatório" }];
        if (!corpo || !corpo.__multipart || !corpo.file) return [400, { ok: false, codigo: "SEM_ARQUIVO", motivo: "Envie um arquivo." }];
        F.uploadSeq += 1;
        return [200, { ok: true, picture: { id: "PIC" + F.uploadSeq, url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" } }];
      }
      if (!acao && metodo === "GET") return [200, { ok: true, rascunho: r }];
      if (!acao && metodo === "PUT") {
        if (F.conflito || corpo.versao !== r.versao) return [409, { ok: false, codigo: "CONFLITO_VERSAO", motivo: "x", versaoAtual: r.versao }];
        r.dados = corpo.dados; r.versao += 1; r.titulo = corpo.dados.family_name || corpo.dados.title || null; r.atualizadoEm = new Date().toISOString();
        return [200, { ok: true, rascunho: r }];
      }
      if (!acao && metodo === "DELETE") { r.status = "arquivado"; return [200, { ok: true, rascunho: resumo(r) }]; }
      if (acao === "pendencias") return [200, Object.assign({ rascunhoId: r.id, versao: r.versao }, pendencias(r.dados || {}))];
      if (acao === "validar") {
        if (F.validarErros) return [400, { ok: false, codigo: "ML_VALIDATION", motivo: F.validarMotivo || "O ML recusou.", erros: F.validarErros }];
        return [200, { ok: true, valido: true, erros: [] }];
      }
      if (acao === "publicar") {
        r.status = "publicado"; r.itemId = "MLB777"; r.permalink = "https://produto.test/MLB777";
        var vars = (r.dados && r.dados.variations) || [];
        if (vars.length) {
          r.itens = vars.map(function (v, i) { return { chave: v.id, rotulo: v.attribute_combinations.map(function (c) { return c.value_name; }).join(" · "), item_id: "MLB77" + (7 + i), permalink: "https://produto.test/MLB77" + (7 + i), preco: v.price || r.dados.price }; });
          r.pos = r.dados.promocao ? { custo: { salvo: true, base: { nome: "Base Loja" } }, promocao: { id: "P1", nome: "Black Friday", itens: r.itens.map(function (it, i) { return { item_id: it.item_id, preco: 179.9, status: i ? "aguardando" : "ok", motivo: i ? "Ainda não liberado." : null }; }) } } : null;
          return [201, { ok: true, rascunho: r, itens: r.itens, pos: r.pos, item_id: r.itens[0].item_id, permalink: r.itens[0].permalink, status: "active", descricaoSalva: true }];
        }
        return [201, { ok: true, rascunho: r, item_id: "MLB777", permalink: r.permalink, status: "active", descricaoSalva: true }];
      }
      if (acao === "promocao") {
        r.pos = { custo: r.pos.custo, promocao: { id: "P1", nome: "Black Friday", itens: r.pos.promocao.itens.map(function (x) { return Object.assign({}, x, { status: "ok", motivo: null }); }) } };
        return [200, { ok: true, pos: r.pos, rascunho: r }];
      }
    }
    if (p === "/anuncios-meli/criacao/pedidos-seller" && metodo === "GET") {
      if (!qs.get("clienteSlug")) return [400, { ok: false, codigo: "SEM_CLIENTE", motivo: "clienteSlug obrigatório" }];
      var filtroStatus = qs.get("status");
      var pedidosLista = F.pedidos.filter(function (x) {
        if (filtroStatus) return filtroStatus === "todos" || x.status === filtroStatus;
        return x.status !== "cancelado";
      }).slice().sort(function (a, b) { return b.id - a.id; });
      return [200, { ok: true, pedidos: pedidosLista }];
    }
    if (p === "/anuncios-meli/criacao/pedidos-seller" && metodo === "POST") {
      if (!corpo || !corpo.clienteSlug) return [400, { ok: false, codigo: "SEM_CLIENTE", motivo: "clienteSlug obrigatório" }];
      var ids = (corpo.rascunhoIds || []).map(Number).filter(function (n) { return n > 0; });
      if (!ids.length || ids.length > 50) return [400, { ok: false, codigo: "RASCUNHOS_OBRIGATORIOS", motivo: "Informe os rascunhos." }];
      if (F.semCamposPedido) return [400, { ok: false, codigo: "SEM_CAMPOS_DO_SELLER", motivo: "Nenhum campo do seller.", avisosFicha: Array.isArray(F.avisosFicha) ? F.avisosFicha : [] }];
      var incluidos = [], ignorados = [], novosCampos = [];
      ids.forEach(function (id) {
        if (F.ignorarRascunho) { ignorados.push({ rascunhoId: id, motivo: "Rascunho não encontrado." }); return; }
        var cam = camposDoRascunho(id);
        if (!cam.length) { ignorados.push({ rascunhoId: id, motivo: "Este rascunho não tem campos do seller." }); return; }
        incluidos.push(id);
        novosCampos = novosCampos.concat(cam);
      });
      if (!incluidos.length) {
        if (ignorados.length) return [200, { ok: true, criado: false, pedido: F.pedidos[0] || null, incluidos: [], ignorados: ignorados, avisosFicha: Array.isArray(F.avisosFicha) ? F.avisosFicha : [] }];
        return [400, { ok: false, codigo: "SEM_CAMPOS_DO_SELLER", motivo: "Nenhum campo do seller.", avisosFicha: Array.isArray(F.avisosFicha) ? F.avisosFicha : [] }];
      }
      var aberto = F.pedidos.find(function (x) { return x.status === "aberto"; });
      if (aberto) {
        incluidos.forEach(function (id) { if (aberto.rascunhoIds.indexOf(id) < 0) aberto.rascunhoIds.push(id); });
        novosCampos.forEach(function (c) {
          if (!aberto.campos.some(function (x) { return String(x.rascunhoId) === String(c.rascunhoId) && x.id === c.id; })) aberto.campos.push(c);
        });
        aberto.expiraEm = "2027-01-05T15:00:00.000Z";
        return [200, { ok: true, criado: false, pedido: aberto, incluidos: incluidos, ignorados: ignorados, avisosFicha: Array.isArray(F.avisosFicha) ? F.avisosFicha : [] }];
      }
      var tokenNovo = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
      var novoPedido = {
        id: F.pedidoSeq++, status: "aberto", token: tokenNovo, caminho: "/pedido-seller.html?token=" + tokenNovo,
        clienteSlug: "loja", rascunhoIds: incluidos.slice(), campos: novosCampos, respostas: {},
        criadoEm: new Date().toISOString(), expiraEm: "2027-01-05T15:00:00.000Z", respondidoEm: null, aplicadoEm: null, criadoPor: 3,
      };
      F.pedidos.unshift(novoPedido);
      return [201, { ok: true, criado: true, pedido: novoPedido, incluidos: incluidos, ignorados: ignorados, avisosFicha: Array.isArray(F.avisosFicha) ? F.avisosFicha : [] }];
    }
    var mped = p.match(/^\\/anuncios-meli\\/criacao\\/pedidos-seller\\/(\\d+)(?:\\/(mensagem|cancelar|aplicar))?$/);
    if (mped) {
      var ped = pedidoPorId(mped[1]);
      var acaoPed = mped[2];
      if (!ped) return [404, { ok: false, codigo: "PEDIDO_NAO_ENCONTRADO", motivo: "Pedido não encontrado." }];
      if (!acaoPed && metodo === "GET") {
        return [200, { ok: true, pedido: ped, revisao: montarRevisaoFake(ped) }];
      }
      if (acaoPed === "mensagem" && metodo === "GET") {
        var baseMsg = qs.get("base");
        if (!baseMsg || !/^https?:\\/\\/[^/]+\\/?$/.test(baseMsg)) return [400, { ok: false, codigo: "BASE_INVALIDA", motivo: "Base inválida." }];
        if (ped.status !== "aberto") return [409, { ok: false, codigo: "PEDIDO_FECHADO", motivo: "Este pedido não está mais aberto." }];
        var linkMsg = baseMsg.replace(/\\/$/, "") + ped.caminho;
        var r0 = F.db[ped.rascunhoIds[0]];
        var titulo0 = (r0 && (r0.titulo || (r0.dados && r0.dados.title))) || "Produto 1";
        var mensagem = "Olá! Para colocar seus produtos à venda no Mercado Livre, precisamos de algumas informações que só você tem:\\n\\n" +
          "• " + titulo0 + ": custo, estoque\\n\\nÉ só preencher por este link (vale até 05/01/2027):\\n" + linkMsg + "\\n\\nObrigado!";
        F.ultimaMensagem = mensagem;
        return [200, { ok: true, link: linkMsg, mensagem: mensagem }];
      }
      if (acaoPed === "cancelar" && metodo === "POST") {
        if (ped.status !== "aberto" && ped.status !== "respondido") return [409, { ok: false, codigo: "PEDIDO_FECHADO", motivo: "Pedido fechado." }];
        ped.status = "cancelado";
        return [200, { ok: true, pedido: ped }];
      }
      if (acaoPed === "aplicar" && metodo === "POST") {
        if (ped.status !== "respondido") return [409, { ok: false, codigo: "PEDIDO_NAO_RESPONDIDO", motivo: "O seller ainda não respondeu." }];
        var versoes = (corpo && corpo.versoes) || {};
        var conflitos = [];
        Object.keys(ped.respostas || {}).forEach(function (rid) {
          var rr = F.db[rid];
          if (!rr) return;
          if (Number(versoes[String(rid)]) !== Number(rr.versao)) conflitos.push(Number(rid));
        });
        if (conflitos.length) return [409, { ok: false, codigo: "CONFLITO_VERSAO", motivo: "Este rascunho mudou depois da revisão.", conflitos: conflitos }];
        var aplicados = [];
        Object.keys(ped.respostas || {}).forEach(function (rid) {
          var rr = F.db[rid];
          if (!rr) return;
          var resp = ped.respostas[rid] || {};
          var aplicadosCampos = [];
          var naoAplicados = ((ped.naoAplicados && ped.naoAplicados[String(rid)]) || []).slice();
          Object.keys(resp).forEach(function (cid) {
            var v = resp[cid];
            if (cid === "custo") { rr.dados.custo = Number(v); aplicadosCampos.push(cid); }
            else if (cid === "estoque") { rr.dados.available_quantity = Number(v); aplicadosCampos.push(cid); }
            else if (cid === "atributo:GTIN") {
              rr.dados.attributes = (rr.dados.attributes || []).filter(function (a) { return a.id !== "GTIN" && a.id !== "EMPTY_GTIN_REASON"; });
              if (v && v.semCodigo) rr.dados.attributes.push({ id: "EMPTY_GTIN_REASON", value_name: "O produto não tem código cadastrado" });
              else if (v && v.codigo) rr.dados.attributes.push({ id: "GTIN", value_name: String(v.codigo) });
              aplicadosCampos.push(cid);
            } else if (/^atributo:SELLER_PACKAGE_/.test(cid)) {
              var aidPkg = cid.slice("atributo:".length);
              var campoPkg = (ped.campos || []).find(function (c) { return c.id === cid && String(c.rascunhoId) === String(rid); }) || mapaCamposSeller()[cid];
              var nPkg = Number(v);
              if (!isFinite(nPkg)) return;
              var valorPkg = campoPkg && campoPkg.tipo === "kg"
                ? { id: aidPkg, value_name: Math.round(nPkg * 1000) + " g", value_struct: { number: Math.round(nPkg * 1000), unit: "g" } }
                : { id: aidPkg, value_name: String(nPkg).replace(".", ",") + " cm", value_struct: { number: nPkg, unit: "cm" } };
              rr.dados.attributes = (rr.dados.attributes || []).filter(function (a) { return a.id !== aidPkg; });
              rr.dados.attributes.push(valorPkg);
              aplicadosCampos.push(cid);
            } else if (cid.indexOf("atributo:") === 0) {
              var campoF = (ped.campos || []).find(function (c) { return c.id === cid && String(c.rascunhoId) === String(rid); });
              if (!campoF || campoF.secao !== "ficha") return;
              if (campoF.bloqueado) { naoAplicados.push({ id: cid, motivo: campoF.bloqueado }); return; }
              var aidF = cid.slice("atributo:".length);
              var normF = normalizarAtributoFichaFake(campoF, v);
              rr.dados.attributes = (rr.dados.attributes || []).filter(function (a) { return a.id !== aidF; });
              if (normF) rr.dados.attributes.push(normF);
              aplicadosCampos.push(cid);
            }
          });
          rr.versao += 1;
          rr.titulo = rr.dados.family_name || rr.dados.title || rr.titulo || null;
          rr.atualizadoEm = new Date().toISOString();
          aplicados.push({ rascunhoId: Number(rid), versao: rr.versao, campos: aplicadosCampos, naoAplicados: naoAplicados });
        });
        ped.status = "aplicado"; ped.aplicadoEm = new Date().toISOString();
        return [200, { ok: true, pedido: ped, aplicados: aplicados, ignorados: [] }];
      }
    }
    return [404, { ok: false, motivo: "rota falsa ausente: " + metodo + " " + p }];
  }
  window.fetch = function (url, opts) {
    var o = opts || {};
    var metodo = o.method || "GET";
    var corpo = null;
    if (o.body) {
      if (typeof o.body === "string") corpo = JSON.parse(o.body);
      else if (typeof FormData !== "undefined" && o.body instanceof FormData) {
        var arquivo = o.body.get("file");
        corpo = { __multipart: true, file: arquivo ? (arquivo.name || "arquivo") : null, tipo: arquivo ? arquivo.type : null };
      } else corpo = o.body;
    }
    var urlStr = String(url).replace(/^https?:\\/\\/[^/]+/, "");
    F.chamadas.push({ metodo: metodo, url: urlStr, corpo: corpo, cabecalhos: o.headers || null });
    var r = rota(metodo, url, corpo);
    if (sessionStorage.getItem("fdb") === "1") {
      try { sessionStorage.setItem("fdb-dados", JSON.stringify(F.db)); } catch (e) { /* ignora */ }
    }
    var espera = 20;
    if (/\\/fotos\\?/.test(urlStr) && F.atrasoFotos) espera = F.atrasoFotos;
    if (/\\/criacao\\/sugestoes\\?/.test(urlStr)) {
      var catSugUrl = new URL(urlStr, "http://localhost").searchParams.get("category_id") || "";
      var atrasoSug = (F.sugestoesAtrasoPorCat && F.sugestoesAtrasoPorCat[catSugUrl]) || F.sugestoesAtraso || 0;
      if (atrasoSug) espera = atrasoSug;
    }
    return new Promise(function (res) {
      setTimeout(function () { res(new Response(JSON.stringify(r[1]), { status: r[0], headers: { "Content-Type": "application/json" } })); }, espera);
    });
  };
})();
</script>`;

// Fake do ProductImagesForm (a outra frente está reescrevendo o componente real).
// Mesma API: mount -> { getPictures, setPictures, isBusy, destroy }. Aceita drop
// simulado com DataTransfer na zona .cam-drop-zone e chama uploadFn(file).
const FAKE_IMAGES_FORM = `(function (global) {
  "use strict";
  function norm(p) {
    if (typeof p === "string") return { source: p };
    if (p && p.id) return { id: p.id, url: p.url };
    if (p && (p.source || p.url)) return { source: p.source || p.url };
    return null;
  }
  function esc(v) {
    return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  }
  function mount(container, options) {
    if (!container) return null;
    var o = options || {};
    var pics = (Array.isArray(o.initial) ? o.initial : []).map(norm).filter(Boolean);
    var busy = 0;
    var destruido = false;
    var max = o.max || 10;
    var zona = document.createElement("div");
    zona.className = "cam-images-fake" + (o.compacto ? " is-compacto" : "");
    zona.innerHTML = '<div class="cam-drop-zone" tabindex="0" role="button">' +
      esc(o.compacto ? "Arraste as fotos aqui" : "Arraste as fotos ou escolha do computador. A primeira é a capa.") +
      '<span class="vf-field__hint">' + esc(o.rotuloVazio || "") + '</span></div>' +
      '<div class="cam-fake-list"></div>';
    container.innerHTML = "";
    container.appendChild(zona);
    var drop = zona.querySelector(".cam-drop-zone");
    var list = zona.querySelector(".cam-fake-list");
    function urlDe(p) { return p.id ? (p.url || "") : (p.source || ""); }
    function getPictures() {
      return pics.map(function (p) { return p.id ? { id: p.id, url: p.url } : { source: p.source }; });
    }
    function notify() { if (typeof o.onChange === "function") o.onChange(getPictures()); }
    function render() {
      list.innerHTML = pics.map(function (p, i) {
        return '<div class="cam-fake-foto" data-idx="' + i + '"><img src="' + esc(urlDe(p)) + '" alt="">' +
          (i === 0 ? '<span class="cam-fake-capa">Capa</span>' : "") + '</div>';
      }).join("");
    }
    function setPictures(arr) {
      pics = (Array.isArray(arr) ? arr : []).map(norm).filter(Boolean);
      render();
      notify();
    }
    function enviar(file) {
      if (pics.length + busy >= max) {
        if (typeof o.onError === "function") o.onError("Limite de " + max + " fotos.");
        return Promise.resolve();
      }
      busy += 1;
      var p = Promise.resolve().then(function () {
        return o.uploadFn(file, function () {});
      }).then(function (pic) {
        if (destruido) return;
        var n = norm(pic);
        if (!n) throw new Error("Resposta de upload inválida.");
        pics.push(n);
        render();
        notify();
      }).catch(function (err) {
        if (typeof o.onError === "function") o.onError((err && err.message) || "Não foi possível enviar a foto.");
      }).then(function () { busy -= 1; });
      return p;
    }
    drop.addEventListener("dragover", function (ev) { ev.preventDefault(); });
    drop.addEventListener("drop", function (ev) {
      ev.preventDefault();
      var files = ev.dataTransfer && ev.dataTransfer.files;
      if (!files) return;
      for (var i = 0; i < files.length; i++) enviar(files[i]);
    });
    render();
    return {
      getPictures: getPictures,
      setPictures: setPictures,
      isBusy: function () { return busy > 0; },
      destroy: function () { destruido = true; container.innerHTML = ""; },
      _drop: function (files) { (files || []).forEach(enviar); }
    };
  }
  global.ProductImagesForm = { mount: mount };
})(typeof window !== "undefined" ? window : global);`;

function paginaComFake() {
  const html = fs.readFileSync(path.join(PORTAL_DIR, "criar-anuncios-meli.html"), "utf8");
  return html
    .replace(/<script type="module" src="vf-shell.js"><\/script>/, "")
    .replace("<head>", "<head>" + FAKE);
}

function startServer(serverOpts) {
  const opts = serverOpts || {};
  const usarReal = opts.usarRealImagens || (() => false);
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/criar-anuncios-meli.html") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(paginaComFake()); return; }
    if (/fonts\.googleapis/.test(req.url)) { res.writeHead(204).end(); return; }
    if (u.pathname === "/components/ProductImagesForm.js" && !usarReal()) {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
      res.end(FAKE_IMAGES_FORM);
      return;
    }
    const target = path.resolve(PORTAL_DIR, u.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(path.resolve(PORTAL_DIR) + path.sep)) { res.writeHead(403).end("forbidden"); return; }
    fs.readFile(target, (err, contents) => {
      if (err) { res.writeHead(404).end("not found"); return; }
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
      res.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(contents);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitChrome(port) {
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { /* ainda subindo */ }
    await sleep(50);
  }
  throw new Error("Chrome DevTools não iniciou.");
}

class Cdp {
  constructor(url) { this.socket = new WebSocket(url); this.nextId = 1; this.pending = new Map(); this.onEvent = null; }
  async open() {
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const m = JSON.parse(event.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
        return;
      }
      if (m.method && this.onEvent) this.onEvent(m.method, m.params);
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "Falha na avaliação do navegador");
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message, tentativas = 200) {
  for (let i = 0; i < tentativas; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try { await fn(); console.log(`ok ${checks} - ${name}`); }
  catch (err) { failures += 1; console.error(`not ok ${checks} - ${name}: ${err.message}`); }
}

const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const texto = (sel) => `((${q(sel)} || {}).textContent || "").replace(/\\s+/g, " ").trim()`;
const clicar = (cdp, sel) => cdp.evaluate(`${q(sel)}.click()`);
const visivel = (sel) => `(${q(sel)} && !${q(sel)}.closest("[hidden]"))`;
// Digita num campo como o usuário: valor + evento input que borbulha.
const digitar = (cdp, sel, valor) => cdp.evaluate(`(function(){ var e = ${q(sel)}; e.value = ${JSON.stringify(valor)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
const mudar = (cdp, sel, valor) => cdp.evaluate(`(function(){ var e = ${q(sel)}; e.value = ${JSON.stringify(valor)}; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
const soltarArquivo = (cdp, selZona, nome, tipo) => cdp.evaluate(`(function(){
  var z = ${q(selZona)};
  if (!z) throw new Error("zona de drop ausente: " + ${JSON.stringify(selZona)});
  var dt = new DataTransfer();
  dt.items.add(new File(["img"], ${JSON.stringify(nome)}, { type: ${JSON.stringify(tipo || "image/png")} }));
  z.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
})()`);
const puts = `F.chamadas.filter(c => c.metodo === "PUT")`;

async function foto(cdp, nome) {
  if (!process.env.VF_SHOTS) return;
  const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  fs.writeFileSync(path.join(process.env.VF_SHOTS, nome + ".png"), Buffer.from(r.data, "base64"));
}

async function abrir(cdp, porta, qs) {
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/criar-anuncios-meli.html${qs || ""}` });
  await waitFor(cdp, "window.F && document.querySelector('#cam-cliente option[value=loja]')", "página não carregou");
}

async function escolherCliente(cdp) {
  await cdp.evaluate(`(function(){ var s = ${q("#cam-cliente")}; s.value = "loja"; s.dispatchEvent(new Event("change")); })()`);
  await waitFor(cdp, `!${q("#cam-zero-go")}.disabled && ${q(".cam-rasc-abrir")}`, "cliente não carregou");
}

async function novoDoZero(cdp, porta) {
  await abrir(cdp, porta, "?cliente=loja");
  await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`, "conta não carregou");
  await clicar(cdp, "#cam-zero-go");
  await waitFor(cdp, `!${q("#cam-editor")}.hidden`, "editor não abriu");
}

async function escolherCategoriaFones(cdp) {
  await digitar(cdp, "#cam-category-q", "fone");
  await clicar(cdp, "#cam-category-search");
  await waitFor(cdp, q(".cam-cat-item"), "sem resultados");
  await clicar(cdp, ".cam-cat-item");
  await waitFor(cdp, `${q("#cam-attr-MODEL")} && ${q("#cam-st-WARRANTY_TYPE")}`, "ficha não carregou");
}

const SUG_FULL = {
  ok: true, categoria: "MLB2", base: 12,
  campos: {
    condition: [{ valor: "new", n: 10 }, { valor: "used", n: 4 }],
    listing_type_id: [{ valor: "gold_special", n: 7 }, { valor: "gold_pro", n: 5 }],
    frete: [{ valor: "gratis", n: 9 }, { valor: "comprador", n: 3 }],
    garantia: [
      { tipo: { value_id: "2230280", value_name: "Garantia do vendedor" }, tempo: { value_id: null, value_name: "90 dias" }, n: 8 },
      { tipo: { value_id: "2230279", value_name: "Garantia de fábrica" }, tempo: { value_id: null, value_name: "12 meses" }, n: 6 },
      { tipo: { value_id: "2230281", value_name: "Sem garantia" }, tempo: null, n: 5 },
      { tipo: { value_id: "2230280", value_name: "Garantia do vendedor" }, tempo: { value_id: null, value_name: "6 meses" }, n: 4 },
      { tipo: { value_id: "2230280", value_name: "Garantia do vendedor" }, tempo: { value_id: null, value_name: "3 meses" }, n: 3 },
      { tipo: { value_id: "2230279", value_name: "Garantia de fábrica" }, tempo: { value_id: null, value_name: "24 meses" }, n: 2 },
      { tipo: { value_id: "2230279", value_name: "Garantia de fábrica" }, tempo: { value_id: null, value_name: "1 ano" }, n: 1 },
    ],
    embalagem: [{ altura: 10, largura: 20, comprimento: 30, peso: 0.5, n: 4 }],
    atributos: {
      BRAND: [{ value_id: "123", value_name: "Acme", n: 6 }],
      MATERIAL: [{ value_id: "100", value_name: "Inox", n: 5 }],
      CAPACITY: [{ value_id: null, value_name: "500 ml", n: 2 }],
      MODEL: [{ value_id: null, value_name: "M1", n: 3 }],
    },
  },
};

const chipTextos = (cdp, sel) => cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(sel + " .cam-sug__chip")})).map(function (b) { return b.textContent; })`);
async function clicarChip(cdp, sel, prefixo) {
  const ok = await cdp.evaluate(`(function () {
    var b = Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(sel + " .cam-sug__chip")})).find(function (x) { return x.textContent.indexOf(${JSON.stringify(prefixo)}) === 0; });
    if (!b) return false;
    b.click();
    return true;
  })()`);
  assert.ok(ok, `chip ausente em ${sel}: ${prefixo}`);
}
async function esperarPutDepois(cdp, antes) {
  await waitFor(cdp, `${puts}.length > ${antes}`, "autosave não salvou depois do clique");
  await sleep(80);
  return cdp.evaluate(`${puts}.pop().corpo.dados`);
}
async function limparPersistenciaTeste(cdp) {
  await cdp.evaluate(`["fdb","fdb-dados","fpedidos","fpedidos-dados","fatribs"].forEach(function (k) { sessionStorage.removeItem(k); });`);
}
async function abrirComEstado(cdp, porta, rascunhos, pedidos, extras, rascunhoAbrir) {
  await cdp.evaluate(`(function () {
    var novos = ${JSON.stringify(rascunhos || {})};
    Object.keys(novos).forEach(function (k) { F.db[k] = novos[k]; });
    if (${JSON.stringify(pedidos || null)} !== null) F.pedidos = ${JSON.stringify(pedidos || null)};
    sessionStorage.setItem("fdb", "1");
    sessionStorage.setItem("fdb-dados", JSON.stringify(F.db));
    if (${JSON.stringify(pedidos || null)} !== null) {
      sessionStorage.setItem("fpedidos", "1");
      sessionStorage.setItem("fpedidos-dados", JSON.stringify(F.pedidos));
    }
    if (${JSON.stringify(extras || null)} !== null) sessionStorage.setItem("fatribs", ${JSON.stringify(JSON.stringify(extras || null))});
    else sessionStorage.removeItem("fatribs");
  })()`);
  await abrir(cdp, porta, "?cliente=loja&rascunho=" + rascunhoAbrir);
}

function rascunhoVariacoes(id, variations, dadosExtra) {
  return {
    id, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null,
    titulo: "Produto variações " + id, status: "rascunho", versao: 1,
    atualizadoEm: new Date().toISOString(),
    dados: Object.assign({
      title: "Produto variações " + id, category_id: "MLB2", category_name: "Fones",
      condition: "new", listing_type_id: "gold_special", price: 50, available_quantity: 3,
      pictures: [{ source: "https://img.test/principal-" + id + ".jpg" }],
      attributes: [{ id: "BRAND", value_name: "Marca X" }, { id: "MODEL", value_name: "M1" }],
      variations: variations,
    }, dadosExtra || {}),
  };
}
function draftTeste(id, titulo, dadosExtra) {
  return {
    id, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null,
    titulo, status: "rascunho", versao: 1, atualizadoEm: new Date().toISOString(),
    dados: Object.assign({
      title: titulo, category_id: "MLB1", category_name: "Garrafas", condition: "new",
      listing_type_id: "gold_special", price: 50, available_quantity: 5, custo: 10,
      pictures: [{ source: "https://img.test/t" + id + ".jpg" }],
      attributes: [{ id: "BRAND", value_name: "Marca" }, { id: "MODEL", value_name: "M" }],
    }, dadosExtra || {}),
  };
}
function pedidoTeste(id, status, rascunhoIds, campos, respostas, extra) {
  const token = ("0000000000000000000000000000000000000000000000000000000000000000" + id).slice(-64);
  return Object.assign({
    id, status, token, caminho: "/pedido-seller.html?token=" + token,
    clienteSlug: "loja", rascunhoIds, campos, respostas: respostas || {},
    criadoEm: "2026-12-10T12:00:00.000Z", expiraEm: "2026-12-24T12:00:00.000Z",
    respondidoEm: status === "aberto" ? null : "2026-12-11T12:00:00.000Z",
    aplicadoEm: null, criadoPor: 3,
  }, extra || {});
}
function varCom(rotulo, pictures, extra) {
  const out = {
    id: "v" + Math.random().toString(36).slice(2, 8),
    attribute_combinations: rotulo ? [{ id: "COLOR", name: "Cor", value_id: "52049", value_name: rotulo }] : [],
    pictures: pictures || [],
  };
  return Object.assign(out, extra || {});
}
const fotoSrc = (src) => ({ source: src });
const fotoId = (id) => ({ id, url: "https://img.test/" + String(id).toLowerCase() + ".jpg" });

async function abrirRascunhoVariacoes(cdp, porta, rascunho, esperarPut) {
  await cdp.evaluate(`(function () {
    F.db[${rascunho.id}] = ${JSON.stringify(rascunho)};
    sessionStorage.setItem("fdb", "1");
    sessionStorage.setItem("fdb-dados", JSON.stringify(F.db));
  })()`);
  await abrir(cdp, porta, "?cliente=loja&rascunho=" + rascunho.id);
  await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-MODEL")} && document.querySelectorAll(".cam-var-card").length === ${rascunho.dados.variations.length} && ${q("#cam-var-add")}`, "rascunho de variações não abriu");
  if (esperarPut === false) {
    await sleep(250);
    return cdp.evaluate(`${puts}.length`);
  }
  await waitFor(cdp, `${puts}.length >= 1`, "padrões iniciais não salvaram");
  await sleep(250);
  return cdp.evaluate(`${puts}.length`);
}

async function run() {
  let usarRealImagens = false;
  const server = await startServer({ usarRealImagens: () => usarRealImagens });
  const porta = server.address().port;
  const debugPort = 24000 + Math.floor(Math.random() * 900);
  const chrome = childProcess.spawn("google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--window-size=1440,900", `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${USER_DATA_DIR}`, "about:blank",
  ], { stdio: "ignore" });
  let cdp;
  const excecoes = [];
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    cdp.onEvent = (method, params) => {
      if (method === "Runtime.exceptionThrown") {
        excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
      }
    };
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await abrir(cdp, porta);

    await check("I1 — início: conta conectada, ações liberadas e rascunhos listados com a situação", async () => {
      assert.strictEqual(await cdp.evaluate(`${q("#cam-zero-go")}.disabled`), true, "liberou sem cliente");
      await escolherCliente(cdp);
      assert.match(await cdp.evaluate(texto("#cam-ml-status")), /Conectado como LOJAX/);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-conta-ml-wrap")}.hidden`), true, "seletor de conta com 1 conta");
      assert.match(await cdp.evaluate(texto(".cam-rascunhos-table tbody")), /Garrafa térmica.*Do zero.*há 1 h.*ML recusou/);
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector("#cam-cliente b")`), false, "nome do cliente virou HTML");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-editor")}.hidden`), true);
      await foto(cdp, "upagem-inicio");
    });

    await check("C1 — clonar: MLB inválido avisa; válido abre o editor preenchido (ficha, garantia, fotos, prévia)", async () => {
      await digitar(cdp, "#cam-clone-ref", "abc");
      await clicar(cdp, "#cam-clone-go");
      await waitFor(cdp, `F.chamadas.some(c => /clonar/.test(c.url))`);
      await sleep(100);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-editor")}.hidden`), true, "abriu com MLB inválido");
      await digitar(cdp, "#cam-clone-ref", "https://produto.mercadolivre.com.br/MLB-1234567-fone");
      await clicar(cdp, "#cam-clone-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-BRAND")}`, "editor não abriu");
      const corpo = await cdp.evaluate(`F.chamadas.filter(c => /clonar/.test(c.url)).pop().corpo`);
      assert.deepStrictEqual(corpo, { clienteSlug: "loja", itemId: "https://produto.mercadolivre.com.br/MLB-1234567-fone" });
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.value`), "Fone JBL Tune 520BT Preto");
      assert.strictEqual(await cdp.evaluate(texto("#cam-ed-title")), "Fone JBL Tune 520BT Preto");
      assert.match(await cdp.evaluate(texto("#cam-ed-eyebrow")), /Clonado de MLB1234567 · Loja <b>X<\/b> · LOJAX/);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-attr-BRAND")}.value`), "JBL");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-st-WARRANTY_TYPE")}.value`), "2230279");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-st-WARRANTY_TIME")}.value`), "12");
      assert.strictEqual(await cdp.evaluate(`${q(".cam-st-tempo-unid")}.value`), "meses");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-lt-gold_pro")}.checked`), true);
      assert.match(await cdp.evaluate(texto("#cam-category-selected")), /Fones \(MLB2\)/);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-pv-img img")}.getAttribute("src")`), "https://img.test/a.jpg");
      assert.match(await cdp.evaluate(texto("#cam-pv-price")), /199,90/);
      assert.match(await cdp.evaluate(texto("#cam-pv-meta")), /Parcelado sem juros · Frete grátis · 2 fotos/);
      assert.match(await cdp.evaluate("location.search"), /cliente=loja&rascunho=\d+/);
    });

    await check("C2 — ao abrir, os padrões da tela entram no rascunho (requiredAttributeIds) num único PUT", async () => {
      await waitFor(cdp, `${puts}.length >= 1`, "não salvou os padrões");
      await sleep(300);
      const ps = await cdp.evaluate(puts);
      assert.strictEqual(ps.length, 1);
      assert.deepStrictEqual(ps[0].corpo.dados.requiredAttributeIds, ["BRAND", "MODEL", "SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WEIGHT"]);
      assert.strictEqual(ps[0].corpo.versao, 1);
      assert.strictEqual(ps[0].corpo.dados.description, "Fone sem fio.");
    });

    await check("P1 — pendências agrupadas por quem resolve, com selos na navegação e Publicar travado", async () => {
      await waitFor(cdp, `/bloqueiam/.test(${texto("#cam-pend-resumo")})`, "pendências não chegaram");
      assert.match(await cdp.evaluate(texto("#cam-pend-resumo")), /2 bloqueiam/);
      assert.match(await cdp.evaluate(texto("#cam-pend-list")), /A operação resolve 1.*Modelo.*Só o seller sabe 2.*Estoque disponível.*Custo do produto.*Sem custo não há margem/);
      assert.strictEqual(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="ficha"] .cam-nav-badge')), "1");
      assert.strictEqual(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="produto"] .cam-nav-badge')), "✓");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true);
      await foto(cdp, "upagem-editor");
    });

    await check("P2 — clicar na pendência leva o foco ao campo", async () => {
      await cdp.evaluate(`Array.from(document.querySelectorAll(".cam-pend-ir")).find(b => /Modelo/.test(b.textContent)).click()`);
      await waitFor(cdp, `document.activeElement && document.activeElement.id === "cam-attr-MODEL"`, "foco não foi ao Modelo");
    });

    await check("S1 — salvar sozinho: várias edições viram um PUT com a versão lida; prévia muda na hora", async () => {
      const antes = await cdp.evaluate(`${puts}.length`);
      await digitar(cdp, "#cam-attr-MODEL", "Tune 520BT");
      await digitar(cdp, "#cam-qty", "30");
      await digitar(cdp, "#cam-price", "210");
      assert.match(await cdp.evaluate(texto("#cam-pv-price")), /210,00/);
      assert.match(await cdp.evaluate(texto("#cam-save-state")), /não salvas/);
      await waitFor(cdp, `${puts}.length === ${antes + 1}`, "não salvou");
      await sleep(400);
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), antes + 1, "mais de um PUT");
      const ultimo = await cdp.evaluate(`${puts}.pop().corpo`);
      assert.strictEqual(ultimo.versao, 2);
      assert.strictEqual(ultimo.dados.price, 210);
      assert.strictEqual(ultimo.dados.available_quantity, 30);
      assert.ok(ultimo.dados.attributes.some((a) => a.id === "MODEL" && a.value_name === "Tune 520BT"));
      assert.strictEqual(ultimo.clienteSlug, "loja");
      await waitFor(cdp, `/Salvo agora/.test(${texto("#cam-save-state")})`, "estado de salvo");
    });

    await check("S2 — pendências recalculadas depois do salvamento liberam Publicar", async () => {
      await waitFor(cdp, `/recomenda/.test(${texto("#cam-pend-resumo")})`, "pendências não atualizaram");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), false);
      assert.strictEqual(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="ficha"] .cam-nav-badge')), "✓");
    });

    await check("V1 — validar no ML: salva antes e mostra os erros do ML", async () => {
      await cdp.evaluate(`F.validarErros = [{ campo: "attributes", mensagem: "Cor inválida", codigo: "item.attributes.invalid" }]`);
      await digitar(cdp, "#cam-custo", "80");
      const antes = await cdp.evaluate(`${puts}.length`);
      await clicar(cdp, "#cam-validate");
      await waitFor(cdp, visivel("#cam-errors .cam-api-error"), "erro não apareceu");
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), antes + 1, "não salvou antes de validar");
      const ordem = await cdp.evaluate(`F.chamadas.map(c => c.metodo + " " + c.url.split("?")[0]).filter(s => /PUT|validar/.test(s)).slice(-2)`);
      assert.match(ordem[0], /^PUT /);
      assert.match(ordem[1], /\/validar$/);
      assert.match(await cdp.evaluate(texto("#cam-errors")), /O Mercado Livre recusaria.*Cor inválida/);
      // Motivo igual à mensagem do erro (como o ML manda): a frase sai uma vez só.
      await cdp.evaluate(`F.validarMotivo = "Cor inválida"`);
      await clicar(cdp, "#cam-validate");
      await waitFor(cdp, `!${q("#cam-validate")}.disabled`);
      assert.strictEqual(await cdp.evaluate(`(${texto("#cam-errors")}.match(/Cor inválida/g) || []).length`), 1, "erro repetido");
      await cdp.evaluate(`F.validarMotivo = null`);
      await waitFor(cdp, `!${q("#cam-validate")}.disabled`);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true, "Publicar liberado após recusa do ML");
      assert.match(await cdp.evaluate(`${q("#cam-publish")}.title`), /recusou/);
      await cdp.evaluate(`F.validarErros = null`);
      await clicar(cdp, "#cam-validate");
      await waitFor(cdp, `/aceitaria/.test(${texto("#cam-validacao")})`, "aceite não apareceu");
      await waitFor(cdp, `!${q("#cam-publish")}.disabled`, "Publicar não voltou depois do aceite");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-errors")}.hidden`), true);
    });

    await check("U1 — publicar: salva o pendente, publica e trava o formulário", async () => {
      await digitar(cdp, "#cam-description", "Fone sem fio, 57 h de bateria.");
      await clicar(cdp, "#cam-publish");
      await waitFor(cdp, visivel("#cam-success"), "sucesso não apareceu");
      const ordem = await cdp.evaluate(`F.chamadas.map(c => c.metodo + " " + c.url.split("?")[0]).filter(s => /PUT|publicar/.test(s)).slice(-2)`);
      assert.match(ordem[0], /^PUT /);
      assert.match(ordem[1], /\/publicar$/);
      const db = await cdp.evaluate(`F.db[${await cdp.evaluate("F.seq - 1")}].dados.description`);
      assert.strictEqual(db, "Fone sem fio, 57 h de bateria.");
      assert.strictEqual(await cdp.evaluate(texto("#cam-success-id")), "MLB777");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-open-link")}.getAttribute("href")`), "https://produto.test/MLB777");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.disabled`), true);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true);
      assert.strictEqual(await cdp.evaluate(texto("#cam-save-state")), "Publicado");
      assert.match(await cdp.evaluate(texto("#cam-ed-eyebrow")), /^Publicado ·/, "cabeçalho ainda diz Rascunho");
      assert.strictEqual(await cdp.evaluate(visivel("#cam-pend-list")), false, "Pronto para publicar? continua visível");
      assert.strictEqual(await cdp.evaluate(visivel("#cam-publish")), false, "botão Publicar continua visível");
      await foto(cdp, "upagem-publicado");
    });

    await check("Z1 — do zero: abre vazio, editável, com Clássico marcado e conta salva no rascunho", async () => {
      await clicar(cdp, "#cam-new-listing");
      await waitFor(cdp, `!${q("#cam-inicio")}.hidden && !${q("#cam-zero-go")}.disabled`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-lt-gold_special")}`, "editor não abriu");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.disabled`), false, "ficou travado do publicado");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.value`), "");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-lt-gold_special")}.checked`), true);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-success")}.hidden`), true);
      const criar = await cdp.evaluate(`F.chamadas.filter(c => c.metodo === "POST" && /rascunhos$/.test(c.url)).pop().corpo`);
      assert.deepStrictEqual(criar.dados, { condition: "new", currency_id: "BRL", buying_mode: "buy_it_now" });
      await waitFor(cdp, `${puts}.length && ${puts}.pop().corpo.dados.listing_type_id === "gold_special"`, "padrão não salvo");
      await waitFor(cdp, `/^[0-9]+$/.test(${texto('.cam-ed-nav a[data-secao="produto"] .cam-nav-badge')})`, "pendências do novo rascunho não carregaram");
      assert.match(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="produto"] .cam-nav-badge')), /^\d+$/);
    });

    await check("Z2 — categoria buscada carrega ficha e garantia e entra no rascunho", async () => {
      await digitar(cdp, "#cam-category-q", "fone");
      await clicar(cdp, "#cam-category-search");
      await waitFor(cdp, q(".cam-cat-item"), "sem resultados");
      await clicar(cdp, ".cam-cat-item");
      await waitFor(cdp, `${q("#cam-attr-MODEL")} && ${q("#cam-st-WARRANTY_TYPE")}`, "ficha não carregou");
      await waitFor(cdp, `${puts}.pop().corpo.dados.category_id === "MLB2"`, "categoria não salva");
      const d = await cdp.evaluate(`${puts}.pop().corpo.dados`);
      assert.strictEqual(d.category_name, "Fones");
      assert.strictEqual(await cdp.evaluate(`F.chamadas.filter(c => c.metodo === "PUT").some(c => c.corpo.dados.clienteSlug)`), false);
    });

    await check("K1 — conflito de versão: avisa, para de salvar e trava Publicar/Validar", async () => {
      await cdp.evaluate("F.conflito = true");
      await digitar(cdp, "#cam-title", "Outro título");
      await waitFor(cdp, visivel("#cam-conflict"), "aviso de conflito ausente");
      assert.match(await cdp.evaluate(texto("#cam-save-state")), /outra aba/);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-validate")}.disabled`), true);
      const n = await cdp.evaluate(`${puts}.length`);
      await digitar(cdp, "#cam-title", "Mais um");
      await sleep(1600);
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), n, "continuou salvando em conflito");
      await cdp.evaluate("F.conflito = false");
      await clicar(cdp, "#cam-conflict-reload");
      await waitFor(cdp, `${q("#cam-conflict")}.hidden && !${q("#cam-validate")}.disabled`, "não recarregou");
    });

    await check("R1 — F5 com ?cliente&rascunho reabre o rascunho, com o último erro do ML", async () => {
      await abrir(cdp, porta, "?cliente=loja&rascunho=1");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-BRAND")}`, "não reabriu");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-title")}.value`), "Garrafa térmica");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-attr-BRAND")}.value`), "Stanley");
      assert.match(await cdp.evaluate(texto("#cam-errors")), /Na última tentativa o Mercado Livre recusou: Atributo inválido/);
    });

    await check("X1 — voltar e descartar um rascunho da lista (com confirmação)", async () => {
      await clicar(cdp, "#cam-ed-back");
      await waitFor(cdp, `!${q("#cam-inicio")}.hidden && ${q(".cam-rasc-descartar")}`);
      assert.doesNotMatch(await cdp.evaluate("location.search"), /rascunho=/);
      await cdp.evaluate(`VF.confirm = function () { return Promise.resolve(true); }`);
      await cdp.evaluate(`document.querySelector('.cam-rasc-descartar[data-id="1"]').click()`);
      await waitFor(cdp, `F.chamadas.some(c => c.metodo === "DELETE")`, "não descartou");
      await waitFor(cdp, `!document.querySelector('.cam-rasc-descartar[data-id="1"]')`, "continuou na lista");
    });

    await check("M1 — conta no modelo novo do ML: nome do produto, sem variações, family_name salvo", async () => {
      await cdp.evaluate(`sessionStorage.setItem("up", "1")`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`);
      assert.match(await cdp.evaluate(texto("#cam-ml-status")), /modelo novo/);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`);
      assert.strictEqual(await cdp.evaluate(texto("#cam-title-label")), "Nome do produto");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-var-add")}.hidden`), true);
      await digitar(cdp, "#cam-title", "Fone JBL Tune 520BT");
      await waitFor(cdp, `${puts}.length && ${puts}.pop().corpo.dados.family_name === "Fone JBL Tune 520BT"`, "family_name não salvo");
      await waitFor(cdp, `/bloqueiam/.test(${texto("#cam-pend-resumo")})`);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-publish")}.disabled`), true, "Publicar liberado com bloqueio");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-validate")}.disabled`), false, "Validar travado");
      await cdp.evaluate(`sessionStorage.removeItem("up"); F.up = false`);
    });

    await check("V2 — modelo novo: variações por cor viram uma família, com margem, frete, imposto da Base e promoção", async () => {
      await cdp.evaluate(`sessionStorage.setItem("up", "1")`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-clone-go")}.disabled`);
      await digitar(cdp, "#cam-clone-ref", "MLB1234567");
      await cdp.evaluate(`${q("#cam-clone-form")}.requestSubmit()`);
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${visivel("#cam-var-add")} && ${q("#cam-lt-gold_pro")} && document.querySelector(".cam-attr, #cam-attrs input")`, "editor/variações não abriram");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll('input[name="cam-listing-type"]').length`), 2, "só Clássico e Premium");
      // Imposto e outros custos vêm da Base.
      await waitFor(cdp, `${q("#cam-imposto")}.value === "8.5"`, "imposto padrão não veio");
      assert.match(await cdp.evaluate(texto("#cam-imposto-hint")), /Base Loja/);
      await digitar(cdp, "#cam-qty", "5");
      await digitar(cdp, "#cam-custo", "80");
      await digitar(cdp, "#cam-attr-MODEL", "Tune 520BT");
      // Duas variações: Preto (preço do anúncio) e Azul (219,90).
      await clicar(cdp, "#cam-var-add");
      await clicar(cdp, "#cam-var-add");
      await waitFor(cdp, `document.querySelectorAll(".cam-var-card").length === 2`);
      assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-eixo-input[value="COLOR"]').checked`), true, "Cor não veio marcada");
      await digitar(cdp, '.cam-var-attr[data-idx="0"]', "preto");
      await digitar(cdp, '.cam-var-attr[data-idx="1"]', "Azul");
      await digitar(cdp, "#cam-var-price-1", "219.9");
      await waitFor(cdp, `(function(){ var p = ${puts}.pop(); var v = p && p.corpo.dados.variations; return v && v.length === 2 && v[1].price === 219.9; })()`, "variações não salvas");
      const vars = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
      assert.deepStrictEqual(vars[0].attribute_combinations, [{ id: "COLOR", name: "Cor", value_name: "Preto", value_id: "52049" }], "valor da lista do ML com id");
      assert.ok(vars[0].id && vars[1].id && vars[0].id !== vars[1].id, "cada variação tem id estável");
      assert.strictEqual(await cdp.evaluate(`${puts}.pop().corpo.dados.imposto_pct`), 8.5);
      // Margem: composição do preço principal e linha da variação com outro preço.
      await waitFor(cdp, `/Margem no preço de venda/.test(${texto("#cam-margem")}) && /Variação 2/.test(${texto("#cam-margem")})`, "margem não apareceu");
      assert.match(await cdp.evaluate(texto("#cam-margem")), /Comissão do ML \(14,0%\)/);
      assert.match(await cdp.evaluate(texto("#cam-pv-margem")), /^Margem \d/);
      // Frete grátis entra no corpo da margem e no rascunho.
      await clicar(cdp, "#cam-frete-gratis");
      await waitFor(cdp, `${puts}.length && ${puts}.pop().corpo.dados.frete === "gratis"`, "frete não salvo");
      await waitFor(cdp, `F.chamadas.filter(c => /criacao\\/margem/.test(c.url)).pop().corpo.frete === "gratis"`, "margem sem o frete");
      // Promoção depois de publicar.
      await clicar(cdp, "#cam-promo-enabled");
      await waitFor(cdp, `${q("#cam-promo-id")}.options.length === 2`, "promoções não carregaram");
      await cdp.evaluate(`(function(){ var s = ${q("#cam-promo-id")}; s.value = "P1"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await digitar(cdp, "#cam-promo-preco", "179.9");
      await waitFor(cdp, `(function(){ var p = ${puts}.pop(); return p && p.corpo.dados.promocao && p.corpo.dados.promocao.id === "P1" && p.corpo.dados.promocao.preco === 179.9; })()`, "promoção não salva");
      await waitFor(cdp, `/Margem na promoção/.test(${texto("#cam-promo-margem")})`, "margem da promoção não apareceu");
      // Publicar: dois MLBs na família, promoção com um aguardando e "tentar de novo".
      await cdp.evaluate("F.chamadas.length = 0");
      await waitFor(cdp, `!${q("#cam-publish")}.disabled`, "Publicar travado");
      await clicar(cdp, "#cam-publish");
      await waitFor(cdp, visivel("#cam-success-itens"), "lista de anúncios da família não apareceu");
      assert.match(await cdp.evaluate(texto("#cam-success-itens")), /2 anúncios na mesma família.*MLB777 · Preto.*MLB778 · Azul/);
      assert.match(await cdp.evaluate(texto("#cam-success-pos")), /Custo salvo na base de custos \(Base Loja\)/);
      assert.match(await cdp.evaluate(texto("#cam-success-pos")), /aguardando o ML/);
      await clicar(cdp, "#cam-promo-retry");
      await waitFor(cdp, `!/aguardando/.test(${texto("#cam-success-pos")}) && !${q("#cam-promo-retry")}`, "tentar de novo não atualizou");
      await foto(cdp, "upagem-familia-publicada");
      await cdp.evaluate(`sessionStorage.removeItem("up"); F.up = false`);
    });

    await check("B1 — conta de marca: escolher a loja oficial (uma só já vem marcada) e ela entra no rascunho", async () => {
      await cdp.evaluate(`sessionStorage.setItem("lojas", JSON.stringify([{ id: 3555, nome: "Flamengo" }, { id: 447884, nome: "Rikam" }]))`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`);
      assert.strictEqual(await cdp.evaluate(visivel("#cam-loja")), true, "seletor de loja escondido");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-loja")}.options.length`), 3);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-loja")}.value`), "", "com duas lojas não escolhe sozinho");
      await cdp.evaluate(`(function(){ var s = ${q("#cam-loja")}; s.value = "447884"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await waitFor(cdp, `${puts}.length && ${puts}.pop().corpo.dados.official_store_id === 447884`, "loja não salva");
      await cdp.evaluate(`sessionStorage.setItem("lojas", JSON.stringify([{ id: 447884, nome: "Rikam" }]))`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-loja")}.value`), "447884", "loja única não veio marcada");
      await cdp.evaluate(`sessionStorage.removeItem("lojas")`);
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`);
      assert.strictEqual(await cdp.evaluate(visivel("#cam-loja")), false, "seletor aparece em conta comum");
    });

    await check("G1 — garantia: só tipo e tempo; Sem garantia esconde o tempo; 6 meses salva só WARRANTY_TYPE/WARRANTY_TIME", async () => {
      await novoDoZero(cdp, porta);
      await escolherCategoriaFones(cdp);
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll("#cam-sale-terms .vf-field").length`), 2, "não há só 2 campos de garantia");
      const txt = await cdp.evaluate(texto("#cam-sale-terms"));
      assert.doesNotMatch(txt, /Preço do desconto|Com desconto por volume/i);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-st-WARRANTY_TIME")}.type`), "number", "tempo não é número");
      assert.strictEqual(await cdp.evaluate(`!!${q(".cam-st-tempo-unid")}`), true, "faltou a unidade do tempo");
      await cdp.evaluate(`(function(){
        var s = ${q("#cam-st-WARRANTY_TYPE")};
        var o = Array.prototype.slice.call(s.options).find(function (o) { return /sem garantia/i.test(o.textContent); });
        if (!o) throw new Error("opção Sem garantia ausente");
        s.value = o.value;
        s.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      assert.strictEqual(await cdp.evaluate(visivel("#cam-st-WARRANTY_TIME")), false, "tempo visível com Sem garantia");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-st-WARRANTY_TIME")}.value`), "", "tempo não foi limpo");
      await cdp.evaluate(`(function(){ var s = ${q("#cam-st-WARRANTY_TYPE")}; s.value = "2230280"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      assert.strictEqual(await cdp.evaluate(visivel("#cam-st-WARRANTY_TIME")), true, "tempo continua escondido");
      await digitar(cdp, "#cam-st-WARRANTY_TIME", "6");
      await mudar(cdp, ".cam-st-tempo-unid", "meses");
      await waitFor(cdp, `(function(){ var p = ${puts}.pop(); var st = p && p.corpo.dados.sale_terms; return st && st.length === 2 && st.some(function (t) { return t.id === "WARRANTY_TIME" && t.value_name === "6 meses"; }); })()`, "garantia não salva");
      const st = await cdp.evaluate(`${puts}.pop().corpo.dados.sale_terms`);
      assert.deepStrictEqual(st.map((t) => t.id).sort(), ["WARRANTY_TIME", "WARRANTY_TYPE"]);
      assert.deepStrictEqual(st.find((t) => t.id === "WARRANTY_TIME"), { id: "WARRANTY_TIME", value_name: "6 meses" });
      assert.deepStrictEqual(st.find((t) => t.id === "WARRANTY_TYPE"), { id: "WARRANTY_TYPE", value_id: "2230280", value_name: "Garantia do vendedor" });
    });

    await check("N1 — nome da variação: Azul + Azul petróleo salva value_id/value_base_name, card mostra o nome e reabrir restaura", async () => {
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-clone-go")}.disabled`, "cliente não carregou");
      await cdp.evaluate(`sessionStorage.setItem("fdb", "1"); sessionStorage.removeItem("fdb-dados");`);
      await digitar(cdp, "#cam-clone-ref", "MLB1234567");
      await cdp.evaluate(`${q("#cam-clone-form")}.requestSubmit()`);
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${visivel("#cam-var-add")} && ${q("#cam-attr-MODEL")}`, "clonado não abriu");
      await clicar(cdp, "#cam-var-add");
      await waitFor(cdp, `document.querySelectorAll(".cam-var-card").length === 1 && ${q('.cam-var-attr[data-idx="0"][data-attr="COLOR"]')}`, "variação não apareceu");
      await digitar(cdp, '.cam-var-attr[data-idx="0"][data-attr="COLOR"]', "Azul");
      await digitar(cdp, '.cam-var-nome[data-idx="0"][data-attr="COLOR"]', "Azul petróleo");
      await waitFor(cdp, `(function(){ var p = ${puts}.pop(); var v = p && p.corpo.dados.variations; var c = v && v[0] && v[0].attribute_combinations && v[0].attribute_combinations[0]; return c && c.value_name === "Azul petróleo"; })()`, "variação com nome não salva");
      const c = await cdp.evaluate(`${puts}.pop().corpo.dados.variations[0].attribute_combinations[0]`);
      assert.deepStrictEqual(c, { id: "COLOR", name: "Cor", value_id: "52028", value_name: "Azul petróleo", value_base_name: "Azul" });
      assert.match(await cdp.evaluate(texto('.cam-var-card[data-idx="0"] .cam-var-resumo')), /Azul petróleo/);
      const id = await cdp.evaluate(`new URLSearchParams(location.search).get("rascunho")`);
      await abrir(cdp, porta, "?cliente=loja&rascunho=" + id);
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('.cam-var-attr[data-idx="0"][data-attr="COLOR"]')}`, "não reabriu a variação");
      assert.strictEqual(await cdp.evaluate(`${q('.cam-var-attr[data-idx="0"][data-attr="COLOR"]')}.value`), "Azul", "campo Valor na reabertura");
      assert.strictEqual(await cdp.evaluate(`${q('.cam-var-nome[data-idx="0"][data-attr="COLOR"]')}.value`), "Azul petróleo", "campo Nome na reabertura");
      assert.match(await cdp.evaluate(texto('.cam-var-card[data-idx="0"] .cam-var-resumo')), /Azul petróleo/);
      await cdp.evaluate(`sessionStorage.removeItem("fdb"); sessionStorage.removeItem("fdb-dados");`);
    });

    await check("O1 — cards Clássico/Premium com comissão e frete (valores, selo, bloqueio do comprador e troca de tipo)", async () => {
      await novoDoZero(cdp, porta);
      await waitFor(cdp, `${q("#cam-lt-gold_special")} && ${q('[data-lt-valor="gold_special"]')} && ${q('[data-frete="gratis"]')}`, "cards não carregaram");
      assert.strictEqual(await cdp.evaluate(texto('[data-lt-valor="gold_special"]')), "Escolha a categoria");
      await escolherCategoriaFones(cdp);
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.url.indexOf("/criacao/opcoes-venda") >= 0 && c.corpo && c.corpo.category_id === "MLB2"; })`, "opções de venda não pedidas ao escolher a categoria");
      await waitFor(cdp, `${texto('[data-lt-valor="gold_special"]')} === "Comissão 12%" && ${texto('[data-lt-valor="gold_pro"]')} === "Comissão 17%"`, "comissão sem preço não apareceu");
      await digitar(cdp, "#cam-embalagem-comprimento", "20");
      await digitar(cdp, "#cam-embalagem-largura", "15");
      await digitar(cdp, "#cam-embalagem-altura", "10");
      await digitar(cdp, "#cam-embalagem-peso", "0.3");
      await digitar(cdp, "#cam-price", "60");
      await waitFor(cdp, `F.chamadas.some(function (c) {
        if (c.url.indexOf("/criacao/opcoes-venda") < 0 || !c.corpo) return false;
        var attrs = c.corpo.attributes || [];
        return c.corpo.preco === 60 && c.corpo.category_id === "MLB2" && c.corpo.listing_type_id === "gold_special" &&
          ["SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WEIGHT"].every(function (id) {
            return attrs.some(function (a) { return a && a.id === id && a.value_struct && a.value_name; });
          });
      })`, "opções de venda não pedidas com medidas e preço 60");
      await waitFor(cdp, `(${texto('.cam-frete-valor[data-frete="gratis"]')}).indexOf("Você paga R$ 40,90 R$ 20,45 por envio") >= 0`, "frete grátis com valores não apareceu");
      await waitFor(cdp, `(${texto("#cam-frete-selo")}).indexOf("O Mercado Livre cobre 50% do frete") >= 0`, "selo do desconto não apareceu");
      assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-frete-valor[data-frete="gratis"] s').getAttribute("title")`), "Sem o desconto do Mercado Livre");
      assert.strictEqual(await cdp.evaluate(texto('.cam-frete-valor[data-frete="gratis"] s')), "R$ 40,90");
      assert.strictEqual(await cdp.evaluate(texto('.cam-frete-valor[data-frete="gratis"] strong')), "R$ 20,45");
      assert.strictEqual(await cdp.evaluate(texto('.cam-frete-valor[data-frete="comprador"]')), "Você paga R$ 5,50 por envio");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector('.cam-frete-valor[data-frete="comprador"] s')`), false, "comprador não tem valor riscado");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-frete-comprador")}.disabled`), false, "comprador desabilitado com 60");
      await waitFor(cdp, `(${texto('[data-lt-valor="gold_special"]')}).indexOf("Comissão 12% · R$ 7,20") >= 0`, "comissão do Clássico no preço 60 não apareceu");
      assert.match(await cdp.evaluate(texto('[data-lt-valor="gold_pro"]')), /^Comissão 17% · R\$ 10,20$/);
      // Debounce: duas mudanças de preço rápidas viram uma chamada só.
      const n0 = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.url.indexOf("/criacao/opcoes-venda") >= 0; }).length`);
      await digitar(cdp, "#cam-price", "41");
      await digitar(cdp, "#cam-price", "42");
      await waitFor(cdp, `(function () { var l = F.chamadas.filter(function (c) { return c.url.indexOf("/criacao/opcoes-venda") >= 0; }); return l.length > ${n0} && l[l.length - 1].corpo.preco === 42; })()`, "opções não recalculadas no novo preço");
      await sleep(200);
      assert.strictEqual(await cdp.evaluate(`F.chamadas.filter(function (c) { return c.url.indexOf("/criacao/opcoes-venda") >= 0 && c.corpo.preco === 41; }).length`), 0, "debounce não juntou as mudanças de preço");
      await waitFor(cdp, `(${texto('[data-lt-valor="gold_special"]')}).indexOf("Comissão 12% · R$ 5,04") >= 0`, "comissão não atualizou com o preço 42");
      // Preço 95: comprador bloqueado com texto e grátis marcado.
      await digitar(cdp, "#cam-price", "95");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.url.indexOf("/criacao/opcoes-venda") >= 0 && c.corpo && c.corpo.preco === 95 && c.corpo.listing_type_id === "gold_special"; })`, "opções de venda não pedidas para o preço 95");
      await waitFor(cdp, `(${texto('.cam-frete-bloqueio[data-frete-bloqueio="comprador"]')}).indexOf("O Mercado Livre exige frete grátis neste anúncio (a partir de R$ 79 é obrigatório).") >= 0`, "texto do bloqueio do comprador não apareceu");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-frete-comprador")}.disabled`), true, "comprador não ficou desabilitado com 95");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-frete-comprador")}.closest(".cam-tipo-card").classList.contains("is-disabled")`), true, "card do comprador sem is-disabled");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-frete-gratis")}.checked`), true, "não marcou grátis ao bloquear o comprador");
      await waitFor(cdp, `(${texto('.cam-frete-valor[data-frete="gratis"]')}).indexOf("Você paga R$ 40,90 R$ 20,45 por envio") >= 0`, "frete grátis sumiu com 95");
      assert.strictEqual(await cdp.evaluate(visivel("#cam-frete-selo")), true, "selo sumiu com 95");
      await waitFor(cdp, `(${texto('[data-lt-valor="gold_special"]')}).indexOf("Comissão 12% · R$ 11,40") >= 0`, "comissão do Clássico no preço 95 não apareceu");
      assert.match(await cdp.evaluate(texto('[data-lt-valor="gold_pro"]')), /^Comissão 17% · R\$ 16,15$/);
      // Trocar para Premium recalcula com listing_type_id gold_pro.
      await clicar(cdp, "#cam-lt-gold_pro");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.url.indexOf("/criacao/opcoes-venda") >= 0 && c.corpo && c.corpo.preco === 95 && c.corpo.listing_type_id === "gold_pro"; })`, "trocar o tipo não pediu opções com listing_type_id gold_pro");
    });

    await check("E2 — medidas da embalagem no bloco Frete (fora da Ficha técnica), salvas e preservadas ao reabrir", async () => {
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`, "conta não carregou");
      await cdp.evaluate(`sessionStorage.setItem("fdb", "1"); sessionStorage.removeItem("fdb-dados");`);
      await clicar(cdp, "#cam-zero-go");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden`, "editor não abriu");
      await escolherCategoriaFones(cdp);
      await waitFor(cdp, `!${q("#cam-embalagem-box")}.hidden && ${q("#cam-embalagem-comprimento")}`, "bloco de embalagem não apareceu");
      const noLugar = await cdp.evaluate(`(function () {
        var box = document.querySelector("#cam-embalagem-box");
        var fs = document.querySelector("#cam-frete").closest("fieldset");
        var mapa = {
          "cam-embalagem-comprimento": "SELLER_PACKAGE_LENGTH",
          "cam-embalagem-largura": "SELLER_PACKAGE_WIDTH",
          "cam-embalagem-altura": "SELLER_PACKAGE_HEIGHT",
          "cam-embalagem-peso": "SELLER_PACKAGE_WEIGHT",
        };
        return box.closest("fieldset") === fs &&
          Object.keys(mapa).every(function (id) {
            var c = document.getElementById(id);
            return c && box.contains(c) && c.type === "number" && c.getAttribute("data-pkg") === mapa[id];
          }) &&
          !document.querySelector("#cam-attrs [id^='cam-attr-SELLER_PACKAGE'], #cam-attrs [data-attr-id^='SELLER_PACKAGE']");
      })()`);
      assert.strictEqual(noLugar, true, "medidas fora do fieldset Frete ou dentro da Ficha técnica");
      assert.strictEqual(await cdp.evaluate(texto("#cam-embalagem-aviso")), "Informe as medidas da embalagem para o Mercado Livre cobrar o frete certo.");
      await digitar(cdp, "#cam-embalagem-comprimento", "20");
      await digitar(cdp, "#cam-embalagem-largura", "15");
      await digitar(cdp, "#cam-embalagem-altura", "10");
      await digitar(cdp, "#cam-embalagem-peso", "0.3");
      assert.strictEqual(await cdp.evaluate(texto("#cam-embalagem-aviso")), "Custo calculado para um pacote de 20x15x10 cm e até 0,3 kg. Medida errada é frete errado em cada venda.");
      const pkgEsperado = [
        { id: "SELLER_PACKAGE_HEIGHT", value_name: "10 cm", value_struct: { number: 10, unit: "cm" } },
        { id: "SELLER_PACKAGE_LENGTH", value_name: "20 cm", value_struct: { number: 20, unit: "cm" } },
        { id: "SELLER_PACKAGE_WEIGHT", value_name: "300 g", value_struct: { number: 300, unit: "g" } },
        { id: "SELLER_PACKAGE_WIDTH", value_name: "15 cm", value_struct: { number: 15, unit: "cm" } },
      ];
      const soPkg = (attrs) => attrs
        .filter((x) => /^SELLER_PACKAGE_/.test(x.id))
        .map((x) => ({ id: x.id, value_name: x.value_name, value_struct: x.value_struct }))
        .sort((a, b) => a.id.localeCompare(b.id));
      await waitFor(cdp, `(function () {
        var p = ${puts}.pop();
        var a = p && p.corpo.dados.attributes || [];
        return ["SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WEIGHT"].every(function (id) {
          return a.some(function (x) { return x.id === id && x.value_struct && x.value_struct.number != null && x.value_struct.unit; });
        });
      })()`, "medidas não salvas no PUT");
      const dadosPut = await cdp.evaluate(`${puts}.pop().corpo.dados`);
      assert.deepStrictEqual(soPkg(dadosPut.attributes), pkgEsperado);
      ["SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WEIGHT"].forEach((id) => {
        assert.ok((dadosPut.requiredAttributeIds || []).indexOf(id) >= 0, `requiredAttributeIds sem ${id}`);
      });
      const id = await cdp.evaluate(`new URLSearchParams(location.search).get("rascunho")`);
      await abrir(cdp, porta, "?cliente=loja&rascunho=" + id);
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && !${q("#cam-embalagem-box")}.hidden && ${q("#cam-embalagem-comprimento")} && ${q("#cam-embalagem-comprimento")}.value === "20"`, "não reabriu com a embalagem preenchida");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-largura")}.value`), "15");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-altura")}.value`), "10");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-peso")}.value`), "0.3", "peso deve reabrir em kg");
      assert.strictEqual(await cdp.evaluate(texto("#cam-embalagem-aviso")), "Custo calculado para um pacote de 20x15x10 cm e até 0,3 kg. Medida errada é frete errado em cada venda.");
      await digitar(cdp, "#cam-attr-MODEL", "Garrafa 1L");
      await waitFor(cdp, `(function () {
        var p = ${puts}.pop();
        var d = p && p.corpo.dados;
        var a = d && d.attributes || [];
        return a.some(function (x) { return x.id === "MODEL" && x.value_name === "Garrafa 1L"; }) &&
          ["SELLER_PACKAGE_LENGTH", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WEIGHT"].every(function (id) {
            return a.some(function (x) { return x.id === id && x.value_struct && x.value_struct.number != null; });
          });
      })()`, "PR #488: medidas sumiram no PUT seguinte");
      const dados2 = await cdp.evaluate(`${puts}.pop().corpo.dados`);
      assert.deepStrictEqual(soPkg(dados2.attributes), pkgEsperado);
      await cdp.evaluate(`sessionStorage.removeItem("fdb"); sessionStorage.removeItem("fdb-dados");`);
    });

    await check("E3 — reabrir medidas legadas por value_name (mm/m/kg) converte para cm e kg no bloco", async () => {
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled`, "conta não carregou");
      await cdp.evaluate(`(function () {
        F.db[9] = { id: 9, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null, titulo: "Caixa", status: "rascunho", versao: 1, atualizadoEm: new Date().toISOString(),
          dados: { title: "Caixa", category_id: "MLB2", category_name: "Fones", condition: "new", listing_type_id: "gold_special", price: 60,
            attributes: [
              { id: "SELLER_PACKAGE_LENGTH", value_name: "200 mm" },
              { id: "SELLER_PACKAGE_WIDTH", value_name: "0,15 m" },
              { id: "SELLER_PACKAGE_HEIGHT", value_name: "10 cm" },
              { id: "SELLER_PACKAGE_WEIGHT", value_name: "1 kg" },
            ] } };
        sessionStorage.setItem("fdb", "1");
        sessionStorage.setItem("fdb-dados", JSON.stringify(F.db));
      })()`);
      await abrir(cdp, porta, "?cliente=loja&rascunho=9");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && !${q("#cam-embalagem-box")}.hidden && ${q("#cam-embalagem-comprimento")}`, "rascunho legado não abriu com a embalagem");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-comprimento")}.value`), "20", "200 mm deveria virar 20 cm");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-largura")}.value`), "15", "0,15 m deveria virar 15 cm");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-altura")}.value`), "10");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-peso")}.value`), "1", "1 kg deveria aparecer como 1 kg");
      assert.strictEqual(await cdp.evaluate(texto("#cam-embalagem-aviso")), "Custo calculado para um pacote de 20x15x10 cm e até 1 kg. Medida errada é frete errado em cada venda.");
      await cdp.evaluate(`sessionStorage.removeItem("fdb"); sessionStorage.removeItem("fdb-dados");`);
    });

    await check("F1 — fotos por upload: drop na zona principal, prévia da capa, zona compacta na variação e legado {source}", async () => {
      await novoDoZero(cdp, porta);
      await escolherCategoriaFones(cdp);
      await clicar(cdp, "#cam-var-add");
      await waitFor(cdp, `document.querySelectorAll(".cam-var-card").length === 1 && ${q('.cam-var-card[data-idx="0"] .cam-var-fotos-box .cam-drop-zone')}`, "zona compacta da variação ausente");
      await cdp.evaluate(`F.atrasoFotos = 600`);
      await soltarArquivo(cdp, "#cam-images .cam-drop-zone", "foto1.png");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "POST" && c.url.indexOf("/fotos?") >= 0; })`, "upload não chamado");
      // Durante o envio, validar/publicar avisam e não seguem.
      await clicar(cdp, "#cam-validate");
      await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title, .vf-toast")).some(function (t) { return /Aguarde o envio das fotos terminar/.test(t.textContent || ""); })`, "aviso de upload em andamento não apareceu");
      assert.strictEqual(await cdp.evaluate(`F.chamadas.some(function (c) { return /\\/validar$/.test(c.url); })`), false, "validou durante o upload");
      const up = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && c.url.indexOf("/fotos?") >= 0; })[0]`);
      assert.match(up.url, /clienteSlug=loja/, "clienteSlug fora da query do upload");
      assert.match(up.url, /clienteContaId=7/, "clienteContaId fora da query do upload");
      assert.strictEqual(up.corpo && up.corpo.__multipart, true);
      assert.strictEqual(up.corpo.file, "foto1.png");
      assert.ok(!up.cabecalhos || !Object.keys(up.cabecalhos).some((k) => /content-type/i.test(k)), "Content-Type definido no upload");
      await waitFor(cdp, `(function () {
        var p = ${puts}.pop();
        var pics = p && p.corpo.dados.pictures;
        return pics && pics.length === 1 && /^PIC[0-9]+$/.test(pics[0].id || "") && /^data:image\\/png/.test(pics[0].url || "");
      })()`, "foto não salva no rascunho");
      await cdp.evaluate(`F.atrasoFotos = 0`);
      const pics = await cdp.evaluate(`${puts}.pop().corpo.dados.pictures`);
      assert.strictEqual(await cdp.evaluate(`${q("#cam-pv-img img")}.getAttribute("src")`), pics[0].url, "prévia não mostra a capa");
      // Variação: zona compacta envia e salva em variations[i].pictures.
      await soltarArquivo(cdp, '.cam-var-card[data-idx="0"] .cam-var-fotos-box .cam-drop-zone', "var1.png");
      await waitFor(cdp, `F.chamadas.filter(function (c) { return c.metodo === "POST" && c.url.indexOf("/fotos?") >= 0; }).length === 2`, "upload da variação não chamado");
      await waitFor(cdp, `(function () {
        var p = ${puts}.pop();
        var v = p && p.corpo.dados.variations;
        return v && v[0] && v[0].pictures && v[0].pictures.length === 1 && /^PIC[0-9]+$/.test(v[0].pictures[0].id || "") && /^data:image\\/png/.test(v[0].pictures[0].url || "");
      })()`, "foto da variação não salva");
      const vp = await cdp.evaluate(`${puts}.pop().corpo.dados.variations[0].pictures[0]`);
      assert.match(vp.id, /^PIC\d+$/);
      // Rascunho antigo com {source} continua aparecendo.
      await abrir(cdp, porta, "?cliente=loja&rascunho=1");
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-BRAND")}`, "rascunho antigo não abriu");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-pv-img img")}.getAttribute("src")`), "https://img.test/g.jpg", "capa antiga não apareceu");
      assert.ok(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll("#cam-images img")).some(function (i) { return i.getAttribute("src") === "https://img.test/g.jpg"; })`), "foto legada não apareceu na lista");
    });

    await check("FR — componente real de fotos (se já expuser isBusy)", async () => {
      const realSrc = fs.readFileSync(path.join(PORTAL_DIR, "components", "ProductImagesForm.js"), "utf8");
      if (!/\bisBusy\b/.test(realSrc)) {
        console.log("aviso - FR pulado: ProductImagesForm real ainda não expõe isBusy (frente de fotos em andamento)");
        return;
      }
      usarRealImagens = true;
      try {
        await novoDoZero(cdp, porta);
        await waitFor(cdp, `(${q("#cam-images")}.children.length > 0)`, "componente real não montou");
        await escolherCategoriaFones(cdp);
        await clicar(cdp, "#cam-var-add");
        await waitFor(cdp, `(${q('.cam-var-card[data-idx="0"] .cam-var-fotos-box')}.children.length > 0)`, "componente real não montou na variação");
      } finally {
        usarRealImagens = false;
      }
    });

    await check("PS1 — lista inicial mostra 'Seller respondeu' só no rascunho com pedido respondido", async () => {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await abrir(cdp, porta, "?cliente=loja");
      await waitFor(cdp, `!${q("#cam-zero-go")}.disabled && ${q('.cam-rasc-abrir[data-id="2"]')}`, "lista inicial não carregou");
      const r1 = await cdp.evaluate(`document.querySelector('.cam-rasc-abrir[data-id="1"]').closest("tr").textContent`);
      const r2 = await cdp.evaluate(`document.querySelector('.cam-rasc-abrir[data-id="2"]').closest("tr").textContent`);
      assert.match(r1, /Seller respondeu/, "rascunho com pedido respondido sem o indicador");
      assert.doesNotMatch(r2, /Seller respondeu/, "rascunho sem pedido respondido ganhou o indicador");
      const listas = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "GET" && /\\/criacao\\/pedidos-seller\\?/.test(c.url); }).length`);
      assert.strictEqual(listas, 1, "deveria carregar a lista de pedidos uma vez");
      const detalhes = await cdp.evaluate(`F.chamadas.filter(function (c) { return /\\/criacao\\/pedidos-seller\\/\\d+/.test(c.url); }).length`);
      assert.strictEqual(detalhes, 0, "não deveria pedir detalhe de pedido na lista");
    });

    await check("PS2 — Pedir ao seller só com pendência do seller; clique salva, cria o pedido, mostra link e copia a mensagem", async () => {
      await clicar(cdp, '.cam-rasc-abrir[data-id="2"]');
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && /Tudo certo/.test(${texto("#cam-pend-resumo")})`, "rascunho sem pendência do seller não abriu");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector("#cam-pend-pedido, .cam-pedido-pedir")`), false, "bloco do pedido apareceu sem pendência do seller");
      await clicar(cdp, "#cam-ed-back");
      await waitFor(cdp, `!${q("#cam-inicio")}.hidden`);
      await cdp.evaluate(`(function(){
        F.db[101] = { id: 101, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null, titulo: "Produto pedir seller", status: "rascunho", versao: 1, atualizadoEm: new Date().toISOString(),
          dados: { title: "Produto pedir seller", category_id: "MLB1", category_name: "Garrafas", condition: "new", listing_type_id: "gold_special", price: 50, available_quantity: 0,
            pictures: [{ source: "https://img.test/101.jpg" }], attributes: [{ id: "BRAND", value_name: "Marca" }, { id: "MODEL", value_name: "M" }] } };
      })()`);
      await cdp.evaluate(`document.querySelector("#cam-cliente").dispatchEvent(new Event("change"))`);
      await waitFor(cdp, q('.cam-rasc-abrir[data-id="101"]'), "rascunho 101 não apareceu na lista");
      await clicar(cdp, '.cam-rasc-abrir[data-id="101"]');
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q(".cam-pedido-pedir")}`, "bloco 'Pedir ao seller' não apareceu");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "PUT" && /rascunhos\\/101$/.test(c.url); })`, "padrões do rascunho novo não salvaram");
      await sleep(100);
      const txt = await cdp.evaluate(texto("#cam-pend-list"));
      assert.match(txt, /Só o seller sabe 2.*Pedir ao seller/, "bloco do pedido fora do grupo do seller");
      await cdp.evaluate(`navigator.clipboard.writeText = function (t) { window.__copiado = t; return Promise.resolve(); }; window.__copiado = null;`);
      await digitar(cdp, "#cam-description", "Descrição antes de pedir");
      await cdp.evaluate(`F.ignorarRascunho = true`);
      const idxAntes = await cdp.evaluate(`F.chamadas.length`);
      await clicar(cdp, ".cam-pedido-pedir");
      await waitFor(cdp, `/Rascunho não encontrado\\./.test(${texto("#cam-pend-pedido")})`, "motivo de ignorado não apareceu");
      const segmento = await cdp.evaluate(`F.chamadas.slice(${idxAntes}).filter(function (c) { return (c.metodo === "PUT" && /rascunhos\\/101$/.test(c.url)) || (c.metodo === "POST" && /\\/criacao\\/pedidos-seller$/.test(c.url)); }).map(function (c) { return c.metodo; })`);
      assert.ok(segmento.indexOf("PUT") >= 0, "não salvou antes de pedir ao seller: " + JSON.stringify(segmento));
      assert.ok(segmento.indexOf("POST") > segmento.indexOf("PUT"), "POST criar antes do PUT: " + JSON.stringify(segmento));
      await cdp.evaluate(`F.ignorarRascunho = false`);
      await clicar(cdp, ".cam-pedido-pedir");
      await waitFor(cdp, `${q(".cam-pedido-link")} && ${q(".cam-pedido-link")}.value.indexOf("/pedido-seller.html?token=") >= 0`, "link do pedido não apareceu");
      const posts = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && /\\/criacao\\/pedidos-seller$/.test(c.url); }).map(function (c) { return c.corpo; })`);
      assert.deepStrictEqual(posts[posts.length - 1], { clienteSlug: "loja", rascunhoIds: [101] });
      const linkVal = await cdp.evaluate(`document.querySelector(".cam-pedido-link").value`);
      const origem = await cdp.evaluate(`location.origin`);
      assert.ok(linkVal.indexOf(origem + "/pedido-seller.html?token=") === 0, "link fora do origin");
      assert.strictEqual(await cdp.evaluate(`document.querySelector(".cam-pedido-link").readOnly`), true, "input do link deveria ser somente leitura");
      const msgUrl = await cdp.evaluate(`F.chamadas.filter(function (c) { return /\\/pedidos-seller\\/\\d+\\/mensagem/.test(c.url); }).pop().url`);
      const msgQuery = new URL("http://x" + msgUrl).searchParams;
      assert.strictEqual(msgQuery.get("clienteSlug"), "loja");
      assert.strictEqual(msgQuery.get("base"), origem);
      const bloco = await cdp.evaluate(texto("#cam-pend-pedido"));
      assert.match(bloco, /Aguardando o seller · vale até 05\/01\/2027/);
      assert.strictEqual(await cdp.evaluate(`(document.querySelector(".cam-pedido-abrir") || {}).href`), linkVal, "Abrir link sem o href");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".cam-nav-badge-seller")`), false, "selo Seller respondeu com pedido aberto");
      await clicar(cdp, ".cam-pedido-copiar");
      await waitFor(cdp, `window.__copiado === F.ultimaMensagem`, "Copiar mensagem não copiou o texto");
      assert.match(await cdp.evaluate("window.__copiado"), /Olá!/);
    });

    await check("PS3 — pedido aberto: Cancelar pedido pede confirmação, cancela e volta ao botão Pedir ao seller", async () => {
      await cdp.evaluate(`window.__confirmou = null; VF.confirm = function (opts) { window.__confirmou = opts; return Promise.resolve(true); };`);
      await clicar(cdp, ".cam-pedido-cancelar");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "POST" && /\\/pedidos-seller\\/\\d+\\/cancelar$/.test(c.url); })`, "POST cancelar não chamado");
      const cancel = await cdp.evaluate(`F.chamadas.filter(function (c) { return /\\/cancelar$/.test(c.url); }).pop()`);
      assert.deepStrictEqual(cancel.corpo, { clienteSlug: "loja" });
      assert.ok(await cdp.evaluate(`!!window.__confirmou`), "não pediu confirmação antes de cancelar");
      await waitFor(cdp, `${q(".cam-pedido-pedir")} && !${q(".cam-pedido-link")}`, "não voltou ao botão Pedir ao seller");
      assert.strictEqual(await cdp.evaluate(`F.pedidos.filter(function (p) { return p.rascunhoIds.indexOf(101) >= 0; }).pop().status`), "cancelado");
    });

    await check("PS4 — pedido respondido: selo na navegação, revisar mostra de→para, aplicar envia versões e recarrega o rascunho", async () => {
      await clicar(cdp, "#cam-ed-back");
      await waitFor(cdp, `!${q("#cam-inicio")}.hidden`);
      await cdp.evaluate(`(function(){
        F.db[104] = { id: 104, clienteSlug: "loja", clienteContaId: 7, origem: "clone", origemRef: "MLB1234567", titulo: "Produto respostas seller", status: "rascunho", versao: 2, atualizadoEm: new Date().toISOString(),
          dados: { title: "Produto respostas seller", category_id: "MLB1", category_name: "Garrafas", condition: "new", listing_type_id: "gold_special", price: 50, available_quantity: 0,
            pictures: [{ source: "https://img.test/104.jpg" }],
            attributes: [{ id: "BRAND", value_name: "Marca" }, { id: "MODEL", value_name: "M" }, { id: "SELLER_PACKAGE_LENGTH", value_name: "20 cm", value_struct: { number: 20, unit: "cm" } }] } };
        F.db[106] = { id: 106, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null, titulo: "Outro produto do pedido", status: "rascunho", versao: 1, atualizadoEm: new Date().toISOString(),
          dados: { title: "Outro produto do pedido", category_id: "MLB1", category_name: "Garrafas", condition: "new", listing_type_id: "gold_special", price: 60, available_quantity: 0,
            attributes: [{ id: "BRAND", value_name: "Marca" }, { id: "MODEL", value_name: "M" }] } };
        F.pedidos.unshift({ id: 5, status: "respondido", token: "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
          caminho: "/pedido-seller.html?token=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
          clienteSlug: "loja", rascunhoIds: [104, 106],
          campos: [
            { rascunhoId: 104, id: "estoque", rotulo: "Quantas unidades você tem em estoque", tipo: "inteiro", unidade: "un", obrigatorio: true },
            { rascunhoId: 104, id: "atributo:SELLER_PACKAGE_WIDTH", rotulo: "Largura da caixa", tipo: "cm", unidade: "cm", obrigatorio: true },
            { rascunhoId: 106, id: "estoque", rotulo: "Quantas unidades você tem em estoque", tipo: "inteiro", unidade: "un", obrigatorio: true }
          ],
          respostas: { "104": { estoque: 12, "atributo:SELLER_PACKAGE_WIDTH": 15 }, "106": { estoque: 7 } },
          criadoEm: "2026-12-03T12:00:00.000Z", expiraEm: "2026-12-17T12:00:00.000Z", respondidoEm: "2026-12-04T12:00:00.000Z", aplicadoEm: null, criadoPor: 3 });
      })()`);
      await cdp.evaluate(`document.querySelector("#cam-cliente").dispatchEvent(new Event("change"))`);
      await waitFor(cdp, q('.cam-rasc-abrir[data-id="104"]'), "rascunho 104 não apareceu");
      assert.match(await cdp.evaluate(`document.querySelector('.cam-rasc-abrir[data-id="104"]').closest("tr").textContent`), /Seller respondeu/);
      await clicar(cdp, '.cam-rasc-abrir[data-id="104"]');
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('.cam-pedido-revisar[data-pedido="5"]')}`, "bloco respondido não apareceu");
      assert.match(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="preco"] .cam-nav-badge-seller')), /Seller respondeu/);
      assert.match(await cdp.evaluate(texto('.cam-ed-nav a[data-secao="preco"] .cam-nav-badge')), /^\d+$/, "selo de pendências sumiu");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".cam-nav-badge-seller").length`), 1, "selo Seller respondeu fora da seção preço");
      const versao104 = await cdp.evaluate(`F.db[104].versao`);
      const versao106 = await cdp.evaluate(`F.db[106].versao`);
      await clicar(cdp, ".cam-pedido-revisar");
      await waitFor(cdp, `!${q("#cam-pedido-modal")}.hidden && /Quantas unidades você tem em estoque/.test(${texto("#cam-pedido-revisao")})`, "diálogo de revisão não abriu com de→para");
      const revTxt = await cdp.evaluate(texto("#cam-pedido-revisao"));
      assert.match(revTxt, /Produto respostas seller/);
      assert.match(revTxt, /—\s*→\s*12 un/);
      assert.match(revTxt, /Largura da caixa/);
      assert.match(revTxt, /—\s*→\s*15 cm/);
      assert.match(revTxt, /Outro produto do pedido/);
      assert.match(revTxt, /—\s*→\s*7 un/);
      assert.strictEqual(await cdp.evaluate(`document.querySelector("#cam-pedido-modal").contains(document.activeElement)`), true, "foco não foi para o diálogo");
      await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await waitFor(cdp, `${q("#cam-pedido-modal")}.hidden`, "Esc não fechou o diálogo");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === ${q(".cam-pedido-revisar")}`), true, "foco não voltou para o botão");
      await clicar(cdp, ".cam-pedido-revisar");
      await waitFor(cdp, `!${q("#cam-pedido-modal")}.hidden && ${q(".cam-revisao-aplicar")}`, "revisão não reabriu");
      await clicar(cdp, ".cam-revisao-aplicar");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "POST" && /\\/pedidos-seller\\/5\\/aplicar$/.test(c.url); })`, "POST aplicar não chamado");
      const idxAplicar = await cdp.evaluate(`F.chamadas.findIndex(function (c) { return c.metodo === "POST" && /\\/pedidos-seller\\/5\\/aplicar$/.test(c.url); })`);
      const aplicar = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && /\\/pedidos-seller\\/5\\/aplicar$/.test(c.url); }).pop()`);
      assert.deepStrictEqual(aplicar.corpo, { clienteSlug: "loja", versoes: { "104": versao104, "106": versao106 } });
      await waitFor(cdp, `F.chamadas.slice(${idxAplicar + 1}).some(function (c) { return c.metodo === "GET" && /rascunhos\\/104(\\?|$)/.test(c.url); })`, "não recarregou o rascunho depois de aplicar");
      await waitFor(cdp, `${q("#cam-pedido-modal")}.hidden && ${q("#cam-qty")}.value === "12"`, "formulário não recarregou com o estoque aplicado");
      await waitFor(cdp, `!${q("#cam-embalagem-box")}.hidden && ${q("#cam-embalagem-largura")}.value === "15" && ${q("#cam-embalagem-comprimento")}.value === "20"`, "medidas aplicadas/preservadas não apareceram");
      await sleep(1600);
      const puts104 = await cdp.evaluate(`F.chamadas.slice(${idxAplicar + 1}).filter(function (c) { return c.metodo === "PUT" && /rascunhos\\/104$/.test(c.url); }).map(function (c) { return c.corpo; })`);
      assert.ok(puts104.every((p) => p.versao >= versao104 + 1), "autosave usou versão velha: " + JSON.stringify(puts104.map((p) => p.versao)));
      for (const p of puts104) {
        const pkg = (p.dados.attributes || []).filter((a) => /^SELLER_PACKAGE_/.test(a.id));
        assert.ok(pkg.some((a) => a.id === "SELLER_PACKAGE_WIDTH" && a.value_name === "15 cm"), "PUT apagou a largura aplicada");
        assert.ok(pkg.some((a) => a.id === "SELLER_PACKAGE_LENGTH" && a.value_name === "20 cm"), "PUT apagou o comprimento existente");
      }
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-largura")}.value`), "15");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-comprimento")}.value`), "20");
      await waitFor(cdp, `/Custo do produto/.test(${texto("#cam-pend-list")}) && ${q(".cam-pedido-pedir")} && !${q(".cam-pedido-revisar")}`, "pendências não recarregaram depois de aplicar");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".cam-nav-badge-seller")`), false, "selo Seller respondeu ficou após aplicar");
      assert.strictEqual(await cdp.evaluate(`F.db[104].dados.available_quantity`), 12);
    });

    await check("PS5 — 409 CONFLITO_VERSAO mostra aviso e recarrega a revisão", async () => {
      await clicar(cdp, "#cam-ed-back");
      await waitFor(cdp, `!${q("#cam-inicio")}.hidden`);
      await cdp.evaluate(`(function(){
        F.db[105] = { id: 105, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null, titulo: "Produto conflito", status: "rascunho", versao: 2, atualizadoEm: new Date().toISOString(),
          dados: { title: "Produto conflito", category_id: "MLB1", category_name: "Garrafas", condition: "new", listing_type_id: "gold_special", price: 50, available_quantity: 0,
            attributes: [{ id: "BRAND", value_name: "Marca" }, { id: "MODEL", value_name: "M" }] } };
        F.pedidos.unshift({ id: 7, status: "respondido", token: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          caminho: "/pedido-seller.html?token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          clienteSlug: "loja", rascunhoIds: [105],
          campos: [{ rascunhoId: 105, id: "estoque", rotulo: "Quantas unidades você tem em estoque", tipo: "inteiro", unidade: "un", obrigatorio: true }],
          respostas: { "105": { estoque: 9 } },
          criadoEm: "2026-12-05T12:00:00.000Z", expiraEm: "2026-12-19T12:00:00.000Z", respondidoEm: "2026-12-06T12:00:00.000Z", aplicadoEm: null, criadoPor: 3 });
      })()`);
      await cdp.evaluate(`document.querySelector("#cam-cliente").dispatchEvent(new Event("change"))`);
      await waitFor(cdp, q('.cam-rasc-abrir[data-id="105"]'), "rascunho 105 não apareceu");
      await clicar(cdp, '.cam-rasc-abrir[data-id="105"]');
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('.cam-pedido-revisar[data-pedido="7"]')}`, "revisar não apareceu para 105");
      const versao105 = await cdp.evaluate(`F.db[105].versao`);
      await clicar(cdp, ".cam-pedido-revisar");
      await waitFor(cdp, `!${q("#cam-pedido-modal")}.hidden && /—\\s*→\\s*9 un/.test(${texto("#cam-pedido-revisao")})`, "revisão 105 não abriu");
      const detalhesAntes = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "GET" && /\\/pedidos-seller\\/7$/.test(c.url.split("?")[0]); }).length`);
      await cdp.evaluate(`F.db[105].versao += 1`);
      await clicar(cdp, ".cam-revisao-aplicar");
      await waitFor(cdp, `${q(".cam-revisao-aviso")} && /Este rascunho mudou depois da revisão\\. Revise de novo\\./.test(${texto(".cam-revisao-aviso")})`, "aviso de conflito não apareceu");
      await waitFor(cdp, `F.chamadas.filter(function (c) { return c.metodo === "GET" && /\\/pedidos-seller\\/7$/.test(c.url.split("?")[0]); }).length > ${detalhesAntes}`, "revisão não foi recarregada após 409");
      const aplicar105 = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && /\\/pedidos-seller\\/7\\/aplicar$/.test(c.url); }).pop()`);
      assert.deepStrictEqual(aplicar105.corpo, { clienteSlug: "loja", versoes: { "105": versao105 } });
      assert.strictEqual(await cdp.evaluate(`F.db[105].dados.available_quantity`), 0, "409 gravou algo");
      assert.strictEqual(await cdp.evaluate(`F.db[105].versao`), versao105 + 1);
      assert.strictEqual(await cdp.evaluate(`!${q("#cam-pedido-modal")}.hidden`), true, "diálogo fechou no 409");
      await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await waitFor(cdp, `${q("#cam-pedido-modal")}.hidden`, "Esc não fechou o diálogo após conflito");
    });

    await check("PS6 — edição não salva antes de Revisar e aplicar é salva antes de ler a revisão e preservada ao aplicar", async () => {
      await clicar(cdp, "#cam-ed-back");
      await waitFor(cdp, `!${q("#cam-inicio")}.hidden`);
      await cdp.evaluate(`(function(){
        F.db[107] = { id: 107, clienteSlug: "loja", clienteContaId: 7, origem: "zero", origemRef: null, titulo: "Produto edição pendente", status: "rascunho", versao: 1, atualizadoEm: new Date().toISOString(),
          dados: { title: "Produto edição pendente", category_id: "MLB1", category_name: "Garrafas", condition: "new", listing_type_id: "gold_special", price: 50, available_quantity: 0,
            attributes: [{ id: "BRAND", value_name: "Marca" }, { id: "MODEL", value_name: "M" }] } };
        F.pedidos.unshift({ id: 8, status: "respondido", token: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          caminho: "/pedido-seller.html?token=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          clienteSlug: "loja", rascunhoIds: [107],
          campos: [{ rascunhoId: 107, id: "estoque", rotulo: "Quantas unidades você tem em estoque", tipo: "inteiro", unidade: "un", obrigatorio: true }],
          respostas: { "107": { estoque: 9 } },
          criadoEm: "2026-12-07T12:00:00.000Z", expiraEm: "2026-12-21T12:00:00.000Z", respondidoEm: "2026-12-08T12:00:00.000Z", aplicadoEm: null, criadoPor: 3 });
      })()`);
      await cdp.evaluate(`document.querySelector("#cam-cliente").dispatchEvent(new Event("change"))`);
      await waitFor(cdp, q('.cam-rasc-abrir[data-id="107"]'), "rascunho 107 não apareceu");
      await clicar(cdp, '.cam-rasc-abrir[data-id="107"]');
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('.cam-pedido-revisar[data-pedido="8"]')}`, "revisar não apareceu para 107");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "PUT" && /rascunhos\\/107$/.test(c.url); })`, "padrões do rascunho 107 não salvaram");
      await sleep(100);
      const versaoAntes = await cdp.evaluate(`F.db[107].versao`);
      await digitar(cdp, "#cam-title", "Título editado antes de revisar");
      const idxAntes = await cdp.evaluate(`F.chamadas.length`);
      await clicar(cdp, ".cam-pedido-revisar");
      await waitFor(cdp, `!${q("#cam-pedido-modal")}.hidden && ${q(".cam-revisao-aplicar")}`, "diálogo de revisão não abriu");
      const ordem = await cdp.evaluate(`F.chamadas.slice(${idxAntes}).map(function (c) { return c.metodo + " " + c.url.split("?")[0]; })`);
      const idxPut = ordem.findIndex((s) => /^PUT .*\/rascunhos\/107$/.test(s));
      const idxGet = ordem.findIndex((s) => /^GET .*\/pedidos-seller\/8$/.test(s));
      assert.ok(idxPut >= 0, "não salvou a edição antes de revisar: " + JSON.stringify(ordem));
      assert.ok(idxGet >= 0, "não leu o detalhe da revisão: " + JSON.stringify(ordem));
      assert.ok(idxPut < idxGet, "GET do detalhe veio antes do PUT da edição: " + JSON.stringify(ordem));
      const versaoDepoisSave = await cdp.evaluate(`F.db[107].versao`);
      assert.strictEqual(versaoDepoisSave, versaoAntes + 1, "a edição deveria ter incrementado a versão uma vez");
      assert.strictEqual(await cdp.evaluate(`F.db[107].dados.title`), "Título editado antes de revisar");
      await clicar(cdp, ".cam-revisao-aplicar");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "POST" && /\\/pedidos-seller\\/8\\/aplicar$/.test(c.url); })`, "POST aplicar não chamado");
      const aplicar = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && /\\/pedidos-seller\\/8\\/aplicar$/.test(c.url); }).pop()`);
      assert.deepStrictEqual(aplicar.corpo, { clienteSlug: "loja", versoes: { "107": versaoDepoisSave } });
      await waitFor(cdp, `${q("#cam-pedido-modal")}.hidden && ${q("#cam-qty")}.value === "9" && ${q("#cam-title")}.value === "Título editado antes de revisar"`, "título editado sumiu ou estoque não aplicou");
      assert.strictEqual(await cdp.evaluate(`F.db[107].dados.title`), "Título editado antes de revisar");
    });

    await check("FS1 — Revisão: dados, Ficha técnica (Obrigatórios/Opcionais), contagem de opcionais sem resposta, sobrescreve/bloqueado e legado sem secao", async () => {
      const r201 = draftTeste(201, "Produto revisão ficha", { available_quantity: 0, attributes: [{ id: "BRAND", value_name: "Marca Antiga" }, { id: "MODEL", value_name: "M" }] });
      const r202 = draftTeste(202, "Outro produto revisão", { available_quantity: 0 });
      const ped31 = pedidoTeste(31, "respondido", [201, 202], [
        { rascunhoId: 201, id: "atributo:SELLER_PACKAGE_WIDTH", rotulo: "Largura legada", tipo: "cm", unidade: "cm", obrigatorio: true, secao: null, de: "20 cm", para: "25 cm" },
        { rascunhoId: 201, id: "atributo:BRAND", rotulo: "Marca", tipo: "lista", unidade: null, obrigatorio: true, secao: "ficha", de: "Marca Antiga", para: "Nike", sobrescreve: true },
        { rascunhoId: 201, id: "atributo:TYPE", rotulo: "Tipo", tipo: "texto", unidade: null, obrigatorio: true, secao: "ficha", de: "—", para: "—" },
        { rascunhoId: 201, id: "atributo:WARRANTY", rotulo: "Garantia", tipo: "texto", unidade: null, obrigatorio: true, secao: "ficha", de: "Sim", para: "Não", sobrescreve: true, bloqueado: "A categoria do anúncio mudou depois do pedido." },
        { rascunhoId: 201, id: "atributo:COLOR", rotulo: "Cor", tipo: "lista", unidade: null, obrigatorio: false, secao: "ficha", de: "—", para: "Azul", sobrescreve: false },
        { rascunhoId: 201, id: "atributo:MATERIAL", rotulo: "Material", tipo: "lista", unidade: null, obrigatorio: false, secao: "ficha", de: "—", para: "—", sobrescreve: false },
        { rascunhoId: 201, id: "atributo:SIZE", rotulo: "Tamanho", tipo: "texto", unidade: null, obrigatorio: false, secao: "ficha", de: "—", para: "—", sobrescreve: false },
        { rascunhoId: 202, id: "atributo:BRAND", rotulo: "Marca", tipo: "lista", unidade: null, obrigatorio: false, secao: "ficha", de: "—", para: "—", sobrescreve: false }
      ], { "201": { "atributo:BRAND": { valorId: "9344", nome: "Nike" } }, "202": {} });
      try {
        await abrirComEstado(cdp, porta, { 201: r201, 202: r202 }, [ped31], null, 201);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('.cam-pedido-revisar[data-pedido="31"]')}`, "revisar não apareceu para 201");
        await clicar(cdp, ".cam-pedido-revisar");
        await waitFor(cdp, `!${q("#cam-pedido-modal")}.hidden && ${q("#cam-pedido-revisao")}.textContent.indexOf("Ficha técnica") >= 0`, "revisão não abriu");
        const info = await cdp.evaluate(`(function () {
          var g = document.querySelector('.cam-revisao-grupo[data-rascunho-id="201"]');
          var g2 = document.querySelector('.cam-revisao-grupo[data-rascunho-id="202"]');
          if (!g || !g2) return { ok: false };
          var dadosDl = null;
          for (var i = 0; i < g.children.length; i++) {
            if (g.children[i].tagName === "DL" && g.children[i].classList.contains("cam-revisao-itens")) dadosDl = g.children[i];
          }
          var ficha = g.querySelector(".cam-revisao-ficha");
          function dlDepois(escopo, titulo) {
            var hs = escopo ? escopo.querySelectorAll(".cam-revisao-subtitulo") : [];
            for (var j = 0; j < hs.length; j++) {
              if ((hs[j].textContent || "").trim() === titulo) {
                var n = hs[j].nextElementSibling;
                return n && n.matches && n.matches("dl.cam-revisao-itens") ? n : null;
              }
            }
            return null;
          }
          var obrig = dlDepois(ficha, "Obrigatórios");
          var opc = dlDepois(ficha, "Opcionais");
          var vazios201 = ficha ? ficha.querySelector(".cam-revisao-opcionais-vazios") : null;
          var ficha2 = g2.querySelector(".cam-revisao-ficha");
          var vazios202 = ficha2 ? ficha2.querySelector(".cam-revisao-opcionais-vazios") : null;
          function itens(dl) {
            return dl ? Array.prototype.slice.call(dl.querySelectorAll(".cam-revisao-item")).map(function (it) {
              var marca = it.querySelector(".cam-revisao-marca");
              var bloq = it.querySelector(".cam-revisao-bloqueado");
              return {
                rotulo: ((it.querySelector(".cam-revisao-rotulo") || {}).textContent || "").trim(),
                texto: (it.textContent || "").replace(/\\s+/g, " ").trim(),
                marca: marca ? marca.textContent.trim() : "",
                bloqueado: bloq ? bloq.textContent.trim() : ""
              };
            }) : [];
          }
          return {
            ok: true,
            dados: dadosDl ? (dadosDl.textContent || "").replace(/\\s+/g, " ").trim() : "",
            fichaTexto: ficha ? (ficha.textContent || "").replace(/\\s+/g, " ").trim() : "",
            obrig: itens(obrig),
            opc: itens(opc),
            vazios201: vazios201 ? (vazios201.textContent || "").trim() : "",
            ficha2Texto: ficha2 ? (ficha2.textContent || "").replace(/\\s+/g, " ").trim() : "",
            vazios202: vazios202 ? (vazios202.textContent || "").trim() : "",
            itens202: ficha2 ? ficha2.querySelectorAll(".cam-revisao-item").length : 0
          };
        })()`);
        assert.strictEqual(info.ok, true, "grupos 201/202 não apareceram");
        assert.match(info.dados, /Largura legada/, "item sem secao (legado) deveria ficar em dados");
        assert.doesNotMatch(info.fichaTexto, /Largura legada/, "item sem secao entrou na Ficha técnica");
        assert.match(info.fichaTexto, /Ficha técnica/);
        assert.match(info.fichaTexto, /Obrigatórios/);
        assert.match(info.fichaTexto, /Opcionais/);
        assert.strictEqual(info.obrig.length, 3, "obrigatórios deveriam listar os 3 (inclusive o sem resposta)");
        const marca = info.obrig.find((x) => x.rotulo === "Marca");
        const tipo = info.obrig.find((x) => x.rotulo === "Tipo");
        const garantia = info.obrig.find((x) => x.rotulo === "Garantia");
        assert.ok(marca && tipo && garantia, "faltou item obrigatório: " + JSON.stringify(info.obrig));
        assert.match(marca.texto, /Marca Antiga\s*→\s*Nike/);
        assert.strictEqual(marca.marca, "Substitui o valor atual");
        assert.match(tipo.texto, /—\s*→\s*—/, "obrigatório sem resposta deveria mostrar — → —");
        assert.strictEqual(tipo.marca, "");
        assert.strictEqual(tipo.bloqueado, "");
        assert.strictEqual(garantia.marca, "Substitui o valor atual");
        assert.strictEqual(garantia.bloqueado, "Não será aplicado: A categoria do anúncio mudou depois do pedido.");
        assert.strictEqual(info.opc.length, 1, "só o opcional respondido deveria ser listado");
        assert.match(info.opc[0].texto, /Cor.*—\s*→\s*Azul/);
        assert.doesNotMatch(info.fichaTexto, /Material|Tamanho/, "opcionais sem resposta não deveriam ser listados");
        assert.strictEqual(info.vazios201, "2 opcionais sem resposta");
        assert.match(info.ficha2Texto, /Ficha técnica/);
        assert.match(info.ficha2Texto, /Opcionais/);
        assert.strictEqual(info.vazios202, "1 opcional sem resposta", "singular errado para 1 opcional sem resposta");
        assert.strictEqual(info.itens202, 0, "grupo 202 não tem resposta para listar");
        await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
        await waitFor(cdp, `${q("#cam-pedido-modal")}.hidden`, "Esc não fechou a revisão");
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("FS2 — Revisão escapa HTML em título, rótulo, valores e motivo de bloqueio", async () => {
      const r211 = draftTeste(211, "Produto <i>XSS</i>", { available_quantity: 0 });
      const ped32 = pedidoTeste(32, "respondido", [211], [
        { rascunhoId: 211, id: "atributo:BRAND", tipo: "texto", obrigatorio: true, secao: "ficha",
          rotulo: '<img src=x onerror="window.__revXss=1">Marca', de: "<b>Antigo</b>",
          para: '<script>window.__revXss=2</script>Novo', sobrescreve: true, bloqueado: '<svg onload="window.__revXss=3">' }
      ], { "211": {} }, { titulo: "Produto <i>XSS</i>" });
      try {
        await abrirComEstado(cdp, porta, { 211: r211 }, [ped32], null, 211);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('.cam-pedido-revisar[data-pedido="32"]')}`, "revisar não apareceu para 211");
        await clicar(cdp, ".cam-pedido-revisar");
        await waitFor(cdp, `!${q("#cam-pedido-modal")}.hidden && ${q("#cam-pedido-revisao")}.querySelector(".cam-revisao-bloqueado")`, "revisão 211 não abriu");
        const res = await cdp.evaluate(`(function () {
          var box = document.querySelector("#cam-pedido-revisao");
          return {
            xss: typeof window.__revXss,
            elementos: box.querySelectorAll("img, script, svg, b, i").length,
            texto: (box.textContent || "").replace(/\\s+/g, " ").trim()
          };
        })()`);
        assert.strictEqual(res.xss, "undefined", "HTML executou script");
        assert.strictEqual(res.elementos, 0, "HTML foi interpretado dentro da revisão");
        assert.ok(res.texto.indexOf('<img src=x onerror="window.__revXss=1">Marca') >= 0, "rótulo não apareceu literal");
        assert.ok(res.texto.indexOf("Produto <i>XSS</i>") >= 0, "título não apareceu literal");
        assert.ok(res.texto.indexOf("<b>Antigo</b>") >= 0, "de não apareceu literal");
        assert.ok(res.texto.indexOf("<script>window.__revXss=2</script>Novo") >= 0, "para não apareceu literal");
        assert.ok(res.texto.indexOf("Não será aplicado: <svg onload=\"window.__revXss=3\">") >= 0, "motivo do bloqueio não apareceu literal");
        await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
        await waitFor(cdp, `${q("#cam-pedido-modal")}.hidden`, "Esc não fechou a revisão");
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("FS3 — avisosFicha no sucesso: avisos (não erro) sem esconder link/mensagem; some ao cancelar", async () => {
      const r212 = draftTeste(212, "Produto avisos ficha", { available_quantity: 0 });
      const avisos = [
        { rascunhoId: 212, codigo: "SEM_CATEGORIA", motivo: "A ficha técnica não entrou: escolha a categoria do anúncio." },
        { rascunhoId: 212, codigo: "CAMPOS_FORA", motivo: "2 campos da ficha técnica não entraram no pedido: A, B." },
        { rascunhoId: 999, codigo: "CAMPOS_FORA", motivo: "Aviso de outro rascunho." }
      ];
      try {
        await abrirComEstado(cdp, porta, { 212: r212 }, null, null, 212);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q(".cam-pedido-pedir")}`, "Pedir ao seller não apareceu");
        await cdp.evaluate(`(function () {
          F.avisosFicha = ${JSON.stringify(avisos)};
          VF.confirm = function () { return Promise.resolve(true); };
          navigator.clipboard.writeText = function (t) { window.__copiado = t; return Promise.resolve(); };
          window.__copiado = null;
        })()`);
        await clicar(cdp, ".cam-pedido-pedir");
        await waitFor(cdp, `${q(".cam-pedido-link")} && ${q(".cam-pedido-avisos")}`, "link ou avisosFicha não apareceram");
        const bloco = await cdp.evaluate(`(function () {
          var b = document.querySelector("#cam-pend-pedido");
          var link = b.querySelector(".cam-pedido-link");
          var abrir = b.querySelector(".cam-pedido-abrir");
          return {
            avisos: Array.prototype.slice.call(b.querySelectorAll(".cam-pedido-avisos .cam-pedido-aviso")).map(function (a) { return { texto: a.textContent.trim(), classe: a.className }; }),
            linkValor: link ? link.value : "",
            linkReadonly: link ? link.readOnly : false,
            abrirHref: abrir ? abrir.getAttribute("href") : null,
            temCopiar: !!b.querySelector(".cam-pedido-copiar"),
            status: ((b.querySelector(".cam-pedido-status") || {}).textContent || "").trim()
          };
        })()`);
        assert.strictEqual(bloco.avisos.length, 2, "deveria mostrar só os avisos deste rascunho: " + JSON.stringify(bloco.avisos));
        assert.match(bloco.avisos[0].texto, /escolha a categoria do anúncio/);
        assert.match(bloco.avisos[1].texto, /2 campos da ficha técnica não entraram/);
        bloco.avisos.forEach((a) => {
          assert.match(a.classe, /is-warning/, "avisoFicha deveria ser aviso, não erro: " + a.classe);
          assert.doesNotMatch(a.classe, /is-danger/);
        });
        assert.ok(!bloco.avisos.some((a) => /outro rascunho/.test(a.texto)), "aviso de outro rascunho vazou");
        assert.match(bloco.linkValor, /\/pedido-seller\.html\?token=/);
        assert.strictEqual(bloco.linkReadonly, true);
        assert.strictEqual(bloco.abrirHref, bloco.linkValor);
        assert.strictEqual(bloco.temCopiar, true);
        assert.match(bloco.status, /Aguardando o seller/);
        await clicar(cdp, ".cam-pedido-copiar");
        await waitFor(cdp, `window.__copiado === F.ultimaMensagem && /pedido-seller\\.html\\?token=/.test(window.__copiado || "")`, "mensagem não foi copiada com o link");
        await clicar(cdp, ".cam-pedido-cancelar");
        await waitFor(cdp, `${q(".cam-pedido-pedir")} && !document.querySelector(".cam-pedido-avisos")`, "aviso não sumiu ao cancelar o pedido");
        assert.strictEqual(await cdp.evaluate(`F.pedidos.filter(function (p) { return p.rascunhoIds.indexOf(212) >= 0; }).pop().status`), "cancelado");
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("FS4 — avisosFicha no 400: avisos (não erro) junto do erro e do botão; somem ao trocar de rascunho", async () => {
      const r212 = draftTeste(212, "Produto avisos 400", { available_quantity: 0 });
      const r213 = draftTeste(213, "Outro produto seller", { available_quantity: 0 });
      const avisos = [
        { rascunhoId: 212, codigo: "FICHA_INDISPONIVEL", motivo: "A ficha técnica não entrou: não foi possível ler a categoria no Mercado Livre." },
        { rascunhoId: 212, codigo: "CAMPOS_FORA", motivo: "1 campo da ficha técnica não entrou no pedido: Marca." }
      ];
      try {
        await abrirComEstado(cdp, porta, { 212: r212, 213: r213 }, null, null, 212);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q(".cam-pedido-pedir")}`, "Pedir ao seller não apareceu (400)");
        await cdp.evaluate(`F.semCamposPedido = true; F.avisosFicha = ${JSON.stringify(avisos)};`);
        await clicar(cdp, ".cam-pedido-pedir");
        await waitFor(cdp, `${q(".cam-pedido-avisos")} && ${q(".cam-pedido-aviso.is-danger")}`, "avisos ou erro do 400 não apareceram");
        const bloco = await cdp.evaluate(`(function () {
          var b = document.querySelector("#cam-pend-pedido");
          function textos(sel) { return Array.prototype.slice.call(b.querySelectorAll(sel)).map(function (a) { return a.textContent.trim(); }); }
          return {
            avisos: textos(".cam-pedido-avisos .cam-pedido-aviso.is-warning"),
            erros: textos(".cam-pedido-aviso.is-danger"),
            temBotao: !!b.querySelector(".cam-pedido-pedir"),
            temLink: !!b.querySelector(".cam-pedido-link")
          };
        })()`);
        assert.deepStrictEqual(bloco.avisos, avisos.map((a) => a.motivo));
        assert.match(bloco.erros.join(" "), /Nenhum campo do seller\./);
        assert.strictEqual(bloco.temBotao, true, "botão Pedir ao seller sumiu no 400");
        assert.strictEqual(bloco.temLink, false, "não deveria haver link no 400");
        await clicar(cdp, "#cam-ed-back");
        await waitFor(cdp, `!${q("#cam-inicio")}.hidden && ${q('.cam-rasc-abrir[data-id="213"]')}`, "não voltou ao início com o rascunho 213");
        await clicar(cdp, '.cam-rasc-abrir[data-id="213"]');
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && /rascunho=213/.test(location.search) && ${q(".cam-pedido-pedir")} && !document.querySelector(".cam-pedido-avisos")`, "rascunho 213 não abriu ou aviso ficou ao trocar de rascunho");
        assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".cam-pedido-avisos")`), false, "aviso ficou ao trocar de rascunho");
        assert.doesNotMatch(await cdp.evaluate(texto("#cam-pend-pedido")), /ficha técnica não entrou|Nenhum campo do seller/);
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("FS5 — Aplicar: toast diz quantos campos não foram aplicados", async () => {
      const r214 = draftTeste(214, "Produto não aplicados", { available_quantity: 0, attributes: [{ id: "BRAND", value_name: "Marca Antiga" }, { id: "MODEL", value_name: "M" }] });
      const ped33 = pedidoTeste(33, "respondido", [214], [
        { rascunhoId: 214, id: "estoque", rotulo: "Estoque", tipo: "inteiro", unidade: "un", obrigatorio: true },
        { rascunhoId: 214, id: "atributo:BRAND", rotulo: "Marca", tipo: "lista", unidade: null, obrigatorio: true, secao: "ficha", bloqueado: "A categoria do anúncio mudou depois do pedido." },
        { rascunhoId: 214, id: "atributo:COLOR", rotulo: "Cor", tipo: "lista", unidade: null, obrigatorio: false, secao: "ficha", bloqueado: "Este atributo agora é definido nas variações." }
      ], { "214": { estoque: 5, "atributo:BRAND": { valorId: "9344", nome: "Nike" }, "atributo:COLOR": { valorId: "52028", nome: "Azul" } } });
      try {
        await abrirComEstado(cdp, porta, { 214: r214 }, [ped33], null, 214);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('.cam-pedido-revisar[data-pedido="33"]')}`, "revisar não apareceu para 214");
        await clicar(cdp, ".cam-pedido-revisar");
        await waitFor(cdp, `!${q("#cam-pedido-modal")}.hidden && ${q(".cam-revisao-aplicar")}`, "revisão 214 não abriu");
        await clicar(cdp, ".cam-revisao-aplicar");
        await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title, .vf-toast")).some(function (t) { return /2 campos não foram aplicados/.test(t.textContent || ""); })`, "toast de não aplicados não apareceu");
        const toastTxt = await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title, .vf-toast")).map(function (t) { return t.textContent || ""; }).join(" | ")`);
        assert.match(toastTxt, /Respostas do seller aplicadas/);
        assert.match(toastTxt, /2 campos não foram aplicados/);
        await waitFor(cdp, `${q("#cam-pedido-modal")}.hidden && ${q("#cam-qty")}.value === "5"`, "rascunho não recarregou com o estoque aplicado");
        const estado = await cdp.evaluate(`(function () {
          var a = (F.db[214].dados.attributes || []);
          var br = a.find(function (x) { return x.id === "BRAND"; });
          var co = a.find(function (x) { return x.id === "COLOR"; });
          return { qty: F.db[214].dados.available_quantity, brand: br ? br.value_name : null, color: co ? co.value_name : null };
        })()`);
        assert.strictEqual(estado.qty, 5);
        assert.strictEqual(estado.brand, "Marca Antiga", "campo bloqueado não deveria ter sido aplicado");
        assert.strictEqual(estado.color, null, "campo bloqueado não deveria ter sido gravado");
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("FS6 — Indicador do pedido aberto: contagem da ficha só deste rascunho; sem ficha não mostra nada", async () => {
      const r215 = draftTeste(215, "Produto indicador aberto", { available_quantity: 0 });
      const r216 = draftTeste(216, "Outro do pedido aberto", { available_quantity: 0 });
      const r217 = draftTeste(217, "Produto sem ficha no pedido", { available_quantity: 0 });
      const fichaCampo = (rid, id, rotulo, obrigatorio) => ({ rascunhoId: rid, id: "atributo:" + id, rotulo, tipo: "texto", unidade: null, obrigatorio, secao: "ficha" });
      const ped34 = pedidoTeste(34, "aberto", [215, 216], [
        { rascunhoId: 215, id: "estoque", rotulo: "Estoque", tipo: "inteiro", unidade: "un", obrigatorio: false },
        fichaCampo(215, "BRAND", "Marca", true),
        fichaCampo(215, "MODEL", "Modelo", true),
        fichaCampo(215, "COLOR", "Cor", false),
        fichaCampo(215, "SIZE", "Tamanho", false),
        fichaCampo(215, "MATERIAL", "Material", false),
        fichaCampo(216, "BRAND", "Marca", true),
        fichaCampo(216, "MODEL", "Modelo", true),
        fichaCampo(216, "COLOR", "Cor", false)
      ], {});
      const ped35 = pedidoTeste(35, "aberto", [217], [
        { rascunhoId: 217, id: "estoque", rotulo: "Estoque", tipo: "inteiro", unidade: "un", obrigatorio: false }
      ], {});
      try {
        await abrirComEstado(cdp, porta, { 215: r215, 216: r216, 217: r217 }, [ped35, ped34], null, 215);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('#cam-pend-pedido[data-pedido="34"]')} && /Aguardando o seller/.test(${texto("#cam-pend-pedido")})`, "pedido aberto 34 não apareceu");
        const txt215 = await cdp.evaluate(texto("#cam-pend-pedido"));
        assert.match(txt215, /Ficha técnica: 2 obrigatórios e 3 opcionais pedidos/);
        assert.strictEqual((txt215.match(/Ficha técnica:/g) || []).length, 1, "resumo da ficha deveria aparecer uma vez");
        await abrir(cdp, porta, "?cliente=loja&rascunho=217");
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('#cam-pend-pedido[data-pedido="35"]')}`, "pedido aberto 35 não apareceu");
        const txt217 = await cdp.evaluate(texto("#cam-pend-pedido"));
        assert.doesNotMatch(txt217, /Ficha técnica/);
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("FS7 — Pedido respondido: contagem de respondidos (false conta) e selo Seller respondeu também na seção ficha", async () => {
      const r218 = draftTeste(218, "Produto respondido ficha", { available_quantity: 0 });
      const fichaCampo = (id, rotulo, obrigatorio) => ({ rascunhoId: 218, id: "atributo:" + id, rotulo, tipo: "texto", unidade: null, obrigatorio, secao: "ficha" });
      const ped36 = pedidoTeste(36, "respondido", [218], [
        fichaCampo("BRAND", "Marca", true),
        fichaCampo("MODEL", "Modelo", true),
        fichaCampo("IS_ORIGINAL", "Original", false),
        fichaCampo("COLOR", "Cor", false)
      ], { "218": { "atributo:BRAND": { valorId: "9344", nome: "Nike" }, "atributo:IS_ORIGINAL": false } });
      try {
        await abrirComEstado(cdp, porta, { 218: r218 }, [ped36], null, 218);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('#cam-pend-pedido[data-pedido="36"]')} && /Ficha técnica: 1 de 2 obrigatórios/.test(${texto("#cam-pend-pedido")}) && ${q('.cam-ed-nav a[data-secao="ficha"] .cam-nav-badge-seller')}`, "resumo/selo do respondido não apareceram");
        const txt = await cdp.evaluate(texto("#cam-pend-pedido"));
        assert.match(txt, /O seller respondeu/);
        assert.match(txt, /Ficha técnica: 1 de 2 obrigatórios · 1 de 2 opcionais respondidos/);
        assert.strictEqual((txt.match(/Ficha técnica:/g) || []).length, 1);
        const selos = await cdp.evaluate(`(function () {
          function selo(sec) {
            var a = document.querySelector('.cam-ed-nav a[data-secao="' + sec + '"]');
            var s = a && a.querySelector(".cam-nav-badge-seller");
            return s ? s.textContent.trim() : null;
          }
          return { total: document.querySelectorAll(".cam-nav-badge-seller").length, preco: selo("preco"), ficha: selo("ficha"), produto: selo("produto"), fotos: selo("fotos") };
        })()`);
        assert.strictEqual(selos.total, 2, "selo deveria estar em preco e ficha");
        assert.strictEqual(selos.preco, "Seller respondeu");
        assert.strictEqual(selos.ficha, "Seller respondeu");
        assert.strictEqual(selos.produto, null);
        assert.strictEqual(selos.fotos, null);
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("FS8 — collect preserva opcional 41+, multivalor (lista e texto), decimal com unidade e booleano; edição volta ao comportamento atual", async () => {
      const extras = [];
      for (let i = 1; i <= 40; i++) extras.push({ id: "OPT_FILL_" + i, name: "Opcional preenchimento " + i, value_type: "string" });
      extras.push({ id: "OPT_41", name: "Opcional 41", value_type: "string" });
      extras.push({ id: "MULTI_LIST", name: "Tags lista", value_type: "list", values: [{ id: "1", name: "A" }, { id: "2", name: "B" }, { id: "3", name: "C" }] });
      extras.push({ id: "MULTI_TEXT", name: "Tags texto", value_type: "string", values: [{ id: "11", name: "X" }, { id: "12", name: "Y" }] });
      extras.push({ id: "DECIMAL_ATTR", name: "Altura", value_type: "number_unit", allowed_units: [{ id: "cm", name: "cm" }, { id: "m", name: "m" }] });
      extras.push({ id: "BOOL_ATTR", name: "É portátil", value_type: "boolean", values: [{ id: "242084", name: "Sim" }, { id: "242085", name: "Não" }] });
      const r220 = draftTeste(220, "Produto preserva ficha", {
        category_id: "MLB2", category_name: "Fones", available_quantity: 3,
        attributes: [
          { id: "BRAND", value_name: "Marca X" },
          { id: "MODEL", value_name: "M1" },
          { id: "OPT_41", value_name: "Valor 41" },
          { id: "MULTI_LIST", value_name: "A, B", values: [{ id: "1", name: "A" }, { name: "B" }] },
          { id: "MULTI_TEXT", value_name: "X, Y", values: [{ name: "X" }, { name: "Y" }] },
          { id: "DECIMAL_ATTR", value_name: "12.5 cm", value_struct: { number: 12.5, unit: "cm" } },
          { id: "BOOL_ATTR", value_id: "242084", value_name: "Sim" }
        ]
      });
      try {
        await abrirComEstado(cdp, porta, { 220: r220 }, null, extras, 220);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-OPT_41")} && ${q("#cam-attr-MULTI_LIST")} && ${q("#cam-attr-DECIMAL_ATTR")}`, "formulário não desenhou a ficha preservada");
        const formInfo = await cdp.evaluate(`(function () {
          var selList = document.querySelector("#cam-attr-MULTI_LIST");
          var unidade = document.querySelector('.cam-attr-unit[data-attr-id="DECIMAL_ATTR"]');
          var summary = document.querySelector("#cam-attrs .cam-attr-optional summary");
          return {
            opt41: document.querySelector("#cam-attr-OPT_41").value,
            fill36: !!document.querySelector("#cam-attr-OPT_FILL_36"),
            fill37: !!document.querySelector("#cam-attr-OPT_FILL_37"),
            summary: summary ? summary.textContent.trim() : "",
            multiListaOpcao: selList && selList.selectedIndex >= 0 ? selList.options[selList.selectedIndex].textContent : "",
            multiListaOpcoes: selList ? Array.prototype.slice.call(selList.options).map(function (o) { return o.textContent; }) : [],
            multiTexto: document.querySelector("#cam-attr-MULTI_TEXT").value,
            decimal: document.querySelector("#cam-attr-DECIMAL_ATTR").value,
            unidade: unidade ? unidade.value : "",
            booleano: document.querySelector("#cam-attr-BOOL_ATTR").value
          };
        })()`);
        assert.strictEqual(formInfo.opt41, "Valor 41", "opcional 41+ com valor não foi desenhado/preenchido");
        assert.strictEqual(formInfo.fill36, true, "o 40º opcional deveria continuar desenhado");
        assert.strictEqual(formInfo.fill37, false, "opcional além do 40º sem valor não deveria ser desenhado");
        assert.match(formInfo.summary, /Atributos opcionais \(49\)/, "contagem de opcionais mudou");
        assert.strictEqual(formInfo.multiListaOpcao, "A, B", "opção extra A, B deveria estar selecionada");
        assert.ok(formInfo.multiListaOpcoes.indexOf("A, B") >= 0, "faltou opção extra A, B no select");
        assert.strictEqual(formInfo.multiTexto, "X, Y");
        assert.strictEqual(formInfo.decimal, "12.5");
        assert.strictEqual(formInfo.unidade, "cm");
        assert.strictEqual(formInfo.booleano, "242084");
        await waitFor(cdp, `(function () {
          var p = ${puts}.pop();
          var a = p && p.corpo.dados.attributes || [];
          return a.some(function (x) { return x.id === "DECIMAL_ATTR"; });
        })()`, "PUT inicial não trouxe a ficha preservada");
        const dadosInicial = await cdp.evaluate(`${puts}.pop().corpo.dados`);
        const achar = (dados, id) => (dados.attributes || []).find((a) => a.id === id);
        assert.deepStrictEqual(achar(dadosInicial, "OPT_41"), { id: "OPT_41", value_name: "Valor 41" });
        assert.deepStrictEqual(achar(dadosInicial, "MULTI_LIST"), { id: "MULTI_LIST", value_name: "A, B", values: [{ id: "1", name: "A" }, { name: "B" }] });
        assert.deepStrictEqual(achar(dadosInicial, "MULTI_TEXT"), { id: "MULTI_TEXT", value_name: "X, Y", values: [{ name: "X" }, { name: "Y" }] });
        assert.deepStrictEqual(achar(dadosInicial, "DECIMAL_ATTR"), { id: "DECIMAL_ATTR", value_name: "12.5 cm", value_struct: { number: 12.5, unit: "cm" } });
        assert.deepStrictEqual(achar(dadosInicial, "BOOL_ATTR"), { id: "BOOL_ATTR", value_id: "242084", value_name: "Sim" });
        assert.deepStrictEqual(achar(dadosInicial, "BRAND"), { id: "BRAND", value_name: "Marca X" });
        const antesEdicao = await cdp.evaluate(`${puts}.length`);
        await mudar(cdp, "#cam-attr-MULTI_LIST", "2");
        await digitar(cdp, "#cam-attr-MULTI_TEXT", "Z");
        await waitFor(cdp, `${puts}.length > ${antesEdicao}`, "autosave não salvou a edição da ficha");
        await sleep(100);
        const dadosEditado = await cdp.evaluate(`${puts}.pop().corpo.dados`);
        assert.deepStrictEqual(achar(dadosEditado, "MULTI_LIST"), { id: "MULTI_LIST", value_id: "2", value_name: "B" });
        assert.deepStrictEqual(achar(dadosEditado, "MULTI_TEXT"), { id: "MULTI_TEXT", value_name: "Z" });
        assert.deepStrictEqual(achar(dadosEditado, "DECIMAL_ATTR"), { id: "DECIMAL_ATTR", value_name: "12.5 cm", value_struct: { number: 12.5, unit: "cm" } });
        assert.deepStrictEqual(achar(dadosEditado, "BOOL_ATTR"), { id: "BOOL_ATTR", value_id: "242084", value_name: "Sim" });
        assert.deepStrictEqual(achar(dadosEditado, "OPT_41"), { id: "OPT_41", value_name: "Valor 41" });
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("RC1 — renderPendencias: só opcionais vazios mostra Pedir ao seller, cria pedido com link/cancelar e bloco único", async () => {
      const r221 = draftTeste(221, "Produto só opcionais vazios", { opcionaisVazios: 2 });
      try {
        await abrirComEstado(cdp, porta, { 221: r221 }, null, null, 221);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && /Tudo certo/.test(${texto("#cam-pend-resumo")}) && ${q(".cam-pend-ok")} && ${q(".cam-pedido-pedir")}`, "botão Pedir ao seller não apareceu com opcionais vazios");
        const antes = await cdp.evaluate(`(function () {
          return { blocos: document.querySelectorAll("#cam-pend-pedido").length, resumo: ${texto("#cam-pend-resumo")}, texto: ${texto("#cam-pend-list")} };
        })()`);
        assert.strictEqual(antes.blocos, 1, "bloco do pedido deveria aparecer uma única vez");
        assert.match(antes.resumo, /^Tudo certo$/);
        assert.match(antes.texto, /Nada pendente/);
        assert.match(antes.texto, /2 campos opcionais da ficha estão vazios/);
        await cdp.evaluate(`F.camposSellerExtra = { 221: [{ id: "atributo:BRAND", rotulo: "Marca", tipo: "texto", unidade: null, obrigatorio: false, secao: "ficha", categoriaId: "MLB1" }] };`);
        await clicar(cdp, ".cam-pedido-pedir");
        await waitFor(cdp, `${q(".cam-pedido-link")} && ${q(".cam-pedido-cancelar")} && ${q(".cam-pedido-copiar")}`, "pedido criado não mostrou link/cancelar");
        const criado = await cdp.evaluate(`(function () {
          var link = document.querySelector(".cam-pedido-link");
          var cancelar = document.querySelector(".cam-pedido-cancelar");
          return {
            blocos: document.querySelectorAll("#cam-pend-pedido").length,
            linkValor: link ? link.value : "",
            cancelarTexto: cancelar ? cancelar.textContent.trim() : "",
            pedido: F.pedidos.find(function (p) { return p.rascunhoIds.indexOf(221) >= 0; }) || null
          };
        })()`);
        assert.strictEqual(criado.blocos, 1, "bloco duplicado depois de criar o pedido");
        assert.match(criado.linkValor, /\/pedido-seller\.html\?token=/);
        assert.strictEqual(criado.cancelarTexto, "Cancelar pedido");
        assert.ok(criado.pedido && criado.pedido.status === "aberto", "pedido não foi criado aberto");
        const posts = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && /\\/criacao\\/pedidos-seller$/.test(c.url); }).map(function (c) { return c.corpo; })`);
        assert.deepStrictEqual(posts[posts.length - 1], { clienteSlug: "loja", rascunhoIds: [221] });
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("RC2 — renderPendencias: pendência de ficha (operação) mostra o bloco; nada pendente sem opcionais não mostra", async () => {
      const r222 = draftTeste(222, "Produto só ficha operacao", { opcionaisVazios: 0, attributes: [{ id: "BRAND", value_name: "Marca" }] });
      const r223 = draftTeste(223, "Produto nada pendente", { opcionaisVazios: 0 });
      try {
        await abrirComEstado(cdp, porta, { 222: r222 }, null, null, 222);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q(".cam-pedido-pedir")} && /Modelo/.test(${texto("#cam-pend-list")})`, "bloco não apareceu com pendência de ficha");
        const info222 = await cdp.evaluate(`(function () {
          return { blocos: document.querySelectorAll("#cam-pend-pedido").length, texto: ${texto("#cam-pend-list")}, resumo: ${texto("#cam-pend-resumo")} };
        })()`);
        assert.strictEqual(info222.blocos, 1);
        assert.match(info222.texto, /A operação resolve 1/);
        assert.match(info222.texto, /Modelo/);
        assert.doesNotMatch(info222.texto, /Só o seller sabe/);
        assert.match(info222.resumo, /1 bloqueia/);
        await abrirComEstado(cdp, porta, { 223: r223 }, null, null, 223);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && /Tudo certo/.test(${texto("#cam-pend-resumo")}) && ${q(".cam-pend-ok")}`, "nada pendente não renderizou");
        const info223 = await cdp.evaluate(`(function () {
          return {
            bloco: !!document.querySelector("#cam-pend-pedido"),
            pedir: !!document.querySelector(".cam-pedido-pedir"),
            revisar: !!document.querySelector(".cam-pedido-revisar"),
            texto: ${texto("#cam-pend-list")}
          };
        })()`);
        assert.strictEqual(info223.bloco, false, "bloco não deveria aparecer sem pendência/opcionais/pedido");
        assert.strictEqual(info223.pedir, false);
        assert.strictEqual(info223.revisar, false);
        assert.doesNotMatch(info223.texto, /opcionais da ficha estão vazios/);
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("RC3 — renderPendencias: nada pendente com pedido respondido mostra Revisar e aplicar e aplica; pedido aberto mostra o bloco", async () => {
      const r224 = draftTeste(224, "Produto respondido sem pendencia", { opcionaisVazios: 0, custo: 10 });
      const ped41 = pedidoTeste(41, "respondido", [224], [
        { rascunhoId: 224, id: "custo", rotulo: "Custo do produto", tipo: "moeda", unidade: "R$", obrigatorio: false }
      ], { "224": { custo: 25 } });
      const r225 = draftTeste(225, "Produto pedido aberto sem pendencia", { opcionaisVazios: 0 });
      const ped42 = pedidoTeste(42, "aberto", [225], [
        { rascunhoId: 225, id: "custo", rotulo: "Custo do produto", tipo: "moeda", unidade: "R$", obrigatorio: false }
      ], {});
      try {
        await abrirComEstado(cdp, porta, { 224: r224 }, [ped41], null, 224);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && /Tudo certo/.test(${texto("#cam-pend-resumo")}) && ${q('.cam-pedido-revisar[data-pedido="41"]')}`, "Revisar e aplicar não apareceu sem pendências");
        const info224 = await cdp.evaluate(`(function () {
          return { blocos: document.querySelectorAll("#cam-pend-pedido").length, ok: !!document.querySelector(".cam-pend-ok") };
        })()`);
        assert.strictEqual(info224.blocos, 1);
        assert.strictEqual(info224.ok, true, "deveria manter o Nada pendente junto do bloco");
        await clicar(cdp, ".cam-pedido-revisar");
        await waitFor(cdp, `!${q("#cam-pedido-modal")}.hidden && ${q(".cam-revisao-aplicar")}`, "revisão não abriu");
        await clicar(cdp, ".cam-revisao-aplicar");
        await waitFor(cdp, `${q("#cam-pedido-modal")}.hidden && ${q("#cam-custo")}.value === "25" && !document.querySelector("#cam-pend-pedido") && /Tudo certo/.test(${texto("#cam-pend-resumo")})`, "pedido respondido não aplicou/limpou o bloco");
        assert.strictEqual(await cdp.evaluate(`F.db[224].dados.custo`), 25);
        await abrirComEstado(cdp, porta, { 225: r225 }, [ped42], null, 225);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q('#cam-pend-pedido[data-pedido="42"]')} && /Aguardando o seller/.test(${texto("#cam-pend-pedido")})`, "bloco do pedido aberto não apareceu sem pendências");
        const info225 = await cdp.evaluate(`(function () {
          return {
            blocos: document.querySelectorAll("#cam-pend-pedido").length,
            cancelar: !!document.querySelector(".cam-pedido-cancelar"),
            copiar: !!document.querySelector(".cam-pedido-copiar")
          };
        })()`);
        assert.strictEqual(info225.blocos, 1);
        assert.strictEqual(info225.cancelar, true, "Cancelar pedido não apareceu");
        assert.strictEqual(info225.copiar, true, "Copiar mensagem não apareceu");
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("RC4 — collect texto: value_id fora das sugestões vira só value_name; texto igual à sugestão usa o value_id dela", async () => {
      const extras = [
        { id: "TEXT_SUG", name: "Texto com sugestão", value_type: "string", values: [{ id: "10", name: "Sugestão" }] }
      ];
      const r226 = draftTeste(226, "Produto texto value_id", {
        category_id: "MLB2", category_name: "Fones", opcionaisVazios: 0,
        attributes: [
          { id: "BRAND", value_name: "Marca X" },
          { id: "MODEL", value_name: "M1" },
          { id: "TEXT_SUG", value_id: "999", value_name: "Livre" }
        ]
      });
      try {
        await abrirComEstado(cdp, porta, { 226: r226 }, null, extras, 226);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-TEXT_SUG")} && ${q("#cam-attr-TEXT_SUG")}.value === "Livre"`, "campo texto não carregou");
        await waitFor(cdp, `(function () { var p = ${puts}.pop(); var a = p && p.corpo.dados.attributes || []; return a.some(function (x) { return x.id === "TEXT_SUG"; }); })()`, "PUT inicial sem TEXT_SUG");
        await sleep(100);
        const dados1 = await cdp.evaluate(`${puts}.pop().corpo.dados`);
        assert.deepStrictEqual((dados1.attributes || []).find((a) => a.id === "TEXT_SUG"), { id: "TEXT_SUG", value_name: "Livre" });
        const antes = await cdp.evaluate(`${puts}.length`);
        await digitar(cdp, "#cam-attr-TEXT_SUG", "Sugestão");
        await waitFor(cdp, `${puts}.length > ${antes}`, "autosave não salvou o texto");
        await sleep(100);
        const dados2 = await cdp.evaluate(`${puts}.pop().corpo.dados`);
        assert.deepStrictEqual((dados2.attributes || []).find((a) => a.id === "TEXT_SUG"), { id: "TEXT_SUG", value_id: "10", value_name: "Sugestão" });
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("RC5 — collect multivalor: id fora da categoria perde o id no texto e não usa opção extra na lista fechada", async () => {
      const extras = [
        { id: "MULTI_T2", name: "Multi texto", value_type: "string", values: [{ id: "11", name: "X" }, { id: "12", name: "Y" }] },
        { id: "MULTI_L2", name: "Multi lista", value_type: "list", values: [{ id: "1", name: "A" }, { id: "2", name: "B" }] }
      ];
      const r227 = draftTeste(227, "Produto multi outro id", {
        category_id: "MLB2", category_name: "Fones", opcionaisVazios: 0,
        attributes: [
          { id: "BRAND", value_name: "Marca X" },
          { id: "MODEL", value_name: "M1" },
          { id: "MULTI_T2", value_name: "X, Z", values: [{ id: "11", name: "X" }, { id: "99", name: "Z" }] },
          { id: "MULTI_L2", value_name: "A, B", values: [{ id: "1", name: "A" }, { id: "99", name: "B" }] }
        ]
      });
      try {
        await abrirComEstado(cdp, porta, { 227: r227 }, null, extras, 227);
        await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-MULTI_T2")} && ${q("#cam-attr-MULTI_L2")}`, "campos multivalor não carregaram");
        const estado = await cdp.evaluate(`(function () {
          var sel = document.querySelector("#cam-attr-MULTI_L2");
          return {
            texto: document.querySelector("#cam-attr-MULTI_T2").value,
            listaValor: sel.value,
            listaSelecionada: sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent : "",
            listaOpcoes: Array.prototype.slice.call(sel.options).map(function (o) { return o.textContent; })
          };
        })()`);
        assert.strictEqual(estado.texto, "X, Z");
        assert.strictEqual(estado.listaValor, "", "lista fechada com id inválido deveria voltar para Selecione...");
        assert.strictEqual(estado.listaSelecionada, "Selecione...");
        assert.ok(estado.listaOpcoes.indexOf("A, B") < 0, "não deveria criar opção extra A, B com id inválido");
        await waitFor(cdp, `(function () { var p = ${puts}.pop(); var a = p && p.corpo.dados.attributes || []; return a.some(function (x) { return x.id === "MULTI_T2"; }); })()`, "PUT inicial sem MULTI_T2");
        await sleep(100);
        const dados = await cdp.evaluate(`${puts}.pop().corpo.dados`);
        assert.deepStrictEqual((dados.attributes || []).find((a) => a.id === "MULTI_T2"), { id: "MULTI_T2", value_name: "X, Z", values: [{ id: "11", name: "X" }, { name: "Z" }] });
        assert.strictEqual((dados.attributes || []).some((a) => a.id === "MULTI_L2"), false, "multivalor de lista inválido não deveria ir no PUT");
      } finally {
        await limparPersistenciaTeste(cdp);
      }
    });

    await check("SG1 — escolher categoria busca sugestões uma vez e mostra chips (rótulo, 1º destacado, máx. 5)", async () => {
      await novoDoZero(cdp, porta);
      await cdp.evaluate(`F.sugestoesPorCat = { MLB2: ${JSON.stringify(SUG_FULL)} }; F.chamadas.length = 0`);
      await escolherCategoriaFones(cdp);
      await waitFor(cdp, `document.querySelectorAll(".cam-sug").length >= 9`, "chips não apareceram");
      const sugs = await cdp.evaluate(`F.chamadas.filter(function (c) { return /\\/criacao\\/sugestoes\\?/.test(c.url); })`);
      assert.strictEqual(sugs.length, 1, "deveria buscar sugestões uma única vez");
      assert.strictEqual(sugs[0].metodo, "GET");
      const params = new URL("http://x" + sugs[0].url).searchParams;
      assert.strictEqual(params.get("clienteSlug"), "loja");
      assert.strictEqual(params.get("category_id"), "MLB2");
      const rid = await cdp.evaluate(`new URLSearchParams(location.search).get("rascunho")`);
      assert.ok(rid, "rascunho sem id na URL");
      assert.strictEqual(params.get("rascunho"), rid, "rascunho errado na chamada");
      const blocos = await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-sug")).map(function (b) { return b.getAttribute("data-campo") + (b.getAttribute("data-attr-id") ? ":" + b.getAttribute("data-attr-id") : ""); }).sort()`);
      ["atributo:BRAND", "atributo:CAPACITY", "atributo:MATERIAL", "atributo:MODEL", "condition", "embalagem", "frete", "garantia", "listing_type_id"].forEach((c) => {
        assert.ok(blocos.indexOf(c) >= 0, "faltou bloco de sugestão: " + c + " em " + JSON.stringify(blocos));
      });
      assert.strictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-sug")).every(function (b) {
        var l = b.querySelector(".cam-sug__label");
        return l && l.textContent === "Já usado nesta categoria";
      })`), true, "rótulo discreto ausente ou errado");
      assert.strictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-sug")).every(function (b) { return b.querySelectorAll(".cam-sug__chip").length <= 5; })`), true, "mais de 5 chips");
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-sug[data-campo="condition"]'), ["Usado · 4×"]);
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-sug[data-campo="listing_type_id"]'), ["Premium · 5×"]);
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-sug[data-campo="frete"]'), ["Frete grátis · 9×"]);
      const garantiaChips = await chipTextos(cdp, '.cam-sug[data-campo="garantia"]');
      assert.strictEqual(garantiaChips.length, 5, "garantia deveria cortar em 5 chips");
      assert.strictEqual(garantiaChips[0], "Garantia do vendedor · 90 dias · 8×");
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-sug[data-campo="embalagem"]'), ["30 × 20 × 10 cm · 0,5 kg · 4×"]);
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-attr-field[data-attr-id="BRAND"] .cam-sug'), ["Acme · 6×"]);
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-attr-field[data-attr-id="MATERIAL"] .cam-sug'), ["Inox · 5×"]);
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-attr-field[data-attr-id="MODEL"] .cam-sug'), ["M1 · 3×"]);
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll('.cam-sug[data-campo="garantia"] .cam-sug__chip.is-first').length`), 1, "primeiro chip sem destaque único");
      assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-sug[data-campo="garantia"] .cam-sug__chip.is-first') === document.querySelector('.cam-sug[data-campo="garantia"] .cam-sug__chip')`), true, "destaque não é o primeiro chip");
    });

    await check("SG2 — clique nos chips preenche e o autosave seguinte traz o valor (tipo, garantia, embalagem, atributos)", async () => {
      await novoDoZero(cdp, porta);
      await cdp.evaluate(`F.sugestoesPorCat = { MLB2: ${JSON.stringify(SUG_FULL)} }; F.chamadas.length = 0`);
      await escolherCategoriaFones(cdp);
      await waitFor(cdp, `document.querySelector('.cam-sug[data-campo="garantia"] .cam-sug__chip')`, "chips não apareceram");
      await waitFor(cdp, `${puts}.length >= 1 && ${puts}.pop().corpo.dados.category_id === "MLB2"`, "categoria não salva");
      await sleep(150);
      let antes = await cdp.evaluate(`${puts}.length`);
      await clicarChip(cdp, '.cam-sug[data-campo="listing_type_id"]', "Premium");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-lt-gold_pro")}.checked`), true, "tipo não marcou o rádio");
      let dados = await esperarPutDepois(cdp, antes);
      assert.strictEqual(dados.listing_type_id, "gold_pro");
      antes = await cdp.evaluate(`${puts}.length`);
      await clicarChip(cdp, '.cam-sug[data-campo="garantia"]', "Garantia do vendedor · 90 dias");
      dados = await esperarPutDepois(cdp, antes);
      assert.ok(Array.isArray(dados.sale_terms) && dados.sale_terms.some((t) => t.id === "WARRANTY_TYPE" && t.value_id === "2230280" && t.value_name === "Garantia do vendedor"), "WARRANTY_TYPE errado: " + JSON.stringify(dados.sale_terms));
      assert.ok(dados.sale_terms.some((t) => t.id === "WARRANTY_TIME" && t.value_name === "90 dias"), "WARRANTY_TIME errado: " + JSON.stringify(dados.sale_terms));
      antes = await cdp.evaluate(`${puts}.length`);
      await clicarChip(cdp, '.cam-sug[data-campo="embalagem"]', "30 × 20 × 10 cm");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-comprimento")}.value`), "30");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-largura")}.value`), "20");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-altura")}.value`), "10");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-peso")}.value`), "0.5");
      dados = await esperarPutDepois(cdp, antes);
      const pkg = {};
      (dados.attributes || []).forEach((a) => { if (/^SELLER_PACKAGE_/.test(a.id)) pkg[a.id] = a; });
      const esperadoPkg = {
        SELLER_PACKAGE_LENGTH: { id: "SELLER_PACKAGE_LENGTH", value_name: "30 cm", value_struct: { number: 30, unit: "cm" } },
        SELLER_PACKAGE_WIDTH: { id: "SELLER_PACKAGE_WIDTH", value_name: "20 cm", value_struct: { number: 20, unit: "cm" } },
        SELLER_PACKAGE_HEIGHT: { id: "SELLER_PACKAGE_HEIGHT", value_name: "10 cm", value_struct: { number: 10, unit: "cm" } },
        SELLER_PACKAGE_WEIGHT: { id: "SELLER_PACKAGE_WEIGHT", value_name: "500 g", value_struct: { number: 500, unit: "g" } },
      };
      Object.keys(esperadoPkg).forEach((id) => {
        assert.ok(pkg[id], "PUT sem " + id);
        assert.deepStrictEqual({ id: pkg[id].id, value_name: pkg[id].value_name, value_struct: pkg[id].value_struct }, esperadoPkg[id], id + " errado");
      });
      antes = await cdp.evaluate(`${puts}.length`);
      await clicarChip(cdp, '.cam-attr-field[data-attr-id="MATERIAL"] .cam-sug', "Inox");
      dados = await esperarPutDepois(cdp, antes);
      assert.ok((dados.attributes || []).some((a) => a.id === "MATERIAL" && a.value_id === "100" && a.value_name === "Inox"), "MATERIAL não salvo");
      antes = await cdp.evaluate(`${puts}.length`);
      await clicarChip(cdp, '.cam-attr-field[data-attr-id="BRAND"] .cam-sug', "Acme");
      dados = await esperarPutDepois(cdp, antes);
      assert.ok((dados.attributes || []).some((a) => a.id === "BRAND" && a.value_name === "Acme"), "BRAND não salvo");
      antes = await cdp.evaluate(`${puts}.length`);
      await clicarChip(cdp, '.cam-attr-field[data-attr-id="CAPACITY"] .cam-sug', "500 ml");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-attr-CAPACITY")}.value`), "500");
      assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-attr-unit[data-attr-id="CAPACITY"]').value`), "ml");
      dados = await esperarPutDepois(cdp, antes);
      assert.ok((dados.attributes || []).some((a) => a.id === "CAPACITY" && a.value_name === "500 ml"), "CAPACITY não salvo");
    });

    await check("SG3 — chip igual ao valor atual fica oculto e reaparece quando o campo muda", async () => {
      await novoDoZero(cdp, porta);
      await cdp.evaluate(`F.sugestoesPorCat = { MLB2: ${JSON.stringify(SUG_FULL)} }; F.chamadas.length = 0`);
      await escolherCategoriaFones(cdp);
      await waitFor(cdp, `document.querySelector('.cam-sug[data-campo="condition"] .cam-sug__chip')`, "chips de condição não apareceram");
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-sug[data-campo="condition"]'), ["Usado · 4×"], "condition com new deveria ocultar Novo");
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-sug[data-campo="listing_type_id"]'), ["Premium · 5×"], "listing com gold_special deveria ocultar Clássico");
      await cdp.evaluate(`(function () { var e = ${q("#cam-condition")}; e.value = "used"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll('.cam-sug[data-campo="condition"] .cam-sug__chip')).some(function (b) { return /^Novo · 10×$/.test(b.textContent); })`, "chip Novo não reapareceu");
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-sug[data-campo="condition"]'), ["Novo · 10×"], "chip Usado deveria ficar oculto");
      await clicarChip(cdp, '.cam-sug[data-campo="listing_type_id"]', "Premium");
      await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll('.cam-sug[data-campo="listing_type_id"] .cam-sug__chip')).some(function (b) { return /^Clássico · 7×$/.test(b.textContent); })`, "chip Clássico não reapareceu");
      assert.deepStrictEqual(await chipTextos(cdp, '.cam-sug[data-campo="listing_type_id"]'), ["Clássico · 7×"], "chip Premium deveria ficar oculto depois do clique");
    });

    await check("SG4 — resposta atrasada da categoria anterior é descartada na troca de categoria", async () => {
      await novoDoZero(cdp, porta);
      await cdp.evaluate(`F.sugestoesPorCat = {
        MLB2: { ok: true, categoria: "MLB2", base: 3, campos: { atributos: { BRAND: [{ value_id: null, value_name: "Marca Antiga", n: 3 }] } } },
        MLB3: { ok: true, categoria: "MLB3", base: 2, campos: { atributos: { BRAND: [{ value_id: null, value_name: "Marca Nova", n: 2 }] } } }
      };
      F.sugestoesAtrasoPorCat = { MLB2: 1500 };
      F.chamadas.length = 0;`);
      await digitar(cdp, "#cam-category-q", "fone");
      await clicar(cdp, "#cam-category-search");
      await waitFor(cdp, q('.cam-cat-item[data-id="MLB2"]'), "sem MLB2");
      await clicar(cdp, '.cam-cat-item[data-id="MLB2"]');
      await waitFor(cdp, `F.chamadas.some(function (c) { return /\\/criacao\\/sugestoes\\?/.test(c.url) && /category_id=MLB2/.test(c.url); })`, "não pediu sugestões de MLB2");
      await digitar(cdp, "#cam-category-q", "caneca");
      await clicar(cdp, "#cam-category-search");
      await waitFor(cdp, q('.cam-cat-item[data-id="MLB3"]'), "sem MLB3");
      await clicar(cdp, '.cam-cat-item[data-id="MLB3"]');
      await waitFor(cdp, `F.chamadas.some(function (c) { return /\\/criacao\\/sugestoes\\?/.test(c.url) && /category_id=MLB3/.test(c.url); })`, "não pediu sugestões de MLB3");
      await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll(".cam-sug__chip")).some(function (b) { return /Marca Nova/.test(b.textContent); })`, "chips de MLB3 não apareceram");
      await sleep(1900);
      const textos = await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-sug__chip")).map(function (b) { return b.textContent; }).join(" | ")`);
      assert.match(textos, /Marca Nova/);
      assert.doesNotMatch(textos, /Marca Antiga/);
      assert.strictEqual(await cdp.evaluate(`F.chamadas.filter(function (c) { return /\\/criacao\\/sugestoes\\?/.test(c.url); }).length`), 2, "deveria ter feito duas buscas de sugestão");
    });

    await check("SG5 — sem sugestões (base 0) e erro 500: nenhum chip, nenhum toast/erro", async () => {
      await novoDoZero(cdp, porta);
      await cdp.evaluate(`F.sugestoesPorCat = { MLB2: { ok: true, categoria: "MLB2", base: 0, campos: {} } }; F.chamadas.length = 0`);
      await escolherCategoriaFones(cdp);
      await waitFor(cdp, `F.chamadas.some(function (c) { return /\\/criacao\\/sugestoes\\?/.test(c.url) && /category_id=MLB2/.test(c.url); })`, "não pediu sugestões");
      await sleep(120);
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".cam-sug, .cam-sug__chip, .cam-sug__label").length`), 0, "surgiram chips sem sugestões");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".vf-toast, .vf-toast__title")`), false, "toast inesperado em base 0");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-errors")}.hidden`), true, "erro visível em base 0");
      await cdp.evaluate(`F.sugestoesErro = true`);
      await digitar(cdp, "#cam-category-q", "caneca");
      await clicar(cdp, "#cam-category-search");
      await waitFor(cdp, q('.cam-cat-item[data-id="MLB3"]'), "sem MLB3");
      await clicar(cdp, '.cam-cat-item[data-id="MLB3"]');
      await waitFor(cdp, `F.chamadas.some(function (c) { return /\\/criacao\\/sugestoes\\?/.test(c.url) && /category_id=MLB3/.test(c.url); })`, "não pediu sugestões no erro");
      await sleep(120);
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".cam-sug, .cam-sug__chip, .cam-sug__label").length`), 0, "surgiram chips no erro 500");
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".vf-toast, .vf-toast__title")`), false, "toast inesperado no erro 500");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-errors")}.hidden`), true, "erro visível no erro 500");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-conflict")}.hidden`), true, "conflito visível no erro 500");
    });

    await check("SG6 — valor com HTML aparece como texto literal e não executa script", async () => {
      await novoDoZero(cdp, porta);
      await cdp.evaluate(`delete window.__xss; F.sugestoesPorCat = { MLB2: { ok: true, categoria: "MLB2", base: 2, campos: { atributos: { BRAND: [{ value_id: null, value_name: "<img src=x onerror=window.__xss=1>", n: 2 }] } } } }; F.chamadas.length = 0`);
      await escolherCategoriaFones(cdp);
      await waitFor(cdp, `document.querySelector('.cam-attr-field[data-attr-id="BRAND"] .cam-sug__chip')`, "chip XSS não apareceu");
      await sleep(150);
      assert.strictEqual(await cdp.evaluate(`typeof window.__xss === "undefined"`), true, "script inline executou");
      assert.strictEqual(await cdp.evaluate(`document.querySelector(".cam-sug img") === null`), true, "HTML virou elemento img");
      const txt = await cdp.evaluate(`document.querySelector('.cam-attr-field[data-attr-id="BRAND"] .cam-sug__chip').textContent`);
      assert.strictEqual(txt, "<img src=x onerror=window.__xss=1> · 2×");
      assert.ok(await cdp.evaluate(`document.querySelector('.cam-attr-field[data-attr-id="BRAND"] .cam-sug__chip').innerHTML.indexOf("&lt;img") >= 0`), "não apareceu escapado no innerHTML");
    });

    await check("SG7 — abrir rascunho com categoria busca sugestões com o próprio id e não preenche nada sem clique", async () => {
      await abrir(cdp, porta);
      await escolherCliente(cdp);
      await cdp.evaluate(`F.sugestoesPorCat = { MLB1: ${JSON.stringify({
        ok: true, categoria: "MLB1", base: 7,
        campos: {
          condition: [{ valor: "used", n: 4 }],
          listing_type_id: [{ valor: "gold_special", n: 6 }, { valor: "gold_pro", n: 2 }],
          embalagem: [{ altura: 5, largura: 10, comprimento: 15, peso: 0.2, n: 3 }],
          atributos: {
            BRAND: [{ value_id: null, value_name: "Outra Marca", n: 5 }],
            MODEL: [{ value_id: null, value_name: "M2", n: 2 }],
          },
        },
      })} }; F.chamadas.length = 0`);
      await clicar(cdp, '.cam-rasc-abrir[data-id="1"]');
      await waitFor(cdp, `!${q("#cam-editor")}.hidden && ${q("#cam-attr-BRAND")}`, "rascunho 1 não abriu");
      await waitFor(cdp, `document.querySelector('.cam-attr-field[data-attr-id="BRAND"] .cam-sug__chip')`, "sugestões do rascunho não chegaram");
      const chamadas = await cdp.evaluate(`F.chamadas.filter(function (c) { return /\\/criacao\\/sugestoes\\?/.test(c.url); })`);
      assert.strictEqual(chamadas.length, 1, "deveria pedir sugestões uma vez");
      const params = new URL("http://x" + chamadas[0].url).searchParams;
      assert.strictEqual(chamadas[0].metodo, "GET");
      assert.strictEqual(params.get("clienteSlug"), "loja");
      assert.strictEqual(params.get("category_id"), "MLB1");
      assert.strictEqual(params.get("rascunho"), "1");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-condition")}.value`), "new", "condição foi preenchida sozinha");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-lt-gold_pro")}.checked`), true, "tipo foi preenchido sozinho");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-attr-BRAND")}.value`), "Stanley", "atributo foi preenchido sozinho");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-frete-comprador")}.checked`), true, "frete foi preenchido sozinho");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-st-WARRANTY_TYPE")}.value`), "", "garantia foi preenchida sozinha");
      assert.strictEqual(await cdp.evaluate(`${q("#cam-embalagem-comprimento")}.value`), "", "embalagem foi preenchida sozinha");
      const txt = await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-sug__chip")).map(function (b) { return b.textContent; }).join(" | ")`);
      assert.match(txt, /Usado · 4×/);
      assert.match(txt, /Clássico · 6×/);
      assert.match(txt, /Outra Marca · 5×/);
      assert.match(txt, /15 × 10 × 5 cm · 0,2 kg · 3×/);
    });

    await check("CF1 — botão 'Copiar fotos de…' só com 2+ variações e some ao sobrar 1", async () => {
      const r1 = rascunhoVariacoes(60, [varCom("Preto", [fotoSrc("https://img.test/cf1-a.jpg")])]);
      await abrirRascunhoVariacoes(cdp, porta, r1);
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".cam-var-copiar").length`), 0, "botão apareceu com 1 variação");
      const r2 = rascunhoVariacoes(61, [
        varCom("Preto", [fotoSrc("https://img.test/cf1-b.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf1-c.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, r2);
      const info = await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-var-copiar")).map(function (b) {
        return { texto: b.textContent, type: b.getAttribute("type"), classes: b.className, idx: b.getAttribute("data-idx") };
      })`);
      assert.strictEqual(info.length, 2, "deveria ter um botão por card");
      info.forEach((b, i) => {
        assert.strictEqual(b.texto, "Copiar fotos de…");
        assert.strictEqual(b.type, "button");
        assert.ok(/\bvf-btn\b/.test(b.classes) && /\bvf-btn--ghost\b/.test(b.classes) && /\bvf-btn--sm\b/.test(b.classes) && /\bcam-var-copiar\b/.test(b.classes), "classes erradas: " + b.classes);
        assert.strictEqual(b.idx, String(i));
      });
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-remove');
      await waitFor(cdp, `document.querySelectorAll(".cam-var-card").length === 1`, "não removeu");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".cam-var-copiar").length`), 0, "botão ficou com 1 variação");
    });

    await check("CF2 — popover lista só as outras, na ordem, com rótulo, contagem, singular e sem fotos", async () => {
      const r = rascunhoVariacoes(62, [
        varCom("Preto", [fotoId("A1"), fotoSrc("https://img.test/a2.jpg")]),
        varCom("", [fotoSrc("https://img.test/b1.jpg")]),
        varCom("Azul", []),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, r);
      await digitar(cdp, '.cam-var-card[data-idx="0"] .cam-var-attr[data-attr="COLOR"]', "Verde");
      await clicar(cdp, '.cam-var-card[data-idx="2"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu");
      const aberto = await cdp.evaluate(`(function () {
        var menu = document.querySelector(".cam-var-copiar-menu");
        var btn = document.querySelector('.cam-var-card[data-idx="2"] .cam-var-copiar');
        var ops = Array.prototype.slice.call(menu.querySelectorAll(".cam-var-copiar-op"));
        return {
          id: menu.id,
          role: menu.getAttribute("role"),
          label: menu.getAttribute("aria-label"),
          expanded: btn.getAttribute("aria-expanded"),
          controls: btn.getAttribute("aria-controls"),
          opIds: ops.map(function (o) { return o.getAttribute("data-origem"); }),
          texts: ops.map(function (o) { return o.textContent; }),
          disabled: ops.map(function (o) { return o.disabled; }),
          foco: document.activeElement === ops[0]
        };
      })()`);
      assert.strictEqual(aberto.role, "group");
      assert.strictEqual(aberto.label, "Copiar fotos de");
      assert.strictEqual(aberto.expanded, "true");
      assert.strictEqual(aberto.controls, aberto.id);
      assert.deepStrictEqual(aberto.opIds, ["0", "1"]);
      assert.deepStrictEqual(aberto.texts, ["Verde · 2 fotos", "Variação 2 · 1 foto"]);
      assert.deepStrictEqual(aberto.disabled, [false, false]);
      assert.strictEqual(aberto.foco, true, "foco não foi para a primeira opção");
      await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "Esc não fechou");
      await clicar(cdp, '.cam-var-card[data-idx="0"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu no card 0");
      const ops2 = await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-var-copiar-menu .cam-var-copiar-op")).map(function (o) { return { origem: o.getAttribute("data-origem"), texto: o.textContent, disabled: o.disabled }; })`);
      assert.deepStrictEqual(ops2, [
        { origem: "1", texto: "Variação 2 · 1 foto", disabled: false },
        { origem: "2", texto: "Azul · sem fotos", disabled: true },
      ]);
      await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    });

    await check("CF3 — sem outra com fotos: botão desabilitado com title; upload habilita sem re-render; remover desabilita", async () => {
      usarRealImagens = true;
      try {
        const r = rascunhoVariacoes(63, [
          varCom("Preto", [fotoSrc("https://img.test/cf3-a.jpg")]),
          varCom("Azul", []),
        ]);
        await abrirRascunhoVariacoes(cdp, porta, r);
        await waitFor(cdp, `document.querySelector('.cam-var-card[data-idx="1"] .pif-drop')`, "componente real não montou");
        const estado = await cdp.evaluate(`(function () {
          var b0 = document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar');
          var b1 = document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar');
          return { d0: b0.disabled, t0: b0.getAttribute("title"), d1: b1.disabled };
        })()`);
        assert.strictEqual(estado.d0, true, "card 0 deveria estar desabilitado (outra sem fotos)");
        assert.strictEqual(estado.t0, "Nenhuma outra variação tem fotos");
        assert.strictEqual(estado.d1, false, "card 1 deveria estar habilitado");
        await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="0"]').__marca = 1`);
        await soltarArquivo(cdp, '.cam-var-card[data-idx="1"] .pif-drop', "cf3.png");
        await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "POST" && c.url.indexOf("/fotos?") >= 0; })`, "upload não chamado");
        await waitFor(cdp, `!document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar').disabled`, "botão não habilitou depois do upload");
        assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="0"]').__marca === 1`), true, "a tela foi re-renderizada");
        assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar').getAttribute("title")`), null);
        await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="1"] .pif-item--photo button[data-action="remove"]').click()`);
        await waitFor(cdp, `document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar').disabled`, "botão não desabilitou depois de remover");
        assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar').getAttribute("title")`), "Nenhuma outra variação tem fotos");
      } finally { usarRealImagens = false; }
    });

    await check("CF4 — destino vazio copia sem confirmar, na ordem, com cópia independente e um único PUT", async () => {
      const r = rascunhoVariacoes(64, [
        varCom("Preto", [fotoId("P1"), fotoSrc("https://img.test/s1.jpg")]),
        varCom("Azul", []),
      ]);
      const n = await abrirRascunhoVariacoes(cdp, porta, r);
      await cdp.evaluate(`window.__conf = 0; VF.confirm = function () { window.__conf += 1; return Promise.resolve(true); }`);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `F.chamadas.filter(c => c.metodo === "PUT").length > ${n}`, "cópia não salvou");
      await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title")).some(function (t) { return t.textContent === "Fotos copiadas de Preto"; })`, "toast da cópia não apareceu");
      assert.strictEqual(await cdp.evaluate(`window.__conf`), 0, "pediu confirmação com destino vazio");
      const esperado = [
        { id: "P1", url: "https://img.test/p1.jpg" },
        { source: "https://img.test/s1.jpg" },
      ];
      assert.deepStrictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll('.cam-var-card[data-idx="1"] .cam-fake-foto img')).map(function (i) { return i.getAttribute("src"); })`), ["https://img.test/p1.jpg", "https://img.test/s1.jpg"]);
      const put = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
      assert.deepStrictEqual(put[1].pictures, esperado, "fotos do destino fora de ordem ou tipo");
      assert.deepStrictEqual(put[0].pictures, esperado, "origem mudou");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar')`), true, "foco não voltou ao botão do destino");
      await sleep(1500);
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), n + 1, "mais de um PUT para a cópia");
    });

    await check("CF5 — cópia independente no componente real: editar o destino não mexe na origem e vice-versa", async () => {
      usarRealImagens = true;
      try {
        const r = rascunhoVariacoes(65, [
          varCom("Preto", [fotoSrc("https://img.test/o1.jpg"), fotoSrc("https://img.test/o2.jpg")]),
          varCom("Azul", []),
        ]);
        let n = await abrirRascunhoVariacoes(cdp, porta, r);
        await waitFor(cdp, `document.querySelector('.cam-var-card[data-idx="1"] .pif-drop')`, "componente real não montou");
        await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
        await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
        await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
        await waitFor(cdp, `${puts}.length > ${n}`, "cópia não salvou");
        n = await cdp.evaluate(`${puts}.length`);
        await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="1"] .pif-item--photo button[data-action="remove"]').click()`);
        await waitFor(cdp, `${puts}.length > ${n}`, "remoção no destino não salvou");
        let v = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
        assert.deepStrictEqual(v[0].pictures, [{ source: "https://img.test/o1.jpg" }, { source: "https://img.test/o2.jpg" }], "origem foi afetada pelo destino");
        assert.deepStrictEqual(v[1].pictures, [{ source: "https://img.test/o2.jpg" }], "destino errado depois de remover");
        assert.strictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll('.cam-var-card[data-idx="0"] .pif-item--photo .pif-thumb img')).map(function (i) { return i.getAttribute("src"); }).join(",")`), "https://img.test/o1.jpg,https://img.test/o2.jpg", "origem mudou na tela");
        n = await cdp.evaluate(`${puts}.length`);
        await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="0"] .pif-item--photo button[data-action="right"]').click()`);
        await waitFor(cdp, `${puts}.length > ${n}`, "reordenação na origem não salvou");
        v = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
        assert.deepStrictEqual(v[0].pictures, [{ source: "https://img.test/o2.jpg" }, { source: "https://img.test/o1.jpg" }], "origem não reordenou");
        assert.deepStrictEqual(v[1].pictures, [{ source: "https://img.test/o2.jpg" }], "destino foi afetado pela origem");
      } finally { usarRealImagens = false; }
    });

    await check("CF6 — destino com fotos: uma confirmação com a mensagem exata; cancelar não muda nada; confirmar substitui", async () => {
      const r = rascunhoVariacoes(66, [
        varCom("Preto", [fotoSrc("https://img.test/cf6-o1.jpg"), fotoSrc("https://img.test/cf6-o2.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf6-d1.jpg")], { picture_ids: ["IDDEST"] }),
      ]);
      let n = await abrirRascunhoVariacoes(cdp, porta, r);
      await cdp.evaluate(`window.__confChamadas = []; window.__confResp = false; VF.confirm = function (o) { window.__confChamadas.push(o); return Promise.resolve(window.__confResp); }`);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `window.__confChamadas.length === 1`, "confirmação não apareceu");
      const conf = await cdp.evaluate(`window.__confChamadas[0]`);
      assert.deepStrictEqual(conf, { title: "Substituir fotos?", message: "Substituir as 1 foto(s) desta variação pelas da escolhida?", confirmLabel: "Substituir", cancelLabel: "Manter" });
      await sleep(1600);
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), n, "cancelar gerou PUT");
      assert.deepStrictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll('.cam-var-card[data-idx="1"] .cam-fake-foto img')).map(function (i) { return i.getAttribute("src"); })`), ["https://img.test/cf6-d1.jpg"], "cancelar mudou as fotos");
      await digitar(cdp, "#cam-price", "55");
      await waitFor(cdp, `${puts}.length > ${n}`, "edição após cancelar não salvou");
      let v = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
      assert.deepStrictEqual(v[1].picture_ids, ["IDDEST"], "cancelar limpou picture_ids");
      assert.deepStrictEqual(v[1].pictures, [{ source: "https://img.test/cf6-d1.jpg" }], "cancelar mudou fotos no PUT");
      n = await cdp.evaluate(`${puts}.length`);
      await cdp.evaluate(`window.__confResp = true`);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu de novo");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `window.__confChamadas.length === 2`, "segunda confirmação não apareceu");
      await waitFor(cdp, `${puts}.length > ${n}`, "confirmar não salvou");
      v = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
      assert.deepStrictEqual(v[1].pictures, [{ source: "https://img.test/cf6-o1.jpg" }, { source: "https://img.test/cf6-o2.jpg" }], "confirmar não substituiu");
      assert.strictEqual(v[1].picture_ids, undefined, "destino manteve picture_ids");
      assert.strictEqual(await cdp.evaluate(`window.__confChamadas.length`), 2, "mais de uma confirmação por cópia");
    });

    await check("CF7 — picture_ids: cópia zera no destino, mantém na origem e não volta ao remover as fotos", async () => {
      usarRealImagens = true;
      try {
        const r = rascunhoVariacoes(67, [
          varCom("Preto", [fotoSrc("https://img.test/cf7-o1.jpg"), fotoSrc("https://img.test/cf7-o2.jpg")], { picture_ids: ["ORIG1", "ORIG2"] }),
          varCom("Azul", [fotoSrc("https://img.test/cf7-d1.jpg")], { picture_ids: ["DEST1"] }),
        ]);
        let n = await abrirRascunhoVariacoes(cdp, porta, r);
        await cdp.evaluate(`VF.confirm = function () { return Promise.resolve(true); }`);
        await waitFor(cdp, `document.querySelector('.cam-var-card[data-idx="1"] .pif-drop')`, "componente real não montou");
        await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
        await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
        await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
        await waitFor(cdp, `${puts}.length > ${n}`, "cópia não salvou");
        let v = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
        assert.strictEqual(v[1].picture_ids, undefined, "destino manteve picture_ids no PUT");
        assert.deepStrictEqual(v[1].pictures, [{ source: "https://img.test/cf7-o1.jpg" }, { source: "https://img.test/cf7-o2.jpg" }]);
        assert.deepStrictEqual(v[0].picture_ids, ["ORIG1", "ORIG2"], "origem perdeu picture_ids");
        assert.deepStrictEqual(v[0].pictures, [{ source: "https://img.test/cf7-o1.jpg" }, { source: "https://img.test/cf7-o2.jpg" }], "origem mudou");
        n = await cdp.evaluate(`${puts}.length`);
        for (let i = 0; i < 2; i++) {
          await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="1"] .pif-item--photo button[data-action="remove"]').click()`);
          await sleep(60);
        }
        await waitFor(cdp, `${puts}.length > ${n}`, "remover fotos do destino não salvou");
        await sleep(150);
        v = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
        assert.strictEqual(v[1].picture_ids, undefined, "picture_ids antigas voltaram ao remover");
        assert.strictEqual(v[1].pictures, undefined, "destino ainda tem pictures");
        assert.deepStrictEqual(v[0].picture_ids, ["ORIG1", "ORIG2"], "origem perdeu picture_ids depois");
      } finally { usarRealImagens = false; }
    });

    await check("CF8 — rótulo com HTML aparece literal no popover e no toast e não executa", async () => {
      const mal = '<img src=x onerror=window.__xss=1>';
      const r = rascunhoVariacoes(68, [
        varCom(mal, [fotoSrc("https://img.test/cf8.jpg")]),
        varCom("Azul", []),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, r);
      await cdp.evaluate(`delete window.__xss`);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu .cam-var-copiar-op")`, "popover não abriu");
      const menu = await cdp.evaluate(`(function () {
        var menu = document.querySelector(".cam-var-copiar-menu");
        var op = menu.querySelector(".cam-var-copiar-op");
        return { texto: op.textContent, imgs: menu.querySelectorAll("img").length, html: op.innerHTML };
      })()`);
      assert.strictEqual(menu.texto, mal + " · 1 foto");
      assert.strictEqual(menu.imgs, 0, "HTML virou elemento no popover");
      assert.ok(menu.html.indexOf("&lt;img") >= 0, "não apareceu escapado no innerHTML");
      assert.strictEqual(await cdp.evaluate(`typeof window.__xss === "undefined"`), true, "script executou no popover");
      const n = await cdp.evaluate(`${puts}.length`);
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `${puts}.length > ${n}`, "cópia não salvou");
      await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title")).some(function (t) { return t.textContent === ${JSON.stringify("Fotos copiadas de " + mal)}; })`, "toast literal não apareceu");
      const toast = await cdp.evaluate(`(function () {
        var t = Array.prototype.slice.call(document.querySelectorAll(".vf-toast")).find(function (x) { return x.textContent.indexOf("Fotos copiadas de") >= 0; });
        return { imgs: t ? t.querySelectorAll("img").length : -1, texto: t ? t.querySelector(".vf-toast__title").textContent : "" };
      })()`);
      assert.strictEqual(toast.texto, "Fotos copiadas de " + mal);
      assert.strictEqual(toast.imgs, 0, "HTML virou elemento no toast");
      assert.strictEqual(await cdp.evaluate(`typeof window.__xss === "undefined"`), true, "script executou no toast");
    });

    await check("CF9 — origem com 12 fotos: destino fica com as 10 primeiras (componente real)", async () => {
      usarRealImagens = true;
      try {
        const doze = [];
        for (let i = 1; i <= 12; i++) doze.push(fotoSrc("https://img.test/cf9-" + i + ".jpg"));
        const r = rascunhoVariacoes(69, [varCom("Preto", doze), varCom("Azul", [])]);
        const n = await abrirRascunhoVariacoes(cdp, porta, r);
        await waitFor(cdp, `document.querySelector('.cam-var-card[data-idx="1"] .pif-drop')`, "componente real não montou");
        await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
        await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
        await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
        await waitFor(cdp, `${puts}.length > ${n}`, "cópia não salvou");
        const v = await cdp.evaluate(`${puts}.pop().corpo.dados.variations`);
        assert.strictEqual(v[1].pictures.length, 10, "destino deveria ficar com 10 fotos");
        assert.deepStrictEqual(v[1].pictures.map((p) => p.source), doze.slice(0, 10).map((p) => p.source), "não copiou as 10 primeiras na ordem");
        assert.strictEqual(v[0].pictures.length, 12, "origem perdeu fotos");
        assert.strictEqual(await cdp.evaluate(`document.querySelectorAll('.cam-var-card[data-idx="1"] .pif-item--photo').length`), 10, "tela do destino sem 10 fotos");
      } finally { usarRealImagens = false; }
    });

    await check("CF10 — Esc devolve o foco, clique fora fecha, abrir outro fecha o primeiro e aria-expanded acompanha", async () => {
      const r = rascunhoVariacoes(70, [
        varCom("Preto", [fotoSrc("https://img.test/cf10-a.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf10-b.jpg")]),
        varCom("Verde", [fotoSrc("https://img.test/cf10-c.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, r);
      await clicar(cdp, '.cam-var-card[data-idx="0"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-copiar-op[data-origem="1"]')`), true, "foco não foi para a 1ª opção");
      await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "Esc não fechou");
      assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar').getAttribute("aria-expanded")`), "false");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar')`), true, "foco não voltou ao botão");
      await clicar(cdp, '.cam-var-card[data-idx="0"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu de novo");
      await cdp.evaluate(`document.querySelector("#cam-ed-title").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
      await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "clique fora não fechou");
      await clicar(cdp, '.cam-var-card[data-idx="0"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu");
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu") && document.querySelector(".cam-var-copiar-menu").querySelector('.cam-var-copiar-op[data-origem="0"]')`, "não abriu o segundo");
      const estado = await cdp.evaluate(`(function () {
        var menus = document.querySelectorAll(".cam-var-copiar-menu");
        var b0 = document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar');
        var b1 = document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar');
        return { menus: menus.length, b0: b0.getAttribute("aria-expanded"), b1: b1.getAttribute("aria-expanded"),
          origens: Array.prototype.slice.call(menus[0].querySelectorAll(".cam-var-copiar-op")).map(function (o) { return o.getAttribute("data-origem"); }) };
      })()`);
      assert.strictEqual(estado.menus, 1, "mais de um popover aberto");
      assert.strictEqual(estado.b0, "false");
      assert.strictEqual(estado.b1, "true");
      assert.deepStrictEqual(estado.origens, ["0", "2"]);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "novo clique no botão não fechou");
      assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar').getAttribute("aria-expanded")`), "false");
    });

    await check("CF11 — upload em andamento no destino e na origem: avisa e não copia", async () => {
      const r = rascunhoVariacoes(71, [
        varCom("Preto", [fotoSrc("https://img.test/cf11-o.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf11-d.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, r);
      await cdp.evaluate(`window.__conf = 0; VF.confirm = function () { window.__conf += 1; return Promise.resolve(true); }`);
      await cdp.evaluate(`F.atrasoFotos = 1500`);
      await soltarArquivo(cdp, '.cam-var-card[data-idx="1"] .cam-var-fotos-box .cam-drop-zone', "cf11-dest.png");
      await waitFor(cdp, `F.chamadas.some(function (c) { return c.metodo === "POST" && c.url.indexOf("/fotos?") >= 0; })`, "upload do destino não começou");
      const nPutAntes = await cdp.evaluate(`${puts}.length`);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title")).some(function (t) { return t.textContent === "Aguarde o envio das fotos terminar."; })`, "aviso não apareceu (destino)");
      assert.strictEqual(await cdp.evaluate(`window.__conf`), 0, "confirmou com upload em andamento no destino");
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), nPutAntes, "copiou durante upload no destino");
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll('.cam-var-card[data-idx="1"] .cam-fake-foto').length`), 1, "destino mudou durante upload");
      await waitFor(cdp, `${puts}.length > ${nPutAntes}`, "upload do destino não salvou");
      await sleep(100);
      await cdp.evaluate(`document.querySelectorAll(".vf-toast").forEach(function (t) { t.remove(); })`);
      const postAntes = await cdp.evaluate(`F.chamadas.filter(function (c) { return c.metodo === "POST" && c.url.indexOf("/fotos?") >= 0; }).length`);
      await soltarArquivo(cdp, '.cam-var-card[data-idx="0"] .cam-var-fotos-box .cam-drop-zone', "cf11-orig.png");
      await waitFor(cdp, `F.chamadas.filter(function (c) { return c.metodo === "POST" && c.url.indexOf("/fotos?") >= 0; }).length > ${postAntes}`, "upload da origem não começou");
      const nPutAntes2 = await cdp.evaluate(`${puts}.length`);
      const fotosDestAntes = await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll('.cam-var-card[data-idx="1"] .cam-fake-foto img')).map(function (i) { return i.getAttribute("src"); })`);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu (origem ocupada)");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title")).some(function (t) { return t.textContent === "Aguarde o envio das fotos terminar."; })`, "aviso não apareceu (origem)");
      assert.strictEqual(await cdp.evaluate(`window.__conf`), 0, "confirmou com upload em andamento na origem");
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), nPutAntes2, "copiou durante upload na origem");
      assert.deepStrictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll('.cam-var-card[data-idx="1"] .cam-fake-foto img')).map(function (i) { return i.getAttribute("src"); })`), fotosDestAntes, "destino mudou durante upload na origem");
      await waitFor(cdp, `${puts}.length > ${nPutAntes2}`, "upload da origem não salvou");
    });

    await check("CF12 — publicado sem botão; conflito fecha o popover e some; recarregar traz de volta; mudança durante a confirmação não copia", async () => {
      const rPub = rascunhoVariacoes(72, [
        varCom("Preto", [fotoSrc("https://img.test/cf12-pub-a.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf12-pub-b.jpg")]),
      ]);
      rPub.status = "publicado";
      await abrirRascunhoVariacoes(cdp, porta, rPub, false);
      assert.strictEqual(await cdp.evaluate(`document.querySelectorAll(".cam-var-card").length`), 2, "publicado não mostrou os cards");
      assert.strictEqual(await cdp.evaluate(visivel(".cam-var-copiar")), false, "botão visível em publicado");
      assert.strictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-var-copiar")).every(function (b) { return b.hidden; })`), true, "botão não oculto em publicado");

      const rC = rascunhoVariacoes(73, [
        varCom("Preto", [fotoSrc("https://img.test/cf12-ca.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf12-cb.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, rC);
      await clicar(cdp, '.cam-var-card[data-idx="0"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu antes do conflito");
      await cdp.evaluate(`F.conflito = true`);
      await digitar(cdp, "#cam-price", "51");
      await waitFor(cdp, visivel("#cam-conflict"), "conflito não apareceu");
      await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "popover não fechou no conflito");
      assert.strictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-var-copiar")).every(function (b) { return b.hidden; })`), true, "botão não sumiu no conflito");
      await cdp.evaluate(`F.conflito = false`);
      await clicar(cdp, "#cam-conflict-reload");
      await waitFor(cdp, `${q("#cam-conflict")}.hidden && document.querySelectorAll(".cam-var-copiar").length === 2 && !document.querySelector(".cam-var-copiar").hidden && !document.querySelector(".cam-var-copiar").disabled`, "recarregar não trouxe os botões de volta");

      const rD = rascunhoVariacoes(74, [
        varCom("Preto", [fotoSrc("https://img.test/cf12-o.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf12-d.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, rD);
      await cdp.evaluate(`window.__confResolve = null; VF.confirm = function () { return new Promise(function (res) { window.__confResolve = res; }); }`);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `typeof window.__confResolve === "function"`, "confirmação não abriu");
      await cdp.evaluate(`F.conflito = true`);
      await digitar(cdp, "#cam-price", "52");
      await waitFor(cdp, visivel("#cam-conflict"), "conflito durante confirmação não apareceu");
      await cdp.evaluate(`window.__confResolve(true)`);
      await sleep(250);
      assert.deepStrictEqual(await cdp.evaluate(`F.db[74].dados.variations[1].pictures`), [{ source: "https://img.test/cf12-d.jpg" }], "copiou depois do conflito");
      assert.deepStrictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll('.cam-var-card[data-idx="1"] .cam-fake-foto img')).map(function (i) { return i.getAttribute("src"); })`), ["https://img.test/cf12-d.jpg"], "tela mudou depois do conflito");
      assert.strictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title")).some(function (t) { return t.textContent.indexOf("Fotos copiadas de") === 0; })`), false, "deu toast de cópia após conflito");

      const rE = rascunhoVariacoes(75, [
        varCom("Preto", [fotoSrc("https://img.test/cf12-po.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf12-pd.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, rE);
      await waitFor(cdp, `!${q("#cam-publish")}.disabled`, "publicar não habilitou");
      await cdp.evaluate(`window.__confResolve = null; VF.confirm = function () { return new Promise(function (res) { window.__confResolve = res; }); }`);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `typeof window.__confResolve === "function"`, "confirmação não abriu");
      await clicar(cdp, "#cam-publish");
      await waitFor(cdp, `${q("#cam-success")} && !${q("#cam-success")}.hidden`, "publicação não concluiu");
      await cdp.evaluate(`window.__confResolve(true)`);
      await sleep(250);
      assert.deepStrictEqual(await cdp.evaluate(`F.db[75].dados.variations[1].pictures`), [{ source: "https://img.test/cf12-pd.jpg" }], "copiou depois de publicar");
      assert.strictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".cam-var-copiar")).every(function (b) { return b.hidden; })`), true, "botões visíveis após publicar");
      assert.strictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll(".vf-toast__title")).some(function (t) { return t.textContent.indexOf("Fotos copiadas de") === 0; })`), false, "deu toast de cópia após publicar");
    });

    await check("CF13 — SELLER_PACKAGE_* do rascunho continua no PUT gerado pela cópia", async () => {
      const attrs = [
        { id: "BRAND", value_name: "Marca X" },
        { id: "MODEL", value_name: "M1" },
        { id: "SELLER_PACKAGE_LENGTH", value_name: "20 cm", value_struct: { number: 20, unit: "cm" } },
        { id: "SELLER_PACKAGE_WIDTH", value_name: "15 cm", value_struct: { number: 15, unit: "cm" } },
        { id: "SELLER_PACKAGE_HEIGHT", value_name: "10 cm", value_struct: { number: 10, unit: "cm" } },
        { id: "SELLER_PACKAGE_WEIGHT", value_name: "300 g", value_struct: { number: 300, unit: "g" } },
      ];
      const r = rascunhoVariacoes(76, [
        varCom("Preto", [fotoSrc("https://img.test/cf13-o.jpg")]),
        varCom("Azul", []),
      ], { attributes: attrs });
      const n = await abrirRascunhoVariacoes(cdp, porta, r);
      await waitFor(cdp, `${q("#cam-embalagem-comprimento")}.value === "20" && ${q("#cam-embalagem-peso")}.value === "0.3"`, "medidas não carregaram");
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `${puts}.length > ${n}`, "cópia não salvou");
      const attrsPut = await cdp.evaluate(`${puts}.pop().corpo.dados.attributes`);
      const porId = {};
      attrsPut.forEach((a) => { if (a && a.id) porId[a.id] = a; });
      assert.ok(porId.SELLER_PACKAGE_LENGTH && porId.SELLER_PACKAGE_LENGTH.value_struct && porId.SELLER_PACKAGE_LENGTH.value_struct.number === 20, "comprimento perdido: " + JSON.stringify(porId.SELLER_PACKAGE_LENGTH));
      assert.ok(porId.SELLER_PACKAGE_WIDTH && porId.SELLER_PACKAGE_WIDTH.value_struct && porId.SELLER_PACKAGE_WIDTH.value_struct.number === 15, "largura perdida");
      assert.ok(porId.SELLER_PACKAGE_HEIGHT && porId.SELLER_PACKAGE_HEIGHT.value_struct && porId.SELLER_PACKAGE_HEIGHT.value_struct.number === 10, "altura perdida");
      assert.ok(porId.SELLER_PACKAGE_WEIGHT && porId.SELLER_PACKAGE_WEIGHT.value_struct && porId.SELLER_PACKAGE_WEIGHT.value_struct.number === 300, "peso perdido: " + JSON.stringify(porId.SELLER_PACKAGE_WEIGHT));
    });

    await check("CF14 — popover em 1024px e 390px: sem rolagem horizontal, dentro da viewport e sem corte/cobertura", async () => {
      const r = rascunhoVariacoes(77, [
        varCom("Preto acetinado com detalhes dourados e tampa de rosca reforçada", [fotoSrc("https://img.test/cf14-a.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf14-b.jpg")]),
        varCom("Verde escuro", [fotoSrc("https://img.test/cf14-c.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, r);
      try {
        for (const vp of [{ width: 1024, height: 800, mobile: false }, { width: 390, height: 844, mobile: true }]) {
          await cdp.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile });
          await sleep(200);
          await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar').scrollIntoView({ block: "center", behavior: "instant" })`);
          await sleep(100);
          await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
          await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu em " + vp.width);
          const m = await cdp.evaluate(`(function () {
            var menu = document.querySelector(".cam-var-copiar-menu");
            var r = menu.getBoundingClientRect();
            var ops = menu.querySelectorAll(".cam-var-copiar-op");
            var last = ops[ops.length - 1];
            var b = last.getBoundingClientRect();
            var x = b.left + b.width / 2;
            var y = b.top + b.height / 2;
            var hit = document.elementFromPoint(x, y);
            return {
              scrollW: document.documentElement.scrollWidth,
              innerW: window.innerWidth,
              left: r.left, right: r.right,
              lastLeft: b.left, lastRight: b.right, lastTop: b.top, lastBottom: b.bottom,
              hit: hit === last || (hit && last.contains(hit)),
              hitTag: hit ? hit.tagName + "." + hit.className : null,
              lastText: last.textContent
            };
          })()`);
          assert.ok(m.scrollW <= vp.width, "rolagem horizontal em " + vp.width + "px: " + m.scrollW);
          assert.ok(m.left >= 0 && m.right <= m.innerW, "popover vaza na horizontal em " + vp.width + "px: " + JSON.stringify(m));
          assert.ok(m.lastLeft >= 0 && m.lastRight <= m.innerW, "última opção fora da viewport em " + vp.width + "px");
          assert.ok(m.lastTop >= 0 && m.lastBottom <= vp.height, "última opção fora da vertical em " + vp.width + "px: " + JSON.stringify(m));
          assert.strictEqual(m.hit, true, "última opção cortada/coberta em " + vp.width + "px: " + JSON.stringify(m));
          assert.match(m.lastText, /· 1 foto/);
          await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
          await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "não fechou em " + vp.width);
        }
      } finally {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await cdp.evaluate(`sessionStorage.removeItem("fdb"); sessionStorage.removeItem("fdb-dados");`);
      }
    });

    await check("CF15 — confirmação real: cancelar e substituir devolvem o foco ao botão do destino", async () => {
      const r = rascunhoVariacoes(78, [
        varCom("Preto", [fotoSrc("https://img.test/cf15-o.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf15-d.jpg")]),
      ]);
      const n = await abrirRascunhoVariacoes(cdp, porta, r);
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `document.querySelector(".vf-modal") && document.querySelector(".vf-modal .vf-btn--ghost")`, "confirmação real não abriu");
      await cdp.evaluate(`document.querySelector(".vf-modal .vf-btn--ghost").click()`);
      await waitFor(cdp, `!document.querySelector(".vf-overlay.is-open")`, "modal não fechou (Manter)");
      await sleep(100);
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar')`), true, "foco não ficou no botão do destino após Manter");
      assert.deepStrictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll('.cam-var-card[data-idx="1"] .cam-fake-foto img')).map(function (i) { return i.getAttribute("src"); })`), ["https://img.test/cf15-d.jpg"], "Manter mudou as fotos");
      await sleep(1300);
      assert.strictEqual(await cdp.evaluate(`${puts}.length`), n, "Manter gerou PUT");
      await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector('.cam-var-copiar-op[data-origem="0"]')`, "opção não apareceu de novo");
      await clicar(cdp, '.cam-var-copiar-op[data-origem="0"]');
      await waitFor(cdp, `document.querySelector(".vf-modal .vf-btn--primary")`, "confirmação real não abriu de novo");
      await cdp.evaluate(`document.querySelector(".vf-modal .vf-btn--primary").click()`);
      await waitFor(cdp, `${puts}.length > ${n}`, "Substituir não salvou");
      await waitFor(cdp, `!document.querySelector(".vf-overlay.is-open")`, "modal não fechou (Substituir)");
      assert.deepStrictEqual(await cdp.evaluate(`Array.prototype.slice.call(document.querySelectorAll('.cam-var-card[data-idx="1"] .cam-fake-foto img')).map(function (i) { return i.getAttribute("src"); })`), ["https://img.test/cf15-o.jpg"], "Substituir não copiou");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar')`), true, "foco não ficou no botão do destino após Substituir");
    });

    await check("CF16 — Tab na última opção e Shift+Tab na primeira fecham o popover e devolvem o foco", async () => {
      const r = rascunhoVariacoes(79, [
        varCom("Preto", [fotoSrc("https://img.test/cf16-a.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf16-b.jpg")]),
        varCom("Verde", [fotoSrc("https://img.test/cf16-c.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, r);
      await clicar(cdp, '.cam-var-card[data-idx="0"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-copiar-op[data-origem="1"]')`), true, "foco não foi para a primeira opção");
      await cdp.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }))`);
      await sleep(50);
      assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".cam-var-copiar-menu")`), true, "Tab na primeira opção fechou o popover");
      await cdp.evaluate(`document.querySelector('.cam-var-copiar-op[data-origem="2"]').focus()`);
      await cdp.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }))`);
      await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "Tab na última opção não fechou");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar')`), true, "foco não voltou ao botão (Tab)");
      assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar').getAttribute("aria-expanded")`), "false");
      await clicar(cdp, '.cam-var-card[data-idx="0"] .cam-var-copiar');
      await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu de novo");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-copiar-op[data-origem="1"]')`), true, "foco não foi para a primeira opção de novo");
      await cdp.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }))`);
      await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "Shift+Tab na primeira opção não fechou");
      assert.strictEqual(await cdp.evaluate(`document.activeElement === document.querySelector('.cam-var-card[data-idx="0"] .cam-var-copiar')`), true, "foco não voltou ao botão (Shift+Tab)");
    });

    await check("CF17 — popover fecha ao rolar o botão para fora da viewport e permanece em rolagem pequena", async () => {
      const r = rascunhoVariacoes(80, [
        varCom("Preto", [fotoSrc("https://img.test/cf17-a.jpg")]),
        varCom("Azul", [fotoSrc("https://img.test/cf17-b.jpg")]),
      ]);
      await abrirRascunhoVariacoes(cdp, porta, r);
      try {
        await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar').scrollIntoView({ block: "center", behavior: "instant" })`);
        await sleep(100);
        await clicar(cdp, '.cam-var-card[data-idx="1"] .cam-var-copiar');
        await waitFor(cdp, `document.querySelector(".cam-var-copiar-menu")`, "popover não abriu");
        await cdp.evaluate(`window.scrollBy({ top: 10, behavior: "instant" })`);
        await sleep(120);
        assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".cam-var-copiar-menu")`), true, "rolagem pequena fechou o popover");
        await cdp.evaluate(`document.querySelector(".cam-var-copiar-menu").dispatchEvent(new Event("scroll"))`);
        await sleep(80);
        assert.strictEqual(await cdp.evaluate(`!!document.querySelector(".cam-var-copiar-menu")`), true, "rolagem dentro do popover fechou o popover");
        await cdp.evaluate(`window.scrollTo({ top: 0, behavior: "instant" })`);
        await waitFor(cdp, `!document.querySelector(".cam-var-copiar-menu")`, "popover não fechou com o botão fora da viewport");
        assert.strictEqual(await cdp.evaluate(`document.querySelector('.cam-var-card[data-idx="1"] .cam-var-copiar').getAttribute("aria-expanded")`), "false");
      } finally {
        await cdp.evaluate(`window.scrollTo(0, 0); sessionStorage.removeItem("fdb"); sessionStorage.removeItem("fdb-dados");`);
      }
    });

    await check("CB1 — cache-bust ?v=20261223-1 no js, no css e no DynamicAttributesForm", async () => {
      const html = fs.readFileSync(path.join(PORTAL_DIR, "criar-anuncios-meli.html"), "utf8");
      assert.ok(html.indexOf('criar-anuncios-meli.js?v=20261223-1') >= 0, "js sem cache-bust");
      assert.ok(html.indexOf('css/pages/criar-anuncios-meli-v2.css?v=20261223-1') >= 0, "css sem cache-bust");
      assert.ok(html.indexOf('components/DynamicAttributesForm.js?v=20261223-1') >= 0, "DynamicAttributesForm sem cache-bust");
    });

    await check("E1 — modo escuro troca as superfícies pelos tokens", async () => {
      const claro = await cdp.evaluate(`getComputedStyle(${q(".cam-ed-bar")}).backgroundColor`);
      await cdp.evaluate(`document.documentElement.setAttribute("data-theme", "dark")`);
      await sleep(800);
      const escuro = await cdp.evaluate(`getComputedStyle(${q(".cam-ed-bar")}).backgroundColor`);
      assert.notStrictEqual(claro, escuro);
      await foto(cdp, "upagem-escuro");
      await cdp.evaluate(`document.documentElement.removeAttribute("data-theme")`);
    });

    await check("L1 — notebook (1024px): uma coluna para o formulário, navegação em linha e nada vaza na horizontal", async () => {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 800, deviceScaleFactor: 1, mobile: false });
      await sleep(150);
      assert.ok(await cdp.evaluate(`document.documentElement.scrollWidth <= 1024`), "rolagem horizontal");
      const navTopo = await cdp.evaluate(`${q(".cam-ed-nav")}.getBoundingClientRect().top < ${q(".cam-ed-main")}.getBoundingClientRect().top`);
      assert.ok(navTopo, "navegação não foi para cima");
      await foto(cdp, "upagem-1024");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await sleep(150);
      assert.ok(await cdp.evaluate(`document.documentElement.scrollWidth <= 390`), "rolagem horizontal no celular");
      await foto(cdp, "upagem-390");
    });

    await check("Z — nenhuma exceção de JavaScript durante os fluxos", async () => {
      assert.deepStrictEqual(excecoes, []);
    });

    console.log(`\n${failures ? "RED" : "GREEN"}: ${checks - failures}/${checks} checks passaram; ${failures} falharam.`);
    if (failures) process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    server.close();
    await sleep(500);
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch (_) { /* Chrome ainda segurando arquivos */ }
  }
}
run().catch((err) => { console.error(err); process.exitCode = 1; });
