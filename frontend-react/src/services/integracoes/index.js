// Fonte de dados da Central: GET/POST /integracoes (server/routes/centralIntegracoesRoutes.js).
//
// Perfil, carteira, saúde e pendências vêm do servidor. Aqui não há regra nem
// dado de reserva: se a API falha, a tela mostra a falha.
import { API_BASE, requisitar } from "../apiClient.js";

const LIMITE = 500; // teto do servidor
const PRAZO_MS = 30_000;

export class ErroIntegracao extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "ErroIntegracao";
    this.code = code;
    this.status = status;
  }
}

async function chamar(caminho, opcoes = {}) {
  try {
    const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(PRAZO_MS) : undefined;
    return await requisitar(`/integracoes${caminho}`, { signal, ...opcoes });
  } catch (e) {
    throw new ErroIntegracao(e.codigoServidor || (e.status ? "FALHA" : "REDE"), e.mensagemServidor || e.message, e.status || 0);
  }
}
const agir = (contaId, acao, body = {}) => chamar(`/contas/${contaId}/${acao}`, { metodo: "POST", body });

// O servidor manda cada capacidade como { id, estado }; rótulo e nota vêm uma
// vez só, no catálogo.
function completar(item, catalogo) {
  const porId = new Map((catalogo[item.conta.marketplace] || []).map((c) => [c.id, c]));
  return { ...item, analise: { ...item.analise, capacidades: item.analise.capacidades.map((c) => ({ ...porId.get(c.id), ...c })) } };
}

export const integracoesApi = {
  async carregar() {
    const primeira = await chamar("/contas", { params: { limite: LIMITE } });
    const itens = [...primeira.itens];
    for (let pagina = 2; pagina <= primeira.paginacao.paginas; pagina++) itens.push(...(await chamar("/contas", { params: { limite: LIMITE, pagina } })).itens);
    return { ...primeira, itens: itens.map((i) => completar(i, primeira.catalogo)) };
  },
  async obterConta(contaId) {
    const r = await chamar(`/contas/${contaId}`);
    return completar(r.item, r.catalogo);
  },
  historico: async (contaId = null) => (await chamar(contaId ? `/contas/${contaId}/historico` : "/historico")).eventos,
  validarLoja: (contaId, shopId) => agir(contaId, "loja/validar", { shopId }),
  async gerarAutorizacao(contaId, { apps, shopIdEsperado, validadeHoras, confirmarSubstituicao }) {
    const r = await agir(contaId, "autorizacao", { apps, shopIdEsperado, validadeHoras, confirmarSubstituicao });
    return { link: r.link || `${API_BASE}${r.caminho}`, jornada: r.jornada, substituiu: r.substituiu };
  },
  revogarAutorizacao: (contaId) => agir(contaId, "autorizacao/revogar"),
  solicitarAutorizacao: (contaId, shopIdEsperado) => agir(contaId, "solicitacao", { shopIdEsperado }),
  renovarApp: (contaId, app) => agir(contaId, `apps/${app}/renovar`),
  confirmarIdentidade: (contaId, loja) => agir(contaId, "identidade/confirmar", { loja }),
};
