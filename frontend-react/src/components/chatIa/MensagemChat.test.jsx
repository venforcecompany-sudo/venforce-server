// frontend-react/src/components/chatIa/MensagemChat.test.jsx
//
// Composição da mensagem (linha + avatar + conteúdo + rodapé). O texto do
// usuário é plano; o do assistente mantém o Markdown mínimo e as ferramentas.

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MensagemChat } from "./MensagemChat.jsx";

function horarioEsperado(ms) {
  return new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

describe("MensagemChat", () => {
  it("usuário: linha com avatar, texto plano e horário local no rodapé", () => {
    const criadoEm = new Date(2026, 11, 3, 14, 5, 0).getTime();
    render(
      <MensagemChat
        mensagem={{
          id: "u1",
          papel: "user",
          conteudo: "**não é markdown** <b>texto</b>",
          estado: "pronta",
          ferramentas: [],
          criadoEm,
        }}
      />
    );

    const mensagem = screen.getByRole("article");
    expect(mensagem).toHaveClass("chat-ia__msg", "chat-ia__msg--usuario");
    expect(mensagem.querySelector(".chat-ia__avatar")).not.toBeNull();
    expect(mensagem.querySelector(".chat-ia__bolha")).toHaveTextContent("**não é markdown** <b>texto</b>");
    expect(mensagem.querySelector("strong")).toBeNull();
    expect(mensagem.querySelector("b")).toBeNull();

    const rodape = mensagem.querySelector(".chat-ia__msg-rodape");
    expect(rodape).not.toBeNull();
    expect(rodape).toHaveTextContent("Você");
    expect(rodape.querySelector("time")).toHaveTextContent(horarioEsperado(criadoEm));
    expect(rodape.querySelector("time")).toHaveAttribute("datetime", new Date(criadoEm).toISOString());
  });

  it("assistente: Markdown, ferramentas e estado de erro com retry", async () => {
    const user = userEvent.setup();
    const tentarDeNovo = vi.fn();
    const criadoEm = new Date(2026, 11, 3, 14, 6, 0).getTime();

    render(
      <MensagemChat
        mensagem={{
          id: "a1",
          papel: "assistant",
          conteudo: "A **margem** está saudável.",
          estado: "erro",
          erro: "Falha ao consultar vendas.",
          ferramentas: [
            { id: "t1", nome: "carteira_resumo", estado: "ok", erro: null },
            { id: "t2", nome: "vendas_prejuizo", estado: "ok", erro: null },
          ],
          criadoEm,
        }}
        onTentarDeNovo={tentarDeNovo}
      />
    );

    const mensagem = screen.getByRole("article");
    expect(mensagem).toHaveClass("chat-ia__msg--assistente");
    expect(mensagem.querySelector("strong")).toHaveTextContent("margem");
    expect(screen.getByText("Consultou carteira")).toBeInTheDocument();
    expect(screen.getByText("Consultou vendas com prejuízo")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Falha ao consultar vendas.");
    expect(mensagem.querySelector(".chat-ia__msg-rodape time")).toHaveTextContent(horarioEsperado(criadoEm));

    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(tentarDeNovo).toHaveBeenCalledTimes(1);
  });

  it("interrompida sem erro continua visível e oferece retry", async () => {
    const user = userEvent.setup();
    const tentarDeNovo = vi.fn();

    render(
      <MensagemChat
        mensagem={{
          id: "a2",
          papel: "assistant",
          conteudo: "resposta parcial",
          estado: "interrompida",
          ferramentas: [],
          criadoEm: Date.now(),
        }}
        onTentarDeNovo={tentarDeNovo}
      />
    );

    expect(screen.getByText("Resposta interrompida.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(tentarDeNovo).toHaveBeenCalledTimes(1);
  });

  it("não inventa horário quando criadoEm está ausente", () => {
    render(
      <MensagemChat
        mensagem={{ id: "a3", papel: "assistant", conteudo: "ok", estado: "pronta", ferramentas: [] }}
      />
    );
    expect(screen.getByRole("article").querySelector("time")).toBeNull();
  });

  it("resposta vazia em streaming mostra o indicador acessível", () => {
    render(
      <MensagemChat
        mensagem={{
          id: "a4",
          papel: "assistant",
          conteudo: "",
          estado: "streaming",
          ferramentas: [],
          criadoEm: Date.now(),
        }}
      />
    );
    expect(screen.getByLabelText("Gerando resposta")).toBeInTheDocument();
  });
});
