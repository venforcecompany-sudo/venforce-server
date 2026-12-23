import { describe, it, expect, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { TabelaComparativo } from "./TabelaComparativo.jsx";

const INDICADORES = [
  { id: "receitaBruta", rotulo: "Receita bruta", tipo: "moeda", melhor: "maior", disponivel: true, motivo: null },
  { id: "lc", rotulo: "LC", tipo: "moeda", melhor: "maior", disponivel: true, motivo: null },
];
const MESES = [
  {
    periodo: "2026-07",
    rotulo: "Julho 2026",
    situacao: "fechado",
    valores: { receitaBruta: 1000, lc: 200 },
    variacoes: {},
  },
];
const PERIODO = { de: "2026-07", ate: "2026-07", variacoes: { receitaBruta: { absoluta: 0, percentual: null } } };

let originais = null;

afterEach(() => {
  if (!originais) return;
  for (const [nome, desc] of Object.entries(originais)) {
    if (desc) Object.defineProperty(HTMLElement.prototype, nome, desc);
    else delete HTMLElement.prototype[nome];
  }
  originais = null;
});

function mockarLarguras({ scrollWidth, clientWidth }) {
  originais = {
    scrollWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth"),
    clientWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"),
  };
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get() {
      return this.classList?.contains("vf-fin-comp-meses__rolagem") ? scrollWidth : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return this.classList?.contains("vf-fin-comp-meses__rolagem") ? clientWidth : 0;
    },
  });
}

describe("TabelaComparativo · região rolável", () => {
  it("a área de rolagem é região focável com rótulo; em jsdom (sem layout) não mostra a dica", () => {
    render(<TabelaComparativo indicadores={INDICADORES} meses={MESES} periodoCompleto={PERIODO} />);
    const regiao = screen.getByRole("region", { name: "Comparação mês a mês" });
    expect(regiao).toHaveClass("vf-fin-comp-meses__rolagem");
    expect(regiao).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.queryByText("Role para o lado para ver todos os indicadores.")).not.toBeInTheDocument();
  });

  it("mostra a dica curta somente quando há sobra horizontal", () => {
    mockarLarguras({ scrollWidth: 900, clientWidth: 320 });
    render(<TabelaComparativo indicadores={INDICADORES} meses={MESES} periodoCompleto={PERIODO} />);
    const dica = screen.getByText("Role para o lado para ver todos os indicadores.");
    const regiao = screen.getByRole("region", { name: "Comparação mês a mês" });
    expect(dica).toBeInTheDocument();
    expect(regiao).toHaveAttribute("aria-describedby", dica.id);
  });

  it("sem sobra (scrollWidth <= clientWidth) não mostra a dica", () => {
    mockarLarguras({ scrollWidth: 320, clientWidth: 320 });
    render(<TabelaComparativo indicadores={INDICADORES} meses={MESES} periodoCompleto={PERIODO} />);
    expect(screen.queryByText("Role para o lado para ver todos os indicadores.")).not.toBeInTheDocument();
  });
});
