// server/services/chatIa/tools/reputacao.js
//
// Tool de REPUTAÇÃO da conta do Chat de IA (termômetro 1..5, MercadoLíder,
// reclamações, cancelamentos e atrasos no envio).
//
// Fonte única: `carregarReputacao` do Início (GET /users/{id} do ML, 1 request,
// timeout de 8 s). A leitura é envolvida por `comPrazo` e por um cache em
// memória de módulo (`createFullCache`, 45 min de sucesso / 60 s de erro) com
// single-flight e fallback stale. A comparação com as metas do MercadoLíder
// replica `frontend-react/src/components/inicio/Reputacao.jsx`: `null` não
// vira reprovado (`ok:null`), o termômetro precisa ser `5_green` e a conta
// precisa ter pelo menos 4 meses.

const {
  carregarReputacao,
  LIMITES_MERCADO_LIDER,
} = require("../../inicioService");
const clienteContaService = require("../../clienteContas/clienteContaService");
const mlClient = require("../../../utils/mlClient");
const { createFullCache } = require("../../full/fullCache");
const { comPrazo } = require("../../../utils/comPrazo");
const { numeroOuNull, inteiroOuNull, dataIsoOuNull } = require("../saida");
const { contaParaModelo } = require("../autorizacaoChat");

const PRAZO_REPUTACAO_MS = 25000;
const AVISO_FIXO = "Taxas oficiais do Mercado Livre; reclamações excluídas por proteção não são mostradas.";

const NIVEL_ROTULO = {
  "1_red": "Vermelho",
  "2_orange": "Laranja",
  "3_yellow": "Amarelo",
  "4_light_green": "Verde-claro",
  "5_green": "Verde",
};

function criarCacheReputacao() {
  return createFullCache({ successTtlMs: 45 * 60 * 1000, errorTtlMs: 60 * 1000 });
}

let cacheReputacao = criarCacheReputacao();

function agoraDe(deps) {
  const bruto = deps && typeof deps.agora === "function" ? deps.agora() : deps && deps.agora;
  if (bruto === undefined || bruto === null) return new Date();
  const valor = bruto instanceof Date ? bruto : new Date(bruto);
  return Number.isNaN(valor.getTime()) ? new Date() : valor;
}

// Meses inteiros entre o cadastro e agora — mesma conta do frontend
// (`Reputacao.jsx`, mesesDeConta): se o dia atual é anterior ao do cadastro,
// o mês corrente ainda não conta.
function mesesDeConta(desde, agora) {
  if (!desde) return null;
  const d = new Date(desde);
  if (Number.isNaN(d.getTime())) return null;
  return (agora.getUTCFullYear() - d.getUTCFullYear()) * 12
    + (agora.getUTCMonth() - d.getUTCMonth())
    - (agora.getUTCDate() < d.getUTCDate() ? 1 : 0);
}

function metricaPublica(m) {
  return {
    taxaPct: numeroOuNull(m && m.taxaPct, 4),
    quantidade: inteiroOuNull(m && m.quantidade),
  };
}

function montarRequisitos({ nivel, metricas, contaDesde, agora }) {
  const L = LIMITES_MERCADO_LIDER;
  const meses = contaDesde ? mesesDeConta(contaDesde, agora) : null;
  const abaixo = (valor, limite) => (valor === null ? null : valor < limite);
  return [
    {
      requisito: "Termômetro verde",
      valor: nivel || null,
      limite: "5_green",
      ok: nivel ? nivel === "5_green" : null,
    },
    {
      requisito: "Reclamações",
      valor: metricas.reclamacoes.taxaPct,
      limite: L.reclamacoesPct,
      ok: abaixo(metricas.reclamacoes.taxaPct, L.reclamacoesPct),
    },
    {
      requisito: "Cancelamentos",
      valor: metricas.cancelamentos.taxaPct,
      limite: L.cancelamentosPct,
      ok: abaixo(metricas.cancelamentos.taxaPct, L.cancelamentosPct),
    },
    {
      requisito: "Atrasos no envio",
      valor: metricas.atrasos.taxaPct,
      limite: L.atrasosPct,
      ok: abaixo(metricas.atrasos.taxaPct, L.atrasosPct),
    },
    {
      requisito: "Meses de conta",
      valor: meses,
      limite: L.mesesDeConta,
      ok: meses === null ? null : meses >= L.mesesDeConta,
    },
  ];
}

