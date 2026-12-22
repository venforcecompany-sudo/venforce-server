/*
 * Cupons — tela Portal (Mercado Livre + Shopee) · Onda 2 + UI das escritas da Onda 3.
 *
 * Chrome headless de verdade, 100% offline: a página é servida deste diretório, toda
 * chamada à API de produção é interceptada (Fetch.requestPaused) e respondida com dados
 * no formato real das rotas /api/cupons (status, lista, detalhe, preparar, executar).
 * O vf-shell.js é trocado por um stub mínimo que só expõe window.VF.context e emite
 * `vf:context` — exatamente a interface que a tela consome.
 *
 * Prova: escopo/módulo; conta tiktok sem chamar API; meli com resumo, filtros (query
 * string correta), selo "Exclusivo Minha página", null→"—", nome com HTML como texto
 * (nenhum <img> criado); Shopee não liberada → aviso e 0 listas; troca de conta descarta
 * resposta antiga; flag off → nota exata, sem botões de ação e 0 POST; flag on → criar
 * (preparar → revisão → confirmar → executar 1x com idempotencyKey mesmo com 2 cliques)
 * e encerrar; 504 ESCRITA_INCERTA → aviso sem reenvio; 409 divergente volta ao formulário;
 * responsivo estreito sem rolagem horizontal.
 *
 * Rodar: node Portal/cupons-ui.test.js   (CHROME_BIN opcional)
 */
"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const PORTAL_DIR = __dirname;
const PROD_HOST = "venforce-server.onrender.com";
const CHROME = process.env.CHROME_BIN
  || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "google-chrome");

// ---------- dados no formato real de montarCupom ----------
function cupomMeli(over) {
  return Object.assign({
    marketplace: "meli",
    id: "C-MLB1001",
    nome: "Cupom de inverno",
    codigo: "INVERNO10",
    publico: "com_codigo",
    escopo: "itens",
    tipo: "valor",
    valor: 15,
    desconto_maximo: null,
    valor_minimo: 60,
    orcamento: 500,
    saldo: 320.5,
    usos: 12,
    desconto_concedido: null,
    limite_usos: null,
    inicio: "2026-12-20T15:00:00.000Z",
    fim: "2026-12-31T02:59:00.000Z",
    status_origem: "started",
    status_exibicao: "ativo",
    criado_pela_plataforma: false,
    audiencia: "todos",
    audiencia_origem: "campo",
    audiencia_bruta: null,
    exclusivo_minha_pagina: false,
    aplicacao: "codigo",
    renovacao_automatica: null,
    todos_anuncios: null,
    somente_leitura: false,
    motivo_somente_leitura: null,
    confirmacao_reforcada: false,
    acoes: ["editar", "encerrar"],
    itens_total: null,
    detalhe_completo: true,
  }, over || {});
}

const CUPOM_INVERNO = cupomMeli({ desconto_concedido: 6648 });
const CUPOM_SEGUIDORES = cupomMeli({
  id: "C-MLB1002",
  nome: '<img src=x onerror="window.__xss=1">Oferta seguidores',
  codigo: null,
  publico: "todos",
  tipo: null,
  valor: null,
  desconto_maximo: null,
  valor_minimo: null,
  orcamento: null,
  saldo: null,
  usos: null,
  limite_usos: null,
  inicio: null,
  fim: null,
  status_origem: "pending",
  status_exibicao: "agendado",
  audiencia: "seguidores",
  audiencia_origem: "nome",
  audiencia_bruta: null,
  exclusivo_minha_pagina: true,
  aplicacao: "automatica",
  somente_leitura: true,
  motivo_somente_leitura: "Cupom exclusivo: criar e gerenciar no Seller Center do marketplace.",
  acoes: [],
});
const CUPOM_ENCERRADO = cupomMeli({
  id: "C-MLB1003",
  nome: "Cupom antigo",
  codigo: "ANTIGO5",
  status_origem: "finished",
  status_exibicao: "encerrado",
  // ADENDO 4: audiência desconhecida → exclusivo null (sem selo "Exclusivo").
  audiencia: "desconhecida",
  audiencia_origem: null,
  exclusivo_minha_pagina: null,
  acoes: [],
  inicio: "2026-11-01T03:00:00.000Z",
  fim: "2026-11-30T02:59:00.000Z",
});

const CUPOM_ON_AGENDADO = cupomMeli({
  id: "C-MLBON001",
  nome: "Cupom agendado",
  codigo: "AGENDA10",
  tipo: "percentual",
  valor: 10,
  desconto_maximo: 25,
  valor_minimo: 80,
  orcamento: 300,
  saldo: 300,
  usos: 0,
  inicio: "2026-12-25T15:00:00.000Z",
  fim: "2026-12-31T02:59:00.000Z",
  status_origem: "pending",
  status_exibicao: "agendado",
  acoes: ["editar", "excluir"],
});
const CUPOM_ON_ATIVO = cupomMeli({
  id: "C-MLBON002",
  nome: "Cupom ativo",
  codigo: "ATIVO5",
  status_origem: "started",
  status_exibicao: "ativo",
  acoes: ["editar", "encerrar"],
});

const CUPOM_45 = cupomMeli({ id: "C-MLB4500", nome: "Cupom da conta 45", codigo: "CTA45", acoes: [] });
const CUPOM_46 = cupomMeli({ id: "C-MLB4600", nome: "Cupom da conta 46", codigo: "CTA46", acoes: [] });
const CUPOM_INCERTO = cupomMeli({ id: "C-MLB470", nome: "Cupom incerto", codigo: "INCERTO1", status_origem: "started", status_exibicao: "ativo", acoes: ["editar", "encerrar"] });

// Contas do ADENDO 5 (desempenho por período + exclusivo com confirmação reforçada).
const CUPOM_6300311 = cupomMeli({
  id: "C-MLB6300311", nome: "Cupom digitos", codigo: "DIGITOS", desconto_concedido: 120.5, usos: 30,
  orcamento: 300, saldo: 179.5, acoes: [],
});
const CUPOM_8001 = cupomMeli({
  id: "C-MLB8001", nome: "Cupom exato", codigo: "EXATO", desconto_concedido: 50, usos: 5,
  orcamento: 150, saldo: 100, acoes: [],
});
const CUPOM_8002 = cupomMeli({
  id: "C-MLB8002", nome: "Cupom zero", codigo: "ZERO", desconto_concedido: null, usos: null,
  orcamento: null, saldo: null, acoes: [],
});
const CUPOM_6300311_AMB = cupomMeli({
  id: "C-ABC6300311", nome: "Cupom ambiguo", codigo: "AMBIG", desconto_concedido: null, usos: null,
  acoes: [],
});
const CUPOM_49 = cupomMeli({
  id: "C-MLB4900", nome: "Cupom erro desempenho", codigo: "ERRO49", desconto_concedido: 100, usos: 3, acoes: [],
});
const CUPOM_5000 = cupomMeli({
  id: "C-MLB5000", nome: "Cupom corrida", codigo: "CORRIDA", desconto_concedido: 10, usos: 1, acoes: [],
});
const CUPOM_PERIODO_NULO = cupomMeli({
  id: "C-MLB5500", nome: "Cupom parcial nulo", codigo: "PARCIAL55", desconto_concedido: 30, usos: 3, acoes: [],
});
const CUPOM_SHOPEE = cupomMeli({
  marketplace: "shopee", id: "SHP-001", nome: "Voucher Shopee", codigo: "SHOPEE10",
  desconto_concedido: 20, usos: 5, status_origem: "started", status_exibicao: "ativo",
  audiencia: "todos", aplicacao: "codigo", exclusivo_minha_pagina: false, acoes: [],
});
const CUPOM_EXCLUSIVO = cupomMeli({
  id: "C-MLBEXC01", nome: "Cupom seguidores", codigo: "SEGUE10",
  status_origem: "started", status_exibicao: "ativo",
  audiencia: "seguidores", audiencia_origem: "campo",
  exclusivo_minha_pagina: true, criado_pela_plataforma: false,
  desconto_concedido: 300, usos: 10, orcamento: 1000, saldo: 700,
  renovacao_automatica: true, aplicacao: "automatica",
  somente_leitura: false, motivo_somente_leitura: null,
  confirmacao_reforcada: true, acoes: ["editar", "encerrar"],
});

const NOMES = {
  41: "Meli Flag Off", 42: "Meli Flag On", 43: "Shopee Bloqueada", 44: "TikTok",
  45: "Meli Lenta", 46: "Meli Rápida", 47: "Meli Incerta", 48: "Meli Desempenho",
  49: "Meli Erro Desempenho", 50: "Meli Corrida", 51: "Shopee Liberada", 53: "Meli Exclusivo", 54: "Meli Associação Ambígua",
  55: "Meli Parcial Nula",
};

const ESCRITA = {
  campos_criar: ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "orcamento", "limite_usos", "inicio", "fim"],
  campos_editaveis: {
    agendado: ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "orcamento", "limite_usos", "inicio", "fim"],
    ativo: ["nome", "fim", "orcamento"],
  },
};

