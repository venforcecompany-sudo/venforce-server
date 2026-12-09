import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let ChatIaHost;
const storageKey = "vf-chat-ia:v1";

function autenticar(id, { emitido = Math.floor(Date.now() / 1000) - 100 } = {}) {
  const payload = btoa(JSON.stringify({ id, iat: emitido, exp: emitido + 3600 }));
  localStorage.setItem("vf-token", `e30.${payload}.assinatura-de-teste`);
  localStorage.setItem("vf-user", JSON.stringify({ id, nome: `Usuário ${id}` }));
}

function contexto(clienteId, clienteContaId) {
  return {
    state: "READY",
    context: { clienteId, clienteContaId },
    cliente: { id: clienteId, nome: `Cliente ${clienteId}` },
    meta: { nome: `Conta ${clienteContaId}` },
  };
}

function iniciarHost() {
  return render(<StrictMode><ChatIaHost abrirInicial /></StrictMode>);
}

function campo() {
  return screen.getByRole("textbox", { name: "Mensagem para o assistente" });
}

function conversa() {
  return within(screen.getByRole("log", { name: "Conversa com o assistente" }));
}

function escrever(texto) {
  fireEvent.change(campo(), { target: { value: texto } });
}

function enviar(texto) {
  escrever(texto);
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
}

function alternar() {
  act(() => document.dispatchEvent(new Event("vf:chat-ia:toggle")));
}

let snapshot;
let streams;

beforeAll(async () => {
  window.__vfChatIaIniciado = true;
  ({ ChatIaHost } = await import("./chat-ia-main.jsx"));
});

afterAll(() => {
  delete window.__vfChatIaIniciado;
});

beforeEach(() => {
  sessionStorage.clear();
  const authStorage = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key) => authStorage.get(key) ?? null,
    setItem: (key, value) => authStorage.set(key, value),
  });
  autenticar(12);
  snapshot = contexto(87, 42);
  window.VF = { context: { getSnapshot: () => snapshot } };
  streams = [];
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    expect(String(url)).toMatch(/\/chat-ia\/mensagens$/);
    let controller;
    const body = new ReadableStream({
      start(c) { controller = c; },
    });
    const { signal } = options;
    signal.addEventListener("abort", () => controller.error(new DOMException("Abortado", "AbortError")), { once: true });
    streams.push({
      signal,
      payload: JSON.parse(options.body),
      emitir(evento, dados) {
        controller.enqueue(new TextEncoder().encode(`event: ${evento}\ndata: ${JSON.stringify(dados)}\n\n`));
      },
      concluir() {
        this.emitir("fim", {});
        controller.close();
      },
    });
    return { ok: true, status: 200, body };
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.VF;
});

describe("ilha do Assistente IA", () => {
  it("continua o SSE com o drawer fechado e reabre a resposta na mesma thread", async () => {
    iniciarHost();
    enviar("Qual foi a margem?");
    const stream = streams[0];
    await act(async () => stream.emitir("delta", { texto: "Margem de " }));
    expect(screen.getByText("Margem de")).toBeVisible();
    alternar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stream.signal.aborted).toBe(false);
    await act(async () => {
      stream.emitir("delta", { texto: "20%." });
      stream.concluir();
    });
    alternar();
    expect(conversa().getByText("Qual foi a margem?")).toBeVisible();
    expect(screen.getByText("Margem de 20%.")).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("recupera rascunho e turno interrompido após pagehide e remount, com retry explícito", async () => {
    const pagina = iniciarHost();
    enviar("Primeira consulta");
    await act(async () => {
      streams[0].emitir("tool_fim", { id: "c1", nome: "carteira_resumo", ok: true });
      streams[0].emitir("tool_inicio", { id: "v1", nome: "vendas_resumo" });
      streams[0].emitir("delta", { texto: "Parcial" });
    });
    expect(conversa().getByText("Consultando vendas…")).toBeVisible();
    escrever("Rascunho preservado");
    act(() => window.dispatchEvent(new Event("pagehide")));
    pagina.unmount();
    iniciarHost();
    expect(campo()).toHaveValue("Rascunho preservado");
    expect(conversa().getByText("Primeira consulta")).toBeVisible();
    expect(screen.getByText("Parcial")).toBeVisible();
    expect(conversa().getByText("Consultou carteira")).toBeVisible();
    expect(conversa().queryByText("Consultando vendas…")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /tentar de novo/i }));
    expect(streams[1].payload).toEqual(streams[0].payload);
    expect(conversa().getAllByText("Primeira consulta")).toHaveLength(1);
  });

  it("limita visualização e mensagens enviadas à conta ativa ao mudar de página ou contexto", async () => {
    const pagina = iniciarHost();
    enviar("Consulta exclusiva da conta 42");
    await act(async () => streams[0].concluir());
    act(() => window.dispatchEvent(new Event("pagehide")));
    pagina.unmount();
    snapshot = contexto(87, 43);
    iniciarHost();
    expect(screen.queryByText("Consulta exclusiva da conta 42")).toBeNull();
    enviar("Consulta da conta 43");
    expect(streams[1].payload).toEqual({
      contexto: { clienteId: 87, clienteContaId: 43 },
      mensagens: [{ role: "user", content: "Consulta da conta 43" }],
    });
    snapshot = contexto(87, 42);
    act(() => document.dispatchEvent(new CustomEvent("vf:context", { detail: snapshot })));
    expect(conversa().getByText("Consulta exclusiva da conta 42")).toBeVisible();
    expect(screen.queryByText("Consulta da conta 43")).toBeNull();
  });

  it("atualiza a página restaurada do cache de navegação com o estado da mesma aba", async () => {
    iniciarHost();
    escrever("Rascunho na origem");
    alternar();
    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));

    const destino = iniciarHost();
    expect(campo()).toHaveValue("Rascunho na origem");
    escrever("Rascunho editado no destino");
    act(() => window.dispatchEvent(new Event("pagehide")));
    destino.unmount();

    act(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    alternar();
    expect(campo()).toHaveValue("Rascunho editado no destino");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("conserva o rascunho em memória na volta pelo cache quando a gravação excede a quota", () => {
    iniciarHost();
    escrever("Rascunho antes da saída");
    const gravar = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
      if (this === sessionStorage && key === storageKey) throw new DOMException("Quota", "QuotaExceededError");
      return gravar.call(this, key, value);
    });
    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    act(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    expect(campo()).toHaveValue("Rascunho antes da saída");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aborta e limpa o histórico no logout e impede regravação em pagehide", async () => {
    const pagina = iniciarHost();
    enviar("Mensagem reservada");
    escrever("Rascunho reservado");
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(sessionStorage.getItem(storageKey)).toContain("Mensagem reservada");
    act(() => document.dispatchEvent(new Event("vf:chat-ia:logout")));
    expect(streams[0].signal.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    pagina.unmount();
    autenticar(13);
    iniciarHost();
    expect(campo()).toHaveValue("");
    expect(screen.queryByText("Mensagem reservada")).toBeNull();
  });

  it("ignora histórico em outra identidade e em novo login da mesma identidade", async () => {
    iniciarHost();
    enviar("Histórico da sessão anterior");
    await act(async () => streams[0].concluir());
    act(() => window.dispatchEvent(new Event("pagehide")));
    for (const id of [13, 12]) {
      autenticar(id, { emitido: Math.floor(Date.now() / 1000) });
      act(() => window.dispatchEvent(new StorageEvent("storage", { key: "vf-token" })));
      await waitFor(() => expect(screen.queryByText("Histórico da sessão anterior")).toBeNull());
      expect(campo()).toHaveValue("");
    }
  });
});
