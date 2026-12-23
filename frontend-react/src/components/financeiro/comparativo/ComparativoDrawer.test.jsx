import { useState } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ComparativoDrawer } from "./ComparativoDrawer.jsx";
import { useComparativoMeses } from "../../../hooks/useComparativoMeses.js";
import { ApiError } from "../../../services/apiClient.js";

const api = vi.hoisted(() => ({ obter: vi.fn(), analisar: vi.fn() }));
vi.mock("../../../services/comparativoMesesApi.js", () => ({
  obterComparativoMeses: api.obter,
  gerarAnaliseComparativo: api.analisar,
}));

const TEXTO = "TEXTO PARA ANÁLISE\nDados do período";

function fakeDados(overrides = {}) {
  return {
    ok: true,
    contexto: {
      clienteId: 1,
      clienteSlug: "loja",
      clienteNome: "Loja",
      clienteContaId: 42,
      contaNome: "Conta Principal",
      marketplace: "meli",
      periodo: "2026-08",
      meses: 6,
      de: "2026-03",
      ate: "2026-08",
    },
    indicadores: [
      { id: "receitaBruta", rotulo: "Receita bruta", tipo: "moeda", melhor: "maior", disponivel: true, motivo: null },
      { id: "ads", rotulo: "ADS", tipo: "moeda", melhor: null, disponivel: true, motivo: null },
      { id: "tacos", rotulo: "TACoS", tipo: "percentual", melhor: "menor", disponivel: true, motivo: null },
    ],
    meses: [
      {
        periodo: "2026-03",
        rotulo: "Março 2026",
        situacao: "fechado",
        entrega: { id: 1, publicado: true, status: "publicado", geradoEm: "2026-04-02T10:00:00Z" },
        versoes: 1,
        legadosSemConta: 0,
        fonteVendas: "planilha",
        metodologia: "real_meli",
        valores: { receitaBruta: 1000, ads: null, tacos: 10 },
        variacoes: { receitaBruta: null, ads: null, tacos: null },
      },
      {
        periodo: "2026-04",
        rotulo: "Abril 2026",
        situacao: "sem_fechamento",
        entrega: null,
        versoes: 0,
        legadosSemConta: 0,
        fonteVendas: null,
        metodologia: null,
        valores: { receitaBruta: null, ads: null, tacos: null },
        variacoes: { receitaBruta: null, ads: null, tacos: null },
      },
      {
        periodo: "2026-05",
        rotulo: "Maio 2026",
        situacao: "fechado",
        entrega: { id: 2, publicado: true, status: "publicado", geradoEm: "2026-06-02T10:00:00Z" },
        versoes: 1,
        legadosSemConta: 0,
        fonteVendas: "api",
        metodologia: "real_meli",
        valores: { receitaBruta: 1200, ads: 50, tacos: 11.2 },
        variacoes: {
          receitaBruta: { absoluta: 200, percentual: 20 },
          ads: { absoluta: 50, percentual: null },
          tacos: { absoluta: 1.2, percentual: null },
        },
      },
    ],
    mesesFechados: 2,
    periodoCompleto: {
      de: "2026-03",
      ate: "2026-08",
      variacoes: {
        receitaBruta: { absoluta: 250.5, percentual: 25.05 },
        ads: { absoluta: 40, percentual: 10 },
        tacos: { absoluta: 0.5, percentual: null },
      },
    },
    produtos: {
      disponivel: true,
      motivo: null,
      de: "2026-03",
      ate: "2026-08",
      subiram: [
        { chave: "MLB1", titulo: "Produto novo <img src=x onerror=alert(1)>", lcDe: null, lcAte: 50, delta: 40, situacao: "novo", parcial: true },
      ],
      cairam: [{ chave: "MLB2", titulo: "Produto caiu", lcDe: 20, lcAte: 5, delta: -15, situacao: "saiu", parcial: false }],
      semLcCalculado: 2,
      mesesFora: [],
    },
    avisos: [{ codigo: "COBERTURA_DIFERENTE", mensagem: "Cobertura de custo variou entre os meses.", periodos: ["2026-03", "2026-05"] }],
    texto: TEXTO,
    geradoEm: "2026-12-23T12:00:00Z",
    retrato: {
      versao: 1,
      marketplace: "meli",
      de: "2026-03",
      ate: "2026-08",
      meses: [
        { periodo: "2026-03", rotulo: "Março 2026", fechado: true, valores: { receitaBruta: 1000, ads: null, tacos: 10 } },
        { periodo: "2026-04", rotulo: "Abril 2026", fechado: false, valores: { receitaBruta: null, ads: null, tacos: null } },
      ],
      variacaoPeriodo: { de: "2026-03", ate: "2026-08", valores: { receitaBruta: { absoluta: 250.5, percentual: 25.05 } } },
      produtos: { de: "2026-03", ate: "2026-08", subiram: [{ titulo: "Produto", delta: 40, situacao: "ambos" }], cairam: [] },
      notas: ["Alguns meses não têm fechamento e aparecem sem valores."],
      textos: {},
    },
    ...overrides,
  };
}

