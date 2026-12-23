import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useComparativoMeses } from "./useComparativoMeses.js";

const api = vi.hoisted(() => ({ obter: vi.fn(), analisar: vi.fn() }));
vi.mock("../services/comparativoMesesApi.js", () => ({
  obterComparativoMeses: api.obter,
  gerarAnaliseComparativo: api.analisar,
}));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeDados({ conta = 42, periodo = "2026-11", meses = 6, fechados = 3, texto = "TEXTO" } = {}) {
  return {
    ok: true,
    contexto: { clienteContaId: conta, periodo, meses, de: "2026-06", ate: periodo },
    indicadores: [],
    meses: [],
    mesesFechados: fechados,
    periodoCompleto: null,
    produtos: { disponivel: false, motivo: "sem detalhe" },
    avisos: [],
    texto,
    geradoEm: "2026-12-23T12:00:00Z",
    retrato: { versao: 1, marketplace: "meli", de: "2026-06", ate: periodo, meses: [], notas: [], textos: {} },
  };
}

function fakeAnalise(resumo = "Resumo") {
  return {
    ok: true,
    contexto: {},
    analise: { resumo, melhorou: ["Mais receita"], piorou: [], causas: [], acoes: [] },
    trechosRetirados: 0,
    geradoEm: "2026-12-23T12:00:00Z",
  };
}

