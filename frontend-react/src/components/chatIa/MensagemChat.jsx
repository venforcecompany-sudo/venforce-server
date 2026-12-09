// frontend-react/src/components/chatIa/MensagemChat.jsx
//
// Composição de uma mensagem, no espírito do Message/Avatar/Content/Footer:
// linha, avatar, conteúdo e rodapé com autor + horário local. O texto do
// usuário é sempre plano (o que a pessoa digitou); o do assistente mantém o
// Markdown mínimo seguro e as ferramentas usadas. "Interrompida"/"erro"
// continuam visíveis e oferecem "Tentar de novo".

import { VFButton } from "../ui/index.js";
import { MarkdownMinimo } from "./markdownMinimo.jsx";
import { ToolStatus } from "./ToolStatus.jsx";

const ROTULOS_ESTADO = {
  streaming: "Respondendo",
  interrompida: "Interrompida",
  erro: "Erro",
};

function horarioLocal(criadoEm) {
  if (criadoEm == null) return null;
  const data = new Date(criadoEm);
  if (Number.isNaN(data.getTime())) return null;
  return {
    texto: data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
    iso: data.toISOString(),
    titulo: data.toLocaleString("pt-BR"),
  };
}

function IconePessoa() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="3.2" />
      <path d="M5.5 20c.6-3.4 3.2-5.4 6.5-5.4s5.9 2 6.5 5.4" />
    </svg>
  );
}

function IconeAssistente() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3.5l1.6 4.1 4.1 1.6-4.1 1.6L12 15l-1.6-4.2-4.1-1.6 4.1-1.6L12 3.5z" />
      <path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" />
    </svg>
  );
}

/**
 * @param {{
 *   mensagem: {
 *     id: string,
 *     papel: "user" | "assistant",
 *     conteudo: string,
 *     estado?: "pronta" | "streaming" | "interrompida" | "erro",
 *     ferramentas?: Array<{ id: string, nome: string, estado: string, erro?: string | null }>,
 *     erro?: string | null,
 *     criadoEm?: number,
 *   },
 *   onTentarDeNovo?: () => void,
 * }} props
 */
export function MensagemChat({ mensagem, onTentarDeNovo }) {
  const ehUsuario = mensagem?.papel === "user";
  const horario = horarioLocal(mensagem?.criadoEm);
  const rotuloEstado = ROTULOS_ESTADO[mensagem?.estado] || null;
  const podeTentarDeNovo =
    !ehUsuario && (mensagem?.estado === "interrompida" || mensagem?.estado === "erro") && typeof onTentarDeNovo === "function";

  return (
    <article className={`chat-ia__msg chat-ia__msg--${ehUsuario ? "usuario" : "assistente"}`}>
      <span className={`chat-ia__avatar chat-ia__avatar--${ehUsuario ? "usuario" : "assistente"}`} aria-hidden="true">
        {ehUsuario ? <IconePessoa /> : <IconeAssistente />}
      </span>

      <div className="chat-ia__msg-conteudo">
        <div className="chat-ia__bolha">
          {ehUsuario ? (
            <p className="chat-ia__texto-usuario">{mensagem.conteudo}</p>
          ) : (
            <>
              {mensagem.conteudo ? <MarkdownMinimo texto={mensagem.conteudo} /> : null}
              {mensagem.estado === "streaming" && !mensagem.conteudo ? (
                <span className="chat-ia__digitando" aria-label="Gerando resposta">
                  <span />
                  <span />
                  <span />
                </span>
              ) : null}

              <ToolStatus ferramentas={mensagem.ferramentas} />

              {mensagem.erro ? (
                <p className="chat-ia__erro" role="alert">
                  {mensagem.erro}
                </p>
              ) : null}

              {mensagem.estado === "interrompida" && !mensagem.erro ? (
                <p className="chat-ia__interrompida">Resposta interrompida.</p>
              ) : null}

              {podeTentarDeNovo ? (
                <div className="chat-ia__msg-acoes">
                  <VFButton size="sm" onClick={() => onTentarDeNovo()}>
                    Tentar de novo
                  </VFButton>
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="chat-ia__msg-rodape">
          <span className="chat-ia__msg-autor">{ehUsuario ? "Você" : "Assistente IA"}</span>
          {horario ? (
            <>
              <span className="chat-ia__msg-sep" aria-hidden="true">
                ·
              </span>
              <time className="chat-ia__msg-hora" dateTime={horario.iso} title={horario.titulo}>
                {horario.texto}
              </time>
            </>
          ) : null}
          {rotuloEstado ? (
            <>
              <span className="chat-ia__msg-sep" aria-hidden="true">
                ·
              </span>
              <span className={`chat-ia__msg-estado is-${mensagem.estado}`}>{rotuloEstado}</span>
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
}
