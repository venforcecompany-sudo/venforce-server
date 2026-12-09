// frontend-react/src/components/chatIa/ChatIaDrawer.jsx
//
// Apresentação do Assistente IA. O drawer é CONTROLADO PELO HOST: recebe
// `chat` (mensagens, rascunho, recentes e ações) e `contexto` por props e não
// importa `useChatIa`/`useChatContexto`. Assim fechar o painel (×, ESC,
// overlay, foco devolvido) só desmonta a interface; o stream e o estado
// continuam no host. Apenas "Parar" cancela a resposta.
//
// Casca `VFDrawer` (Radix): foco preso, ESC, clique fora, atalho e saída
// animada. O marcador `data-vf-chat-ia` fica no `<aside>` renderizado no
// portal, para o atalho Alt+/ do shell reconhecer o foco dentro do drawer.

import { useEffect, useRef, useState } from "react";
import { VFButton, VFDrawer, VFTextarea } from "../ui/index.js";
import { MensagemChat } from "./MensagemChat.jsx";

const LIMITE_PERTO_DO_FIM = 72;
const ID_PAINEL_RECENTES = "chat-ia-recentes";

const ROTULOS_ESTADO_CONVERSA = {
  pronta: "Concluída",
  streaming: "Em andamento",
  interrompida: "Interrompida",
  erro: "Com erro",
};

function dataValida(valor) {
  if (valor == null) return null;
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data;
}

function horarioCurto(data) {
  return data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function quandoConversa(valor) {
  const data = dataValida(valor);
  if (!data) return null;
  const agora = new Date();
  const mesmoDia =
    data.getDate() === agora.getDate() &&
    data.getMonth() === agora.getMonth() &&
    data.getFullYear() === agora.getFullYear();
  const hora = horarioCurto(data);
  if (mesmoDia) return { texto: hora, iso: data.toISOString(), titulo: data.toLocaleString("pt-BR") };
  const dia = data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  return { texto: `${dia} ${hora}`, iso: data.toISOString(), titulo: data.toLocaleString("pt-BR") };
}

function IconeRecentes() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 2.6-6.4" />
      <path d="M3 4.5V9h4.5" />
      <path d="M12 8v4.5l3 1.8" />
    </svg>
  );
}

function IconeFinal() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 4v13" />
      <path d="M6.5 11.5 12 17l5.5-5.5" />
    </svg>
  );
}

/**
 * Lista compacta das conversas recentes do escopo efetivo. O host já entrega
 * só as conversas da identidade/contexto atuais; aqui não há filtro extra.
 */
