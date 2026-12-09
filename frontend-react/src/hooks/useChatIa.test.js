// frontend-react/src/hooks/useChatIa.test.js

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

vi.mock("../services/chatIaApi.js", () => ({ streamChat: vi.fn() }));

import { streamChat } from "../services/chatIaApi.js";
import { prepararMensagensParaEnvio, useChatIa } from "./useChatIa.js";
import {
  CHAVE_CHAT_IA,
  MAX_CONVERSAS,
  chaveDoEscopo,
  gravarArmazenamento,
} from "./chatIaArmazenamento.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useChatIa", () => {
  it("reduz delta/tool_inicio/tool_fim/fim na mensagem do assistente", async () => {
    streamChat.mockImplementation(async ({ onEvento }) => {
      onEvento("meta", { requestId: "r1", modelo: "m" });
      onEvento("delta", { texto: "A" });
      onEvento("tool_inicio", { id: "t1", nome: "carteira_resumo" });
      onEvento("tool_fim", { id: "t1", nome: "carteira_resumo", ok: true });
      onEvento("delta", { texto: "B" });
      onEvento("fim", { uso: { entrada: 1, saida: 2 } });
    });

    const { result } = renderHook(() => useChatIa({ getContexto: () => ({ clienteId: 1 }) }));
    act(() => {
      result.current.enviar("pergunta");
    });

    await waitFor(() => expect(result.current.mensagens).toHaveLength(2));
    await waitFor(() => expect(result.current.mensagens[1].estado).toBe("pronta"));

    const [usuario, assistente] = result.current.mensagens;
    expect(usuario).toMatchObject({ papel: "user", conteudo: "pergunta" });
    expect(assistente).toMatchObject({ papel: "assistant", conteudo: "AB", estado: "pronta" });
    expect(assistente.uso).toEqual({ entrada: 1, saida: 2 });
    expect(assistente.ferramentas).toEqual([{ id: "t1", nome: "carteira_resumo", estado: "ok", erro: null }]);
    expect(streamChat).toHaveBeenCalledTimes(1);
    expect(streamChat.mock.calls[0][0].contexto).toEqual({ clienteId: 1 });
  });

  it("marca 'interrompida' quando o stream fecha sem fim nem erro", async () => {
    streamChat.mockImplementation(async ({ onEvento }) => {
      onEvento("delta", { texto: "parcial" });
    });

    const { result } = renderHook(() => useChatIa());
    act(() => {
      result.current.enviar("pergunta");
    });

    await waitFor(() => expect(result.current.mensagens[1]?.estado).toBe("interrompida"));
    expect(result.current.mensagens[1].conteudo).toBe("parcial");
  });

  it("evento erro mostra a mensagem e encerra a resposta", async () => {
    streamChat.mockImplementation(async ({ onEvento }) => {
      onEvento("delta", { texto: "quase" });
      onEvento("erro", { codigo: "X", mensagem: "Falhou ao consultar." });
    });

    const { result } = renderHook(() => useChatIa());
    act(() => {
      result.current.enviar("pergunta");
    });

    await waitFor(() => expect(result.current.mensagens[1]?.estado).toBe("erro"));
    expect(result.current.mensagens[1].erro).toBe("Falhou ao consultar.");
    expect(result.current.mensagens[1].conteudo).toBe("quase");
  });

  it("após Nova conversa, o fim tardio do envio antigo não libera a trava do envio novo", async () => {
    let soltarPrimeiro;
    const primeiroPendente = new Promise((_, rejeitar) => {
      soltarPrimeiro = () => {
        const e = new Error("abortado");
        e.name = "AbortError";
        rejeitar(e);
      };
    });
    streamChat
      .mockImplementationOnce(() => primeiroPendente) // envio antigo: termina só quando soltarmos
      .mockImplementationOnce(() => new Promise(() => {})) // envio novo: fica em curso
      .mockImplementation(async () => {});

    const { result } = renderHook(() => useChatIa());
    act(() => { result.current.enviar("primeira"); });
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(1));

    act(() => { result.current.novaConversa(); });
    act(() => { result.current.enviar("segunda"); });
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(2));

    // O envio antigo termina AGORA (depois do novo começar).
    await act(async () => {
      soltarPrimeiro();
      await primeiroPendente.catch(() => {});
    });

    act(() => { result.current.enviar("terceira"); });
    expect(streamChat).toHaveBeenCalledTimes(2);
    expect(result.current.enviando).toBe(true);
  });

  it("bloqueia mensagem acima de 4000 caracteres com aviso", () => {
    const { result } = renderHook(() => useChatIa());
    let aceito = true;
    act(() => {
      aceito = result.current.enviar("x".repeat(4001));
    });

    expect(aceito).toBe(false);
    expect(result.current.aviso).toMatch(/4000/);
    expect(result.current.mensagens).toHaveLength(0);
    expect(streamChat).not.toHaveBeenCalled();
  });

  it("tentarDeNovo reenvia a última pergunta sem duplicar a mensagem do usuário", async () => {
    streamChat
      .mockImplementationOnce(async ({ onEvento }) => {
        onEvento("delta", { texto: "cortou" });
      })
      .mockImplementationOnce(async ({ onEvento }) => {
        onEvento("delta", { texto: "completa" });
        onEvento("fim", { uso: { entrada: 1, saida: 1 } });
      });

    const { result } = renderHook(() => useChatIa());
    act(() => {
      result.current.enviar("pergunta");
    });
    await waitFor(() => expect(result.current.mensagens[1]?.estado).toBe("interrompida"));

    act(() => {
      result.current.tentarDeNovo();
    });
    await waitFor(() => expect(result.current.mensagens[1]?.estado).toBe("pronta"));

    expect(result.current.mensagens).toHaveLength(2);
    expect(result.current.mensagens.filter((m) => m.papel === "user")).toHaveLength(1);
    expect(result.current.mensagens[1].conteudo).toBe("completa");
  });
});

