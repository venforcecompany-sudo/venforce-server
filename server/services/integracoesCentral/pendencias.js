// Pendências de uma conta, derivadas da matriz de saúde. Uma causa = uma
// pendência: apps com o mesmo problema se juntam, e um link em andamento
// absorve os apps que ele já está pedindo ao lojista.
//
// Severidade mede só o que o Portal deixa de fazer; nunca estima dinheiro.
//   interrompe  algo que funcionava parou, ou a loja conectada é outra
//   risco       ainda funciona, mas pode parar ou exige decisão de identidade
//   cobertura   falta uma autorização que nunca existiu: nada parou
//   conferir    funciona; falta prova de que a loja é a certa
//   acompanhar  o sistema resolve sozinho
const { capacidadesDoApp, juntar, textoCapacidades } = require("./capacidades");
const { dataHora, janela } = require("./formato");

const SEVERIDADES = Object.freeze({ interrompe: 0, risco: 1, cobertura: 2, conferir: 3, acompanhar: 4 });
const ROTULO_APP = Object.freeze({ erp: "ERP", marketing: "Marketing", produto: "Product", conta: "Acesso da conta" });
const nomes = (apps) => juntar(apps.map((a) => ROTULO_APP[a]));
const visto = (g) => g.ultimoRefreshEm || g.autorizadoEm;

const PERDIDO = {
  GRANT_REVOGADO: (g) => `Acesso revogado; última atividade registrada em ${dataHora(visto(g))}.`,
  REFRESH_TOKEN_VENCIDO: (g) => `Sem renovação desde ${dataHora(visto(g))}; o acesso da Shopee vale 30 dias.`,
  SEM_REFRESH_TOKEN: () => "Acesso gravado sem a chave de renovação.",
  REFRESH_RECUSADO: (g) => `O marketplace recusou a renovação em ${dataHora(g.ultimaTentativaEm || g.ultimoRefreshEm)}.`,
  ACESSO_BLOQUEADO: (g) => `O marketplace bloqueou este acesso; última atividade em ${dataHora(visto(g))}.`,
  LOJA_DESVINCULADA: (g) => `A Shopee informa que a loja não está mais ligada ao aplicativo. Última tentativa em ${dataHora(g.ultimaTentativaEm)}; última renovação em ${dataHora(visto(g))}.`,
};
const TITULO_PERDIDO = { GRANT_REVOGADO: "desconectado", REFRESH_TOKEN_VENCIDO: "expirado", LOJA_DESVINCULADA: "desligado da loja na Shopee" };

