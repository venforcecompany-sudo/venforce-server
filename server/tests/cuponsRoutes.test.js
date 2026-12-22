// Contrato HTTP de leitura de cupons (rotas /api/cupons). Sem rede externa e
// sem banco: app express efêmero em 127.0.0.1, conta e serviços falsos e logger
// em memória. Tokens/mensagens abaixo são FALSOS e provam que não vazam.
// Rodar: cd server && node tests/cuponsRoutes.test.js
const assert = require("assert");
const express = require("express");
const { createCuponsController } = require("../controllers/cuponsController");
const { createCuponsRouter } = require("../routes/cuponsRoutes");
const {
  CuponsError,
  erroCupons,
  montarCupom,
  ERROS,
  AUDIENCIAS,
  MOTIVO_SOMENTE_LEITURA,
  aplicarRegraEscritaMl,
} = require("../services/cupons/cuponsModelo");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

delete process.env.CUPONS_ESCRITA_HABILITADA;

const PREFIXO_ROTAS = "/api/cupons";
const METODOS_SERVICO = ["status", "listar", "detalhe"];
const CAMPOS_MELI = ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "orcamento", "inicio", "fim"];
const CAMPOS_MELI_EDIT = { agendado: ["nome", "inicio", "fim", "orcamento", "valor", "desconto_maximo", "valor_minimo"], ativo: ["nome", "fim", "orcamento"] };
const CAMPOS_SHOPEE = ["nome", "codigo", "tipo", "valor", "desconto_maximo", "valor_minimo", "limite_usos", "inicio", "fim"];
const CAMPOS_SHOPEE_EDIT = { agendado: ["nome", "inicio", "fim", "valor", "valor_minimo", "limite_usos"], ativo: ["nome", "fim", "limite_usos"] };
const ADAPTADORES = {
  meli: { marketplace: "meli", CAMPOS_CRIAR: CAMPOS_MELI, CAMPOS_EDITAVEIS: CAMPOS_MELI_EDIT },
  shopee: { marketplace: "shopee", CAMPOS_CRIAR: CAMPOS_SHOPEE, CAMPOS_EDITAVEIS: CAMPOS_SHOPEE_EDIT },
};
const ESCRITA_MELI = { campos_criar: CAMPOS_MELI, campos_editaveis: CAMPOS_MELI_EDIT };
const ESCRITA_SHOPEE = { campos_criar: CAMPOS_SHOPEE, campos_editaveis: CAMPOS_SHOPEE_EDIT };
const IDS_VENFORCE_48 = ["C-MLB1", "C-MLB6", "C-MLB7", "C-MLB8"];

const CONTAS = {
  48: { id: 48, clienteId: 7, clienteSlug: "loja-ml", marketplace: "meli", externalAccountId: "111" },
  49: { id: 49, clienteId: 7, clienteSlug: "loja-sh", marketplace: "shopee", externalAccountId: "222" },
  50: { id: 50, clienteId: 7, clienteSlug: "loja-tt", marketplace: "tiktok", externalAccountId: null },
};

const CUPONS = [
  montarCupom({ marketplace: "meli", id: "C-MLB1", nome: "Desconto especial", codigo: "PROMO10", tipo: "valor", valor: 10, audiencia: "todos", status_exibicao: "ativo" }),
  montarCupom({ marketplace: "meli", id: "C-MLB2", nome: "Black Friday", codigo: null, tipo: "percentual", valor: 10, audiencia: "todos", status_exibicao: "agendado" }),
  montarCupom({ marketplace: "meli", id: "C-MLB3", nome: "Liquida <img onerror=alert(1)>", codigo: "XSS$1", tipo: "valor", valor: 5, audiencia: "todos", status_exibicao: "encerrado" }),
  montarCupom({ marketplace: "meli", id: "C-MLB4", nome: "Cupom (teste)+ [a-z]", codigo: "ABC", tipo: "percentual", valor: 15, audiencia: "todos", status_exibicao: "excluido" }),
  montarCupom({ marketplace: "meli", id: "C-MLB5", nome: "Sem nada", codigo: null, status_exibicao: "desconhecido" }),
  montarCupom({
    marketplace: "meli", id: "C-MLB6", nome: "Carrinho abandonado", codigo: null,
    tipo: "percentual", valor: 5, desconto_maximo: 3, valor_minimo: 60, orcamento: 3000,
    audiencia: "carrinho_abandonado", exclusivo_minha_pagina: true, aplicacao: "automatica",
    renovacao_automatica: true, todos_anuncios: true, status_exibicao: "ativo",
  }),
  montarCupom({ marketplace: "meli", id: "C-MLB7", nome: "Seguidores", codigo: "SEGUE10", tipo: "percentual", valor: 10, audiencia: "seguidores", status_exibicao: "ativo" }),
  montarCupom({ marketplace: "meli", id: "C-MLB8", nome: "Tipo novo", codigo: null, tipo: "valor", valor: 7, audiencia: "desconhecida", audiencia_bruta: "super_promo", status_exibicao: "ativo" }),
];
const TODOS_OS_IDS = CUPONS.map((c) => c.id);
const RESUMO_TOTAL = { total: 8, agendados: 1, ativos: 4, encerrados: 1, excluidos: 1 };
const RESUMO_VAZIO = { total: 0, agendados: 0, ativos: 0, encerrados: 0, excluidos: 0 };

// Contagem por audiência dos 8 cupons NÃO filtrados (null → sem_informacao).
function audienciasDe(over = {}) {
  const base = {};
  for (const audiencia of AUDIENCIAS) base[audiencia] = 0;
  base.todos = 4;
  base.carrinho_abandonado = 1;
  base.seguidores = 1;
  base.desconhecida = 1;
  base.sem_informacao = 1;
  return { ...base, ...over };
}
const AUDIENCIAS_TOTAL = audienciasDe();
function audienciasVazias() {
  const vazio = {};
  for (const audiencia of AUDIENCIAS) vazio[audiencia] = 0;
  vazio.sem_informacao = 0;
  return vazio;
}

function resumoDe({ total = 0, agendados = 0, ativos = 0, encerrados = 0, excluidos = 0 } = {}) {
  return { total, agendados, ativos, encerrados, excluidos };
}

function criarContaFalsa() {
  const chamadas = [];
  const estado = { erro: null };
  return {
    chamadas,
    estado,
    conta: {
      async resolverConta(id) {
        chamadas.push(id);
        if (estado.erro) {
          const erro = estado.erro;
          estado.erro = null;
          throw erro;
        }
        const registro = CONTAS[String(id)];
        if (!registro) throw new CuponsError("CONTA_NAO_ENCONTRADA");
        return registro;
      },
    },
  };
}

function criarServicoFalso(marketplace) {
  const estado = { chamadas: [], erros: {}, respostas: {} };
  const padroes = {
    status: () => ({ marketplace, suportado: true, pronto: true, code: null, mensagem: null, dica: null }),
    listar: () => ({ cupons: [], avisos: [], truncado: false }),
    detalhe: (_conta, cupomId) => ({
      cupom: montarCupom({
        marketplace, id: String(cupomId), nome: `Cupom ${cupomId}`, status_exibicao: "ativo", detalhe_completo: true,
      }),
    }),
  };
  const servico = {};
  for (const metodo of METODOS_SERVICO) {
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
      return padroes[metodo](...args);
    };
  }
  return { servico, estado };
}

