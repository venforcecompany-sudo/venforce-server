// frontend-react/src/components/chatIa/ChatIaDrawer.test.jsx
//
// O drawer é controlado pelo host: recebe `chat`/`contexto` por props e nunca
// importa hooks de estado. Fechar (×, ESC, overlay) só fecha a interface;
// apenas "Parar" cancelaria o stream (via `chat.parar`).

import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatIaDrawer } from "./ChatIaDrawer.jsx";

const AGORA = new Date(2026, 11, 3, 15, 30, 0).getTime();

function contextoPadrao(overrides = {}) {
  return {
    temContexto: true,
    resumoContexto: "Cliente: N97 · Conta: Mercado Livre",
    usarContexto: true,
    alternarContexto: vi.fn(),
    ...overrides,
  };
}

function criarChat(overrides = {}) {
  return {
    mensagens: [],
    enviando: false,
    aviso: null,
    rascunho: "",
    conversas: [],
    conversaAtivaId: null,
    enviar: vi.fn(() => true),
    parar: vi.fn(),
    tentarDeNovo: vi.fn(),
    novaConversa: vi.fn(),
    selecionarConversa: vi.fn(),
    setRascunho: vi.fn(),
    limparAviso: vi.fn(),
    ...overrides,
  };
}

function mensagemUsuario(overrides = {}) {
  return {
    id: "u1",
    papel: "user",
    conteudo: "Como está a margem desta conta?",
    estado: "pronta",
    ferramentas: [],
    criadoEm: AGORA - 60_000,
    ...overrides,
  };
}

function mensagemAssistente(overrides = {}) {
  return {
    id: "a1",
    papel: "assistant",
    conteudo: "A **margem** está em 22%.",
    estado: "pronta",
    ferramentas: [{ id: "t1", nome: "carteira_resumo", estado: "ok", erro: null }],
    criadoEm: AGORA,
    ...overrides,
  };
}

function conversas() {
  return [
    { id: "c1", titulo: "Margem de novembro", atualizadoEm: AGORA - 3_600_000, estado: "pronta" },
    { id: "c2", titulo: "Anúncios parados", atualizadoEm: AGORA - 7_200_000, estado: "interrompida" },
  ];
}

function Montagem({ chat, contexto = contextoPadrao() }) {
  const [aberto, setAberto] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setAberto(true)}>
        Abrir de novo
      </button>
      {aberto ? (
        <ChatIaDrawer aberto={aberto} onFechar={() => setAberto(false)} chat={chat} contexto={contexto} />
      ) : null}
    </>
  );
}

