// frontend-react/vite.entries.js
//
// F3.1 — fonte única de verdade das "ilhas" React do Portal (MASTER_SPEC
// §19.3/§F3.1). Antes desta unidade existiam DOIS arquivos de config
// paralelos (vite.config.js para Cliente 360, vite.full.config.js para a
// Central de Gestão Full) com a mesma estrutura copiada — o risco real que
// isso cria não é técnico, é humano: alguém ajusta uma decisão de build
// (proxy, publicDir, base) numa das duas e esquece a outra, e as ilhas
// divergem em silêncio.
//
// A consolidação NÃO virou "um Rollup input com várias entradas": um build
// multi-entrada de verdade faz o Rollup extrair código genuinamente
// compartilhado (React/ReactDOM, utils/dates.js etc.) num chunk à parte
// usado por mais de uma ilha — comprovado numa sondagem de build antes desta
// unidade (chunk _shared de ~147KB). Isso quebraria o isolamento estrito por
// entrada (cada ilha só depende dos seus próprios arquivos, nunca de um
// asset de outra) — propriedade que o time pediu para preservar
// explicitamente. Rollup não tem uma flag suportada para desligar essa
// extração automática mantendo tudo numa única invocação.
//
// A solução adotada: UMA fonte de configuração (este arquivo + vite.config.js),
// mas o Rollup roda uma vez POR ilha — exatamente como antes (2 invocações
// viram N invocações, uma por entrada aqui registrada), só que dirigido por
// um único `npm run build` e sem nenhuma decisão duplicada entre arquivos.
// Isolamento binário idêntico ao pré-F3.1 (bit a bit, mesmo hash de conteúdo
// para Cliente 360 e Full Gestão — validado nesta unidade).
//
// Para adicionar uma nova ilha (Visão — F3.2, Financeiro — F4.1): acrescentar
// uma entrada aqui, um script `build:<nome>`/`dev:<nome>` no package.json, e
// nada mais precisa mudar.

export const ENTRIES = {
  "cliente-360-react": {
    html: "cliente-360-react.html",
    assetsDir: "assets/cliente-360-react",
    port: 5181,
    // Prefixos do Express que esta ilha precisa em dev (server/index.js).
    apiRoutes: ["/operacao", "/auth", "/ads", "/fechamentos", "/clientes", "/health"],
  },
  "full-gestao": {
    html: "full-gestao.html",
    assetsDir: "assets/full-gestao",
    port: 5182,
    apiRoutes: ["/operacao", "/auth", "/ads", "/fechamentos", "/clientes", "/base-vinculos", "/health"],
  },
  // F3.2 — Visão: primeira ilha React integrada ao Shell V3 (vf-context/
  // vf-shell), não ao layout.js legado. Ver src/hooks/useVfContext.js.
  visao: {
    html: "visao.html",
    assetsDir: "assets/visao",
    port: 5183,
    apiRoutes: ["/operacao", "/auth", "/health"],
  },
  // F4.1 — Financeiro (leitura). Nome deliberadamente `financeiro-v3.html`,
  // NÃO `financeiro.html`: já existe uma ferramenta legada nesse nome
  // (upload/processamento real de fechamento, `Portal/financeiro.js`) e o
  // MASTER_SPEC pede que o módulo novo rode em PARALELO ao antigo antes de
  // qualquer cutover (risco alto — "é dinheiro"). O item "Financeiro" da
  // sidebar continua apontando para o legado até uma decisão explícita de
  // trocar a rota (fora desta unidade).
  financeiro: {
    html: "financeiro-v3.html",
    assetsDir: "assets/financeiro-v3",
    port: 5184,
    apiRoutes: ["/financeiro", "/operacao", "/auth", "/health"],
  },
  // FASE 1 (Projeto_cliente360) — fundação da nova Cliente 360 V3, sobre o
  // mesmo Shell V3 da Visão (vf-context/vf-shell) — ver
  // src/hooks/useCliente360V3.js. Coexiste com Cliente 360 V1
  // (cliente-360.html, vanilla) e V2 (cliente-360-react.html, entrada
  // "cliente-360-react" acima) — nenhuma das duas é tocada.
  "cliente-360-v3": {
    html: "cliente-360-v3.html",
    assetsDir: "assets/cliente-360-v3",
    port: 5185,
    apiRoutes: ["/operacao", "/auth", "/health"],
  },
  // Painel de Controle de Contas por Squad — carteira agrupada por Squad,
  // hierarquia Cliente → Mês → Semana. Escopo GLOBAL (como "visao" é escopo
  // "account"): não depende de Cliente+Operação escolhidos no Shell, lê sua
  // própria carteira via GET /painel-contas (ver Auditoria
  // Painel_Controle_Contas_Squads).
  "painel-contas": {
    html: "painel-contas.html",
    assetsDir: "assets/painel-contas",
    port: 5186,
    apiRoutes: ["/painel-contas", "/squads", "/auth", "/health"],
  },
  // Central de Integrações — escopo GLOBAL como o Painel de Contas. Só aparece
  // no menu com CENTRAL_INTEGRACOES_ENABLED no servidor (GET /integracoes/config).
  "central-integracoes": {
    html: "central-integracoes.html",
    assetsDir: "assets/central-integracoes",
    port: 5188,
    apiRoutes: ["/integracoes", "/me", "/auth", "/health"],
  },
  // Assistente IA — ilha carregada sob demanda pelo shell (não tem link de
  // navegação próprio; ver Portal/vf-shell.js). O bundle gera
  // Portal/chat-ia.html, usado pelo loader apenas para descobrir os nomes
  // hasheados dos assets.
  "chat-ia": {
    html: "chat-ia.html",
    assetsDir: "assets/chat-ia",
    port: 5187,
    apiRoutes: ["/chat-ia", "/me", "/auth", "/health"],
  },
};

export function resolveEntry(mode) {
  const entry = ENTRIES[mode];
  if (!entry) {
    const validos = Object.keys(ENTRIES).join(", ");
    throw new Error(
      `vite.entries.js: modo "${mode}" não é uma ilha conhecida. Use --mode <${validos}> (ver package.json).`
    );
  }
  return entry;
}
