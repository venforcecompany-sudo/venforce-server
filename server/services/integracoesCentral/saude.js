// Matriz de saúde de uma conta de marketplace. Funções puras e determinísticas:
// não leem banco, relógio nem ambiente.
//
// Quatro perguntas separadas, porque uma não responde a outra:
//   tecnica     os acessos concedidos estão sendo renovados?
//   identidade  há prova de que a loja conectada é a loja desta conta?
//   cobertura   quantas das autorizações esperadas existem?
//   operacao    quais funções do Portal conseguem trabalhar agora?
// `situacao` é o resumo excludente dos indicadores.
//
// Shopee: a base é classificarApp da jornada unificada (mesma regra que decide
// o que o link pede ao lojista). Aqui só se acrescenta a leitura do worker.
const { classificarApp: classificarNaJornada, REFRESH_TOKEN_VALIDADE_MS } = require("../shopee/shopeeAutorizacaoJornada");
const { MARGEM_REFRESH_MS } = require("../shopee/shopeeGrantService");
const { CAPACIDADES } = require("./capacidades");

const MIN = 60_000;
const APPS = Object.freeze({ shopee: Object.freeze(["erp", "marketing", "produto"]), meli: Object.freeze(["conta"]) });

// Quando cada worker renova: começa `margem` antes de vencer, uma vez por
// `ciclo`. Depois de dois ciclos dentro da janela sem renovar, está atrasado.
// Shopee: shopeeGrantService (margem) + ciclo de 10 min. ML: utils/tokenRefreshWorker.js.
const WORKER = Object.freeze({
  shopee: { margem: MARGEM_REFRESH_MS, ciclo: 10 * MIN, espera: 15 * MIN },
  meli: { margem: 10 * MIN, ciclo: 5 * MIN, espera: 5 * MIN },
});

// A Shopee responde isto quando o lojista (ou a própria Shopee) desfez a ligação
// da loja com o aplicativo: insistir na renovação não resolve.
const LOJA_DESVINCULADA = /:shop_no_linked\b/i;
const ML_EXIGE_SELLER = new Set(["blocked", "invalid"]);

const ms = (v) => (v ? new Date(v).getTime() || 0 : 0);

function renovacao(conta, grant, agora, cfg, { falhando }) {
  const w = WORKER[conta.marketplace];
  const inicio = ms(grant.expiraEm) - w.margem;
  const atrasada = !grant.expiraEm || agora > inicio + 2 * w.ciclo;
  const ligado = conta.marketplace === "shopee" ? cfg.workerShopee : cfg.workerMl;
  let proxima = null;
  if (ligado) {
    if (falhando) {
      const quando = ms(grant.proximaTentativaEm) || ms(grant.ultimaTentativaEm) + w.espera;
      proxima = { inicio: Math.max(quando, agora), fim: Math.max(quando, agora) + w.ciclo };
    } else if (atrasada) proxima = { inicio: agora, fim: agora + w.ciclo };
    else proxima = { inicio, fim: inicio + w.ciclo };
  }
  return { atrasada, naJanela: agora >= inicio, proxima };
}

const sem = (estado, motivo, extra = {}) => ({ estado, motivo, conectado: false, utilizavel: false, exigeSeller: true, proxima: null, linkUnificado: true, ...extra });

function classificarApp(conta, grant, { agora, cfg }) {
  if (!grant) return sem("sem_autorizacao", "SEM_GRANT");
  const shopee = conta.marketplace === "shopee";
  const acessoValido = ms(grant.expiraEm) > agora;
  let r;

  if (shopee) {
    const base = classificarNaJornada({
      configurado: true, now: agora,
      grant: { status: grant.status, refreshTokenPresente: grant.refreshTokenPresente, ultimoErroRefresh: grant.ultimoErroRefresh, autorizadoEm: grant.autorizadoEm, ultimoRefreshEm: grant.ultimoRefreshEm, expirado: !acessoValido },
    });
    if (base.estado === "reautorizar") {
      const estado = { GRANT_REVOGADO: "revogado", REFRESH_TOKEN_VENCIDO: "expirado" }[base.motivo] || "falha_renovacao";
      // Renovação recusada não derruba o acesso em curso: ele vale até vencer.
      r = sem(estado, base.motivo, { utilizavel: base.motivo === "REFRESH_RECUSADO" && acessoValido });
    } else if (LOJA_DESVINCULADA.test(String(grant.ultimoErroRefresh || ""))) {
      // A jornada ainda conta este app como conectado e pularia a etapa dele.
      r = sem("falha_renovacao", "LOJA_DESVINCULADA", { utilizavel: acessoValido, linkUnificado: false });
    }
  } else if (grant.status === "revoked") r = sem("revogado", "GRANT_REVOGADO");
  else if (ML_EXIGE_SELLER.has(grant.status)) r = sem("falha_renovacao", "ACESSO_BLOQUEADO");
  else if (!grant.refreshTokenPresente) r = sem("falha_renovacao", "SEM_REFRESH_TOKEN");
  else if (!["valid", "error"].includes(grant.status)) r = sem("desconhecido", "STATUS_DESCONHECIDO", { exigeSeller: false });

  if (!r) {
    const falhando = shopee ? Boolean(grant.ultimoErroRefresh) : grant.status === "error" || grant.falhasRefresh > 0;
    const { atrasada, naJanela, proxima } = renovacao(conta, grant, agora, cfg, { falhando });
    const vivo = { conectado: true, utilizavel: acessoValido, exigeSeller: false, proxima, linkUnificado: true };
    if (falhando) r = { estado: "falha_renovacao", motivo: "FALHA_PASSAGEIRA", ...vivo };
    else if (atrasada) r = { estado: "renovacao_atrasada", motivo: acessoValido ? "JANELA_PERDIDA" : "ACESSO_VENCIDO", ...vivo };
    else if (naJanela) r = { estado: "renovacao_proxima", motivo: "NA_JANELA", ...vivo };
    else if (!grant.ultimoRefreshEm) r = { estado: "aguardando_refresh", motivo: "SEM_REFRESH_AINDA", ...vivo };
    else r = { estado: "conectado", motivo: null, ...vivo };
  }

  // Autorização de outra loja: o servidor não serve dado dela para esta conta.
  const lojaDivergente = Boolean(conta.lojaVinculada && grant.lojaId && String(grant.lojaId) !== String(conta.lojaVinculada));
  return lojaDivergente ? { ...r, lojaDivergente, conectado: false, utilizavel: false } : { ...r, lojaDivergente };
}

