// Estado da integração de uma conta, resumido para os cartões de Clientes e
// Contas. Deriva só da matriz de saúde e das pendências da Central: as duas
// telas leem a mesma regra e não podem discordar sobre a mesma conta.
//
// Mede a integração por API. Planilha, base de custos e cadastro são outras
// perguntas e ficam com a tela de Clientes e Contas.
const { ROTULO_APP, precisaDeAcao } = require("./pendencias");

const FALHA = new Set(["falha_renovacao", "expirado", "renovacao_atrasada", "desconhecido"]);

function estadoDaConta({ conta, analise }) {
  const { situacao, apps, eixos, jornadaSituacao } = analise;
  const { conectados, total } = eixos.cobertura;
  const parcial = conectados > 0 && conectados < total;
  if (situacao === "conflito") return ["conflito_identidade", "Conflito de identidade", "danger"];
  if (jornadaSituacao === "ativa" && eixos.cobertura.estado !== "completa") return ["aguardando_autorizacao", "Aguardando autorização", "info"];
  if (apps.some((a) => a.lojaDivergente)) return ["conflito_identidade", "Conflito de identidade", "danger"];
  if (apps.some((a) => a.estado === "revogado")) return ["autorizacao_revogada", "Autorização revogada", "danger"];
  if (apps.some((a) => FALHA.has(a.estado))) return ["falha_conexao", "Falha de conexão", "danger"];
  if (!conectados) return ["sem_conexao", "Sem conexão", "neutral"];
  if (parcial) return ["parcial", "Parcialmente conectada", "warning"];
  if (eixos.identidade.estado === "nao_verificada" && conta.lojaVinculada) return ["identidade_nao_verificada", "Conectada, identidade não confirmada", "success"];
  return ["conectada", "Conectada", "success"];
}

// prioridade: 2 = algo parou ou a loja está em dúvida, 1 = alguém precisa agir,
// 0 = nada a fazer agora (mesma régua do "precisa de ação" da Central).
function resumirParaCadastro(item) {
  const { conta, analise, pendencias } = item;
  const [code, rotulo, tom] = estadoDaConta(item);
  const acao = pendencias.find(precisaDeAcao) || null;
  const principal = acao || pendencias[0] || null;
  const prioridade = acao ? (acao.severidade === "interrompe" || code === "conflito_identidade" ? 2 : 1) : 0;
  return {
    id: conta.id,
    marketplace: conta.marketplace,
    estado: { code, rotulo, tom },
    // Calculadas no serviço (permissoesDe); a tela só decide o rótulo.
    permissoes: conta.permissoes || { gerarLink: false, suporte: false },
    prioridade,
    progresso: { conectados: analise.eixos.cobertura.conectados, total: analise.eixos.cobertura.total },
    apps: analise.apps.map((a) => ({ app: a.app, rotulo: ROTULO_APP[a.app], conectado: a.conectado, estado: a.estado })),
    lojaVinculada: conta.lojaVinculada || null,
    lojaNome: conta.lojaNome || null,
    identidade: analise.eixos.identidade.estado,
    linkAtivo: analise.jornadaSituacao === "ativa",
    solicitada: Boolean(conta.solicitacao),
    pendencia: principal && { codigo: principal.codigo, titulo: principal.titulo, severidade: principal.severidade, acao: principal.acao, precisaAcao: Boolean(acao) },
  };
}

module.exports = { resumirParaCadastro };