function fakeAnalise({ resumo = "Resumo da IA", trechosRetirados = 0 } = {}) {
  return {
    ok: true,
    contexto: { clienteContaId: 42, periodo: "2026-08", meses: 6 },
    analise: {
      resumo,
      melhorou: ["Receita subiu"],
      piorou: ["TACoS subiu"],
      causas: ["Mais Ads"],
      acoes: [{ titulo: "Ajustar Ads", desc: "Baixar lance", prioridade: "alta" }],
    },
    trechosRetirados,
    geradoEm: "2026-12-23T12:00:00Z",
  };
}

const ENTREGA = { id: 7, periodo: "2026-08", token_publico: null };

function Harness({ entrega = ENTREGA, contextoValidado = true, onUsarNaEntrega = vi.fn(), invalidarRef = null } = {}) {
  const [aberto, setAberto] = useState(true);
  const hook = useComparativoMeses({
    clienteSlug: "loja",
    clienteContaId: 42,
    marketplace: "meli",
    periodo: "2026-08",
    aberto,
  });
  if (invalidarRef) invalidarRef.current = () => hook.invalidarDados();
  return (
    <>
      <button type="button" onClick={() => setAberto(true)}>
        Abrir de novo
      </button>
      {aberto ? (
        <ComparativoDrawer
          onFechar={() => setAberto(false)}
          comparativo={hook}
          contaNome="Conta Principal"
          clienteContaId={42}
          marketplace="meli"
          periodo="2026-08"
          entrega={entrega}
          contextoValidado={contextoValidado}
          onUsarNaEntrega={onUsarNaEntrega}
        />
      ) : null}
    </>
  );
}

function mockClipboard(impl = () => Promise.resolve()) {
  const writeText = vi.fn(impl);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.obter.mockImplementation(async (_slug, opts) => fakeDados({ contexto: { ...fakeDados().contexto, meses: opts.meses } }));
  api.analisar.mockResolvedValue(fakeAnalise());
});

