// Fechamento Shopee via API — persistência no Financeiro V3 (serviço + rotas).
// Extração gravada, recálculo sem Shopee, salvar com impressão conferida,
// reabrir com a base CONGELADA, isolamento entre Contas e guardas de acesso.
// Valores SINTÉTICOS; sem rede, sem banco (repositório em memória — o SQL real
// está em shopeeFechamentoApiPersistencia.postgres.cjs).
const assert = require("assert");
const http = require("http");
const path = require("path");
const express = require("express");

// Carteira FALSA antes de carregar o middleware real: user 2 só enxerga "cli".
const authzPath = require.resolve("../services/squads/authorizationService");
require.cache[authzPath] = {
  id: authzPath, filename: authzPath, loaded: true,
  exports: {
    assertClienteNaCarteira: async (user, ref) => {
      if (user.role === "admin" || (user.id === 2 && ref === "cli")) return { id: 1, slug: ref, nome: "Cliente", ativo: true };
      const e = new Error("Cliente fora da sua carteira."); e.statusCode = 403; e.code = "CLIENTE_FORA_DA_CARTEIRA"; throw e;
    },
    assertClienteContaNaCarteira: async () => { throw new Error("não usado"); },
    assertBaseNaCarteira: async () => { throw new Error("não usado"); },
  },
};

const svc = require("../services/shopee/fechamento/fechamentoShopeeApiService");
const { impressaoResultado } = require("../services/shopee/fechamento/fechamentoShopeeApiRepository");
const { repoShopeeFechamentoMemoria } = require("./helpers/repoShopeeFechamentoMemoria");
const { criarRouter, requireAcessoFechamentoShopeeApi } = require("../routes/shopeeFechamentoApiRoutes");

let checks = 0;
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
function ok(label, cond) {
  assert.ok(cond, label);
  checks += 1;
  console.log(`  ok  ${label}`);
}
async function rejeita(label, fn, code) {
  await assert.rejects(fn, (e) => {
    assert.strictEqual(e.code, code, `${label}: code ${e.code} (${e.message})`);
    return true;
  });
  checks += 1;
  console.log(`  ok  ${label}`);
}

function oi(escrow, itens) {
  const preco = itens.reduce((s, i) => s + i.discounted_price, 0);
  return { escrow_amount: escrow, escrow_amount_after_adjustment: escrow, order_discounted_price: preco, commission_fee: 1, service_fee: 1, items: itens };
}
function it(itemId, preco, qtd = 1) {
  return { item_id: itemId, model_id: 0, item_sku: "", model_sku: "", item_name: `P${itemId}`, discounted_price: preco, quantity_purchased: qtd, discount_from_voucher_seller: 0 };
}
function ped(sn, status, escrow) {
  return { orderSn: sn, statusLista: status, detalhe: { order_sn: sn, order_status: status, currency: "BRL", create_time: 1793600000, pay_time: 1793600100 }, escrow, escrowOrigem: "batch" };
}
function snapshotDe(contaId) {
  return {
    versao: 1, competencia: "2026-11", app: "erp", extraidoEm: "2026-12-01T12:00:00.000Z",
    conta: { id: contaId }, liberacoes: { disponivel: true, liberacoes: { A: { payoutAmount: 80 } } },
    cobertura: { pedidosListados: 2, pedidosNoSnapshot: 2, comDetalhe: 2, comEscrow: 2, pedidosComErro: [] },
    erros: [], avisos: [],
    pedidos: [ped("A", "COMPLETED", { order_income: oi(80, [it(1, 100)]) }), ped("B", "COMPLETED", { order_income: oi(40, [it(2, 50)]) })],
  };
}