const CONTAS = {
  41: { marketplace: "meli", flagOn: false, cupons: [CUPOM_INVERNO, CUPOM_SEGUIDORES, CUPOM_ENCERRADO], avisos: ["1 cupom sem detalhe", '<img src=x onerror="window.__xssLista=1">Aviso lista com HTML'], truncado: true },
  42: { marketplace: "meli", flagOn: true, cupons: [CUPOM_ON_AGENDADO, CUPOM_ON_ATIVO], avisos: [], truncado: false },
  43: {
    marketplace: "shopee",
    statusFixo: {
      ok: true, clienteContaId: 43, marketplace: "shopee", suportado: true, pronto: false,
      code: "SHOPEE_VOUCHER_NAO_LIBERADO",
      mensagem: "Cupons Shopee ainda não liberados.",
      dica: "O gateway de IP fixo ainda não libera o módulo voucher.",
    },
  },
  44: { marketplace: "tiktok" },
  45: { marketplace: "meli", flagOn: false, cupons: [CUPOM_45], avisos: [], truncado: false },
  46: { marketplace: "meli", flagOn: false, cupons: [CUPOM_46], avisos: [], truncado: false },
  47: { marketplace: "meli", flagOn: true, cupons: [CUPOM_INCERTO], avisos: [], truncado: false },
  48: { marketplace: "meli", flagOn: false, cupons: [CUPOM_6300311, CUPOM_8001, CUPOM_8002], avisos: [], truncado: false },
  49: { marketplace: "meli", flagOn: false, cupons: [CUPOM_49], avisos: [], truncado: false },
  50: { marketplace: "meli", flagOn: false, cupons: [CUPOM_5000], avisos: [], truncado: false },
  51: { marketplace: "shopee", flagOn: false, cupons: [CUPOM_SHOPEE], avisos: [], truncado: false },
  53: { marketplace: "meli", flagOn: true, cupons: [CUPOM_EXCLUSIVO], avisos: [], truncado: false },
  54: { marketplace: "meli", flagOn: false, cupons: [CUPOM_6300311, CUPOM_6300311_AMB], avisos: [], truncado: false },
  55: { marketplace: "meli", flagOn: false, cupons: [CUPOM_PERIODO_NULO], avisos: [], truncado: false },
};

const CENARIO = { atrasoLista: {}, executar409: false, desempenho: {}, recusaExclusivo: false };
const CHAMADAS = [];
const ESCRITAS = [];
const PREPARACOES = [];

function resumir(lista) {
  const r = { total: 0, agendados: 0, ativos: 0, encerrados: 0, excluidos: 0 };
  for (const c of lista) {
    r.total += 1;
    if (c.status_exibicao === "agendado") r.agendados += 1;
    else if (c.status_exibicao === "ativo") r.ativos += 1;
    else if (c.status_exibicao === "encerrado") r.encerrados += 1;
    else if (c.status_exibicao === "excluido") r.excluidos += 1;
  }
  return r;
}
function filtrar(lista, q) {
  const st = q.get("status") || "";
  const tipo = q.get("tipo") || "";
  const aud = q.get("audiencia") || "";
  const exc = q.get("exclusivo") || "";
  const busca = (q.get("busca") || "").toLowerCase();
  return lista.filter((c) => {
    if (st && c.status_exibicao !== st) return false;
    if (tipo && c.tipo !== tipo) return false;
    if (aud && c.audiencia !== aud) return false;
    if (exc === "sim" && c.exclusivo_minha_pagina !== true) return false;
    if (exc === "nao" && c.exclusivo_minha_pagina !== false) return false;
    if (busca) {
      const nome = (c.nome || "").toLowerCase();
      const cod = (c.codigo || "").toLowerCase();
      if (!nome.includes(busca) && !cod.includes(busca)) return false;
    }
    return true;
  });
}

function hojeBrtIso() {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  return partes;
}
function addDiasIso(iso, delta) {
  const p = iso.split("-");
  const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + delta));
  const pad = (n) => (n < 10 ? "0" : "") + n;
  return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
}
function dataIsoBr(iso) {
  const p = iso.split("-");
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" })
    .format(new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]))));
}
function desempenhoMeli(de, ate, porCupom, total, parcial, avisos) {
  return {
    ok: true, marketplace: "meli", disponivel: true,
    periodo: { de, ate, fuso: "America/Sao_Paulo" },
    por_cupom: porCupom || {},
    total: total || { desconto_periodo: 0, pedidos_periodo: 0, vendas_periodo: 0 },
    parcial: parcial === true, avisos: avisos || [], regra_cancelados: "exclui_cancelados",
  };
}
function desempenhoShopee(de, ate) {
  return {
    ok: true, marketplace: "shopee", disponivel: false,
    periodo: { de, ate, fuso: "America/Sao_Paulo" },
    por_cupom: {}, total: null, parcial: false,
    avisos: ["Período indisponível na Shopee: só o acumulado do cupom."],
  };
}

// Stub do Shell: só a interface de contexto que a tela usa.
const SHELL_STUB = `
  (function(){
    var st = { id: 41, mk: "meli" };
    var nomes = ${JSON.stringify(NOMES)};
    window.VF = window.VF || {};
    window.VF.context = {
      getState: function(){ return "READY"; },
      getContext: function(){ return { clienteContaId: st.id }; },
      getAccountMeta: function(){ return { marketplace: st.mk, nome: nomes[st.id] || ("Conta " + st.id) }; },
      getSnapshot: function(){ return { cliente: { nome: "Cliente Teste" } }; },
    };
    window.__setCtx = function(id, mk){ st.id = id; st.mk = mk || "meli"; document.dispatchEvent(new CustomEvent("vf:context")); };
    document.dispatchEvent(new CustomEvent("vf:context"));
  })();
`;
const SEMENTE = `
  try { localStorage.setItem("vf-token", "cpn-ui-token"); } catch (e) {}
`;

function startServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/vf-shell.js") {
      res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
      res.end(SHELL_STUB);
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
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) return; } catch (_) { /* aguardando */ }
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
    if (result.exceptionDetails) throw new Error((result.exceptionDetails.exception && result.exceptionDetails.exception.description) || result.exceptionDetails.text || "Falha na avaliação");
    return result.result.value;
  }
  close() { this.socket.close(); }
}

async function waitFor(cdp, expression, message) {
  for (let i = 0; i < 140; i++) {
    let ok = false;
    try { ok = await cdp.evaluate(`Boolean(${expression})`); } catch (_) { ok = false; }
    if (ok) return;
    await sleep(50);
  }
  throw new Error(message || `Timeout: ${expression}`);
}

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`ok ${checks} - ${name}`);
}

