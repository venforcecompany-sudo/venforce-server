// Central de Integrações — vocabulário da tela.
//
// Só rótulos e listas. Nenhuma regra e nenhum dado: a matriz de saúde e as
// pendências vêm prontas do servidor (server/services/integracoesCentral). Os nomes de app seguem o CHECK de shopee_grants.app
// ('marketing','erp','produto'), na ordem em que a jornada unificada pede as
// autorizações (server/services/shopee/shopeeAutorizacaoJornada.js, PRIORIDADE).

export const APPS_SHOPEE = Object.freeze(["erp", "marketing", "produto"]);
// O Mercado Livre tem UMA autorização por conta; "conta" é a chave desse grant.
export const APPS_MELI = Object.freeze(["conta"]);

export const MARKETPLACES = Object.freeze({
  meli: { rotulo: "Mercado Livre", icone: "./assets/marketplaces/mercado-livre.svg", rotuloLoja: "ID do vendedor", disponivel: true },
  shopee: { rotulo: "Shopee", icone: "./assets/marketplaces/shopee.svg", rotuloLoja: "Shop ID", disponivel: true },
  // Existe só o callback público no servidor; não há grant nem conta TikTok na fundação de contas.
  tiktok: { rotulo: "TikTok Shop", icone: "./assets/marketplaces/tiktok-shop.svg", rotuloLoja: "Shop ID", disponivel: false },
});

export const APPS = Object.freeze({
  erp: { rotulo: "ERP", descricao: "Pedidos e financeiro" },
  marketing: { rotulo: "Marketing", descricao: "Promoções e marketing" },
  produto: { rotulo: "Product", descricao: "Catálogo de produtos" },
  conta: { rotulo: "Autorização da conta", curto: "Conta", descricao: "Acesso único, válido para todos os recursos do Mercado Livre" },
});

export function appsDoMarketplace(marketplace) {
  if (marketplace === "shopee") return APPS_SHOPEE;
  if (marketplace === "meli") return APPS_MELI;
  return [];
}

export const ESTADO_APP = Object.freeze({
  conectado: { rotulo: "Conectado", tom: "success" },
  aguardando_refresh: { rotulo: "Conectado, 1ª renovação pendente", curto: "1ª renovação pendente", tom: "info" },
  renovacao_proxima: { rotulo: "Conectado, renovando agora", tom: "success" },
  renovacao_atrasada: { rotulo: "Renovação atrasada", tom: "warning" },
  falha_renovacao: { rotulo: "Falha na renovação", tom: "danger" },
  expirado: { rotulo: "Expirado", tom: "danger" },
  revogado: { rotulo: "Revogado", tom: "danger" },
  sem_autorizacao: { rotulo: "Não autorizado", tom: "empty" },
  desconhecido: { rotulo: "Estado desconhecido", tom: "warning" },
});

export const MOTIVO_APP = Object.freeze({
  SEM_GRANT: "Nunca autorizado",
  GRANT_REVOGADO: "Acesso revogado",
  SEM_REFRESH_TOKEN: "Sem chave de renovação",
  REFRESH_RECUSADO: "Renovação recusada; exige nova autorização",
  REFRESH_TOKEN_VENCIDO: "Mais de 30 dias sem renovar",
  LOJA_DESVINCULADA: "A loja foi desligada do aplicativo na Shopee",
  ACESSO_BLOQUEADO: "Acesso bloqueado pelo marketplace",
  FALHA_PASSAGEIRA: "A última tentativa falhou; o sistema tenta de novo",
  JANELA_PERDIDA: "Não renovou na janela prevista",
  ACESSO_VENCIDO: "Acesso vencido, aguardando o próximo ciclo",
  NA_JANELA: "Dentro da janela normal de renovação",
  SEM_REFRESH_AINDA: "Autorização recente; a renovação ainda não era devida",
  STATUS_DESCONHECIDO: "Estado gravado que a Central não reconhece",
});

// Ordem = ordem dos indicadores. As situações são excludentes: somadas, dão o
// total de contas.
export const SITUACOES = Object.freeze({
  operacional: { rotulo: "Operacional", plural: "Operacionais", tom: "success" },
  restricao: { rotulo: "Com restrições", plural: "Com restrições", tom: "warning" },
  desconectada: { rotulo: "Desconectada", plural: "Desconectadas", tom: "danger" },
  aguardando: { rotulo: "Aguardando autorização", plural: "Aguardando autorização", tom: "info" },
  conflito: { rotulo: "Conflito de identidade", plural: "Conflitos de identidade", tom: "danger" },
});

