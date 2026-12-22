// Central de Integrações por HTTP, com autenticação e SQL reais, em PostgreSQL local:
//   CENTRAL_INTEGRACOES_TEST_DATABASE_URL=postgres://vf@127.0.0.1:PORTA/vf_central_integracoes_test_1 \
//   node tests/centralIntegracoes.postgres.cjs
const url = process.env.CENTRAL_INTEGRACOES_TEST_DATABASE_URL;
if (!url) { console.error("Defina CENTRAL_INTEGRACOES_TEST_DATABASE_URL"); process.exit(2); }
const { criarBanco, semear, montarServicos, urlLocal, PESSOAS, ENV } = require("./apoio/centralIntegracoesLocal.cjs");
urlLocal(url);
process.env.NODE_ENV = "test";
process.env.TZ = "UTC";
const assert = require("assert");
const express = require("express");
const jwt = require("jsonwebtoken");

const HELENA = 11, BIANCA = 13; // Squad Litoral e Squad Serra
const MARISOL = 1201, MARISOL2 = 1202, TAPERA = 1203, TAPERA_ATACADO = 1205;
const testes = [];
const t = (n, f) => testes.push([n, f]);

(async () => {
  const pool = await criarBanco(url); // também vira o pool que o authMiddleware real usa
  const { getJwtSecret } = require("../config/jwtSecret");
  const { createRouter } = require("../routes/centralIntegracoesRoutes");
  let ligada = true, consultas = 0;
  const contador = { query: (...a) => { consultas++; return pool.query(...a); }, connect: () => pool.connect() };
  let local = montarServicos(contador, { env: ENV });
  const app = express();
  app.use(express.json());
  app.use("/integracoes", (req, res, next) => createRouter({ servico: local.servico, habilitada: () => ligada, logger: { error() {} } })(req, res, next));
  const srv = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}/integracoes`;
  const token = (id) => jwt.sign({ id }, getJwtSecret(), { expiresIn: "1h" });
  const http = async (id, metodo, caminho, body) => {
    const r = await fetch(base + caminho, { method: metodo, headers: { ...(id ? { Authorization: `Bearer ${token(id)}` } : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const texto = await r.text();
    return { status: r.status, body: JSON.parse(texto), texto, cache: r.headers.get("cache-control") };
  };
  const get = (id, c) => http(id, "GET", c);
  const post = (id, c, b = {}) => http(id, "POST", c, b);
  const item = async (id, conta) => (await get(id, `/contas/${conta}`)).body.item;
  const logs = async (acao) => (await pool.query("SELECT user_id, detalhes, status FROM activity_logs WHERE acao=$1 ORDER BY id", [acao])).rows;
  const contagem = async () => (await pool.query("SELECT (SELECT count(*) FROM shopee_autorizacao_jornadas)::int j, (SELECT count(*) FROM shopee_grants)::int g, (SELECT count(*) FROM activity_logs)::int l")).rows[0];

  t("sem sessão: 401; flag desligada: 404 em tudo, menos /config, e nada é gravado", async () => {
    assert.strictEqual((await get(null, "/contas")).status, 401);
    ligada = false;
    const antes = await contagem();
    for (const c of ["/contas", `/contas/${MARISOL}`, `/contas/${MARISOL}/historico`, "/pendencias", "/resumo", "/historico"]) assert.strictEqual((await get(1, c)).status, 404, c);
    for (const c of ["autorizacao", "autorizacao/revogar", "solicitacao", "identidade/confirmar", "loja/validar", "apps/erp/renovar"]) assert.strictEqual((await post(1, `/contas/${MARISOL}/${c}`)).status, 404, c);
    assert.deepStrictEqual((await get(1, "/config")).body, { ok: true, habilitada: false, perfil: null });
    assert.strictEqual((await post(HELENA, `/contas/${MARISOL}/autorizacao`, { confirmarSubstituicao: true })).status, 404, "gestor também não gera com a flag desligada");
    assert.deepStrictEqual(await contagem(), antes);
  });
  t("a flag só liga com \"true\" explícito", () => {
    const { centralIntegracoesHabilitada: h } = require("../config/centralIntegracoes");
    assert.deepStrictEqual([undefined, "", "1", "false", "sim", "true", " TRUE "].map((v) => h({ CENTRAL_INTEGRACOES_ENABLED: v })), [false, false, false, false, false, true, true]);
  });
  t("/config: perfil por papel; seller não tem acesso", async () => {
    assert.strictEqual((await get(1, "/config")).body.perfil, "admin");
    assert.strictEqual((await get(HELENA, "/config")).body.perfil, "gestor");
    assert.strictEqual((await get(PESSOAS.seller, "/config")).body.habilitada, false);
    assert.strictEqual((await get(PESSOAS.inativo, "/config")).status, 403);
  });
  t("admin vê todas as contas ativas; gestor só a carteira; sem carteira vê vazio; seller é negado", async () => {
    const adm = (await get(1, "/contas?limite=500")).body;
    const total = (await pool.query("SELECT count(*)::int n FROM cliente_contas WHERE ativo")).rows[0].n;
    assert.strictEqual(adm.itens.length, total); assert.strictEqual(adm.resumo.total, total);
    const g = (await get(HELENA, "/contas?limite=500")).body;
    assert.ok(g.itens.length > 0 && g.itens.length < total);
    assert.ok(g.itens.every((i) => i.conta.squad.id === 1));
    assert.deepStrictEqual(g.opcoes.squads.map((s) => s.id), [1]);
    assert.ok(g.clientes.every((c) => !["Taperá Atacado", "Botica Serra Clara"].includes(c.nome)));
    const v = (await get(PESSOAS.semCarteira, "/contas")).body;
    assert.deepStrictEqual([v.itens.length, v.resumo.total, v.vinculo, v.clientes.length], [0, 0, "nenhum", 0]);
    for (const c of ["/contas", "/resumo", "/pendencias", "/historico", `/contas/${MARISOL}`]) assert.strictEqual((await get(PESSOAS.seller, c)).status, 403, c);
  });
  t("conta de outro squad: mesmo 404 de conta inexistente em detalhe, histórico e ações", async () => {
    const inexistente = await get(BIANCA, "/contas/999999");
    for (const r of [await get(BIANCA, `/contas/${MARISOL}`), await get(BIANCA, `/contas/${MARISOL}/historico`), await post(BIANCA, `/contas/${MARISOL}/solicitacao`), await post(BIANCA, `/contas/${MARISOL}/loja/validar`, { shopId: "1" })]) {
      assert.strictEqual(r.status, 404); assert.deepStrictEqual(r.body, inexistente.body);
    }
    for (const ruim of ["abc", "-1", "0", "99999999999", "1;drop"]) assert.strictEqual((await get(1, `/contas/${encodeURIComponent(ruim)}`)).status, 404, ruim);
  });
  t("filtros do cliente não ampliam a carteira", async () => {
    for (const f of ["squad=2", "cliente=303", `busca=${encodeURIComponent("#1205")}`, "gestor=13"]) {
      const r = (await get(HELENA, `/contas?${f}`)).body;
      assert.deepStrictEqual([r.itens.length, r.resumo.total], [0, 0], f);
      assert.strictEqual((await get(HELENA, `/pendencias?${f}`)).body.pendencias.length, 0, f);
    }
  });
  t("indicadores, lista, pendências e histórico contam o mesmo recorte", async () => {
    for (const id of [1, HELENA, BIANCA]) {
      const l = (await get(id, "/contas?limite=500")).body;
      const r = (await get(id, "/resumo")).body.resumo;
      assert.deepStrictEqual(r, l.resumo);
      for (const s of ["operacional", "restricao", "desconectada", "aguardando", "conflito"]) {
        const f = (await get(id, `/contas?limite=500&situacao=${s}`)).body;
        assert.strictEqual(f.itens.length, r[s], s); assert.deepStrictEqual(f.resumo, l.resumo, "indicador não muda ao clicar nele");
      }
      const meus = new Set(l.itens.map((i) => i.conta.id));
      const h = (await get(id, "/historico")).body.eventos;
      assert.ok(h.length && h.every((e) => meus.has(e.conta.id)));
      const p = (await get(id, "/pendencias?limite=500")).body;
      assert.strictEqual(p.paginacao.total, l.itens.reduce((n, i) => n + i.pendencias.length, 0));
      assert.ok(p.pendencias.every((x) => meus.has(x.contaId)));
    }
  });
  t("paginação: páginas não repetem nem perdem conta; limite tem teto", async () => {
    const vistos = [];
    let p = 1, paginas;
    do { const r = (await get(1, `/contas?limite=7&pagina=${p}`)).body; vistos.push(...r.itens.map((i) => i.conta.id)); paginas = r.paginacao.paginas; } while (++p <= paginas);
    assert.strictEqual(new Set(vistos).size, vistos.length); assert.strictEqual(vistos.length, (await get(1, "/resumo")).body.resumo.total);
    assert.strictEqual((await get(1, "/contas?limite=999999")).body.paginacao.limite, 500);
  });
  t("número de consultas não cresce com o número de contas", async () => {
    consultas = 0; assert.strictEqual((await get(1, "/contas?limite=500")).body.itens.length > 40, true); const todas = consultas;
    consultas = 0; assert.strictEqual((await get(1, `/contas/${MARISOL}`)).status, 200);
    assert.strictEqual(consultas, todas); assert.ok(todas > 0 && todas <= 3, `${todas} consultas`);
  });
  t("nenhuma resposta traz token, hash, chave, link ou state; resposta sem cache", async () => {
    const segredos = (await pool.query("SELECT access_token_enc v FROM shopee_grants UNION SELECT refresh_token_enc FROM shopee_grants UNION SELECT token_hash FROM shopee_autorizacao_jornadas UNION SELECT state_hash FROM shopee_autorizacao_jornada_states UNION SELECT api_key FROM clientes")).rows.map((r) => r.v);
    for (const id of [1, HELENA]) for (const c of ["/contas?limite=500", "/pendencias?limite=500", "/historico", "/resumo", `/contas/${MARISOL}`, `/contas/${MARISOL}/historico`]) {
      const r = await get(id, c);
      assert.deepStrictEqual([r.status, r.cache], [200, "no-store"], c);
      for (const s of [...segredos, "AT-secreto", "RT-secreto", "chave-falsa", "segredo-falso", "exemplo.invalid", "#t="]) assert.ok(!r.texto.includes(s), `${c} vazou`);
      assert.ok(!/token_enc|token_hash|state_hash|"(access_token|refresh_token|password|api_key)"/i.test(r.texto), c);
    }
  });
  t("gestor não recebe diagnóstico interno nem a loja do outro cadastro", async () => {
    const a = await item(1, TAPERA), g = await item(HELENA, TAPERA);
    assert.strictEqual(a.analise.conflito.shopIdRecebido, "900107733"); assert.strictEqual(a.analise.conflito.contaConflitante, TAPERA_ATACADO);
    assert.strictEqual(g.analise.conflito.shopIdRecebido, null); assert.ok(!("contaConflitante" in g.analise.conflito));
    for (const c of [`/contas/${TAPERA}`, `/contas/${TAPERA}/historico`, "/contas?limite=500", "/pendencias?limite=500", "/historico"]) {
      const { status, texto: x } = await get(HELENA, c);
      assert.strictEqual(status, 200, c);
      assert.ok(!x.includes("900107733") && !x.includes(String(TAPERA_ATACADO)) && !x.includes("Taperá Atacado"), c);
    }
    const lista = (await get(HELENA, "/contas?limite=500")).body.itens;
    assert.ok(lista.flatMap((i) => i.analise.apps).every((x) => !x.grant || !("id" in x.grant)));
    assert.ok(!JSON.stringify(lista).includes("SHOPEE_UPSTREAM"));
  });
  t("situações do cenário: jornada parcial, conflito sem vínculo, expirado, primeiro refresh, sem grant, ML falhando", async () => {
    const m = await item(1, MARISOL);
    assert.deepStrictEqual([m.analise.situacao, m.analise.eixos.cobertura.conectados, m.analise.apps[0].estado], ["aguardando", 1, "aguardando_refresh"]);
    const c = await item(1, TAPERA);
    assert.deepStrictEqual([c.analise.situacao, c.analise.eixos.identidade.estado, c.conta.exigeLojaEsperada, c.pendencias[0].acao], ["conflito", "sem_vinculo", true, "revisar_vinculo"]);
    const por = async (nome, mk = "shopee") => (await get(1, `/contas?limite=500&marketplace=${mk}&busca=${encodeURIComponent(nome)}`)).body.itens[0];
    assert.strictEqual((await por("Focinho")).analise.apps[0].estado, "expirado");
    assert.strictEqual((await por("Girassol")).pendencias[0].codigo, "CONTA_SEM_AUTORIZACAO");
    const b = await por("Bigorna");
    assert.deepStrictEqual([b.analise.apps[0].motivo, b.pendencias[0].acao], ["LOJA_DESVINCULADA", "gerar_link"]);
    const v = await por("Panelas", "meli");
    assert.deepStrictEqual([v.analise.apps[0].estado, v.analise.apps[0].grant.falhasRefresh, v.pendencias[0].severidade], ["falha_renovacao", 4, "interrompe"]);
    const r = await por("Rota Nove");
    assert.strictEqual(r.analise.eixos.identidade.estado === "divergente", false, "recusa não desfaz o vínculo");
  });
  t("identidade: provas aceitas e quem fica sem prova", async () => {
    const todos = (await get(1, "/contas?limite=500")).body.itens;
    const metodo = (nome, mk) => todos.find((i) => i.conta.cliente.nome === nome && i.conta.marketplace === mk).conta.verificacao?.metodo ?? null;
    assert.strictEqual(metodo("Tecidos Jacarandá", "shopee"), "loja_esperada");
    assert.strictEqual(metodo("Livraria Entrelinhas", "meli"), "confirmacao_manual");
    // Duas provas independentes: vale a mais recente. Sem a loja esperada, resta a correção.
    assert.strictEqual(metodo("Taperá Atacado", "shopee"), "loja_esperada");
    await pool.query("UPDATE shopee_autorizacao_jornadas SET shop_id_esperado = NULL WHERE cliente_conta_id = $1", [TAPERA_ATACADO]);
    assert.strictEqual((await item(1, TAPERA_ATACADO)).conta.verificacao.metodo, "correcao_vinculo");
    assert.strictEqual(metodo("Papelaria Cata-vento", "shopee"), null);
    // Jornada que fixou a primeira loja recebida (o lojista só confirmou o nome) não é prova.
    await pool.query("UPDATE shopee_autorizacao_jornadas SET loja_confirmada_em = criado_em WHERE cliente_conta_id = (SELECT id FROM cliente_contas WHERE cliente_id=(SELECT id FROM clientes WHERE nome='Tecidos Jacarandá'))");
    assert.strictEqual((await get(1, "/contas?busca=jacaranda")).body.itens[0].conta.verificacao, null);
  });
  t("ações de admin negadas ao gestor, mesmo na própria carteira, sem efeito", async () => {
    const antes = await contagem();
    for (const c of ["autorizacao/revogar", "identidade/confirmar", "apps/erp/renovar"]) {
      const r = await post(HELENA, `/contas/${MARISOL}/${c}`, { shopIdEsperado: "900104033", confirmarSubstituicao: true, loja: "900104033", perfil: "admin", role: "admin" });
      assert.deepStrictEqual([r.status, r.body.code], [403, "ACESSO_NEGADO"], c);
    }
    assert.deepStrictEqual(await contagem(), antes);
  });
  t("gerar link: Shop ID obrigatório em conta sem vínculo, validado antes de criar a jornada", async () => {
    const nova = (await get(1, "/contas?busca=girassol")).body.itens[0].conta.id;
    const antes = (await contagem()).j;
    const cod = async (b) => { const r = await post(1, `/contas/${nova}/autorizacao`, b); return r.body.code; };
    assert.strictEqual(await cod({}), "LOJA_ESPERADA_OBRIGATORIA");
    assert.strictEqual(await cod({ shopIdEsperado: "12a" }), "SHOP_ID_INVALIDO");
    assert.strictEqual(await cod({ shopIdEsperado: "900107733" }), "SHOP_EM_OUTRA_CONTA");
    assert.strictEqual(await cod({ shopIdEsperado: "900555001", validadeHoras: 999 }), "VALIDADE_INVALIDA");
    assert.strictEqual(await cod({ shopIdEsperado: "900555001", apps: ["admin"] }), "APP_INVALIDO");
    assert.strictEqual((await contagem()).j, antes);
    const ok = await post(1, `/contas/${nova}/autorizacao`, { shopIdEsperado: "900555001", validadeHoras: 24 });
    assert.strictEqual(ok.status, 200); assert.match(ok.body.link, /^https:\/\/homologacao\.invalid\/shopee\/conectar#t=/);
    const [l] = await logs("integracoes.autorizacao.gerar").then((x) => x.slice(-1));
    assert.deepStrictEqual([l.user_id, l.status, l.detalhes.cliente_conta_id], [1, "sucesso", nova]);
    assert.ok(!JSON.stringify(l).includes(ok.body.link.split("#t=")[1]), "link não vai para a auditoria");
    // Seller conclui: identidade nasce verificada.
    for (let i = 0; i < 3; i++) assert.strictEqual((await local.sellerAutoriza(nova)).statusCode, 200);
    const f = await item(1, nova);
    assert.deepStrictEqual([f.analise.situacao, f.conta.lojaVinculada, f.conta.verificacao.metodo, f.analise.jornadaSituacao], ["operacional", "900555001", "loja_esperada", "concluida"]);
    assert.strictEqual((await post(1, `/contas/${nova}/autorizacao`, {})).body.code, "JA_INTEGRADA");
  });
  t("jornada ativa: exige confirmação para substituir; identidade vinculada não muda", async () => {
    const antes = (await contagem()).j;
    assert.strictEqual((await post(1, `/contas/${MARISOL}/autorizacao`, {})).body.code, "JORNADA_ATIVA");
    assert.strictEqual((await post(1, `/contas/${MARISOL}/autorizacao`, { shopIdEsperado: "900999999", confirmarSubstituicao: true })).body.code, "SHOPEE_ACCOUNT_MISMATCH");
    assert.strictEqual((await contagem()).j, antes);
    const r = await post(1, `/contas/${MARISOL}/autorizacao`, { confirmarSubstituicao: true });
    assert.strictEqual(r.body.substituiu, true);
    const h = (await get(1, `/contas/${MARISOL}/historico`)).body.eventos;
    assert.ok(h.some((e) => e.tipo === "link_revogado" && /substituído/.test(e.texto)));
    const rev = await post(1, `/contas/${MARISOL}/autorizacao/revogar`);
    assert.strictEqual(rev.body.revogadas, 1);
    assert.strictEqual((await item(1, MARISOL)).analise.jornadaSituacao, "revogada");
    assert.strictEqual((await logs("integracoes.autorizacao.revogar")).length, 1);
  });
  t("seller entra com outra loja: recusa registrada, vínculo intacto, próxima ação é revisar", async () => {
    await post(1, `/contas/${MARISOL}/autorizacao`, { confirmarSubstituicao: true });
    assert.strictEqual((await local.sellerAutoriza(MARISOL, "900777001")).statusCode, 409);
    const i = await item(1, MARISOL);
    assert.strictEqual(i.conta.lojaVinculada, "900104033"); assert.notStrictEqual(i.analise.eixos.identidade.estado, "divergente");
    const p = i.pendencias.find((x) => x.codigo === "TENTATIVA_OUTRA_LOJA");
    assert.deepStrictEqual([p.acao, p.severidade], ["revisar_vinculo", "risco"]);
  });
  t("estados para Clientes e Contas: uma leitura, mesmo recorte da lista e sem segredos", async () => {
    const lista = (await get(HELENA, "/contas?limite=500")).body.itens;
    const e = await get(HELENA, "/estados");
    assert.strictEqual(e.status, 200);
    assert.deepStrictEqual(e.body.contas.map((c) => c.id).sort(), lista.map((i) => i.conta.id).sort());
    const tapera = (await get(1, "/estados")).body.contas.find((c) => c.id === TAPERA);
    assert.deepStrictEqual([tapera.estado.code, tapera.prioridade], ["conflito_identidade", 2]);
    assert.ok(!/token_enc|refresh_token|access_token|state_hash|partner_key/i.test(JSON.stringify(e.body)));
    assert.strictEqual((await get(PESSOAS.seller, "/estados")).status, 403);
  });
  t("loja desligada na Shopee: o link unificado pede o ERP de novo e a autorização limpa a falha", async () => {
    const b = (await get(1, "/contas?busca=bigorna")).body.itens[0].conta.id;
    assert.strictEqual((await post(1, `/contas/${b}/apps/erp/renovar`)).body.code, "ACAO_INDISPONIVEL");
    const g = await post(1, `/contas/${b}/autorizacao`, { apps: ["erp"] });
    assert.strictEqual(g.status, 200, JSON.stringify(g.body));
    assert.deepStrictEqual(g.body.jornada.apps, ["erp"]);
    assert.strictEqual((await local.sellerAutoriza(b, null)).statusCode, 200);
    const erp = (await item(1, b)).analise.apps.find((a) => a.app === "erp");
    assert.ok(erp.conectado && erp.motivo !== "LOJA_DESVINCULADA", JSON.stringify(erp));
  });
  t("gestor solicita: fica registrado, admin vê, repetir é recusado e o link atende", async () => {
    const id = 1203; const semLoja = await post(HELENA, `/contas/${id}/solicitacao`, {});
    assert.strictEqual(semLoja.body.code, "LOJA_ESPERADA_OBRIGATORIA");
    assert.strictEqual((await post(HELENA, `/contas/${id}/solicitacao`, { shopIdEsperado: "900108510" })).status, 200);
    assert.strictEqual((await post(HELENA, `/contas/${id}/solicitacao`, { shopIdEsperado: "900108510" })).body.code, "SOLICITACAO_REPETIDA");
    const s = (await item(1, id)).conta.solicitacao;
    assert.deepStrictEqual([s.por, s.shopIdEsperado], ["Helena Prado", "900108510"]);
    await post(1, `/contas/${id}/autorizacao`, { shopIdEsperado: "900108510" });
    assert.strictEqual((await item(1, id)).conta.solicitacao, null);
    assert.strictEqual((await item(1, id)).conta.jornada.shopIdEsperado, "900108510");
  });
  t("confirmar identidade: só para a loja que a pessoa viu; vira prova com autor", async () => {
    const id = (await get(1, "/contas?busca=cata-vento")).body.itens[0].conta;
    assert.strictEqual((await post(1, `/contas/${id.id}/identidade/confirmar`, { loja: "1" })).body.code, "LOJA_MUDOU");
    assert.strictEqual((await post(1, `/contas/${id.id}/identidade/confirmar`, { loja: id.lojaVinculada })).status, 200);
    const v = (await item(1, id.id)).conta.verificacao;
    assert.deepStrictEqual([v.metodo, v.por], ["confirmacao_manual", "Administração local"]);
    await pool.query("UPDATE cliente_contas SET external_account_id='900000001' WHERE id=$1", [id.id]);
    assert.strictEqual((await item(1, id.id)).conta.verificacao, null, "prova não acompanha outra loja");
  });
  t("divergência confirmada bloqueia link e confirmação", async () => {
    await pool.query("UPDATE shopee_grants SET shop_id=900777009 WHERE cliente_conta_id=$1 AND app='erp'", [MARISOL2]);
    const i = await item(1, MARISOL2);
    assert.deepStrictEqual([i.analise.situacao, i.analise.eixos.identidade.estado], ["conflito", "divergente"]);
    assert.strictEqual((await post(1, `/contas/${MARISOL2}/autorizacao`, {})).body.code, "VINCULO_DIVERGENTE");
    assert.strictEqual((await post(1, `/contas/${MARISOL2}/identidade/confirmar`, { loja: i.conta.lojaVinculada })).body.code, "VINCULO_DIVERGENTE");
    const g = await get(HELENA, `/contas/${MARISOL2}`);
    assert.strictEqual(g.status, 200); assert.ok(!g.texto.includes("900777009"));
    assert.match(g.body.item.pendencias[0].evidencia, /autorizado em outra loja/);
  });
  t("renovação forçada usa o mecanismo atual e fica auditada; listar nunca chama o marketplace", async () => {
    local.chamadas.length = 0;
    await get(1, "/contas?limite=500"); await get(1, "/historico"); await get(1, `/contas/${MARISOL}`);
    assert.strictEqual(local.chamadas.length, 0);
    const id = (await get(1, "/contas?busca=cata-vento")).body.itens[0].conta.id;
    assert.strictEqual((await post(1, `/contas/${id}/apps/erp/renovar`)).status, 200);
    assert.deepStrictEqual(local.chamadas.map((c) => c[0]), ["refresh"]);
    assert.strictEqual((await logs("integracoes.acesso.renovar")).length, 1);
  });
  t("Mercado Livre: link fixo da conta, sem jornada nem app Shopee", async () => {
    const id = (await get(1, `/contas?marketplace=meli&busca=${encodeURIComponent("Clave de Sol")}`)).body.itens[0].conta.id;
    const r = await post(1, `/contas/${id}/autorizacao`, {});
    assert.strictEqual(r.body.caminho, `/ml/conectar-conta/${id}`); assert.strictEqual(r.body.jornada, null);
    assert.strictEqual((await post(1, `/contas/${id}/autorizacao/revogar`)).body.code, "ACAO_INDISPONIVEL");
    const ligada2 = (await get(1, "/contas?marketplace=meli&situacao=operacional")).body.itens[0].conta.id;
    assert.strictEqual((await post(1, `/contas/${ligada2}/autorizacao`, {})).body.code, "JA_INTEGRADA");
  });
  // ── Gestor da carteira gera link ─────────────────────────────────────
  const novaConta = async (id, marketplace) => {
    await pool.query("INSERT INTO cliente_contas (id,cliente_id,marketplace,nome,slug) SELECT $1, cliente_id, $2, $3, $4 FROM cliente_contas WHERE id=$5",
      [id, marketplace, `Conta nova ${id}`, `conta-nova-${id}`, MARISOL]);
    return id;
  };
  const gerar = (quem, conta, b = {}) => post(quem, `/contas/${conta}/autorizacao`, b);
  // Cada teste começa do cenário semeado: a divergência é montada aqui.
  const divergir = () => pool.query("UPDATE shopee_grants SET shop_id=900777009 WHERE cliente_conta_id=$1 AND app='erp'", [MARISOL2]);
  const ultimoLog = async () => (await logs("integracoes.autorizacao.gerar")).slice(-1)[0];
  t("permissões por conta: admin tudo; gestor e coordenação da carteira geram; membro comum só solicita", async () => {
    await divergir();
    const adm = (await get(1, "/contas?limite=500")).body.itens;
    assert.ok(adm.every((i) => i.conta.permissoes.gerarLink === true && i.conta.permissoes.suporte === false));
    const h = new Map((await get(HELENA, "/contas?limite=500")).body.itens.map((i) => [i.conta.id, i.conta.permissoes]));
    assert.deepStrictEqual(h.get(MARISOL), { gerarLink: true, suporte: false });
    assert.deepStrictEqual(h.get(MARISOL2), { gerarLink: false, suporte: true }, "conflito fica com a administração");
    assert.deepStrictEqual(h.get(TAPERA), { gerarLink: false, suporte: true });
    const m = (await get(PESSOAS.membro, "/contas?limite=500")).body.itens;
    assert.ok(m.length > 0 && m.every((i) => i.conta.permissoes.gerarLink === false && i.conta.permissoes.suporte === false));
    const coord = (await get(PESSOAS.coordenador, "/contas?limite=500")).body.itens;
    assert.ok(coord.length > 0 && coord.some((i) => i.conta.permissoes.gerarLink) && coord.every((i) => i.conta.squad.id === 3));
    const est = (await get(HELENA, "/estados")).body.contas.find((c) => c.id === MARISOL);
    assert.deepStrictEqual(est.permissoes, { gerarLink: true, suporte: false });
  });
  t("membro comum e conflito: recusa no servidor, registrada, sem jornada", async () => {
    await divergir();
    const antes = (await contagem()).j;
    const r = await gerar(PESSOAS.membro, MARISOL, { confirmarSubstituicao: true });
    assert.deepStrictEqual([r.status, r.body.code], [403, "GERAR_LINK_NEGADO"]);
    const l = await ultimoLog();
    assert.deepStrictEqual([l.user_id, l.status, l.detalhes.codigo, l.detalhes.perfil, l.detalhes.marketplace, l.detalhes.cliente_conta_id], [PESSOAS.membro, "negado", "GERAR_LINK_NEGADO", "gestor", "shopee", MARISOL]);
    assert.ok(Number.isInteger(l.detalhes.cliente_id));
    for (const c of [MARISOL2, TAPERA]) assert.strictEqual((await gerar(HELENA, c, { shopIdEsperado: "900108510", confirmarSubstituicao: true })).body.code, "CONFLITO_EXIGE_ADMIN", String(c));
    assert.strictEqual((await contagem()).j, antes);
    const ev = (await get(1, `/contas/${MARISOL2}/historico`)).body.eventos;
    assert.ok(ev.some((e) => /Geração de link recusada por Helena Prado: conflito/.test(e.texto)));
  });
  t("outra carteira, sem carteira e seller: nada a gerar", async () => {
    const antes = (await contagem()).j;
    const fora = await gerar(BIANCA, MARISOL, { confirmarSubstituicao: true });
    assert.deepStrictEqual([fora.status, fora.body.code], [404, "CONTA_NAO_ENCONTRADA"]);
    assert.strictEqual((await gerar(PESSOAS.semCarteira, MARISOL, {})).status, 404);
    assert.strictEqual((await gerar(PESSOAS.seller, MARISOL, {})).status, 403);
    assert.strictEqual((await contagem()).j, antes);
  });
  t("gestor, conta sem loja: Shop ID esperado obrigatório e protegido; link só na resposta; validade do servidor", async () => {
    const id = await novaConta(4801, "shopee");
    assert.strictEqual((await gerar(HELENA, id, {})).body.code, "LOJA_ESPERADA_OBRIGATORIA");
    assert.strictEqual((await gerar(HELENA, id, { shopIdEsperado: "900107733" })).body.code, "SHOP_EM_OUTRA_CONTA");
    const r = await gerar(HELENA, id, { shopIdEsperado: "900566001", validadeHoras: 999 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.link, /^https:\/\/homologacao\.invalid\/shopee\/conectar#t=/);
    const horas = (new Date(r.body.jornada.expiraEm) - new Date(r.body.jornada.criadoEm)) / 3600e3;
    assert.ok(horas <= 168 && horas !== 999, "gestor usa a validade padrão");
    const l = await ultimoLog();
    assert.deepStrictEqual([l.user_id, l.status, l.detalhes.perfil, l.detalhes.marketplace, l.detalhes.shop_id_esperado, l.detalhes.substituiu], [HELENA, "sucesso", "gestor", "shopee", "900566001", false]);
    const segredo = r.body.link.split("#t=")[1];
    assert.ok(!JSON.stringify(await pool.query("SELECT * FROM activity_logs")).includes(segredo), "link fora da auditoria");
    assert.ok(!JSON.stringify((await pool.query("SELECT * FROM shopee_autorizacao_jornadas WHERE cliente_conta_id=$1", [id])).rows).includes(segredo), "token não fica em texto puro");
    const i = await item(HELENA, id);
    assert.deepStrictEqual([i.analise.jornadaSituacao, i.conta.jornada.shopIdEsperado], ["ativa", "900566001"]);
    assert.ok(!JSON.stringify(i).includes(segredo), "o link não pode ser lido de novo");
  });
  t("gestor, jornada ativa: confirma para substituir e não troca a loja esperada", async () => {
    const id = await novaConta(4801, "shopee");
    assert.strictEqual((await gerar(HELENA, id, { shopIdEsperado: "900566001" })).status, 200);
    assert.strictEqual((await gerar(HELENA, id, { shopIdEsperado: "900566001" })).body.code, "JORNADA_ATIVA");
    assert.strictEqual((await gerar(HELENA, id, { shopIdEsperado: "900566777", confirmarSubstituicao: true })).body.code, "LOJA_DA_JORNADA");
    assert.strictEqual((await ultimoLog()).detalhes.codigo, "LOJA_DA_JORNADA");
    const r = await gerar(HELENA, id, { shopIdEsperado: "900566001", confirmarSubstituicao: true });
    assert.deepStrictEqual([r.status, r.body.substituiu, r.body.jornada.shopIdEsperado], [200, true, "900566001"]);
    assert.strictEqual((await ultimoLog()).detalhes.substituiu, true);
    // A administração pode trocar a loja esperada antes de existir vínculo.
    assert.strictEqual((await gerar(1, id, { shopIdEsperado: "900566777", confirmarSubstituicao: true })).status, 200);
  });
  t("gestor, conta vinculada: usa a loja da conta e não aceita outra", async () => {
    assert.strictEqual((await gerar(HELENA, 1206, { shopIdEsperado: "900999123" })).body.code, "SHOPEE_ACCOUNT_MISMATCH");
  });
  t("gestor completa revogado e pendente de link expirado sem tocar nos acessos válidos", async () => {
    const grants = async (id) => (await pool.query("SELECT id, app, status, access_token_enc, refresh_token_enc, updated_at FROM shopee_grants WHERE cliente_conta_id=$1 ORDER BY app", [id])).rows;
    const lume = (await get(1, "/contas?busca=lume")).body.itens[0];
    assert.strictEqual(lume.analise.jornadaSituacao, "expirada");
    const antesLume = await grants(lume.conta.id), antesBruma = await grants(1206);
    const a = await gerar(HELENA, lume.conta.id, {});
    assert.deepStrictEqual([a.status, a.body.jornada.apps], [200, ["produto"]]);
    const b = await gerar(HELENA, 1206, { apps: ["erp", "marketing"] });
    assert.deepStrictEqual([b.status, b.body.jornada.apps], [200, ["erp", "marketing"]], "pedido aceito; a jornada só oferece ao seller o que falta");
    assert.deepStrictEqual(await grants(lume.conta.id), antesLume);
    assert.deepStrictEqual(await grants(1206), antesBruma);
    assert.strictEqual((await local.sellerAutoriza(1206, null)).statusCode, 200);
    const depois = await grants(1206);
    assert.deepStrictEqual(depois.filter((g) => g.app !== "erp"), antesBruma.filter((g) => g.app !== "erp"), "Marketing e Product intactos");
    assert.strictEqual(depois.find((g) => g.app === "erp").status, "active");
  });
  t("gestor, Mercado Livre: mesmo link fixo da conta, registrado", async () => {
    const id = await novaConta(4802, "meli");
    const r = await gerar(HELENA, id, {});
    assert.deepStrictEqual([r.status, r.body.caminho, r.body.jornada], [200, `/ml/conectar-conta/${id}`, null]);
    const l = await ultimoLog();
    assert.deepStrictEqual([l.user_id, l.detalhes.marketplace, l.detalhes.perfil, l.status], [HELENA, "meli", "gestor", "sucesso"]);
  });
  t("perder a função ou a carteira tira a permissão na hora; a chave do servidor desliga só o gestor", async () => {
    const id = MARISOL;
    await pool.query("UPDATE cliente_responsaveis SET ativo=false WHERE user_id=$1", [HELENA]);
    await pool.query("UPDATE squad_members SET funcao='membro' WHERE user_id=$1", [HELENA]);
    try { assert.strictEqual((await gerar(HELENA, id, { confirmarSubstituicao: true })).body.code, "GERAR_LINK_NEGADO"); } finally { await pool.query("UPDATE squad_members SET funcao='gestor' WHERE user_id=$1", [HELENA]); }
    await pool.query("UPDATE squad_members SET ativo=false WHERE user_id=$1", [HELENA]);
    try { assert.strictEqual((await gerar(HELENA, id, { confirmarSubstituicao: true })).status, 404); } finally {
      await pool.query("UPDATE squad_members SET ativo=true WHERE user_id=$1", [HELENA]); await pool.query("UPDATE cliente_responsaveis SET ativo=true WHERE user_id=$1", [HELENA]);
    }
    const original = local;
    local = montarServicos(contador, { env: { ...ENV, CENTRAL_INTEGRACOES_GESTOR_LINKS: "false" } });
    try {
      assert.strictEqual((await gerar(HELENA, id, { confirmarSubstituicao: true })).body.code, "GERAR_LINK_NEGADO");
      assert.strictEqual((await item(HELENA, id)).conta.permissoes.gerarLink, false);
      assert.strictEqual((await gerar(1, id, { confirmarSubstituicao: true })).status, 200, "admin não muda");
    } finally { local = original; }
  });
  t("cliente desativado e conta desativada somem", async () => {
    await pool.query("UPDATE cliente_contas SET ativo=false WHERE id=$1", [MARISOL2]);
    assert.strictEqual((await get(1, `/contas/${MARISOL2}`)).status, 404);
    assert.strictEqual((await post(HELENA, `/contas/${MARISOL2}/autorizacao`, {})).status, 404, "gestor não gera em conta desativada");
    await pool.query("UPDATE clientes SET ativo=false WHERE id=(SELECT cliente_id FROM cliente_contas WHERE id=$1)", [MARISOL]);
    assert.strictEqual((await get(1, `/contas/${MARISOL}`)).status, 404);
  });
  t("falha do banco: erro genérico, sem SQL na resposta", async () => {
    const real = contador.query; contador.query = async () => { throw Object.assign(new Error("segredo do banco SELECT"), { code: "57P01" }); };
    try { const r = await get(1, "/contas"); assert.deepStrictEqual([r.status, r.body.code], [500, "ERRO_INTERNO"]); assert.ok(!r.texto.includes("SELECT")); } finally { contador.query = real; }
  });

  let falhas = 0;
  try {
    for (const [n, f] of testes) {
      try { ligada = true; await semear(pool); local = montarServicos(contador, { env: ENV }); await f(); console.log(`ok  ${n}`); } catch (e) { falhas++; console.log(`FALHA  ${n}\n    ${e.stack.split("\n").slice(0, 9).join("\n    ")}`); }
    }
  } finally { srv.close(); await pool.end(); }
  console.log(`${testes.length - falhas}/${testes.length} testes passaram`);
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
