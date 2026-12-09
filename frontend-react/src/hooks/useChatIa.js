// frontend-react/src/hooks/useChatIa.js
//
// Estado da conversa do assistente de IA, mantido no HOST (que não desmonta
// quando o painel fecha). Recebe os eventos do SSE e reduz cada um na
// mensagem do assistente que está sendo preenchida:
//   delta   acumula texto
//   tool_*  registra a ferramenta na mensagem (rodando → ok/erro)
//   erro    mostra a mensagem sem derrubar a conversa
//   fim     fecha a mensagem e guarda o uso
//
// Stream que termina sem `fim` nem `erro` = "interrompida" com "Tentar de
// novo"; NUNCA reenvia sozinho (uma tool pode ter rodado de verdade).
//
// Fase 3: conversas e rascunhos por escopo exato (cliente/conta enviados à
// API), ativo por escopo e persistência em sessionStorage só para identidade
// autenticada. Alternar conversa/contexto ou abrir uma nova NÃO aborta o
// stream de origem; só "Parar" (da thread ativa) e o encerramento de sessão
// cancelam. Sem identidade confirmada tudo fica em memória.

import { useCallback, useEffect, useRef, useState } from "react";
import { streamChat } from "../services/chatIaApi.js";
import {
  MAX_CONVERSAS,
  chaveDoEscopo,
  gravarArmazenamento,
  interromperMensagem,
  lerArmazenamento,
  lerArmazenamentoComStatus,
  limparArmazenamento,
  tituloDerivado,
} from "./chatIaArmazenamento.js";

export const MAX_MENSAGENS_ENVIO = 20;
export const MAX_CARACTERES_MENSAGEM = 4000;
const TEXTO_ASSISTENTE_VAZIO = "(sem resposta)";
const ATRASO_PERSISTENCIA_MS = 250;

let sequencia = 0;
function novoId(prefixo = "m") {
  sequencia += 1;
  return `${prefixo}${Date.now().toString(36)}-${sequencia}`;
}

function mensagemNova(papel, conteudo = "", estado = "pronta") {
  return {
    id: novoId("m"),
    papel,
    conteudo,
    estado,
    ferramentas: [],
    erro: null,
    uso: null,
    meta: null,
    criadoEm: Date.now(),
  };
}

function conversaNova(escopo, mensagens = []) {
  const agora = Date.now();
  return {
    id: novoId("c"),
    escopo,
    titulo: tituloDerivado(mensagens),
    criadoEm: agora,
    atualizadoEm: agora,
    rascunho: "",
    mensagens,
  };
}

function estadoVazio() {
  return { conversas: [], ativos: {}, rascunhos: {} };
}

function lerContextoDe(opcoes) {
  if (opcoes.contexto !== undefined) {
    return typeof opcoes.contexto === "function" ? opcoes.contexto() : opcoes.contexto;
  }
  return typeof opcoes.getContexto === "function" ? opcoes.getContexto() : undefined;
}

function identidadeDe(opcoes) {
  return typeof opcoes.getIdentidade === "function" ? opcoes.getIdentidade() : opcoes.identidade;
}

function tituloDaConversa(conversa) {
  if (typeof conversa.titulo === "string" && conversa.titulo.trim()) return conversa.titulo;
  return tituloDerivado(conversa.mensagens);
}

function podarConversas(conversas, ativos, ativoPrincipal) {
  const prioridade = new Map();
  if (typeof ativoPrincipal === "string") prioridade.set(ativoPrincipal, prioridade.size);
  for (const id of Object.values(ativos)) {
    if (typeof id === "string" && !prioridade.has(id)) prioridade.set(id, prioridade.size);
  }
  if (conversas.length > MAX_CONVERSAS) {
    const mantidas = [...conversas]
      .sort((a, b) => {
        const pa = prioridade.has(a.id) ? prioridade.get(a.id) : Infinity;
        const pb = prioridade.has(b.id) ? prioridade.get(b.id) : Infinity;
        if (pa !== pb) return pa - pb;
        return b.atualizadoEm - a.atualizadoEm;
      })
      .slice(0, MAX_CONVERSAS);
    const ids = new Set(mantidas.map((c) => c.id));
    const ativosMantidos = {};
    for (const [escopo, id] of Object.entries(ativos)) {
      if (ids.has(id)) ativosMantidos[escopo] = id;
    }
    return { conversas: mantidas, ativos: ativosMantidos };
  }
  // Mesmo abaixo do teto, um ativo órfão não deve sobreviver à poda.
  const ids = new Set(conversas.map((c) => c.id));
  const ativosValidos = {};
  let mudou = false;
  for (const [escopo, id] of Object.entries(ativos)) {
    if (ids.has(id)) ativosValidos[escopo] = id;
    else mudou = true;
  }
  return { conversas, ativos: mudou ? ativosValidos : ativos };
}

