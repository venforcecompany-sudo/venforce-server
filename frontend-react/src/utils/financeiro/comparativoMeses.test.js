import { describe, it, expect } from "vitest";
import {
  formatarValorIndicador,
  formatarVariacao,
  tomDaVariacao,
  textoParaAnalise,
  normalizarAnalise,
  analiseTemConteudo,
  textoDaAnalise,
  mapearAnaliseParaEntrega,
  montarComparativoEntrega,
  dadosDoRetrato,
} from "./comparativoMeses.js";

const IND = {
  bruta: { id: "receitaBruta", rotulo: "Receita bruta", tipo: "moeda", melhor: "maior" },
  tacos: { id: "tacos", rotulo: "TACoS", tipo: "percentual", melhor: "menor" },
  ads: { id: "ads", rotulo: "ADS", tipo: "moeda", melhor: null },
};

describe("comparativoMeses · valores e variações", () => {
  it("valor null vira '—' (nunca zero); percentual em pontos vira %", () => {
    expect(formatarValorIndicador(IND.bruta, null)).toBe("—");
    expect(formatarValorIndicador(IND.bruta, 0)).toBe("R$ 0,00");
    expect(formatarValorIndicador(IND.tacos, 12.34)).toBe("12,3%");
  });

  it("tom por `melhor`: TACoS subindo é ruim, ADS é neutro", () => {
    expect(tomDaVariacao("menor", 1.2)).toBe("ruim");
    expect(tomDaVariacao("menor", -1.2)).toBe("bom");
    expect(tomDaVariacao("maior", 10)).toBe("bom");
    expect(tomDaVariacao(null, 10)).toBe("neutro");
    expect(tomDaVariacao("maior", 0)).toBe("neutro");
    expect(tomDaVariacao("maior", null)).toBe("neutro");
  });

  it("variação traz seta e texto com sinal, nunca só cor", () => {
    const v = formatarVariacao(IND.tacos, { absoluta: 1.5, percentual: null });
    expect(v).toMatchObject({ seta: "▲", tom: "ruim" });
    expect(v.texto).toContain("+1,5 p.p.");

    const ads = formatarVariacao(IND.ads, { absoluta: 100, percentual: 10 });
    expect(ads.tom).toBe("neutro");
    expect(ads.texto).toContain("+R$ 100,00");
    expect(ads.texto).toContain("+10,0%");

    const zero = formatarVariacao(IND.bruta, { absoluta: 0, percentual: 0 });
    expect(zero).toMatchObject({ seta: "→", texto: "sem variação", tom: "neutro" });

    expect(formatarVariacao(IND.bruta, null)).toBeNull();
    expect(formatarVariacao(IND.bruta, { absoluta: null, percentual: null })).toBeNull();
  });

  it("texto para análise acrescenta o foco com a quebra exata", () => {
    expect(textoParaAnalise("DADOS", "")).toBe("DADOS");
    expect(textoParaAnalise("DADOS", "  olhar julho ")).toBe("DADOS\n\nFoco pedido: olhar julho");
  });
});

