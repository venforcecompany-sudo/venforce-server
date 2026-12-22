// Contrato HTTP das ofertas relâmpago (ShopFlashSale). Sem rede externa e sem
// banco: app express efêmero em 127.0.0.1, service falso e logger em memória.
// Tokens/preços abaixo são FALSOS e servem para provar que não vazam em log.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { createShopeeFlashSaleController } = require("../controllers/shopeeFlashSaleController");
const { createShopeeFlashSaleRouter } = require("../routes/shopeeFlashSaleRoutes");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

const PREFIXO = "[Shopee FlashSale]";
const PREFIXO_ROTAS = "/shopee/live/flash-sale";
const DIAGNOSTICOS_TESTE = {
  PATH_FORA_DA_ALLOWLIST: "O gateway de IP fixo não libera este endpoint (teste).",
  TOKEN_RECUSADO: "access_token recusado (teste).",
};

// ── tabela das 12 rotas (método, path, função e argumentos esperados) ──
const CASOS = [
  { n: 12, metodo: "GET", path: "/contas/48/autorizacao", fn: "statusAutorizacao", args: [48] },
  {
    n: 1, metodo: "GET",
    path: "/contas/48/ofertas?type=1&offset=2&limit=30&startTime=1000&endTime=2000",
    fn: "listarOfertas",
    args: [48, { type: 1, offset: 2, limit: 30, startTime: 1000, endTime: 2000 }],
  },
  { n: 2, metodo: "GET", path: "/contas/48/ofertas/777", fn: "obterOferta", args: [48, 777] },
  {
    n: 3, metodo: "GET", path: "/contas/48/ofertas/777/itens?offset=5&limit=10",
    fn: "listarItensOferta", args: [48, 777, { offset: 5, limit: 10 }],
  },
  {
    n: 4, metodo: "GET", path: "/contas/48/horarios?startTime=1000&endTime=2000",
    fn: "listarHorarios", args: [48, { startTime: 1000, endTime: 2000 }],
  },
  { n: 5, metodo: "GET", path: "/contas/48/criterios", fn: "obterCriteriosItens", args: [48] },
  {
    n: 6, metodo: "POST", path: "/contas/48/ofertas", body: { timeslotId: 555 },
    fn: "criarOferta", args: [48, { timeslotId: 555 }],
  },
  {
    n: 7, metodo: "POST", path: "/contas/48/ofertas/777/itens",
    body: { items: [{ item_id: 11, item_input_promo_price: 19.9, item_stock: 5 }] },
    fn: "adicionarItens", args: [48, 777, [{ item_id: 11, item_input_promo_price: 19.9, item_stock: 5 }]],
  },
  {
    n: 8, metodo: "POST", path: "/contas/48/ofertas/777/status", body: { status: 2 },
    fn: "atualizarStatusOferta", args: [48, 777, 2],
  },
  {
    n: 9, metodo: "POST", path: "/contas/48/ofertas/777/itens/atualizar",
    body: { items: [{ item_id: 11 }] }, fn: "atualizarItens", args: [48, 777, [{ item_id: 11 }]],
  },
  {
    n: 10, metodo: "POST", path: "/contas/48/ofertas/777/excluir", body: { confirmar: true },
    fn: "excluirOferta", args: [48, 777],
  },
  {
    n: 11, metodo: "POST", path: "/contas/48/ofertas/777/itens/excluir",
    body: { itemIds: [9, 10], confirmar: true }, fn: "excluirItens", args: [48, 777, [9, 10]],
  },
];

const METODOS_SERVICE = [
  "statusAutorizacao",
  "listarOfertas", "obterOferta", "listarItensOferta", "listarHorarios", "obterCriteriosItens",
  "criarOferta", "adicionarItens", "atualizarStatusOferta", "atualizarItens", "excluirOferta", "excluirItens",
];

function criarServiceFalso() {
  const chamadas = [];
  const estado = { proximoErro: null };
  const service = {};
  for (const metodo of METODOS_SERVICE) {
    service[metodo] = async (...args) => {
      chamadas.push({ metodo, args });
      if (estado.proximoErro) {
        const erro = estado.proximoErro;
        estado.proximoErro = null;
        throw erro;
      }
      if (metodo === "statusAutorizacao") {
        return { clienteContaId: 48, autorizada: true, grantStatus: "active", expirada: false };
      }
      return { clienteContaId: 48, shopId: "900", shopeeRequestId: "rq-1", aviso: null, dados: { funcao: metodo } };
    };
  }
  return { service, chamadas, estado };
}

