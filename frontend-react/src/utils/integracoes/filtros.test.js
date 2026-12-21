import { describe, expect, it } from "vitest";
import { FILTROS_VAZIOS, agruparPorCliente, contarSituacoes, filtrar, ordenar, precisaDeAcao } from "./filtros.js";

const item = (id, x = {}) => ({
  conta: { id, nome: x.nome || "Loja principal", marketplace: x.mk || "shopee", lojaVinculada: x.loja || `9001000${id}`, lojaNome: x.lojaNome || null, cliente: { id: x.cli || id, nome: x.cliente || `Cliente ${id}` }, squad: { id: x.squad || 1 }, gestor: { id: x.gestor || 1 } },
  analise: { situacao: x.sit || "operacional", eixos: { tecnica: { estado: x.tec || "ok" }, identidade: { estado: "verificada" } }, apps: (x.apps || ["erp"]).map((app) => ({ app, conectado: true, grant: {} })) },
  pendencias: (x.pend || []).map((tipo) => ({ tipo, severidade: x.sev || "interrompe", responsavel: tipo === "primeiro_refresh" ? "sistema" : "gestor" })),
  renovadaEm: x.renov || null,
});
const itens = [
  item(1, { cliente: "Ótica Farol", cli: 1, sit: "operacional", renov: "2026-12-21T10:00:00Z" }),
  item(2, { cliente: "Casa Bruma", cli: 2, sit: "restricao", pend: ["app_desconectado"], gestor: 2 }),
  item(3, { cliente: "Ótica Farol", cli: 1, nome: "Loja outlet", mk: "meli", sit: "operacional", pend: ["primeiro_refresh"], sev: "acompanhar", renov: "2026-12-21T12:00:00Z" }),
];
const ids = (l) => l.map((x) => x.conta.id);
const f = (x) => filtrar(itens, { ...FILTROS_VAZIOS, ...x });

describe("filtros", () => {
  it("busca sem acento por cliente, conta, loja e número da conta", () => {
    expect(ids(f({ busca: "otica" }))).toEqual([1, 3]);
    expect(ids(f({ busca: "outlet" }))).toEqual([3]);
    expect(ids(f({ busca: "90010002" }))).toEqual([2]);
    expect(ids(f({ busca: "#2" }))).toEqual([2]);
  });
  it("combina filtros", () => {
    expect(ids(f({ busca: "otica", marketplace: "meli" }))).toEqual([3]);
    expect(ids(f({ marketplace: "shopee", gestor: "2" }))).toEqual([2]);
    expect(f({ marketplace: "meli", situacao: "restricao" })).toEqual([]);
  });
  it("cliente ativo do Portal: limita só com o cliente resolvido, em lista e indicadores", () => {
    const so = { ...FILTROS_VAZIOS, soCliente: true };
    expect(ids(filtrar(itens, so, { clienteId: 1 }))).toEqual([1, 3]);
    expect(contarSituacoes(itens, so, { clienteId: 1 }).total).toBe(2);
    expect(filtrar(itens, so).length).toBe(3);
  });
  it("conferir identidade não entra na fila de trabalho", () => expect(precisaDeAcao({ responsavel: "gestor", severidade: "conferir" })).toBe(false));
  it("'precisa de ação' ignora o que o sistema resolve sozinho", () => expect(ids(f({ soAcao: true }))).toEqual([2]));
  it("indicadores somam o total e ignoram só o filtro de situação", () => {
    const r = contarSituacoes(itens, { ...FILTROS_VAZIOS, busca: "otica", situacao: "conflito" });
    expect(r).toMatchObject({ total: 2, operacional: 2, restricao: 0, conflito: 0 });
  });
  it("ordena por cliente e por impacto", () => {
    expect(ids(ordenar(itens, { campo: "cliente", direcao: "asc" }))).toEqual([2, 3, 1]);
    expect(ids(ordenar(itens, { campo: "situacao", direcao: "asc" }))[0]).toBe(2);
  });
  it("sem data de renovação vai sempre para o fim", () => {
    expect(ids(ordenar(itens, { campo: "renovacao", direcao: "asc" }))).toEqual([1, 3, 2]);
    expect(ids(ordenar(itens, { campo: "renovacao", direcao: "desc" }))).toEqual([3, 1, 2]);
  });
  it("agrupa mantendo a posição da primeira conta do cliente", () => {
    const g = agruparPorCliente(ordenar(itens, { campo: "situacao", direcao: "asc" }));
    expect(g.map((x) => [x.cliente.nome, x.itens.length])).toEqual([["Casa Bruma", 1], ["Ótica Farol", 2]]);
  });
});
