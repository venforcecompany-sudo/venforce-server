// frontend-react/src/chat-ia-main.jsx
//
// Ponto de entrada da ilha do Assistente IA. Diferente das outras ilhas, não
// tem uma página própria no fluxo do usuário: o shell (Portal/vf-shell.js)
// injeta este bundle sob demanda no primeiro clique e o drawer monta em
// `document.body`, por cima da página atual.
//
// Idempotente: se o bundle for carregado duas vezes, a segunda execução não
// cria outro root nem registra outro listener.

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary.jsx";
import { ChatIaDrawer } from "./components/chatIa/ChatIaDrawer.jsx";
import { useChatContexto } from "./hooks/useChatContexto.js";
import { useChatIa } from "./hooks/useChatIa.js";
import { getToken, getUsuario } from "./services/apiClient.js";
import "./styles/chat-ia.css";

function lerIdentidade() {
  const id = getUsuario().id;
  if ((typeof id !== "string" && typeof id !== "number") || !String(id).trim()) return null;
  const token = getToken();
  const partes = token?.split(".");
  if (partes?.length !== 3 || !partes[2]) return null;

  try {
    // A API continua validando o JWT. O chat usa apenas ID e datas de
    // emissão/expiração para reconhecer a mesma sessão entre páginas.
    const { id: idToken, iat, exp } = JSON.parse(atob(partes[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (String(idToken) !== String(id) || !Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) ||
        iat >= exp || exp <= Date.now() / 1000) return null;
    return JSON.stringify([String(id), iat, exp]);
  } catch {
    return null;
  }
}

function SessaoChatIa({ aberto, fechar, encerrar, identidade }) {
  const contexto = useChatContexto();
  const chat = useChatIa({ identidade, getIdentidade: lerIdentidade, contexto: contexto.contextoParaEnvio });
  const { encerrarSessao } = chat;

  useEffect(() => {
    function aoSair() {
      encerrarSessao();
      encerrar();
    }
    document.addEventListener("vf:chat-ia:logout", aoSair);
    return () => document.removeEventListener("vf:chat-ia:logout", aoSair);
  }, [encerrarSessao, encerrar]);

  return <ChatIaDrawer aberto={aberto} onFechar={fechar} chat={chat} contexto={contexto} />;
}

export function ChatIaHost({ abrirInicial }) {
  const [aberto, setAberto] = useState(abrirInicial);
  const [identidade, setIdentidade] = useState(lerIdentidade);
  const [encerrada, setEncerrada] = useState(false);

  useEffect(() => {
    function atualizarIdentidade() {
      setIdentidade(lerIdentidade());
    }
    function aoMudarStorage(event) {
      if (event.key === null || event.key === "vf-token" || event.key === "vf-user") atualizarIdentidade();
    }
    function alternar() {
      atualizarIdentidade();
      setAberto((v) => !v);
    }
    document.addEventListener("vf:chat-ia:toggle", alternar);
    window.addEventListener("storage", aoMudarStorage);
    window.addEventListener("focus", atualizarIdentidade);
    window.addEventListener("pageshow", atualizarIdentidade);
    return () => {
      document.removeEventListener("vf:chat-ia:toggle", alternar);
      window.removeEventListener("storage", aoMudarStorage);
      window.removeEventListener("focus", atualizarIdentidade);
      window.removeEventListener("pageshow", atualizarIdentidade);
    };
  }, []);

  if (encerrada) return null;
  return (
    <SessaoChatIa
      key={identidade}
      aberto={aberto}
      fechar={() => setAberto(false)}
      encerrar={() => setEncerrada(true)}
      identidade={identidade}
    />
  );
}

function iniciar() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__vfChatIaIniciado) return;
  window.__vfChatIaIniciado = true;

  // O loader do shell marca a flag antes de injetar o script. Lemos e
  // limpamos aqui para abrir uma única vez.
  const abrirInicial = window.__vfChatIaAbrirAoCarregar === true;
  window.__vfChatIaAbrirAoCarregar = false;

  let container = document.getElementById("vf-chat-ia-root");
  if (!container) {
    container = document.createElement("div");
    container.id = "vf-chat-ia-root";
    document.body.appendChild(container);
  }

  createRoot(container).render(
    <StrictMode>
      <ErrorBoundary>
        <ChatIaHost abrirInicial={abrirInicial} />
      </ErrorBoundary>
    </StrictMode>
  );
}

iniciar();
