import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FinanceiroPage from "./FinanceiroPage.jsx";

const mocks = vi.hoisted(() => ({
  useOperacaoAtual: vi.fn(),
  useFinanceiro: vi.fn(),
  useEntregasFechamento: vi.fn(),
  requisitar: vi.fn(),
  setPeriodo: vi.fn(),
  compObter: vi.fn(),
  compAnalisar: vi.fn(),
  buscarEntrega: vi.fn(),
  patch: vi.fn(),
}));

vi.mock("../hooks/useVfContext.js", () => ({ useOperacaoAtual: mocks.useOperacaoAtual }));
vi.mock("../hooks/useFinanceiro.js", () => ({ useFinanceiro: mocks.useFinanceiro }));
vi.mock("../hooks/useEntregasFechamento.js", async (original) => ({
  ...(await original()),
  useEntregasFechamento: mocks.useEntregasFechamento,
}));
vi.mock("../services/comparativoMesesApi.js", () => ({
  obterComparativoMeses: mocks.compObter,
  gerarAnaliseComparativo: mocks.compAnalisar,
}));
vi.mock("../services/apiClient.js", async (orig) => ({
  ...(await orig()),
  requisitar: mocks.requisitar,
}));
vi.mock("../services/fechamentoViaApiApi.js", async (orig) => ({
  ...(await orig()),
  obterStatusFechamentoApi: vi.fn(async () => ({
    ok: true,
    sync: { disponivel: true, importId: 7, publicadoEm: "2026-09-02T03:12:00Z", coberturaDe: "2026-08-01", coberturaAte: "2026-08-31", completo: true, motivoIncompleto: null },
    runEmAndamento: null,
  })),
}));
vi.mock("../services/entregasApi.js", async (orig) => ({
  ...(await orig()),
  buscarEntrega: mocks.buscarEntrega,
}));
vi.mock("../services/financeiroFechamentoApi.js", async (orig) => ({
  ...(await orig()),
  atualizarEntregaFechamento: mocks.patch,
}));

function estadoDeEntregas(overrides = {}) {
  return {
    entregas: null,
    carregando: false,
    erro: null,
    recarregar: vi.fn(),
    acaoEmCurso: null,
    erroDeAcao: null,
    limparErroDeAcao: vi.fn(),
    publicar: vi.fn(),
    despublicar: vi.fn(),
    excluir: vi.fn(),
    ...overrides,
  };
}

function operacaoPronta(overrides = {}) {
  return {
    pronta: true,
    clienteId: 87,
    clienteSlug: "n97",
    clienteNome: "Loja Teste",
    clienteContaId: 42,
    marketplace: "meli",
    snapshot: {
      state: "READY",
      context: { clienteId: 87, clienteSlug: "n97", clienteContaId: 42 },
      cliente: { id: 87, slug: "n97", nome: "Loja Teste" },
      meta: { nome: "Mercado Livre 1", externalAccountLabel: "2574840252" },
    },
    ...overrides,
  };
}

function envelope(disponivel, dados, motivo = null) {
  return { disponivel, motivo, dados };
}

function dadosBase() {
  return {
    resultado: envelope(true, {
      composicao: [
        { chave: "faturamento", rotulo: "Faturamento", valor: 100000, disponivel: true },
        { chave: "comissao", rotulo: "Comissão", valor: -8000, disponivel: true },
      ],
      status: "publicado",
    }),
    conciliacao: envelope(true, { summary: { ordersTotal: 10 } }),
    relatorios: envelope(true, []),
  };
}

const ENTREGA = {
  id: 7,
  periodo: "2026-08",
  cliente_conta_id: 42,
  publicado: false,
  token_publico: null,
  created_at: "2026-08-20T10:00:00Z",
};

function retratoBase(periodo = "2026-08") {
  return {
    versao: 1,
    marketplace: "meli",
    de: "2026-07",
    ate: periodo,
    meses: [
      { periodo: "2026-07", rotulo: "Julho 2026", fechado: true, valores: { receitaBruta: 1000, receitaLiquida: null, lc: 200, mc: 20, ads: null, tacos: null, tacox: null, resultadoFinal: 150 } },
      { periodo, rotulo: "Agosto 2026", fechado: true, valores: { receitaBruta: 1200, receitaLiquida: null, lc: 250, mc: 21, ads: null, tacos: null, tacox: null, resultadoFinal: 200 } },
    ],
    variacaoPeriodo: { de: "2026-07", ate: periodo, valores: { receitaBruta: { absoluta: 200, percentual: 20 } } },
    produtos: { de: "2026-07", ate: periodo, subiram: [{ titulo: "Produto", delta: 40, situacao: "ambos" }], cairam: [] },
    notas: ["Alguns meses não têm fechamento e aparecem sem valores."],
    textos: {},
  };
}