const BASE = { clienteSlug: "loja", clienteContaId: 42, marketplace: "meli", periodo: "2026-11", aberto: false };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useComparativoMeses · chave, busca e corrida", () => {
  it("só busca com o drawer aberto; padrão 6 meses; troca para 3 busca de novo", async () => {
    api.obter.mockImplementation(async (_slug, opts) => fakeDados({ meses: opts.meses }));
    const { result, rerender } = renderHook((props) => useComparativoMeses(props), { initialProps: BASE });
    expect(api.obter).not.toHaveBeenCalled();
    expect(result.current.meses).toBe(6);

    rerender({ ...BASE, aberto: true });
    await waitFor(() => expect(result.current.dados?.contexto.meses).toBe(6));
    expect(api.obter).toHaveBeenCalledWith("loja", expect.objectContaining({ clienteContaId: 42, periodo: "2026-11", meses: 6 }));

    act(() => result.current.setMeses(3));
    await waitFor(() => expect(result.current.dados?.contexto.meses).toBe(3));
    expect(api.obter).toHaveBeenLastCalledWith("loja", expect.objectContaining({ meses: 3 }));

    act(() => result.current.setMeses(12));
    await waitFor(() => expect(api.obter).toHaveBeenLastCalledWith("loja", expect.objectContaining({ meses: 12 })));
  });

  it("resposta atrasada da conta anterior é ignorada nos dados", async () => {
    const lenta = deferred();
    const rapida = deferred();
    api.obter.mockImplementation((_slug, opts) => (opts.clienteContaId === 1 ? lenta.promise : rapida.promise));
    const { result, rerender } = renderHook((props) => useComparativoMeses(props), {
      initialProps: { ...BASE, clienteContaId: 1, aberto: true },
    });
    rerender({ ...BASE, clienteContaId: 2, aberto: true });
    await act(async () => {
      rapida.resolve(fakeDados({ conta: 2, texto: "CONTA 2" }));
    });
    await waitFor(() => expect(result.current.dados?.texto).toBe("CONTA 2"));
    await act(async () => {
      lenta.resolve(fakeDados({ conta: 1, texto: "CONTA 1" }));
    });
    expect(result.current.dados?.texto).toBe("CONTA 2");
    expect(result.current.chave).toContain("|2|");
  });

  it("resposta com contexto de outra conta/período/meses é recusada", async () => {
    api.obter.mockResolvedValue(fakeDados({ conta: 99, periodo: "2026-11", meses: 6 }));
    const { result } = renderHook((props) => useComparativoMeses(props), {
      initialProps: { ...BASE, aberto: true },
    });
    await waitFor(() => expect(result.current.erro?.codigo).toBe("contexto_divergente"));
    expect(result.current.dados).toBeNull();
  });

  it("resposta atrasada de análise da conta anterior é ignorada", async () => {
    api.obter.mockImplementation(async (_slug, opts) =>
      fakeDados({ conta: opts.clienteContaId, periodo: opts.periodo, meses: opts.meses })
    );
    const analiseLenta = deferred();
    api.analisar.mockImplementationOnce(() => analiseLenta.promise);
    const { result, rerender } = renderHook((props) => useComparativoMeses(props), {
      initialProps: { ...BASE, clienteContaId: 1, aberto: true },
    });
    await waitFor(() => expect(result.current.contextoValidado).toBe(true));
    act(() => {
      result.current.gerarAnalise();
    });
    await waitFor(() => expect(result.current.gerando).toBe(true));

    rerender({ ...BASE, clienteContaId: 2, aberto: true });
    expect(result.current.analiseEditada).toBeNull();
    await waitFor(() => expect(result.current.contextoValidado).toBe(true));
    await act(async () => {
      analiseLenta.resolve(fakeAnalise("ANALISE ANTIGA"));
    });
    expect(result.current.analiseEditada).toBeNull();
  });

  it("troca de competência limpa análise e foco; foco sobrevive a fechar/reabrir", async () => {
    api.obter.mockImplementation(async (_slug, opts) => fakeDados({ periodo: opts.periodo, meses: opts.meses }));
    api.analisar.mockResolvedValue({ ...fakeAnalise(), contexto: { clienteContaId: 42, periodo: "2026-11", meses: 6 } });
    const { result, rerender } = renderHook((props) => useComparativoMeses(props), {
      initialProps: { ...BASE, aberto: true },
    });
    await waitFor(() => expect(result.current.contextoValidado).toBe(true));
    act(() => {
      result.current.setFoco("meu foco");
    });
    expect(result.current.foco).toBe("meu foco");
    await act(async () => {
      await result.current.gerarAnalise();
    });
    expect(result.current.analiseEditada?.resumo).toBe("Resumo");

    rerender({ ...BASE, aberto: false });
    expect(result.current.foco).toBe("meu foco");
    expect(result.current.analiseEditada?.resumo).toBe("Resumo");

    rerender({ ...BASE, periodo: "2026-10", aberto: true });
    // No MESMO render da troca: nada do período anterior.
    expect(result.current.foco).toBe("");
    expect(result.current.analiseEditada).toBeNull();
    expect(result.current.dados).toBeNull();
    await waitFor(() => expect(result.current.dados?.contexto.periodo).toBe("2026-10"));
    expect(result.current.analiseEditada).toBeNull();
  });

  it("fechar o drawer não aborta análise em andamento", async () => {
    api.obter.mockResolvedValue(fakeDados());
    const lenta = deferred();
    api.analisar.mockReturnValue(lenta.promise);
    const { result, rerender } = renderHook((props) => useComparativoMeses(props), {
      initialProps: { ...BASE, aberto: true },
    });
    await waitFor(() => expect(result.current.contextoValidado).toBe(true));
    act(() => {
      result.current.gerarAnalise();
    });
    await waitFor(() => expect(result.current.gerando).toBe(true));
    rerender({ ...BASE, aberto: false });
    await act(async () => {
      lenta.resolve({ ...fakeAnalise("ANALISE FECHADA"), contexto: { clienteContaId: 42, periodo: "2026-11", meses: 6 } });
    });
    rerender({ ...BASE, aberto: true });
    expect(result.current.gerando).toBe(false);
    expect(result.current.analiseEditada?.resumo).toBe("ANALISE FECHADA");
  });

  it("invalidarDados obriga nova busca na próxima abertura sem apagar a análise editada", async () => {
    api.obter.mockResolvedValue(fakeDados());
    api.analisar.mockResolvedValue({ ...fakeAnalise(), contexto: { clienteContaId: 42, periodo: "2026-11", meses: 6 } });
    const { result, rerender } = renderHook((props) => useComparativoMeses(props), {
      initialProps: { ...BASE, aberto: true },
    });
    await waitFor(() => expect(result.current.contextoValidado).toBe(true));
    await act(async () => {
      await result.current.gerarAnalise();
    });
    act(() => result.current.setAnaliseEditada({ ...result.current.analiseEditada, resumo: "Editado" }));
    rerender({ ...BASE, aberto: false });
    act(() => result.current.invalidarDados());
    expect(result.current.analiseEditada?.resumo).toBe("Editado");
    expect(result.current.analiseDesatualizada).toBe(true);
    const chamadas = api.obter.mock.calls.length;
    rerender({ ...BASE, aberto: true });
    await waitFor(() => expect(api.obter.mock.calls.length).toBe(chamadas + 1));
    await waitFor(() => expect(result.current.dados).not.toBeNull());
    expect(result.current.analiseEditada?.resumo).toBe("Editado");
    expect(result.current.analiseDesatualizada).toBe(true);

    await act(async () => {
      await result.current.gerarAnalise();
    });
    expect(result.current.analiseDesatualizada).toBe(false);
  });
});
