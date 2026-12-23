import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EntregaPainel } from "./EntregaPainel.jsx";
import { FechamentoApiError } from "../../../services/financeiroFechamentoApi.js";
import { montarComparativoEntrega } from "../../../utils/financeiro/comparativoMeses.js";

const api = vi.hoisted(() => ({ buscar: vi.fn(), patch: vi.fn() }));
vi.mock("../../../services/entregasApi.js", async (orig) => ({ ...(await orig()), buscarEntrega: api.buscar }));
vi.mock("../../../services/financeiroFechamentoApi.js", async (orig) => ({
  ...(await orig()),
  atualizarEntregaFechamento: api.patch,
}));

function retrato({ de = "2026-06", ate = "2026-07" } = {}) {
  return {
    versao: 1,
    marketplace: "meli",
    de,
    ate,
    meses: [
      {
        periodo: de,
        rotulo: "Junho 2026",
        fechado: true,
        valores: { receitaBruta: 1000, receitaLiquida: null, lc: 200, mc: 20, ads: null, tacos: null, tacox: null, resultadoFinal: 150 },
      },
      {
        periodo: ate,
        rotulo: "Julho 2026",
        fechado: true,
        valores: { receitaBruta: 1200, receitaLiquida: null, lc: 250, mc: 21, ads: null, tacos: null, tacox: null, resultadoFinal: 200 },
      },
    ],
    variacaoPeriodo: { de, ate, valores: { receitaBruta: { absoluta: 200, percentual: 20 } } },
    produtos: { de, ate, subiram: [{ titulo: "Produto A", delta: 40, situacao: "ambos" }], cairam: [] },
    notas: ["Alguns meses não têm fechamento e aparecem sem valores."],
    textos: { resumo: "Resumo original", melhorou: [], piorou: [], causas: [], acoes: [] },
  };
}

function comparativo(overrides = {}) {
  return montarComparativoEntrega({
    retrato: retrato(),
    textos: { resumo: "Resumo da análise", melhorou: ["Receita subiu"], piorou: [], causas: ["Ads"], acoes: [] },
    agora: new Date("2026-12-23T12:00:00.000Z"),
    ...overrides,
  });
}

function payloadCom(comparativoObj = null, entregaExtra = {}) {
  const entrega = {
    destaques: ["Receita acima da meta"],
    atencoes: [],
    prioridades: { alta: [{ titulo: "Repor estoque", desc: "Comprar 200 un.", data: "15/11" }], media: [], baixa: [] },
    ...entregaExtra,
  };
  if (comparativoObj !== null) entrega.comparativo = comparativoObj;
  return {
    versao: 1,
    periodo: "2026-10",
    cliente: { slug: "loja", nome: "Loja" },
    summary: { finalResult: 1700 },
    detailedRows: [{ id: 1 }],
    entrega,
  };
}

function entregas(overrides = {}) {
  return { acaoEmCurso: null, erroDeAcao: null, publicar: vi.fn(), despublicar: vi.fn(), ...overrides };
}

const props = {
  clienteNome: "Loja",
  marketplace: "meli",
  contaNome: "Mercado Livre 1",
  clienteContaId: 42,
  periodo: "2026-10",
  periodoLabel: "Outubro/2026",
};

function entregaRascunho(overrides = {}) {
  return { id: 7, periodo: "2026-10", publicado: false, cliente_conta_id: 42, ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom() } });
  api.patch.mockImplementation(async (id, body) => ({ id, payload_json: body.payload_json }));
});