function comparativoPara({ meses = 6, periodo = "2026-08" } = {}) {
  return {
    ok: true,
    contexto: {
      clienteId: 87,
      clienteSlug: "n97",
      clienteNome: "Loja Teste",
      clienteContaId: 42,
      contaNome: "Mercado Livre 1",
      marketplace: "meli",
      periodo,
      meses,
      de: "2026-03",
      ate: periodo,
    },
    indicadores: [
      { id: "receitaBruta", rotulo: "Receita bruta", tipo: "moeda", melhor: "maior", disponivel: true, motivo: null },
      { id: "ads", rotulo: "ADS", tipo: "moeda", melhor: null, disponivel: true, motivo: null },
      { id: "tacos", rotulo: "TACoS", tipo: "percentual", melhor: "menor", disponivel: true, motivo: null },
    ],
    meses: [
      {
        periodo: "2026-07",
        rotulo: "Julho 2026",
        situacao: "fechado",
        entrega: { id: 6, publicado: true, status: "publicado", geradoEm: "2026-08-02T10:00:00Z" },
        versoes: 1,
        legadosSemConta: 0,
        fonteVendas: "api",
        metodologia: "real_meli",
        valores: { receitaBruta: 1000, ads: null, tacos: 10 },
        variacoes: { receitaBruta: null, ads: null, tacos: null },
      },
      {
        periodo: "2026-08",
        rotulo: "Agosto 2026",
        situacao: "fechado",
        entrega: { id: 7, publicado: false, status: "rascunho", geradoEm: "2026-09-02T10:00:00Z" },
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
      de: "2026-07",
      ate: periodo,
      variacoes: { receitaBruta: { absoluta: 200, percentual: 20 }, tacos: { absoluta: 1.2, percentual: null } },
    },
    produtos: {
      disponivel: true,
      motivo: null,
      de: "2026-07",
      ate: periodo,
      subiram: [{ chave: "MLB1", titulo: "Produto", lcDe: 10, lcAte: 50, delta: 40, situacao: "ambos", parcial: false }],
      cairam: [],
      semLcCalculado: 0,
      mesesFora: [],
    },
    avisos: [],
    texto: "TEXTO DO COMPARATIVO",
    geradoEm: "2026-12-23T12:00:00Z",
    retrato: retratoBase(periodo),
  };
}

const ANALISE = {
  resumo: "Resumo gerado",
  melhorou: ["Receita subiu"],
  piorou: ["TACoS subiu"],
  causas: ["Mais Ads"],
  acoes: [{ titulo: "Ajustar Ads", desc: "Baixar lance", prioridade: "alta" }],
};

function payloadEntrega(comparativo = undefined) {
  const entrega = {
    destaques: ["Existente"],
    atencoes: [],
    prioridades: { alta: [], media: [], baixa: [] },
  };
  if (comparativo !== undefined) entrega.comparativo = comparativo;
  return { versao: 1, periodo: "2026-08", summary: { finalResult: 1500 }, entrega };
}

function mockarHooks({ marketplace = "meli", entregas = estadoDeEntregas({ entregas: [] }), dados = dadosBase(), periodo = "2026-08" } = {}) {
  mocks.useOperacaoAtual.mockReturnValue(operacaoPronta({ marketplace }));
  mocks.useFinanceiro.mockReturnValue({
    periodo,
    setPeriodo: mocks.setPeriodo,
    dados,
    carregando: false,
    erro: null,
    contextoValidado: true,
    recarregar: vi.fn(),
  });
  mocks.useEntregasFechamento.mockReturnValue(entregas);
}

async function escolherPlanilhaNoPreparo(usuario) {
  await usuario.click(screen.getByRole("button", { name: /: Base de custos$/ }));
  const drawer = screen.getByRole("dialog", { name: "Preparar fechamento" });
  await usuario.click(
    within(within(drawer).getByRole("group", { name: "Origem das vendas" })).getByRole("button", { name: "Planilha de vendas" })
  );
  return drawer;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requisitar.mockResolvedValue({ ok: true, bases: [] });
  mocks.compObter.mockImplementation(async (_slug, opts) => comparativoPara(opts));
  mocks.compAnalisar.mockImplementation(async (_slug, opts) => ({
    ok: true,
    contexto: { clienteContaId: 42, periodo: opts.periodo, meses: opts.meses },
    analise: ANALISE,
    trechosRetirados: 0,
    geradoEm: "2026-12-23T12:00:00Z",
  }));
  mocks.buscarEntrega.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadEntrega() } });
  mocks.patch.mockImplementation(async (id, body) => ({ id, payload_json: body.payload_json }));
});