describe("persistência de sessão no host", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("rascunho e mensagens sobrevivem ao pagehide e à remontagem no mesmo escopo", async () => {
    streamChat.mockImplementation(async ({ onEvento }) => {
      onEvento("delta", { texto: "resposta" });
      onEvento("fim", { uso: { entrada: 1, saida: 1 } });
    });

    const opcoes = {
      identidade: "usuario-1",
      getIdentidade: () => "usuario-1",
      contexto: { clienteId: 7, clienteContaId: 9 },
    };

    const primeiro = renderHook(() => useChatIa(opcoes));
    act(() => {
      primeiro.result.current.enviar("pergunta salva");
    });
    await waitFor(() => expect(primeiro.result.current.mensagens[1]?.estado).toBe("pronta"));

    act(() => {
      primeiro.result.current.setRascunho("ainda digitando");
      window.dispatchEvent(new Event("pagehide"));
    });
    primeiro.unmount();

    const segundo = renderHook(() => useChatIa(opcoes));
    await waitFor(() => expect(segundo.result.current.mensagens).toHaveLength(2));

    expect(segundo.result.current.mensagens[0]).toMatchObject({ papel: "user", conteudo: "pergunta salva" });
    expect(segundo.result.current.mensagens[1]).toMatchObject({
      papel: "assistant",
      conteudo: "resposta",
      estado: "pronta",
    });
    expect(segundo.result.current.rascunho).toBe("ainda digitando");
    expect(segundo.result.current.conversaAtivaId).not.toBeNull();
    expect(segundo.result.current.conversas).toHaveLength(1);
    expect(streamChat).toHaveBeenCalledTimes(1);
  });

  it("separa conversas, ativos e rascunhos pelo escopo exato", async () => {
    streamChat.mockImplementation(async ({ onEvento }) => {
      onEvento("fim", {});
    });
    const escopoA = { clienteId: 7, clienteContaId: 9 };
    const escopoB = { clienteId: 8 };
    const opcoes = { identidade: "usuario-1", getIdentidade: () => "usuario-1" };

    const { result, rerender } = renderHook(({ ctx }) => useChatIa({ ...opcoes, contexto: ctx }), {
      initialProps: { ctx: escopoA },
    });

    act(() => {
      result.current.enviar("no A");
    });
    await waitFor(() => expect(result.current.mensagens[0]?.conteudo).toBe("no A"));
    act(() => {
      result.current.setRascunho("draft A");
    });
    const idA = result.current.conversaAtivaId;

    rerender({ ctx: escopoB });
    expect(result.current.mensagens).toEqual([]);
    expect(result.current.rascunho).toBe("");
    expect(result.current.conversas).toEqual([]);
    act(() => {
      result.current.selecionarConversa(idA);
    });
    expect(result.current.mensagens).toEqual([]);

    act(() => {
      result.current.setRascunho("no B");
      result.current.enviar("no B");
    });
    await waitFor(() => expect(result.current.mensagens[0]?.conteudo).toBe("no B"));

    rerender({ ctx: { clienteId: 7 } });
    expect(result.current.mensagens).toEqual([]);

    rerender({ ctx: escopoA });
    expect(result.current.conversaAtivaId).toBe(idA);
    expect(result.current.mensagens[0]?.conteudo).toBe("no A");
    expect(result.current.rascunho).toBe("draft A");
    expect(result.current.conversas).toHaveLength(1);
    expect(result.current.conversas[0]).toMatchObject({ id: idA, titulo: "no A" });
  });

  it("não persiste conversa anônima nem hidrata histórico de outra identidade", async () => {
    streamChat.mockImplementation(async ({ onEvento }) => onEvento("fim", {}));

    const anonimo = renderHook(() => useChatIa({ identidade: null }));
    act(() => {
      anonimo.result.current.enviar("segredo anônimo");
    });
    await waitFor(() => expect(anonimo.result.current.mensagens[0]?.conteudo).toBe("segredo anônimo"));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(sessionStorage.getItem(CHAVE_CHAT_IA)).toBeNull();
    anonimo.unmount();

    const outra = renderHook(() => useChatIa({ identidade: "usuario-2", getIdentidade: () => "usuario-2" }));
    expect(outra.result.current.mensagens).toEqual([]);
    outra.unmount();

    const u1 = renderHook(() => useChatIa({ identidade: "usuario-1", getIdentidade: () => "usuario-1" }));
    act(() => {
      u1.result.current.enviar("da u1");
    });
    await waitFor(() => expect(u1.result.current.mensagens[0]?.conteudo).toBe("da u1"));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    u1.unmount();

    const u2deNovo = renderHook(() => useChatIa({ identidade: "usuario-2", getIdentidade: () => "usuario-2" }));
    expect(u2deNovo.result.current.mensagens).toEqual([]);
    u2deNovo.unmount();

    const u1deNovo = renderHook(() => useChatIa({ identidade: "usuario-1", getIdentidade: () => "usuario-1" }));
    await waitFor(() => expect(u1deNovo.result.current.mensagens[0]?.conteudo).toBe("da u1"));
  });

  it("turno pendente volta como interrompido, sem replay automático", async () => {
    streamChat.mockImplementation(
      ({ signal, onEvento }) =>
        new Promise((_, rejeitar) => {
          onEvento("delta", { texto: "parcial" });
          signal.addEventListener("abort", () => {
            const e = new Error("abortado");
            e.name = "AbortError";
            rejeitar(e);
          });
        })
    );
    const opcoes = { identidade: "usuario-1", getIdentidade: () => "usuario-1" };

    const primeiro = renderHook(() => useChatIa(opcoes));
    act(() => {
      primeiro.result.current.enviar("pergunta pendente");
    });
    await waitFor(() => expect(primeiro.result.current.mensagens[1]?.conteudo).toBe("parcial"));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    primeiro.unmount();

    const segundo = renderHook(() => useChatIa(opcoes));
    await waitFor(() => expect(segundo.result.current.mensagens).toHaveLength(2));
    expect(segundo.result.current.mensagens[1]).toMatchObject({
      estado: "interrompida",
      conteudo: "parcial",
    });
    expect(segundo.result.current.conversas[0]?.estado).toBe("interrompida");
    expect(streamChat).toHaveBeenCalledTimes(1);
  });

  it("encerrarSessao faz fence síncrono e não regrava histórico depois", async () => {
    streamChat.mockImplementation(
      ({ signal }) =>
        new Promise((_, rejeitar) => {
          signal.addEventListener("abort", () => {
            const e = new Error("abortado");
            e.name = "AbortError";
            rejeitar(e);
          });
        })
    );
    const opcoes = { identidade: "usuario-1", getIdentidade: () => "usuario-1" };

    const { result } = renderHook(() => useChatIa(opcoes));
    act(() => {
      result.current.enviar("não deve persistir");
    });
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.encerrarSessao();
    });
    expect(result.current.mensagens).toEqual([]);
    expect(result.current.conversaAtivaId).toBeNull();
    expect(sessionStorage.getItem(CHAVE_CHAT_IA)).toBeNull();

    act(() => {
      result.current.setRascunho("depois do logout");
      expect(result.current.enviar("também não")).toBe(false);
      window.dispatchEvent(new Event("pagehide"));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.mensagens).toEqual([]);
    expect(result.current.rascunho).toBe("");
    expect(sessionStorage.getItem(CHAVE_CHAT_IA)).toBeNull();
    expect(streamChat).toHaveBeenCalledTimes(1);
  });

  it("Nova conversa/seleção preservam o stream de origem e Parar atua só na thread ativa", async () => {
    const sinais = [];
    let finalizarA;
    streamChat
      .mockImplementationOnce(({ signal, onEvento }) => {
        sinais.push(signal);
        return new Promise((resolver, rejeitar) => {
          finalizarA = () => {
            onEvento("delta", { texto: "A ok" });
            onEvento("fim", {});
            resolver();
          };
          signal.addEventListener("abort", () => {
            const e = new Error("abortado");
            e.name = "AbortError";
            rejeitar(e);
          });
        });
      })
      .mockImplementationOnce(({ signal }) => {
        sinais.push(signal);
        return new Promise((_, rejeitar) => {
          signal.addEventListener("abort", () => {
            const e = new Error("abortado");
            e.name = "AbortError";
            rejeitar(e);
          });
        });
      });

    const { result } = renderHook(() => useChatIa());
    act(() => {
      result.current.enviar("pergunta A");
    });
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(1));
    const idA = result.current.conversaAtivaId;
    expect(idA).not.toBeNull();

    act(() => {
      result.current.novaConversa();
    });
    expect(result.current.mensagens).toEqual([]);
    expect(result.current.enviando).toBe(false);
    expect(sinais[0].aborted).toBe(false);

    act(() => {
      result.current.enviar("pergunta B");
    });
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(2));
    expect(result.current.enviando).toBe(true);

    act(() => {
      result.current.parar();
    });
    await waitFor(() => expect(result.current.mensagens[1]?.estado).toBe("interrompida"));
    expect(sinais[1].aborted).toBe(true);
    expect(sinais[0].aborted).toBe(false);

    act(() => {
      result.current.selecionarConversa(idA);
    });
    expect(result.current.mensagens[1]?.estado).toBe("streaming");
    expect(result.current.enviando).toBe(true);
    expect(result.current.conversas.find((c) => c.id === idA)).toMatchObject({
      titulo: "pergunta A",
      estado: "streaming",
    });

    await act(async () => {
      finalizarA();
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.mensagens[1]?.estado).toBe("pronta"));
    expect(result.current.mensagens[1].conteudo).toBe("A ok");
  });

  it("troca de identidade aborta o stream antigo e não mistura a memória", async () => {
    const sinais = [];
    streamChat.mockImplementation(({ signal }) => {
      sinais.push(signal);
      return new Promise((_, rejeitar) => {
        signal.addEventListener("abort", () => {
          const e = new Error("abortado");
          e.name = "AbortError";
          rejeitar(e);
        });
      });
    });

    const { result, rerender } = renderHook(
      ({ id }) => useChatIa({ identidade: id, getIdentidade: () => id }),
      { initialProps: { id: "usuario-1" } }
    );
    act(() => {
      result.current.enviar("segredo da u1");
    });
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(1));

    rerender({ id: "usuario-2" });
    expect(sinais[0].aborted).toBe(true);
    expect(result.current.mensagens).toEqual([]);
    expect(result.current.rascunho).toBe("");
  });
});

