// server/tests/financeiroComparativoAnaliseRotas.test.js
//
// Rota POST /financeiro/:cliente/comparativo/analise (OC-ia):
//   - ordem dos portões (auth → automações → carteira → limitador → controller);
//   - limitador em memória: 6 por 10 min, 1 em andamento, liberação em
//     close/finish e liberação após erro;
//   - HTTP real (express + router real + auth JWT + pool mockado): 403 fora da
//     carteira e conta de outro cliente ANTES da IA, FOCO_INVALIDO, números
//     falsos do body ignorados (prompt só com os recalculados), envelope 200;
//   - provedor de IA sempre falso (nunca chama rede).

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const http = require("http");
const { EventEmitter } = require("events");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../config/database");
const { getJwtSecret } = require("../config/jwtSecret");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");
const router = require("../routes/financeiroComparativoAnaliseRoutes");
const aiProvider = require("../services/ai/aiProvider");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

// ── Mundo mockado ────────────────────────────────────────────────────────────
const USERS = { 10: { id: 10, role: "membro", ativo: true, nome: "Gestor Teste" } };
const CLIENTES = {
  1: { id: 1, slug: "loja-teste", nome: "Loja Teste", ativo: true },
  2: { id: 2, slug: "outro-cli", nome: "Outro Cliente", ativo: true },
};
const CONTAS = {
  48: { id: 48, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Principal" },
  99: { id: 99, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Outra Loja" },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200 };
const MEMBROS = { 10: [100] };
const acessa = (u, c) => (MEMBROS[u] || []).includes(CLIENTE_SQUAD[c]);

function resumoDe(valores) {
  return {
    grossRevenueTotal: valores.gross,
    paidRevenueTotal: valores.paid,
    contributionProfitTotal: valores.lc,
    contributionMarginCalculated: valores.mc / 100,
    adsTotal: valores.ads,
    tacos: valores.tacos / 100,
    tacox: valores.tacox / 100,
    finalResult: valores.rf,
    calculatedCoveragePercent: valores.cob,
    revenueCalculable: valores.gross,
    calculationMode: "real_meli",
    visaoFinanceira: "vendas",
  };
}

const ENTREGAS = [
  {
    id: 10, cliente_id: 1, cliente_conta_id: 48, periodo: "2026-09", status: "publicado", publicado: true,
    created_at: "2026-10-03T12:00:00.000Z", published_at: "2026-10-03T12:00:00.000Z",
    token_publico: null, marketplace_payload: "meli",
    summary: resumoDe({ gross: 1000, paid: 900, lc: 200, mc: 20, ads: 50, tacos: 5, tacox: 5.5, rf: 150, cob: 98.5 }),
    metadados: { fonteVendas: "planilha", ads: 50, marketplace: "meli" },
    linhas_completas: true, linhas: [],
  },
  {
    id: 11, cliente_id: 1, cliente_conta_id: 48, periodo: "2026-10", status: "publicado", publicado: true,
    created_at: "2026-11-03T12:00:00.000Z", published_at: "2026-11-03T12:00:00.000Z",
    token_publico: null, marketplace_payload: "meli",
    summary: resumoDe({ gross: 1200, paid: 1050, lc: 240, mc: 20, ads: 60, tacos: 5, tacox: 5.5, rf: 180, cob: 98.5 }),
    metadados: { fonteVendas: "planilha", ads: 60, marketplace: "meli" },
    linhas_completas: true, linhas: [],
  },
];

let sqlLog = [];
function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  sqlLog.push(q);
  if (q.includes("SELECT * FROM users WHERE id = $1")) {
    const u = USERS[Number(params[0])];
    return { rows: u ? [u] : [] };
  }
  if (q.includes("FROM clientes WHERE slug = $1")) {
    const c = Object.values(CLIENTES).find((x) => x.slug === params[0]);
    return { rows: c ? [c] : [] };
  }
  if (q.includes("FROM clientes WHERE id = $1")) {
    const c = CLIENTES[Number(params[0])];
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) {
    return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_ADMIN")) return { rows: CLIENTES[Number(params[0])] ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_SELLER")) return { rows: [] };
  if (q.includes("SELECT * FROM cliente_contas WHERE id = $1")) {
    const c = CONTAS[Number(params[0])];
    return { rows: c ? [c] : [] };
  }
  if (q.includes("FROM entregas_cliente WHERE tipo = 'fechamento_mensal'") && q.includes("OR cliente_conta_id IS NULL")) {
    const clienteId = Number(params[0]);
    const contaId = Number(params[1]);
    const rows = ENTREGAS
      .filter((e) => e.cliente_id === clienteId && (e.cliente_conta_id === contaId || e.cliente_conta_id === null))
      .map((e) => ({
        id: e.id, cliente_conta_id: e.cliente_conta_id, periodo: e.periodo, status: e.status,
        publicado: e.publicado, teve_link: e.token_publico !== null, created_at: e.created_at,
        published_at: e.published_at, marketplace_payload: e.marketplace_payload,
      }));
    return { rows };
  }
  if (q.includes("payload_json->'summary' AS summary")) {
    const ids = Array.isArray(params[0]) ? params[0].map(Number) : [];
    const clienteId = Number(params[1]);
    const contaId = Number(params[2]);
    const rows = ENTREGAS
      .filter((e) => ids.includes(e.id) && e.cliente_id === clienteId && e.cliente_conta_id === contaId)
      .map((e) => ({ id: e.id, summary: e.summary, metadados: e.metadados, linhas_completas: e.linhas_completas }));
    return { rows };
  }
  if (q.includes("payload_json->'detailedRows' AS linhas")) {
    const ids = Array.isArray(params[0]) ? params[0].map(Number) : [];
    const clienteId = Number(params[1]);
    const contaId = Number(params[2]);
    const rows = ENTREGAS
      .filter((e) => ids.includes(e.id) && e.cliente_id === clienteId && e.cliente_conta_id === contaId)
      .map((e) => ({ id: e.id, linhas: e.linhas }));
    return { rows };
  }
  return { rows: [] };
}

function limparLimitador() {
  router._analisesPorUsuario.clear();
  router._analisesEmAndamento.clear();
}

function fakeRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = null;
  res.set = (k, v) => { res.headers[String(k).toLowerCase()] = v; return res; };
  res.status = (s) => { res.statusCode = s; return res; };
  res.json = (b) => { res.body = b; res.emit("finish"); return res; };
  return res;
}

