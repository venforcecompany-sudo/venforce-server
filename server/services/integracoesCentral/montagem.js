// Linhas do banco → conta que a matriz de saúde entende, e o que cada perfil
// pode receber dela.
const { ACOES } = require("./repositorio");
const { sanitizeErrorMessage } = require("../mlTokenService");

const MIN = 60_000;
// O acesso do Mercado Livre vale 6 h desde que foi obtido; ml_tokens não guarda
// "última renovação", então ela é deduzida da validade gravada.
const VIDA_ACESSO_ML = 6 * 60 * MIN;
const ms = (v) => (v ? new Date(v).getTime() || 0 : 0);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const doLog = (l, campo, id) => String(l.detalhes?.[campo] ?? "") === String(id);

function indexarLogs(linhas, logs) {
  const porConta = new Map(linhas.map((l) => [Number(l.id), []]));
  const porLojaMl = new Map(linhas.filter((l) => l.marketplace === "meli" && l.external_account_id).map((l) => [String(l.external_account_id), Number(l.id)]));
  for (const log of logs) {
    const d = log.detalhes || {};
    const ids = new Set([d.cliente_conta_id, d.conta_destino, d.conta_origem].filter((x) => x != null).map(Number));
    if (!ids.size && d.ml_user_id) ids.add(porLojaMl.get(String(d.ml_user_id)));
    for (const id of ids) porConta.get(id)?.push(log);
  }
  return porConta;
}

function grantMl(g, logs) {
  const conectou = logs.filter((l) => l.acao === ACOES.mlConectar).map((l) => ms(l.em));
  const autorizadoEm = Math.max(ms(g.criadoEm), ...conectou);
  const obtido = ms(g.expiraEm) - VIDA_ACESSO_ML;
  return {
    ...g, id: Number(g.id), autorizadoEm: iso(autorizadoEm), criadoEm: undefined, atualizadoEm: undefined,
    ultimoRefreshEm: obtido > autorizadoEm + 2 * MIN ? iso(obtido) : null,
    ultimoErroRefresh: g.ultimoErroRefresh ? sanitizeErrorMessage(g.ultimoErroRefresh) : null,
  };
}

function conflitosDaConta(linha, logs) {
  const id = Number(linha.id);
  const completos = logs.filter((l) => l.acao === ACOES.conflito && doLog(l, "conta_destino", id)).map((l) => ({
    em: iso(l.em), tipo: l.detalhes.tipo, app: l.detalhes.app, shopIdEsperado: l.detalhes.shop_id_esperado ?? null,
    shopIdRecebido: l.detalhes.shop_id_recebido ?? null, contaConflitante: l.detalhes.conta_conflitante ?? null,
  }));
  // Recusas anteriores ao diagnóstico detalhado só existem na etapa da jornada:
  // sabe-se que houve, não qual loja veio.
  const antigas = (linha.conflitos_jornada || [])
    .filter((s) => !completos.some((c) => c.app === s.app && Math.abs(ms(c.em) - ms(s.em)) < 2 * MIN))
    .map((s) => ({ em: iso(s.em), tipo: s.tipo, app: s.app, shopIdEsperado: s.shopIdEsperado, shopIdRecebido: null, contaConflitante: null }));
  return [...completos, ...antigas].sort((a, b) => ms(b.em) - ms(a.em));
}

function verificacaoDaConta(linha, logs) {
  const loja = linha.external_account_id ? String(linha.external_account_id) : null;
  if (!loja) return null;
  const provas = logs.filter((l) => l.status === "sucesso" && doLog(l, "loja", loja)).flatMap((l) => {
    if (l.acao === ACOES.confirmar) return [{ em: iso(l.em), metodo: "confirmacao_manual", por: l.user_nome || null }];
    if (l.acao === ACOES.correcao && l.detalhes.operacao === "apply" && doLog(l, "conta_destino", linha.id)) return [{ em: iso(l.em), metodo: "correcao_vinculo" }];
    return [];
  });
  if (linha.loja_esperada_em) provas.push({ em: iso(linha.loja_esperada_em), metodo: "loja_esperada" });
  return provas.sort((a, b) => ms(b.em) - ms(a.em))[0] || null;
}

function montarConta(linha, logs) {
  const id = Number(linha.id);
  const loja = linha.external_account_id ? String(linha.external_account_id) : null;
  const correcoes = logs.filter((l) => l.acao === ACOES.correcao && l.status === "sucesso" && l.detalhes.operacao === "apply");
  const perdeuLoja = !loja && correcoes.find((l) => doLog(l, "conta_origem", id));
  const grants = linha.marketplace === "shopee"
    ? Object.fromEntries((linha.shopee_grants || []).map((g) => [g.app, { ...g, id: Number(g.id), falhasRefresh: 0 }]))
    : linha.ml_grant ? { conta: grantMl(linha.ml_grant, logs) } : {};
  const pedido = logs.find((l) => l.acao === ACOES.solicitar);
  const atendido = Math.max(ms(linha.jornada?.criadoEm), ...Object.values(grants).map((g) => ms(g.autorizadoEm)));
  return {
    id, nome: linha.nome, marketplace: linha.marketplace, criadaEm: iso(linha.criada_em),
    cliente: { id: Number(linha.cliente_id), nome: linha.cliente_nome, slug: linha.cliente_slug },
    squad: linha.squad_id ? { id: Number(linha.squad_id), nome: linha.squad_nome } : null,
    gestor: linha.gestor_id ? { id: Number(linha.gestor_id), nome: linha.gestor_nome, funcao: linha.gestor_funcao } : null,
    lojaVinculada: loja,
    // Só o Mercado Livre grava o nome da loja; na Shopee não há fonte.
    lojaNome: linha.marketplace === "meli" ? linha.nickname || null : null,
    grants, jornada: linha.jornada || null,
    conflitos: conflitosDaConta(linha, logs),
    verificacao: verificacaoDaConta(linha, logs),
    correcaoEm: correcoes[0] ? iso(correcoes[0].em) : null,
    exigeLojaEsperada: Boolean(perdeuLoja), lojaSugerida: perdeuLoja ? perdeuLoja.detalhes.loja_esperada_na_origem || null : null,
    solicitacao: pedido && ms(pedido.em) > atendido ? { em: iso(pedido.em), por: pedido.user_nome || "Equipe", shopIdEsperado: pedido.detalhes.shop_id_esperado || null } : null,
  };
}

// Quem não é admin não recebe diagnóstico interno nem dado de outro cadastro.
function conflitoParaPerfil(c, admin) {
  if (!c || admin) return c;
  const { contaConflitante, ...resto } = c;
  return /OUTRA_CONTA/.test(c.tipo) ? { ...resto, shopIdRecebido: null } : resto;
}

function grantParaPerfil(g, app, conta, admin) {
  if (!g || admin) return g;
  const { id, ultimoErroRefresh, lojaId, ...resto } = g;
  return { ...resto, lojaId: String(lojaId) === String(conta.lojaVinculada) ? lojaId : null, ultimoErroRefresh: ultimoErroRefresh ? (app.exigeSeller ? "REAUTORIZAR" : "PASSAGEIRA") : null };
}

module.exports = { indexarLogs, montarConta, conflitoParaPerfil, grantParaPerfil };
