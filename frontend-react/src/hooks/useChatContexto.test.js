// frontend-react/src/hooks/useChatContexto.test.js

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useChatContexto } from "./useChatContexto.js";

function snap({ state = "READY", clienteId = 87, slug = "n97", contaId = 42, nome = "N97 Comercial", conta = "Mercado Livre 1" } = {}) {
  return {
    state,
    context: clienteId == null ? null : { clienteId, clienteSlug: slug, clienteContaId: contaId },
    cliente: clienteId == null ? null : { id: clienteId, slug, nome },
    meta: conta ? { id: contaId, nome: conta, marketplace: "meli" } : null,
    integration: { grant: null, base: null },
    error: null,
  };
}

beforeEach(() => {
  delete window.VF;
});

afterEach(() => {
  delete window.VF;
});

describe("useChatContexto", () => {
  it("lê o snapshot síncrono já existente em window.VF.context (carga tardia)", () => {
    window.VF = { context: { getSnapshot: () => snap() } };
    const { result } = renderHook(() => useChatContexto());

    expect(result.current.clienteId).toBe(87);
    expect(result.current.clienteNome).toBe("N97 Comercial");
    expect(result.current.contaNome).toBe("Mercado Livre 1");
    expect(result.current.marketplace).toBe("meli");
    expect(result.current.resumoContexto).toBe("Cliente: N97 Comercial · Conta: Mercado Livre 1");
    expect(result.current.contextoParaEnvio).toEqual({ clienteId: 87, clienteContaId: 42 });
  });

  it("acompanha o evento vf:context depois de montado", () => {
    window.VF = { context: { getSnapshot: () => snap() } };
    const { result } = renderHook(() => useChatContexto());

    act(() => {
      document.dispatchEvent(
        new CustomEvent("vf:context", {
          detail: snap({ clienteId: 90, slug: "zenite", contaId: 77, nome: "Zenite", conta: "Shopee" }),
        })
      );
    });

    expect(result.current.clienteId).toBe(90);
    expect(result.current.clienteNome).toBe("Zenite");
    expect(result.current.contextoParaEnvio).toEqual({ clienteId: 90, clienteContaId: 77 });
  });

  it("em ACCOUNT_CHOICE_REQUIRED envia só o clienteId", () => {
    window.VF = { context: { getSnapshot: () => snap({ state: "ACCOUNT_CHOICE_REQUIRED", contaId: null }) } };
    const { result } = renderHook(() => useChatContexto());

    expect(result.current.contaEscolhaPendente).toBe(true);
    expect(result.current.contextoParaEnvio).toEqual({ clienteId: 87 });
  });

  it("permite desligar o uso do contexto", () => {
    window.VF = { context: { getSnapshot: () => snap() } };
    const { result } = renderHook(() => useChatContexto());

    act(() => {
      result.current.setUsarContexto(false);
    });

    expect(result.current.usarContexto).toBe(false);
    expect(result.current.contextoParaEnvio).toBeUndefined();
  });

  it("sem contexto não inventa cliente/conta", () => {
    const { result } = renderHook(() => useChatContexto());
    expect(result.current.temContexto).toBe(false);
    expect(result.current.resumoContexto).toBeNull();
    expect(result.current.contextoParaEnvio).toBeUndefined();
  });
});