function montarDeps() {
  const estado = { extracoes: 0, custo1: 40, entregas: [] };
  const deps = {
    db: {},
    now: () => Date.parse("2026-12-11T15:00:00Z"),
    resolverClientePorIdOuSlug: async ({ clienteSlug }) => (clienteSlug === "outro" ? { id: 2, slug: "outro", nome: "Outro" } : { id: 1, slug: "cli", nome: "Cliente" }),
    obterConta: async (id) => ({ id, cliente_id: id === 8 ? 2 : 1, nome: `Loja ${id}`, ativo: true, marketplace: "shopee", external_account_id: "55" }),
    contaLiberada: (id) => [7, 8].includes(Number(id)),
    readLiveConfig: () => ({ configured: true, faltando: [] }),
    lerGrantLive: async () => ({ status: "active", shop_id: 55, access_token_expires_at: new Date(Date.parse("2026-12-11T18:00:00Z")) }),
    buildCostRowsFromBase: async () => ({
      base: { id: 3, slug: "b", nome: "Base" },
      costRows: [
        { "id do item": "1", "id model": "", sku: "", custo: estado.custo1, imposto: 10 },
        { "id do item": "2", "id model": "", sku: "", custo: 10, imposto: 10 },
      ],
    }),
    criarTokenProvider: () => ({}),
    createShopeeShopApi: () => ({}),
    extrair: async ({ conta }) => { estado.extracoes += 1; return snapshotDe(conta.id); },
    repo: repoShopeeFechamentoMemoria(),
    criarEntrega: async ({ body }) => {
      const existente = estado.entregas.find((e) => e.cliente_conta_id === body.cliente_conta_id && e.periodo === body.periodo);
      if (existente && !body.substituir) {
        const e = new Error("Ja existe"); e.statusCode = 409; e.code = "ENTREGA_JA_EXISTE";
        e.payload = { ok: false, code: "ENTREGA_JA_EXISTE", erro: "Ja existe", entregaId: existente.id, publicado: false };
        throw e;
      }
      if (existente) { Object.assign(existente, body); return { ok: true, entrega: existente }; }
      const entrega = { id: estado.entregas.length + 100, status: "rascunho", publicado: false, ...body };
      estado.entregas.push(entrega);
      return { ok: true, entrega };
    },
  };
  return { deps, estado };
}

const P = { clienteSlugRaw: "cli", clienteContaIdRaw: 7, periodoRaw: "2026-11" };