function listarPendencias(conta, analise, { agora }) {
  const { apps, conflito, jornadaSituacao, eixos } = analise;
  const mk = conta.marketplace;
  const j = conta.jornada;
  const lista = [];

  const funcoes = (ids) => analise.capacidades.filter((c) => c.app && ids.includes(c.app) && c.estado !== "desligada");
  const parado = (ids) => {
    const f = funcoes(ids);
    return f.length ? `Sem ${textoCapacidades(f)} nesta conta.` : "Nenhuma função do Portal depende desta autorização hoje.";
  };
  const teveAcesso = (ids) => apps.some((a) => ids.includes(a.app) && a.grant);
  const sevSemAcesso = (ids) => (teveAcesso(ids) && funcoes(ids).length ? "interrompe" : "cobertura");
  const add = (codigo, p) => lista.push({ id: `${conta.id}:${codigo}${p.apps ? `:${p.apps.join("+")}` : ""}`, codigo, contaId: conta.id, funcoes: 0, desde: null, ...p });

  const fora = apps.filter((a) => a.exigeSeller && !a.lojaDivergente);
  let restantes = fora.map((a) => a.app);
  const divergentes = apps.filter((a) => a.lojaDivergente);

  if (divergentes.length) {
    const ids = divergentes.map((a) => a.app);
    add("VINCULO_DIVERGENTE", {
      tipo: "conflito", apps: ids, severidade: "interrompe", titulo: "Loja conectada diferente da loja da conta",
      evidencia: `${nomes(ids)} autorizado ${divergentes[0].grant.lojaId ? `na loja ${divergentes[0].grant.lojaId}` : "em outra loja"}; a conta está vinculada à ${conta.lojaVinculada}.`,
      impacto: parado(ids), funcoes: funcoes(ids).length, responsavel: "administracao", acao: "revisar_vinculo", desde: divergentes[0].grant.autorizadoEm,
    });
  }
  if (conflito) {
    const outra = /OUTRA_CONTA/.test(conflito.tipo);
    const recebida = conflito.shopIdRecebido ? `loja ${conflito.shopIdRecebido}` : "loja não registrada";
    // Sem loja vinculada, a dúvida de identidade vem antes de qualquer link novo.
    const bloqueia = !conta.lojaVinculada;
    const ids = bloqueia ? restantes : [];
    if (bloqueia) restantes = [];
    add("TENTATIVA_OUTRA_LOJA", {
      tipo: "conflito", severidade: "risco", titulo: outra ? "Tentativa com loja de outra conta" : "Tentativa com loja diferente da esperada",
      evidencia: `${ROTULO_APP[conflito.app] || "Autorização"} recusado em ${dataHora(conflito.em)}: ${conflito.shopIdEsperado ? `esperada ${conflito.shopIdEsperado}, ` : ""}recebida ${outra ? "uma loja que já pertence a outra conta" : recebida}.`,
      impacto: bloqueia ? `${parado(ids)} A recusa protegeu a conta: nada foi conectado.` : "Nenhum: o vínculo atual foi preservado. A tentativa pode indicar cadastro trocado.",
      funcoes: funcoes(ids).length, responsavel: "administracao", acao: "revisar_vinculo", desde: conflito.em,
    });
  }

  if (jornadaSituacao && ["ativa", "expirada"].includes(jornadaSituacao) && eixos.cobertura.estado !== "completa" && restantes.length) {
    const ids = restantes.filter((a) => j.apps.includes(a) && apps.find((x) => x.app === a).linkUnificado);
    if (ids.length) {
      // Conta que nunca teve acesso: o link é a mesma causa dos demais apps.
      restantes = apps.some((a) => a.grant) ? restantes.filter((a) => !ids.includes(a)) : [];
      const { conectados, total } = eixos.cobertura;
      add(jornadaSituacao === "ativa" ? "AUTORIZACAO_EM_ANDAMENTO" : "LINK_EXPIRADO", {
        tipo: jornadaSituacao === "ativa" ? "seller_pendente" : "link_expirado", apps: ids, severidade: sevSemAcesso(ids),
        titulo: jornadaSituacao === "ativa" ? "Seller ainda não concluiu as autorizações" : "Link expirou antes da conclusão",
        evidencia: jornadaSituacao === "ativa"
          ? `${conectados} de ${total} aplicativos. ${j.ultimoAcessoEm ? `Link aberto em ${dataHora(j.ultimoAcessoEm)}` : "Link ainda não aberto"}; expira em ${dataHora(j.expiraEm)}.`
          : `Expirou em ${dataHora(j.expiraEm)} com ${conectados} de ${total} aplicativos${j.ultimoAcessoEm ? "" : "; o seller não chegou a abrir"}.`,
        impacto: parado(ids), funcoes: funcoes(ids).length,
        responsavel: jornadaSituacao === "ativa" ? "seller" : "administracao", acao: jornadaSituacao === "ativa" ? "acompanhar_link" : "gerar_link",
        desde: jornadaSituacao === "ativa" ? j.criadoEm : j.expiraEm,
      });
    }
  }

  const nunca = restantes.filter((a) => !apps.find((x) => x.app === a).grant);
  if (nunca.length) {
    const nada = !apps.some((a) => a.grant);
    add(nada ? "CONTA_SEM_AUTORIZACAO" : "APP_NAO_AUTORIZADO", {
      tipo: nada ? "sem_conexao" : "app_desconectado", apps: nunca, severidade: "cobertura",
      titulo: nada ? "Conta nunca conectada" : `${nomes(nunca)} nunca autorizado${nunca.length > 1 ? "s" : ""}`,
      evidencia: conta.exigeLojaEsperada ? "O vínculo anterior foi corrigido; falta autorizar a loja certa." : "Nenhuma autorização registrada.",
      impacto: parado(nunca), funcoes: funcoes(nunca).length, responsavel: "administracao", acao: "gerar_link", desde: nada ? conta.criadaEm || null : null,
    });
  }

  const perdidos = new Map();
  for (const a of apps) if (restantes.includes(a.app) && a.grant) perdidos.set(a.motivo, [...(perdidos.get(a.motivo) || []), a]);
  for (const [motivo, grupo] of perdidos) {
    const ids = grupo.map((a) => a.app);
    const g = grupo[0].grant;
    const emUso = grupo.some((a) => a.utilizavel);
    add("APP_DESCONECTADO", {
      tipo: "app_desconectado", apps: ids, severidade: emUso ? "risco" : sevSemAcesso(ids),
      titulo: mk === "meli" ? (motivo === "GRANT_REVOGADO" ? "Conta desconectada no Mercado Livre" : "Conta precisa de nova autorização") : `${nomes(ids)} ${TITULO_PERDIDO[motivo] || "precisa de nova autorização"}`,
      evidencia: (PERDIDO[motivo] || (() => "Acesso interrompido."))(g),
      impacto: emUso ? `Funciona até ${dataHora(g.expiraEm)}. Depois: ${parado(ids).replace(/^./, (c) => c.toLowerCase())}` : parado(ids),
      funcoes: funcoes(ids).length, responsavel: "administracao", acao: grupo.every((a) => a.linkUnificado) ? "gerar_link" : "ver_falha",
      desde: motivo === "REFRESH_RECUSADO" ? g.ultimaTentativaEm : motivo === "LOJA_DESVINCULADA" ? g.expiraEm : visto(g),
    });
  }

  for (const a of apps) {
    if (a.lojaDivergente || !["FALHA_PASSAGEIRA", "ACESSO_VENCIDO", "JANELA_PERDIDA", "STATUS_DESCONHECIDO"].includes(a.motivo)) continue;
    const g = a.grant;
    const falha = a.motivo === "FALHA_PASSAGEIRA";
    const validade = a.utilizavel ? `Acesso válido até ${dataHora(g.expiraEm)}.` : `Acesso vencido em ${dataHora(g.expiraEm)}.`;
    const rotulo = mk === "meli" ? "Acesso da conta" : ROTULO_APP[a.app];
    add(falha ? "RENOVACAO_FALHANDO" : a.motivo === "STATUS_DESCONHECIDO" ? "ESTADO_DESCONHECIDO" : "RENOVACAO_ATRASADA", {
      tipo: "falha_refresh", apps: [a.app], severidade: a.utilizavel || a.motivo === "STATUS_DESCONHECIDO" ? "risco" : funcoes([a.app]).length ? "interrompe" : "cobertura",
      titulo: `${rotulo}: ${falha ? "falha ao renovar" : a.motivo === "STATUS_DESCONHECIDO" ? "estado não reconhecido" : "renovação atrasada"}`,
      evidencia: falha ? `${g.falhasRefresh > 1 ? `${g.falhasRefresh} falhas seguidas; última` : "Última falha"} em ${dataHora(g.ultimaTentativaEm)}. ${validade}`
        : a.motivo === "STATUS_DESCONHECIDO" ? "O registro do acesso tem um estado que a Central não conhece." : `A renovação automática não aconteceu na janela prevista. ${validade}`,
      impacto: a.utilizavel ? `Se não renovar: ${parado([a.app]).replace(/^./, (c) => c.toLowerCase())}` : parado([a.app]),
      funcoes: funcoes([a.app]).length, responsavel: "administracao", acao: "ver_falha", desde: falha ? g.ultimaTentativaEm : g.expiraEm,
    });
  }

  if (eixos.identidade.estado === "nao_verificada") {
    const grants = apps.filter((a) => a.grant).map((a) => a.grant.autorizadoEm).filter(Boolean).sort();
    add("IDENTIDADE_NAO_CONFIRMADA", {
      tipo: "identidade_nao_verificada", severidade: "conferir", titulo: "Identidade não confirmada",
      evidencia: `Loja ${conta.lojaVinculada} vinculada sem registro de quem confirmou que ela é desta conta.`,
      impacto: "Nenhuma função parada. Sem a conferência, um cadastro trocado passaria despercebido.",
      responsavel: "gestor", acao: "confirmar_identidade", desde: grants[0] || null,
    });
  }

  const primeiros = apps.filter((a) => a.estado === "aguardando_refresh" && !a.lojaDivergente);
  if (primeiros.length) {
    const prox = primeiros.map((a) => a.proxima).filter(Boolean).sort((x, y) => x.inicio - y.inicio)[0];
    add("PRIMEIRO_REFRESH", {
      tipo: "primeiro_refresh", apps: primeiros.map((a) => a.app), severidade: "acompanhar", titulo: `${nomes(primeiros.map((a) => a.app))} aguardando o primeiro refresh`,
      evidencia: `Autorizado em ${dataHora(primeiros[0].grant.autorizadoEm)}. ${prox ? `Renovação prevista para ${janela(prox)}.` : "A renovação automática está desligada no servidor."}`,
      impacto: "Nenhum: o acesso atual está válido.", responsavel: "sistema", acao: "ver_apps", desde: primeiros[0].grant.autorizadoEm,
    });
  }
  return ordenarPendencias(lista, agora);
}

// Identidade primeiro (envolve dois cadastros), depois o que para mais funções
// e, empatando, o que espera há mais tempo.
function ordenarPendencias(lista) {
  const conflito = (p) => (p.tipo === "conflito" ? 0 : 1);
  const t = (v) => (v ? new Date(v).getTime() : Number.MAX_SAFE_INTEGER);
  return [...lista].sort((a, b) => SEVERIDADES[a.severidade] - SEVERIDADES[b.severidade] || conflito(a) - conflito(b) || b.funcoes - a.funcoes || t(a.desde) - t(b.desde) || a.contaId - b.contaId);
}

// Fila de trabalho = o que depende de alguém agora. Conferir identidade é
// melhoria de cadastro e primeiro refresh é automático: ficam visíveis, fora da conta.
const precisaDeAcao = (p) => p.responsavel !== "sistema" && p.severidade !== "conferir";

module.exports = { SEVERIDADES, ROTULO_APP, listarPendencias, ordenarPendencias, precisaDeAcao, capacidadesDoApp };