describe("EntregaPainel · seção Comparativo de meses", () => {
  it("mostra período, tabela, textos editáveis, notas do cliente e Remover seção", async () => {
    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom(comparativo()) } });
    render(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} {...props} />);
    const bloco = await screen.findByRole("region", { name: "Comparativo de meses" });
    expect(within(bloco).getByText("Junho/2026 a Julho/2026")).toBeInTheDocument();
    expect(within(bloco).getByRole("table")).toBeInTheDocument();
    expect(within(bloco).getByDisplayValue("Resumo da análise")).toBeInTheDocument();
    expect(within(bloco).getByText("O cliente verá estas observações")).toBeInTheDocument();
    expect(within(bloco).getByText("Alguns meses não têm fechamento e aparecem sem valores.")).toBeInTheDocument();
    expect(within(bloco).getByRole("button", { name: "Remover seção" })).toBeInTheDocument();
    expect(within(bloco).getByText("Rascunho para a equipe. Confira antes de usar.")).toBeInTheDocument();
  });

  it("editar textos da seção → Salvar alterações leva o comparativo editado no PATCH", async () => {
    const usuario = userEvent.setup();
    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom(comparativo()) } });
    const ent = entregas();
    render(<EntregaPainel entrega={entregaRascunho()} entregas={ent} {...props} />);
    const resumo = await screen.findByDisplayValue("Resumo da análise");
    await usuario.clear(resumo);
    await usuario.type(resumo, "Texto revisado");
    await usuario.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const [, body] = api.patch.mock.calls[0];
    expect(body.payload_json.entrega.comparativo.textos.resumo).toBe("Texto revisado");
    expect(body.payload_json.entrega.comparativo.meses).toHaveLength(2);
    expect(body.payload_json.entrega.ate ?? true).toBe(true);
    expect(body.payload_json.summary).toEqual({ finalResult: 1700 });
    expect(ent.publicar).not.toHaveBeenCalled();
  });

  it("remover seção manda comparativo:null no PATCH", async () => {
    const usuario = userEvent.setup();
    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom(comparativo()) } });
    render(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} {...props} />);
    await usuario.click(await screen.findByRole("button", { name: "Remover seção" }));
    expect(screen.queryByRole("region", { name: "Comparativo de meses" })).not.toBeInTheDocument();
    await usuario.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const [, body] = api.patch.mock.calls[0];
    expect(body.payload_json.entrega).toHaveProperty("comparativo", null);
    expect(body.payload_json.entrega.destaques).toEqual(["Receita acima da meta"]);
  });

  it("entrega antiga sem comparativo salva SEM criar a chave comparativo", async () => {
    const usuario = userEvent.setup();
    render(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} {...props} />);
    await screen.findByDisplayValue("Receita acima da meta");
    await usuario.type(screen.getByRole("textbox", { name: "Ponto de atenção 1" }), "Ajuste");
    await usuario.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const [, body] = api.patch.mock.calls[0];
    expect(body.payload_json.entrega).not.toHaveProperty("comparativo");
  });

  it("editar destaques numa entrega com comparativo NÃO apaga a seção", async () => {
    const usuario = userEvent.setup();
    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom(comparativo()) } });
    render(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} {...props} />);
    await screen.findByDisplayValue("Receita acima da meta");
    await usuario.type(screen.getByRole("textbox", { name: "Ponto de atenção 1" }), "Nova atenção");
    await usuario.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const [, body] = api.patch.mock.calls[0];
    expect(body.payload_json.entrega.comparativo).toBeTruthy();
    expect(body.payload_json.entrega.comparativo.textos.resumo).toBe("Resumo da análise");
    expect(body.payload_json.entrega.atencoes).toEqual(["Nova atenção"]);
  });

  it("histórica: comparativo só leitura, sem Remover seção e sem PATCH", async () => {
    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom(comparativo()) } });
    render(
      <EntregaPainel
        entrega={entregaRascunho({ id: 8, publicado: true, token_publico: "tok" })}
        entregas={entregas()}
        {...props}
      />
    );
    const bloco = await screen.findByRole("region", { name: "Comparativo de meses" });
    expect(within(bloco).getByText("Resumo da análise")).toBeInTheDocument();
    expect(within(bloco).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(bloco).queryByRole("button", { name: "Remover seção" })).not.toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("erros 409 COMPARATIVO_DESATUALIZADO e 422 COMPARATIVO_INVALIDO mostram a mensagem do servidor", async () => {
    const usuario = userEvent.setup();
    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom(comparativo()) } });
    api.patch.mockRejectedValueOnce(
      new FechamentoApiError("O fechamento mudou depois que o comparativo foi incluído. Inclua de novo ou remova a seção antes de publicar.", {
        status: 409,
        codigo: "COMPARATIVO_DESATUALIZADO",
      })
    );
    render(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} {...props} />);
    const resumo = await screen.findByDisplayValue("Resumo da análise");
    await usuario.type(resumo, " x");
    await usuario.click(screen.getByRole("button", { name: "Salvar alterações" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("O fechamento mudou depois que o comparativo foi incluído.");

    api.patch.mockRejectedValueOnce(new FechamentoApiError("Comparativo inválido.", { status: 422, codigo: "COMPARATIVO_INVALIDO" }));
    await usuario.click(screen.getByRole("button", { name: "Salvar alterações" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Comparativo inválido.");
  });
});

describe("EntregaPainel · rascunho vindo do comparativo", () => {
  function rascunho(overrides = {}) {
    return {
      id: 1,
      entregaId: 7,
      chave: "loja|42|2026-10|6",
      conteudo: {
        destaques: ["Receita subiu"],
        atencoes: ["TACoS subiu"],
        prioridades: { alta: [{ titulo: "Ajustar Ads", desc: "Baixar lance", data: "" }], media: [], baixa: [] },
      },
      comparativo: comparativo(),
      ...overrides,
    };
  }

  it("aplica uma vez: acrescenta sem apagar, mostra aviso e bloqueia publicar sem chamar PATCH/publicar", async () => {
    const onAplicado = vi.fn();
    const ent = entregas();
    render(<EntregaPainel entrega={entregaRascunho()} entregas={ent} rascunho={rascunho()} onRascunhoAplicado={onAplicado} {...props} />);
    expect(await screen.findByText("Rascunho da análise acrescentado. Revise e salve.")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Receita acima da meta")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Destaque 2" })).toHaveValue("Receita subiu");
    expect(screen.getByRole("textbox", { name: "Ponto de atenção 1" })).toHaveValue("TACoS subiu");
    expect(screen.getByRole("textbox", { name: "Alta prioridade: título da ação 2" })).toHaveValue("Ajustar Ads");
    expect(screen.getByRole("region", { name: "Comparativo de meses" })).toBeInTheDocument();
    expect(onAplicado).toHaveBeenCalledWith(1);
    expect(ent.publicar).not.toHaveBeenCalled();
    expect(api.patch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Publicar" })).toBeDisabled();
  });

  it("StrictMode monta duas vezes e NÃO duplica itens", async () => {
    render(
      <StrictMode>
        <EntregaPainel entrega={entregaRascunho()} entregas={entregas()} rascunho={rascunho()} {...props} />
      </StrictMode>
    );
    await screen.findByText("Rascunho da análise acrescentado. Revise e salve.");
    const listaDestaques = screen.getByText("Destaques positivos").closest("fieldset");
    expect(within(listaDestaques).getAllByRole("textbox")).toHaveLength(2);
    expect(within(listaDestaques).getByDisplayValue("Receita acima da meta")).toBeInTheDocument();
    expect(within(listaDestaques).getByDisplayValue("Receita subiu")).toBeInTheDocument();
    expect(screen.getAllByRole("region", { name: "Comparativo de meses" })).toHaveLength(1);
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("preserva edição não salva feita antes de o rascunho chegar", async () => {
    const usuario = userEvent.setup();
    const { rerender } = render(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} {...props} />);
    await screen.findByDisplayValue("Receita acima da meta");
    await usuario.type(screen.getByRole("textbox", { name: "Ponto de atenção 1" }), "Edição manual");
    rerender(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} rascunho={rascunho()} {...props} />);
    expect(await screen.findByDisplayValue("Edição manual")).toBeInTheDocument();
    expect(screen.getByDisplayValue("TACoS subiu")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Receita acima da meta")).toBeInTheDocument();
  });

  it("falha ao carregar não aplica, não perde o rascunho e mostra o erro", async () => {
    api.buscar.mockRejectedValueOnce(new Error("Sem conexão."));
    const onAplicado = vi.fn();
    render(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} rascunho={rascunho()} onRascunhoAplicado={onAplicado} {...props} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Sem conexão.");
    expect(onAplicado).not.toHaveBeenCalled();
    expect(screen.queryByText("Rascunho da análise acrescentado. Revise e salve.")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Comparativo de meses" })).not.toBeInTheDocument();
  });

  it("rascunho de outra entrega é ignorado", async () => {
    const onAplicado = vi.fn();
    render(
      <EntregaPainel
        entrega={entregaRascunho()}
        entregas={entregas()}
        rascunho={rascunho({ entregaId: 99 })}
        onRascunhoAplicado={onAplicado}
        {...props}
      />
    );
    await screen.findByDisplayValue("Receita acima da meta");
    expect(onAplicado).not.toHaveBeenCalled();
    expect(screen.queryByText("Rascunho da análise acrescentado. Revise e salve.")).not.toBeInTheDocument();
  });

  it("já existe comparativo e chega outro: pergunta e só troca ao escolher 'Trocar pelo novo'", async () => {
    const usuario = userEvent.setup();
    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom(comparativo()) } });
    const novo = montarComparativoEntrega({
      retrato: retrato({ de: "2026-07", ate: "2026-08" }),
      textos: { resumo: "Resumo NOVO", melhorou: [], piorou: [], causas: [], acoes: [] },
      agora: new Date("2026-12-23T13:00:00.000Z"),
    });
    render(
      <EntregaPainel
        entrega={entregaRascunho()}
        entregas={entregas()}
        rascunho={rascunho({ comparativo: novo })}
        {...props}
      />
    );
    expect(await screen.findByDisplayValue("Resumo da análise")).toBeInTheDocument();
    expect(screen.getByText(/Deseja trocar pelo novo/)).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Resumo NOVO")).not.toBeInTheDocument();
    await usuario.click(screen.getByRole("button", { name: "Trocar pelo novo" }));
    expect(screen.queryByText(/Deseja trocar pelo novo/)).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("Resumo NOVO")).toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("salvar o rascunho e reabrir a entrega preserva a seção e os textos editados", async () => {
    const usuario = userEvent.setup();
    const { unmount } = render(
      <EntregaPainel entrega={entregaRascunho()} entregas={entregas()} rascunho={rascunho()} {...props} />
    );
    expect(await screen.findByText("Rascunho da análise acrescentado. Revise e salve.")).toBeInTheDocument();
    const resumo = screen.getByDisplayValue("Resumo da análise");
    await usuario.clear(resumo);
    await usuario.type(resumo, "Texto salvo");
    await usuario.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const [, body] = api.patch.mock.calls[0];
    expect(body.payload_json.entrega.comparativo.textos.resumo).toBe("Texto salvo");
    expect(body.payload_json.entrega.destaques).toEqual(["Receita acima da meta", "Receita subiu"]);
    unmount();

    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: body.payload_json } });
    render(<EntregaPainel entrega={entregaRascunho()} entregas={entregas()} {...props} />);
    const bloco = await screen.findByRole("region", { name: "Comparativo de meses" });
    expect(within(bloco).getByDisplayValue("Texto salvo")).toBeInTheDocument();
    expect(screen.queryByText("Rascunho da análise acrescentado. Revise e salve.")).not.toBeInTheDocument();
  });

  it("'Manter o atual' preserva o comparativo existente", async () => {
    const usuario = userEvent.setup();
    api.buscar.mockResolvedValue({ ok: true, entrega: { id: 7, payload_json: payloadCom(comparativo()) } });
    const novo = montarComparativoEntrega({
      retrato: retrato({ de: "2026-07", ate: "2026-08" }),
      textos: { resumo: "Resumo NOVO", melhorou: [], piorou: [], causas: [], acoes: [] },
      agora: new Date("2026-12-23T13:00:00.000Z"),
    });
    render(
      <EntregaPainel
        entrega={entregaRascunho()}
        entregas={entregas()}
        rascunho={rascunho({ comparativo: novo })}
        {...props}
      />
    );
    await screen.findByDisplayValue("Resumo da análise");
    await usuario.click(screen.getByRole("button", { name: "Manter o atual" }));
    expect(screen.queryByText(/Deseja trocar pelo novo/)).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("Resumo da análise")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Resumo NOVO")).not.toBeInTheDocument();
  });
});
