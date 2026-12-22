// CENTRAL_INTEGRACOES_ENABLED: só "true" explícito liga a Central de
// Integrações (menu, página e rotas). Ausente = desligada. Lida a cada chamada:
// desligar a variável tira a tela do ar sem mudar código nem dados.
const { enabled } = require("./clientesUnificacao");

const centralIntegracoesHabilitada = (env = process.env) => enabled(env.CENTRAL_INTEGRACOES_ENABLED);

// CENTRAL_INTEGRACOES_GESTOR_LINKS: "false" tira dos gestores a geração de
// links sem desligar a Central (volta ao "Solicitar autorização"). Ausente =
// liberado, mas só existe com a Central ligada: as rotas dela dão 404 antes.
const gestorGeraLinks = (env = process.env) => String(env.CENTRAL_INTEGRACOES_GESTOR_LINKS ?? "").trim().toLowerCase() !== "false";

module.exports = { centralIntegracoesHabilitada, gestorGeraLinks };