function criarLogger() {
  const linhas = [];
  const registrar = (...args) => linhas.push(args.join(" "));
  return { logger: { log: registrar, error: registrar, warn: registrar }, linhas };
}

function erroFlashSale(detalhe = {}) {
  const erro = new Error("A Shopee recusou a operação.");
  erro.name = "ShopeeFlashSaleError";
  erro.code = "SHOPEE_RECUSOU";
  erro.status = 422;
  erro.detalhe = detalhe;
  return erro;
}

async function subirApp(router) {
  const app = express();
  app.use(express.json());
  app.use("/shopee/live/flash-sale", router);
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}

function fechar(srv) {
  return new Promise((resolve) => srv.close(resolve));
}

async function pedir(base, caso) {
  const opcoes = { method: caso.metodo };
  if (caso.metodo === "POST") {
    opcoes.headers = { "Content-Type": "application/json" };
    opcoes.body = JSON.stringify(caso.body || {});
  }
  const resposta = await fetch(base + PREFIXO_ROTAS + caso.path, opcoes);
  return { status: resposta.status, body: await resposta.json() };
}

function casoPorNumero(n) {
  return CASOS.find((c) => c.n === n);
}

(async () => {
  const falso = criarServiceFalso();
  const { logger, linhas: linhasLog } = criarLogger();
  const limparLog = () => { linhasLog.length = 0; };
  const autenticar = (req, _res, next) => { req.user = { id: 7, role: "admin" }; next(); };
  const controller = createShopeeFlashSaleController({
    service: falso.service,
    logger,
    diagnosticos: DIAGNOSTICOS_TESTE,
  });
  const router = createShopeeFlashSaleRouter({ controller, auth: [autenticar] });
  const { srv, base } = await subirApp(router);

  try {
    // ── 1. cada rota chama a função certa com os argumentos certos ──
    console.log("\n▸ 1. as 12 rotas: método/path → função e argumentos");
    for (const caso of CASOS) {
      const antes = falso.chamadas.length;
      const r = await pedir(base, caso);
      assert.strictEqual(r.status, 200, `rota ${caso.n}: HTTP 200`);
      const esperado = caso.fn === "statusAutorizacao"
        ? { ok: true, clienteContaId: 48, autorizada: true, grantStatus: "active", expirada: false }
        : { ok: true, clienteContaId: 48, shopId: "900", shopeeRequestId: "rq-1", aviso: null, dados: { funcao: caso.fn } };
      assert.deepStrictEqual(r.body, esperado, `rota ${caso.n}: corpo do retorno`);
      assert.strictEqual(falso.chamadas.length, antes + 1, `rota ${caso.n}: service chamado 1x`);
      const chamada = falso.chamadas[falso.chamadas.length - 1];
      assert.strictEqual(chamada.metodo, caso.fn, `rota ${caso.n}: função do service`);
      assert.deepStrictEqual(chamada.args, caso.args, `rota ${caso.n}: argumentos convertidos`);
      console.log(`  ✓ rota ${caso.n} ${caso.metodo} ${caso.path.split("?")[0]} → ${caso.fn}`);
    }

    // ── 2. query vazia fica undefined (não vira 0) ──
    console.log("\n▸ 2. query vazia não vira 0");
    {
      await pedir(base, { metodo: "GET", path: "/contas/48/ofertas?type=&offset=&limit=&startTime=&endTime=" });
      const { args } = falso.chamadas[falso.chamadas.length - 1];
      assert.deepStrictEqual(args[1], {
        type: undefined, offset: undefined, limit: undefined, startTime: undefined, endTime: undefined,
      }, "listarOfertas: campos vazios viram undefined");
      assert.ok(!Object.is(args[1].limit, 0), "limit vazio não vira 0");
      console.log("  ✓ listarOfertas?limit= → limit undefined (default do service)");

      await pedir(base, { metodo: "GET", path: "/contas/48/ofertas/777/itens?offset=&limit=" });
      assert.deepStrictEqual(falso.chamadas[falso.chamadas.length - 1].args[2], {
        offset: undefined, limit: undefined,
      }, "listarItensOferta: campos vazios viram undefined");
      console.log("  ✓ listarItensOferta?offset=&limit= → offset/limit undefined");
    }

    // ── 3. rotas 10/11 exigem confirmar === true (booleano estrito) ──
    console.log("\n▸ 3. exclusões exigem confirmar:true booleano");
    for (const n of [10, 11]) {
      const caso = casoPorNumero(n);
      const semConfirmar = { ...caso.body };
      delete semConfirmar.confirmar;
      for (const body of [semConfirmar, { ...semConfirmar, confirmar: "true" }, { ...semConfirmar, confirmar: 1 }]) {
        const antes = falso.chamadas.length;
        const r = await pedir(base, { ...caso, body });
        assert.strictEqual(r.status, 400, `rota ${n}: 400 sem confirmar booleano`);
        assert.deepStrictEqual(r.body, {
          ok: false,
          code: "CONFIRMACAO_OBRIGATORIA",
          erro: "Confirme a exclusão (confirmar: true).",
        }, `rota ${n}: corpo de CONFIRMACAO_OBRIGATORIA`);
        assert.strictEqual(falso.chamadas.length, antes, `rota ${n}: service NÃO chamado`);
      }
      console.log(`  ✓ rota ${n}: sem confirmar / "true" / 1 → 400, service intocado`);
    }

    // ── 4. ShopeeFlashSaleError → status/code/campos do detalhe + dica ──
    console.log("\n▸ 4. ShopeeFlashSaleError vira resposta do contrato");
    {
      falso.estado.proximoErro = erroFlashSale({
        causa: "SHOPEE_API_RECUSOU",
        shopeeError: "error_param",
        shopeeMessage: "Operação recusada pela Shopee.",
        shopeeRequestId: "rq-err",
        gatewayCode: "PATH_NOT_ALLOWED",
        diagnostico: "PATH_FORA_DA_ALLOWLIST",
        faltando: ["SHOPEE_X"],
      });
      const r = await pedir(base, casoPorNumero(10));
      assert.strictEqual(r.status, 422, "HTTP do err.status");
      assert.deepStrictEqual(r.body, {
        ok: false,
        code: "SHOPEE_RECUSOU",
        erro: "A Shopee recusou a operação.",
        causa: "SHOPEE_API_RECUSOU",
        shopeeError: "error_param",
        shopeeMensagem: "Operação recusada pela Shopee.",
        shopeeRequestId: "rq-err",
        gatewayCode: "PATH_NOT_ALLOWED",
        faltando: ["SHOPEE_X"],
        dica: DIAGNOSTICOS_TESTE.PATH_FORA_DA_ALLOWLIST,
      }, "corpo completo do erro de negócio");
      assert.ok(!("detalhe" in r.body) && !("shopeeMessage" in r.body), "sem detalhe cru nem chave shopeeMessage");
      console.log("  ✓ 422 com code/erro/causa/shopee*/gatewayCode/faltando/dica (mapa injetado)");

      falso.estado.proximoErro = erroFlashSale({ causa: "SHOPEE_API_TIMEOUT" });
      const semDiagnostico = await pedir(base, casoPorNumero(2));
      assert.strictEqual(semDiagnostico.status, 422);
      assert.deepStrictEqual(semDiagnostico.body, {
        ok: false,
        code: "SHOPEE_RECUSOU",
        erro: "A Shopee recusou a operação.",
        causa: "SHOPEE_API_TIMEOUT",
      }, "só os campos presentes no detalhe");
      assert.ok(!("dica" in semDiagnostico.body), "sem diagnóstico ⇒ sem dica");
      console.log("  ✓ detalhe parcial: opcionais ausentes não aparecem");
    }

    // ── 5. ShopeeGrantError preservado; erro genérico não vaza nada ──
    console.log("\n▸ 5. ShopeeGrantError e erro genérico");
    {
      const grant = new Error("O grant Shopee desta Conta não está ativo. Autorize a loja de novo.");
      grant.name = "ShopeeGrantError";
      grant.code = "GRANT_INATIVO";
      grant.status = 409;
      falso.estado.proximoErro = grant;
      const r = await pedir(base, casoPorNumero(2));
      assert.strictEqual(r.status, 409, "status do ShopeeGrantError");
      assert.deepStrictEqual(r.body, {
        ok: false,
        code: "GRANT_INATIVO",
        erro: grant.message,
      }, "corpo do ShopeeGrantError");
      console.log("  ✓ ShopeeGrantError: HTTP/status/code/erro preservados");

      const tokenFalso = "TOKEN-FALSO-NAO-VAZAR-999";
      const generico = new Error("detalhe interno sensível que não pode sair");
      generico.accessToken = tokenFalso;
      falso.estado.proximoErro = generico;
      limparLog();
      const r2 = await pedir(base, casoPorNumero(5));
      assert.strictEqual(r2.status, 500);
      assert.deepStrictEqual(r2.body, { ok: false, erro: "Erro interno." }, "500 sem mensagem original");
      const texto = JSON.stringify(r2.body);
      assert.ok(!texto.includes("sensível") && !texto.includes(tokenFalso), "resposta não vaza erro/token");
      assert.ok(!/stack/i.test(texto), "resposta não traz stack");
      const linhaErro = linhasLog[linhasLog.length - 1] || "";
      assert.ok(linhaErro.includes("resultado=erro code=ERRO_INTERNO"), "log só com o código");
      assert.ok(!linhaErro.includes("sensível") && !linhaErro.includes(tokenFalso), "log não vaza mensagem/token");
      console.log("  ✓ erro genérico: 500 { ok:false, erro:'Erro interno.' } sem stack/token");
    }

    // ── 6. log: escrita ok loga 1 linha, leitura ok não loga, erro loga ──
    console.log("\n▸ 6. log de operações");
    {
      limparLog();
      const corpoSujo = {
        timeslotId: 555,
        items: [{ item_input_promo_price: 19.9, item_stock: 5 }],
        token: "TOKEN-FALSO-LOG-123",
      };
      const escrita = await pedir(base, { ...casoPorNumero(6), body: corpoSujo });
      assert.strictEqual(escrita.status, 200);
      assert.strictEqual(linhasLog.length, 1, "escrita com sucesso loga exatamente 1 linha");
      assert.strictEqual(
        linhasLog[0],
        `${PREFIXO} op=criar_oferta conta=48 shop=900 flash_sale=- user=7 resultado=ok request_id=rq-1`,
        "formato da linha de sucesso"
      );
      assert.ok(!linhasLog[0].includes("19.9")
        && !linhasLog[0].includes("TOKEN-FALSO-LOG-123")
        && !linhasLog[0].includes("item_input_promo_price"), "log não traz preço/itens/token do body");
      console.log("  ✓ escrita ok: 1 linha no formato do contrato, sem body");

      limparLog();
      await pedir(base, casoPorNumero(1));
      assert.strictEqual(linhasLog.length, 0, "leitura com sucesso não loga");
      console.log("  ✓ leitura ok: nenhuma linha");

      limparLog();
      falso.estado.proximoErro = erroFlashSale({
        causa: "SHOPEE_API_RECUSOU",
        shopeeError: "error_param",
        shopeeRequestId: "rq-err",
      });
      const erroEscrita = await pedir(base, {
        ...casoPorNumero(10),
        body: { confirmar: true, token: "TOKEN-FALSO-LOG-123", items: [{ item_input_promo_price: 19.9 }] },
      });
      assert.strictEqual(erroEscrita.status, 422);
      assert.strictEqual(linhasLog.length, 1, "erro loga 1 linha");
      assert.strictEqual(
        linhasLog[0],
        `${PREFIXO} op=excluir_oferta conta=48 shop=? flash_sale=777 user=7 resultado=erro`
        + " code=SHOPEE_RECUSOU causa=SHOPEE_API_RECUSOU shopee_error=error_param request_id=rq-err",
        "formato da linha de erro"
      );
      assert.ok(!linhasLog[0].includes("19.9") && !linhasLog[0].includes("TOKEN-FALSO-LOG-123"), "log de erro sem body/token");
      console.log("  ✓ erro: code/causa/shopee_error/request_id, sem body/token");

      limparLog();
      falso.estado.proximoErro = erroFlashSale({ causa: "SHOPEE_API_TIMEOUT" });
      await pedir(base, casoPorNumero(3));
      assert.strictEqual(linhasLog.length, 1, "erro em leitura também loga");
      assert.ok(linhasLog[0].includes("op=listar_itens ") && linhasLog[0].includes("resultado=erro"),
        "leitura com erro loga com op=");
      console.log("  ✓ leitura com erro: loga com op= e resultado=erro");
    }

    // ── 7. auth bloqueia tudo; router padrão tem authMiddleware+requireAutomacoesAccess ──
    console.log("\n▸ 7. autenticação, papéis e middlewares do router padrão");
    {
      const falsoBloqueado = criarServiceFalso();
      const loggerBloqueado = criarLogger();
      const bloqueio = (_req, res) => res.status(401).json({ ok: false, erro: "Sessão inválida (teste)." });
      const ctrlBloqueado = createShopeeFlashSaleController({
        service: falsoBloqueado.service,
        logger: loggerBloqueado.logger,
        diagnosticos: DIAGNOSTICOS_TESTE,
      });
      const routerBloqueado = createShopeeFlashSaleRouter({ controller: ctrlBloqueado, auth: [bloqueio] });
      const { srv: srvBloq, base: baseBloq } = await subirApp(routerBloqueado);
      try {
        for (const caso of CASOS) {
          const r = await pedir(baseBloq, caso);
          assert.strictEqual(r.status, 401, `rota ${caso.n}: 401 sem auth`);
        }
        assert.strictEqual(falsoBloqueado.chamadas.length, 0, "auth bloqueada não chama o service");
      } finally {
        await fechar(srvBloq);
      }
      console.log("  ✓ fakeAuth 401 bloqueia as 12 rotas sem chamar o service");

      const routerPadrao = require("../routes/shopeeFlashSaleRoutes");
      const modulosAB = Object.keys(require.cache)
        .filter((chave) => /shopeeFlashSaleService\.js$|shopeeBusinessClient\.js$/.test(chave));
      assert.deepStrictEqual(modulosAB, [], "router carrega sem exigir os módulos dos agentes A/B");
      const camadas = routerPadrao.stack.filter((l) => l.route);
      assert.strictEqual(camadas.length, 12, "router padrão tem exatamente 12 rotas");
      const rotasEsperadas = [
        ["get", "/contas/:contaId/autorizacao"],
        ["get", "/contas/:contaId/ofertas"],
        ["get", "/contas/:contaId/ofertas/:flashSaleId"],
        ["get", "/contas/:contaId/ofertas/:flashSaleId/itens"],
        ["get", "/contas/:contaId/horarios"],
        ["get", "/contas/:contaId/criterios"],
        ["post", "/contas/:contaId/ofertas"],
        ["post", "/contas/:contaId/ofertas/:flashSaleId/itens"],
        ["post", "/contas/:contaId/ofertas/:flashSaleId/status"],
        ["post", "/contas/:contaId/ofertas/:flashSaleId/itens/atualizar"],
        ["post", "/contas/:contaId/ofertas/:flashSaleId/excluir"],
        ["post", "/contas/:contaId/ofertas/:flashSaleId/itens/excluir"],
      ];
      const chaves = camadas.map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`).sort();
      assert.deepStrictEqual(chaves, rotasEsperadas.map(([m, p]) => `${m} ${p}`).sort(),
        "métodos/paths exatamente conforme a tabela");
      for (const [metodo, caminho] of rotasEsperadas) {
        const camada = camadas.find((l) => l.route.path === caminho && l.route.methods[metodo]);
        assert.ok(camada, `rota ${metodo} ${caminho} registrada`);
        const handles = camada.route.stack.map((s) => s.handle);
        assert.strictEqual(handles.length, 3, `${metodo} ${caminho}: 2 middlewares + handler`);
        assert.strictEqual(handles[0], authMiddleware, `${metodo} ${caminho}: authMiddleware primeiro`);
        assert.strictEqual(handles[1], requireAutomacoesAccess, `${metodo} ${caminho}: requireAutomacoesAccess depois`);
        assert.strictEqual(typeof handles[2], "function", `${metodo} ${caminho}: handler final`);
      }
      assert.strictEqual(typeof routerPadrao.createShopeeFlashSaleRouter, "function", "export da fábrica");
      console.log("  ✓ router padrão: 12 rotas, todas com authMiddleware + requireAutomacoesAccess");
    }

    // ── 7b. papéis: admin/user/membro passam; seller/shopee_reviewer/sem role → 403 ──
    console.log("\n▸ 7b. papéis permitidos e bloqueados");
    {
      const falsoPapeis = criarServiceFalso();
      const ctrlPapeis = createShopeeFlashSaleController({
        service: falsoPapeis.service,
        logger: criarLogger().logger,
        diagnosticos: DIAGNOSTICOS_TESTE,
      });
      const autenticarPorHeader = (req, _res, next) => {
        const role = req.headers["x-role"];
        req.user = { id: 7, role: role === undefined ? undefined : role };
        next();
      };
      const routerPapeis = createShopeeFlashSaleRouter({
        controller: ctrlPapeis,
        auth: [autenticarPorHeader, requireAutomacoesAccess],
      });
      const { srv: srvPapeis, base: basePapeis } = await subirApp(routerPapeis);
      try {
        for (const role of ["admin", "user", "membro"]) {
          const antes = falsoPapeis.chamadas.length;
          const r = await fetch(basePapeis + PREFIXO_ROTAS + "/contas/48/autorizacao", {
            headers: { "x-role": role },
          });
          assert.strictEqual(r.status, 200, `${role} deveria passar`);
          const corpo = await r.json();
          assert.strictEqual(corpo.ok, true);
          assert.strictEqual(corpo.autorizada, true);
          assert.strictEqual(falsoPapeis.chamadas.length, antes + 1, `${role}: service chamado`);
        }
        for (const role of ["seller", "shopee_reviewer", ""]) {
          for (const caso of [CASOS[0], casoPorNumero(1), casoPorNumero(10)]) {
            const antes = falsoPapeis.chamadas.length;
            const headers = { "x-role": role };
            const opcoes = { method: caso.metodo, headers };
            if (caso.metodo === "POST") {
              headers["Content-Type"] = "application/json";
              opcoes.body = JSON.stringify(caso.body || {});
            }
            const r = await fetch(basePapeis + PREFIXO_ROTAS + caso.path, opcoes);
            assert.strictEqual(r.status, 403, `${role || "(sem role)"} bloqueado em ${caso.metodo} ${caso.path}`);
            assert.deepStrictEqual(await r.json(), { ok: false, erro: "Acesso restrito às automações." });
            assert.strictEqual(falsoPapeis.chamadas.length, antes, `${role || "(sem role)"}: service não chamado`);
          }
        }
        console.log("  ✓ user e membro passam; seller/shopee_reviewer/sem role → 403 sem chamar o service");
      } finally {
        await fechar(srvPapeis);
      }
    }

    // ── 8. index.js contém só a montagem esperada (texto, sem require) ──
    console.log("\n▸ 8. montagem em server/index.js");
    {
      const fonte = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
      const linhaRequire = 'const shopeeFlashSaleRoutes = require("./routes/shopeeFlashSaleRoutes");';
      const linhaUse = 'app.use("/shopee/live/flash-sale", shopeeFlashSaleRoutes);';
      assert.strictEqual(fonte.split(linhaRequire).length - 1, 1, "require presente 1x");
      assert.strictEqual(fonte.split(linhaUse).length - 1, 1, "app.use presente 1x");
      assert.ok(fonte.indexOf(linhaRequire) > fonte.indexOf('const shopeeRoutes = require("./routes/shopeeRoutes");'),
        "require logo depois do require de shopeeRoutes");
      assert.ok(fonte.indexOf(linhaUse) > fonte.indexOf('app.use("/shopee", shopeeRoutes);'),
        "app.use logo depois do app.use /shopee");
      console.log("  ✓ index.js: require ao lado de shopeeRoutes e app.use após /shopee");
    }

    console.log("\n✓ shopeeFlashSaleRoutes: todos os testes passaram");
  } finally {
    await fechar(srv);
  }
})().catch((err) => {
  console.error("\nFALHOU:", (err && err.stack) || err);
  process.exit(1);
});
