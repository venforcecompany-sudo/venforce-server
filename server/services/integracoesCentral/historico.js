// Linha do tempo montada só com registros que existem. Onde o banco guarda
// apenas o último acontecimento (renovação), aparece apenas o último.
const { ACOES } = require("./repositorio");
const { ROTULO_APP } = require("./pendencias");
const { conflitoParaPerfil } = require("./montagem");

const MIN = 60_000;
const ms = (v) => (v ? new Date(v).getTime() || 0 : 0);
const MOTIVO_RECUSA = { CONFLITO_EXIGE_ADMIN: "conflito de identidade, fica com a administração", LOJA_DA_JORNADA: "troca da loja esperada", GERAR_LINK_NEGADO: "sem permissão nesta carteira" };
const por = (nome) => (nome ? ` por ${nome}` : "");

function montarEventos({ item, jornadas, etapas, logs, admin, agora }) {
  const { conta, analise } = item;
  const meli = conta.marketplace === "meli";
  const eventos = [];
  const add = (em, tipo, texto, app) => { if (em) eventos.push({ em: new Date(em).toISOString(), tipo, texto, ...(app ? { app } : {}) }); };

  for (const j of jornadas) {
    add(j.criado_em, "autorizacao_iniciada", `Link unificado gerado${por(j.criado_por)}`);
    if (j.status === "concluida") add(j.concluido_em, "autorizacao_concluida", "Seller concluiu todas as autorizações do link");
    else if (j.status === "revogada") add(j.revogado_em, "link_revogado", j.motivo_revogacao === "substituida" ? "Link substituído por um novo" : `Link cancelado${por(j.revogado_por)}`);
    else if (ms(j.expira_em) <= agora) add(j.expira_em, "link_expirado", "Link expirou sem todas as autorizações");
  }

  const jaAutorizou = new Set();
  const salvos = etapas.filter((e) => e.resultado === "GRANT_SALVO").sort((a, b) => ms(a.consumido_em) - ms(b.consumido_em));
  for (const e of salvos) {
    add(e.consumido_em, jaAutorizou.has(e.app) ? "recuperacao" : "autorizacao_concluida", `${ROTULO_APP[e.app]} ${jaAutorizou.has(e.app) ? "autorizado novamente" : "autorizado"}`, e.app);
    jaAutorizou.add(e.app);
  }
  for (const c of conta.conflitos) {
    const v = conflitoParaPerfil(c, admin);
    add(v.em, "conflito", /OUTRA_CONTA/.test(v.tipo) ? "Autorização recusada: a loja recebida já pertence a outra conta" : `Autorização recusada: loja diferente da esperada${v.shopIdRecebido ? ` (${v.shopIdRecebido})` : ""}`, v.app);
  }

  const conexoesMl = logs.filter((l) => l.acao === ACOES.mlConectar);
  for (const a of analise.apps) {
    const g = a.grant;
    if (!g) continue;
    const rotulo = meli ? "Acesso da conta" : ROTULO_APP[a.app];
    const registrada = meli ? conexoesMl.some((l) => Math.abs(ms(l.em) - ms(g.autorizadoEm)) < 2 * MIN) : salvos.some((e) => e.app === a.app && Math.abs(ms(e.consumido_em) - ms(g.autorizadoEm)) < 2 * MIN);
    if (!registrada) add(g.autorizadoEm, "autorizacao_concluida", meli ? "Conta autorizada" : `${rotulo} autorizado por link individual`, a.app);
    add(g.ultimoRefreshEm, "renovacao", `${rotulo}: última renovação registrada`, a.app);
    if (g.ultimoErroRefresh) add(g.ultimaTentativaEm, "falha", `${rotulo}: última tentativa de renovação falhou`, a.app);
  }

  for (const l of logs) {
    const d = l.detalhes || {};
    if (l.acao === ACOES.mlConectar) add(l.em, "autorizacao_concluida", "Conta autorizada pelo seller", "conta");
    else if (l.acao === ACOES.solicitar) add(l.em, "autorizacao_solicitada", `Link de autorização pedido${por(l.user_nome)}`);
    else if (l.acao === ACOES.confirmar && l.status === "sucesso") add(l.em, "identidade_confirmada", `Loja ${d.loja} confirmada${por(l.user_nome)}`);
    else if (l.acao === ACOES.renovar) add(l.em, "administrativa", `${ROTULO_APP[d.app] || "Acesso"}: renovação forçada${por(l.user_nome)}${l.status === "sucesso" ? "" : ", sem sucesso"}`, d.app);
    else if (l.acao === ACOES.gerar && l.status === "negado") add(l.em, "administrativa", `Geração de link recusada${por(l.user_nome)}: ${MOTIVO_RECUSA[d.codigo] || "sem permissão"}`);
    else if (l.acao === ACOES.gerar && l.status === "sucesso" && meli) add(l.em, "autorizacao_iniciada", `Link da conta consultado${por(l.user_nome)}`);
    else if (l.acao === ACOES.correcao && d.operacao === "apply") add(l.em, "administrativa", String(d.conta_destino) === String(conta.id) ? "Vínculo de loja corrigido: esta conta recebeu a loja certa" : "Vínculo de loja corrigido: a loja que estava aqui foi para a conta certa");
  }
  return eventos.sort((a, b) => ms(b.em) - ms(a.em));
}

module.exports = { montarEventos };
