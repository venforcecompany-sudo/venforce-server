// frontend-react/src/hooks/chatIaArmazenamento.js
//
// Persistência de sessão do Assistente IA em `sessionStorage`. Uma única
// chave versionada; o envelope é sempre sanitizado na entrada e na saída para
// que só sobrevivam campos que a interface realmente mostra. Nada de token,
// payload bruto, resultado de ferramenta ou blocos privados do modelo.
//
// Sem identidade confirmada (usuário autenticado) o armazenamento nem é lido
// nem escrito: a conversa fica só em memória. O envelope carrega a identidade
// e só hidrata quando ela é exatamente a identidade corrente — histórico de
// outra conta nunca aparece numa sessão reutilizada.

export const CHAVE_CHAT_IA = "vf-chat-ia:v1";
export const VERSAO_CHAT_IA = 1;
export const MAX_CONVERSAS = 10;
export const MAX_MENSAGENS_POR_CONVERSA = 50;
export const MAX_CARACTERES_RASCUNHO = 4000;
export const MAX_CARACTERES_CONTEUDO = 8000;
export const MAX_CARACTERES_TITULO = 80;
export const MAX_CARACTERES_ERRO = 500;
export const MAX_FERRAMENTAS_POR_MENSAGEM = 20;
export const MAX_RASCUNHOS = 20;
export const MAX_SERIALIZADO = 200_000;

const ESCOPO_SEM_CONTEXTO = "sem-contexto";
const ESTADOS_MENSAGEM = new Set(["pronta", "streaming", "interrompida", "erro"]);
const ESTADOS_FERRAMENTA = new Set(["rodando", "ok", "erro"]);

const VAZIO = () => ({ conversas: [], ativos: {}, rascunhos: {} });

function identidadeValida(identidade) {
  return typeof identidade === "string" && identidade.trim() ? identidade : null;
}

function obterStorage(storage) {
  if (storage !== undefined) return storage || null;
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function idTexto(valor) {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim();
  return texto || null;
}

/**
 * Chave opaca do escopo exato enviado à API: sem contexto, só cliente, ou
 * cliente+conta. Ids são percent-encoded para o separador não colidir.
 */
export function chaveDoEscopo(contexto) {
  const cliente = idTexto(contexto?.clienteId);
  if (!cliente) return ESCOPO_SEM_CONTEXTO;
  const base = `cliente:${encodeURIComponent(cliente)}`;
  const conta = idTexto(contexto?.clienteContaId);
  return conta ? `${base}|conta:${encodeURIComponent(conta)}` : base;
}

function escopoValido(escopo) {
  if (escopo === ESCOPO_SEM_CONTEXTO) return true;
  if (typeof escopo !== "string" || !escopo || escopo.length > 300) return false;
  return /^cliente:[^|]+(\|conta:[^|]+)?$/.test(escopo);
}

function textoLimitado(valor, limite) {
  return typeof valor === "string" ? valor.slice(0, limite) : "";
}

function tituloSanitizado(valor) {
  if (typeof valor !== "string") return null;
  const texto = valor
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!texto) return null;
  return texto.length > MAX_CARACTERES_TITULO
    ? `${texto.slice(0, MAX_CARACTERES_TITULO - 1)}…`
    : texto;
}

/** Título curto derivado da primeira mensagem do usuário (fallback v1). */
export function tituloDerivado(mensagens) {
  const primeira = (Array.isArray(mensagens) ? mensagens : []).find(
    (m) => m?.papel === "user" && typeof m.conteudo === "string" && m.conteudo.trim()
  );
  return primeira ? tituloSanitizado(primeira.conteudo) : null;
}

/**
 * Turno que não tem mais stream: pendências indeterminadas somem; resultados
 * já concluídos (ok/erro) continuam visíveis.
 */
export function interromperMensagem(mensagem) {
  if (!mensagem || mensagem.papel !== "assistant") return mensagem;
  return {
    ...mensagem,
    estado: "interrompida",
    ferramentas: Array.isArray(mensagem.ferramentas)
      ? mensagem.ferramentas.filter((f) => f?.estado !== "rodando")
      : [],
  };
}