function wire(cdp) {
  const excecoes = [];
  const respond = async (m, p) => {
    try { await cdp.send(m, p); } catch (err) { if (!/Invalid InterceptionId/.test(err.message || "")) throw err; }
  };
  cdp.onEvent = async (method, params) => {
    if (method === "Runtime.exceptionThrown") {
      excecoes.push(`${params?.exceptionDetails?.text || ""} ${params?.exceptionDetails?.exception?.description || ""}`.trim());
    }
    if (method !== "Fetch.requestPaused") return;
    const url = params.request.url;
    if (/fonts.(googleapis|gstatic).com/.test(url)) { await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/css" }], body: "" }); return; }
    if (!url.includes(PROD_HOST)) { await respond("Fetch.continueRequest", { requestId: params.requestId }); return; }
    const cors = [
      { name: "access-control-allow-origin", value: "*" },
      { name: "access-control-allow-headers", value: "authorization,content-type" },
      { name: "access-control-allow-methods", value: "GET,POST,PUT,PATCH,DELETE,OPTIONS" },
    ];
    if (params.request.method === "OPTIONS") { await respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 204, responseHeaders: cors }); return; }
    const u = new URL(url);
    CHAMADAS.push(params.request.method + " " + u.pathname + u.search);
    const json = (obj, code) => respond("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: code || 200, responseHeaders: [...cors, { name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify(obj)).toString("base64") });

    if (params.request.method !== "GET") {
      let body = null;
      try { body = JSON.parse(params.request.postData || "null"); } catch (_) { body = null; }
      ESCRITAS.push({ method: params.request.method, path: u.pathname, body, conta: Number((u.pathname.match(/\/contas\/(\d+)/) || [])[1] || 0) });
    }

    const m = u.pathname.match(/^\/api\/cupons\/contas\/(\d+)(\/.*)$/);
    if (!m) { await json({ ok: false, code: "ROTA_DESCONHECIDA", erro: "rota desconhecida no teste" }, 404); return; }
    const conta = Number(m[1]);
    const resto = m[2];
    const cfg = CONTAS[conta];
    if (!cfg) { await json({ ok: false, code: "CONTA_NAO_ENCONTRADA", erro: "Conta não encontrada." }, 404); return; }

    if (params.request.method === "GET" && resto === "/status") {
      if (cfg.statusFixo) { await json(cfg.statusFixo); return; }
      await json({
        ok: true, clienteContaId: conta, marketplace: cfg.marketplace, suportado: true, pronto: true,
        code: null, mensagem: null, dica: null,
        escrita_habilitada: cfg.flagOn === true,
        escrita: ESCRITA,
      });
      return;
    }

    if (params.request.method === "GET" && resto === "/cupons") {
      if (CENARIO.atrasoLista[conta]) await sleep(CENARIO.atrasoLista[conta]);
      const todos = cfg.cupons || [];
      const filtrados = filtrar(todos, u.searchParams);
      await json({
        ok: true, clienteContaId: conta, marketplace: cfg.marketplace,
        cupons: filtrados, resumo: resumir(filtrados), resumoTotal: resumir(todos),
        audiencias: {}, avisos: cfg.avisos || [], truncado: cfg.truncado === true,
      });
      return;
    }

    const mDet = resto.match(/^\/cupons\/([^/]+)$/);
    if (params.request.method === "GET" && mDet) {
      const id = decodeURIComponent(mDet[1]);
      const c = (cfg.cupons || []).find((x) => x.id === id);
      if (!c) { await json({ ok: false, code: "CUPOM_NAO_ENCONTRADO", erro: "Cupom não encontrado nesta conta." }, 404); return; }
      await json({ ok: true, clienteContaId: conta, marketplace: cfg.marketplace, cupom: c });
      return;
    }

    if (params.request.method === "GET" && resto === "/desempenho") {
      const de = u.searchParams.get("de") || "";
      const ate = u.searchParams.get("ate") || "";
      const regra = CENARIO.desempenho[conta];
      let out = null;
      if (typeof regra === "function") out = await regra({ de, ate, conta });
      else if (regra && typeof regra === "object") out = regra;
      if (out) {
        if (out.delay) await sleep(out.delay);
        await json(out.body, out.status || 200);
        return;
      }
      if (cfg.marketplace === "shopee") { await json(desempenhoShopee(de, ate)); return; }
      await json(desempenhoMeli(de, ate, {}, null, false, []));
      return;
    }

    if (params.request.method === "POST" && resto === "/preparar") {
      if (cfg.flagOn !== true) {
        await json({ ok: false, code: "ESCRITA_DESABILITADA", erro: "Edição de cupons ainda não liberada neste ambiente." }, 403);
        return;
      }
      const body = ESCRITAS[ESCRITAS.length - 1] && ESCRITAS[ESCRITAS.length - 1].path === u.pathname ? ESCRITAS[ESCRITAS.length - 1].body : null;
      if (!body) { await json({ ok: false, code: "ENTRADA_INVALIDA", erro: "Valores inválidos para o cupom." }, 400); return; }
      const opId = "op-" + body.acao + "-" + conta + "-" + (PREPARACOES.length + 1);
      const fingerprint = "fp-" + (PREPARACOES.length + 1);
      let de = null;
      if (body.cupomId) de = (cfg.cupons || []).find((c) => c.id === body.cupomId) || null;
      const para = body.acao === "criar" ? (body.valores || {}) : body.acao === "editar" ? (body.valores || {}) : {};
      let riscos = body.acao === "criar" ? ["O cupom se soma às promoções ativas."]
        : body.acao === "encerrar" ? ["O encerramento é definitivo."]
          : body.acao === "excluir" ? ["A exclusão é definitiva."]
            : ["A alteração vale para os próximos usos."];
      let avisos = [];
      let confirmacaoReforcada = false;
      if (de && (de.confirmacao_reforcada === true || de.exclusivo_minha_pagina === true && conta === 53)) {
        confirmacaoReforcada = true;
        riscos = ["Cupom exclusivo (seguidores, carrinho abandonado etc.): a alteração afeta compradores reais."];
        avisos = ['<img src=x onerror="window.__xssPrep=1">Aviso do preparar com HTML'];
        if (body.acao === "encerrar" || body.acao === "excluir") {
          avisos.unshift("Encerrar/excluir interrompe a renovação automática.");
        }
      }
      PREPARACOES.push({ conta, body, opId, fingerprint });
      await json({
        ok: true, operacaoId: opId, fingerprint, acao: body.acao, marketplace: cfg.marketplace,
        cupomId: body.cupomId || null, de, para, riscos, avisos,
        confirmacao_reforcada: confirmacaoReforcada,
        expiraEm: new Date(Date.now() + 600000).toISOString(),
      });
      return;
    }

    if (params.request.method === "POST" && resto === "/executar") {
      const body = ESCRITAS[ESCRITAS.length - 1] && ESCRITAS[ESCRITAS.length - 1].path === u.pathname ? ESCRITAS[ESCRITAS.length - 1].body : null;
      await sleep(180);
      if (conta === 47) {
        await json({ ok: false, code: "ESCRITA_INCERTA", erro: "Sem confirmação do marketplace: o cupom pode ter sido alterado/criado. Confira a lista antes de tentar de novo.", operacaoId: body && body.operacaoId }, 504);
        return;
      }
      if (conta === 53 && CENARIO.recusaExclusivo) {
        await json({ ok: false, code: "ML_CUPOM_EXCLUSIVO_RECUSADO", erro: "O Mercado Livre não permite alterar este cupom pela API; use o Seller Center." }, 422);
        return;
      }
      if (CENARIO.executar409) {
        await json({ ok: false, code: "OPERACAO_DIVERGENTE", erro: "O cupom mudou desde a preparação. Revise e prepare de novo." }, 409);
        return;
      }
      const prep = PREPARACOES.find((p) => p.opId === (body && body.operacaoId)) || {};
      await json({
        ok: true, operacaoId: body && body.operacaoId, status: "concluido",
        acao: (prep.body && prep.body.acao) || "criar",
        cupomId: prep.body && prep.body.cupomId ? prep.body.cupomId : "C-MLBNOVO1",
        cupom: null, avisos: ["O cupom se soma às promoções ativas."],
      });
      return;
    }

    await json({ ok: false, code: "ROTA_DESCONHECIDA", erro: "não previsto no teste" }, 404);
  };
  return excecoes;
}

