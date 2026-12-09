// frontend-react/src/hooks/useChatContexto.js
//
// Ponte React ↔ contexto operacional do Shell (Portal/vf-context.js) para o
// chat de IA. Existe um hook PRÓPRIO porque o bundle `chat-ia` é carregado sob
// demanda: quando ele executa, o último evento `vf:context` já passou. O
// `useVfContext` compartilhado registra o listener só no carregamento do
// módulo e começaria em BOOT para sempre neste cenário (relatório 04 §6.1.7).
//
// Aqui a leitura começa pelo snapshot SÍNCRONO (`getSnapshot()`) e só depois
// assina as mudanças. Nada de token/dado de cliente em storage: o contexto
// enviado ao servidor é só uma DICA (`clienteId`/`clienteContaId`); quem
// revalida a carteira continua sendo a API.

import { useEffect, useState } from "react";

export const STATE_BOOT = "BOOT";
export const STATE_ACCOUNT_CHOICE_REQUIRED = "ACCOUNT_CHOICE_REQUIRED";

function lerSnapshot() {
  try {
    return window.VF?.context?.getSnapshot?.() ?? null;
  } catch {
    return null;
  }
}

function nomeDoCliente(snapshot) {
  const cliente = snapshot?.cliente;
  const id = snapshot?.context?.clienteId;
  if (!cliente || id == null || String(cliente.id) !== String(id)) return null;
  return typeof cliente.nome === "string" && cliente.nome.trim() ? cliente.nome.trim() : null;
}

export function useChatContexto() {
  const [snapshot, setSnapshot] = useState(lerSnapshot);
  const [usarContexto, setUsarContexto] = useState(true);

  useEffect(() => {
    // Entre a montagem do React e este efeito o contexto pode ter mudado:
    // relê o snapshot atual antes de assinar.
    setSnapshot(lerSnapshot());

    function aoAtualizar(event) {
      setSnapshot(event?.detail ?? lerSnapshot());
    }

    const store = (typeof window !== "undefined" && window.VF && window.VF.context) || null;
    let cancelar = null;

    if (store && typeof store.subscribe === "function") {
      // `subscribe` já entrega o snapshot atual de forma síncrona.
      try {
        cancelar = store.subscribe((snap) => setSnapshot(snap));
      } catch {
        cancelar = null;
      }
    }

    // A ponte DOM é o caminho garantido quando não há `subscribe` (ou quando
    // `window.VF` ainda não existe). Se os dois existirem, o estado só é
    // reatribuído ao mesmo snapshot — sem efeito colateral.
    document.addEventListener("vf:context", aoAtualizar);

    return () => {
      document.removeEventListener("vf:context", aoAtualizar);
      if (typeof cancelar === "function") cancelar();
    };
  }, []);

  const clienteId = snapshot?.context?.clienteId ?? null;
  const clienteContaId = snapshot?.context?.clienteContaId ?? null;
  const contaEscolhaPendente = snapshot?.state === STATE_ACCOUNT_CHOICE_REQUIRED;
  const clienteNome = nomeDoCliente(snapshot);
  const contaNome =
    typeof snapshot?.meta?.nome === "string" && snapshot.meta.nome.trim() ? snapshot.meta.nome.trim() : null;

  let contextoParaEnvio;
  if (usarContexto && clienteId != null) {
    contextoParaEnvio = { clienteId };
    // Em ACCOUNT_CHOICE_REQUIRED ainda não há conta escolhida: manda só o
    // cliente para o servidor resolver com o que tem.
    if (!contaEscolhaPendente && clienteContaId != null) contextoParaEnvio.clienteContaId = clienteContaId;
  }

  return {
    snapshot,
    state: snapshot?.state ?? STATE_BOOT,
    clienteId,
    clienteContaId,
    clienteNome,
    contaNome,
    marketplace: snapshot?.meta?.marketplace ?? null,
    temContexto: clienteId != null,
    contaEscolhaPendente,
    usarContexto,
    setUsarContexto,
    alternarContexto: () => setUsarContexto((v) => !v),
    contextoParaEnvio,
    resumoContexto:
      clienteId != null
        ? [clienteNome ? `Cliente: ${clienteNome}` : null, contaNome ? `Conta: ${contaNome}` : null]
            .filter(Boolean)
            .join(" · ") || "Contexto de cliente ativo"
        : null,
  };
}
