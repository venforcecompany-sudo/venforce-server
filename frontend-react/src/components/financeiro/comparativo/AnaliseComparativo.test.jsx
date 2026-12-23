import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AnaliseComparativo, LIMITES_ANALISE } from "./AnaliseComparativo.jsx";

function analiseCom(overrides = {}) {
  return {
    resumo: "Resumo",
    melhorou: ["Item"],
    piorou: ["Pior"],
    causas: ["Causa"],
    acoes: [{ titulo: "Ação", desc: "Desc", prioridade: "alta" }],
    ...overrides,
  };
}

describe("AnaliseComparativo · limites do servidor", () => {
  it("campos têm os mesmos limites do servidor (resumo, item, título e descrição)", () => {
    render(<AnaliseComparativo analise={analiseCom()} onChange={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "Resumo" })).toHaveAttribute("maxlength", String(LIMITES_ANALISE.resumo));
    expect(screen.getByRole("textbox", { name: "O que melhorou 1" })).toHaveAttribute("maxlength", String(LIMITES_ANALISE.item));
    expect(screen.getByRole("textbox", { name: "O que piorou 1" })).toHaveAttribute("maxlength", String(LIMITES_ANALISE.item));
    expect(screen.getByRole("textbox", { name: "Causas prováveis 1" })).toHaveAttribute("maxlength", String(LIMITES_ANALISE.item));
    expect(screen.getByRole("textbox", { name: "Ação 1: título" })).toHaveAttribute("maxlength", String(LIMITES_ANALISE.titulo));
    expect(screen.getByRole("textbox", { name: "Ação 1: descrição" })).toHaveAttribute("maxlength", String(LIMITES_ANALISE.desc));
  });

  it("desabilita '+ Adicionar item' ao chegar em 12, com dica curta", () => {
    const doze = Array.from({ length: 12 }, (_, i) => `Item ${i + 1}`);
    render(<AnaliseComparativo analise={analiseCom({ melhorou: doze })} onChange={vi.fn()} />);
    const campo = screen.getByRole("textbox", { name: "O que melhorou 12" }).closest("fieldset");
    const botao = within(campo).getByRole("button", { name: "+ Adicionar item" });
    expect(botao).toBeDisabled();
    expect(within(campo).getByText("Máximo de 12 itens.")).toBeInTheDocument();
    const outro = screen.getByRole("textbox", { name: "O que piorou 1" }).closest("fieldset");
    expect(within(outro).getByRole("button", { name: "+ Adicionar item" })).toBeEnabled();
  });

  it("desabilita '+ Adicionar ação' ao chegar em 12, com dica curta", () => {
    const doze = Array.from({ length: 12 }, (_, i) => ({ titulo: `Ação ${i + 1}`, desc: "", prioridade: "media" }));
    render(<AnaliseComparativo analise={analiseCom({ acoes: doze })} onChange={vi.fn()} />);
    const campo = screen.getByRole("textbox", { name: "Ação 12: título" }).closest("fieldset");
    expect(within(campo).getByRole("button", { name: "+ Adicionar ação" })).toBeDisabled();
    expect(within(campo).getByText("Máximo de 12 ações.")).toBeInTheDocument();
  });

  it("adicionar ainda funciona abaixo do limite e chama onChange", async () => {
    const usuario = userEvent.setup();
    const onChange = vi.fn();
    render(<AnaliseComparativo analise={analiseCom()} onChange={onChange} />);
    const campo = screen.getByRole("textbox", { name: "O que melhorou 1" }).closest("fieldset");
    await usuario.click(within(campo).getByRole("button", { name: "+ Adicionar item" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ melhorou: ["Item", ""] }));
  });

  it("itens das listas e descrição da ação são textarea para não cortar o texto", () => {
    render(<AnaliseComparativo analise={analiseCom()} onChange={vi.fn()} />);
    const item = screen.getByRole("textbox", { name: "O que melhorou 1" });
    expect(item.tagName).toBe("TEXTAREA");
    const descricao = screen.getByRole("textbox", { name: "Ação 1: descrição" });
    expect(descricao.tagName).toBe("TEXTAREA");
    expect(descricao).toHaveAttribute("rows", "2");
    const titulo = screen.getByRole("textbox", { name: "Ação 1: título" });
    expect(titulo.closest(".vf-fin-comp-meses__acao-topo")).toContainElement(
      screen.getByRole("combobox", { name: "Ação 1: prioridade" })
    );
    expect(titulo.closest(".vf-fin-comp-meses__acao-topo")).toContainElement(
      screen.getByRole("button", { name: "Remover ação 1" })
    );
    expect(titulo.closest(".vf-fin-comp-meses__acao-topo")).not.toContainElement(descricao);
  });

  it("quebra de linha digitada vira espaço nos textos da análise", () => {
    const onChange = vi.fn();
    render(<AnaliseComparativo analise={analiseCom()} onChange={onChange} />);
    fireEvent.change(screen.getByRole("textbox", { name: "O que melhorou 1" }), { target: { value: "linha 1\nlinha 2" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ melhorou: ["linha 1 linha 2"] }));
    fireEvent.change(screen.getByRole("textbox", { name: "Ação 1: descrição" }), { target: { value: "a\r\nb" } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ acoes: [expect.objectContaining({ desc: "a b" })] })
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Resumo" }), { target: { value: "um\ndois" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ resumo: "um dois" }));
  });
});
