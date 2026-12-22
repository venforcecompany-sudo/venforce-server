// Contrato HTTP da recorrência diária Shopee. App express efêmero em
// 127.0.0.1, service falso em memória, sem banco/rede/segredo.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const { createShopeeFlashSaleRecorrenciaController } = require("../controllers/shopeeFlashSaleRecorrenciaController");
const { createShopeeFlashSaleRecorrenciaRouter } = require("../routes/shopeeFlashSaleRecorrenciaRoutes");
const { authMiddleware } = require("../middlewares/authMiddleware");
const { requireAutomacoesAccess } = require("../middlewares/accessMiddleware");

const PREFIXO = "/shopee/live/flash-sale";
const CONTA = 48;

function criarServiceFalso() {
  const chamadas = [];
  const estado = { erro: null, resultado: null };
  const metodos = ["obterConfig", "salvarConfig", "pausar", "previa", "historico"];
  const service = {};
  for (const metodo of metodos) {
    service[metodo] = async (...args) => {
      chamadas.push({ metodo, args });
      if (estado.erro) {
        const erro = estado.erro;
        estado.erro = null;
        throw erro;
      }
      if (estado.resultado) return estado.resultado;
      return { ok: true, funcao: metodo, clienteContaId: CONTA };
    };
  }
  return { service, chamadas, estado };
}

function criarLogger() {
  const linhas = [];
  const registrar = (...args) => linhas.push(args.join(" "));
  return { logger: { log: registrar, error: registrar, warn: registrar }, linhas };
}

function erroRecorrencia(code = "SEM_CONFIGURACAO", status = 409) {
  const e = new Error("erro de recorrência");
  e.name = "ShopeeFlashSaleRecorrenciaError";
  e.code = code;
  e.status = status;
  e.detalhe = { causa: "TESTE" };
  return e;
}

function erroFlash() {
  const e = new Error("A Shopee recusou a operação.");
  e.name = "ShopeeFlashSaleError";
  e.code = "SHOPEE_RECUSOU";
  e.status = 422;
  e.detalhe = { shopeeError: "error_param", diagnostico: "ASSINATURA_RECUSADA" };
  return e;
}

async function subirApp(router) {
  const app = express();
  app.use(express.json());
  app.use(PREFIXO, router);
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}

function fechar(srv) {
  return new Promise((resolve) => srv.close(resolve));
}

async function pedir(base, metodo, path, body) {
  const opcoes = { method: metodo };
  if (body !== undefined) {
    opcoes.headers = { "Content-Type": "application/json" };
    opcoes.body = JSON.stringify(body);
  }
  const r = await fetch(base + PREFIXO + path, opcoes);
  return { status: r.status, body: await r.json() };
}

test("rotas de recorrência: métodos, paths, args e resposta 200", async () => {
  const falso = criarServiceFalso();
  const { logger, linhas } = criarLogger();
  const autenticar = (req, _res, next) => { req.user = { id: 7, role: "admin" }; next(); };
  const controller = createShopeeFlashSaleRecorrenciaController({ service: falso.service, logger });
  const router = createShopeeFlashSaleRecorrenciaRouter({ controller, auth: [autenticar] });
  const { srv, base } = await subirApp(router);
  try {
    let r = await pedir(base, "GET", `/contas/${CONTA}/recorrencia`);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.deepEqual(falso.chamadas.at(-1), { metodo: "obterConfig", args: [CONTA] });

    r = await pedir(base, "PUT", `/contas/${CONTA}/recorrencia`, {
      baseFlashSaleId: "802063533822541",
      regra: { modo: "pct", valor: 50 },
      excecoes: { 101: { modo: "excluir" } },
      ativa: true,
    });
    assert.equal(r.status, 200);
    assert.deepEqual(falso.chamadas.at(-1).args, [CONTA, {
      baseFlashSaleId: "802063533822541",
      regra: { modo: "pct", valor: 50 },
      excecoes: { 101: { modo: "excluir" } },
      ativa: true,
    }, { userId: 7 }]);

    r = await pedir(base, "POST", `/contas/${CONTA}/recorrencia/pausa`, { pausada: true });
    assert.equal(r.status, 200);
    assert.deepEqual(falso.chamadas.at(-1), { metodo: "pausar", args: [CONTA, { pausada: true }, { userId: 7 }] });

    r = await pedir(base, "POST", `/contas/${CONTA}/recorrencia/previa`, {
      baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, dias: 7,
    });
    assert.equal(r.status, 200);
    assert.deepEqual(falso.chamadas.at(-1).args, [CONTA, {
      baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, dias: 7,
    }]);

    r = await pedir(base, "GET", `/contas/${CONTA}/recorrencia/historico?offset=5&limit=10`);
    assert.equal(r.status, 200);
    assert.deepEqual(falso.chamadas.at(-1), { metodo: "historico", args: [CONTA, { offset: 5, limit: 10 }] });

    assert.equal(linhas.length, 2); // só as duas escritas (PUT e pausa)
    assert.ok(linhas.every((l) => l.startsWith("[Shopee Recorrencia]")));
    assert.ok(!linhas.join(" ").includes("ACCESS-TOKEN"));
  } finally {
    await fechar(srv);
  }
});