async function run() {
  const HOJE = hojeBrtIso();
  const D29 = addDiasIso(HOJE, -29);
  const D14 = addDiasIso(HOJE, -14);
  const D6 = addDiasIso(HOJE, -6);
  const D90 = addDiasIso(HOJE, -90);
  const D4 = addDiasIso(HOJE, -4);
  const D1 = addDiasIso(HOJE, -1);
  const AMANHA = addDiasIso(HOJE, 1);

  CENARIO.desempenho[48] = ({ de, ate }) => {
    if (de === D6 && ate === HOJE) {
      return {
        body: desempenhoMeli(de, ate,
          { "6300311": { desconto_periodo: 10, pedidos_periodo: 1, vendas_periodo: 100 } },
          { desconto_periodo: 10, pedidos_periodo: 1, vendas_periodo: 100 },
          true,
          ["Período com muitos pedidos: valores parciais.", '<img src=x onerror="window.__xssAviso=1">Aviso período com HTML']
        ),
      };
    }
    if (de === D14 && ate === HOJE) {
      return {
        body: desempenhoMeli(de, ate,
          { "999999": { desconto_periodo: 77, pedidos_periodo: 4, vendas_periodo: 500 } },
          { desconto_periodo: 77, pedidos_periodo: 4, vendas_periodo: 500 },
          false, []
        ),
      };
    }
    return {
      body: desempenhoMeli(de, ate,
        {
          "6300311": { desconto_periodo: 120.5, pedidos_periodo: 3, vendas_periodo: 900 },
          "C-MLB8001": { desconto_periodo: 50, pedidos_periodo: 2, vendas_periodo: 400 },
        },
        { desconto_periodo: 170.5, pedidos_periodo: 5, vendas_periodo: 1300 },
        false, []
      ),
    };
  };
  CENARIO.desempenho[49] = () => ({
    status: 502,
    body: { ok: false, code: "ML_DESEMPENHO_INDISPONIVEL", erro: "Falha ao consultar o desempenho no Mercado Livre." },
  });
  CENARIO.desempenho[50] = async ({ de, ate }) => {
    if (de === D6 && ate === HOJE) {
      await sleep(20);
      return { body: desempenhoMeli(de, ate, { "C-MLB5000": { desconto_periodo: 999.99, pedidos_periodo: 7 } }, { desconto_periodo: 999.99, pedidos_periodo: 7 }, false, []) };
    }
    if (de === D14 && ate === HOJE) {
      await sleep(900);
      return { body: desempenhoMeli(de, ate, { "C-MLB5000": { desconto_periodo: 555.55, pedidos_periodo: 5 } }, { desconto_periodo: 555.55, pedidos_periodo: 5 }, false, []) };
    }
    await sleep(900);
    return { body: desempenhoMeli(de, ate, { "C-MLB5000": { desconto_periodo: 111.11, pedidos_periodo: 1 } }, { desconto_periodo: 111.11, pedidos_periodo: 1 }, false, []) };
  };

  CENARIO.desempenho[54] = ({ de, ate }) => ({
    body: desempenhoMeli(de, ate,
      { "6300311": { desconto_periodo: 10, pedidos_periodo: 1, vendas_periodo: 100 } },
      { desconto_periodo: 10, pedidos_periodo: 1, vendas_periodo: 100 },
      false, []
    ),
  });
  CENARIO.desempenho[55] = ({ de, ate }) => ({
    body: desempenhoMeli(de, ate, {},
      { desconto_periodo: null, pedidos_periodo: null, vendas_periodo: null },
      true, ["Valores parciais: nenhum dia completo lido."]
    ),
  });

  const server = await startServer();
  const porta = server.address().port;
  const debugPort = 23000 + Math.floor(Math.random() * 900);
  const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "vf-cpn-ui-"));
  const chrome = childProcess.spawn(CHROME, [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${perfil}`, "about:blank",
  ], { stdio: "ignore" });

  let cdp;
  try {
    await waitChrome(debugPort);
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEMENTE });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    const excecoes = wire(cdp);

    const $t = (sel) => cdp.evaluate(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent||""`);
    const setVal = (sel, value, ev) => cdp.evaluate(`(function(){ var el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error("sem elemento " + ${JSON.stringify(sel)}); el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event(${JSON.stringify(ev || "input")}, { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    const escritasDe = (re, conta) => ESCRITAS.filter((e) => re.test(e.path) && (conta === undefined || e.conta === conta));
    const chamadasLista = (conta) => CHAMADAS.filter((c) => new RegExp("^GET /api/cupons/contas/" + conta + "/cupons\\?").test(c));
    const chamadasDesempenho = (conta) => CHAMADAS.filter((c) => c.startsWith("GET /api/cupons/contas/" + conta + "/desempenho?"));
    const waitChamada = async (fn, msg) => {
      for (let i = 0; i < 160; i++) {
        if (CHAMADAS.some(fn)) return;
        await sleep(50);
      }
      throw new Error(msg || "chamada esperada não ocorreu");
    };
    const desempenhoQuery = (de, ate) => "GET /api/cupons/contas/" + "X" + "/desempenho?de=" + de + "&ate=" + ate;

    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${porta}/cupons.html` });
    await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "a lista real da conta 41 não carregou");

    await check("escopo CONTA do Shell: data-vf-scope=account, módulo cupons e sem seletor próprio", async () => {
      assert.strictEqual(await cdp.evaluate("document.body.dataset.vfScope"), "account");
      assert.strictEqual(await cdp.evaluate("document.body.dataset.vfModule"), "cupons");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#selConta,#contaSelect,[data-fk=ctx-loja]').length"), 0);
      assert.match(await $t(".vf-page-header__title"), /Cupons/);
      assert.ok(await cdp.evaluate("document.getElementById('conteudoCupons').hidden === false"), "conteúdo deveria aparecer com a conta pronta");
      assert.strictEqual((await $t("#avisoTopo")).trim(), "");
      assert.ok(await cdp.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"), "a página não pode rolar na horizontal");
    });

    await check("meli: resumoTotal, selo Exclusivo Minha página, null vira — e nome com HTML é texto", async () => {
      const kpis = await cdp.evaluate("Array.from(document.querySelectorAll('#resumoCupons [data-kpi]')).filter(function(k){ return k.dataset.kpi !== 'desconto_periodo'; }).map(function(k){ return [k.dataset.kpi, k.querySelector('.vf-kpi__value').textContent]; })");
      assert.deepStrictEqual(kpis, [["total", "3"], ["ativos", "1"], ["agendados", "1"], ["encerrados", "1"]]);
      const textoB = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"]').textContent");
      assert.match(textoB, /<img src=x onerror=/);
      assert.match(textoB, /Exclusivo Minha página/);
      assert.match(textoB, /Cupom exclusivo: criar e gerenciar no Seller Center/);
      assert.match(textoB, /Seguidores \(provável\)/);
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons img').length"), 0, "nome com HTML não pode criar <img>");
      assert.strictEqual(await cdp.evaluate("typeof window.__xss"), "undefined", "onerror do nome não pode executar");
      const celulasB = await cdp.evaluate("Array.from(document.querySelectorAll('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"] td')).map(function(td){ return [td.getAttribute('data-label')||'', td.textContent.trim()]; })");
      const mapa = Object.fromEntries(celulasB);
      for (const rotulo of ["Desconto concedido", "Desconto", "Mínimo", "Teto", "Orçamento / saldo", "Usos", "Vigência"]) {
        assert.strictEqual(mapa[rotulo], "—", `${rotulo} com null deveria ser —, veio ${JSON.stringify(mapa[rotulo])}`);
      }
      assert.ok(!Object.prototype.hasOwnProperty.call(mapa, "Código"), "a coluna Código saiu da tabela");
      assert.ok(Object.prototype.hasOwnProperty.call(mapa, "No período"), "a coluna No período deveria existir");
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"] .cpn-selo-exclusivo').textContent"), "Exclusivo Minha página");
      // ADENDO 4: exclusivo null (audiência desconhecida) não mostra o selo "Exclusivo".
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1003\"]') !== null && document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1003\"] .cpn-selo-exclusivo') === null"), true, "exclusivo null não pode ter selo Exclusivo");
      assert.doesNotMatch(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1003\"]').textContent"), /Exclusivo/);
      const textoA = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1001\"]').textContent");
      assert.match(textoA, /R\$\s?15,00/);
      assert.match(textoA, /R\$\s?60,00/);
      assert.match(textoA, /20\/12\/2026/);
      assert.match(textoA, /Ativo/);
      const avisos = await $t("#avisoLista");
      assert.match(avisos, /1 cupom sem detalhe/);
      assert.match(avisos, /Lista truncada/);
    });

    await check("filtros: query string correta, lista filtrada, busca com debounce e estado vazio", async () => {
      await setVal("#filtroStatus", "ativo", "change");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1", "filtro status=ativo não refiltrou");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons?status=ativo&tipo=&audiencia=&exclusivo=&busca="), "query string do filtro de status errada: " + JSON.stringify(CHAMADAS.slice(-3)));
      assert.match(await $t("#corpoCupons"), /Cupom de inverno/);

      await setVal("#filtroStatus", "", "change");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "limpar status não voltou os 3");
      await setVal("#filtroExclusivo", "sim", "change");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1 && Boolean(document.querySelector('#corpoCupons .cpn-selo-exclusivo'))", "filtro exclusivo=sim não filtrou");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons?status=&tipo=&audiencia=&exclusivo=sim&busca="), "query string do filtro exclusivo errada");
      await setVal("#filtroExclusivo", "", "change");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "limpar exclusivo não voltou os 3");

      const antesBusca = chamadasLista(41).length;
      await cdp.evaluate("(function(){ var i = document.getElementById('filtroBusca'); i.value = 'inverno'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1", "busca com debounce não filtrou");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons?status=&tipo=&audiencia=&exclusivo=&busca=inverno"), "query string da busca errada");
      assert.strictEqual(chamadasLista(41).length, antesBusca + 1, "busca com debounce deveria gerar só 1 chamada");
      assert.match(await $t("#corpoCupons"), /Cupom de inverno/);

      await setVal("#filtroBusca", "zzzz", "input");
      await waitFor(cdp, "!document.getElementById('vazioCupons').hidden && !document.querySelector('#corpoCupons tr[data-cupom-id]')", "estado vazio não apareceu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('corpoCupons').textContent"), "Nenhum cupom encontrado.");

      await cdp.evaluate("document.getElementById('btnVazioLimpar').click()");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3 && document.getElementById('vazioCupons').hidden", "limpar filtros do vazio não voltou os 3");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons?status=&tipo=&audiencia=&exclusivo=&busca="), "limpar filtros deveria refazer a consulta vazia");
    });

    await check("detalhe em drawer (GET .../cupons/:id) e flag off: nota exata, sem ações e 0 POST", async () => {
      assert.strictEqual(await cdp.evaluate("document.getElementById('notaEscrita').hidden"), false);
      assert.strictEqual(await $t("#notaEscrita"), "Edição de cupons ainda não liberada neste ambiente");
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnCriarCupom').disabled"), true, "Criar cupom deveria estar desabilitado com a flag off");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons [data-acao=editar],#corpoCupons [data-acao=encerrar],#corpoCupons [data-acao=excluir]').length"), 0, "sem botões de ação por cupom com a flag off");

      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1001\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && /Cupom de inverno/.test(document.getElementById('detalheCabecalho').textContent)", "detalhe não abriu");
      assert.ok(CHAMADAS.includes("GET /api/cupons/contas/41/cupons/C-MLB1001"), "GET do detalhe não foi feito");
      const det = await $t("#detalheCabecalho");
      assert.match(det, /R\$\s?15,00/);
      assert.match(det, /R\$\s?60,00/);
      assert.match(await $t("#detalheSub"), /Mercado Livre/);
      assert.strictEqual(await cdp.evaluate("document.getElementById('detalheAcoes').hidden"), true, "detalhe com flag off não pode mostrar botões de escrita");
      assert.strictEqual(await cdp.evaluate("Array.from(document.querySelectorAll('#detalheAcoes button')).every(function(b){ return b.hidden; })"), true);
      await cdp.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden", "Esc não fechou o drawer");
      assert.strictEqual(escritasDe(/(preparar|executar)$/).length, 0, "flag off não pode enviar POST de escrita");
      assert.strictEqual(ESCRITAS.length, 0, "nenhuma escrita deveria ter saído");
    });

    await check("conta tiktok: aviso do marketplace sem chamar API", async () => {
      const antes = CHAMADAS.length;
      await cdp.evaluate("window.__setCtx(44, 'tiktok')");
      await waitFor(cdp, "document.getElementById('avisoTopo').textContent === 'Cupons não estão disponíveis para este marketplace.'", "aviso de marketplace sem suporte não apareceu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('conteudoCupons').hidden"), true, "conteúdo deveria ficar oculto");
      await sleep(150);
      assert.ok(!CHAMADAS.slice(antes).some((c) => /\/api\/cupons\//.test(c)), "conta tiktok não pode chamar /api/cupons: " + JSON.stringify(CHAMADAS.slice(antes)));
    });

    await check("Shopee com status não liberado: aviso com mensagem/dica e 0 chamadas de lista", async () => {
      const antes = CHAMADAS.length;
      await cdp.evaluate("window.__setCtx(43, 'shopee')");
      await waitFor(cdp, "/Cupons Shopee ainda não liberados/.test(document.getElementById('avisoTopo').textContent)", "aviso de voucher não liberado não apareceu");
      const aviso = await $t("#avisoTopo");
      assert.match(aviso, /SHOPEE_VOUCHER_NAO_LIBERADO/);
      assert.match(aviso, /não libera o módulo voucher/);
      assert.strictEqual(await cdp.evaluate("document.getElementById('conteudoCupons').hidden"), true, "conteúdo deveria ficar oculto");
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnCriarCupom').disabled"), true);
      await sleep(150);
      const novas = CHAMADAS.slice(antes);
      assert.ok(novas.some((c) => /^GET \/api\/cupons\/contas\/43\/status$/.test(c)), "status da conta 43 deveria ter sido consultado");
      assert.ok(!novas.some((c) => /\/contas\/43\/cupons/.test(c)), "não pode chamar a lista da conta Shopee não liberada: " + JSON.stringify(novas));
    });

    await check("troca de conta descarta resposta antiga (token de geração)", async () => {
      CENARIO.atrasoLista[45] = 700;
      await cdp.evaluate("window.__setCtx(45, 'meli')");
      await sleep(80);
      await cdp.evaluate("window.__setCtx(46, 'meli')");
      await waitFor(cdp, "Boolean(document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB4600\"]'))", "conta 46 não carregou");
      await sleep(900);
      assert.strictEqual(await cdp.evaluate("Boolean(document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB4500\"]'))"), false, "resposta atrasada da conta 45 vazou para a 46");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length"), 1, "só a conta 46 pode estar listada");
      CENARIO.atrasoLista[45] = 0;
    });

    await check("flag on: criar (preparar → revisão → confirmar → executar 1x com idempotencyKey mesmo com 2 cliques)", async () => {
      await cdp.evaluate("window.__setCtx(42, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 2 && !document.getElementById('btnCriarCupom').disabled", "conta 42 (flag on) não carregou");
      assert.strictEqual(await cdp.evaluate("document.getElementById('notaEscrita').hidden"), true, "nota de flag off não pode aparecer com a flag on");
      const postsAntes = ESCRITAS.filter((e) => e.conta === 42 && /\/contas\/42\/(preparar|executar)$/.test(e.path)).length;

      await cdp.evaluate("document.getElementById('btnCriarCupom').click()");
      await waitFor(cdp, "document.getElementById('cardCriar').classList.contains('is-open') && Boolean(document.querySelector('#criarPainel [data-cpn-form=\"criar\"]'))", "drawer de criar não abriu");
      assert.strictEqual(await $t("#criarAvisoMargem").then((t) => t.trim()), "O cupom se soma às promoções ativas; confira a margem.");
      const campos = await cdp.evaluate("Array.from(document.querySelectorAll('#criarPainel [data-campo]')).map(function(c){ return c.getAttribute('data-campo'); })");
      assert.deepStrictEqual(campos.slice().sort(), ["codigo", "desconto_maximo", "fim", "inicio", "limite_usos", "nome", "orcamento", "tipo", "valor", "valor_minimo"].sort());
      assert.strictEqual(await cdp.evaluate("document.querySelector('#criarPainel [data-campo-wrap=\"desconto_maximo\"]').hidden"), true, "teto deve começar oculto no tipo valor");
      await setVal('#criarPainel [data-campo="tipo"]', "percentual", "change");
      await waitFor(cdp, "document.querySelector('#criarPainel [data-campo-wrap=\"desconto_maximo\"]').hidden === false", "tipo percentual deveria mostrar o teto");

      await setVal('#criarPainel [data-campo="nome"]', "Cupom teste UI");
      await setVal('#criarPainel [data-campo="codigo"]', "TESTE10");
      await setVal('#criarPainel [data-campo="valor"]', "10");
      await setVal('#criarPainel [data-campo="desconto_maximo"]', "30");
      await setVal('#criarPainel [data-campo="valor_minimo"]', "50");
      await setVal('#criarPainel [data-campo="orcamento"]', "200");
      await setVal('#criarPainel [data-campo="limite_usos"]', "100");
      await setVal('#criarPainel [data-campo="inicio"]', "2026-12-23T10:00", "change");
      await setVal('#criarPainel [data-campo="fim"]', "2026-12-30T23:00", "change");

      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"preparar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'))", "revisão do criar não apareceu");
      const prep = await $t("#criarPainel");
      assert.match(prep, /Revisão: Criar cupom/);
      assert.match(prep, /Novo cupom/);
      assert.match(prep, /Cupom teste UI/);
      assert.match(prep, /10%/);
      assert.match(prep, /R\$\s?30,00/);
      assert.match(prep, /O cupom se soma às promoções ativas\./);
      const prepBody = escritasDe(/\/contas\/42\/preparar$/, 42).slice(-1)[0].body;
      assert.strictEqual(prepBody.acao, "criar");
      assert.strictEqual(prepBody.valores.nome, "Cupom teste UI");
      assert.strictEqual(prepBody.valores.codigo, "TESTE10");
      assert.strictEqual(prepBody.valores.tipo, "percentual");
      assert.strictEqual(prepBody.valores.valor, 10);
      assert.strictEqual(prepBody.valores.desconto_maximo, 30);
      assert.strictEqual(prepBody.valores.valor_minimo, 50);
      assert.strictEqual(prepBody.valores.orcamento, 200);
      assert.strictEqual(prepBody.valores.limite_usos, 100);
      assert.match(prepBody.valores.inicio, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.match(prepBody.valores.fim, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.strictEqual(escritasDe(/\/contas\/42\/executar$/, 42).length, 0, "executar não pode sair antes do Confirmar");

      const listasAntes = chamadasLista(42).length;
      await cdp.evaluate("(function(){ var b = document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'); b.click(); b.click(); })()");
      await waitFor(cdp, "document.getElementById('cardCriar').hidden && /Cupom criado\\./.test(document.getElementById('avisoOperacao').textContent)", "criação não concluiu");
      await sleep(250);
      const execs = escritasDe(/\/contas\/42\/executar$/, 42);
      assert.strictEqual(execs.length, 1, "2 cliques no Confirmar devem gerar só 1 POST executar");
      const execBody = execs[0].body;
      assert.strictEqual(execBody.operacaoId, PREPARACOES[PREPARACOES.length - 1].opId);
      assert.strictEqual(execBody.fingerprint, PREPARACOES[PREPARACOES.length - 1].fingerprint);
      assert.match(execBody.idempotencyKey, /^[A-Za-z0-9_-]{8,100}$/, "idempotencyKey fora do formato");
      await waitFor(cdp, `(${chamadasLista(42).length}) > ${listasAntes}`, "a lista não recarregou após executar");
      assert.strictEqual(ESCRITAS.filter((e) => e.conta === 42 && /\/contas\/42\/(preparar|executar)$/.test(e.path)).length, postsAntes + 2, "deveria ter 1 preparar + 1 executar");
    });

    await check("flag on: editar mostra só campos editáveis e encerrar executa com revisão", async () => {
      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLBON002\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && /Cupom ativo/.test(document.getElementById('detalheCabecalho').textContent)", "detalhe da conta 42 não abriu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('detalheAcoes').hidden"), false, "ações de escrita deveriam aparecer com a flag on");
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheEditar').hidden"), false);
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheEncerrar').hidden"), false);
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheExcluir').hidden"), true, "cupom ativo não tem Excluir");

      await cdp.evaluate("document.getElementById('btnDetalheEditar').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#opPainel [data-cpn-form=\"editar\"]'))", "form de editar não apareceu");
      const camposEd = await cdp.evaluate("Array.from(document.querySelectorAll('#opPainel [data-campo]')).map(function(c){ return c.getAttribute('data-campo'); })");
      assert.deepStrictEqual(camposEd.slice().sort(), ["nome", "fim", "orcamento"].sort(), "editar ativo deve mostrar só campos_editaveis.ativo");
      assert.strictEqual(await cdp.evaluate("document.querySelector('#opPainel [data-campo=\"nome\"]').value"), "Cupom ativo");
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-acao=\"cancelar\"]').click()");
      await waitFor(cdp, "document.getElementById('opPainel').hidden", "Cancelar não fechou o painel de edição");

      await cdp.evaluate("document.getElementById('btnDetalheEncerrar').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]'))", "revisão de encerrar não apareceu");
      const rev = await $t("#opPainel");
      assert.match(rev, /Revisão: Encerrar cupom/);
      assert.match(rev, /O cupom será encerrado\./);
      assert.match(rev, /Riscos/);
      assert.match(rev, /O encerramento é definitivo\./);
      assert.match(rev, /Cupom ativo/);
      const prepEnc = escritasDe(/\/contas\/42\/preparar$/, 42).slice(-1)[0].body;
      assert.deepStrictEqual(prepEnc, { acao: "encerrar", cupomId: "C-MLBON002" });
      const execAntes = escritasDe(/\/contas\/42\/executar$/, 42).length;
      const listasAntes = chamadasLista(42).length;
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden && /Cupom encerrado\\./.test(document.getElementById('avisoOperacao').textContent)", "encerramento não concluiu");
      const execs = escritasDe(/\/contas\/42\/executar$/, 42);
      assert.strictEqual(execs.length, execAntes + 1, "encerrar deve gerar 1 executar");
      assert.match(execs[execs.length - 1].body.idempotencyKey, /^[A-Za-z0-9_-]{8,100}$/);
      await waitFor(cdp, `(${chamadasLista(42).length}) > ${listasAntes}`, "a lista não recarregou após encerrar");
    });

    await check("504 ESCRITA_INCERTA: aviso exato, sem botão de reenviar e 1 só POST", async () => {
      await cdp.evaluate("window.__setCtx(47, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1 && !document.getElementById('btnCriarCupom').disabled", "conta 47 não carregou");
      await cdp.evaluate("document.getElementById('btnCriarCupom').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-form=\"criar\"]'))", "form de criar (47) não abriu");
      await setVal('#criarPainel [data-campo="nome"]', "Cupom incerto");
      await setVal('#criarPainel [data-campo="valor"]', "20");
      await setVal('#criarPainel [data-campo="valor_minimo"]', "100");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"preparar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'))", "revisão (47) não apareceu");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-escrita-incerta]'))", "aviso de escrita incerta não apareceu");
      assert.strictEqual((await $t("#criarPainel [data-escrita-incerta]")).trim(), "Pode ter sido aplicado; confira a lista antes de tentar de novo.");
      const botoes = await cdp.evaluate("Array.from(document.querySelectorAll('#criarPainel button')).map(function(b){ return b.textContent.trim(); })");
      assert.ok(!botoes.some((t) => /Confirmar|Tentar de novo|Reenviar/i.test(t)), "não pode oferecer reenvio após ESCRITA_INCERTA: " + JSON.stringify(botoes));
      assert.ok(botoes.includes("Fechar"), "deveria ter só Fechar");
      const execs = escritasDe(/\/contas\/47\/executar$/, 47);
      assert.strictEqual(execs.length, 1, "executar incerto deve sair 1 vez só");
      await sleep(350);
      assert.strictEqual(escritasDe(/\/contas\/47\/executar$/, 47).length, 1, "não pode haver reenvio automático");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"fechar-incerto\"]').click()");
      await waitFor(cdp, "document.getElementById('cardCriar').hidden", "Fechar não fechou o drawer");
    });

    await check("409 OPERACAO_DIVERGENTE: mensagem e volta ao formulário com os valores digitados", async () => {
      CENARIO.executar409 = true;
      await cdp.evaluate("window.__setCtx(42, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 2 && !document.getElementById('btnCriarCupom').disabled", "conta 42 não voltou");
      await cdp.evaluate("document.getElementById('btnCriarCupom').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-form=\"criar\"]'))", "form de criar (409) não abriu");
      await setVal('#criarPainel [data-campo="nome"]', "Cupom divergente");
      await setVal('#criarPainel [data-campo="valor"]', "12");
      await setVal('#criarPainel [data-campo="valor_minimo"]', "40");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"preparar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'))", "revisão (409) não apareceu");
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#criarPainel [data-cpn-form=\"criar\"]')) && /OPERACAO_DIVERGENTE/.test(document.getElementById('criarPainel').textContent)", "409 não voltou ao formulário com a mensagem");
      assert.match(await $t("#criarPainel"), /cupom mudou desde a preparação/i);
      assert.strictEqual(await cdp.evaluate("document.querySelector('#criarPainel [data-campo=\"nome\"]').value"), "Cupom divergente", "valores digitados deveriam ser preservados");
      assert.strictEqual(await cdp.evaluate("Boolean(document.querySelector('#criarPainel [data-cpn-acao=\"confirmar\"]'))"), false, "não pode manter Confirmar após divergente");
      CENARIO.executar409 = false;
      await cdp.evaluate("document.querySelector('#criarPainel [data-cpn-acao=\"cancelar\"]').click()");
      await waitFor(cdp, "document.getElementById('cardCriar').hidden", "Cancelar não fechou o drawer de criar");
    });

    await check("responsivo: no estreito tabela vira cartões e nada rola na horizontal", async () => {
      await cdp.evaluate("window.__setCtx(41, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "conta 41 não voltou");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 820, height: 1000, deviceScaleFactor: 1, mobile: false });
      await sleep(200);
      const semRolagem = "document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && document.querySelector('.cpn-card').scrollWidth <= document.querySelector('.cpn-card').clientWidth + 1";
      assert.ok(await cdp.evaluate(semRolagem), "a lista rola na horizontal no estreito");
      assert.strictEqual(await cdp.evaluate("getComputedStyle(document.querySelector('.cpn-tabela thead')).display"), "none", "cabeçalho da tabela deveria sumir em cartões ≤1080px");
      assert.strictEqual(await cdp.evaluate("getComputedStyle(document.querySelector('#corpoCupons tr')).display"), "grid", "linhas deveriam virar cartões ≤1080px");
      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && /Oferta seguidores/.test(document.getElementById('detalheCabecalho').textContent)", "detalhe não abriu no estreito");
      const semRolagemDetalhe = "document.querySelector('#cardDetalhe .vf-drawer__body').scrollWidth <= document.querySelector('#cardDetalhe .vf-drawer__body').clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1";
      assert.ok(await cdp.evaluate(semRolagemDetalhe), "o detalhe rola na horizontal no estreito");
      await cdp.evaluate("document.getElementById('btnDetalheFechar').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden", "detalhe não fechou no estreito");
    });

    // ===================== ADENDO 5 §D (A5-FE) =====================
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    await check("ADENDO 5: coluna Desconto concedido no lugar de Código (cabeçalho e cartão mobile), 6648 → R$ 6.648,00 + N usos, null → — e código segue no detalhe", async () => {
      await cdp.evaluate("window.__setCtx(41, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "conta 41 não carregou para o teste de desconto concedido");
      const ths = await cdp.evaluate("Array.from(document.querySelectorAll('.cpn-tabela thead th')).map(function(th){ return th.textContent.trim(); })");
      assert.ok(ths.includes("Desconto concedido"), "cabeçalho deveria ter Desconto concedido: " + JSON.stringify(ths));
      assert.ok(ths.includes("No período"), "cabeçalho deveria ter No período: " + JSON.stringify(ths));
      assert.ok(!ths.includes("Código"), "cabeçalho não pode mais ter Código: " + JSON.stringify(ths));
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1001\"] td[data-label=\"Desconto concedido\"]').getAttribute('data-label')"), "Desconto concedido", "cartão mobile deve usar data-label Desconto concedido");
      const celula = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1001\"] td[data-label=\"Desconto concedido\"]').textContent");
      assert.match(celula, /R\$\s?6\.648,00/);
      assert.match(celula, /12 usos/);
      assert.match(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1001\"] td[data-label=\"Desconto concedido\"] .cpn-valor__principal').getAttribute('title')"), /desde o início do cupom/);
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1002\"] td[data-label=\"Desconto concedido\"]').textContent.trim()"), "—");
      // Aviso da lista com HTML não cria elementos.
      assert.match(await $t("#avisoLista"), /<img src=x onerror=/);
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#avisoLista img').length"), 0, "aviso de lista com HTML não pode criar <img>");
      assert.strictEqual(await cdp.evaluate("typeof window.__xssLista"), "undefined", "onerror do aviso de lista não pode executar");
      // Código continua no detalhe.
      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB1001\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && /Cupom de inverno/.test(document.getElementById('detalheCabecalho').textContent)", "detalhe da conta 41 não abriu");
      const det = await $t("#detalheCabecalho");
      assert.match(det, /Código/);
      assert.match(det, /INVERNO10/);
      await cdp.evaluate("document.getElementById('btnDetalheFechar').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden", "detalhe não fechou");
    });

    await check("ADENDO 5: período padrão 30 dias (de=hoje-29, ate=hoje BRT), atalho 7 dias, personalizado inválido sem requisição, sessionStorage por conta e restauração", async () => {
      const calls41 = chamadasDesempenho(41);
      assert.ok(calls41.length >= 1, "deveria existir requisição de desempenho da conta 41");
      assert.strictEqual(calls41[0], "GET /api/cupons/contas/41/desempenho?de=" + D29 + "&ate=" + HOJE, "1ª requisição de desempenho deveria ser o padrão de 30 dias: " + calls41[0]);
      assert.strictEqual(await cdp.evaluate("document.getElementById('periodoDe').value"), D29);
      assert.strictEqual(await cdp.evaluate("document.getElementById('periodoAte').value"), HOJE);
      assert.strictEqual(await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"30\"]').getAttribute('aria-pressed')"), "true");
      assert.strictEqual(await $t("#periodoRotulo"), dataIsoBr(D29) + " a " + dataIsoBr(HOJE));
      assert.strictEqual(await cdp.evaluate("localStorage.getItem('vf:cupons:periodo:41')"), null, "período não pode ir para localStorage");

      const antes7 = chamadasDesempenho(41).length;
      const listas41Antes = chamadasLista(41).length;
      await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"7\"]').click()");
      await waitChamada((c) => c === "GET /api/cupons/contas/41/desempenho?de=" + D6 + "&ate=" + HOJE, "atalho 7 dias não refez a consulta com o par certo");
      await sleep(80);
      assert.strictEqual(chamadasDesempenho(41).length, antes7 + 1, "atalho 7 dias deveria gerar exatamente 1 requisição");
      assert.strictEqual(chamadasLista(41).length, listas41Antes, "mudar o período não pode refazer a lista de cupons");
      const salvo7 = JSON.parse(await cdp.evaluate("sessionStorage.getItem('vf:cupons:periodo:41')") || "null");
      assert.deepStrictEqual(salvo7, { de: D6, ate: HOJE });
      assert.strictEqual(await cdp.evaluate("document.getElementById('periodoDe').value"), D6);
      assert.strictEqual(await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"7\"]').getAttribute('aria-pressed')"), "true");
      assert.strictEqual(await $t("#periodoRotulo"), dataIsoBr(D6) + " a " + dataIsoBr(HOJE));

      const antesInvalidos = chamadasDesempenho(41).length;
      const casosInvalidos = [
        [D90, HOJE, /90 dias/],
        [HOJE, D1, /igual ou anterior/],
        [D4, AMANHA, /futura/],
      ];
      for (const [de, ate, reErro] of casosInvalidos) {
        await setVal("#periodoDe", de);
        await setVal("#periodoAte", ate);
        await cdp.evaluate("document.getElementById('btnAplicarPeriodo').click()");
        await waitFor(cdp, "!document.getElementById('periodoErro').hidden && " + reErro + ".test(document.getElementById('periodoErro').textContent)", "erro de período inválido não apareceu para " + de + ".." + ate);
      }
      await sleep(120);
      assert.strictEqual(chamadasDesempenho(41).length, antesInvalidos, "período inválido não pode gerar requisição de desempenho");
      assert.deepStrictEqual(JSON.parse(await cdp.evaluate("sessionStorage.getItem('vf:cupons:periodo:41')") || "null"), { de: D6, ate: HOJE }, "período inválido não pode sobrescrever o salvo");
      assert.strictEqual(await $t("#periodoRotulo"), dataIsoBr(D6) + " a " + dataIsoBr(HOJE), "período ativo não pode mudar com o inválido");

      const antesCustom = chamadasDesempenho(41).length;
      await setVal("#periodoDe", D4);
      await setVal("#periodoAte", D1);
      await cdp.evaluate("document.getElementById('btnAplicarPeriodo').click()");
      await waitChamada((c) => c === "GET /api/cupons/contas/41/desempenho?de=" + D4 + "&ate=" + D1, "personalizado válido não gerou requisição com o par certo");
      await waitFor(cdp, "document.getElementById('periodoErro').hidden", "erro do período não sumiu após aplicar válido");
      assert.strictEqual(chamadasDesempenho(41).length, antesCustom + 1);
      assert.deepStrictEqual(JSON.parse(await cdp.evaluate("sessionStorage.getItem('vf:cupons:periodo:41')") || "null"), { de: D4, ate: D1 });
      assert.strictEqual(await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"personalizado\"]').getAttribute('aria-pressed')"), "true");

      // Troca de conta: 48 tem período próprio (padrão), 41 restaura o personalizado.
      await cdp.evaluate("window.__setCtx(48, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "conta 48 não carregou");
      await waitChamada((c) => c === "GET /api/cupons/contas/48/desempenho?de=" + D29 + "&ate=" + HOJE, "conta 48 deveria usar o período padrão");
      assert.strictEqual(await cdp.evaluate("document.getElementById('periodoDe').value"), D29);
      assert.strictEqual(await cdp.evaluate("document.getElementById('periodoAte').value"), HOJE);

      await cdp.evaluate("window.__setCtx(41, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "conta 41 não voltou");
      await waitChamada((c) => c === "GET /api/cupons/contas/41/desempenho?de=" + D4 + "&ate=" + D1, "período personalizado da conta 41 não foi restaurado");
      assert.strictEqual(await cdp.evaluate("document.getElementById('periodoDe').value"), D4);
      assert.strictEqual(await cdp.evaluate("document.getElementById('periodoAte').value"), D1);
      assert.strictEqual(await $t("#periodoRotulo"), dataIsoBr(D4) + " a " + dataIsoBr(D1));
      assert.strictEqual(await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"personalizado\"]').getAttribute('aria-pressed')"), "true");
      assert.strictEqual(await cdp.evaluate("Object.keys(localStorage).filter(function(k){ return k.indexOf('vf:cupons:periodo') === 0; }).length"), 0, "nada de período em localStorage");
    });

    await check("ADENDO 5: No período associa por dígitos e por id exato; regra do zero não parcial → R$ 0,00; cartão Desconto concedido no período com total e rótulo", async () => {
      await cdp.evaluate("window.__setCtx(48, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 3", "conta 48 não carregou");
      await waitFor(cdp, "/R\\$\\s?120,50/.test(document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB6300311\"] td.cpn-col-periodo').textContent)", "associação por dígitos (6300311) não preencheu a célula");
      const celA = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB6300311\"] td.cpn-col-periodo').textContent");
      assert.match(celA, /R\$\s?120,50/);
      assert.match(celA, /3 pedidos/);
      const celB = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB8001\"] td.cpn-col-periodo').textContent");
      assert.match(celB, /R\$\s?50,00/, "associação por id exato deveria preencher");
      assert.match(celB, /2 pedidos/);
      const celC = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB8002\"] td.cpn-col-periodo').textContent");
      assert.match(celC, /R\$\s?0,00/, "regra do zero (tudo associado, não parcial) deveria mostrar R$ 0,00");
      assert.match(celC, /0 pedidos/);
      const card = await cdp.evaluate("document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"]').textContent");
      assert.match(card, /Desconto concedido no período/);
      assert.match(card, /R\$\s?170,50/);
      assert.match(card, new RegExp(dataIsoBr(D29).replace(/\//g, "\\/") + " a " + dataIsoBr(HOJE).replace(/\//g, "\\/")), "cartão deveria ter o rótulo do período");
    });

    await check("ADENDO 5: desempenho parcial → aviso, regra do zero desligada (—) e aviso com HTML é texto", async () => {
      await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"7\"]').click()");
      await waitFor(cdp, "/R\\$\\s?10,00/.test(document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB6300311\"] td.cpn-col-periodo').textContent)", "período parcial não atualizou a célula associada");
      const celA = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB6300311\"] td.cpn-col-periodo').textContent");
      assert.match(celA, /1 pedido/);
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB8001\"] td.cpn-col-periodo').textContent.trim()"), "—", "parcial deve desligar a regra do zero");
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB8002\"] td.cpn-col-periodo').textContent.trim()"), "—");
      const avisos = await $t("#avisoDesempenho");
      assert.match(avisos, /parciais/);
      assert.match(avisos, /<img src=x onerror=/);
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#avisoDesempenho img').length"), 0, "aviso de desempenho com HTML não pode criar <img>");
      assert.strictEqual(await cdp.evaluate("typeof window.__xssAviso"), "undefined", "onerror do aviso de desempenho não pode executar");
      const card = await cdp.evaluate("document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"]').textContent");
      assert.match(card, /R\$\s?10,00/);
      assert.match(card, new RegExp(dataIsoBr(D6).replace(/\//g, "\\/") + " a " + dataIsoBr(HOJE).replace(/\//g, "\\/")));
    });

    await check("ADENDO 5: nada associado com total > 0 → células —, aviso de associação e lista intacta", async () => {
      await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"15\"]').click()");
      await waitFor(cdp, "/R\\$\\s?77,00/.test(document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"]').textContent)", "total do período de 15 dias não chegou ao cartão");
      await waitFor(cdp, "/Não foi possível associar/.test(document.getElementById('avisoDesempenho').textContent)", "aviso de não associação não apareceu");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length"), 3, "lista deve continuar intacta");
      const celulas = await cdp.evaluate("Array.from(document.querySelectorAll('#corpoCupons td.cpn-col-periodo')).map(function(td){ return td.textContent.trim(); })");
      assert.deepStrictEqual(celulas, ["—", "—", "—"]);
    });

    await check("ADENDO 5: erro 502 no desempenho → lista intacta, células — e aviso", async () => {
      await cdp.evaluate("window.__setCtx(49, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1", "conta 49 não carregou a lista");
      await waitFor(cdp, "/Falha ao consultar o desempenho/.test(document.getElementById('avisoDesempenho').textContent)", "aviso do erro 502 de desempenho não apareceu");
      await waitFor(cdp, "document.querySelector('#corpoCupons td.cpn-col-periodo').textContent.trim() === '—'", "célula do período deveria ficar — no erro");
      const texto = await cdp.evaluate("document.querySelector('#corpoCupons').textContent");
      assert.match(texto, /Cupom erro desempenho/);
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length"), 1);
      assert.strictEqual(await cdp.evaluate("document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"] .vf-kpi__value').textContent"), "—");
    });

    await check("ADENDO 5: Shopee → Período indisponível na Shopee nas células e cartão —", async () => {
      await cdp.evaluate("window.__setCtx(51, 'shopee')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1", "conta 51 Shopee não carregou");
      await waitFor(cdp, "document.querySelector('#corpoCupons td.cpn-col-periodo').textContent.trim() === 'Período indisponível na Shopee'", "célula Shopee deveria mostrar Período indisponível na Shopee");
      assert.strictEqual(await cdp.evaluate("document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"] .vf-kpi__value').textContent"), "—");
      assert.match(await $t("#avisoDesempenho"), /Período indisponível na Shopee/);
      assert.match(await $t("#periodoRotulo"), new RegExp(dataIsoBr(D29).replace(/\//g, "\\/") + " a " + dataIsoBr(HOJE).replace(/\//g, "\\/")));
    });

    await check("ADENDO 5: corrida de desempenho — resposta atrasada do período/conta anterior não sobrescreve a atual", async () => {
      await cdp.evaluate("window.__setCtx(50, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1", "conta 50 não carregou");
      await waitChamada((c) => c === "GET /api/cupons/contas/50/desempenho?de=" + D29 + "&ate=" + HOJE, "desempenho padrão da conta 50 não saiu");
      assert.strictEqual(await cdp.evaluate("document.querySelector('#corpoCupons td.cpn-col-periodo').textContent.trim()"), "carregando…", "célula deveria mostrar carregando… durante a consulta");
      await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"7\"]').click()");
      await waitChamada((c) => c === "GET /api/cupons/contas/50/desempenho?de=" + D6 + "&ate=" + HOJE, "desempenho de 7 dias da conta 50 não saiu");
      await waitFor(cdp, "/R\\$\\s?999,99/.test(document.querySelector('#corpoCupons td.cpn-col-periodo').textContent)", "resultado novo (7 dias) não apareceu");
      await sleep(1100);
      const cardDepois = await cdp.evaluate("document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"]').textContent");
      const celulaDepois = await cdp.evaluate("document.querySelector('#corpoCupons td.cpn-col-periodo').textContent");
      assert.match(cardDepois, /R\$\s?999,99/, "resposta velha (período anterior) sobrescreveu o cartão");
      assert.doesNotMatch(cardDepois, /111,11/);
      assert.match(celulaDepois, /R\$\s?999,99/, "resposta velha (período anterior) sobrescreveu a célula");
      assert.doesNotMatch(celulaDepois, /111,11/);

      // Corrida entre contas: 15 dias da conta 50 atrasa e a conta 51 assume.
      CENARIO.desempenho[50] = async ({ de, ate }) => {
        await sleep(900);
        return { body: desempenhoMeli(de, ate, { "C-MLB5000": { desconto_periodo: 555.55, pedidos_periodo: 5 } }, { desconto_periodo: 555.55, pedidos_periodo: 5 }, false, []) };
      };
      await cdp.evaluate("document.querySelector('#periodoAtalhos [data-periodo=\"15\"]').click()");
      await waitChamada((c) => c === "GET /api/cupons/contas/50/desempenho?de=" + D14 + "&ate=" + HOJE, "desempenho atrasado de 15 dias da conta 50 não saiu");
      await cdp.evaluate("window.__setCtx(51, 'shopee')");
      await waitFor(cdp, "document.querySelector('#corpoCupons td.cpn-col-periodo') && document.querySelector('#corpoCupons td.cpn-col-periodo').textContent.trim() === 'Período indisponível na Shopee'", "conta 51 não assumiu depois da troca");
      await sleep(1100);
      assert.strictEqual(await cdp.evaluate("document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"] .vf-kpi__value').textContent"), "—");
      assert.doesNotMatch(await cdp.evaluate("document.getElementById('resumoCupons').textContent + ' ' + document.getElementById('corpoCupons').textContent"), /555,55/, "resposta atrasada da conta anterior vazou para a conta atual");
    });

    await check("ADENDO 5: exclusivo com ações do servidor — risco + checkbox obrigatório, Confirmar desabilitado, executar com confirmacaoReforcada:true, avisos de renovação e recusa ML", async () => {
      await cdp.evaluate("window.__setCtx(53, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1 && !document.getElementById('btnCriarCupom').disabled", "conta 53 exclusiva não carregou");
      const textoLinha = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLBEXC01\"]').textContent");
      assert.match(textoLinha, /Exclusivo Minha página/);
      assert.doesNotMatch(textoLinha, /não permite/i, "não pode haver nota preventiva 'não permite'");
      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLBEXC01\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && /Cupom seguidores/.test(document.getElementById('detalheCabecalho').textContent)", "detalhe do exclusivo não abriu");
      assert.strictEqual(await cdp.evaluate("document.getElementById('detalheAcoes').hidden"), false, "botões deveriam vir das ações do servidor");
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheEditar').hidden"), false);
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheEncerrar').hidden"), false);
      assert.strictEqual(await cdp.evaluate("document.getElementById('btnDetalheExcluir').hidden"), true);
      assert.strictEqual(await cdp.evaluate("document.getElementById('detalheNotaLeitura').hidden"), true, "exclusivo não é mais somente leitura no front");
      assert.doesNotMatch(await $t("#detalheCabecalho"), /não permite/i);

      const execsAntes = escritasDe(/\/contas\/53\/executar$/, 53).length;
      await cdp.evaluate("document.getElementById('btnDetalheEncerrar').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]'))", "revisão do exclusivo não apareceu");
      const rev = await $t("#opPainel");
      assert.match(rev, /Cupom exclusivo \(seguidores, carrinho abandonado etc\.\): a alteração afeta compradores reais\./);
      assert.match(rev, /Encerrar\/excluir interrompe a renovação automática\./);
      assert.match(rev, /Entendo que esta alteração afeta compradores reais/);
      assert.match(rev, /<img src=x onerror=/);
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#opPainel img').length"), 0, "aviso/risco do preparar com HTML não pode criar <img>");
      assert.strictEqual(await cdp.evaluate("typeof window.__xssPrep"), "undefined", "onerror do preparar não pode executar");
      assert.doesNotMatch(rev, /não permite/i, "revisão não pode trazer nota preventiva 'não permite'");
      assert.strictEqual(await cdp.evaluate("document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]').disabled"), true, "Confirmar deve começar desabilitado sem marcar o checkbox");
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]').click()");
      await sleep(120);
      assert.strictEqual(escritasDe(/\/contas\/53\/executar$/, 53).length, execsAntes, "Confirmar desabilitado não pode enviar executar");
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-confirmo]').click()");
      await waitFor(cdp, "document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]').disabled === false", "Confirmar não habilitou após marcar o checkbox");
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden && /Cupom encerrado\\./.test(document.getElementById('avisoOperacao').textContent)", "encerramento do exclusivo não concluiu");
      const execs = escritasDe(/\/contas\/53\/executar$/, 53);
      assert.strictEqual(execs.length, execsAntes + 1);
      const corpoExec = execs[execs.length - 1].body;
      assert.strictEqual(corpoExec.confirmacaoReforcada, true, "executar deveria enviar confirmacaoReforcada:true");
      assert.match(corpoExec.idempotencyKey, /^[A-Za-z0-9_-]{8,100}$/);

      // Erro de recusa do ML (422) mostra a mensagem do servidor, sem retry.
      CENARIO.recusaExclusivo = true;
      await waitFor(cdp, "Boolean(document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLBEXC01\"]'))", "linha do exclusivo não voltou após encerrar");
      await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLBEXC01\"] [data-acao=detalhe]').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').classList.contains('is-open') && document.getElementById('detalheId').textContent === 'C-MLBEXC01' && /Cupom seguidores/.test(document.getElementById('detalheCabecalho').textContent) && !document.getElementById('btnDetalheEncerrar').hidden", "detalhe do exclusivo não reabriu");
      await cdp.evaluate("document.getElementById('btnDetalheEncerrar').click()");
      await waitFor(cdp, "Boolean(document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]'))", "2ª revisão do exclusivo não apareceu");
      assert.doesNotMatch(await $t("#opPainel"), /não permite/i, "antes de executar não pode haver nota 'não permite'");
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-confirmo]').click()");
      await waitFor(cdp, "document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]').disabled === false", "Confirmar (2ª) não habilitou");
      const execsAntesErro = escritasDe(/\/contas\/53\/executar$/, 53).length;
      await cdp.evaluate("document.querySelector('#opPainel [data-cpn-acao=\"confirmar\"]').click()");
      await waitFor(cdp, "/O Mercado Livre não permite alterar este cupom pela API; use o Seller Center\\./.test(document.getElementById('opPainel').textContent)", "mensagem do servidor de ML_CUPOM_EXCLUSIVO_RECUSADO não apareceu");
      assert.match(await $t("#opPainel"), /\[ML_CUPOM_EXCLUSIVO_RECUSADO\]/);
      await sleep(350);
      assert.strictEqual(escritasDe(/\/contas\/53\/executar$/, 53).length, execsAntesErro + 1, "recusa não pode ter retry automático");
      CENARIO.recusaExclusivo = false;
      await cdp.evaluate("document.getElementById('btnDetalheFechar').click()");
      await waitFor(cdp, "document.getElementById('cardDetalhe').hidden", "detalhe não fechou após recusa");
    });

    await check("ADENDO 5: associação ambígua (C-MLB6300311 e C-ABC6300311 na mesma chave 6300311) → ambos —, sem R$ 0,00 e aviso de associação", async () => {
      await cdp.evaluate("window.__setCtx(54, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 2", "conta 54 não carregou");
      await waitFor(cdp, "/R\\$\\s?10,00/.test(document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"]').textContent)", "total de 10,00 não chegou ao cartão da conta 54");
      await waitFor(cdp, "/Não foi possível associar o desconto do período a cada cupom/.test(document.getElementById('avisoDesempenho').textContent)", "aviso de associação ambígua não apareceu");
      const celulas = await cdp.evaluate("Array.from(document.querySelectorAll('#corpoCupons td.cpn-col-periodo')).map(function(td){ return td.textContent.trim(); })");
      assert.deepStrictEqual(celulas, ["—", "—"], "cupons que compartilham a chave ambígua não podem receber valor");
      assert.doesNotMatch(await cdp.evaluate("document.querySelector('#corpoCupons').textContent"), /R\$\s?0,00/, "zero real não pode ser exibido com associação ambígua");
      assert.strictEqual(await cdp.evaluate("document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length"), 2, "lista deve continuar intacta");
    });

    await check("ADENDO 6: parcial com total null → cartão Desconto concedido no período e coluna No período mostram — (nunca R$ 0,00)", async () => {
      await cdp.evaluate("window.__setCtx(55, 'meli')");
      await waitFor(cdp, "document.querySelectorAll('#corpoCupons tr[data-cupom-id]').length === 1", "conta 55 não carregou");
      await waitFor(cdp, "/Valores parciais: nenhum dia completo lido/.test(document.getElementById('avisoDesempenho').textContent)", "aviso de parcial sem dia completo não apareceu");
      const coluna = await cdp.evaluate("document.querySelector('#corpoCupons tr[data-cupom-id=\"C-MLB5500\"] td.cpn-col-periodo').textContent.trim()");
      assert.strictEqual(coluna, "—", "coluna No período deveria ser — com total null e parcial");
      const cartao = await cdp.evaluate("document.querySelector('#resumoCupons [data-kpi=\"desconto_periodo\"] .vf-kpi__value').textContent");
      assert.strictEqual(cartao, "—", "cartão Desconto concedido no período deveria ser — com total null e parcial");
      assert.doesNotMatch(
        await cdp.evaluate("document.getElementById('corpoCupons').textContent + ' ' + document.getElementById('resumoCupons').textContent"),
        /R\$\s?0,00/,
        "não pode aparecer R$ 0,00 com parcial e nada achado"
      );
    });

    assert.deepStrictEqual(excecoes, [], "exceções no navegador: " + excecoes.join(" | "));
    console.log(`\n${checks} verificações ok — cupons-ui`);
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    server.close();
    try { fs.rmSync(perfil, { recursive: true, force: true }); } catch (_) { /* perfil ainda em uso */ }
  }
}

run().catch((e) => { console.error("FAIL", e && e.stack || e); process.exit(1); });