// Situação da jornada pelo relógio: o servidor só marca "expirada" na leitura.
function situacaoJornada(j, agora) {
  if (!j) return null;
  return j.status === "ativa" && ms(j.expiraEm) <= agora ? "expirada" : j.status;
}

// Última autorização RECUSADA por causa da loja que nada posterior resolveu
// (nova autorização, correção de vínculo ou confirmação da loja).
function conflitoAberto(conta) {
  const ultimo = [...(conta.conflitos || [])].sort((a, b) => ms(b.em) - ms(a.em))[0];
  if (!ultimo) return null;
  const resolvido = Math.max(0, ms(conta.correcaoEm), ms(conta.verificacao?.em), ...Object.values(conta.grants).filter((g) => g.status === "active" || g.status === "valid").map((g) => ms(g.autorizadoEm)));
  return resolvido > ms(ultimo.em) ? null : ultimo;
}

const COM_FALHA = new Set(["falha_renovacao", "revogado", "expirado", "renovacao_atrasada", "desconhecido"]);

function classificarConta(conta, { agora, cfg }) {
  const apps = APPS[conta.marketplace].map((app) => {
    const grant = conta.grants[app] || null;
    return { app, grant, ...classificarApp(conta, grant, { agora, cfg }) };
  });
  const porApp = Object.fromEntries(apps.map((a) => [a.app, a]));
  const comGrant = apps.filter((a) => a.grant);
  const falhas = comGrant.filter((a) => COM_FALHA.has(a.estado) || a.lojaDivergente);
  const tecnica = !comGrant.length ? "sem_conexao" : !falhas.length ? "ok" : apps.some((a) => a.utilizavel) ? "atencao" : "falha";

  const jornadaSituacao = situacaoJornada(conta.jornada, agora);
  const conflito = conflitoAberto(conta);
  const divergente = apps.some((a) => a.lojaDivergente);
  const identidade = divergente ? "divergente"
    : !conta.lojaVinculada ? (jornadaSituacao === "ativa" && conta.jornada.shopIdEsperado ? "em_confirmacao" : "sem_vinculo")
    : conta.verificacao ? "verificada" : "nao_verificada";

  const conectados = apps.filter((a) => a.conectado).length;
  const cobertura = conectados === apps.length ? "completa" : conectados ? "parcial" : "nenhuma";

  const capacidades = CAPACIDADES[conta.marketplace].map(({ desligada, ...c }) => ({
    ...c, estado: !c.app ? "nao_verificada" : desligada && desligada(cfg, conta) ? "desligada" : porApp[c.app].utilizavel ? "disponivel" : "indisponivel",
  }));
  const contar = (e) => capacidades.filter((c) => c.estado === e).length;
  const disponiveis = contar("disponivel"), indisponiveis = contar("indisponivel");
  const operacao = !disponiveis && !indisponiveis ? "nao_verificada" : !indisponiveis ? "disponivel" : disponiveis ? "parcial" : "indisponivel";

  // Tentativa recusada só vira situação da conta quando ela ainda não tem loja:
  // com loja vinculada, a recusa protegeu um vínculo que segue valendo.
  let situacao = "operacional";
  if (divergente || (conflito && !conta.lojaVinculada)) situacao = "conflito";
  else if (jornadaSituacao === "ativa" && cobertura !== "completa") situacao = "aguardando";
  else if (!conectados || operacao === "indisponivel") situacao = "desconectada";
  else if (tecnica !== "ok" || cobertura !== "completa") situacao = "restricao";

  return {
    situacao, apps, capacidades, conflito, jornadaSituacao,
    eixos: {
      tecnica: { estado: tecnica, falhas: falhas.map((a) => a.app) },
      identidade: { estado: identidade },
      cobertura: { estado: cobertura, conectados, total: apps.length, faltando: apps.filter((a) => !a.conectado).map((a) => a.app) },
      operacao: { estado: operacao, disponiveis, indisponiveis, naoVerificadas: contar("nao_verificada"), desligadas: contar("desligada") },
    },
  };
}

module.exports = { APPS, WORKER, REFRESH_TOKEN_VALIDADE_MS, classificarConta, classificarApp, situacaoJornada, conflitoAberto };