function montarSaida(dados, { conta, agora }) {
  const nivel = dados.nivel || null;
  const metricas = {
    reclamacoes: metricaPublica(dados.reclamacoes),
    cancelamentos: metricaPublica(dados.cancelamentos),
    atrasos: metricaPublica(dados.atrasos),
  };
  const contaDesde = dados.contaDesde || null;
  const lidaEm = dataIsoOuNull(dados.lidaEm) || agora.toISOString();
  return {
    conta: contaParaModelo(conta),
    nivel,
    nivelRotulo: nivel ? (NIVEL_ROTULO[nivel] || null) : null,
    mercadoLider: dados.mercadoLider || null,
    periodoDias: inteiroOuNull(dados.periodoDias),
    vendasPeriodo: inteiroOuNull(dados.vendasPeriodo),
    contaDesde,
    mesesDeConta: contaDesde ? mesesDeConta(contaDesde, agora) : null,
    metricas,
    requisitos: montarRequisitos({ nivel, metricas, contaDesde, agora }),
    lidaEm,
    fonte: "ml_ao_vivo",
    avisos: [AVISO_FIXO],
  };
}

function montarLoader(deps) {
  if (typeof deps.carregarReputacao === "function") return deps.carregarReputacao;
  const resolveMarketplaceAccountContext = deps.resolveMarketplaceAccountContext
    || clienteContaService.resolveMarketplaceAccountContext;
  const mlFetch = deps.mlFetch || mlClient.mlFetch;
  return (entrada) => carregarReputacao(entrada, { resolveMarketplaceAccountContext, mlFetch });
}

async function executarReputacao({ cliente, conta }, deps) {
  const agora = agoraDe(deps);
  const loader = montarLoader(deps);
  const prazoMs = Number.isFinite(deps.prazoReputacaoMs) ? deps.prazoReputacaoMs : PRAZO_REPUTACAO_MS;
  const chave = `rep:${conta.id}`;

  let resultado;
  try {
    resultado = await cacheReputacao.getOrLoad(chave, async () => {
      const dados = await comPrazo(
        Promise.resolve().then(() => loader({ cliente, conta })),
        prazoMs,
        { code: "REPUTACAO_PRAZO_EXCEDIDO" }
      );
      if (!dados || typeof dados !== "object") {
        const erro = new Error("Reputação indisponível.");
        erro.motivoReputacao = "O Mercado Livre não devolveu a reputação da conta.";
        throw erro;
      }
      return { value: dados };
    });
  } catch (err) {
    return {
      disponivel: false,
      conta: contaParaModelo(conta),
      motivo: err?.motivoReputacao || "Não foi possível obter a reputação da conta agora.",
      avisos: [AVISO_FIXO],
      frescor: { lidaEm: null, fonte: "indisponivel", cache: false, stale: false },
    };
  }

  const saida = montarSaida(resultado.value, { conta, agora });
  const daMemoria = resultado.source !== "load" && resultado.source !== "reload";
  saida.fonte = daMemoria || resultado.isError ? "cache" : "ml_ao_vivo";
  if (resultado.isError) {
    saida.avisos = [...saida.avisos, "Não foi possível atualizar agora; exibindo a última leitura em cache."];
  }
  saida.frescor = {
    lidaEm: saida.lidaEm,
    fonte: saida.fonte,
    cache: saida.fonte === "cache",
    stale: !!resultado.isError,
  };
  return saida;
}

const definicoes = [
  {
    nome: "reputacao_conta",
    descricao:
      "Reputação de UMA conta do Mercado Livre: termômetro (nível 1 a 5), selo MercadoLíder, reclamações, cancelamentos e atrasos no envio, com a comparação às metas do MercadoLíder. "
      + "Fonte: GET /users/{id} do Mercado Livre ao vivo, com cache em memória de 45 min. "
      + "As taxas são oficiais do ML; reclamações excluídas por proteção não são mostradas. null = dado ausente (nunca 0).",
    escopo: "conta_obrigatoria",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        cliente: { type: "string", minLength: 1, maxLength: 80, description: "slug do cliente" },
        contaId: { type: "integer", minimum: 1, description: "índice ESTÁVEL da conta MELI (posição por id; pode ter buracos); enviar junto com contaNome" },
        contaNome: { type: "string", minLength: 1, maxLength: 120, description: "nome exibido da conta; enviar sempre junto do contaId (o servidor confere)" },
      },
      required: ["cliente"],
    },
    executar: executarReputacao,
  },
];

Object.defineProperty(definicoes, "_resetarCaches", {
  enumerable: false,
  value: () => { cacheReputacao = criarCacheReputacao(); },
});

module.exports = definicoes;