function numeroFinito(valor, padrao = 0) {
  return typeof valor === "number" && Number.isFinite(valor) && valor >= 0 ? valor : padrao;
}

function sanitizarFerramenta(ferramenta) {
  if (!ferramenta || typeof ferramenta !== "object") return null;
  const id = textoLimitado(ferramenta.id, 80);
  if (!id) return null;
  return {
    id,
    nome: textoLimitado(ferramenta.nome, 120),
    estado: ESTADOS_FERRAMENTA.has(ferramenta.estado) ? ferramenta.estado : "rodando",
  };
}

function sanitizarMensagem(mensagem, { hidratando }) {
  if (!mensagem || typeof mensagem !== "object") return null;
  const papel = mensagem.papel === "user" ? "user" : mensagem.papel === "assistant" ? "assistant" : null;
  const id = textoLimitado(mensagem.id, 80);
  if (!papel || !id) return null;

  let estado = ESTADOS_MENSAGEM.has(mensagem.estado) ? mensagem.estado : "pronta";
  // Stream que estava em curso quando a página saiu não volta a "vivo" no
  // reload: vira interrompida e o usuário decide se tenta de novo.
  if (hidratando && estado === "streaming") estado = "interrompida";

  const ferramentas = Array.isArray(mensagem.ferramentas)
    ? mensagem.ferramentas
        .map(sanitizarFerramenta)
        .filter(Boolean)
        .slice(-MAX_FERRAMENTAS_POR_MENSAGEM)
    : [];

  const sanitizada = {
    id,
    papel,
    conteudo: textoLimitado(mensagem.conteudo, MAX_CARACTERES_CONTEUDO),
    estado,
    ferramentas,
    erro: typeof mensagem.erro === "string" && mensagem.erro.trim()
      ? mensagem.erro.slice(0, MAX_CARACTERES_ERRO)
      : null,
    criadoEm: numeroFinito(mensagem.criadoEm),
  };

  // Recuperado como interrompido: nenhuma ferramenta pode continuar dizendo
  // "Consultando" sem stream; só ficam as que já concluíram.
  if (hidratando && papel === "assistant" && estado === "interrompida") {
    return interromperMensagem(sanitizada);
  }
  return sanitizada;
}

function recortarMensagens(mensagens, limite) {
  if (mensagens.length <= limite) return mensagens;
  const excedente = mensagens.length - limite;
  // Reduz em pares para o recorte não começar no meio de uma troca; o
  // excedente ímpar remove um par extra. A última mensagem nunca sai.
  const remover = Math.min(excedente + (excedente % 2), mensagens.length - 1);
  return remover > 0 ? mensagens.slice(remover) : mensagens;
}

function minimoMensagens(mensagens) {
  const ultima = mensagens[mensagens.length - 1];
  const penultima = mensagens[mensagens.length - 2];
  // Se a última é uma resposta, o par pergunta+resposta fica para o retry.
  if (ultima?.papel === "assistant" && penultima?.papel === "user") return 2;
  return 1;
}

function sanitizarConversa(conversa, { hidratando }) {
  if (!conversa || typeof conversa !== "object") return null;
  const id = textoLimitado(conversa.id, 80);
  if (!id || !escopoValido(conversa.escopo)) return null;

  const mensagens = Array.isArray(conversa.mensagens)
    ? recortarMensagens(
        conversa.mensagens.map((m) => sanitizarMensagem(m, { hidratando })).filter(Boolean),
        MAX_MENSAGENS_POR_CONVERSA
      )
    : [];

  return {
    id,
    escopo: conversa.escopo,
    // O título nasce da primeira pergunta e não muda quando o histórico é
    // truncado; envelopes v1 sem o campo derivam o fallback da mensagem
    // remanescente mais antiga.
    titulo: tituloSanitizado(conversa.titulo) || tituloDerivado(mensagens),
    criadoEm: numeroFinito(conversa.criadoEm),
    atualizadoEm: numeroFinito(conversa.atualizadoEm),
    rascunho: textoLimitado(conversa.rascunho, MAX_CARACTERES_RASCUNHO),
    mensagens,
  };
}