async function testarServico() {
  const { deps, estado } = montarDeps();

  const st0 = await svc.obterStatusFechamentoShopeeApi(P, deps);
  eq("status sem extração gravada", st0.ultimaExtracao, null);
  await rejeita("processar com origem salva sem extração → 404", () => svc.gerarFechamentoShopeeApi({ ...P, origem: "salva" }, deps), "SEM_EXTRACAO_SALVA");
  await rejeita("origem desconhecida recusada", () => svc.gerarFechamentoShopeeApi({ ...P, origem: "planilha" }, deps), "ORIGEM_INVALIDA");

  // 1ª: vai à Shopee e GRAVA a extração
  const r1 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee", ajustesRaw: { ads: "" } }, deps);
  eq("nova extração chama a Shopee uma vez", estado.extracoes, 1);
  ok("extração gravada devolvida", r1.extracao && r1.extracao.id === 1 && /^[0-9a-f]{64}$/.test(r1.extracao.sha256));
  ok("impressão do resultado devolvida", /^[0-9a-f]{64}$/.test(r1.resultadoSha256));
  eq("receita concluída (2 vendas)", r1.summary.grossRevenueTotal, 150);
  const st1 = await svc.obterStatusFechamentoShopeeApi(P, deps);
  eq("status mostra a extração gravada", st1.ultimaExtracao && st1.ultimaExtracao.id, 1);

  // 2ª: mesma extração, SEM Shopee, mesmo número
  const r2 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: { ads: "" } }, deps);
  eq("extração salva não chama a Shopee", estado.extracoes, 1);
  eq("extração salva → mesma impressão", r2.resultadoSha256, r1.resultadoSha256);
  eq("origem declarada", r2.origem, "salva");

  // Ads alterado, sem Shopee: muda o resultado final
  const r3 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" } }, deps);
  eq("alterar Ads não chama a Shopee", estado.extracoes, 1);
  ok("alterar Ads muda a impressão", r3.resultadoSha256 !== r1.resultadoSha256);
  eq("resultado final com despesas informadas", r3.summary.finalResult, Math.round((r3.summary.contributionProfitTotal - 10) * 100) / 100);

  // Salvar exige a impressão que o gestor viu
  await rejeita("salvar sem impressão recusado", () => svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: {} }, deps), "RESULTADO_OBRIGATORIO");
  await rejeita("salvar com impressão de outro resultado → 409", () => svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: { ads: "" }, resultadoSha256Raw: r3.resultadoSha256 }, deps), "RESULTADO_DIVERGENTE");
  const s1 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" }, resultadoSha256Raw: r3.resultadoSha256, userId: 5 }, deps);
  ok("salvar cria entrega rascunho", s1.entrega && s1.entrega.status === "rascunho");
  const body = estado.entregas[0];
  eq("entrega é da Conta e competência", [body.cliente_conta_id, body.periodo, body.tipo], [7, "2026-11", "fechamento_mensal"]);
  const pj = body.payload_json;
  eq("payload aponta para o cálculo e a extração", [pj.metadados.shopeeApi.calculoId, pj.metadados.shopeeApi.extracaoId], [s1.calculo.id, 1]);
  eq("payload grava o summary que foi visto", pj.summary.finalResult, r3.summary.finalResult);
  eq("payload: fonte api-shopee, marketplace shopee", [pj.metadados.fonteVendas, pj.marketplace], ["api-shopee", "shopee"]);
  const texto = JSON.stringify(pj);
  ok("payload NÃO carrega snapshot cru nem base de custos", !/order_income|escrow_amount|"custo":40|costRows/.test(texto));
  eq("cálculo congela a base", deps.repo.calculos[0].costRows.length, 2);

  // Duplicidade: mesmo contrato do Mercado Livre
  await rejeita("salvar de novo sem substituir → ENTREGA_JA_EXISTE", () => svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" }, resultadoSha256Raw: r3.resultadoSha256 }, deps), "ENTREGA_JA_EXISTE");
  const s2 = await svc.salvarFechamentoShopeeApi({ ...P, extracaoIdRaw: 1, ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" }, resultadoSha256Raw: r3.resultadoSha256, substituir: true }, deps);
  eq("substituir reaproveita o mesmo cálculo (sem linha órfã)", [s2.calculo.id, deps.repo.calculos.length], [s1.calculo.id, 1]);

  // A base muda DEPOIS de salvar
  estado.custo1 = 70;
  const r4 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "salva", ajustesRaw: { ads: "10", venforce: "0", fullCost: "0" } }, deps);
  ok("recalcular com a base atualizada muda o LC (sem Shopee)", r4.summary.contributionProfitTotal < r3.summary.contributionProfitTotal && estado.extracoes === 1);

  // Reabrir o salvo: base CONGELADA → os números salvos, Excel incluso
  const ab = await svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id, incluirExcel: true }, deps);
  eq("reabrir reproduz a impressão salva", ab.resultadoSha256, r3.resultadoSha256);
  eq("reabrir mostra o LC salvo, não o da base nova", ab.summary.contributionProfitTotal, r3.summary.contributionProfitTotal);
  ok("reabrir gera o Excel do salvo", typeof ab.excelBase64 === "string" && ab.excelBase64.length > 100);
  eq("Excel do salvo e tela: mesmo resultado", impressaoResultado(ab), pj.metadados.shopeeApi.resultadoSha256);
  eq("reabrir não chamou a Shopee", estado.extracoes, 1);

  // Cálculo adulterado (ou motor que não reproduz) → recusa, nunca número diferente
  deps.repo.calculos[0].resultadoSha256 = "0".repeat(64);
  await rejeita("cálculo que não se reproduz → 409", () => svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id }, deps), "CALCULO_NAO_REPRODUZIDO");
  deps.repo.calculos[0].resultadoSha256 = r3.resultadoSha256;

  // Isolamento entre Contas/clientes
  await rejeita("cálculo da conta 7 lido pela conta 8 → 404", () => svc.obterCalculoShopeeApi({ clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11", calculoIdRaw: s1.calculo.id }, deps), "CALCULO_NAO_ENCONTRADO");
  await rejeita("extração da conta 7 usada pela conta 8 → 404", () => svc.gerarFechamentoShopeeApi({ clienteSlugRaw: "outro", clienteContaIdRaw: 8, periodoRaw: "2026-11", origem: "salva", extracaoIdRaw: 1 }, deps), "SEM_EXTRACAO_SALVA");
  await rejeita("conta 8 com o slug do cliente 1 → recusada", () => svc.obterCalculoShopeeApi({ clienteSlugRaw: "cli", clienteContaIdRaw: 8, periodoRaw: "2026-11", calculoIdRaw: s1.calculo.id }, deps), "CONTA_NAO_PERTENCE_AO_CLIENTE");
  await rejeita("cálculo de outra competência → 404", () => svc.obterCalculoShopeeApi({ ...P, periodoRaw: "2026-10", calculoIdRaw: s1.calculo.id }, deps), "CALCULO_NAO_ENCONTRADO");
  await rejeita("conta fora do piloto não reabre", () => svc.obterCalculoShopeeApi({ ...P, calculoIdRaw: s1.calculo.id }, { ...deps, contaLiberada: () => false }), "FECHAMENTO_API_FORA_DO_PILOTO");

  // Falha ao gravar a extração: o resultado aparece, mas declarado não salvável
  const r5 = await svc.gerarFechamentoShopeeApi({ ...P, origem: "shopee" }, { ...deps, repo: { ...deps.repo, gravarExtracao: async () => { throw new Error("pg fora"); } } });
  eq("extração não gravada é declarada", [r5.extracao, r5.avisoPersistencia && r5.avisoPersistencia.code], [null, "EXTRACAO_NAO_GRAVADA"]);

  // Allowlist sem curinga
  eq("allowlist: \"*\" não libera; lista explícita sim", [svc.contaLiberada(7, { SHOPEE_FECHAMENTO_API_CONTAS: "*" }), svc.contaLiberada(7, { SHOPEE_FECHAMENTO_API_CONTAS: "147, 7" })], [false, true]);
}

function chamar(server, metodo, url, user) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.request({ host: "127.0.0.1", port, path: url, method: metodo, headers: { "content-type": "application/json", "x-user": user ? JSON.stringify(user) : "" } }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }));
    });
    req.on("error", reject);
    req.end(metodo === "POST" ? "{}" : undefined);
  });
}

