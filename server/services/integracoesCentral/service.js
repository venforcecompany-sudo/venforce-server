// Central de Integrações: visão e ações sobre a infraestrutura de autorização
// que já existe. Não fala com marketplace, não renova por conta própria e não
// tem OAuth: gerar, cancelar e renovar passam pelos controllers atuais.
//
// Escopo: o mesmo do Painel de Contas (resolverEscopoPainel). Admin vê todos os
// clientes ativos; equipe interna, os clientes dos seus Squads ou em que é
// gestor; sem vínculo, nada; demais papéis, acesso negado. O recorte vai no SQL,
// então indicador, busca, opções de filtro e histórico nunca veem outra carteira.
const { resolverEscopoPainel, podeUsarPainel } = require("../painelContas/painelContasAcesso");
const { resumirParaCadastro } = require("./estadoCadastro");
const { ehAdmin } = require("../squads/authorizationService");
const { contaLiberada } = require("../shopee/fechamento/fechamentoShopeeApiService");
const { workerHabilitadoDoEnv } = require("../shopee/shopeeFlashSaleRecorrenciaService");
const J = require("../shopee/shopeeAutorizacaoJornada");
const { enabled } = require("../../config/clientesUnificacao");
const { gestorGeraLinks } = require("../../config/centralIntegracoes");
const { ACOES, criarRepositorio } = require("./repositorio");
const { CAPACIDADES } = require("./capacidades");
const { classificarConta } = require("./saude");
const { listarPendencias, ordenarPendencias } = require("./pendencias");
const { indexarLogs, montarConta, conflitoParaPerfil, grantParaPerfil } = require("./montagem");
const { lerFiltros, filtrar, resumir, ordenar } = require("./filtros");
const { montarEventos } = require("./historico");

const LIMITE_PADRAO = 100, LIMITE_MAX = 500, LIMITE_HISTORICO = 300;

class ErroCentral extends Error {
  constructor(statusCode, code, message, extra = {}) { super(message); Object.assign(this, { name: "ErroCentral", statusCode, code, extra }); }
}
const ERROS = {
  INTEGRACOES_SEM_ACESSO: [403, "A Central de Integrações é exclusiva da equipe interna."],
  ACESSO_NEGADO: [403, "Esta ação exige perfil de administrador."],
  GERAR_LINK_NEGADO: [403, "Gerar link é para a administração e para quem responde por esta carteira. Use Solicitar autorização."],
  CONFLITO_EXIGE_ADMIN: [409, "Esta conta tem um conflito de identidade: só a administração resolve. Use Solicitar suporte."],
  LOJA_DA_JORNADA: [409, "Um novo link mantém a loja esperada do link ativo. Para trocar a loja, fale com a administração."],
  CONTA_NAO_ENCONTRADA: [404, "Conta não encontrada na sua carteira."],
  SHOP_ID_INVALIDO: [400, "Shop ID inválido: use só números, sem espaços."],
  SHOPEE_ACCOUNT_MISMATCH: [409, "O Shop ID informado é diferente da loja já vinculada a esta conta."],
  SHOP_EM_OUTRA_CONTA: [409, "Esta loja Shopee já está vinculada a outra conta."],
  LOJA_ESPERADA_OBRIGATORIA: [409, "Informe o Shop ID da loja esperada antes de gerar o link desta conta."],
  JORNADA_ATIVA: [409, "Já existe um link ativo para esta conta. Confirme a substituição para gerar outro."],
  VINCULO_DIVERGENTE: [409, "Há uma divergência de loja nesta conta. Revise o vínculo antes de gerar um link."],
  JA_INTEGRADA: [409, "Todos os aplicativos pedidos já estão conectados nesta conta."],
  LINK_NAO_COBRE_APP: [409, "O link unificado não pede de novo um aplicativo desligado da loja na Shopee. Use o link individual em Shopee, na Administração."],
  SEM_VINCULO: [409, "Esta conta não tem loja vinculada para confirmar."],
  LOJA_MUDOU: [409, "A loja vinculada mudou desde que a tela foi aberta. Atualize e confira de novo."],
  ACAO_INDISPONIVEL: [409, "Esta ação não existe para esta conta."],
  SOLICITACAO_REPETIDA: [409, "Já existe uma solicitação aberta para esta conta."],
};
const erro = (code) => new ErroCentral(ERROS[code][0], code, ERROS[code][1]);

