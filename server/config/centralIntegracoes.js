// CENTRAL_INTEGRACOES_ENABLED: só "true" explícito liga a Central de
// Integrações (menu, página e rotas). Ausente = desligada. Lida a cada chamada:
// desligar a variável tira a tela do ar sem mudar código nem dados.
const { enabled } = require("./clientesUnificacao");

const centralIntegracoesHabilitada = (env = process.env) => enabled(env.CENTRAL_INTEGRACOES_ENABLED);

module.exports = { centralIntegracoesHabilitada };
