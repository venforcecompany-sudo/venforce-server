// frontend-react/src/services/sseParser.test.js

import { describe, expect, it } from "vitest";
import { criarParserSse } from "./sseParser.js";

function coletor() {
  const eventos = [];
  const parser = criarParserSse((evento, dados) => eventos.push({ evento, dados }));
  return { eventos, parser };
}

describe("criarParserSse", () => {
  it("entrega um frame simples", () => {
    const { eventos, parser } = coletor();
    parser.alimentar('event: delta\ndata: {"texto":"oi"}\n\n');
    expect(eventos).toEqual([{ evento: "delta", dados: { texto: "oi" } }]);
  });

  it("monta frame partido entre chunks", () => {
    const { eventos, parser } = coletor();
    parser.alimentar('event: del');
    parser.alimentar('ta\ndata: {"texto":"par');
    parser.alimentar('te"}\n');
    parser.alimentar("\n");
    expect(eventos).toEqual([{ evento: "delta", dados: { texto: "parte" } }]);
  });

  it("normaliza \\r\\n, inclusive quando o par é partido", () => {
    const { eventos, parser } = coletor();
    parser.alimentar('event: delta\r');
    parser.alimentar('\ndata: {"texto":"x"}\r\n\r\n');
    expect(eventos).toEqual([{ evento: "delta", dados: { texto: "x" } }]);
  });

  it("ignora o heartbeat (: ping) sem quebrar", () => {
    const { eventos, parser } = coletor();
    parser.alimentar(": ping\n\n");
    parser.alimentar('event: delta\ndata: {"texto":"ok"}\n\n');
    expect(eventos).toEqual([{ evento: "delta", dados: { texto: "ok" } }]);
  });

  it("concatena várias linhas data do mesmo frame", () => {
    const { eventos, parser } = coletor();
    parser.alimentar('event: erro\ndata: {"codigo":"X",\ndata: "mensagem":"falhou"}\n\n');
    expect(eventos).toEqual([{ evento: "erro", dados: { codigo: "X", mensagem: "falhou" } }]);
  });

  it("ignora JSON inválido e continua entregando os próximos frames", () => {
    const { eventos, parser } = coletor();
    parser.alimentar('event: delta\ndata: {nao-e-json}\n\n');
    parser.alimentar('event: delta\ndata: {"texto":"depois"}\n\n');
    expect(eventos).toEqual([{ evento: "delta", dados: { texto: "depois" } }]);
  });

  it("processa frame residual no finalizar (stream sem linha em branco final)", () => {
    const { eventos, parser } = coletor();
    parser.alimentar('event: fim\ndata: {"uso":{"entrada":1}}');
    expect(eventos).toHaveLength(0);
    parser.finalizar();
    expect(eventos).toEqual([{ evento: "fim", dados: { uso: { entrada: 1 } } }]);
  });
});