export const EIXO_TECNICA = Object.freeze({
  ok: { rotulo: "Sem falhas", tom: "success" },
  atencao: { rotulo: "Falha parcial", tom: "warning" },
  falha: { rotulo: "Sem acesso", tom: "danger" },
  sem_conexao: { rotulo: "Sem conexão", tom: "empty" },
});

// "Não verificada" é ausência de prova, não erro: tom neutro.
export const EIXO_IDENTIDADE = Object.freeze({
  verificada: { rotulo: "Verificada", tom: "success" },
  nao_verificada: { rotulo: "Não verificada", tom: "empty" },
  em_confirmacao: { rotulo: "Aguardando confirmação", tom: "info" },
  divergente: { rotulo: "Divergente", tom: "danger" },
  sem_vinculo: { rotulo: "Sem loja vinculada", tom: "empty" },
});

export const EIXO_OPERACAO = Object.freeze({
  disponivel: { rotulo: "Disponível", tom: "success" },
  parcial: { rotulo: "Parcial", tom: "warning" },
  indisponivel: { rotulo: "Indisponível", tom: "danger" },
  nao_verificada: { rotulo: "Não verificada", tom: "empty" },
});

export const ESTADO_CAPACIDADE = Object.freeze({
  disponivel: { rotulo: "Disponível", tom: "success" },
  indisponivel: { rotulo: "Indisponível", tom: "danger" },
  desligada: { rotulo: "Desligada no Portal", tom: "empty" },
  nao_verificada: { rotulo: "Não verificada", tom: "empty" },
});

export const SEVERIDADES = Object.freeze({
  interrompe: { ordem: 0, rotulo: "Interrompe a operação", tom: "danger", descricao: "Uma função que trabalhava nesta conta está parada." },
  risco: { ordem: 1, rotulo: "Em risco", tom: "warning", descricao: "Ainda funciona, mas pode parar ou exige decidir qual é a loja certa." },
  cobertura: { ordem: 2, rotulo: "Cobertura incompleta", tom: "neutral", descricao: "Falta uma autorização que ainda não existiu. Nada parou." },
  conferir: { ordem: 3, rotulo: "A conferir", tom: "neutral", descricao: "Tudo funciona; falta registrar que a loja é a certa." },
  acompanhar: { ordem: 4, rotulo: "Só acompanhar", tom: "info", descricao: "O sistema resolve sozinho; nenhuma ação necessária." },
});

export const RESPONSAVEIS = Object.freeze({
  administracao: "Administração",
  gestor: "Gestor da conta",
  seller: "Seller",
  sistema: "Sistema, automático",
});

export const TIPOS_PENDENCIA = Object.freeze({
  conflito: "Conflito de identidade",
  sem_conexao: "Conta desconectada",
  app_desconectado: "Aplicativo desconectado",
  falha_refresh: "Falha de renovação",
  seller_pendente: "Seller não concluiu",
  link_expirado: "Link expirado",
  identidade_nao_verificada: "Identidade não verificada",
  primeiro_refresh: "Primeiro refresh",
});

export const TIPOS_EVENTO = Object.freeze({
  autorizacao_iniciada: { rotulo: "Autorização iniciada", tom: "info" },
  autorizacao_solicitada: { rotulo: "Autorização solicitada", tom: "info" },
  autorizacao_concluida: { rotulo: "Autorização concluída", tom: "success" },
  renovacao: { rotulo: "Renovação", tom: "neutral" },
  falha: { rotulo: "Falha de renovação", tom: "danger" },
  conflito: { rotulo: "Conflito de identidade", tom: "danger" },
  link_expirado: { rotulo: "Link expirado", tom: "warning" },
  link_revogado: { rotulo: "Link cancelado", tom: "warning" },
  recuperacao: { rotulo: "Conexão recuperada", tom: "success" },
  identidade_confirmada: { rotulo: "Identidade confirmada", tom: "success" },
  administrativa: { rotulo: "Ação administrativa", tom: "neutral" },
});
