// Contrato HTTP de GET /api/cupons/contas/:clienteContaId/desempenho
// (ADENDO 5 §C). App express efêmero em 127.0.0.1, conta/serviços falsos e
// logger em memória. Sem banco e sem rede externa.
// Rodar: cd server && node tests/cuponsDesempenhoRoutes.test.js
const assert = require("assert");
const express = require("express");
const { createCuponsController } = require("../controllers/cuponsController");
const { createCuponsRouter } = require("../routes/cuponsRoutes");
const routerPadrao = require("../routes/cuponsRoutes");
const { CuponsError, erroCupons, ERROS } = require("../services/cupons/cuponsModelo");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

delete process.env.CUPONS_ESCRITA_HABILITADA;

const PREFIXO_ROTAS = "/api/cupons";
const AVISO_SHOPEE = "Período indisponível na Shopee: só o acumulado do cupom.";
const AVISO_DEVOLUCAO = "Inclui pedidos com devolução ou reembolso parcial.";
const CARREGADOS_NO_LOAD = Object.keys(require.cache)
  .filter((chave) => /services[\\/]cupons[\\/](?:cupons(?:Ml|Shopee)Service|cuponsMlDesempenho|cuponsConta)\.js$/.test(chave));
assert.deepStrictEqual(CARREGADOS_NO_LOAD, [], "router/controller carregam sem serviços de marketplace/desempenho/conta");