function interromperPendentes(estado) {
  let mudou = false;
  const conversas = estado.conversas.map((conversa) => {
    const mensagens = conversa.mensagens.map((m) => {
      if (m.papel !== "assistant" || m.estado !== "streaming") return m;
      mudou = true;
      return interromperMensagem(m);
    });
    return mensagens.some((m, i) => m !== conversa.mensagens[i]) ? { ...conversa, mensagens } : conversa;
  });
  return mudou ? { ...estado, conversas } : estado;
}

function estadoDaConversa(conversa, emVoo) {
  if (emVoo[conversa.id]) return "streaming";
  const ultima = conversa.mensagens[conversa.mensagens.length - 1];
  if (ultima && ultima.papel === "assistant" && (ultima.estado === "interrompida" || ultima.estado === "erro")) {
    return ultima.estado;
  }
  return "pronta";
}

// Reducer puro de um evento SSE na mensagem do assistente. Exportado para
// testes isolados, mas o hook usa exatamente esta função.
export function aplicarEventoNaMensagem(mensagem, evento, dados) {
  if (!mensagem || mensagem.papel !== "assistant") return mensagem;
  const d = dados && typeof dados === "object" ? dados : {};

  if (evento === "meta") {
    return { ...mensagem, meta: { requestId: d.requestId ?? null, modelo: d.modelo ?? null } };
  }

  if (evento === "delta") {
    const texto = typeof d.texto === "string" ? d.texto : "";
    return texto ? { ...mensagem, conteudo: mensagem.conteudo + texto } : mensagem;
  }

  if (evento === "tool_inicio") {
    if (d.id == null) return mensagem;
    const ferramentas = mensagem.ferramentas.filter((f) => f.id !== d.id);
    ferramentas.push({ id: d.id, nome: d.nome || d.id, estado: "rodando", erro: null });
    return { ...mensagem, ferramentas };
  }

  if (evento === "tool_fim") {
    if (d.id == null) return mensagem;
    const estado = d.ok ? "ok" : "erro";
    const existe = mensagem.ferramentas.some((f) => f.id === d.id);
    const ferramentas = existe
      ? mensagem.ferramentas.map((f) =>
          f.id === d.id ? { ...f, estado, erro: d.ok ? null : d.erro || null } : f
        )
      : [...mensagem.ferramentas, { id: d.id, nome: d.nome || d.id, estado, erro: d.ok ? null : d.erro || null }];
    return { ...mensagem, ferramentas };
  }

  if (evento === "erro") {
    return {
      ...mensagem,
      estado: "erro",
      erro: typeof d.mensagem === "string" && d.mensagem.trim() ? d.mensagem : "Não foi possível concluir a resposta.",
    };
  }

  if (evento === "fim") {
    return { ...mensagem, estado: "pronta", uso: d.uso || null };
  }

  return mensagem;
}

// Monta o array que vai no corpo do POST: só mensagens com texto, no máximo
// as 20 últimas, cada `content` no limite do servidor. O servidor exige que a
// conversa comece e termine com o usuário e alterne papéis — garantimos isso
// ao descartar assistente órfão/vazio.
export function prepararMensagensParaEnvio(historico) {
  const lista = [];
  for (const m of historico || []) {
    const papel = m?.papel === "user" ? "user" : "assistant";
    let conteudo = String(m?.conteudo ?? "").trim();
    if (!conteudo && papel === "assistant") conteudo = TEXTO_ASSISTENTE_VAZIO;
    if (!conteudo) continue;
    if (conteudo.length > MAX_CARACTERES_MENSAGEM) conteudo = conteudo.slice(0, MAX_CARACTERES_MENSAGEM);

    const anterior = lista[lista.length - 1];
    if (anterior && anterior.role === papel) {
      // Entrada persistida inválida pode ter papéis repetidos; o servidor
      // exige alternância. Funde o turno mantendo o texto mais recente.
      anterior.content = `${anterior.content}\n\n${conteudo}`.slice(-MAX_CARACTERES_MENSAGEM);
    } else {
      lista.push({ role: papel, content: conteudo });
    }
  }

  let recorte = lista.slice(-MAX_MENSAGENS_ENVIO);
  while (recorte.length && recorte[0].role !== "user") recorte = recorte.slice(1);
  while (recorte.length && recorte[recorte.length - 1].role !== "user") recorte = recorte.slice(0, -1);
  return recorte;
}