function criarOperacoesFalsa() {
  const estado = {
    chamadas: [],
    ids: { 48: new Set(IDS_VENFORCE_48) },
    idsErro: null,
    prepararResultado: null,
    prepararErro: null,
    executarResultado: null,
    executarErro: null,
  };
  const operacoes = {
    async idsCriadosPelaVenforce(clienteContaId) {
      estado.chamadas.push({ metodo: "idsCriadosPelaVenforce", args: [clienteContaId] });
      if (estado.idsErro) {
        const erro = estado.idsErro;
        estado.idsErro = null;
        throw erro;
      }
      return new Set(estado.ids[String(clienteContaId)] || []);
    },
    async preparar(args) {
      estado.chamadas.push({ metodo: "preparar", args: [args] });
      if (estado.prepararErro) {
        const erro = estado.prepararErro;
        estado.prepararErro = null;
        throw erro;
      }
      if (estado.prepararResultado) return estado.prepararResultado;
      return {
        ok: true, operacaoId: 1, fingerprint: "a".repeat(64), acao: args.acao,
        marketplace: args.contaResolvida.marketplace, cupomId: args.cupomId ?? null,
        de: null, para: args.valores || {}, riscos: [], avisos: [], expiraEm: "2026-12-22T12:10:00.000Z",
      };
    },
    async executar(args) {
      estado.chamadas.push({ metodo: "executar", args: [args] });
      if (estado.executarErro) {
        const erro = estado.executarErro;
        estado.executarErro = null;
        throw erro;
      }
      if (estado.executarResultado) return estado.executarResultado;
      return { ok: true, operacaoId: args.operacaoId, status: "concluido", acao: "criar", cupomId: "C-MLB900", cupom: null, avisos: [] };
    },
  };
  return { operacoes, estado };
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
  // ── 0. carregamento preguiçoso do router padrão ──
  console.log("\n▸ 0. router padrão carrega sem os serviços de marketplace nem a conta real");
  {
    const modulosServico = Object.keys(require.cache)
      .filter((chave) => /services[\\/]cupons[\\/]cupons(?:Ml|Shopee)Service\.js$/.test(chave));
    assert.deepStrictEqual(modulosServico, [], "cuponsRoutes não pode exigir cuponsMlService/cuponsShopeeService no load");
    const modulosConta = Object.keys(require.cache).filter((chave) => /cuponsConta\.js$/.test(chave));
    assert.deepStrictEqual(modulosConta, [], "controller padrão não pode exigir cuponsConta no load");
    const modulosLazy = Object.keys(require.cache)
      .filter((chave) => /cupons(?:Operacoes|MlEscrita|ShopeeEscrita)\.js$/.test(chave));
    assert.deepStrictEqual(modulosLazy, [], "router/controller não carregam operações/adaptadores no load");
    console.log("  ✓ require do router não carrega serviços, conta, operações nem adaptadores de escrita");
  }

  const falsoMeli = criarServicoFalso("meli");
  const falsoShopee = criarServicoFalso("shopee");
  const contaFalsa = criarContaFalsa();
  const operacoesFalsa = criarOperacoesFalsa();
  const { logger, linhas: linhasLog } = criarLogger();
  const limparLog = () => { linhasLog.length = 0; };
  const limparChamadas = () => {
    falsoMeli.estado.chamadas.length = 0;
    falsoShopee.estado.chamadas.length = 0;
    contaFalsa.chamadas.length = 0;
    operacoesFalsa.estado.chamadas.length = 0;
  };
  const autenticar = (req, _res, next) => { req.user = { id: 7, role: "membro" }; next(); };
  const controller = createCuponsController({
    conta: contaFalsa.conta,
    servicos: { meli: falsoMeli.servico, shopee: falsoShopee.servico },
    operacoes: operacoesFalsa.operacoes,
    adaptadores: ADAPTADORES,
    logger,
  });
  const router = createCuponsRouter({ controller, auth: [autenticar] });
  const { srv, base } = await subirApp(router);

  try {
    // ── 1. as 3 rotas chamam o serviço do marketplace da conta ──
    console.log("\n▸ 1. as 3 rotas chamam o serviço certo por marketplace (meli e shopee)");
    {
      limparChamadas();
      const rStatusMeli = await pedir(base, "/contas/48/status");
      assert.strictEqual(rStatusMeli.status, 200);
      assert.deepStrictEqual(rStatusMeli.body, {
        ok: true, clienteContaId: 48, marketplace: "meli",
        suportado: true, pronto: true, code: null, mensagem: null, dica: null,
        escrita_habilitada: false, escrita: ESCRITA_MELI,
      }, "status meli: corpo do contrato");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 1);
      assert.strictEqual(falsoMeli.estado.chamadas[0].metodo, "status");
      assert.strictEqual(falsoMeli.estado.chamadas[0].args.length, 1);
      assert.strictEqual(falsoMeli.estado.chamadas[0].args[0], CONTAS[48], "conta resolvida passada ao serviço meli");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0, "status meli não chama serviço shopee");
      assert.deepStrictEqual(contaFalsa.chamadas, ["48"], "controller repassa o param cru ao resolverConta");
      console.log("  ✓ GET /contas/48/status → serviço meli.status(conta)");

      const rListarMeli = await pedir(base, "/contas/48/cupons");
      assert.strictEqual(rListarMeli.status, 200);
      assert.deepStrictEqual(rListarMeli.body, {
        ok: true, clienteContaId: 48, marketplace: "meli",
        cupons: [], resumo: RESUMO_VAZIO, resumoTotal: RESUMO_VAZIO, audiencias: audienciasVazias(),
        avisos: [], truncado: false,
      }, "listar meli: corpo do contrato");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 2);
      assert.strictEqual(falsoMeli.estado.chamadas[1].metodo, "listar");
      assert.strictEqual(falsoMeli.estado.chamadas[1].args[0], CONTAS[48]);
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0, "listar meli não chama serviço shopee");
      console.log("  ✓ GET /contas/48/cupons → serviço meli.listar(conta)");

      const rDetalheMeli = await pedir(base, "/contas/48/cupons/C-MLB123");
      assert.strictEqual(rDetalheMeli.status, 200);
      assert.deepStrictEqual(rDetalheMeli.body, {
        ok: true,
        clienteContaId: 48,
        marketplace: "meli",
        cupom: aplicarRegraEscritaMl(montarCupom({
          marketplace: "meli", id: "C-MLB123", nome: "Cupom C-MLB123",
          status_exibicao: "ativo", detalhe_completo: true,
        }), { criadoPelaVenforce: false }),
        avisos: [],
      }, "detalhe meli: corpo do contrato (regra ML aplicada: não criado pela VenForce → somente leitura)");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 3);
      assert.strictEqual(falsoMeli.estado.chamadas[2].metodo, "detalhe");
      assert.strictEqual(falsoMeli.estado.chamadas[2].args[0], CONTAS[48]);
      assert.strictEqual(falsoMeli.estado.chamadas[2].args[1], "C-MLB123", "cupomId repassado como veio do path");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0, "detalhe meli não chama serviço shopee");
      console.log("  ✓ GET /contas/48/cupons/C-MLB123 → serviço meli.detalhe(conta, cupomId)");

      limparChamadas();
      const rStatusShopee = await pedir(base, "/contas/49/status");
      assert.strictEqual(rStatusShopee.status, 200);
      assert.deepStrictEqual(rStatusShopee.body, {
        ok: true, clienteContaId: 49, marketplace: "shopee",
        suportado: true, pronto: true, code: null, mensagem: null, dica: null,
        escrita_habilitada: false, escrita: ESCRITA_SHOPEE,
      }, "status shopee: corpo do contrato");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 1);
      assert.strictEqual(falsoShopee.estado.chamadas[0].metodo, "status");
      assert.strictEqual(falsoShopee.estado.chamadas[0].args[0], CONTAS[49]);
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0, "status shopee não chama serviço meli");
      console.log("  ✓ GET /contas/49/status → serviço shopee.status(conta)");

      const rListarShopee = await pedir(base, "/contas/49/cupons");
      assert.strictEqual(rListarShopee.status, 200);
      assert.deepStrictEqual(rListarShopee.body, {
        ok: true, clienteContaId: 49, marketplace: "shopee",
        cupons: [], resumo: RESUMO_VAZIO, resumoTotal: RESUMO_VAZIO, audiencias: audienciasVazias(),
        avisos: [], truncado: false,
      }, "listar shopee: corpo do contrato");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 2);
      assert.strictEqual(falsoShopee.estado.chamadas[1].metodo, "listar");
      assert.strictEqual(falsoShopee.estado.chamadas[1].args[0], CONTAS[49]);
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0, "listar shopee não chama serviço meli");
      console.log("  ✓ GET /contas/49/cupons → serviço shopee.listar(conta)");

      const rDetalheShopee = await pedir(base, "/contas/49/cupons/777");
      assert.strictEqual(rDetalheShopee.status, 200);
      assert.deepStrictEqual(rDetalheShopee.body, {
        ok: true,
        clienteContaId: 49,
        marketplace: "shopee",
        cupom: montarCupom({
          marketplace: "shopee", id: "777", nome: "Cupom 777",
          status_exibicao: "ativo", detalhe_completo: true,
        }),
        avisos: [],
      }, "detalhe shopee: corpo do contrato");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 3);
      assert.strictEqual(falsoShopee.estado.chamadas[2].metodo, "detalhe");
      assert.strictEqual(falsoShopee.estado.chamadas[2].args[0], CONTAS[49]);
      assert.strictEqual(falsoShopee.estado.chamadas[2].args[1], "777");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0, "detalhe shopee não chama serviço meli");
      console.log("  ✓ GET /contas/49/cupons/777 → serviço shopee.detalhe(conta, cupomId)");

      // status pronto:false passa os campos do serviço sem alterar
      falsoMeli.estado.respostas.status = {
        marketplace: "meli", suportado: true, pronto: false, code: "ML_SEM_GRANT",
        mensagem: ERROS.ML_SEM_GRANT[1], dica: "Reconecte a conta.",
      };
      const rSemGrant = await pedir(base, "/contas/48/status");
      assert.strictEqual(rSemGrant.status, 200, "status pronto:false continua 200");
      assert.deepStrictEqual(rSemGrant.body, {
        ok: true, clienteContaId: 48, marketplace: "meli", suportado: true, pronto: false,
        code: "ML_SEM_GRANT", mensagem: ERROS.ML_SEM_GRANT[1], dica: "Reconecte a conta.",
        escrita_habilitada: false, escrita: ESCRITA_MELI,
      });
      delete falsoMeli.estado.respostas.status;
      console.log("  ✓ status pronto:false → 200 com code/mensagem/dica do serviço");
    }

    // ── 2. marketplace sem serviço (tiktok) ──
    console.log("\n▸ 2. tiktok: status suportado:false e listar/detalhe 422 CONTA_NAO_SUPORTADA");
    {
      limparChamadas();
      const rStatus = await pedir(base, "/contas/50/status");
      assert.strictEqual(rStatus.status, 200);
      assert.deepStrictEqual(rStatus.body, {
        ok: true,
        clienteContaId: 50,
        marketplace: "tiktok",
        suportado: false,
        pronto: false,
        code: "CONTA_NAO_SUPORTADA",
        mensagem: ERROS.CONTA_NAO_SUPORTADA[1],
        escrita_habilitada: false,
        escrita: null,
      }, "status tiktok: 200 suportado:false sem chamar serviço");
      for (const caminho of ["/contas/50/cupons", "/contas/50/cupons/qualquer"]) {
        const r = await pedir(base, caminho);
        assert.strictEqual(r.status, 422, `${caminho}: 422`);
        assert.deepStrictEqual(r.body, {
          ok: false,
          code: "CONTA_NAO_SUPORTADA",
          erro: ERROS.CONTA_NAO_SUPORTADA[1],
        }, `${caminho}: corpo CONTA_NAO_SUPORTADA`);
      }
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0, "tiktok não chama serviço meli");
      assert.strictEqual(falsoShopee.estado.chamadas.length, 0, "tiktok não chama serviço shopee");
      assert.deepStrictEqual(contaFalsa.chamadas, ["50", "50", "50"]);
      console.log("  ✓ status 200 suportado:false; listar e detalhe 422; serviços intocados");
    }

    // ── 3. filtros status/tipo/busca ──
    console.log("\n▸ 3. filtros da query (status, tipo, busca) + resumo/resumoTotal");
    {
      limparChamadas();
      falsoMeli.estado.respostas.listar = { cupons: CUPONS, avisos: ["aviso de teste"], truncado: true };
      const casos = [
        { nome: "sem query → todos", query: "", ids: TODOS_OS_IDS, resumo: RESUMO_TOTAL },
        { nome: "status e tipo vazios → todos", query: "?status=&tipo=&busca=", ids: TODOS_OS_IDS, resumo: RESUMO_TOTAL },
        { nome: "status=todos → todos", query: "?status=todos", ids: TODOS_OS_IDS, resumo: RESUMO_TOTAL },
        { nome: "status=ativo", query: "?status=ativo", ids: ["C-MLB1", "C-MLB6", "C-MLB7", "C-MLB8"], resumo: resumoDe({ total: 4, ativos: 4 }) },
        { nome: "status=agendado", query: "?status=agendado", ids: ["C-MLB2"], resumo: resumoDe({ total: 1, agendados: 1 }) },
        { nome: "status=encerrado", query: "?status=encerrado", ids: ["C-MLB3"], resumo: resumoDe({ total: 1, encerrados: 1 }) },
        { nome: "status=excluido", query: "?status=excluido", ids: ["C-MLB4"], resumo: resumoDe({ total: 1, excluidos: 1 }) },
        { nome: "status=desconhecido", query: "?status=desconhecido", ids: ["C-MLB5"], resumo: resumoDe({ total: 1 }) },
        { nome: "tipo=todos → todos", query: "?tipo=todos", ids: TODOS_OS_IDS, resumo: RESUMO_TOTAL },
        { nome: "tipo=valor", query: "?tipo=valor", ids: ["C-MLB1", "C-MLB3", "C-MLB8"], resumo: resumoDe({ total: 3, ativos: 2, encerrados: 1 }) },
        { nome: "tipo=percentual", query: "?tipo=percentual", ids: ["C-MLB2", "C-MLB4", "C-MLB6", "C-MLB7"], resumo: resumoDe({ total: 4, agendados: 1, ativos: 2, excluidos: 1 }) },
        { nome: "busca por código case-insensitive", query: "?busca=promo", ids: ["C-MLB1"], resumo: resumoDe({ total: 1, ativos: 1 }) },
        { nome: "busca por nome com espaços e caixa alta", query: "?busca=%20%20ESPECIAL%20%20", ids: ["C-MLB1"], resumo: resumoDe({ total: 1, ativos: 1 }) },
        { nome: "busca com $ literal", query: `?busca=${encodeURIComponent("xss$1")}`, ids: ["C-MLB3"], resumo: resumoDe({ total: 1, encerrados: 1 }) },
        { nome: "busca com caracteres especiais literal", query: `?busca=${encodeURIComponent("(teste)+ [a-z]")}`, ids: ["C-MLB4"], resumo: resumoDe({ total: 1, excluidos: 1 }) },
        { nome: "busca HTML tratada como texto", query: `?busca=${encodeURIComponent("<img onerror=")}`, ids: ["C-MLB3"], resumo: resumoDe({ total: 1, encerrados: 1 }) },
        { nome: "busca só com espaços → todos", query: "?busca=%20%20%20", ids: TODOS_OS_IDS, resumo: RESUMO_TOTAL },
        { nome: "busca sem resultado", query: "?busca=naoexiste", ids: [], resumo: RESUMO_VAZIO },
        { nome: "combinado status+tipo+busca", query: "?status=ativo&tipo=valor&busca=promo", ids: ["C-MLB1"], resumo: resumoDe({ total: 1, ativos: 1 }) },
        { nome: "combinado encerrado+html", query: `?status=encerrado&busca=${encodeURIComponent("<img")}`, ids: ["C-MLB3"], resumo: resumoDe({ total: 1, encerrados: 1 }) },
        { nome: "combinado sem interseção", query: "?status=agendado&tipo=valor", ids: [], resumo: RESUMO_VAZIO },
      ];

      for (const caso of casos) {
        const antes = falsoMeli.estado.chamadas.length;
        const r = await pedir(base, `/contas/48/cupons${caso.query}`);
        assert.strictEqual(r.status, 200, `${caso.nome}: 200`);
        assert.strictEqual(r.body.ok, true);
        assert.strictEqual(r.body.clienteContaId, 48);
        assert.strictEqual(r.body.marketplace, "meli");
        assert.deepStrictEqual(r.body.cupons.map((c) => c.id), caso.ids, `${caso.nome}: ids filtrados na ordem`);
        assert.deepStrictEqual(r.body.resumo, caso.resumo, `${caso.nome}: resumo dos filtrados`);
        assert.deepStrictEqual(r.body.resumoTotal, RESUMO_TOTAL, `${caso.nome}: resumoTotal é de todos`);
        assert.deepStrictEqual(r.body.audiencias, AUDIENCIAS_TOTAL, `${caso.nome}: audiencias é de todos (não filtrados)`);
        assert.deepStrictEqual(r.body.avisos, ["aviso de teste"], `${caso.nome}: avisos repassados`);
        assert.strictEqual(r.body.truncado, true, `${caso.nome}: truncado repassado`);
        assert.strictEqual(falsoMeli.estado.chamadas.length, antes + 1, `${caso.nome}: serviço chamado 1x`);
        assert.deepStrictEqual(falsoMeli.estado.chamadas[antes].args, [CONTAS[48]], `${caso.nome}: sem filtros no serviço`);
      }
      console.log(`  ✓ ${casos.length} casos de filtro: ids, resumo, resumoTotal, avisos e truncado`);

      // busca com HTML: o texto volta literal (é dado, nunca HTML interpretado)
      const rHtml = await pedir(base, `/contas/48/cupons?busca=${encodeURIComponent("<img onerror=alert(1)>")}`);
      assert.strictEqual(rHtml.status, 200);
      assert.strictEqual(rHtml.body.cupons.length, 1);
      assert.strictEqual(rHtml.body.cupons[0].nome, "Liquida <img onerror=alert(1)>", "nome com HTML volta como texto literal");
      console.log("  ✓ HTML no nome/código permanece texto literal na resposta JSON");

      // busca acima de 80 chars é limitada a 80 antes de comparar
      const nomeLongo = `${"x".repeat(80)}FIM`;
      falsoMeli.estado.respostas.listar = {
        cupons: [montarCupom({ marketplace: "meli", id: "C-LONGO", nome: nomeLongo, status_exibicao: "ativo" })],
        avisos: [], truncado: false,
      };
      const buscaLonga = `${"X".repeat(80)}FIM`;
      assert.ok(buscaLonga.length > 80);
      const rLonga = await pedir(base, `/contas/48/cupons?busca=${encodeURIComponent(buscaLonga)}`);
      assert.strictEqual(rLonga.status, 200, "busca longa não vira 400");
      assert.deepStrictEqual(rLonga.body.cupons.map((c) => c.id), ["C-LONGO"], "busca é cortada em 80 chars");
      falsoMeli.estado.respostas.listar = { cupons: CUPONS, avisos: ["aviso de teste"], truncado: true };
      console.log("  ✓ busca com mais de 80 chars é limitada a 80");
      delete falsoMeli.estado.respostas.listar;
    }

    // ── 3b. ADENDO 2: filtros audiencia/exclusivo e contagem por audiência ──
    console.log("\n▸ 3b. ADENDO 2: filtros audiencia/exclusivo + audiencias + somente_leitura intactos");
    {
      limparChamadas();
      falsoMeli.estado.respostas.listar = { cupons: CUPONS, avisos: [], truncado: false };
      const casos = [
        { nome: "audiencia=todos (cupom comum)", query: "?audiencia=todos", ids: ["C-MLB1", "C-MLB2", "C-MLB3", "C-MLB4"], resumo: resumoDe({ total: 4, agendados: 1, ativos: 1, encerrados: 1, excluidos: 1 }) },
        { nome: "audiencia=carrinho_abandonado", query: "?audiencia=carrinho_abandonado", ids: ["C-MLB6"], resumo: resumoDe({ total: 1, ativos: 1 }) },
        { nome: "audiencia=seguidores", query: "?audiencia=seguidores", ids: ["C-MLB7"], resumo: resumoDe({ total: 1, ativos: 1 }) },
        { nome: "audiencia=desconhecida", query: "?audiencia=desconhecida", ids: ["C-MLB8"], resumo: resumoDe({ total: 1, ativos: 1 }) },
        { nome: "audiencia=live sem cupons", query: "?audiencia=live", ids: [], resumo: RESUMO_VAZIO },
        { nome: "audiencia=todos_os_tipos → todos", query: "?audiencia=todos_os_tipos", ids: TODOS_OS_IDS, resumo: RESUMO_TOTAL },
        { nome: "audiencia vazia → todos", query: "?audiencia=", ids: TODOS_OS_IDS, resumo: RESUMO_TOTAL },
        // ADENDO 4: C-MLB8 (desconhecida) tem exclusivo null → fora de sim e de nao.
        { nome: "exclusivo=sim", query: "?exclusivo=sim", ids: ["C-MLB6", "C-MLB7"], resumo: resumoDe({ total: 2, ativos: 2 }) },
        { nome: "exclusivo=nao (null não conta como não exclusivo)", query: "?exclusivo=nao", ids: ["C-MLB1", "C-MLB2", "C-MLB3", "C-MLB4"], resumo: resumoDe({ total: 4, agendados: 1, ativos: 1, encerrados: 1, excluidos: 1 }) },
        { nome: "exclusivo vazio → todos", query: "?exclusivo=", ids: TODOS_OS_IDS, resumo: RESUMO_TOTAL },
        { nome: "exclusivo=sim + audiencia=carrinho_abandonado", query: "?exclusivo=sim&audiencia=carrinho_abandonado", ids: ["C-MLB6"], resumo: resumoDe({ total: 1, ativos: 1 }) },
        { nome: "exclusivo=sim + audiencia=todos (interseção vazia)", query: "?exclusivo=sim&audiencia=todos", ids: [], resumo: RESUMO_VAZIO },
        { nome: "exclusivo=nao + audiencia=todos + status/tipo/busca", query: "?exclusivo=nao&audiencia=todos&status=ativo&tipo=valor&busca=promo", ids: ["C-MLB1"], resumo: resumoDe({ total: 1, ativos: 1 }) },
      ];
      for (const caso of casos) {
        const antes = falsoMeli.estado.chamadas.length;
        const r = await pedir(base, `/contas/48/cupons${caso.query}`);
        assert.strictEqual(r.status, 200, `${caso.nome}: 200`);
        assert.deepStrictEqual(r.body.cupons.map((c) => c.id), caso.ids, `${caso.nome}: ids filtrados`);
        assert.deepStrictEqual(r.body.resumo, caso.resumo, `${caso.nome}: resumo dos filtrados`);
        assert.deepStrictEqual(r.body.resumoTotal, RESUMO_TOTAL, `${caso.nome}: resumoTotal de todos`);
        assert.deepStrictEqual(r.body.audiencias, AUDIENCIAS_TOTAL, `${caso.nome}: audiencias de todos (não filtrados)`);
        assert.strictEqual(falsoMeli.estado.chamadas.length, antes + 1);
      }
      assert.deepStrictEqual(Object.keys(AUDIENCIAS_TOTAL).sort(), [...AUDIENCIAS, "sem_informacao"].sort());
      assert.strictEqual(AUDIENCIAS_TOTAL.sem_informacao, 1);
      console.log(`  ✓ ${casos.length} casos audiencia/exclusivo: filtros, resumo, resumoTotal e audiencias (sem_informacao para null)`);

      const rTodos = await pedir(base, "/contas/48/cupons");
      const porId = Object.fromEntries(rTodos.body.cupons.map((c) => [c.id, c]));
      assert.strictEqual(porId["C-MLB1"].somente_leitura, false);
      assert.strictEqual(porId["C-MLB1"].motivo_somente_leitura, null);
      assert.strictEqual(porId["C-MLB1"].exclusivo_minha_pagina, false);
      assert.strictEqual(porId["C-MLB1"].exclusivo, false);
      assert.strictEqual(porId["C-MLB1"].confirmacao_reforcada, false);
      assert.strictEqual(porId["C-MLB1"].criado_pela_venforce, true, "ML criado pela VenForce marcado na lista");
      assert.deepStrictEqual(porId["C-MLB1"].acoes, ["editar", "encerrar"], "criado pela VenForce + audiência todos → ações");
      // ADENDO 5 §A: exclusivo (carrinho abandonado) agora é gerenciável com confirmação reforçada.
      assert.strictEqual(porId["C-MLB6"].somente_leitura, false);
      assert.strictEqual(porId["C-MLB6"].motivo_somente_leitura, null);
      assert.strictEqual(porId["C-MLB6"].criado_pela_venforce, true);
      assert.strictEqual(porId["C-MLB6"].exclusivo_minha_pagina, true);
      assert.strictEqual(porId["C-MLB6"].exclusivo, true);
      assert.strictEqual(porId["C-MLB6"].confirmacao_reforcada, true);
      assert.deepStrictEqual(porId["C-MLB6"].acoes, ["editar", "encerrar"], "exclusivo ativo → ações do status");
      assert.strictEqual(porId["C-MLB6"].audiencia, "carrinho_abandonado");
      assert.strictEqual(porId["C-MLB6"].aplicacao, "automatica");
      assert.strictEqual(porId["C-MLB6"].renovacao_automatica, true);
      assert.strictEqual(porId["C-MLB6"].todos_anuncios, true);
      assert.strictEqual(porId["C-MLB6"].orcamento, 3000);
      // ADENDO 4 (bug ao vivo): criado pela VenForce + audiência desconhecida → ações liberadas, sem selo exclusivo.
      assert.strictEqual(porId["C-MLB8"].somente_leitura, false, "ADENDO 4: venforce + desconhecida → gerenciável");
      assert.strictEqual(porId["C-MLB8"].motivo_somente_leitura, null);
      assert.deepStrictEqual(porId["C-MLB8"].acoes, ["editar", "encerrar"], "ADENDO 4: venforce + desconhecida → ações do status");
      assert.strictEqual(porId["C-MLB8"].exclusivo_minha_pagina, null, "ADENDO 4: desconhecida não é exclusiva");
      assert.strictEqual(porId["C-MLB8"].exclusivo, false);
      assert.strictEqual(porId["C-MLB8"].confirmacao_reforcada, false);
      assert.strictEqual(porId["C-MLB8"].criado_pela_venforce, true);
      // C-MLB7: seguidores (exclusivo) agora gerenciável, com confirmação reforçada.
      assert.strictEqual(porId["C-MLB7"].somente_leitura, false);
      assert.strictEqual(porId["C-MLB7"].motivo_somente_leitura, null);
      assert.deepStrictEqual(porId["C-MLB7"].acoes, ["editar", "encerrar"]);
      assert.strictEqual(porId["C-MLB7"].exclusivo, true);
      assert.strictEqual(porId["C-MLB7"].confirmacao_reforcada, true);
      assert.strictEqual(porId["C-MLB8"].audiencia, "desconhecida");
      assert.strictEqual(porId["C-MLB8"].audiencia_bruta, "super_promo");
      // C-MLB5: status desconhecido → sem ações pelo status; regra §A não depende da VenForce.
      assert.strictEqual(porId["C-MLB5"].audiencia, null);
      assert.strictEqual(porId["C-MLB5"].exclusivo_minha_pagina, null);
      assert.strictEqual(porId["C-MLB5"].somente_leitura, false, "ADENDO 5: não-VenForce comum → gerenciável");
      assert.strictEqual(porId["C-MLB5"].motivo_somente_leitura, null);
      assert.strictEqual(porId["C-MLB5"].criado_pela_venforce, false);
      assert.strictEqual(porId["C-MLB5"].exclusivo, false);
      assert.strictEqual(porId["C-MLB5"].confirmacao_reforcada, false);
      assert.deepStrictEqual(porId["C-MLB5"].acoes, [], "status desconhecido não tem ações");
      assert.strictEqual(porId["C-MLB2"].criado_pela_venforce, false);
      assert.strictEqual(porId["C-MLB2"].motivo_somente_leitura, null);
      assert.strictEqual(porId["C-MLB2"].somente_leitura, false);
      assert.deepStrictEqual(porId["C-MLB2"].acoes, ["editar", "excluir"], "não-VenForce agendado → ações do status");
      assert.strictEqual(porId["C-MLB2"].exclusivo, false);
      assert.strictEqual(porId["C-MLB2"].confirmacao_reforcada, false);
      console.log("  ✓ regra ML §A: lista com ações por status (comum e exclusivo), exclusivo/confirmacao_reforcada e campos ADENDO 2 intactos");

      falsoMeli.estado.respostas.detalhe = { cupom: CUPONS[5] };
      const rDet = await pedir(base, "/contas/48/cupons/C-MLB6");
      assert.strictEqual(rDet.status, 200);
      assert.deepStrictEqual(rDet.body.cupom, aplicarRegraEscritaMl(CUPONS[5], { criadoPelaVenforce: true }));
      assert.deepStrictEqual(rDet.body.avisos, []);
      assert.strictEqual(rDet.body.cupom.somente_leitura, false);
      assert.strictEqual(rDet.body.cupom.criado_pela_venforce, true);
      assert.strictEqual(rDet.body.cupom.motivo_somente_leitura, null);
      assert.strictEqual(rDet.body.cupom.exclusivo, true);
      assert.strictEqual(rDet.body.cupom.confirmacao_reforcada, true);
      assert.deepStrictEqual(rDet.body.cupom.acoes, ["editar", "encerrar"]);
      delete falsoMeli.estado.respostas.detalhe;
      delete falsoMeli.estado.respostas.listar;
      console.log("  ✓ detalhe repassa regra ML §A: exclusivo gerenciável com exclusivo/confirmacao_reforcada");
    }

    // ── 4. filtro inválido → 400 antes de resolver conta/chamar serviço ──
    console.log("\n▸ 4. filtro inválido → 400 PARAMETRO_INVALIDO antes de chamar o serviço");
    {
      falsoMeli.estado.respostas.listar = { cupons: CUPONS, avisos: [], truncado: false };
      const invalidos = [
        { query: "?status=pausado", campo: "status" },
        { query: "?status=Ativo", campo: "status" },
        { query: "?status=ativo&status=agendado", campo: "status" },
        { query: "?tipo=coins", campo: "tipo" },
        { query: "?tipo=percentual&tipo=valor", campo: "tipo" },
        { query: "?busca=a&busca=b", campo: "busca" },
        { query: "?audiencia=invalida", campo: "audiencia" },
        { query: "?audiencia=sem_informacao", campo: "audiencia" },
        { query: "?audiencia=Todos", campo: "audiencia" },
        { query: "?audiencia=todos&audiencia=live", campo: "audiencia" },
        { query: "?exclusivo=talvez", campo: "exclusivo" },
        { query: "?exclusivo=true", campo: "exclusivo" },
        { query: "?exclusivo=1", campo: "exclusivo" },
        { query: "?exclusivo=todos", campo: "exclusivo" },
        { query: "?exclusivo=sim&exclusivo=nao", campo: "exclusivo" },
      ];
      for (const caso of invalidos) {
        limparChamadas();
        const r = await pedir(base, `/contas/48/cupons${caso.query}`);
        assert.strictEqual(r.status, 400, `${caso.query}: 400`);
        assert.deepStrictEqual(r.body, {
          ok: false,
          code: "PARAMETRO_INVALIDO",
          erro: "Parâmetro inválido.",
          campo: caso.campo,
        }, `${caso.query}: corpo PARAMETRO_INVALIDO campo ${caso.campo}`);
        assert.strictEqual(falsoMeli.estado.chamadas.length, 0, `${caso.query}: serviço NÃO chamado`);
        assert.strictEqual(falsoShopee.estado.chamadas.length, 0, `${caso.query}: serviço shopee NÃO chamado`);
        assert.strictEqual(contaFalsa.chamadas.length, 0, `${caso.query}: conta NÃO resolvida`);
      }
      delete falsoMeli.estado.respostas.listar;
      console.log(`  ✓ ${invalidos.length} filtros inválidos: 400 com campo, serviços e conta intocados`);
    }

    // ── 5. CuponsError vira o JSON do toJSON() com o status certo ──
    console.log("\n▸ 5. CuponsError → err.status + err.toJSON()");
    {
      limparChamadas();
      contaFalsa.estado.erro = new CuponsError("PARAMETRO_INVALIDO", { campo: "clienteContaId" });
      const rConta = await pedir(base, "/contas/0/status");
      assert.strictEqual(rConta.status, 400);
      assert.deepStrictEqual(rConta.body, {
        ok: false, code: "PARAMETRO_INVALIDO", erro: "Parâmetro inválido.", campo: "clienteContaId",
      }, "erro de conta inválida");
      assert.strictEqual(falsoMeli.estado.chamadas.length, 0);
      console.log("  ✓ erro da conta (400 com campo) sem chamar serviço");

      falsoMeli.estado.erros.detalhe = new CuponsError("CUPOM_NAO_ENCONTRADO");
      const rDetalhe = await pedir(base, "/contas/48/cupons/C-NAO-EXISTE");
      assert.strictEqual(rDetalhe.status, 404);
      assert.deepStrictEqual(rDetalhe.body, {
        ok: false, code: "CUPOM_NAO_ENCONTRADO", erro: "Cupom não encontrado nesta conta.",
      }, "erro de cupom inexistente");
      console.log("  ✓ CUPOM_NAO_ENCONTRADO → 404 com toJSON()");

      falsoShopee.estado.erros.listar = erroCupons("SHOPEE_VOUCHER_NAO_LIBERADO", {
        dica: "Liberar o módulo voucher no gateway.",
        faltando: ["SHOPEE_POST_MODULES"],
      });
      const rShopee = await pedir(base, "/contas/49/cupons");
      assert.strictEqual(rShopee.status, 503);
      assert.deepStrictEqual(rShopee.body, {
        ok: false,
        code: "SHOPEE_VOUCHER_NAO_LIBERADO",
        erro: "Cupons Shopee ainda não liberados.",
        dica: "Liberar o módulo voucher no gateway.",
        faltando: ["SHOPEE_POST_MODULES"],
      }, "erro com dica/faltando preservados");
      console.log("  ✓ SHOPEE_VOUCHER_NAO_LIBERADO (503) com dica/faltando do toJSON()");

      falsoMeli.estado.erros.status = new CuponsError("MARKETPLACE_INDISPONIVEL");
      const rIndisponivel = await pedir(base, "/contas/48/status");
      assert.strictEqual(rIndisponivel.status, 502);
      assert.deepStrictEqual(rIndisponivel.body, {
        ok: false, code: "MARKETPLACE_INDISPONIVEL", erro: "O marketplace não respondeu como esperado. Tente de novo em instantes.",
      });
      console.log("  ✓ MARKETPLACE_INDISPONIVEL → 502");

      // reconhecimento por name (sem instanceof)
      const porNome = new Error("Conta não encontrada.");
      porNome.name = "CuponsError";
      porNome.code = "CONTA_NAO_ENCONTRADA";
      porNome.status = 404;
      porNome.toJSON = () => ({ ok: false, code: "CONTA_NAO_ENCONTRADA", erro: "Conta não encontrada." });
      contaFalsa.estado.erro = porNome;
      const rNome = await pedir(base, "/contas/999/status");
      assert.strictEqual(rNome.status, 404, "erro reconhecido por err.name === 'CuponsError'");
      assert.deepStrictEqual(rNome.body, { ok: false, code: "CONTA_NAO_ENCONTRADA", erro: "Conta não encontrada." });
      console.log("  ✓ CuponsError reconhecido por name (sem instanceof)");
    }

    // ── 6. erro genérico → 500 sem vazar; log só op/conta/user/code ──
    console.log("\n▸ 6. erro genérico → 500 'Erro interno.'; log sem mensagem/token/stack");
    {
      const tokenFalso = "TOKEN-FALSO-CUPONS-999";
      const mensagemCrua = "mensagem-crua-sensivel-NAO-VAZAR";
      const generico = new Error(mensagemCrua);
      generico.access_token = tokenFalso;
      generico.stack = `Error: ${mensagemCrua} ${tokenFalso}\n    at arquivo.js:1:1`;
      limparLog();
      falsoMeli.estado.erros.status = generico;
      const r = await pedir(base, "/contas/48/status");
      assert.strictEqual(r.status, 500);
      assert.deepStrictEqual(r.body, { ok: false, erro: "Erro interno." }, "500 genérico sem mensagem original");
      const textoResposta = JSON.stringify(r.body);
      assert.ok(!textoResposta.includes(mensagemCrua) && !textoResposta.includes(tokenFalso), "resposta não vaza mensagem/token");
      assert.ok(!/stack/i.test(textoResposta), "resposta não traz stack");
      assert.strictEqual(linhasLog.length, 1, "erro loga exatamente 1 linha");
      assert.strictEqual(
        linhasLog[0],
        "[Cupons] op=status conta=48 user=7 code=ERRO_INTERNO",
        "log só com op/conta/user/code"
      );
      assert.ok(!linhasLog[0].includes(mensagemCrua) && !linhasLog[0].includes(tokenFalso), "log não vaza mensagem crua/token");
      assert.ok(!/\n/.test(linhasLog[0]), "log em uma linha só");
      console.log("  ✓ erro genérico: 500 seguro, log exato sem mensagem/token/stack");

      limparLog();
      falsoMeli.estado.erros.detalhe = new CuponsError("CUPOM_NAO_ENCONTRADO");
      const r2 = await pedir(base, "/contas/48/cupons/C-X");
      assert.strictEqual(r2.status, 404);
      assert.strictEqual(linhasLog.length, 1, "CuponsError também loga 1 linha");
      assert.strictEqual(
        linhasLog[0],
        "[Cupons] op=detalhe conta=48 user=7 code=CUPOM_NAO_ENCONTRADO",
        "log do CuponsError só com o código"
      );
      assert.ok(!linhasLog[0].includes("Cupom não encontrado"), "log não inclui a mensagem do erro");
      console.log("  ✓ CuponsError loga só o code, sem mensagem");

      // sucesso de leitura não loga
      limparLog();
      falsoMeli.estado.respostas.status = {
        marketplace: "meli", suportado: true, pronto: true, code: null, mensagem: null, dica: null,
      };
      const rOk = await pedir(base, "/contas/48/status");
      assert.strictEqual(rOk.status, 200);
      assert.strictEqual(linhasLog.length, 0, "leitura com sucesso não loga");
      delete falsoMeli.estado.respostas.status;
      console.log("  ✓ leitura ok não gera log");
    }

    // ── 7. auth bloqueia tudo; papel real requireAutomacoesAccess ──
    console.log("\n▸ 7. autenticação bloqueia e papel requireAutomacoesAccess (admin|user|membro)");
    {
      const contaBloqueada = criarContaFalsa();
      const meliBloqueado = criarServicoFalso("meli");
      const shopeeBloqueado = criarServicoFalso("shopee");
      const loggerBloqueado = criarLogger();
      const ctrlBloqueado = createCuponsController({
        conta: contaBloqueada.conta,
        servicos: { meli: meliBloqueado.servico, shopee: shopeeBloqueado.servico },
        operacoes: criarOperacoesFalsa().operacoes,
        adaptadores: ADAPTADORES,
        logger: loggerBloqueado.logger,
      });
      const bloqueio = (_req, res) => res.status(401).json({ ok: false, erro: "Sessão inválida (teste)." });
      const routerBloqueado = createCuponsRouter({ controller: ctrlBloqueado, auth: [bloqueio] });
      const { srv: srvBloq, base: baseBloq } = await subirApp(routerBloqueado);
      try {
        for (const caminho of ["/contas/48/status", "/contas/48/cupons", "/contas/48/cupons/C-1"]) {
          const r = await pedir(baseBloq, caminho);
          assert.strictEqual(r.status, 401, `${caminho}: 401 sem auth`);
        }
        for (const caminho of ["/contas/48/preparar", "/contas/48/executar"]) {
          const r = await pedir(baseBloq, caminho, { method: "POST", body: "{}" });
          assert.strictEqual(r.status, 401, `${caminho}: 401 sem auth`);
        }
        assert.strictEqual(meliBloqueado.estado.chamadas.length, 0);
        assert.strictEqual(shopeeBloqueado.estado.chamadas.length, 0);
        assert.strictEqual(contaBloqueada.chamadas.length, 0);
      } finally {
        await fechar(srvBloq);
      }
      console.log("  ✓ auth falsa 401 bloqueia as 3 rotas sem chamar conta/serviço");

      let papelAtual = "membro";
      const definirRole = (req, _res, next) => { req.user = { id: 7, role: papelAtual }; next(); };
      const meliPapel = criarServicoFalso("meli");
      const shopeePapel = criarServicoFalso("shopee");
      const contaPapel = criarContaFalsa();
      const ctrlPapel = createCuponsController({
        conta: contaPapel.conta,
        servicos: { meli: meliPapel.servico, shopee: shopeePapel.servico },
        operacoes: criarOperacoesFalsa().operacoes,
        adaptadores: ADAPTADORES,
        logger: criarLogger().logger,
      });
      const routerPapel = createCuponsRouter({ controller: ctrlPapel, auth: [definirRole, requireAutomacoesAccess] });
      const { srv: srvPapel, base: basePapel } = await subirApp(routerPapel);
      try {
        papelAtual = "seller";
        const rSeller = await pedir(basePapel, "/contas/48/status");
        assert.strictEqual(rSeller.status, 403, "seller bloqueado pelo requireAutomacoesAccess");
        assert.deepStrictEqual(rSeller.body, { ok: false, erro: "Acesso restrito às automações." });
        assert.strictEqual(meliPapel.estado.chamadas.length, 0, "seller não chama serviço");
        for (const papel of ["admin", "user", "membro"]) {
          papelAtual = papel;
          const r = await pedir(basePapel, "/contas/48/status");
          assert.strictEqual(r.status, 200, `${papel}: 200`);
        }
        assert.strictEqual(meliPapel.estado.chamadas.length, 3, "admin/user/membro chamam o serviço");
      } finally {
        await fechar(srvPapel);
      }
      console.log("  ✓ requireAutomacoesAccess real: seller 403; admin/user/membro 200");
    }

    // ── 8. wiring do router padrão: guards, sem carteira, rotas de escrita ──
    console.log("\n▸ 8. wiring do router padrão (authMiddleware + requireAutomacoesAccess, sem carteira, 4 GET + 2 POST)");
    {
      const routerPadrao = require("../routes/cuponsRoutes");
      assert.strictEqual(typeof routerPadrao, "function", "module.exports é o router");
      assert.strictEqual(typeof routerPadrao.createCuponsRouter, "function", "exporta createCuponsRouter");

      const camadas = routerPadrao.stack.filter((l) => l.route);
      assert.strictEqual(camadas.length, 6, "router padrão tem exatamente 6 rotas (inclui desempenho §C)");
      const rotasEsperadas = [
        ["get", "/contas/:clienteContaId/status"],
        ["get", "/contas/:clienteContaId/desempenho"],
        ["get", "/contas/:clienteContaId/cupons"],
        ["get", "/contas/:clienteContaId/cupons/:cupomId"],
        ["post", "/contas/:clienteContaId/preparar"],
        ["post", "/contas/:clienteContaId/executar"],
      ];
      const chaves = camadas.map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`).sort();
      assert.deepStrictEqual(chaves, rotasEsperadas.map(([m, p]) => `${m} ${p}`).sort(),
        "métodos/paths exatamente conforme o contrato");

      for (const [metodo, caminho] of rotasEsperadas) {
        const camada = camadas.find((l) => l.route.path === caminho && l.route.methods[metodo]);
        assert.ok(camada, `rota ${metodo} ${caminho} registrada`);
        assert.deepStrictEqual(Object.keys(camada.route.methods), [metodo], `${caminho}: só ${metodo.toUpperCase()}`);
        const handles = camada.route.stack.map((s) => s.handle);
        assert.strictEqual(handles.length, 3, `${metodo} ${caminho}: 2 middlewares + handler`);
        assert.strictEqual(handles[0], authMiddleware, `${metodo} ${caminho}: authMiddleware primeiro`);
        assert.strictEqual(handles[1], requireAutomacoesAccess, `${metodo} ${caminho}: requireAutomacoesAccess depois`);
        assert.strictEqual(typeof handles[2], "function", `${metodo} ${caminho}: handler final`);
      }
      console.log("  ✓ 4 rotas GET + 2 POST (preparar/executar) com authMiddleware → requireAutomacoesAccess → handler");

      {
        const nomeTeste = "carteira dispensada por decisão do Vitor (ADENDO D2)";
        const proibidos = ["carteiraClienteContaGuard", "carteiraClienteGuard"];
        const layersSemRota = routerPadrao.stack.filter((l) => !l.route);
        for (const layer of layersSemRota) {
          const nomeHandle = layer.handle && layer.handle.name;
          assert.ok(!proibidos.includes(nomeHandle), `${nomeTeste}: router não usa ${nomeHandle}`);
        }
        for (const camada of camadas) {
          for (const sub of camada.route.stack) {
            const nomeHandle = sub.handle && sub.handle.name;
            assert.ok(!proibidos.includes(nomeHandle), `${nomeTeste}: rota ${camada.route.path} não usa ${nomeHandle}`);
            assert.ok(!/carteira/i.test(String(nomeHandle || "")), `${nomeTeste}: nenhum guard de carteira`);
          }
        }
        console.log(`  ✓ ${nomeTeste}: sem carteiraClienteContaGuard/carteiraClienteGuard`);
      }

      // express.json é global no index.js (antes do mount); o router não monta
      // body parser próprio e não tem PUT/PATCH/DELETE.
      for (const camada of camadas) {
        const metodos = Object.keys(camada.route.methods);
        for (const proibido of ["put", "patch", "delete"]) {
          assert.ok(!metodos.includes(proibido), `rota ${camada.route.path} não pode ter ${proibido.toUpperCase()}`);
        }
        for (const sub of camada.route.stack) {
          const nomeHandle = sub.handle && sub.handle.name;
          assert.ok(nomeHandle !== "jsonParser", `rota ${camada.route.path} não deve ter body parser próprio`);
        }
      }
      console.log("  ✓ sem PUT/PATCH/DELETE e sem body parser próprio (express.json global do index.js)");
    }

    // ── 9. flag OFF via HTTP: preparar/executar 403 sem conta/adaptador/db ──
    console.log("\n▸ 9. flag OFF: POST preparar/executar → 403 ESCRITA_DESABILITADA (0 chamadas); status/listar/detalhe seguem");
    {
      for (const valor of [undefined, "false", "1"]) {
        if (valor === undefined) delete process.env.CUPONS_ESCRITA_HABILITADA;
        else process.env.CUPONS_ESCRITA_HABILITADA = valor;
        limparChamadas();
        const rPrep = await pedir(base, "/contas/48/preparar", {
          method: "POST", body: { acao: "criar", valores: { nome: "X" } },
        });
        assert.strictEqual(rPrep.status, 403, `flag ${JSON.stringify(valor)} preparar 403`);
        assert.deepStrictEqual(rPrep.body, {
          ok: false, code: "ESCRITA_DESABILITADA", erro: ERROS.ESCRITA_DESABILITADA[1],
        });
        const rExec = await pedir(base, "/contas/48/executar", {
          method: "POST", body: { operacaoId: 1, fingerprint: "a".repeat(64), idempotencyKey: "idem-flag-0001" },
        });
        assert.strictEqual(rExec.status, 403, `flag ${JSON.stringify(valor)} executar 403`);
        assert.deepStrictEqual(rExec.body, {
          ok: false, code: "ESCRITA_DESABILITADA", erro: ERROS.ESCRITA_DESABILITADA[1],
        });
        assert.strictEqual(contaFalsa.chamadas.length, 0, "flag off não resolve conta");
        assert.strictEqual(operacoesFalsa.estado.chamadas.length, 0, "flag off não toca operações/db");
        assert.strictEqual(falsoMeli.estado.chamadas.length, 0, "flag off não chama serviço/adaptador");
        assert.strictEqual(falsoShopee.estado.chamadas.length, 0);
      }
      delete process.env.CUPONS_ESCRITA_HABILITADA;
      limparChamadas();
      const rListar = await pedir(base, "/contas/48/cupons");
      assert.strictEqual(rListar.status, 200, "flag off mantém leitura (listar)");
      const rDetalhe = await pedir(base, "/contas/48/cupons/C-MLB1");
      assert.strictEqual(rDetalhe.status, 200, "flag off mantém leitura (detalhe)");
      const rStatus = await pedir(base, "/contas/48/status");
      assert.strictEqual(rStatus.status, 200);
      assert.strictEqual(rStatus.body.escrita_habilitada, false);
      assert.deepStrictEqual(rStatus.body.escrita, ESCRITA_MELI);
      console.log("  ✓ flag off (ausente/false/1): 403 nos dois POST, conta/adaptador/db intocados; GETs seguem");
    }

    // ── 10. flag ON via HTTP: preparar/executar, replay e 504 com operacaoId ──
    console.log("\n▸ 10. flag ON: POST preparar/executar → 200, replay e 504 ESCRITA_INCERTA com operacaoId");
    {
      process.env.CUPONS_ESCRITA_HABILITADA = "true";
      limparChamadas();
      const prepBody = { acao: "criar", valores: { nome: "Cupom", tipo: "valor", valor: 10 } };
      const rPrep = await pedir(base, "/contas/48/preparar", { method: "POST", body: prepBody });
      assert.strictEqual(rPrep.status, 200);
      assert.strictEqual(rPrep.body.ok, true);
      assert.strictEqual(rPrep.body.acao, "criar");
      assert.deepStrictEqual(contaFalsa.chamadas, ["48"], "conta resolvida no servidor");
      const chamadaPrep = operacoesFalsa.estado.chamadas.find((c) => c.metodo === "preparar");
      assert.ok(chamadaPrep, "operacoes.preparar chamado");
      assert.deepStrictEqual(chamadaPrep.args[0].user, { id: 7, email: null, nome: null });
      assert.strictEqual(chamadaPrep.args[0].contaResolvida, CONTAS[48]);
      assert.strictEqual(chamadaPrep.args[0].acao, "criar");
      assert.strictEqual(chamadaPrep.args[0].cupomId, undefined);
      assert.deepStrictEqual(chamadaPrep.args[0].valores, prepBody.valores);

      // executar devolve o resultado do serviço (inclui replay idempotente no serviço real)
      const execBody = { operacaoId: 1, fingerprint: "a".repeat(64), idempotencyKey: "idem-http-0001" };
      const rExec = await pedir(base, "/contas/48/executar", { method: "POST", body: execBody });
      assert.strictEqual(rExec.status, 200);
      assert.strictEqual(rExec.body.ok, true);
      assert.strictEqual(rExec.body.status, "concluido");
      const chamadaExec = operacoesFalsa.estado.chamadas.find((c) => c.metodo === "executar");
      assert.ok(chamadaExec, "operacoes.executar chamado");
      assert.strictEqual(chamadaExec.args[0].operacaoId, 1);
      assert.strictEqual(chamadaExec.args[0].fingerprint, execBody.fingerprint);
      assert.strictEqual(chamadaExec.args[0].idempotencyKey, "idem-http-0001");
      assert.strictEqual(chamadaExec.args[0].confirmacaoReforcada, undefined, "sem flag no body → undefined");

      const rExecComConf = await pedir(base, "/contas/48/executar", {
        method: "POST",
        body: { ...execBody, confirmacaoReforcada: true },
      });
      assert.strictEqual(rExecComConf.status, 200);
      const chamadasExec = operacoesFalsa.estado.chamadas.filter((c) => c.metodo === "executar");
      assert.strictEqual(chamadasExec[chamadasExec.length - 1].args[0].confirmacaoReforcada, true, "confirmacaoReforcada repassada ao serviço");

      // ESCRITA_INCERTA → 504 com operacaoId no corpo e log só op/conta/user/code.
      const errIncerto = new CuponsError("ESCRITA_INCERTA");
      errIncerto.operacaoId = 42;
      operacoesFalsa.estado.executarErro = errIncerto;
      limparLog();
      const rIncerto = await pedir(base, "/contas/48/executar", { method: "POST", body: execBody });
      assert.strictEqual(rIncerto.status, 504);
      assert.deepStrictEqual(rIncerto.body, {
        ok: false, code: "ESCRITA_INCERTA", erro: ERROS.ESCRITA_INCERTA[1], operacaoId: 42,
      });
      assert.strictEqual(linhasLog.length, 1);
      assert.strictEqual(linhasLog[0], "[Cupons] op=executar conta=48 user=7 code=ESCRITA_INCERTA");
      assert.ok(!/stack|access_token|erro/i.test(linhasLog[0]));

      // erro de operação (ex.: divergente) vira o status/corpo do CuponsError
      operacoesFalsa.estado.executarErro = new CuponsError("OPERACAO_DIVERGENTE");
      const rDiv = await pedir(base, "/contas/48/executar", { method: "POST", body: execBody });
      assert.strictEqual(rDiv.status, 409);
      assert.deepStrictEqual(rDiv.body, {
        ok: false, code: "OPERACAO_DIVERGENTE", erro: ERROS.OPERACAO_DIVERGENTE[1],
      });

      // ADENDO 5 §B: executar operação de exclusivo sem confirmação reforçada → 400.
      operacoesFalsa.estado.executarErro = new CuponsError("CONFIRMACAO_REFORCADA_OBRIGATORIA");
      limparLog();
      const rSemConf = await pedir(base, "/contas/48/executar", { method: "POST", body: execBody });
      assert.strictEqual(rSemConf.status, 400);
      assert.deepStrictEqual(rSemConf.body, {
        ok: false,
        code: "CONFIRMACAO_REFORCADA_OBRIGATORIA",
        erro: "Confirme que entende o impacto em compradores reais.",
      });
      assert.ok(!/access_token|token|stack/i.test(JSON.stringify(rSemConf.body)), "resposta sem token/stack");
      assert.strictEqual(linhasLog.length, 1);
      assert.strictEqual(linhasLog[0], "[Cupons] op=executar conta=48 user=7 code=CONFIRMACAO_REFORCADA_OBRIGATORIA");

      // status com flag ON informa escrita_habilitada:true
      const rStatus = await pedir(base, "/contas/48/status");
      assert.strictEqual(rStatus.body.escrita_habilitada, true);
      assert.deepStrictEqual(rStatus.body.escrita, ESCRITA_MELI);
      delete process.env.CUPONS_ESCRITA_HABILITADA;
      console.log("  ✓ flag on: preparar/executar 200, replay contrato, 504 incerto com operacaoId, log seguro");
    }

    // ── 11. listar/detalhe ML com falha do banco de operações → regra §A independe dos ids ──
    console.log("\n▸ 11. falha de idsCriadosPelaVenforce → leitura segue; ações da regra §A (só informativo) + aviso");
    {
      limparChamadas();
      operacoesFalsa.estado.idsErro = new CuponsError("SCHEMA_INDISPONIVEL");
      falsoMeli.estado.respostas.listar = { cupons: [CUPONS[0], CUPONS[1]], avisos: ["aviso do serviço"], truncado: false };
      const rListar = await pedir(base, "/contas/48/cupons");
      assert.strictEqual(rListar.status, 200, "leitura não cai");
      assert.strictEqual(rListar.body.cupons.length, 2);
      const porId = Object.fromEntries(rListar.body.cupons.map((c) => [c.id, c]));
      for (const cupom of rListar.body.cupons) {
        assert.strictEqual(cupom.criado_pela_venforce, false);
        assert.strictEqual(cupom.somente_leitura, false, "regra §A não depende dos ids da VenForce");
        assert.strictEqual(cupom.motivo_somente_leitura, null);
      }
      assert.deepStrictEqual(porId["C-MLB1"].acoes, ["editar", "encerrar"]);
      assert.deepStrictEqual(porId["C-MLB2"].acoes, ["editar", "excluir"]);
      assert.strictEqual(rListar.body.avisos.length, 2, "aviso do serviço + aviso de falha do banco");
      assert.strictEqual(rListar.body.avisos[0], "aviso do serviço");
      assert.ok(/criados pela VenForce/i.test(rListar.body.avisos[1]));

      operacoesFalsa.estado.idsErro = new CuponsError("SCHEMA_INDISPONIVEL");
      const rDetalhe = await pedir(base, "/contas/48/cupons/C-MLB1");
      assert.strictEqual(rDetalhe.status, 200, "detalhe não cai");
      assert.strictEqual(rDetalhe.body.cupom.criado_pela_venforce, false);
      assert.strictEqual(rDetalhe.body.cupom.somente_leitura, false);
      assert.strictEqual(rDetalhe.body.cupom.motivo_somente_leitura, null);
      assert.deepStrictEqual(rDetalhe.body.cupom.acoes, ["editar", "encerrar"]);
      assert.strictEqual(rDetalhe.body.avisos.length, 1);
      assert.ok(/criados pela VenForce/i.test(rDetalhe.body.avisos[0]));
      delete falsoMeli.estado.respostas.listar;
      console.log("  ✓ falha do banco → leitura segue e ações vêm da regra §A + aviso, sem derrubar listar/detalhe");
    }

    // ── 12. listar/detalhe ML marca criado_pela_venforce (informativo) e ações da regra §A ──
    console.log("\n▸ 12. listar/detalhe ML: criado_pela_venforce é informativo; ações e confirmação vêm da regra §A");
    {
      limparChamadas();
      falsoMeli.estado.respostas.listar = { cupons: CUPONS, avisos: [], truncado: false };
      const rListar = await pedir(base, "/contas/48/cupons");
      assert.strictEqual(rListar.status, 200);
      const porId = Object.fromEntries(rListar.body.cupons.map((c) => [c.id, c]));
      assert.strictEqual(porId["C-MLB1"].criado_pela_venforce, true);
      assert.deepStrictEqual(porId["C-MLB1"].acoes, ["editar", "encerrar"]);
      assert.strictEqual(porId["C-MLB2"].criado_pela_venforce, false);
      assert.deepStrictEqual(porId["C-MLB2"].acoes, ["editar", "excluir"], "não-VenForce comum agendado → ações");
      assert.strictEqual(porId["C-MLB2"].confirmacao_reforcada, false);
      assert.strictEqual(porId["C-MLB6"].criado_pela_venforce, true);
      assert.deepStrictEqual(porId["C-MLB6"].acoes, ["editar", "encerrar"], "exclusivo ativo → ações do status");
      assert.strictEqual(porId["C-MLB6"].confirmacao_reforcada, true);
      assert.strictEqual(porId["C-MLB7"].criado_pela_venforce, true);
      assert.deepStrictEqual(porId["C-MLB7"].acoes, ["editar", "encerrar"], "exclusivo seguidores → ações do status");
      assert.strictEqual(porId["C-MLB7"].confirmacao_reforcada, true);
      delete falsoMeli.estado.respostas.listar;
      console.log("  ✓ lista ML: criado_pela_venforce informativo e ações/confirmação_reforcada conforme a regra §A");
    }

    console.log("\n✓ cuponsRoutes: todos os testes passaram");
  } finally {
    await fechar(srv);
  }
})().catch((err) => {
  console.error("\nFALHOU:", (err && err.stack) || err);
  process.exit(1);
});