function PainelRecentes({ conversas, conversaAtivaId, onEscolher, oculto }) {
  return (
    <div className="chat-ia__recentes" id={ID_PAINEL_RECENTES} hidden={oculto}>
      <p className="chat-ia__recentes-titulo">Conversas neste contexto</p>
      <ul className="chat-ia__recentes-lista">
        {conversas.map((conversa) => {
          const quando = quandoConversa(conversa.atualizadoEm);
          const ativa = conversa.id === conversaAtivaId;
          const estado = ROTULOS_ESTADO_CONVERSA[conversa.estado] || null;

          return (
            <li key={conversa.id}>
              <button
                type="button"
                className={`chat-ia__recente${ativa ? " is-ativa" : ""}`}
                aria-current={ativa ? "true" : undefined}
                onClick={() => onEscolher(conversa.id)}
              >
                <span className="chat-ia__recente-titulo">{conversa.titulo || "Conversa sem título"}</span>
                <span className="chat-ia__recente-meta">
                  {quando ? (
                    <time dateTime={quando.iso} title={quando.titulo}>
                      {quando.texto}
                    </time>
                  ) : null}
                  {estado ? (
                    <span className={`chat-ia__recente-estado is-${conversa.estado || "pronta"}`}>{estado}</span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * @param {{
 *   aberto?: boolean,
 *   onFechar?: () => void,
 *   chat?: {
 *     mensagens?: Array<object>,
 *     enviando?: boolean,
 *     aviso?: string | null,
 *     rascunho?: string,
 *     conversas?: Array<{ id: string, titulo?: string, atualizadoEm?: number, estado?: string }>,
 *     conversaAtivaId?: string | null,
 *     enviar?: (texto: string) => boolean | void,
 *     parar?: () => void,
 *     tentarDeNovo?: () => void,
 *     novaConversa?: () => void,
 *     selecionarConversa?: (id: string) => void,
 *     setRascunho?: (texto: string) => void,
 *     limparAviso?: () => void,
 *   },
 *   contexto?: {
 *     temContexto?: boolean,
 *     resumoContexto?: string | null,
 *     usarContexto?: boolean,
 *     alternarContexto?: () => void,
 *   },
 * }} props
 */
export function ChatIaDrawer({ aberto = true, onFechar, chat, contexto }) {
  const [recentesAbertas, setRecentesAbertas] = useState(false);
  const [mostrarVoltar, setMostrarVoltar] = useState(false);
  const listaRef = useRef(null);
  const textareaRef = useRef(null);
  const pertoDoFimRef = useRef(true);
  const conversaAnteriorRef = useRef(chat?.conversaAtivaId ?? null);
  const estavaAbertoRef = useRef(aberto !== false);

  const mensagens = Array.isArray(chat?.mensagens) ? chat.mensagens : [];
  const conversas = Array.isArray(chat?.conversas) ? chat.conversas : [];
  const rascunho = typeof chat?.rascunho === "string" ? chat.rascunho : "";
  const enviando = Boolean(chat?.enviando);
  const aviso = typeof chat?.aviso === "string" && chat.aviso ? chat.aviso : null;
  const vazio = mensagens.length === 0;
  const temConversa = !vazio || chat?.conversaAtivaId != null;
  const conversaAtiva = chat?.conversaAtivaId ?? null;
  // Cliente/conta pode existir no Shell com o envio desligado. Nesse estado a
  // conversa NÃO usa esses dados: o chip não pode afirmar o contrário.
  const contextoLigado = contexto?.usarContexto !== false;

  // O stream chega por props. Só acompanhamos o fim quando o usuário já
  // estava perto dele; quem rolou para ler algo antigo não é puxado de volta.
  // Ao reabrir o painel ou trocar de conversa, a thread começa no fim.
  useEffect(() => {
    if (aberto === false) {
      estavaAbertoRef.current = false;
      return;
    }

    const lista = listaRef.current;
    if (!lista) return;

    const reabriu = !estavaAbertoRef.current;
    estavaAbertoRef.current = true;

    if (reabriu || conversaAnteriorRef.current !== conversaAtiva) {
      conversaAnteriorRef.current = conversaAtiva;
      pertoDoFimRef.current = true;
      setMostrarVoltar(false);
      lista.scrollTop = lista.scrollHeight;
      return;
    }

    if (pertoDoFimRef.current) lista.scrollTop = lista.scrollHeight;
  }, [mensagens, conversaAtiva, aberto]);

  useEffect(() => {
    if (conversas.length === 0) setRecentesAbertas(false);
  }, [conversas.length]);

  function medirDistanciaDoFim() {
    const lista = listaRef.current;
    if (!lista) return null;
    return lista.scrollHeight - lista.scrollTop - lista.clientHeight;
  }

  function aoRolar() {
    const distancia = medirDistanciaDoFim();
    if (distancia == null) return;
    const perto = distancia <= LIMITE_PERTO_DO_FIM;
    pertoDoFimRef.current = perto;
    setMostrarVoltar(!perto);
  }

  function irParaOFinal() {
    pertoDoFimRef.current = true;
    setMostrarVoltar(false);
    const lista = listaRef.current;
    if (lista) lista.scrollTop = lista.scrollHeight;
  }

  function enviarAtual() {
    if (enviando || !rascunho.trim() || typeof chat?.enviar !== "function") return;
    const aceito = chat.enviar(rascunho);
    if (aceito !== false) chat?.setRascunho?.("");
  }

  function aoTeclar(event) {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent?.isComposing) return;
    event.preventDefault();
    enviarAtual();
  }

  function alternarRecentes() {
    setRecentesAbertas((v) => !v);
  }

  function escolherConversa(id) {
    chat?.selecionarConversa?.(id);
    setRecentesAbertas(false);
  }

  function iniciarNovaConversa() {
    chat?.novaConversa?.();
    setRecentesAbertas(false);
  }

  if (aberto === false) return null;

  return (
    <VFDrawer
      title="Assistente IA"
      subtitle="Pergunte sobre carteira, vendas, anúncios, margem e Ads."
      size="md"
      onClose={onFechar}
      initialFocusRef={textareaRef}
      bodyClassName="chat-ia__body"
      headerClassName="chat-ia__header"
      titleClassName="chat-ia__titulo"
      footerClassName="chat-ia__footer"
      className="chat-ia__drawer"
      data-vf-chat-ia="drawer"
      footer={
        <div className="chat-ia__composer">
          {aviso ? (
            <p className="chat-ia__aviso" role="alert">
              {aviso}
            </p>
          ) : null}

          <VFTextarea
            ref={textareaRef}
            value={rascunho}
            rows={2}
            placeholder="Ex.: como está a margem desta conta no mês?"
            aria-label="Mensagem para o assistente"
            onChange={(e) => {
              chat?.setRascunho?.(e.target.value);
              if (aviso) chat?.limparAviso?.();
            }}
            onKeyDown={aoTeclar}
          />

          <div className="chat-ia__acoes">
            <p className="chat-ia__dica">Enter envia · Shift+Enter quebra linha</p>
            <div className="chat-ia__acoes-principais">
              {enviando ? (
                <VFButton variant="danger" onClick={() => chat?.parar?.()} disabled={typeof chat?.parar !== "function"}>
                  Parar
                </VFButton>
              ) : (
                <VFButton
                  variant="primary"
                  onClick={enviarAtual}
                  disabled={!rascunho.trim() || typeof chat?.enviar !== "function"}
                >
                  Enviar
                </VFButton>
              )}
            </div>
          </div>
        </div>
      }
    >
      {contexto ? (
        contexto.temContexto ? (
          <div className="chat-ia__contexto">
            <span
              className="chat-ia__chip"
              title={
                contextoLigado
                  ? "Cliente e conta usados como dica nesta conversa"
                  : "O contexto está desligado nesta conversa"
              }
            >
              {contextoLigado
                ? contexto.resumoContexto || "Contexto de cliente ativo"
                : "Conversa sem contexto"}
            </span>
            <button
              type="button"
              className="vf-btn vf-btn--ghost vf-btn--sm"
              aria-pressed={!contextoLigado}
              onClick={() => contexto.alternarContexto?.()}
            >
              {contextoLigado ? "Não usar contexto" : "Usar contexto"}
            </button>
          </div>
        ) : (
          <p className="chat-ia__sem-contexto">
            Nenhum cliente/conta selecionado no Shell. A conversa segue sem contexto.
          </p>
        )
      ) : null}

      <div className="chat-ia__conversas">
        <div className="chat-ia__conversas-barra">
          <button
            type="button"
            className="vf-btn vf-btn--ghost vf-btn--sm chat-ia__recentes-toggle"
            aria-expanded={recentesAbertas}
            aria-controls={ID_PAINEL_RECENTES}
            disabled={conversas.length === 0}
            title={conversas.length === 0 ? "Nenhuma conversa salva neste contexto" : undefined}
            onClick={alternarRecentes}
          >
            <IconeRecentes />
            <span>Recentes</span>
            {conversas.length > 0 ? <span className="chat-ia__contador">{conversas.length}</span> : null}
          </button>

          <VFButton
            variant="ghost"
            size="sm"
            onClick={iniciarNovaConversa}
            disabled={!temConversa || typeof chat?.novaConversa !== "function"}
          >
            Nova conversa
          </VFButton>
        </div>

        <PainelRecentes
          conversas={conversas}
          conversaAtivaId={conversaAtiva}
          onEscolher={escolherConversa}
          oculto={!recentesAbertas}
        />
      </div>

      <div className="chat-ia__thread">
        <div
          className="chat-ia__mensagens"
          ref={listaRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          aria-busy={enviando ? "true" : undefined}
          aria-label="Conversa com o assistente"
          onScroll={aoRolar}
        >
          {vazio ? (
            <div className="chat-ia__vazio">
              <p className="chat-ia__vazio-titulo">Pergunte sobre os dados da operação.</p>
              <p className="chat-ia__vazio-descricao">
                O assistente consulta carteira, vendas, produtos, anúncios, margem, Ads e reputação — sempre respeitando
                a carteira que você pode ver.
              </p>
            </div>
          ) : (
            mensagens.map((mensagem, indice) => (
              <MensagemChat
                key={mensagem?.id ?? indice}
                mensagem={mensagem}
                onTentarDeNovo={indice === mensagens.length - 1 ? chat?.tentarDeNovo : undefined}
              />
            ))
          )}
        </div>

        {mostrarVoltar ? (
          <button type="button" className="chat-ia__voltar" onClick={irParaOFinal} aria-label="Ir para o final">
            <IconeFinal />
            <span>Ir para o final</span>
          </button>
        ) : null}
      </div>
    </VFDrawer>
  );
}
