import { describe, it, expect } from "vitest";
import { classificarPendenciasShopee, resumoPendenciasShopee } from "./pendenciasShopeeApi.js";

const p = (codigo, severidade = "atencao") => ({ codigo, severidade, mensagem: codigo });

describe("pendências do fechamento Shopee via API por grupo", () => {
  it("separa custo, extração, despesas e financeiras (devolução não é pendência de custo)", () => {
    const { grupos, total, bloqueantes } = classificarPendenciasShopee([
      p("DEVOLUCAO_PARCIAL"), p("DEVOLUCAO_COM_ESCROW"), p("DESPESAS_NAO_INFORMADAS"), p("ADS_NAO_INFORMADO"),
      p("COBERTURA_NAO_REPRESENTATIVA", "bloqueante"), p("EXTRACAO_INCOMPLETA", "bloqueante"),
    ]);
    expect(grupos.financeira).toHaveLength(2);
    expect(grupos.despesas).toHaveLength(2);
    expect(grupos.custo).toHaveLength(1);
    expect(grupos.extracao).toHaveLength(1);
    expect([total, bloqueantes]).toEqual([6, 2]);
  });
  it("código desconhecido cai em financeiras (nunca some)", () => {
    expect(classificarPendenciasShopee([p("NOVO_CODIGO")]).grupos.financeira).toHaveLength(1);
  });
  it("resumo mostra só os grupos com pendência", () => {
    expect(resumoPendenciasShopee([p("DEVOLUCAO_PARCIAL"), p("ADS_NAO_INFORMADO")])).toBe("Despesas complementares 1 · Financeiras 1");
    expect(resumoPendenciasShopee([])).toBe("Nenhuma pendência");
  });
});
