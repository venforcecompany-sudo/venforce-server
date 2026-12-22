import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { integracoesApi } from "./index.js";

const responder = (status, corpo) => ({ ok: status < 400, status, json: async () => corpo });
const item = (id) => ({ conta: { id, marketplace: "shopee" }, analise: { capacidades: [{ id: "ads", estado: "disponivel" }] }, pendencias: [] });
const catalogo = { shopee: [{ id: "ads", curto: "Ads", rotulo: "Coleta de Ads", app: "marketing", nota: null }], meli: [] };

beforeEach(() => { localStorage.setItem("vf-token", "t"); globalThis.fetch = vi.fn(); });
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe("fonte de dados da Central", () => {
  it("junta as páginas do servidor e completa as capacidades pelo catálogo", async () => {
    fetch.mockResolvedValueOnce(responder(200, { ok: true, itens: [item(1)], paginacao: { paginas: 2 }, catalogo, perfil: "gestor" }))
      .mockResolvedValueOnce(responder(200, { ok: true, itens: [item(2)], paginacao: { paginas: 2 }, catalogo }));
    const r = await integracoesApi.carregar();
    expect(r.itens.map((i) => i.conta.id)).toEqual([1, 2]);
    expect(r.perfil).toBe("gestor");
    expect(r.itens[1].analise.capacidades[0]).toMatchObject({ rotulo: "Coleta de Ads", app: "marketing", estado: "disponivel" });
    expect(fetch.mock.calls[1][0]).toMatch(/\/integracoes\/contas\?limite=500&pagina=2$/);
  });
  it("API fora do ar é erro, nunca dado de reserva", async () => {
    fetch.mockRejectedValue(new TypeError("falhou"));
    await expect(integracoesApi.carregar()).rejects.toMatchObject({ code: "REDE", status: 0 });
    fetch.mockResolvedValue(responder(503, null));
    await expect(integracoesApi.carregar()).rejects.toMatchObject({ code: "FALHA", status: 503 });
  });
  it("mantém o código e o texto do servidor, inclusive no 403", async () => {
    fetch.mockResolvedValueOnce(responder(409, { ok: false, code: "JORNADA_ATIVA", erro: "Já existe um link ativo." }));
    await expect(integracoesApi.gerarAutorizacao(5, {})).rejects.toMatchObject({ code: "JORNADA_ATIVA", message: "Já existe um link ativo." });
    fetch.mockResolvedValueOnce(responder(403, { ok: false, code: "ACESSO_NEGADO", erro: "Exige administrador." }));
    await expect(integracoesApi.revogarAutorizacao(5)).rejects.toMatchObject({ code: "ACESSO_NEGADO", message: "Exige administrador.", status: 403 });
  });
  it("Mercado Livre: monta o link da conta sobre a API; nada vai para o armazenamento do navegador", async () => {
    fetch.mockResolvedValueOnce(responder(200, { ok: true, caminho: "/ml/conectar-conta/9", jornada: null, substituiu: false }))
      .mockResolvedValueOnce(responder(200, { ok: true, link: "https://exemplo.invalid/x#t=abc", jornada: {}, substituiu: false }));
    expect((await integracoesApi.gerarAutorizacao(9, {})).link).toMatch(/\/ml\/conectar-conta\/9$/);
    await integracoesApi.gerarAutorizacao(8, { confirmarSubstituicao: true });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ confirmarSubstituicao: true });
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/abc|conectar-conta/);
  });
});
