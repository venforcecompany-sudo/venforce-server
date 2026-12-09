// frontend-react/src/components/chatIa/markdownMinimo.test.jsx

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MarkdownMinimo } from "./markdownMinimo.jsx";

describe("MarkdownMinimo", () => {
  it("não injeta HTML: <script> aparece como texto", () => {
    const { container } = render(<MarkdownMinimo texto={'<script>alert("xss")</script>'} />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain('<script>alert("xss")</script>');
  });

  it("renderiza parágrafos, negrito e código inline", () => {
    const { container } = render(<MarkdownMinimo texto={"Olá **mundo** com `MLB123` no texto."} />);
    expect(container.querySelector("p")).not.toBeNull();
    expect(container.querySelector("strong")?.textContent).toBe("mundo");
    expect(container.querySelector("code")?.textContent).toBe("MLB123");
  });

  it("renderiza listas com - e 1.", () => {
    const { container } = render(<MarkdownMinimo texto={"- um\n- dois\n\n1. primeiro\n2. segundo"} />);
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelectorAll("ol li")).toHaveLength(2);
  });

  it("renderiza tabela simples", () => {
    const { container } = render(<MarkdownMinimo texto={"| Produto | Vendas |\n| --- | --- |\n| MLB123 | 1.234 |"} />);
    expect(container.querySelectorAll("table thead th")).toHaveLength(2);
    expect(container.querySelectorAll("table tbody td")).toHaveLength(2);
    expect(container.querySelector("table tbody td .vf-mono")?.textContent).toBe("MLB123");
  });

  it("usa .num para número com separador e .vf-mono para identificador", () => {
    const { container } = render(<MarkdownMinimo texto={"Total: R$ 1.234,56 no MLB999"} />);
    expect(container.querySelector(".num")?.textContent).toBe("R$ 1.234,56");
    expect(container.querySelector(".vf-mono")?.textContent).toBe("MLB999");
  });
});
