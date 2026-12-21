import { RESPONSAVEIS } from "../../utils/integracoes/modelo.js";

// Próxima ação de uma pendência, conforme o perfil. O gestor não gera link:
// as rotas da jornada são requireAdmin no servidor.
export function rotuloAcao(pendencia, conta, perfil) {
  switch (pendencia.acao) {
    case "gerar_link":
      if (perfil === "gestor") return conta.solicitacao ? "Ver solicitação" : "Solicitar autorização";
      return conta.solicitacao ? "Atender solicitação" : conta.jornada ? "Gerar novo link" : "Gerar link";
    case "acompanhar_link": return "Acompanhar link";
    case "revisar_vinculo": return "Revisar vínculo";
    case "confirmar_identidade": return "Confirmar loja";
    case "ver_falha": return "Ver falha";
    default: return "Ver previsão";
  }
}

// O link unificado pede de novo pelo menos um dos acessos que faltam?
export const linkResolve = (analise) => analise.apps.some((a) => a.exigeSeller && a.linkUnificado);

export function perguntaAoSeller(conta) {
  return `Olá! Só para confirmar: qual é o ${conta.marketplace === "meli" ? "ID do vendedor no Mercado Livre" : "Shop ID da loja Shopee"} da operação ${conta.cliente.nome} (${conta.nome})?${conta.lojaVinculada ? ` Hoje temos ${conta.lojaVinculada}.` : ""}`;
}

// Quem age, visto por quem está olhando: para o gestor, pedir o link e confirmar
// a loja são passos dele.
export function rotuloResponsavel(pendencia, conta, perfil) {
  const doGestor = pendencia.responsavel === "gestor" || (pendencia.acao === "gerar_link" && !conta.solicitacao);
  return perfil === "gestor" && doGestor ? "Você" : RESPONSAVEIS[pendencia.responsavel];
}