describe("proteção da conversa ativa e restauração BFCache", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  function conversaPersistida(id, escopo, atualizadoEm, rascunho = "") {
    return {
      id,
      escopo,
      criadoEm: 1,
      atualizadoEm,
      rascunho,
      mensagens: [
        {
          id: `${id}-u`,
          papel: "user",
          conteudo: `pergunta ${id}`,
          estado: "pronta",
          ferramentas: [],
          erro: null,
          criadoEm: 1,
        },
        {
          id: `${id}-a`,
          papel: "assistant",
          conteudo: `resposta ${id}`,
          estado: "pronta",
          ferramentas: [],
          erro: null,
          criadoEm: 2,
        },
      ],
    };
  }

  it("hidrata a conversa ativa mais antiga com rascunho mesmo acima do teto", () => {
    const escopo = chaveDoEscopo({ clienteId: 7, clienteContaId: 9 });
    const conversas = [];
    for (let i = 0; i < MAX_CONVERSAS + 2; i += 1) {
      conversas.push(conversaPersistida(`c${i}`, escopo, 1000 + i));
    }
    conversas.push(conversaPersistida("ativa", escopo, 1, "draft ativo"));
    sessionStorage.setItem(
      CHAVE_CHAT_IA,
      JSON.stringify({
        versao: 1,
        identidade: "usuario-1",
        conversas,
        ativos: { [escopo]: "ativa" },
        rascunhos: {},
      })
    );

    const { result } = renderHook(() =>
      useChatIa({
        identidade: "usuario-1",
        getIdentidade: () => "usuario-1",
        contexto: { clienteId: 7, clienteContaId: 9 },
      })
    );

    expect(result.current.conversaAtivaId).toBe("ativa");
    expect(result.current.mensagens[0]?.conteudo).toBe("pergunta ativa");
    expect(result.current.rascunho).toBe("draft ativo");
    expect(result.current.conversas.some((c) => c.id === "ativa")).toBe(true);
  });

  it("usa uma única leitura de contexto para escopo e payload", async () => {
    let chamadas = 0;
    const getContexto = vi.fn(() => ({ clienteId: (chamadas += 1) }));
    let chamadasNoStream = 0;
    let contextoRecebido = null;
    streamChat.mockImplementation(async ({ contexto }) => {
      chamadasNoStream = getContexto.mock.calls.length;
      contextoRecebido = contexto;
    });

    const { result } = renderHook(() => useChatIa({ getContexto }));
    getContexto.mockClear();
    chamadas = 0;

    act(() => {
      result.current.enviar("pergunta");
    });
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(1));

    expect(chamadasNoStream).toBe(1);
    expect(contextoRecebido).toEqual({ clienteId: 1 });
  });

  it("restaura memória anônima no pageshow persistido, interrompendo o pendente", async () => {
    const sinais = [];
    let resolverPendente;
    streamChat.mockImplementation(({ signal, onEvento }) => {
      sinais.push(signal);
      onEvento("delta", { texto: "parcial" });
      return new Promise((resolver) => {
        resolverPendente = resolver;
      });
    });

    const { result } = renderHook(() => useChatIa({ identidade: null }));
    act(() => {
      result.current.enviar("anônima");
    });
    await waitFor(() => expect(result.current.mensagens[1]?.conteudo).toBe("parcial"));
    act(() => {
      result.current.setRascunho("rascunho anônimo");
    });
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });

    expect(result.current.mensagens[0].conteudo).toBe("anônima");
    expect(result.current.rascunho).toBe("rascunho anônimo");
    expect(result.current.mensagens[1].estado).toBe("interrompida");
    expect(sinais[0].aborted).toBe(true);
    expect(streamChat).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolverPendente();
      await Promise.resolve();
    });
    expect(result.current.mensagens[1].estado).toBe("interrompida");
    expect(result.current.mensagens[1].conteudo).toBe("parcial");
  });

  it("pageshow persistido recarrega o envelope da identidade viva e sela o stream antigo", async () => {
    const escopo = chaveDoEscopo({ clienteId: 7, clienteContaId: 9 });
    const sinais = [];
    let onEventoAntigo;
    let resolverPendente;
    streamChat.mockImplementation(({ signal, onEvento }) => {
      sinais.push(signal);
      onEventoAntigo = onEvento;
      return new Promise((resolver) => {
        resolverPendente = resolver;
      });
    });

    const opcoes = {
      identidade: "usuario-1",
      getIdentidade: () => "usuario-1",
      contexto: { clienteId: 7, clienteContaId: 9 },
    };
    const { result } = renderHook(() => useChatIa(opcoes));
    act(() => {
      result.current.enviar("na origem");
    });
    await waitFor(() => expect(streamChat).toHaveBeenCalledTimes(1));
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });

    gravarArmazenamento({
      identidade: "usuario-1",
      conversas: [conversaPersistida("destino", escopo, 9999, "rascunho do destino")],
      ativos: { [escopo]: "destino" },
      rascunhos: {},
    });

    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });

    expect(result.current.conversaAtivaId).toBe("destino");
    expect(result.current.mensagens[0]?.conteudo).toBe("pergunta destino");
    expect(result.current.rascunho).toBe("rascunho do destino");
    expect(sinais[0].aborted).toBe(true);
    expect(streamChat).toHaveBeenCalledTimes(1);

    act(() => {
      onEventoAntigo("delta", { texto: "FANTASMA" });
      onEventoAntigo("fim", {});
    });
    expect(result.current.mensagens.some((m) => m.conteudo.includes("FANTASMA"))).toBe(false);

    await act(async () => {
      resolverPendente();
      await Promise.resolve();
    });
    expect(result.current.mensagens.some((m) => m.conteudo.includes("FANTASMA"))).toBe(false);
  });

  it("fixa o título textual na criação da conversa dentro do envelope", async () => {
    streamChat.mockImplementation(async ({ onEvento }) => onEvento("fim", {}));
    const { result } = renderHook(() =>
      useChatIa({
        identidade: "usuario-1",
        getIdentidade: () => "usuario-1",
        contexto: { clienteId: 7, clienteContaId: 9 },
      })
    );

    act(() => {
      result.current.enviar("Pergunta que vira título");
    });
    await waitFor(() => expect(result.current.mensagens[1]?.estado).toBe("pronta"));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    const envelope = JSON.parse(sessionStorage.getItem(CHAVE_CHAT_IA));
    expect(envelope.conversas[0].titulo).toBe("Pergunta que vira título");
  });

  it("BFCache de memória omite ferramentas pendentes do turno interrompido", async () => {
    const sinais = [];
    let resolver;
    streamChat.mockImplementation(({ signal, onEvento }) => {
      sinais.push(signal);
      onEvento("tool_inicio", { id: "t1", nome: "carteira_resumo" });
      onEvento("tool_fim", { id: "t1", nome: "carteira_resumo", ok: true });
      onEvento("tool_inicio", { id: "t2", nome: "vendas_resumo" });
      onEvento("delta", { texto: "parcial" });
      return new Promise((resolverPromessa) => {
        resolver = resolverPromessa;
      });
    });

    const { result } = renderHook(() => useChatIa({ identidade: null }));
    act(() => {
      result.current.enviar("consulta");
    });
    await waitFor(() => expect(result.current.mensagens[1]?.ferramentas).toHaveLength(2));

    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });

    expect(result.current.mensagens[1].estado).toBe("interrompida");
    expect(result.current.mensagens[1].ferramentas).toHaveLength(1);
    expect(result.current.mensagens[1].ferramentas[0]).toMatchObject({
      id: "t1",
      estado: "ok",
    });
    expect(sinais[0].aborted).toBe(true);

    await act(async () => {
      resolver();
      await Promise.resolve();
    });
    expect(result.current.mensagens[1].ferramentas).toHaveLength(1);
  });

  it("pageshow persistido não revive estado após encerrarSessao", () => {
    streamChat.mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() =>
      useChatIa({ identidade: "usuario-1", getIdentidade: () => "usuario-1" })
    );
    act(() => {
      result.current.enviar("não volta");
    });
    act(() => {
      result.current.encerrarSessao();
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });

    expect(result.current.mensagens).toEqual([]);
    expect(sessionStorage.getItem(CHAVE_CHAT_IA)).toBeNull();
  });
});