describe("FinanceiroPage · Comparar meses", () => {
  it("botão aparece em meli e shopee e não aparece em outro marketplace", () => {
    mockarHooks({ marketplace: "meli" });
    const { unmount } = render(<FinanceiroPage />);
    expect(screen.getByRole("button", { name: "Comparar meses" })).toBeInTheDocument();
    unmount();

    mockarHooks({ marketplace: "shopee" });
    const r2 = render(<FinanceiroPage />);
    expect(screen.getByRole("button", { name: "Comparar meses" })).toBeInTheDocument();
    r2.unmount();

    mockarHooks({ marketplace: "tiktok" });
    render(<FinanceiroPage />);
    expect(screen.queryByRole("button", { name: "Comparar meses" })).not.toBeInTheDocument();
  });

  it("abre o drawer com subtítulo (conta, marketplace, competência), busca padrão 6 e fecha", async () => {
    const usuario = userEvent.setup();
    mockarHooks();
    render(<FinanceiroPage />);
    await usuario.click(screen.getByRole("button", { name: "Comparar meses" }));
    const drawer = await screen.findByRole("dialog", { name: "Comparar meses" });
    expect(within(drawer).getByText("Mercado Livre 1 · Mercado Livre · Agosto/2026")).toBeInTheDocument();
    expect(await within(drawer).findByRole("table")).toBeInTheDocument();
    expect(mocks.compObter).toHaveBeenCalledWith("n97", expect.objectContaining({ clienteContaId: 42, periodo: "2026-08", meses: 6 }));
    expect(mocks.compObter).toHaveBeenCalledTimes(1);

    await usuario.click(within(drawer).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog", { name: "Comparar meses" })).not.toBeInTheDocument();
  });

  it("trabalho não salvo da mesa continua lá depois de abrir, gerar e fechar o comparativo", async () => {
    const usuario = userEvent.setup();
    mockarHooks();
    render(<FinanceiroPage />);
    const preparo = await escolherPlanilhaNoPreparo(usuario);
    await usuario.upload(within(preparo).getByLabelText(/Planilha de vendas/), new File(["a"], "vendas-agosto.xlsx"));
    await usuario.click(within(preparo).getByRole("button", { name: "Cancelar" }));

    await usuario.click(screen.getByRole("button", { name: "Comparar meses" }));
    const drawer = await screen.findByRole("dialog", { name: "Comparar meses" });
    await within(drawer).findByRole("table");
    await usuario.click(within(drawer).getByRole("button", { name: "Gerar análise" }));
    expect(await within(drawer).findByDisplayValue("Resumo gerado")).toBeInTheDocument();
    await usuario.click(within(drawer).getByRole("button", { name: "Fechar" }));

    const painel = screen.getByRole("complementary", { name: "Etapas do fechamento" });
    expect(within(painel).getByText("vendas-agosto.xlsx")).toBeInTheDocument();
  });

  it("Usar na entrega: abre a entrega, aplica o rascunho sem salvar nem publicar e preserva o que existia", async () => {
    const usuario = userEvent.setup();
    const ent = estadoDeEntregas({ entregas: [ENTREGA] });
    mockarHooks({ entregas: ent });
    render(<FinanceiroPage />);
    await usuario.click(screen.getByRole("button", { name: "Comparar meses" }));
    const drawer = await screen.findByRole("dialog", { name: "Comparar meses" });
    await within(drawer).findByRole("table");
    await usuario.click(within(drawer).getByRole("button", { name: "Gerar análise" }));
    const resumo = await within(drawer).findByRole("textbox", { name: "Resumo" });
    await usuario.clear(resumo);
    await usuario.type(resumo, "Resumo editado na tela");

    await usuario.click(within(drawer).getByRole("button", { name: "Usar na entrega" }));
    const opcoes = within(drawer).getByRole("group", { name: "O que levar para a entrega" });
    expect(within(opcoes).getByRole("checkbox", { name: /Acrescentar a destaques/ })).toBeChecked();
    expect(within(opcoes).getByRole("checkbox", { name: /Incluir a seção Comparativo/ })).toBeChecked();
    await usuario.click(within(opcoes).getByRole("button", { name: "Levar para a entrega" }));

    expect(screen.queryByRole("dialog", { name: "Comparar meses" })).not.toBeInTheDocument();
    const entregaDrawer = await screen.findByRole("dialog", { name: "Entrega para o cliente" });
    expect(await within(entregaDrawer).findByText("Rascunho da análise acrescentado. Revise e salve.")).toBeInTheDocument();
    expect(within(entregaDrawer).getByDisplayValue("Existente")).toBeInTheDocument();
    expect(within(entregaDrawer).getByRole("textbox", { name: "Destaque 2" })).toHaveValue("Receita subiu");
    const bloco = await within(entregaDrawer).findByRole("region", { name: "Comparativo de meses" });
    expect(within(bloco).getByDisplayValue("Resumo editado na tela")).toBeInTheDocument();
    expect(within(entregaDrawer).getByText("O cliente verá estas observações")).toBeInTheDocument();
    expect(within(entregaDrawer).getByRole("button", { name: "Publicar" })).toBeDisabled();

    expect(mocks.patch).not.toHaveBeenCalled();
    expect(ent.publicar).not.toHaveBeenCalled();
    expect(mocks.buscarEntrega).toHaveBeenCalledWith(7, expect.anything());
  });
});