describe("ComparativoDrawer · tela e tabela", () => {
  it("abre com título, subtítulo (conta, marketplace, competência), padrão 6 e troca para 3/12", async () => {
    const usuario = userEvent.setup();
    render(<Harness />);
    const drawer = await screen.findByRole("dialog", { name: "Comparar meses" });
    expect(within(drawer).getByText("Conta Principal · Mercado Livre · Agosto/2026")).toBeInTheDocument();
    expect(await within(drawer).findByRole("table")).toBeInTheDocument();
    expect(api.obter).toHaveBeenCalledWith("loja", expect.objectContaining({ clienteContaId: 42, periodo: "2026-08", meses: 6 }));
    expect(within(drawer).getByRole("button", { name: "6 meses" })).toHaveAttribute("aria-pressed", "true");

    await usuario.click(within(drawer).getByRole("button", { name: "3 meses" }));
    await waitFor(() => expect(api.obter).toHaveBeenLastCalledWith("loja", expect.objectContaining({ meses: 3 })));
    expect(within(drawer).getByRole("button", { name: "3 meses" })).toHaveAttribute("aria-pressed", "true");

    await usuario.click(within(drawer).getByRole("button", { name: "12 meses" }));
    await waitFor(() => expect(api.obter).toHaveBeenLastCalledWith("loja", expect.objectContaining({ meses: 12 })));
  });

  it("mês sem fechamento não vira zeros; null é '—' com título 'Indisponível'", async () => {
    render(<Harness />);
    const tabela = await screen.findByRole("table");
    const linhaAbril = within(tabela).getByText("Abril 2026").closest("tr");
    expect(within(linhaAbril).getByText("Sem fechamento salvo")).toBeInTheDocument();
    expect(within(linhaAbril).queryByText("R$ 0,00")).not.toBeInTheDocument();
    expect(within(linhaAbril).queryByText("%")).not.toBeInTheDocument();

    const linhaMarco = within(tabela).getByText("Março 2026").closest("tr");
    const ausentes = within(linhaMarco).getAllByText("—");
    expect(ausentes.length).toBeGreaterThan(0);
    expect(ausentes.every((el) => el.getAttribute("title") === "Indisponível")).toBe(true);
    expect(within(tabela).getByRole("rowheader", { name: "No período" })).toBeInTheDocument();
    expect(within(tabela).getByRole("columnheader", { name: "TACoS" })).toBeInTheDocument();
    expect(within(tabela).getByRole("columnheader", { name: "Mês" })).toBeInTheDocument();
  });

  it("variação tem seta/texto e tom pelo `melhor`: TACoS subindo é ruim; ADS é neutro", async () => {
    render(<Harness />);
    const tabela = await screen.findByRole("table");
    const tacos = within(tabela).getByText("+1,2 p.p.");
    const caixaTacos = tacos.closest(".vf-fin-comp-meses__variacao");
    expect(caixaTacos).toHaveClass("is-ruim");
    expect(caixaTacos).toHaveTextContent("▲");

    const ads = within(tabela).getByText("+R$ 50,00").closest(".vf-fin-comp-meses__variacao");
    expect(ads).toHaveClass("is-neutro");
    expect(ads).toHaveTextContent("▲");
  });

  it("mostra avisos, produtos (novo, saiu, parcial) e texto perigoso como texto", async () => {
    render(<Harness />);
    expect(await screen.findByText("Cobertura de custo variou entre os meses.")).toBeInTheDocument();
    expect(screen.getByText("Produtos que mais puxaram o resultado")).toBeInTheDocument();
    expect(screen.getByText("De Março/2026 a Agosto/2026", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Produto novo <img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(screen.getByText("Subiram")).toBeInTheDocument();
    expect(screen.getByText("Caíram")).toBeInTheDocument();
    expect(screen.getByText("novo")).toBeInTheDocument();
    expect(screen.getByText("saiu")).toBeInTheDocument();
    expect(screen.getByText("parcial")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });

  it("produtos indisponível mostra o motivo", async () => {
    api.obter.mockResolvedValue(
      fakeDados({ produtos: { disponivel: false, motivo: "O detalhe salvo não está completo.", de: null, ate: null, subiram: [], cairam: [], semLcCalculado: 0, mesesFora: [] } })
    );
    render(<Harness />);
    expect(await screen.findByText("O detalhe salvo não está completo.")).toBeInTheDocument();
  });
});

describe("ComparativoDrawer · copiar para análise", () => {
  it("copia o texto; com foco acrescenta a quebra e o foco pedido", async () => {
    const usuario = userEvent.setup();
    const writeText = mockClipboard();
    render(<Harness />);
    await screen.findByRole("table");

    await usuario.click(screen.getByRole("button", { name: "Copiar para análise" }));
    expect(writeText).toHaveBeenCalledWith(TEXTO);
    expect(screen.getByText("Texto copiado.")).toBeInTheDocument();

    const foco = screen.getByRole("textbox", { name: "Foco da análise (opcional)" });
    await usuario.type(foco, "olhar julho");
    expect(screen.getByText("11/500")).toBeInTheDocument();
    await usuario.click(screen.getByRole("button", { name: "Copiar para análise" }));
    expect(writeText).toHaveBeenLastCalledWith(`${TEXTO}\n\nFoco pedido: olhar julho`);
    expect(foco).toHaveAttribute("maxlength", "500");
  });

  it("falha do clipboard mostra mensagem e o texto num campo readonly", async () => {
    const usuario = userEvent.setup();
    mockClipboard(() => Promise.reject(new Error("sem permissão")));
    render(<Harness />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Copiar para análise" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível copiar automaticamente");
    const campo = screen.getByRole("textbox", { name: "Texto para copiar à mão" });
    expect(campo).toHaveAttribute("readonly");
    expect(campo).toHaveValue(TEXTO);
  });
});

describe("ComparativoDrawer · análise da IA", () => {
  it("gera análise, mostra trechos retirados e texto perigoso como texto; edita e copia", async () => {
    const usuario = userEvent.setup();
    const writeText = mockClipboard();
    api.analisar.mockResolvedValue(fakeAnalise({ resumo: "<img src=x onerror=alert(1)>", trechosRetirados: 2 }));
    render(<Harness />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    await waitFor(() => expect(api.analisar).toHaveBeenCalledTimes(1));
    expect(api.analisar.mock.calls[0][0]).toBe("loja");
    expect(api.analisar.mock.calls[0][1]).toMatchObject({ clienteContaId: 42, periodo: "2026-08", meses: 6, foco: "" });

    expect(await screen.findByText("2 trechos foram retirados por citarem números que não estão nos dados.")).toBeInTheDocument();
    expect(screen.getByText("Rascunho para a equipe. Confira antes de usar.")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByDisplayValue("<img src=x onerror=alert(1)>")).toBeInTheDocument();

    const resumo = screen.getByRole("textbox", { name: "Resumo" });
    await usuario.clear(resumo);
    await usuario.type(resumo, "Resumo editado pela equipe");
    expect(screen.getByRole("button", { name: "Gerar de novo" })).toBeInTheDocument();

    await usuario.click(screen.getByRole("button", { name: "Copiar análise" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Resumo editado pela equipe"));
  });

  it("gerar de novo com edição feita pede confirmação dentro do drawer", async () => {
    const usuario = userEvent.setup();
    render(<Harness />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    const resumo = await screen.findByRole("textbox", { name: "Resumo" });
    await usuario.type(resumo, " editado");

    await usuario.click(screen.getByRole("button", { name: "Gerar de novo" }));
    const confirmacao = screen.getByRole("group", { name: "Confirmar nova análise" });
    expect(confirmacao).toBeInTheDocument();
    expect(api.analisar).toHaveBeenCalledTimes(1);
    await usuario.click(within(confirmacao).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("group", { name: "Confirmar nova análise" })).not.toBeInTheDocument();

    await usuario.click(screen.getByRole("button", { name: "Gerar de novo" }));
    const confirmacao2 = screen.getByRole("group", { name: "Confirmar nova análise" });
    await usuario.click(within(confirmacao2).getByRole("button", { name: "Gerar de novo" }));
    await waitFor(() => expect(api.analisar).toHaveBeenCalledTimes(2));
  });

  it("ocupado: aria-busy e 'Gerando… pode levar até um minuto' mantendo a tabela", async () => {
    const usuario = userEvent.setup();
    let resolver;
    api.analisar.mockImplementation(() => new Promise((r) => (resolver = r)));
    render(<Harness />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    const botao = screen.getByRole("button", { name: "Gerar análise" });
    expect(botao).toHaveAttribute("aria-busy", "true");
    expect(botao).toBeDisabled();
    expect(screen.getByText("Gerando… pode levar até um minuto")).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
    resolver(fakeAnalise());
    expect(await screen.findByRole("textbox", { name: "Resumo" })).toBeInTheDocument();
  });

  it("erros 429 e 503 mostram a mensagem e mantêm a tabela e o copiar", async () => {
    const usuario = userEvent.setup();
    api.analisar.mockRejectedValueOnce(
      new ApiError("Você atingiu o limite de análises. Tente em 5 minutos.", { status: 429, codigo: "erro_api", corpo: { ok: false, erro: "Você atingiu o limite de análises. Tente em 5 minutos.", code: "LIMITE_ANALISES" } })
    );
    render(<Harness />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Você atingiu o limite de análises.");
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copiar para análise" })).toBeEnabled();

    api.analisar.mockRejectedValueOnce(
      new ApiError("Serviço de análise indisponível.", { status: 503, codigo: "erro_api", corpo: { ok: false, erro: "Serviço de análise indisponível.", code: "IA_INDISPONIVEL" } })
    );
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Serviço de análise indisponível.");
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  it("403 usa a mensagem do servidor (mensagemServidor) em vez do texto genérico do apiClient", async () => {
    const usuario = userEvent.setup();
    api.analisar.mockRejectedValueOnce(
      new ApiError("Você não tem permissão para ver este cliente.", { status: 403, codigo: "sem_permissao", corpo: { erro: "Sua conta não pode gerar análise deste cliente." } })
    );
    render(<Harness />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Sua conta não pode gerar análise deste cliente.");
    expect(alerta).not.toHaveTextContent("Você não tem permissão para ver este cliente.");
  });

  it("um trecho retirado usa o singular", async () => {
    const usuario = userEvent.setup();
    api.analisar.mockResolvedValue(fakeAnalise({ trechosRetirados: 1 }));
    render(<Harness />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    expect(await screen.findByText("1 trecho foi retirado por citar número que não está nos dados.")).toBeInTheDocument();
  });

  it("depois de invalidar os dados, avisa que o fechamento mudou e o aviso some ao gerar de novo", async () => {
    const usuario = userEvent.setup();
    const invalidarRef = { current: null };
    render(<Harness invalidarRef={invalidarRef} />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    await screen.findByRole("textbox", { name: "Resumo" });
    expect(screen.queryByText("O fechamento mudou depois desta análise. Confira os números ou gere de novo.")).not.toBeInTheDocument();

    await act(async () => {
      invalidarRef.current();
    });
    expect(
      await screen.findByText("O fechamento mudou depois desta análise. Confira os números ou gere de novo.")
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Resumo" })).toHaveValue("Resumo da IA");

    await usuario.click(screen.getByRole("button", { name: "Gerar de novo" }));
    await waitFor(() => expect(api.analisar).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText("O fechamento mudou depois desta análise. Confira os números ou gere de novo.")).not.toBeInTheDocument()
    );
  });

  it("edição preservada ao fechar e reabrir o drawer", async () => {
    const usuario = userEvent.setup();
    render(<Harness />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    const resumo = await screen.findByRole("textbox", { name: "Resumo" });
    await usuario.clear(resumo);
    await usuario.type(resumo, "Editado e preservado");

    await usuario.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog", { name: "Comparar meses" })).not.toBeInTheDocument();
    await usuario.click(screen.getByRole("button", { name: "Abrir de novo" }));
    expect(await screen.findByDisplayValue("Editado e preservado")).toBeInTheDocument();
    expect(api.obter).toHaveBeenCalledTimes(1);
  });
});

describe("ComparativoDrawer · estados e 'Usar na entrega'", () => {
  it("carregando e erro com 'Tentar de novo'", async () => {
    const usuario = userEvent.setup();
    let resolver;
    api.obter.mockImplementationOnce(() => new Promise((r) => (resolver = r)));
    render(<Harness />);
    expect(await screen.findByText("Carregando comparativo…")).toBeInTheDocument();
    resolver(fakeDados());
    expect(await screen.findByRole("table")).toBeInTheDocument();

    api.obter.mockRejectedValueOnce(new Error("Falha de rede."));
    render(<Harness />);
    expect(await screen.findByText("Falha de rede.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("erro de carga: 'Tentar de novo' refaz a busca", async () => {
    const usuario = userEvent.setup();
    api.obter.mockRejectedValueOnce(new Error("Falha de rede."));
    render(<Harness />);
    await screen.findByText("Falha de rede.");
    await usuario.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("nenhum mês fechado: explica que usa fechamentos salvos e desabilita a análise com motivo", async () => {
    api.obter.mockResolvedValue(
      fakeDados({
        meses: [
          { periodo: "2026-07", rotulo: "Julho 2026", situacao: "sem_fechamento", valores: {}, variacoes: {} },
          { periodo: "2026-08", rotulo: "Agosto 2026", situacao: "sem_fechamento", valores: {}, variacoes: {} },
        ],
        mesesFechados: 0,
        periodoCompleto: null,
      })
    );
    render(<Harness />);
    expect(await screen.findByText(/O comparativo usa os fechamentos salvos/)).toBeInTheDocument();
    expect(screen.getAllByText("Sem fechamento salvo").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Gerar análise" })).toBeDisabled();
    expect(screen.getByText("É preciso ter pelo menos 2 meses fechados para gerar a análise.")).toBeInTheDocument();
  });

  it("desabilitado sem entrega e em entrega histórica, com motivo visível", async () => {
    const { unmount } = render(<Harness entrega={null} />);
    await screen.findByRole("table");
    expect(screen.getByRole("button", { name: "Usar na entrega" })).toBeDisabled();
    expect(screen.getByText("Salve o fechamento desta competência para usar na entrega.")).toBeInTheDocument();
    unmount();

    render(<Harness entrega={{ id: 7, token_publico: "tok" }} />);
    await screen.findByRole("table");
    expect(screen.getByRole("button", { name: "Usar na entrega" })).toBeDisabled();
    expect(screen.getByText(/já teve link público, o conteúdo é histórico/)).toBeInTheDocument();
  });

  it("sem IA: inclui só a seção do comparativo, com textos vazios e sem foco/avisos/ids", async () => {
    const usuario = userEvent.setup();
    const onUsar = vi.fn();
    render(<Harness onUsarNaEntrega={onUsar} />);
    await screen.findByRole("table");
    const foco = screen.getByRole("textbox", { name: "Foco da análise (opcional)" });
    await usuario.type(foco, "foco que não pode ir");

    const botaoUsar = screen.getByRole("button", { name: "Usar na entrega" });
    expect(botaoUsar).toBeEnabled();
    await usuario.click(botaoUsar);
    const grupo = screen.getByRole("group", { name: "O que levar para a entrega" });
    const opcaoTextos = within(grupo).getByRole("checkbox", { name: "Acrescentar a destaques, pontos de atenção e prioridades" });
    const opcaoSecao = within(grupo).getByRole("checkbox", { name: "Incluir a seção Comparativo de meses no relatório do cliente" });
    expect(opcaoTextos).toBeDisabled();
    expect(opcaoTextos).not.toBeChecked();
    expect(opcaoSecao).toBeChecked();
    await usuario.click(within(grupo).getByRole("button", { name: "Levar para a entrega" }));

    expect(onUsar).toHaveBeenCalledTimes(1);
    const rascunho = onUsar.mock.calls[0][0];
    expect(rascunho.conteudo).toBeNull();
    expect(rascunho.comparativo.versao).toBe(1);
    expect(rascunho.comparativo.marketplace).toBe("meli");
    expect(rascunho.comparativo.de).toBe("2026-03");
    expect(rascunho.comparativo.ate).toBe("2026-08");
    expect(rascunho.comparativo.textos).toEqual({ resumo: "", melhorou: [], piorou: [], causas: [], acoes: [] });
    expect(rascunho.comparativo.notas).toEqual(["Alguns meses não têm fechamento e aparecem sem valores."]);
    expect(rascunho.comparativo.incluidoEm).toBeTruthy();
    expect(rascunho.comparativo).not.toHaveProperty("foco");
    expect(rascunho.comparativo).not.toHaveProperty("avisos");
    expect(rascunho.comparativo).not.toHaveProperty("contexto");
    expect(rascunho.comparativo).not.toHaveProperty("chave");
    expect(JSON.stringify(rascunho.comparativo)).not.toContain("foco que não pode ir");
    expect(JSON.stringify(rascunho.comparativo)).not.toContain("COBERTURA_DIFERENTE");
  });

  it("com análise editada: só destaques, só seção e os dois — textos levados são os EDITADOS", async () => {
    const usuario = userEvent.setup();
    const onUsar = vi.fn();
    render(<Harness onUsarNaEntrega={onUsar} />);
    await screen.findByRole("table");
    await usuario.click(screen.getByRole("button", { name: "Gerar análise" }));
    const resumo = await screen.findByRole("textbox", { name: "Resumo" });
    await usuario.clear(resumo);
    await usuario.type(resumo, "Resumo EDITADO");

    await usuario.click(screen.getByRole("button", { name: "Usar na entrega" }));
    let grupo = screen.getByRole("group", { name: "O que levar para a entrega" });
    const textos = within(grupo).getByRole("checkbox", { name: "Acrescentar a destaques, pontos de atenção e prioridades" });
    const secao = within(grupo).getByRole("checkbox", { name: "Incluir a seção Comparativo de meses no relatório do cliente" });
    expect(textos).toBeChecked();
    expect(secao).toBeChecked();

    // Só destaques: desmarca a seção.
    await usuario.click(secao);
    await usuario.click(within(grupo).getByRole("button", { name: "Levar para a entrega" }));
    let rascunho = onUsar.mock.calls[0][0];
    expect(rascunho.comparativo).toBeNull();
    expect(rascunho.conteudo).toEqual({
      destaques: ["Receita subiu"],
      atencoes: ["TACoS subiu"],
      prioridades: { alta: [{ titulo: "Ajustar Ads", desc: "Baixar lance", data: "" }], media: [], baixa: [] },
    });

    // Só seção: desmarca os destaques e marca a seção.
    await usuario.click(within(grupo).getByRole("checkbox", { name: "Acrescentar a destaques, pontos de atenção e prioridades" }));
    await usuario.click(within(grupo).getByRole("checkbox", { name: "Incluir a seção Comparativo de meses no relatório do cliente" }));
    await usuario.click(within(grupo).getByRole("button", { name: "Levar para a entrega" }));
    rascunho = onUsar.mock.calls[1][0];
    expect(rascunho.conteudo).toBeNull();
    expect(rascunho.comparativo.textos.resumo).toBe("Resumo EDITADO");
    expect(rascunho.comparativo.textos.melhorou).toEqual(["Receita subiu"]);

    // Os dois.
    await usuario.click(within(grupo).getByRole("checkbox", { name: "Acrescentar a destaques, pontos de atenção e prioridades" }));
    await usuario.click(within(grupo).getByRole("button", { name: "Levar para a entrega" }));
    rascunho = onUsar.mock.calls[2][0];
    expect(rascunho.conteudo.destaques).toEqual(["Receita subiu"]);
    expect(rascunho.comparativo.textos.resumo).toBe("Resumo EDITADO");
  });
});