function criarServico({
  db, env = process.env, now = Date.now, repo = criarRepositorio({ db }),
  resolverEscopo = resolverEscopoPainel, jornada, renovar, jornadaRepo, logger = console,
}) {
  const configuracao = () => ({
    workerShopee: enabled(env.SHOPEE_LIVE_REFRESH_WORKER_ENABLED),
    workerMl: String(env.ML_TOKEN_REFRESH_WORKER_ENABLED || "").trim().toLowerCase() !== "false",
    fechamentoLiberado: (id) => contaLiberada(id, env),
    recorrenciaRelampago: workerHabilitadoDoEnv(env),
  });

  async function escopoDe(user) {
    if (!podeUsarPainel(user)) throw erro("INTEGRACOES_SEM_ACESSO");
    const escopo = await resolverEscopo(user, db);
    const admin = ehAdmin(user);
    const clienteIds = admin ? null : escopo.clientes.map((c) => Number(c.id));
    // Lido a cada pedido: quem sai da carteira ou da função perde na hora.
    const geridos = admin || !clienteIds.length || !gestorGeraLinks(env) ? new Set()
      : new Set((await repo.clientesGeridos(user.id)).filter((id) => clienteIds.includes(id)));
    return { admin, perfil: admin ? "admin" : "gestor", vinculo: escopo.tipo, clientes: escopo.clientes.map((c) => ({ id: Number(c.id), nome: c.nome, slug: c.slug || null })), clienteIds, geridos };
  }

  // O que esta pessoa pode fazer nesta conta. Gestor da carteira gera link e
  // completa aplicativos; conflito de identidade fica com a administração.
  function permissoesDe(escopo, { conta, analise }) {
    if (escopo.admin) return { gerarLink: true, suporte: false };
    const gerida = escopo.geridos.has(conta.cliente.id);
    const conflito = analise.situacao === "conflito";
    return { gerarLink: gerida && !conflito, suporte: gerida && conflito };
  }

  function montarItem(linha, logs, { admin, agora, cfg }) {
    const conta = montarConta(linha, logs);
    const analise = classificarConta(conta, { agora, cfg });
    analise.apps = analise.apps.map((a) => ({ ...a, grant: grantParaPerfil(a.grant, a, conta, admin) }));
    analise.conflito = conflitoParaPerfil(analise.conflito, admin);
    const pendencias = listarPendencias(conta, analise, { agora });
    const renovacoes = analise.apps.map((a) => a.grant?.ultimoRefreshEm).filter(Boolean).sort((a, b) => new Date(a) - new Date(b));
    return { conta, analise, pendencias, renovadaEm: renovacoes[renovacoes.length - 1] || null };
  }

  async function carregar(user, { contaId = null } = {}) {
    const escopo = await escopoDe(user);
    if (escopo.clienteIds && !escopo.clienteIds.length) return { escopo, itens: [], logsPorConta: new Map() };
    const { linhas, logs } = await repo.lerContas({ clienteIds: escopo.clienteIds, contaId });
    const logsPorConta = indexarLogs(linhas, logs);
    const base = { admin: escopo.admin, agora: now(), cfg: configuracao() };
    const itens = linhas.map((l) => montarItem(l, logsPorConta.get(Number(l.id)), base));
    for (const i of itens) i.conta.permissoes = permissoesDe(escopo, i);
    return { escopo, linhas, itens };
  }

  async function carregarConta(user, contaIdRaw) {
    const contaId = Number(contaIdRaw);
    if (!Number.isInteger(contaId) || contaId <= 0 || contaId > 2147483647) throw erro("CONTA_NAO_ENCONTRADA");
    const r = await carregar(user, { contaId });
    // Fora da carteira e inexistente respondem igual: o id não confirma nada.
    if (!r.itens.length) throw erro("CONTA_NAO_ENCONTRADA");
    return { ...r, item: r.itens[0], linha: r.linhas[0] };
  }

  // O que sai para o navegador: sem a cópia dos grants (já estão em
  // analise.apps), sem os conflitos brutos e com capacidades só por id.
  function publico({ conta, analise, pendencias, renovadaEm }) {
    const { grants, conflitos, correcaoEm, ...c } = conta;
    return { conta: c, analise: { ...analise, capacidades: analise.capacidades.map(({ id, estado }) => ({ id, estado })) }, pendencias, renovadaEm };
  }

  const catalogo = Object.fromEntries(Object.entries(CAPACIDADES).map(([mk, l]) => [mk, l.map(({ id, curto, rotulo, app, nota }) => ({ id, curto, rotulo, app, nota: nota || null }))]));

  function opcoes(itens) {
    const unicos = (f) => [...new Map(itens.map(f).filter(Boolean).map((x) => [x.id, x])).values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
    return { squads: unicos((i) => i.conta.squad), gestores: unicos((i) => i.conta.gestor && { id: i.conta.gestor.id, nome: i.conta.gestor.nome, squadId: i.conta.squad?.id ?? null }) };
  }

  function pagina(lista, query) {
    const limite = Math.min(Math.max(Number.parseInt(query.limite, 10) || LIMITE_PADRAO, 1), LIMITE_MAX);
    const paginas = Math.max(1, Math.ceil(lista.length / limite));
    const atual = Math.min(Math.max(Number.parseInt(query.pagina, 10) || 1, 1), paginas);
    return { fatia: lista.slice((atual - 1) * limite, atual * limite), paginacao: { pagina: atual, paginas, limite, total: lista.length } };
  }
  const cabecalho = ({ escopo }) => ({ perfil: escopo.perfil, vinculo: escopo.vinculo, atualizadoEm: new Date(now()).toISOString() });

  async function auditar(req, acao, contaId, detalhes, status) {
    try { await repo.registrar({ user: req.user, acao, contaId, detalhes, ip: req.ip || null, status }); } catch (e) { logger.error(`[central-integracoes] auditoria não gravada: ${acao} conta=${contaId} ${e.code || "ERRO"}`); }
  }
  // Executa um controller existente e devolve { status, body } sem responder ao navegador.
  async function executar(controller, req, body) {
    const r = { status: 200, body: null };
    const res = { status(c) { r.status = c; return this; }, set() { return this; }, json(b) { r.body = b; return this; } };
    await controller({ body, user: req.user, headers: req.headers || {}, socket: req.socket || {}, query: {} }, res);
    return r;
  }
  function falhaDoController({ status, body }) {
    return new ErroCentral(status, body?.code || "FALHA", body?.erro || "Não foi possível concluir a ação.");
  }
  function exigirAdmin(user) { if (!ehAdmin(user)) throw erro("ACESSO_NEGADO"); }

  async function validarShopId(conta, valor) {
    const informado = J.shopIdValido(valor);
    if (informado === undefined) throw erro("SHOP_ID_INVALIDO");
    if (conta.lojaVinculada) {
      if (informado && String(informado) !== conta.lojaVinculada) throw erro("SHOPEE_ACCOUNT_MISMATCH");
      return conta.lojaVinculada;
    }
    if (!informado) return null;
    if (await jornadaRepo.lojaEmOutraConta(informado, conta.id)) throw erro("SHOP_EM_OUTRA_CONTA");
    return String(informado);
  }

  return {
    async listarContas(user, query = {}) {
      const r = await carregar(user);
      const filtros = lerFiltros(query);
      const { fatia, paginacao } = pagina(ordenar(filtrar(r.itens, filtros), query.ordem), query);
      return { ...cabecalho(r), itens: fatia.map(publico), paginacao, resumo: resumir(r.itens, filtros), opcoes: opcoes(r.itens), clientes: r.escopo.clientes, catalogo, jornadaHabilitada: J.jornadaHabilitada(env) };
    },
    async resumo(user, query = {}) {
      const r = await carregar(user);
      return { ...cabecalho(r), resumo: resumir(r.itens, lerFiltros(query)) };
    },
    async listarPendencias(user, query = {}) {
      const r = await carregar(user);
      const filtros = lerFiltros(query);
      const itens = filtrar(r.itens, filtros);
      const nomes = new Map(itens.map((i) => [i.conta.id, { id: i.conta.id, nome: i.conta.nome, marketplace: i.conta.marketplace, cliente: i.conta.cliente }]));
      const lista = ordenarPendencias(itens.flatMap((i) => i.pendencias)).filter((p) => !filtros.pendencia || p.tipo === filtros.pendencia);
      const { fatia, paginacao } = pagina(lista, query);
      return { ...cabecalho(r), pendencias: fatia.map((p) => ({ ...p, conta: nomes.get(p.contaId) })), paginacao };
    },
    async obterConta(user, contaId) {
      const r = await carregarConta(user, contaId);
      return { ...cabecalho(r), item: publico(r.item), catalogo, jornadaHabilitada: J.jornadaHabilitada(env) };
    },
    // Uma leitura para todos os cartões de Clientes e Contas: mesmo recorte e
    // mesmas regras da lista, num formato compacto.
    async estadosCadastro(user) {
      const r = await carregar(user);
      return { ...cabecalho(r), contas: r.itens.map(resumirParaCadastro) };
    },
    async historico(user, contaId = null) {
      const r = contaId == null ? await carregar(user) : await carregarConta(user, contaId);
      if (!r.itens.length) return { ...cabecalho(r), eventos: [] };
      const ids = r.itens.map((i) => i.conta.id);
      const { jornadas, etapas } = await repo.lerJornadas(ids, LIMITE_HISTORICO);
      const logs = indexarLogs(r.linhas, await repo.lerLogs(r.linhas));
      const da = (lista, id) => lista.filter((x) => Number(x.conta) === id);
      const eventos = r.itens.flatMap((item) => montarEventos({
        item, jornadas: da(jornadas, item.conta.id), etapas: da(etapas, item.conta.id), logs: logs.get(item.conta.id), admin: r.escopo.admin, agora: now(),
      }).map((e) => (contaId == null ? { ...e, conta: { id: item.conta.id, nome: item.conta.nome, cliente: item.conta.cliente } } : e)));
      return { ...cabecalho(r), eventos: eventos.sort((a, b) => new Date(b.em) - new Date(a.em)).slice(0, LIMITE_HISTORICO) };
    },

    async validarLoja(req, contaId) {
      const { item: { conta } } = await carregarConta(req.user, contaId);
      if (conta.marketplace !== "shopee") throw erro("ACAO_INDISPONIVEL");
      return { shopId: await validarShopId(conta, req.body?.shopId) };
    },
    async gerarAutorizacao(req, contaId) {
      const { escopo, item: { conta, analise } } = await carregarConta(req.user, contaId);
      const quem = { cliente_id: conta.cliente.id, marketplace: conta.marketplace, perfil: escopo.admin ? "admin" : "gestor" };
      // Recusa de quem pode ver a conta também fica no histórico, sem link nem token.
      const recusar = async (code) => { await auditar(req, ACOES.gerar, conta.id, { ...quem, codigo: code }, "negado"); throw erro(code); };
      if (!escopo.admin && !conta.permissoes.gerarLink) await recusar(conta.permissoes.suporte ? "CONFLITO_EXIGE_ADMIN" : "GERAR_LINK_NEGADO");
      const body = req.body || {};
      if (conta.marketplace === "meli") {
        if (analise.eixos.cobertura.estado === "completa") throw erro("JA_INTEGRADA");
        // Link público e fixo da conta (mlController.iniciarConexaoContaMlController).
        await auditar(req, ACOES.gerar, conta.id, quem);
        return { caminho: `/ml/conectar-conta/${conta.id}`, jornada: null, substituiu: false };
      }
      if (analise.eixos.identidade.estado === "divergente") throw erro("VINCULO_DIVERGENTE");
      const loja = await validarShopId(conta, body.shopIdEsperado);
      if (!loja) throw erro("LOJA_ESPERADA_OBRIGATORIA");
      // Gestor substitui um link ativo só com a mesma loja esperada.
      const lojaAtiva = analise.jornadaSituacao === "ativa" ? conta.jornada?.shopIdEsperado || null : null;
      if (!escopo.admin && lojaAtiva && String(lojaAtiva) !== String(loja)) await recusar("LOJA_DA_JORNADA");
      const pedidos = Array.isArray(body.apps) && body.apps.length ? body.apps.map(String) : analise.apps.filter((a) => a.exigeSeller).map((a) => a.app);
      const alvo = analise.apps.filter((a) => pedidos.includes(a.app) && a.exigeSeller);
      if (alvo.length && alvo.every((a) => !a.linkUnificado)) throw erro("LINK_NAO_COBRE_APP");
      if (!alvo.length && pedidos.every((p) => analise.apps.some((a) => a.app === p))) throw erro("JA_INTEGRADA");
      if (analise.jornadaSituacao === "ativa" && body.confirmarSubstituicao !== true) throw erro("JORNADA_ATIVA");
      // Validade: a do servidor para o gestor; o admin pode escolher.
      const r = await executar(jornada.gerarAdminController, req, { clienteContaId: conta.id, apps: pedidos, shopIdEsperado: loja, validadeHoras: escopo.admin ? body.validadeHoras : undefined });
      const ok = r.body?.ok === true;
      await auditar(req, ACOES.gerar, conta.id, { ...quem, apps: pedidos, shop_id_esperado: loja, jornada: r.body?.jornada?.id ?? null, substituiu: Boolean(r.body?.revogouAnteriores), ...(ok ? {} : { codigo: r.body?.code || String(r.status) }) }, ok ? "sucesso" : "falha");
      if (!ok) throw falhaDoController(r);
      const { shopIdEsperado, apps, criadoEm, expiraEm } = r.body.jornada;
      return { link: r.body.link, jornada: { shopIdEsperado, apps, criadoEm, expiraEm }, substituiu: r.body.revogouAnteriores > 0 };
    },
    async revogarAutorizacao(req, contaId) {
      exigirAdmin(req.user);
      const { item: { conta } } = await carregarConta(req.user, contaId);
      if (conta.marketplace !== "shopee") throw erro("ACAO_INDISPONIVEL");
      const r = await executar(jornada.revogarAdminController, req, { clienteContaId: conta.id });
      const ok = r.body?.ok === true;
      await auditar(req, ACOES.revogar, conta.id, { revogadas: r.body?.revogadas ?? 0 }, ok ? "sucesso" : "falha");
      if (!ok) throw falhaDoController(r);
      return { revogadas: r.body.revogadas };
    },
    async solicitarAutorizacao(req, contaId) {
      const { item: { conta, analise } } = await carregarConta(req.user, contaId);
      if (analise.eixos.cobertura.estado === "completa") throw erro("JA_INTEGRADA");
      if (conta.solicitacao) throw erro("SOLICITACAO_REPETIDA");
      let loja = null;
      if (conta.marketplace === "shopee") {
        loja = await validarShopId(conta, req.body?.shopIdEsperado);
        if (!loja) throw erro("LOJA_ESPERADA_OBRIGATORIA");
      }
      await repo.registrar({ user: req.user, acao: ACOES.solicitar, contaId: conta.id, detalhes: { shop_id_esperado: loja }, ip: req.ip || null });
      return { solicitada: true };
    },
    async renovarApp(req, contaId, app) {
      exigirAdmin(req.user);
      const { item: { conta, analise } } = await carregarConta(req.user, contaId);
      const a = analise.apps.find((x) => x.app === app);
      if (conta.marketplace !== "shopee" || !a?.grant || a.exigeSeller || a.lojaDivergente) throw erro("ACAO_INDISPONIVEL");
      const r = await executar(renovar, req, { clienteContaId: conta.id, app });
      const ok = r.body?.ok === true;
      await auditar(req, ACOES.renovar, conta.id, { app, ...(ok ? {} : { codigo: r.body?.code || String(r.status) }) }, ok ? "sucesso" : "falha");
      if (!ok) throw falhaDoController(r);
      return { app };
    },
    async confirmarIdentidade(req, contaId) {
      exigirAdmin(req.user);
      const { item: { conta, analise } } = await carregarConta(req.user, contaId);
      if (!conta.lojaVinculada) throw erro("SEM_VINCULO");
      if (analise.eixos.identidade.estado === "divergente") throw erro("VINCULO_DIVERGENTE");
      // A confirmação vale para a loja que a pessoa viu, não para a que estiver lá agora.
      if (String(req.body?.loja || "") !== conta.lojaVinculada) throw erro("LOJA_MUDOU");
      await repo.registrar({ user: req.user, acao: ACOES.confirmar, contaId: conta.id, detalhes: { loja: conta.lojaVinculada, marketplace: conta.marketplace }, ip: req.ip || null });
      return { loja: conta.lojaVinculada };
    },
  };
}

module.exports = { criarServico, ErroCentral };