describe("prepararMensagensParaEnvio", () => {
  it("alterna papéis mesmo com histórico persistido inválido", () => {
    const payload = prepararMensagensParaEnvio([
      { papel: "user", conteudo: "a" },
      { papel: "user", conteudo: "b" },
      { papel: "assistant", conteudo: "c" },
      { papel: "assistant", conteudo: "d" },
      { papel: "user", conteudo: "e" },
    ]);
    expect(payload.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("mantém no máximo 20 mensagens e começa/termina com o usuário", () => {
    const historico = [];
    for (let i = 0; i < 30; i += 1) {
      historico.push({ papel: "user", conteudo: `p${i}` });
      historico.push({ papel: "assistant", conteudo: `a${i}` });
    }
    const mensagens = prepararMensagensParaEnvio(historico);
    expect(mensagens.length).toBeLessThanOrEqual(20);
    expect(mensagens[0].role).toBe("user");
    expect(mensagens[mensagens.length - 1].role).toBe("user");
  });

  it("trunca conteúdo acima do limite e ignora assistente vazio", () => {
    const mensagens = prepararMensagensParaEnvio([
      { papel: "user", conteudo: "oi" },
      { papel: "assistant", conteudo: "" },
      { papel: "user", conteudo: "x".repeat(4100) },
    ]);
    expect(mensagens[0]).toEqual({ role: "user", content: "oi" });
    expect(mensagens[1].content).toBe("(sem resposta)");
    expect(mensagens[2].content).toHaveLength(4000);
  });
});