function mensagemDeErroApi(err) {
  if (err?.status === 429) {
    return err.retryAfter
      ? `Muitas mensagens; aguarde ${err.retryAfter} s.`
      : "Muitas mensagens; aguarde um pouco antes de tentar de novo.";
  }
  if (err?.codigo === "CHAT_IA_DESATIVADO") return "Chat indisponível.";
  return err?.message || "Não foi possível concluir a resposta.";
}

/**
 * @param {{
 *   identidade?: string | null,
 *   getIdentidade?: () => string | null,
 *   contexto?: any | (() => any),
 *   getContexto?: () => any,
 * }} [opcoes]
 */
export function useChatIa({ identidade = null, getIdentidade, contexto, getContexto } = {}) {
  const opcoesRef = useRef({ identidade, getIdentidade, contexto, getContexto });
  opcoesRef.current = { identidade, getIdentidade, contexto, getContexto };

  const [estado, setEstado] = useState(() => {
    if (!identidade || typeof identidade !== "string") return estadoVazio();
    const lido = lerArmazenamento({ identidade });
    return { conversas: lido.conversas, ativos: lido.ativos, rascunhos: lido.rascunhos };
  });
  const estadoRef = useRef(estado);
  const identidadeRef = useRef(identidade);
  const [emVoo, setEmVoo] = useState({});
  const emVooRef = useRef({});
  const controladoresRef = useRef(new Map());
  const [aviso, setAviso] = useState(null);
  const encerradoRef = useRef(false);
  const congeladaRef = useRef(false);
  const epocaRef = useRef(0);
  const escopoAtualRef = useRef(null);
  const vivoRef = useRef(true);
  const timerPersistenciaRef = useRef(null);
  const persistenciaFalhouRef = useRef(false);

  function identidadeAtual() {
    return identidadeDe(opcoesRef.current);
  }

  function sessaoValida() {
    if (encerradoRef.current || congeladaRef.current) return false;
    return identidadeAtual() === identidadeRef.current;
  }

  function persistirAgora() {
    if (encerradoRef.current || congeladaRef.current) return;
    const ident = identidadeRef.current;
    if (!ident || typeof ident !== "string") return;
    if (identidadeAtual() !== ident) return;
    const atual = estadoRef.current;
    const ativoAtual = atual.ativos[escopoAtualRef.current];
    const gravou = gravarArmazenamento({
      identidade: ident,
      conversas: atual.conversas,
      ativos: atual.ativos,
      rascunhos: atual.rascunhos,
      protegidos: ativoAtual ? [ativoAtual] : [],
    });
    // Quota/bloqueio de escrita: a memória passa a ser a única cópia até uma
    // gravação bem-sucedida. O BFCache não deve descartá-la ao voltar.
    persistenciaFalhouRef.current = gravou === false;
  }

  function abortarTodos() {
    for (const controlador of controladoresRef.current.values()) controlador.abort();
    controladoresRef.current.clear();
  }

  const definirEstado = useCallback((atualizador) => {
    // O ref é a fonte síncrona: eventos do SSE, mudanças de escopo e ações do
    // usuário não podem depender do próximo render para enxergar o estado.
    const atual = estadoRef.current;
    const proximo = typeof atualizador === "function" ? atualizador(atual) : atualizador;
    if (proximo === atual) return;
    estadoRef.current = proximo;
    setEstado(proximo);
  }, []);

  const marcarEmVoo = useCallback((conversaId, ativo) => {
    const proximo = { ...emVooRef.current };
    if (ativo) proximo[conversaId] = true;
    else delete proximo[conversaId];
    emVooRef.current = proximo;
    setEmVoo(proximo);
  }, []);

  const atualizarConversa = useCallback(
    (conversaId, transformar) => {
      if (encerradoRef.current || congeladaRef.current) return;
      definirEstado((atual) => {
        const conversas = atual.conversas.map((c) => (c.id === conversaId ? transformar(c) : c));
        if (conversas.every((c, i) => c === atual.conversas[i])) return atual;
        return { ...atual, conversas };
      });
    },
    [definirEstado]
  );

  const atualizarMensagem = useCallback(
    (conversaId, mensagemId, evento, dados) => {
      if (encerradoRef.current || congeladaRef.current) return;
      atualizarConversa(conversaId, (conversa) => ({
        ...conversa,
        atualizadoEm: Date.now(),
        mensagens: conversa.mensagens.map((m) =>
          m.id === mensagemId ? aplicarEventoNaMensagem(m, evento, dados) : m
        ),
      }));
    },
    [atualizarConversa]
  );

  const executarEnvio = useCallback(
    (conteudo, { adicionarUsuario = true, removerUltima = false } = {}) => {
      if (!sessaoValida()) return false;

      // Uma única leitura do contexto forma o escopo E o payload. Duas
      // leituras de um `getContexto` legado poderiam divergir entre si.
      const contextoDoEnvio = lerContextoDe(opcoesRef.current);
      const escopo = chaveDoEscopo(contextoDoEnvio);
      escopoAtualRef.current = escopo;
      const atual = estadoRef.current;
      const ativoId = atual.ativos[escopo] ?? null;
      let conversa = ativoId
        ? atual.conversas.find((c) => c.id === ativoId && c.escopo === escopo) ?? null
        : null;

      if (removerUltima && !conversa) return false;
      if (conversa && emVooRef.current[conversa.id]) return false;

      const usuario = adicionarUsuario ? mensagemNova("user", conteudo) : null;
      let base = conversa ? conversa.mensagens : [];
      if (removerUltima) base = base.slice(0, -1);
      const historico = usuario ? [...base, usuario] : base;
      const paraEnviar = prepararMensagensParaEnvio(historico);
      if (!paraEnviar.length) return false;

      const assistente = mensagemNova("assistant", "", "streaming");
      const mensagens = [...historico, assistente];
      const agora = Date.now();

      if (conversa) {
        const conversaId = conversa.id;
        definirEstado((prev) => ({
          ...prev,
          conversas: prev.conversas.map((c) =>
            c.id === conversaId ? { ...c, mensagens, atualizadoEm: agora } : c
          ),
          ativos: { ...prev.ativos, [escopo]: conversaId },
        }));
      } else {
        conversa = conversaNova(escopo, mensagens);
        const nova = conversa;
        definirEstado((prev) => {
          const rascunhos = { ...prev.rascunhos };
          delete rascunhos[escopo];
          const podado = podarConversas(
            [...prev.conversas, nova],
            { ...prev.ativos, [escopo]: nova.id },
            nova.id
          );
          return {
            ...prev,
            conversas: podado.conversas,
            ativos: podado.ativos,
            rascunhos,
          };
        });
      }

      const conversaId = conversa.id;
      const identidadeDoEnvio = identidadeRef.current;
      const epocaDoEnvio = epocaRef.current;
      setAviso(null);
      marcarEmVoo(conversaId, true);

      const controlador = new AbortController();
      controladoresRef.current.set(conversaId, controlador);
      let encerrado = false;

      const aoEvento = (evento, dados) => {
        if (evento === "fim" || evento === "erro") encerrado = true;
        if (encerradoRef.current || congeladaRef.current || !vivoRef.current) return;
        if (epocaRef.current !== epocaDoEnvio) return;
        if (identidadeAtual() !== identidadeDoEnvio) return;
        atualizarMensagem(conversaId, assistente.id, evento, dados);
      };

      (async () => {
        try {
          await streamChat({
            mensagens: paraEnviar,
            contexto: contextoDoEnvio,
            signal: controlador.signal,
            onEvento: aoEvento,
          });

          if (
            !encerrado &&
            !congeladaRef.current &&
            epocaRef.current === epocaDoEnvio &&
            sessaoValida() &&
            identidadeAtual() === identidadeDoEnvio
          ) {
            atualizarConversa(conversaId, (c) => ({
              ...c,
              mensagens: c.mensagens.map((m) =>
                m.id === assistente.id && m.estado === "streaming" ? interromperMensagem(m) : m
              ),
            }));
          }
        } catch (err) {
          if (encerradoRef.current || congeladaRef.current || !vivoRef.current) return;
          if (epocaRef.current !== epocaDoEnvio) return;
          if (identidadeAtual() !== identidadeDoEnvio) return;

          if (err?.name === "AbortError") {
            atualizarConversa(conversaId, (c) => ({
              ...c,
              mensagens: c.mensagens.map((m) =>
                m.id === assistente.id && m.estado === "streaming" ? interromperMensagem(m) : m
              ),
            }));
          } else if (err?.name === "ApiError") {
            atualizarConversa(conversaId, (c) => ({
              ...c,
              mensagens: c.mensagens.map((m) =>
                m.id === assistente.id ? { ...m, estado: "erro", erro: mensagemDeErroApi(err) } : m
              ),
            }));
          } else {
            atualizarConversa(conversaId, (c) => ({
              ...c,
              mensagens: c.mensagens.map((m) =>
                m.id === assistente.id
                  ? { ...interromperMensagem(m), erro: "A conexão foi interrompida. Tente de novo." }
                  : m
              ),
            }));
          }
        } finally {
          if (
            epocaRef.current === epocaDoEnvio &&
            controladoresRef.current.get(conversaId) === controlador
          ) {
            controladoresRef.current.delete(conversaId);
            if (!encerradoRef.current && !congeladaRef.current && vivoRef.current) {
              marcarEmVoo(conversaId, false);
            }
          }
        }
      })();

      return true;
    },
    [atualizarConversa, atualizarMensagem, definirEstado, marcarEmVoo]
  );

  const enviar = useCallback(
    (textoBruto) => {
      if (!sessaoValida()) return false;
      const texto = String(textoBruto ?? "");
      if (!texto.trim()) return false;
      if (texto.length > MAX_CARACTERES_MENSAGEM) {
        setAviso(`A mensagem pode ter no máximo ${MAX_CARACTERES_MENSAGEM} caracteres.`);
        return false;
      }
      setAviso(null);
      return executarEnvio(texto, { adicionarUsuario: true });
    },
    [executarEnvio]
  );

  // Cancela APENAS o stream da conversa ativa no escopo efetivo. Streams de
  // outras conversas continuam e terminam na origem.
  const parar = useCallback(() => {
    if (encerradoRef.current) return;
    const escopo = chaveDoEscopo(lerContextoDe(opcoesRef.current));
    escopoAtualRef.current = escopo;
    const ativoId = estadoRef.current.ativos[escopo];
    if (!ativoId) return;
    const controlador = controladoresRef.current.get(ativoId);
    if (controlador) controlador.abort();
  }, []);

  // Reenvia a última pergunta quando a resposta ficou "interrompida"/"erro".
  // A mensagem do usuário NÃO é duplicada: reaproveita a que já está na lista.
  const tentarDeNovo = useCallback(() => {
    if (!sessaoValida()) return;
    const escopo = chaveDoEscopo(lerContextoDe(opcoesRef.current));
    escopoAtualRef.current = escopo;
    const ativoId = estadoRef.current.ativos[escopo];
    const conversa = ativoId
      ? estadoRef.current.conversas.find((c) => c.id === ativoId && c.escopo === escopo)
      : null;
    if (!conversa || emVooRef.current[conversa.id]) return;

    const ultima = conversa.mensagens[conversa.mensagens.length - 1];
    if (!ultima || ultima.papel !== "assistant") return;
    if (ultima.estado !== "interrompida" && ultima.estado !== "erro") return;
    const pergunta = conversa.mensagens[conversa.mensagens.length - 2];
    if (!pergunta || pergunta.papel !== "user") return;

    executarEnvio(pergunta.conteudo, { adicionarUsuario: false, removerUltima: true });
  }, [executarEnvio]);

  // "Nova conversa" preserva a anterior (inclusive stream em voo) e abre um
  // rascunho vazio no escopo atual.
  const novaConversa = useCallback(() => {
    if (!sessaoValida()) return;
    const escopo = chaveDoEscopo(lerContextoDe(opcoesRef.current));
    escopoAtualRef.current = escopo;
    definirEstado((prev) => {
      const ativos = { ...prev.ativos };
      delete ativos[escopo];
      const rascunhos = { ...prev.rascunhos };
      delete rascunhos[escopo];
      return { ...prev, ativos, rascunhos };
    });
    setAviso(null);
  }, [definirEstado]);

  const selecionarConversa = useCallback(
    (id) => {
      if (!sessaoValida()) return;
      const escopo = chaveDoEscopo(lerContextoDe(opcoesRef.current));
      escopoAtualRef.current = escopo;
      const conversa = estadoRef.current.conversas.find((c) => c.id === id);
      if (!conversa || conversa.escopo !== escopo) return;
      const agora = Date.now();
      definirEstado((prev) => ({
        ...prev,
        conversas: prev.conversas.map((c) =>
          c.id === id ? { ...c, atualizadoEm: agora } : c
        ),
        ativos: { ...prev.ativos, [escopo]: id },
      }));
    },
    [definirEstado]
  );

  const setRascunho = useCallback(
    (textoBruto) => {
      if (!sessaoValida()) return;
      const valor = typeof textoBruto === "string" ? textoBruto.slice(0, MAX_CARACTERES_MENSAGEM) : "";
      const escopo = chaveDoEscopo(lerContextoDe(opcoesRef.current));
      escopoAtualRef.current = escopo;
      const ativoId = estadoRef.current.ativos[escopo];
      const conversa = ativoId
        ? estadoRef.current.conversas.find((c) => c.id === ativoId && c.escopo === escopo)
        : null;

      definirEstado((prev) => {
        if (conversa) {
          const agora = Date.now();
          return {
            ...prev,
            conversas: prev.conversas.map((c) =>
              c.id === conversa.id ? { ...c, rascunho: valor, atualizadoEm: agora } : c
            ),
          };
        }
        const rascunhos = { ...prev.rascunhos };
        if (valor) rascunhos[escopo] = valor;
        else delete rascunhos[escopo];
        return { ...prev, rascunhos };
      });
    },
    [definirEstado]
  );

  // Encerramento explícito do shell: fence síncrono. Aborta streams, limpa a
  // memória e a chave, e nenhuma escrita/evento tardio volta a acontecer.
  const encerrarSessao = useCallback(() => {
    encerradoRef.current = true;
    identidadeRef.current = null;
    epocaRef.current += 1;
    if (timerPersistenciaRef.current) {
      clearTimeout(timerPersistenciaRef.current);
      timerPersistenciaRef.current = null;
    }
    abortarTodos();
    emVooRef.current = {};
    setEmVoo({});
    persistenciaFalhouRef.current = false;
    const vazio = estadoVazio();
    estadoRef.current = vazio;
    setEstado(vazio);
    setAviso(null);
    limparArmazenamento();
  }, []);

  const limparAviso = useCallback(() => setAviso(null), []);

  // Troca de identidade (login/logout/troca de conta): nada da sessão antiga
  // atravessa. Sem identidade confirmada, apenas memória.
  useEffect(() => {
    if (identidade === identidadeRef.current) return;
    identidadeRef.current = identidade;
    abortarTodos();
    epocaRef.current += 1;
    emVooRef.current = {};
    setEmVoo({});
    encerradoRef.current = false;
    persistenciaFalhouRef.current = false;
    const lido =
      identidade && typeof identidade === "string"
        ? lerArmazenamento({ identidade })
        : estadoVazio();
    estadoRef.current = lido;
    setEstado(lido);
    setAviso(null);
  }, [identidade]);

  // Persistência com debounce; pagehide drena o estado mais recente. Qualquer
  // falha de storage fica contida no helper (memória continua funcionando).
  useEffect(() => {
    if (congeladaRef.current) return;
    if (timerPersistenciaRef.current) clearTimeout(timerPersistenciaRef.current);
    timerPersistenciaRef.current = setTimeout(() => {
      timerPersistenciaRef.current = null;
      persistirAgora();
    }, ATRASO_PERSISTENCIA_MS);

    return () => {
      if (timerPersistenciaRef.current) {
        clearTimeout(timerPersistenciaRef.current);
        timerPersistenciaRef.current = null;
      }
    };
  }, [estado]);

  // pagehide drena UMA vez e congela a página. Callbacks/streams tardios e
  // qualquer escrita ficam selados pela época até uma restauração explícita.
  useEffect(() => {
    function aoSair() {
      if (congeladaRef.current) return;
      if (timerPersistenciaRef.current) {
        clearTimeout(timerPersistenciaRef.current);
        timerPersistenciaRef.current = null;
      }
      persistirAgora();
      congeladaRef.current = true;
      epocaRef.current += 1;
    }
    window.addEventListener("pagehide", aoSair);
    return () => window.removeEventListener("pagehide", aoSair);
  }, []);

  // BFCache: ao voltar, a página restaurada relê o envelope da identidade
  // viva em vez de confiar na memória congelada. Leitura bloqueada ou
  // identidade nula preservam a memória (única cópia), convertendo pendentes;
  // identidade diferente é isolada; logout jamais é revivido.
  useEffect(() => {
    function aoVoltar(event) {
      if (!event || event.persisted !== true) return;
      if (encerradoRef.current) return;

      const identidadeViva = identidadeAtual();
      abortarTodos();
      epocaRef.current += 1;
      emVooRef.current = {};
      setEmVoo({});
      congeladaRef.current = false;

      if (identidadeViva !== identidadeRef.current) {
        identidadeRef.current = identidadeViva;
        persistenciaFalhouRef.current = false;
        const lido =
          identidadeViva && typeof identidadeViva === "string"
            ? lerArmazenamento({ identidade: identidadeViva })
            : estadoVazio();
        estadoRef.current = lido;
        setEstado(lido);
        setAviso(null);
        return;
      }

      if (!identidadeViva || typeof identidadeViva !== "string") {
        const memoria = interromperPendentes(estadoRef.current);
        estadoRef.current = memoria;
        setEstado(memoria);
        return;
      }

      const leitura = lerArmazenamentoComStatus({ identidade: identidadeViva });
      if (leitura.disponivel && !persistenciaFalhouRef.current) {
        estadoRef.current = leitura.estado;
        setEstado(leitura.estado);
      } else {
        // Storage bloqueado/ilegível ou última escrita falhou: a memória é a
        // única cópia confiável e não pode ser descartada pelo envelope velho.
        const memoria = interromperPendentes(estadoRef.current);
        estadoRef.current = memoria;
        setEstado(memoria);
      }
      setAviso(null);
    }
    window.addEventListener("pageshow", aoVoltar);
    return () => window.removeEventListener("pageshow", aoVoltar);
  }, []);

  useEffect(() => {
    vivoRef.current = true;
    return () => {
      vivoRef.current = false;
      abortarTodos();
    };
  }, []);

  const escopoAtual = chaveDoEscopo(lerContextoDe(opcoesRef.current));
  escopoAtualRef.current = escopoAtual;
  const ativoId = estado.ativos[escopoAtual] ?? null;
  const conversaAtiva = ativoId
    ? estado.conversas.find((c) => c.id === ativoId && c.escopo === escopoAtual) ?? null
    : null;
  const conversaAtivaId = conversaAtiva ? conversaAtiva.id : null;
  const mensagens = conversaAtiva ? conversaAtiva.mensagens : [];
  const rascunho = conversaAtiva ? conversaAtiva.rascunho : estado.rascunhos[escopoAtual] ?? "";
  const conversas = estado.conversas
    .filter((c) => c.escopo === escopoAtual && c.mensagens.length > 0)
    .sort((a, b) => b.atualizadoEm - a.atualizadoEm)
    .map((c) => ({
      id: c.id,
      titulo: tituloDaConversa(c),
      atualizadoEm: c.atualizadoEm,
      estado: estadoDaConversa(c, emVoo),
    }));
  const enviando = Boolean(conversaAtivaId && emVoo[conversaAtivaId]);

  return {
    mensagens,
    enviando,
    aviso,
    enviar,
    parar,
    tentarDeNovo,
    novaConversa,
    limparAviso,
    rascunho,
    setRascunho,
    conversas,
    conversaAtivaId,
    selecionarConversa,
    encerrarSessao,
  };
}