function hojeBrt() {
  return new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function somarDias(iso, dias) {
  const [ano, mes, dia] = iso.split("-").map(Number);
  return new Date(Date.UTC(ano, mes - 1, dia + dias)).toISOString().slice(0, 10);
}

const HOJE = hojeBrt();
const DE_VALIDO = somarDias(HOJE, -6);
const ATE_VALIDO = HOJE;
const QUERY_VALIDA = `?de=${DE_VALIDO}&ate=${ATE_VALIDO}`;

const CONTAS = {
  48: { id: 48, clienteId: 7, clienteSlug: "loja-ml", marketplace: "meli", externalAccountId: "111" },
  49: { id: 49, clienteId: 7, clienteSlug: "loja-sh", marketplace: "shopee", externalAccountId: "222" },
  50: { id: 50, clienteId: 7, clienteSlug: "loja-tt", marketplace: "tiktok", externalAccountId: null },
};

function respostaMl() {
  return {
    ok: true,
    marketplace: "meli",
    disponivel: true,
    periodo: { de: DE_VALIDO, ate: ATE_VALIDO, fuso: "America/Sao_Paulo" },
    por_cupom: {
      "6300311": { desconto_periodo: 12.34, pedidos_periodo: 2, vendas_periodo: 200.5 },
    },
    total: { desconto_periodo: 12.34, pedidos_periodo: 2, vendas_periodo: 200.5 },
    parcial: false,
    avisos: [AVISO_DEVOLUCAO],
    regra_cancelados: "exclui_cancelados",
  };
}

function criarContaFalsa() {
  const chamadas = [];
  const estado = { erro: null, errosPorId: {} };
  return {
    chamadas,
    estado,
    conta: {
      async resolverConta(id) {
        chamadas.push(id);
        const chave = String(id);
        if (estado.errosPorId[chave]) throw estado.errosPorId[chave];
        if (estado.erro) {
          const erro = estado.erro;
          estado.erro = null;
          throw erro;
        }
        const registro = CONTAS[chave];
        if (!registro) throw new CuponsError("CONTA_NAO_ENCONTRADA");
        return registro;
      },
    },
  };
}

function criarServicoFalso(marketplace, { comDesempenho = false } = {}) {
  const estado = { chamadas: [], respostas: {}, erros: {} };
  const metodos = ["status", "listar", "detalhe", ...(comDesempenho ? ["desempenho"] : [])];
  const servico = {};
  for (const metodo of metodos) {
    servico[metodo] = async (...args) => {
      estado.chamadas.push({ metodo, args });
      if (estado.erros[metodo]) {
        const erro = estado.erros[metodo];
        estado.erros[metodo] = null;
        throw erro;
      }
      if (estado.respostas[metodo] !== undefined) {
        const resposta = estado.respostas[metodo];
        return typeof resposta === "function" ? resposta(...args) : resposta;
      }
      if (metodo === "status") return { marketplace, suportado: true, pronto: true, code: null, mensagem: null, dica: null };
      if (metodo === "listar") return { cupons: [], avisos: [], truncado: false };
      if (metodo === "detalhe") return { cupom: null };
      if (metodo === "desempenho") return respostaMl();
      return null;
    };
  }
  return { servico, estado };
}

function criarOperacoesFalsa() {
  const chamadas = [];
  const registrar = (metodo) => async (...args) => {
    chamadas.push({ metodo, args });
    if (metodo === "idsCriadosPelaVenforce") return new Set();
    throw new CuponsError("OPERACAO_NAO_ENCONTRADA");
  };
  return {
    chamadas,
    operacoes: {
      idsCriadosPelaVenforce: registrar("idsCriadosPelaVenforce"),
      preparar: registrar("preparar"),
      executar: registrar("executar"),
    },
  };
}

function criarLogger() {
  const linhas = [];
  const registrar = (...args) => linhas.push(args.join(" "));
  return { logger: { log: registrar, error: registrar, warn: registrar }, linhas };
}

async function subirApp(router) {
  const app = express();
  app.use(express.json());
  app.use("/api/cupons", router);
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}

function fechar(srv) {
  return new Promise((resolve) => srv.close(resolve));
}

async function pedir(base, caminho, opcoes = {}) {
  const init = {};
  if (opcoes.method) init.method = opcoes.method;
  if (opcoes.body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = typeof opcoes.body === "string" ? opcoes.body : JSON.stringify(opcoes.body);
  }
  const resposta = await fetch(base + PREFIXO_ROTAS + caminho, init);
  return { status: resposta.status, body: await resposta.json() };
}

(async () => {
  const falsoMeli = criarServicoFalso("meli", { comDesempenho: true });
  const falsoShopee = criarServicoFalso("shopee");
  const contaFalsa = criarContaFalsa();
  const operacoesFalsa = criarOperacoesFalsa();
  const { logger, linhas: linhasLog } = criarLogger();
  const limparChamadas = () => {
    falsoMeli.estado.chamadas.length = 0;
    falsoShopee.estado.chamadas.length = 0;
    contaFalsa.chamadas.length = 0;
    operacoesFalsa.chamadas.length = 0;
  };
  const limparRespostas = () => {
    falsoMeli.estado.respostas = {};
    falsoMeli.estado.erros = {};
    falsoShopee.estado.respostas = {};
    falsoShopee.estado.erros = {};
    contaFalsa.estado.erro = null;
    contaFalsa.estado.errosPorId = {};
  };
  let papelReq = "membro";
  const autenticar = (req, _res, next) => { req.user = { id: 7, role: papelReq }; next(); };
  const controller = createCuponsController({
    conta: contaFalsa.conta,
    servicos: { meli: falsoMeli.servico, shopee: falsoShopee.servico },
    operacoes: operacoesFalsa.operacoes,
    logger,
  });
  const router = createCuponsRouter({ controller, auth: [autenticar] });
  const { srv, base } = await subirApp(router);

  try {
    // ── 1. validação do período → 400 PERIODO_INVALIDO antes de conta/serviço ──
    console.log("\n▸ 1. período inválido → 400 PERIODO_INVALIDO com campo, sem resolver conta nem chamar serviço");
    {
      const invalidos = [
        { query: "?de=2026-12-1&ate=2026-12-07", campo: "de", rotulo: "formato de" },
        { query: `?ate=${ATE_VALIDO}`, campo: "de", rotulo: "sem de" },
        { query: `?de=${DE_VALIDO}`, campo: "ate", rotulo: "sem ate" },
        { query: "?de=2026-02-30&ate=2026-03-01", campo: "de", rotulo: "data inexistente" },
        { query: "?de=2026-12-01&ate=2026-12-7", campo: "ate", rotulo: "formato ate" },
        { query: `?de=${HOJE}&ate=${somarDias(HOJE, -1)}`, campo: "de", rotulo: "de > ate" },
        { query: `?de=${DE_VALIDO}&ate=${somarDias(HOJE, 1)}`, campo: "ate", rotulo: "ate > hoje" },
        { query: `?de=${somarDias(HOJE, -90)}&ate=${HOJE}`, campo: "ate", rotulo: "91 dias inclusivos" },
        { query: `?de=${DE_VALIDO}&ate=${ATE_VALIDO}&de=${DE_VALIDO}`, campo: "de", rotulo: "de duplicado (array)" },
      ];
      for (const caso of invalidos) {
        limparChamadas();
        const r = await pedir(base, `/contas/48/desempenho${caso.query}`);
        assert.strictEqual(r.status, 400, `${caso.rotulo}: 400`);
        assert.deepStrictEqual(r.body, {
          ok: false, code: "PERIODO_INVALIDO", erro: "Período inválido.", campo: caso.campo,
        }, `${caso.rotulo}: corpo exato`);
        assert.strictEqual(contaFalsa.chamadas.length, 0, `${caso.rotulo}: conta não resolvida`);
        assert.strictEqual(falsoMeli.estado.chamadas.length, 0, `${caso.rotulo}: serviço meli intocado`);
        assert.strictEqual(falsoShopee.estado.chamadas.length, 0, `${caso.rotulo}: serviço shopee intocado`);
      }
      limparChamadas();
      const rShopeeInvalido = await pedir(base, `/contas/49/desempenho?de=2026-12-1&ate=${ATE_VALIDO}`);
      assert.strictEqual(rShopeeInvalido.status, 400, "validação vem antes até de saber o marketplace");
      assert.strictEqual(contaFalsa.chamadas.length, 0, "conta shopee nem resolvida com período inválido");
      console.log(`  ✓ ${invalidos.length + 1} casos de período inválido: 400 PERIODO_INVALIDO campo=${"{de,ate}"}, conta/serviços intocados`);
    }

    // ── 2. ML ok: forma exata §C e independe da flag de escrita ──
    console.log("\n▸ 2. ML ok: forma exata §C, conta resolvida como listar, NÃO depende de CUPONS_ESCRITA_HABILITADA");
    {
      limparChamadas();
      limparRespostas();
      falsoMeli.estado.respostas.desempenho = respostaMl();
      delete process.env.CUPONS_ESCRITA_HABILITADA;
      const r = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}`);
      assert.strictEqual(r.status, 200, "200");
      assert.deepStrictEqual(r.body, respostaMl(), "resposta §C exata");
      assert.deepStrictEqual(Object.keys(r.body), [
        "ok", "marketplace", "disponivel", "periodo", "por_cupom", "total", "parcial", "avisos", "regra_cancelados",
      ], "chaves exatas da resposta ML");
      assert.deepStrictEqual(contaFalsa.chamadas, ["48"], "conta resolvida 1x como listar");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 1, "serviço ML chamado 1x");
      const chamada = falsoMeli.estado.chamadas[0];
      assert.strictEqual(chamada.metodo, "desempenho", "método do serviço");
      assert.strictEqual(chamada.args[0], CONTAS[48], "conta resolvida passada ao serviço");
      assert.deepStrictEqual(chamada.args[1], { de: DE_VALIDO, ate: ATE_VALIDO }, "período validado passado ao serviço");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0, "serviço shopee intocado");
      assert.strictEqual(operacoesFalsa.chamadas.length, 0, "operações/banco intocados (leitura pura)");
      console.log("  ✓ GET /contas/48/desempenho → 200 forma exata §C (conta resolvida; sem banco/escrita)");

      for (const valor of ["false", "1", "true"]) {
        process.env.CUPONS_ESCRITA_HABILITADA = valor;
        limparChamadas();
        const rFlag = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}`);
        assert.strictEqual(rFlag.status, 200, `flag ${valor}: 200`);
        assert.deepStrictEqual(rFlag.body, respostaMl(), `flag ${valor}: corpo igual`);
        assert.strictEqual(falsoMeli.estado.chamadas.length, 1, `flag ${valor}: chama o serviço`);
        assert.strictEqual(operacoesFalsa.chamadas.length, 0, `flag ${valor}: sem tocar operações`);
      }
      delete process.env.CUPONS_ESCRITA_HABILITADA;
      console.log("  ✓ flag CUPONS_ESCRITA_HABILITADA (ausente/false/1/true) não muda nada no desempenho");

      // erro do serviço ML: CuponsError padronizado e log seguro
      limparChamadas();
      limparRespostas();
      limparLog();
      falsoMeli.estado.erros.desempenho = erroCupons("ML_SEM_GRANT");
      const rGrant = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}`);
      assert.strictEqual(rGrant.status, 424, "ML_SEM_GRANT 424");
      assert.deepStrictEqual(rGrant.body, {
        ok: false, code: "ML_SEM_GRANT", erro: ERROS.ML_SEM_GRANT[1],
      });
      assert.deepStrictEqual(linhasLog, ["[Cupons] op=desempenho conta=48 user=7 code=ML_SEM_GRANT"], "log só op/conta/user/code");

      const tokenFalso = "TOKEN-FALSO-DESEMPENHO-999";
      const mensagemCrua = "mensagem-crua-sensivel-NAO-VAZAR";
      const generico = new Error(mensagemCrua);
      generico.access_token = tokenFalso;
      generico.stack = `Error: ${mensagemCrua} ${tokenFalso}\n    at x.js:1:1`;
      limparLog();
      falsoMeli.estado.erros.desempenho = generico;
      const rGen = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}`);
      assert.strictEqual(rGen.status, 500, "erro genérico 500");
      assert.deepStrictEqual(rGen.body, { ok: false, erro: "Erro interno." });
      assert.strictEqual(linhasLog.length, 1);
      assert.strictEqual(linhasLog[0], "[Cupons] op=desempenho conta=48 user=7 code=ERRO_INTERNO");
      const texto = `${JSON.stringify(rGen.body)} ${linhasLog[0]}`;
      assert.ok(!texto.includes(mensagemCrua) && !texto.includes(tokenFalso), "sem mensagem crua/token");
      assert.ok(!/stack/i.test(texto), "sem stack");
      console.log("  ✓ falha ML → erro padronizado (424/500) e log sem mensagem crua/token/stack");
    }

    // ── 2b. diagnóstico ?diagnostico=1 SÓ para admin ──
    console.log("\n▸ 2b. ?diagnostico=1 só para admin (req.user.role === 'admin'); não-admin/sem parâmetro recebem resposta normal sem o campo");
    {
      limparChamadas();
      limparRespostas();
      const diagFalso = {
        pedidos_lidos: 3,
        paginas: 1,
        janelas: { lidas: 1, completas: 1, incompletas: 0 },
        primeiro_date_created: "2026-12-01T10:00:00.000-03:00",
        ultimo_date_created: "2026-12-07T11:00:00.000-03:00",
        com_order_coupon: 1,
        com_payment_coupon: 1,
        com_desconto_sem_id: 0,
        ignorados_status: 0,
        chaves_coupon: ["amount", "id"],
        chaves_payment0: ["coupon_amount", "coupon_id"],
        amostras: [{ coupon_id: "6300311", coupon_amount: 10, payment_coupon_id: null, payment_coupon_amount: null }],
      };
      falsoMeli.estado.respostas.desempenho = (_conta, pedido) => {
        const corpo = respostaMl();
        if (pedido && pedido.diagnostico === true) corpo.diagnostico = diagFalso;
        return corpo;
      };

      papelReq = "membro";
      const rMembroDiag = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}&diagnostico=1`);
      assert.strictEqual(rMembroDiag.status, 200, "membro + ?diagnostico=1: 200");
      assert.ok(!("diagnostico" in rMembroDiag.body), "não-admin com ?diagnostico=1 NÃO vê diagnostico");
      assert.deepStrictEqual(rMembroDiag.body, respostaMl(), "não-admin recebe resposta normal");
      assert.deepStrictEqual(falsoMeli.estado.chamadas[0].args[1], { de: DE_VALIDO, ate: ATE_VALIDO }, "não-admin: serviço NÃO recebe diagnostico");

      papelReq = "user";
      falsoMeli.estado.chamadas.length = 0;
      const rUserDiag = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}&diagnostico=1`);
      assert.strictEqual(rUserDiag.status, 200, "user + ?diagnostico=1: 200");
      assert.ok(!("diagnostico" in rUserDiag.body), "user com ?diagnostico=1 NÃO vê diagnostico");
      assert.deepStrictEqual(falsoMeli.estado.chamadas[0].args[1], { de: DE_VALIDO, ate: ATE_VALIDO }, "user: serviço sem diagnostico");

      papelReq = "admin";
      falsoMeli.estado.chamadas.length = 0;
      const rAdminSem = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}`);
      assert.strictEqual(rAdminSem.status, 200, "admin sem query: 200");
      assert.ok(!("diagnostico" in rAdminSem.body), "admin sem ?diagnostico=1 NÃO vê diagnostico");
      assert.deepStrictEqual(rAdminSem.body, respostaMl(), "admin sem query: resposta normal");
      assert.deepStrictEqual(falsoMeli.estado.chamadas[0].args[1], { de: DE_VALIDO, ate: ATE_VALIDO }, "admin sem query: serviço sem flag");

      falsoMeli.estado.chamadas.length = 0;
      const rAdminCom = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}&diagnostico=1`);
      assert.strictEqual(rAdminCom.status, 200, "admin + ?diagnostico=1: 200");
      assert.deepStrictEqual(rAdminCom.body.diagnostico, diagFalso, "admin com ?diagnostico=1 recebe diagnostico");
      assert.deepStrictEqual(falsoMeli.estado.chamadas[0].args[1], {
        de: DE_VALIDO, ate: ATE_VALIDO, diagnostico: true,
      }, "admin: serviço recebe {diagnostico:true}");
      assert.deepStrictEqual(Object.keys(rAdminCom.body), [
        "ok", "marketplace", "disponivel", "periodo", "por_cupom", "total",
        "parcial", "avisos", "regra_cancelados", "diagnostico",
      ], "diagnostico entra como campo extra no fim");

      falsoMeli.estado.chamadas.length = 0;
      const rAdminOutro = await pedir(base, `/contas/48/desempenho${QUERY_VALIDA}&diagnostico=true`);
      assert.strictEqual(rAdminOutro.status, 200);
      assert.ok(!("diagnostico" in rAdminOutro.body), "só ?diagnostico=1 liga (não true/outro valor)");
      assert.deepStrictEqual(falsoMeli.estado.chamadas[0].args[1], { de: DE_VALIDO, ate: ATE_VALIDO });

      papelReq = "membro";
      limparRespostas();
      console.log("  ✓ admin + ?diagnostico=1 → serviço recebe flag e corpo ganha diagnostico; não-admin/sem parâmetro → normal, sem o campo");
    }

    function limparLog() {
      linhasLog.length = 0;
    }

    // ── 3. Shopee: disponivel:false sem chamada externa ──
    console.log("\n▸ 3. Shopee → 200 disponivel:false (sem chamada a serviço/ML)");
    {
      limparChamadas();
      limparRespostas();
      const r = await pedir(base, `/contas/49/desempenho${QUERY_VALIDA}`);
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.body, {
        ok: true,
        marketplace: "shopee",
        disponivel: false,
        periodo: { de: DE_VALIDO, ate: ATE_VALIDO, fuso: "America/Sao_Paulo" },
        por_cupom: {},
        total: null,
        parcial: false,
        avisos: [AVISO_SHOPEE],
      }, "forma exata §C Shopee");
      assert.deepStrictEqual(Object.keys(r.body), [
        "ok", "marketplace", "disponivel", "periodo", "por_cupom", "total", "parcial", "avisos",
      ], "Shopee sem regra_cancelados");
      assert.deepStrictEqual(contaFalsa.chamadas, ["49"], "conta resolvida 1x");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0, "serviço shopee NÃO chamado");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0, "serviço meli NÃO chamado");
      assert.strictEqual(operacoesFalsa.chamadas.length, 0);
      console.log("  ✓ GET /contas/49/desempenho → disponivel:false, aviso fixo, zero chamadas externas");
    }

    // ── 4. outro marketplace → 422 como listar ──
    console.log("\n▸ 4. tiktok/outro marketplace → 422 CONTA_NAO_SUPORTADA (mesmo comportamento de listar)");
    {
      limparChamadas();
      limparRespostas();
      const r = await pedir(base, `/contas/50/desempenho${QUERY_VALIDA}`);
      const rListar = await pedir(base, "/contas/50/cupons");
      assert.strictEqual(r.status, 422);
      assert.strictEqual(r.status, rListar.status, "mesmo status de listar");
      assert.deepStrictEqual(r.body, {
        ok: false, code: "CONTA_NAO_SUPORTADA", erro: ERROS.CONTA_NAO_SUPORTADA[1],
      });
      assert.deepStrictEqual(r.body, rListar.body, "mesmo corpo de listar");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0);
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0);
      console.log("  ✓ tiktok: 422 CONTA_NAO_SUPORTADA idêntico a GET /cupons");
    }

    // ── 5. conta de outro cliente/sem acesso → mesmo comportamento de listar ──
    console.log("\n▸ 5. conta inexistente/inativa/sem acesso → mesmo status/corpo de listar");
    {
      limparChamadas();
      limparRespostas();
      const rListar = await pedir(base, "/contas/999/cupons");
      const rDesempenho = await pedir(base, `/contas/999/desempenho${QUERY_VALIDA}`);
      assert.strictEqual(rDesempenho.status, 404, "conta inexistente 404");
      assert.strictEqual(rDesempenho.status, rListar.status, "status igual ao listar");
      assert.deepStrictEqual(rDesempenho.body, rListar.body, "corpo igual ao listar");
      assert.deepStrictEqual(rDesempenho.body, {
        ok: false, code: "CONTA_NAO_ENCONTRADA", erro: ERROS.CONTA_NAO_ENCONTRADA[1],
      });
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0);
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0);

      limparChamadas();
      contaFalsa.estado.errosPorId["501"] = new CuponsError("CONTA_INATIVA");
      const rListarInativa = await pedir(base, "/contas/501/cupons");
      const rDesempenhoInativa = await pedir(base, `/contas/501/desempenho${QUERY_VALIDA}`);
      assert.strictEqual(rDesempenhoInativa.status, rListarInativa.status, "conta inativa: status igual");
      assert.deepStrictEqual(rDesempenhoInativa.body, rListarInativa.body, "conta inativa: corpo igual");
      assert.strictEqual(rDesempenhoInativa.status, 409);

      limparChamadas();
      contaFalsa.estado.errosPorId["502"] = new CuponsError("CONTA_NAO_ENCONTRADA");
      const rListarOutro = await pedir(base, "/contas/502/cupons");
      const rDesempenhoOutro = await pedir(base, `/contas/502/desempenho${QUERY_VALIDA}`);
      assert.strictEqual(rDesempenhoOutro.status, rListarOutro.status, "conta de outro cliente: status igual");
      assert.deepStrictEqual(rDesempenhoOutro.body, rListarOutro.body, "conta de outro cliente: corpo igual");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0, "serviço intocado em conta inacessível");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0);
      console.log("  ✓ contas 999/501/502: status e corpo idênticos aos de GET /cupons; serviços intocados");
    }

    // ── 6. auth/wiring da rota nova ──
    console.log("\n▸ 6. rota get /contas/:clienteContaId/desempenho: guards iguais, sem carteira, auth bloqueia");
    {
      const camadas = routerPadrao.stack.filter((l) => l.route);
      const camada = camadas.find((l) => l.route.path === "/contas/:clienteContaId/desempenho" && l.route.methods.get);
      assert.ok(camada, "rota GET /contas/:clienteContaId/desempenho registrada");
      assert.deepStrictEqual(Object.keys(camada.route.methods), ["get"], "rota só GET");
      const handles = camada.route.stack.map((s) => s.handle);
      assert.strictEqual(handles.length, 3, "2 middlewares + handler");
      assert.strictEqual(handles[0], authMiddleware, "authMiddleware primeiro");
      assert.strictEqual(handles[1], requireAutomacoesAccess, "requireAutomacoesAccess depois");
      assert.strictEqual(typeof handles[2], "function", "handler final");
      for (const sub of camada.route.stack) {
        const nome = sub.handle && sub.handle.name;
        assert.ok(!/carteira/i.test(String(nome || "")), "sem guard de carteira");
        assert.ok(nome !== "jsonParser", "sem body parser próprio");
      }
      const idxDesempenho = camadas.findIndex((l) => l.route.path === "/contas/:clienteContaId/desempenho");
      const idxCupom = camadas.findIndex((l) => l.route.path === "/contas/:clienteContaId/cupons/:cupomId");
      assert.ok(idxDesempenho >= 0 && (idxCupom === -1 || idxDesempenho < idxCupom), "rota antes de /cupons/:cupomId");
      console.log("  ✓ wiring padrão: authMiddleware → requireAutomacoesAccess → handler, sem carteira");

      const contaBloqueada = criarContaFalsa();
      const meliBloqueado = criarServicoFalso("meli", { comDesempenho: true });
      const ctrlBloqueado = createCuponsController({
        conta: contaBloqueada.conta,
        servicos: { meli: meliBloqueado.servico },
        operacoes: criarOperacoesFalsa().operacoes,
        logger: criarLogger().logger,
      });
      const bloqueio = (_req, res) => res.status(401).json({ ok: false, erro: "Sessão inválida (teste)." });
      const routerBloqueado = createCuponsRouter({ controller: ctrlBloqueado, auth: [bloqueio] });
      const { srv: srvBloq, base: baseBloq } = await subirApp(routerBloqueado);
      try {
        const r = await pedir(baseBloq, `/contas/48/desempenho${QUERY_VALIDA}`);
        assert.strictEqual(r.status, 401, "401 sem auth");
        assert.strictEqual(contaBloqueada.chamadas.length, 0, "auth bloqueia antes da conta");
        assert.strictEqual(meliBloqueado.estado.chamadas.length, 0, "auth bloqueia antes do serviço");
      } finally {
        await fechar(srvBloq);
      }
      console.log("  ✓ auth falsa 401 bloqueia a rota nova sem resolver conta nem chamar serviço");
    }

    console.log("\n✓ cuponsDesempenhoRoutes: todos os testes passaram");
  } finally {
    await fechar(srv);
  }
})().catch((err) => {
  console.error("\nFALHOU:", (err && err.stack) || err);
  process.exit(1);
});