async function testarRotas() {
  const respostaOk = (req, res) => res.json({ ok: true, rota: req.path });
  const controller = { status: respostaOk, gerar: respostaOk, salvar: respostaOk, calculo: respostaOk };
  const autenticar = (req, res, next) => {
    const raw = req.headers["x-user"];
    if (!raw) return res.status(401).json({ ok: false });
    req.user = JSON.parse(raw);
    return next();
  };
  const { requireClienteNaCarteira } = require("../middlewares/carteiraMiddleware");
  const montar = (env, carteiraAplicada) => {
    const app = express();
    app.use("/financeiro", criarRouter({ env, carteiraAplicada: () => carteiraAplicada, autenticar, carteira: requireClienteNaCarteira("cliente"), controller }));
    return new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  };
  const admin = { id: 1, role: "admin" };
  const gestor = { id: 2, role: "user" };
  const outroGestor = { id: 3, role: "user" };
  const seller = { id: 4, role: "seller" };
  const rotas = [
    ["GET", "/financeiro/cli/shopee/fechamento-api/status?conta=7&periodo=2026-11"],
    ["POST", "/financeiro/cli/shopee/fechamento-api"],
    ["POST", "/financeiro/cli/shopee/fechamento-api/salvar"],
    ["GET", "/financeiro/cli/shopee/fechamento-api/calculos/1?conta=7&periodo=2026-11"],
  ];

  const desligado = await montar({}, true);
  try {
    for (const [m, u] of rotas) {
      eq(`flag OFF: admin passa ${m} ${u.split("?")[0].split("/").pop()}`, (await chamar(desligado, m, u, admin)).status, 200);
      const g = await chamar(desligado, m, u, gestor);
      eq(`flag OFF: gestor barrado ${m} ${u.split("?")[0].split("/").pop()}`, [g.status, g.body.code], [403, "FECHAMENTO_API_SO_ADMIN"]);
    }
    eq("sem sessão → 401", (await chamar(desligado, "GET", rotas[0][1], null)).status, 401);
  } finally {
    desligado.close();
  }

  const ligado = await montar({ SHOPEE_FECHAMENTO_API_GESTORES: "true" }, true);
  try {
    for (const [m, u] of rotas) {
      const nome = `${m} ${u.split("?")[0].split("/").pop()}`;
      eq(`flag ON: gestor da carteira passa ${nome}`, (await chamar(ligado, m, u, gestor)).status, 200);
      const fora = await chamar(ligado, m, u, outroGestor);
      eq(`flag ON: gestor fora da carteira → 403 ${nome}`, [fora.status, fora.body.code], [403, "CLIENTE_FORA_DA_CARTEIRA"]);
      eq(`flag ON: seller nunca passa ${nome}`, (await chamar(ligado, m, u, seller)).status, 403);
    }
  } finally {
    ligado.close();
  }

  const semCarteira = await montar({ SHOPEE_FECHAMENTO_API_GESTORES: "true" }, false);
  try {
    const r = await chamar(semCarteira, "GET", rotas[0][1], gestor);
    eq("flag ON + carteira desligada: gestor barrado", [r.status, r.body.code], [403, "FECHAMENTO_API_CARTEIRA_DESLIGADA"]);
    eq("flag ON + carteira desligada: admin segue passando", (await chamar(semCarteira, "GET", rotas[0][1], admin)).status, 200);
  } finally {
    semCarteira.close();
  }

  // Ordem das guardas na rota real (exportada): auth → acesso → role → carteira → controller
  const real = require("../routes/shopeeFechamentoApiRoutes");
  const layer = real.stack.find((l) => l.route && l.route.path === "/:cliente/shopee/fechamento-api/salvar");
  const nomes = layer.route.stack.map((s) => s.name);
  eq("rota real: ordem das guardas", nomes, ["jsonParser", "authMiddleware", "acessoFechamentoShopeeApi", "requireAutomacoesAccess", "carteiraClienteGuard", "salvar"]);
  eq("guarda exportada: role desconhecida barrada", await new Promise((resolve) => requireAcessoFechamentoShopeeApi({ user: { role: "x" } }, { status: (c) => ({ json: () => resolve(c) }) }, () => resolve(200), { env: { SHOPEE_FECHAMENTO_API_GESTORES: "true" }, carteiraAplicada: () => true })), 403);
}

(async () => {
  await testarServico();
  await testarRotas();
  console.log(`\n${checks} verificações ok`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

void path;
