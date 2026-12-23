import { describe, it, expect } from "vitest";
import {
  acrescentarRascunho,
  conteudoVazio,
  conteudoDoPayload,
  conteudoParaPayload,
  mesmoConteudo,
} from "./entregaConteudo.js";

const COMPARATIVO = {
  versao: 1,
  marketplace: "meli",
  de: "2026-06",
  ate: "2026-07",
  incluidoEm: "2026-12-23T12:00:00.000Z",
  meses: [
    { periodo: "2026-06", rotulo: "Junho 2026", fechado: true, valores: { receitaBruta: 1000, receitaLiquida: null, lc: 200, mc: 20, ads: null, tacos: null, tacox: null, resultadoFinal: 150 } },
    { periodo: "2026-07", rotulo: "Julho 2026", fechado: true, valores: { receitaBruta: 1200, receitaLiquida: null, lc: 250, mc: 21, ads: null, tacos: null, tacox: null, resultadoFinal: 200 } },
  ],
  variacaoPeriodo: { de: "2026-06", ate: "2026-07", valores: { receitaBruta: { absoluta: 200, percentual: 20 } } },
  produtos: { de: "2026-06", ate: "2026-07", subiram: [], cairam: [] },
  notas: ["Observação"],
  textos: { resumo: "ok", melhorou: [], piorou: [], causas: [], acoes: [] },
};

describe("entregaConteudo · comparativo na entrega", () => {
  it("conteudoVazio traz comparativo null", () => {
    expect(conteudoVazio().comparativo).toBeNull();
  });

  it("entrega que nunca teve comparativo: conteudoParaPayload NÃO cria a chave", () => {
    const vazio = conteudoVazio();
    const p = conteudoParaPayload(vazio);
    expect(p).not.toHaveProperty("comparativo");
    const p2 = conteudoParaPayload({ ...vazio, destaques: ["A"] });
    expect(p2).not.toHaveProperty("comparativo");
  });

  it("removida pela equipe: conteudoParaPayload manda comparativo:null", () => {
    const p = conteudoParaPayload({ ...conteudoVazio(), comparativo: null }, { comparativoRemovido: true });
    expect(p).toHaveProperty("comparativo", null);
  });

  it("com comparativo: preserva a seção no payload; sem a flag e null não cria chave", () => {
    const p = conteudoParaPayload({ ...conteudoVazio(), comparativo: COMPARATIVO });
    expect(p.comparativo.meses).toHaveLength(2);
    expect(p.comparativo.textos.resumo).toBe("ok");
  });

  it("conteudoDoPayload lê comparativo ou devolve null", () => {
    expect(conteudoDoPayload({ destaques: ["A"] }).comparativo).toBeNull();
    const c = conteudoDoPayload({ comparativo: COMPARATIVO });
    expect(c.comparativo.ate).toBe("2026-07");
  });

  it("mesmoConteudo diferencia comparativo presente de removido", () => {
    const a = { ...conteudoVazio(), comparativo: COMPARATIVO };
    const b = { ...conteudoVazio(), comparativo: null };
    expect(mesmoConteudo(a, { ...conteudoVazio(), comparativo: structuredClone(COMPARATIVO) })).toBe(true);
    expect(mesmoConteudo(a, b)).toBe(false);
    expect(mesmoConteudo(conteudoVazio(), { ...conteudoVazio() })).toBe(true);
  });
});

describe("acrescentarRascunho", () => {
  it("preserva os itens atuais intactos na ordem e acrescenta os novos no fim", () => {
    const atual = {
      destaques: ["Atual 1", "Atual 2"],
      atencoes: ["Atenção atual"],
      prioridades: { alta: [{ titulo: "A1", desc: "d", data: "15/01" }], media: [], baixa: [] },
      comparativo: COMPARATIVO,
    };
    const rascunho = {
      destaques: ["Novo 1", "  atual 1  ", "NOVO 2"],
      atencoes: ["Nova atenção", "atenção ATUAL"],
      prioridades: {
        alta: [{ titulo: "a1", desc: "outra", data: "" }, { titulo: "Nova A", desc: "x", data: "" }],
        media: [{ titulo: "M1", desc: "", data: "" }],
        baixa: [],
      },
    };
    const novo = acrescentarRascunho(atual, rascunho);
    expect(novo.destaques).toEqual(["Atual 1", "Atual 2", "Novo 1", "NOVO 2"]);
    expect(novo.atencoes).toEqual(["Atenção atual", "Nova atenção"]);
    expect(novo.prioridades.alta).toEqual([
      { titulo: "A1", desc: "d", data: "15/01" },
      { titulo: "Nova A", desc: "x", data: "" },
    ]);
    expect(novo.prioridades.media).toEqual([{ titulo: "M1", desc: "", data: "" }]);
    expect(novo.comparativo).toEqual(COMPARATIVO);
    expect(atual.destaques).toEqual(["Atual 1", "Atual 2"]);
  });

  it("linhas vazias atuais somem; duplicado do mesmo rascunho não entra", () => {
    const novo = acrescentarRascunho(
      { destaques: ["  ", "A", ""], atencoes: [], prioridades: { alta: [{ titulo: "", desc: "", data: "" }], media: [], baixa: [] } },
      { destaques: [" a ", "A", "B", " b "], atencoes: ["x", "X"], prioridades: { alta: [], media: [], baixa: [] } }
    );
    expect(novo.destaques).toEqual(["A", "B"]);
    expect(novo.atencoes).toEqual(["x"]);
    expect(novo.prioridades.alta).toEqual([]);
  });

  it("aceita o rascunho inteiro ({ conteudo, comparativo }) sem apagar o comparativo atual", () => {
    const novo = acrescentarRascunho(
      { ...conteudoVazio(), comparativo: COMPARATIVO },
      { id: 1, entregaId: 9, chave: "k", conteudo: { destaques: ["Novo"], atencoes: [], prioridades: { alta: [], media: [], baixa: [] } }, comparativo: null }
    );
    expect(novo.destaques).toEqual(["Novo"]);
    expect(novo.comparativo).toEqual(COMPARATIVO);
  });

  it("é idempotente (aplicar duas vezes não duplica)", () => {
    const uma = acrescentarRascunho(conteudoVazio(), { destaques: ["A"], atencoes: ["B"], prioridades: { alta: [{ titulo: "T", desc: "D", data: "" }], media: [], baixa: [] } });
    const duas = acrescentarRascunho(uma, { destaques: ["A"], atencoes: ["B"], prioridades: { alta: [{ titulo: "T", desc: "D", data: "" }], media: [], baixa: [] } });
    expect(duas).toEqual(uma);
  });
});