describe("ChatIaDrawer", () => {
  it("não renderiza o diálogo quando aberto=false", () => {
    render(<ChatIaDrawer aberto={false} onFechar={vi.fn()} chat={criarChat()} contexto={contextoPadrao()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renderiza a thread com texto plano do usuário, Markdown do assistente e ferramentas", async () => {
    const chat = criarChat({
      mensagens: [mensagemUsuario(), mensagemAssistente()],
    });

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);

    const log = await screen.findByRole("log");
    expect(log).toHaveAttribute("aria-live", "polite");
    expect(within(log).getByText("Como está a margem desta conta?")).toBeInTheDocument();
    expect(log.querySelector("strong")).toHaveTextContent("margem");
    expect(within(log).getByText("Consultou carteira")).toBeInTheDocument();
    expect(log.querySelectorAll(".chat-ia__avatar")).toHaveLength(2);
  });

  it("ESC fecha o painel sem cancelar o stream", async () => {
    const user = userEvent.setup();
    const chat = criarChat({ mensagens: [mensagemUsuario(), mensagemAssistente()], enviando: true });

    render(<Montagem chat={chat} />);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(chat.parar).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Abrir de novo" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("log").querySelector("strong")).toHaveTextContent("margem");
  });

  it("clique no overlay e botão fechar encerram só a interface", async () => {
    const user = userEvent.setup();
    const chat = criarChat({ enviando: true });

    render(<Montagem chat={chat} />);
    await screen.findByRole("dialog");
    fireEvent.pointerDown(document.querySelector(".vf-drawer-backdrop"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(chat.parar).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Abrir de novo" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(chat.parar).not.toHaveBeenCalled();
  });

  it("Parar é a única ação que cancela o stream", async () => {
    const user = userEvent.setup();
    const chat = criarChat({ mensagens: [mensagemUsuario()], enviando: true });

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);

    expect(screen.queryByRole("button", { name: "Enviar" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Parar" }));
    expect(chat.parar).toHaveBeenCalledTimes(1);
  });

  it("mostra recentes do escopo com título, horário e estado, e permite voltar a uma", async () => {
    const user = userEvent.setup();
    const chat = criarChat({
      mensagens: [mensagemUsuario(), mensagemAssistente()],
      conversas: conversas(),
      conversaAtivaId: "c1",
    });

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);

    const alternar = screen.getByRole("button", { name: /Recentes/ });
    expect(alternar).toHaveAttribute("aria-expanded", "false");
    expect(alternar).toHaveAttribute("aria-controls", "chat-ia-recentes");
    expect(screen.queryByRole("button", { name: /Margem de novembro/ })).not.toBeInTheDocument();

    await user.click(alternar);
    expect(alternar).toHaveAttribute("aria-expanded", "true");
    const painel = document.getElementById("chat-ia-recentes");
    expect(painel).not.toBeNull();

    const ativa = within(painel).getByRole("button", { name: /Margem de novembro/ });
    expect(ativa).toHaveAttribute("aria-current", "true");
    expect(within(ativa).getByText("Concluída")).toBeInTheDocument();

    const outra = within(painel).getByRole("button", { name: /Anúncios parados/ });
    expect(within(outra).getByText("Interrompida")).toBeInTheDocument();

    await user.click(outra);
    expect(chat.selecionarConversa).toHaveBeenCalledWith("c2");
    expect(alternar).toHaveAttribute("aria-expanded", "false");
  });

  it("Nova conversa preserva a atual mesmo com stream em voo", async () => {
    const user = userEvent.setup();
    const chat = criarChat({ mensagens: [mensagemUsuario()], enviando: true });

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);

    await user.click(screen.getByRole("button", { name: "Nova conversa" }));
    expect(chat.novaConversa).toHaveBeenCalledTimes(1);
  });

  it("selecionar uma recente continua disponível durante o stream", async () => {
    const user = userEvent.setup();
    const chat = criarChat({
      mensagens: [mensagemUsuario()],
      enviando: true,
      conversas: conversas(),
      conversaAtivaId: "c1",
    });

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);

    await user.click(screen.getByRole("button", { name: /Recentes/ }));
    await user.click(screen.getByRole("button", { name: /Anúncios parados/ }));
    expect(chat.selecionarConversa).toHaveBeenCalledWith("c2");
  });

  it("composer usa o rascunho do host, envia com Enter e limpa só quando aceito", () => {
    const chat = criarChat({ rascunho: "Pergunta em rascunho" });
    const { rerender } = render(
      <ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />
    );

    const campo = screen.getByRole("textbox", { name: "Mensagem para o assistente" });
    expect(campo).toHaveValue("Pergunta em rascunho");

    fireEvent.change(campo, { target: { value: "Nova pergunta" } });
    expect(chat.setRascunho).toHaveBeenCalledWith("Nova pergunta");

    fireEvent.keyDown(campo, { key: "Enter" });
    expect(chat.enviar).toHaveBeenCalledWith("Pergunta em rascunho");
    expect(chat.setRascunho).toHaveBeenCalledWith("");

    const recusado = criarChat({ rascunho: "Inválida", enviar: vi.fn(() => false) });
    rerender(<ChatIaDrawer aberto onFechar={vi.fn()} chat={recusado} contexto={contextoPadrao()} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Mensagem para o assistente" }), { key: "Enter" });
    expect(recusado.setRascunho).not.toHaveBeenCalledWith("");
  });

  it("Shift+Enter e composição IME não enviam", () => {
    const chat = criarChat({ rascunho: "Linha 1" });

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);
    const campo = screen.getByRole("textbox", { name: "Mensagem para o assistente" });

    fireEvent.keyDown(campo, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(campo, { key: "Enter", isComposing: true });

    expect(chat.enviar).not.toHaveBeenCalled();
  });

  it("mostra aviso do host como alerta e o limpa ao digitar", () => {
    const chat = criarChat({ rascunho: "oi", aviso: "Muitas mensagens; aguarde um pouco." });

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Muitas mensagens");
    fireEvent.change(screen.getByRole("textbox", { name: "Mensagem para o assistente" }), {
      target: { value: "oi!" },
    });
    expect(chat.limparAviso).toHaveBeenCalled();
  });

  it("segue o streaming só quando o usuário está perto do fim e oferece voltar ao final", () => {
    const primeira = mensagemUsuario();
    const segunda = mensagemAssistente();
    const chat = criarChat({ mensagens: [primeira] });

    const { rerender } = render(
      <ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />
    );
    const log = screen.getByRole("log");
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 500 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 200 });

    // perto do fim: acompanha
    log.scrollTop = 320;
    fireEvent.scroll(log);
    rerender(
      <ChatIaDrawer
        aberto
        onFechar={vi.fn()}
        chat={criarChat({ mensagens: [primeira, segunda] })}
        contexto={contextoPadrao()}
      />
    );
    expect(log.scrollTop).toBe(500);

    // afastado: não puxa o scroll de volta e mostra a affordance
    log.scrollTop = 0;
    fireEvent.scroll(log);
    rerender(
      <ChatIaDrawer
        aberto
        onFechar={vi.fn()}
        chat={criarChat({ mensagens: [primeira, segunda, { ...segunda, id: "a2", conteudo: "delta novo" }] })}
        contexto={contextoPadrao()}
      />
    );
    expect(log.scrollTop).toBe(0);
    const voltar = screen.getByRole("button", { name: "Ir para o final" });
    fireEvent.click(voltar);
    expect(log.scrollTop).toBe(500);
    expect(screen.queryByRole("button", { name: "Ir para o final" })).not.toBeInTheDocument();
  });

  it("estado vazio acessível, sem ações sem função", () => {
    const chat = criarChat();

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);

    expect(screen.getByText("Pergunte sobre os dados da operação.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enviar" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Nova conversa" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Recentes/ })).toBeDisabled();
  });

  it("mostra o contexto atual e oferece desligá-lo", async () => {
    const user = userEvent.setup();
    const contexto = contextoPadrao();
    const chat = criarChat();

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contexto} />);
    expect(screen.getByText("Cliente: N97 · Conta: Mercado Livre")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Não usar contexto" }));
    expect(contexto.alternarContexto).toHaveBeenCalledTimes(1);
  });

  it("contexto desligado: mostra 'Conversa sem contexto' e mantém o botão de reativar", async () => {
    const user = userEvent.setup();
    const contexto = contextoPadrao({ usarContexto: false });
    const chat = criarChat();

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contexto} />);

    const chip = screen.getByText("Conversa sem contexto");
    expect(chip).toHaveClass("chat-ia__chip");
    expect(screen.queryByText("Cliente: N97 · Conta: Mercado Livre")).not.toBeInTheDocument();
    expect(chip.getAttribute("title") || "").not.toContain("usados como dica");

    const reativar = screen.getByRole("button", { name: "Usar contexto" });
    expect(reativar).toHaveAttribute("aria-pressed", "true");
    await user.click(reativar);
    expect(contexto.alternarContexto).toHaveBeenCalledTimes(1);
  });

  it("sem contexto selecionado explica que a conversa segue sem cliente/conta", () => {
    const chat = criarChat();

    render(
      <ChatIaDrawer
        aberto
        onFechar={vi.fn()}
        chat={chat}
        contexto={contextoPadrao({ temContexto: false, resumoContexto: null })}
      />
    );
    expect(screen.getByText(/Nenhum cliente\/conta selecionado/)).toBeInTheDocument();
  });

  it("marca a thread como ocupada durante o streaming", () => {
    const chat = criarChat({ mensagens: [mensagemUsuario()], enviando: true });

    render(<ChatIaDrawer aberto onFechar={vi.fn()} chat={chat} contexto={contextoPadrao()} />);

    expect(screen.getByRole("log")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("textbox", { name: "Mensagem para o assistente" })).toBeEnabled();
  });
});