describe("comparativoMeses · análise", () => {
  const analise = {
    resumo: "Resumo editado",
    melhorou: ["Receita subiu", ""],
    piorou: ["TACoS subiu"],
    causas: ["Mais Ads"],
    acoes: [
      { titulo: "Ajustar Ads", desc: "Baixar lance", prioridade: "alta" },
      { titulo: "", desc: "sem título", prioridade: "media" },
    ],
  };

  it("normaliza e detecta conteúdo", () => {
    expect(normalizarAnalise(null)).toEqual({ resumo: "", melhorou: [], piorou: [], causas: [], acoes: [] });
    expect(analiseTemConteudo(analise)).toBe(true);
    expect(analiseTemConteudo(normalizarAnalise(null))).toBe(false);
    expect(analiseTemConteudo({ resumo: "  " })).toBe(false);
  });

  it("textoDaAnalise leva o resumo e os itens editados", () => {
    const t = textoDaAnalise(analise);
    expect(t).toContain("Resumo editado");
    expect(t).toContain("- Receita subiu");
    expect(t).toContain("- TACoS subiu");
    expect(t).toContain("[Alta] Ajustar Ads");
  });

  it("mapa para a entrega: melhorou→destaques, piorou→atencoes, acoes→prioridades", () => {
    const r = mapearAnaliseParaEntrega(analise);
    expect(r).toEqual({
      destaques: ["Receita subiu"],
      atencoes: ["TACoS subiu"],
      prioridades: {
        alta: [{ titulo: "Ajustar Ads", desc: "Baixar lance", data: "" }],
        media: [],
        baixa: [],
      },
    });
  });

  it("monta o retrato da entrega só com a lista branca, textos editados e incluidoEm", () => {
    const retrato = {
      versao: 1,
      marketplace: "meli",
      de: "2026-06",
      ate: "2026-11",
      meses: [
        {
          periodo: "2026-06",
          rotulo: "Junho 2026",
          fechado: true,
          valores: { receitaBruta: 1000, lc: 200, cobertura: 99 },
          avisoTecnico: "não pode vazar",
        },
        { periodo: "2026-07", rotulo: "Julho 2026", fechado: false, valores: { receitaBruta: 999 } },
      ],
      variacaoPeriodo: { de: "2026-06", ate: "2026-11", valores: { receitaBruta: { absoluta: 250.5, percentual: 25.05 } } },
      produtos: { de: "2026-06", ate: "2026-11", subiram: [{ titulo: "Produto", delta: 40, situacao: "ambos" }], cairam: [] },
      notas: ["Alguns meses não têm fechamento e aparecem sem valores."],
      foco: "foco secreto",
      avisos: [{ codigo: "X", mensagem: "aviso técnico" }],
      chave: "MLB1",
    };
    const obj = montarComparativoEntrega({ retrato, textos: analise, agora: new Date("2026-12-23T12:00:00.000Z") });
    expect(obj.incluidoEm).toBe("2026-12-23T12:00:00.000Z");
    expect(obj.textos).toEqual({
      resumo: "Resumo editado",
      melhorou: ["Receita subiu", ""],
      piorou: ["TACoS subiu"],
      causas: ["Mais Ads"],
      acoes: [
        { titulo: "Ajustar Ads", desc: "Baixar lance", prioridade: "alta" },
        { titulo: "", desc: "sem título", prioridade: "media" },
      ],
    });
    expect(obj.meses[0].valores).not.toHaveProperty("cobertura");
    expect(obj.meses[1].valores.receitaBruta).toBeNull();
    expect(obj).not.toHaveProperty("foco");
    expect(obj).not.toHaveProperty("avisos");
    expect(obj).not.toHaveProperty("chave");
    expect(JSON.stringify(obj)).not.toContain("aviso técnico");
    expect(JSON.stringify(obj)).not.toContain("foco secreto");
    expect(obj.notas).toEqual(["Alguns meses não têm fechamento e aparecem sem valores."]);
  });

  it("dadosDoRetrato monta a tabela com os indicadores fixos", () => {
    const d = dadosDoRetrato({
      meses: [
        { periodo: "2026-06", rotulo: "Junho 2026", fechado: true, valores: { receitaBruta: 1000 } },
        { periodo: "2026-07", rotulo: "Julho 2026", fechado: false, valores: {} },
      ],
      variacaoPeriodo: { de: "2026-06", ate: "2026-07", valores: { receitaBruta: { absoluta: 10, percentual: 1 } } },
    });
    expect(d.indicadores.map((i) => i.id)).toEqual([
      "receitaBruta",
      "receitaLiquida",
      "lc",
      "mc",
      "ads",
      "tacos",
      "tacox",
      "resultadoFinal",
    ]);
    expect(d.meses[1].situacao).toBe("sem_fechamento");
    expect(d.periodoCompleto.de).toBe("2026-06");
  });
});