function sanitizarAtivos(ativos, conversas) {
  const porId = new Map(conversas.map((c) => [c.id, c]));
  const saida = {};
  if (!ativos || typeof ativos !== "object") return saida;
  for (const [escopo, id] of Object.entries(ativos)) {
    if (!escopoValido(escopo) || typeof id !== "string") continue;
    const conversa = porId.get(id);
    // O ativo de um escopo só pode apontar para conversa do MESMO escopo.
    if (conversa && conversa.escopo === escopo) saida[escopo] = id;
  }
  return saida;
}

function sanitizarRascunhos(rascunhos) {
  const saida = {};
  if (!rascunhos || typeof rascunhos !== "object") return saida;
  for (const [escopo, texto] of Object.entries(rascunhos)) {
    if (!escopoValido(escopo) || typeof texto !== "string" || !texto) continue;
    if (Object.keys(saida).length >= MAX_RASCUNHOS) break;
    saida[escopo] = texto.slice(0, MAX_CARACTERES_RASCUNHO);
  }
  return saida;
}

function idsProtegidos(conversas, ativos, extras) {
  const existentes = new Set(conversas.map((c) => c.id));
  const ids = [];
  const listaExtras = typeof extras === "string" ? [extras] : extras || [];
  for (const id of listaExtras) {
    if (typeof id === "string" && existentes.has(id) && !ids.includes(id)) ids.push(id);
  }
  for (const id of Object.values(ativos || {})) {
    if (typeof id === "string" && existentes.has(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function ordenarComProtegidas(conversas, protegidos) {
  const prioridade = new Map();
  for (const id of protegidos || []) {
    if (!prioridade.has(id)) prioridade.set(id, prioridade.size);
  }
  return [...conversas].sort((a, b) => {
    const pa = prioridade.has(a.id) ? prioridade.get(a.id) : Infinity;
    const pb = prioridade.has(b.id) ? prioridade.get(b.id) : Infinity;
    if (pa !== pb) return pa - pb;
    // Timestamps iguais (ou streams concorrentes) não derrubam a ativa:
    // a prioridade acima já decidiu antes desta comparação.
    return b.atualizadoEm - a.atualizadoEm;
  });
}

function montarEnvelope(identidade, conversas, ativos, rascunhos) {
  return {
    versao: VERSAO_CHAT_IA,
    identidade,
    salvoEm: Date.now(),
    conversas,
    ativos: sanitizarAtivos(ativos, conversas),
    rascunhos: sanitizarRascunhos(rascunhos),
  };
}

/** Remove a única chave do chat; nunca lança (storage bloqueado etc.). */
export function limparArmazenamento(storage) {
  const alvo = obterStorage(storage);
  if (!alvo) return;
  try {
    alvo.removeItem(CHAVE_CHAT_IA);
  } catch {
    // Storage bloqueado: não há o que limpar.
  }
}

/**
 * Lê e sanitiza o envelope, distinguindo "não foi possível ler" (storage
 * bloqueado/identidade ausente) de "envelope apagado" (`disponivel: true`,
 * estado vazio). O BFCache usa essa diferença para preservar memória apenas
 * quando ela é a única cópia.
 */
export function lerArmazenamentoComStatus({ identidade, storage } = {}) {
  const naoDisponivel = { disponivel: false, estado: VAZIO() };
  const ident = identidadeValida(identidade);
  const alvo = obterStorage(storage);
  if (!alvo || !ident) return naoDisponivel;

  let bruto;
  try {
    bruto = alvo.getItem(CHAVE_CHAT_IA);
  } catch {
    return naoDisponivel;
  }
  if (!bruto) return { disponivel: true, estado: VAZIO() };

  let envelope;
  try {
    envelope = JSON.parse(bruto);
  } catch {
    limparArmazenamento(alvo);
    return { disponivel: true, estado: VAZIO() };
  }

  if (!envelope || typeof envelope !== "object" || envelope.versao !== VERSAO_CHAT_IA) {
    limparArmazenamento(alvo);
    return { disponivel: true, estado: VAZIO() };
  }
  // Envelope de outra sessão/identidade: mantém intacto para quem é dono,
  // mas não entrega nada para esta identidade.
  if (envelope.identidade !== ident) return { disponivel: true, estado: VAZIO() };

  const sanitizadas = Array.isArray(envelope.conversas)
    ? envelope.conversas.map((c) => sanitizarConversa(c, { hidratando: true })).filter(Boolean)
    : [];
  const protegidos = idsProtegidos(sanitizadas, envelope.ativos, []);
  const conversas = ordenarComProtegidas(sanitizadas, protegidos).slice(0, MAX_CONVERSAS);

  return {
    disponivel: true,
    estado: {
      conversas,
      ativos: sanitizarAtivos(envelope.ativos, conversas),
      rascunhos: sanitizarRascunhos(envelope.rascunhos),
    },
  };
}

/** Lê e sanitiza o envelope; qualquer falha vira estado vazio, nunca crash. */
export function lerArmazenamento(args) {
  return lerArmazenamentoComStatus(args).estado;
}

function reduzirEnvelope(lista, protegidos) {
  if (!lista.length) return false;

  // Fora da conversa ativa, descarta a menos prioritária antes de mexer no
  // conteúdo de qualquer conversa protegida.
  if (lista.length > 1) {
    for (let i = lista.length - 1; i >= 0; i -= 1) {
      if (!protegidos.has(lista[i].id)) {
        lista.splice(i, 1);
        return true;
      }
    }
  }

  const alvo = lista[lista.length - 1];
  const minimo = minimoMensagens(alvo.mensagens);
  if (alvo.mensagens.length > minimo) {
    const remover = Math.min(2, alvo.mensagens.length - minimo);
    alvo.mensagens = alvo.mensagens.slice(remover);
    return true;
  }
  if (alvo.rascunho) {
    alvo.rascunho = "";
    return true;
  }
  // Último recurso: só aqui uma conversa protegida pode sair, quando o teto
  // físico (quota/limite serializado) não cabe de outra forma.
  if (lista.length > 1) {
    lista.pop();
    return true;
  }
  return false;
}

/**
 * Sanitiza, aplica os tetos e grava o envelope. Devolve `true` só quando a
 * escrita aconteceu. Quota/bloqueio reduzem o payload até caber ou desistem
 * silenciosamente (a conversa continua em memória).
 *
 * `protegidos` e os ids em `ativos` (a conversa aberta de cada escopo) têm
 * prioridade sobre a recência no corte de 10 e na redução por tamanho/quota.
 */
export function gravarArmazenamento({
  identidade,
  conversas,
  ativos,
  rascunhos,
  protegidos,
  storage,
} = {}) {
  const ident = identidadeValida(identidade);
  const alvo = obterStorage(storage);
  if (!alvo || !ident) return false;

  let lista = Array.isArray(conversas)
    ? conversas.map((c) => sanitizarConversa(c, { hidratando: false })).filter(Boolean)
    : [];
  const prioridade = idsProtegidos(lista, ativos, protegidos);
  lista = ordenarComProtegidas(lista, prioridade).slice(0, MAX_CONVERSAS);
  const idsMantidos = new Set(lista.map((c) => c.id));
  const protegidosMantidos = new Set(prioridade.filter((id) => idsMantidos.has(id)));

  for (;;) {
    const envelope = montarEnvelope(ident, lista, ativos, rascunhos);
    let json;
    try {
      json = JSON.stringify(envelope);
    } catch {
      return false;
    }

    if (json.length <= MAX_SERIALIZADO) {
      try {
        alvo.setItem(CHAVE_CHAT_IA, json);
        return true;
      } catch {
        // Quota/bloqueio: tenta encolher antes de desistir.
        if (!reduzirEnvelope(lista, protegidosMantidos)) return false;
        continue;
      }
    }

    if (!reduzirEnvelope(lista, protegidosMantidos)) return false;
  }
}