function chamarLimitador(id, { finalizar = true } = {}) {
  const req = { user: { id } };
  const res = fakeRes();
  let passou = false;
  router._limitarAnalises(req, res, () => { passou = true; });
  if (passou && finalizar) res.status(200).json({ ok: true }); // emite finish
  return { req, res, passou };
}

const respostaIAValida = {
  resumo: "Em outubro a receita bruta foi de R$ 1.200,00, contra R$ 1.000,00 em setembro.",
  melhorou: ["O lucro de contribuição subiu R$ 40,00."],
  piorou: ["A margem de contribuição ficou estável em 20%."],
  causas: ["O aumento pode ter relação com o investimento em anúncios."],
  acoes: [{ titulo: "Manter o ritmo", desc: "Seguir acompanhando a receita bruta.", prioridade: "media" }],
};

async function run() {
  // ── Estrutura da rota ─────────────────────────────────────────────────────
  {
    const rotas = router.stack.filter((l) => l.route).map((l) => l.route);
    ok("router tem exatamente 1 rota", rotas.length === 1);
    ok("rota é POST /:cliente/comparativo/analise",
      rotas[0].path === "/:cliente/comparativo/analise"
      && rotas[0].methods.post === true && rotas[0].methods.get === undefined);
    const pilha = rotas[0].stack.map((s) => s.handle);
    ok("portões na ordem: auth → automações → carteira → limitador → controller",
      pilha[0] === authMiddleware
      && pilha[1] === requireAutomacoesAccess
      && pilha[2].name === "carteiraClienteGuard"
      && pilha[3] === router._limitarAnalises
      && pilha[4].name === "analise"
      && pilha.length === 5);
    ok("Maps do limitador expostos para teste",
      router._analisesPorUsuario instanceof Map && router._analisesEmAndamento instanceof Map);
  }

  // ── Limitador (unidade) ───────────────────────────────────────────────────
  {
    limparLimitador();
    for (let i = 1; i <= 6; i += 1) {
      const r = chamarLimitador(55);
      ok(`limitador: análise ${i}/6 passa`, r.passou === true && r.res.statusCode === 200);
      ok(`limitador: trava liberada em finish na ${i}ª`, router._analisesEmAndamento.size === 0);
    }
    const sétima = chamarLimitador(55);
    ok("limitador: 7ª em 10 min → 429 LIMITE_ANALISES",
      sétima.passou === false && sétima.res.statusCode === 429 && sétima.res.body.code === "LIMITE_ANALISES");
    ok("limitador: 429 traz Retry-After (1..600 s)",
      Number(sétima.res.headers["retry-after"]) >= 1 && Number(sétima.res.headers["retry-after"]) <= 600);
    ok("limitador: cota é por usuário (outro usuário passa)", chamarLimitador(56).passou === true);

    // Janela expirada libera de novo.
    router._analisesPorUsuario.get("55").expira = Date.now() - 1;
    ok("limitador: janela expirada libera nova cota", chamarLimitador(55).passou === true);
  }

  {
    limparLimitador();
    const primeira = chamarLimitador(60, { finalizar: false });
    ok("simultânea: 1ª passa e segura a trava", primeira.passou === true && router._analisesEmAndamento.has("60"));
    const segunda = chamarLimitador(60);
    ok("simultânea: 2ª → 429 LIMITE_ANALISES",
      segunda.passou === false && segunda.res.statusCode === 429 && segunda.res.body.code === "LIMITE_ANALISES");
    ok("simultânea: 2ª traz Retry-After", Number(segunda.res.headers["retry-after"]) >= 1);
    ok("simultânea: 2ª não consome nova cota", router._analisesPorUsuario.get("60").quantidade === 1);

    // Liberação em close (ex.: erro/cliente abortou).
    primeira.res.status(500).json({ ok: false }); // emite finish
    ok("liberação: finish libera a trava mesmo após erro", router._analisesEmAndamento.size === 0);
    ok("liberação: próxima passa", chamarLimitador(60).passou === true);

    // Liberação em close (sem finish).
    const terceira = chamarLimitador(61, { finalizar: false });
    ok("close: 1ª passa e segura", terceira.passou === true && router._analisesEmAndamento.has("61"));
    terceira.res.emit("close");
    ok("close: evento close libera a trava", router._analisesEmAndamento.size === 0);
    ok("close: próxima passa", chamarLimitador(61).passou === true);
  }

  // ── HTTP real ─────────────────────────────────────────────────────────────
  const app = express();
  app.use(express.json());
  app.use("/financeiro", router);
  const servidor = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${servidor.address().port}`;
  const token = jwt.sign({ id: 10 }, getJwtSecret());
  const originalQuery = pool.query;
  const originalFetch = global.fetch;
  const originalGerar = aiProvider.gerarJSON;
  let fetchCalls = 0;
  let aiCalls = [];
  let aiResposta = async () => ({ ok: true, data: respostaIAValida });

  pool.query = async (sql, params) => mock(sql, params);
  global.fetch = async () => { fetchCalls += 1; throw new Error("rede proibida no teste"); };
  aiProvider.gerarJSON = async (opts) => {
    aiCalls.push(opts);
    return aiResposta(opts);
  };

  function post(cliente, body, userToken = token) {
    return new Promise((resolve, reject) => {
      const dados = Buffer.from(JSON.stringify(body));
      const req = http.request({
        host: "127.0.0.1",
        port: servidor.address().port,
        path: `/financeiro/${cliente}/comparativo/analise`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": dados.length,
          Authorization: `Bearer ${userToken}`,
        },
      }, (resp) => {
        const partes = [];
        resp.on("data", (c) => partes.push(c));
        resp.on("end", () => {
          const txt = Buffer.concat(partes).toString("utf8");
          let json = null;
          try { json = JSON.parse(txt); } catch (_) { /* sem corpo */ }
          resolve({
            status: resp.statusCode,
            json,
            raw: txt,
            headers: { get: (k) => resp.headers[String(k).toLowerCase()] ?? null },
          });
        });
      });
      req.on("error", reject);
      req.end(dados);
    });
  }

  try {
    // 403 fora da carteira: barrado ANTES da IA e sem consumir cota.
    limparLimitador();
    aiCalls = [];
    sqlLog = [];
    const fora = await post("outro-cli", { clienteContaId: 99, periodo: "2026-10", meses: 6 });
    ok("fora da carteira → 403 CLIENTE_FORA_DA_CARTEIRA",
      fora.status === 403 && fora.json && fora.json.ok === false && fora.json.code === "CLIENTE_FORA_DA_CARTEIRA");
    ok("fora da carteira: IA não é chamada", aiCalls.length === 0);
    ok("fora da carteira: limitador nem roda", router._analisesPorUsuario.size === 0 && router._analisesEmAndamento.size === 0);

    // Conta de outro cliente: 403 do serviço ANTES da IA.
    limparLimitador();
    aiCalls = [];
    const outraConta = await post("loja-teste", { clienteContaId: 99, periodo: "2026-10", meses: 6 });
    ok("conta de outro cliente → 403 CONTA_NAO_PERTENCE_AO_CLIENTE",
      outraConta.status === 403 && outraConta.json && outraConta.json.ok === false
      && outraConta.json.code === "CONTA_NAO_PERTENCE_AO_CLIENTE");
    ok("conta de outro cliente: IA não é chamada", aiCalls.length === 0);
    ok("conta de outro cliente: trava liberada depois da resposta", router._analisesEmAndamento.size === 0);
    ok("conta de outro cliente: nenhuma escrita/DDL no banco",
      !sqlLog.some((q) => /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(q)));

    // FOCO_INVALIDO via HTTP (400) e cota pode ser consumida por inválido.
    limparLimitador();
    aiCalls = [];
    const foco = await post("loja-teste", { clienteContaId: 48, periodo: "2026-10", meses: 6, foco: 123 });
    ok("foco inválido → 400 FOCO_INVALIDO", foco.status === 400 && foco.json && foco.json.code === "FOCO_INVALIDO");
    ok("foco inválido: IA não é chamada", aiCalls.length === 0);

    // Feliz: números falsos no body são ignorados; prompt só tem os recalculados.
    limparLimitador();
    aiCalls = [];
    sqlLog = [];
    fetchCalls = 0;
    const bodyComLixo = {
      clienteContaId: 48, periodo: "2026-10", meses: 6, foco: "foque na margem de contribuição",
      receitaBruta: 999999.99, lc: 777777.77, resumo: "texto falso do body", analise: { resumo: "falso" },
    };
    const feliz = await post("loja-teste", bodyComLixo);
    ok("feliz: HTTP 200 com envelope ok:true", feliz.status === 200 && feliz.json && feliz.json.ok === true);
    ok("feliz: contexto igual ao do GET",
      JSON.stringify(feliz.json.contexto) === JSON.stringify({
        clienteId: 1, clienteSlug: "loja-teste", clienteNome: "Loja Teste",
        clienteContaId: 48, contaNome: "Principal", marketplace: "meli",
        periodo: "2026-10", meses: 6, de: "2026-05", ate: "2026-10",
      }));
    ok("feliz: análise validada no envelope", feliz.json.analise.resumo.startsWith("Em outubro")
      && feliz.json.trechosRetirados === 0 && /^\d{4}-\d{2}-\d{2}T/.test(feliz.json.geradoEm));
    ok("feliz: resposta tem exatamente as chaves do contrato",
      JSON.stringify(Object.keys(feliz.json).sort()) === JSON.stringify(["analise", "contexto", "geradoEm", "ok", "trechosRetirados"]));
    ok("feliz: IA chamada 1x com a task nova e parâmetros do contrato",
      aiCalls.length === 1 && aiCalls[0].task === "financeiro_comparativo"
      && aiCalls[0].maxTokens === 2500 && aiCalls[0].temperature === 0.3);
    const prompt = aiCalls[0].prompt;
    ok("feliz: prompt só tem os números recalculados (sem os falsos do body)",
      prompt.includes("R$ 1.200,00") && prompt.includes("R$ 1.000,00")
      && !prompt.includes("999999") && !prompt.includes("777777")
      && !prompt.includes("texto falso do body") && !prompt.includes("falso"));
    ok("feliz: foco entra saneado na marca", prompt.includes("<foco_do_usuario>\nfoque na margem de contribuição\n</foco_do_usuario>"));
    ok("feliz: nenhuma chamada de rede real (fetch 0)", fetchCalls === 0);
    ok("feliz: trava liberada depois da resposta", router._analisesEmAndamento.size === 0);

    // Simultânea via HTTP: 2ª durante a 1ª → 429 SEM chamar a IA.
    limparLimitador();
    aiCalls = [];
    let soltar;
    aiResposta = () => new Promise((resolve) => { soltar = () => resolve({ ok: true, data: respostaIAValida }); });
    const primeiraPromise = post("loja-teste", { clienteContaId: 48, periodo: "2026-10", meses: 6 });
    const esperarIA = Date.now() + 2000;
    while (aiCalls.length === 0 && Date.now() < esperarIA) await new Promise((r) => setTimeout(r, 10));
    ok("simultânea HTTP: 1ª chegou à IA", aiCalls.length === 1);
    const segundaHTTP = await post("loja-teste", { clienteContaId: 48, periodo: "2026-10", meses: 6 });
    ok("simultânea HTTP: 2ª → 429 LIMITE_ANALISES com Retry-After",
      segundaHTTP.status === 429 && segundaHTTP.json.code === "LIMITE_ANALISES"
      && Number(segundaHTTP.headers.get("retry-after")) >= 1);
    ok("simultânea HTTP: 2ª não chama a IA", aiCalls.length === 1);
    soltar();
    const primeiraResp = await primeiraPromise;
    ok("simultânea HTTP: 1ª termina em 200", primeiraResp.status === 200 && primeiraResp.json.ok === true);
    await new Promise((r) => setTimeout(r, 20));
    ok("simultânea HTTP: trava liberada após a 1ª", router._analisesEmAndamento.size === 0);
    aiResposta = async () => ({ ok: true, data: respostaIAValida });
    const depois = await post("loja-teste", { clienteContaId: 48, periodo: "2026-10", meses: 6 });
    ok("simultânea HTTP: próxima depois da 1ª passa", depois.status === 200 && aiCalls.length === 2);

    // Cota via HTTP: 6 pedidos inválidos consomem e o 7º é 429.
    limparLimitador();
    aiCalls = [];
    for (let i = 1; i <= 6; i += 1) {
      const r = await post("loja-teste", { clienteContaId: 48, periodo: "2026-10", meses: 6, foco: 5 });
      ok(`cota HTTP: pedido inválido ${i}/6 → 400`, r.status === 400 && r.json.code === "FOCO_INVALIDO");
    }
    const setimoHTTP = await post("loja-teste", { clienteContaId: 48, periodo: "2026-10", meses: 6, foco: 5 });
    ok("cota HTTP: 7º → 429 LIMITE_ANALISES com Retry-After",
      setimoHTTP.status === 429 && setimoHTTP.json.code === "LIMITE_ANALISES"
      && Number(setimoHTTP.headers.get("retry-after")) >= 1);
    ok("cota HTTP: nenhuma IA chamada nos inválidos", aiCalls.length === 0);
  } finally {
    aiProvider.gerarJSON = originalGerar;
    global.fetch = originalFetch;
    pool.query = originalQuery;
    await new Promise((resolve) => servidor.close(resolve));
  }

  console.log(`\nfinanceiroComparativoAnaliseRotas.test.js: ${checks} verificações passaram.`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