test("rotas de recorrência: erros de domínio, Shopee, grant e inesperado", async () => {
  const falso = criarServiceFalso();
  const { logger, linhas } = criarLogger();
  const autenticar = (req, _res, next) => { req.user = { id: 7, role: "admin" }; next(); };
  const controller = createShopeeFlashSaleRecorrenciaController({
    service: falso.service,
    logger,
    diagnosticos: { ASSINATURA_RECUSADA: "Assinatura recusada (teste)." },
  });
  const router = createShopeeFlashSaleRecorrenciaRouter({ controller, auth: [autenticar] });
  const { srv, base } = await subirApp(router);
  try {
    falso.estado.erro = erroRecorrencia("SEM_CONFIGURACAO", 409);
    let r = await pedir(base, "POST", `/contas/${CONTA}/recorrencia/pausa`, { pausada: true });
    assert.equal(r.status, 409);
    assert.deepEqual(r.body, { ok: false, code: "SEM_CONFIGURACAO", erro: "erro de recorrência", causa: "TESTE" });

    falso.estado.erro = erroFlash();
    r = await pedir(base, "PUT", `/contas/${CONTA}/recorrencia`, { baseFlashSaleId: 1, regra: { modo: "pct", valor: 50 } });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, "SHOPEE_RECUSOU");
    assert.equal(r.body.shopeeError, "error_param");
    assert.equal(r.body.dica, "Assinatura recusada (teste).");

    const grant = new Error("grant inativo");
    grant.name = "ShopeeGrantError";
    grant.code = "GRANT_INATIVO";
    grant.status = 409;
    falso.estado.erro = grant;
    r = await pedir(base, "GET", `/contas/${CONTA}/recorrencia`);
    assert.equal(r.status, 409);
    assert.deepEqual(r.body, { ok: false, code: "GRANT_INATIVO", erro: "grant inativo" });

    falso.estado.erro = new Error("stack secreto access_token=abc");
    r = await pedir(base, "GET", `/contas/${CONTA}/recorrencia`);
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { ok: false, erro: "Erro interno." });
    assert.ok(!linhas.join(" ").includes("access_token"));
  } finally {
    await fechar(srv);
  }
});

test("rotas de recorrência: admin, user e membro passam; seller/shopee_reviewer/sem role → 403", async () => {
  const falso = criarServiceFalso();
  const autenticarPorHeader = (req, _res, next) => {
    const role = req.headers["x-role"];
    req.user = { id: 9, role: role === undefined ? undefined : role };
    next();
  };
  const controller = createShopeeFlashSaleRecorrenciaController({ service: falso.service });
  const router = createShopeeFlashSaleRecorrenciaRouter({
    controller,
    auth: [autenticarPorHeader, requireAutomacoesAccess],
  });
  const { srv, base } = await subirApp(router);
  const rotas = [
    { metodo: "GET", path: `/contas/${CONTA}/recorrencia`, body: undefined },
    { metodo: "PUT", path: `/contas/${CONTA}/recorrencia`, body: { baseFlashSaleId: 1, regra: { modo: "pct", valor: 50 } } },
    { metodo: "POST", path: `/contas/${CONTA}/recorrencia/pausa`, body: { pausada: true } },
    { metodo: "POST", path: `/contas/${CONTA}/recorrencia/previa`, body: { baseFlashSaleId: 1, regra: { modo: "pct", valor: 50 } } },
    { metodo: "GET", path: `/contas/${CONTA}/recorrencia/historico`, body: undefined },
  ];
  try {
    for (const role of ["admin", "user", "membro"]) {
      for (const rota of rotas) {
        const antes = falso.chamadas.length;
        const opcoes = { method: rota.metodo, headers: { "x-role": role } };
        if (rota.body !== undefined) {
          opcoes.headers["Content-Type"] = "application/json";
          opcoes.body = JSON.stringify(rota.body);
        }
        const r = await fetch(base + PREFIXO + rota.path, opcoes);
        assert.equal(r.status, 200, `${role} deveria passar em ${rota.metodo} ${rota.path}`);
        assert.equal(falso.chamadas.length, antes + 1, `${role}: service chamado em ${rota.metodo} ${rota.path}`);
      }
    }
    for (const role of ["seller", "shopee_reviewer", ""]) {
      for (const rota of rotas) {
        const antes = falso.chamadas.length;
        const opcoes = { method: rota.metodo, headers: { "x-role": role } };
        if (rota.body !== undefined) {
          opcoes.headers["Content-Type"] = "application/json";
          opcoes.body = JSON.stringify(rota.body);
        }
        const r = await fetch(base + PREFIXO + rota.path, opcoes);
        assert.equal(r.status, 403, `${role || "(sem role)"} bloqueado em ${rota.metodo} ${rota.path}`);
        assert.deepEqual(await r.json(), { ok: false, erro: "Acesso restrito às automações." });
        assert.equal(falso.chamadas.length, antes, `${role || "(sem role)"}: service não chamado`);
      }
    }
  } finally {
    await fechar(srv);
  }

  const routerPadrao = require("../routes/shopeeFlashSaleRecorrenciaRoutes");
  const camadas = routerPadrao.stack.filter((l) => l.route);
  assert.equal(camadas.length, 5, "router padrão tem 5 rotas de recorrência");
  for (const camada of camadas) {
    const handles = camada.route.stack.map((s) => s.handle);
    assert.equal(handles.length, 3, `${camada.route.path}: 2 middlewares + handler`);
    assert.equal(handles[0], authMiddleware, `${camada.route.path}: authMiddleware primeiro`);
    assert.equal(handles[1], requireAutomacoesAccess, `${camada.route.path}: requireAutomacoesAccess depois`);
    assert.equal(typeof handles[2], "function", `${camada.route.path}: handler final`);
  }
});
