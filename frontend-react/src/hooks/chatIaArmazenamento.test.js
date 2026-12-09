// frontend-react/src/hooks/chatIaArmazenamento.test.js

import { beforeEach, describe, expect, it } from "vitest";
import {
  CHAVE_CHAT_IA,
  MAX_CONVERSAS,
  MAX_MENSAGENS_POR_CONVERSA,
  MAX_SERIALIZADO,
  chaveDoEscopo,
  gravarArmazenamento,
  lerArmazenamento,
  limparArmazenamento,
} from "./chatIaArmazenamento.js";

function mensagem(id, papel, conteudo, extra = {}) {
  return {
    id,
    papel,
    conteudo,
    estado: papel === "assistant" ? "pronta" : "pronta",
    ferramentas: [],
    erro: null,
    criadoEm: 1000,
    ...extra,
  };
}

function conversa(id, escopo, totalMensagens, atualizadoEm = 1000) {
  const mensagens = [];
  for (let i = 0; i < totalMensagens; i += 1) {
    mensagens.push(mensagem(`${id}-m${i}`, i % 2 === 0 ? "user" : "assistant", `texto ${i}`));
  }
  return { id, escopo, criadoEm: 1000, atualizadoEm, rascunho: "", mensagens };
}

const IDENTIDADE = "usuario-42";
const ESCOPO = chaveDoEscopo({ clienteId: 7, clienteContaId: 9 });

beforeEach(() => {
  sessionStorage.clear();
});

describe("chaveDoEscopo", () => {
  it("distingue sem contexto, somente cliente e cliente+conta", () => {
    const semContexto = chaveDoEscopo(undefined);
    const soCliente = chaveDoEscopo({ clienteId: 7 });
    const clienteConta = chaveDoEscopo({ clienteId: 7, clienteContaId: 9 });
    const outroCliente = chaveDoEscopo({ clienteId: 8 });

    expect(new Set([semContexto, soCliente, clienteConta, outroCliente]).size).toBe(4);
    expect(semContexto).toBe("sem-contexto");
    expect(soCliente).not.toContain("/");
    // O separador do formato não pode colidir com ids arbitrários.
    expect(chaveDoEscopo({ clienteId: "a|b" })).not.toBe(chaveDoEscopo({ clienteId: "a", clienteContaId: "b" }));
  });
});

describe("lerArmazenamento / gravarArmazenamento", () => {
  it("grava envelope versionado só com campos renderizados e sanitiza extras", () => {
    const bruta = conversa("c1", ESCOPO, 2, 5000);
    bruta.rascunho = "rascunho";
    bruta.payloadBruto = { segredo: "nao-persistir" };
    bruta.mensagens[0] = {
      ...bruta.mensagens[0],
      token: "segredo-token",
      meta: { requestId: "privado" },
      uso: { entrada: 1 },
      ferramentas: [
        {
          id: "t1",
          nome: "carteira_resumo",
          estado: "ok",
          erro: "detalhe cru do backend",
          resultado: { faturamento: 1 },
        },
      ],
    };

    const ok = gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: [bruta],
      ativos: { [ESCOPO]: "c1" },
      rascunhos: { [ESCOPO]: "digitando" },
    });
    expect(ok).toBe(true);

    const bruto = sessionStorage.getItem(CHAVE_CHAT_IA);
    expect(bruto).not.toContain("segredo");
    expect(bruto).not.toContain("privado");
    expect(bruto).not.toContain("detalhe cru");

    const lido = lerArmazenamento({ identidade: IDENTIDADE });
    expect(lido.conversas).toHaveLength(1);
    expect(lido.conversas[0]).not.toHaveProperty("payloadBruto");
    expect(lido.ativos).toEqual({ [ESCOPO]: "c1" });
    expect(lido.rascunhos).toEqual({ [ESCOPO]: "digitando" });
    expect(lido.conversas[0].mensagens[0]).not.toHaveProperty("token");
    expect(lido.conversas[0].mensagens[0]).not.toHaveProperty("meta");
    expect(lido.conversas[0].mensagens[0]).not.toHaveProperty("uso");
    expect(lido.conversas[0].mensagens[0].ferramentas).toEqual([
      { id: "t1", nome: "carteira_resumo", estado: "ok" },
    ]);
  });

  it("não hidrata histórico de outra identidade nem apaga o que é da outra", () => {
    gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: [conversa("c1", ESCOPO, 2)],
      ativos: { [ESCOPO]: "c1" },
      rascunhos: {},
    });
    expect(sessionStorage.getItem(CHAVE_CHAT_IA)).not.toBeNull();

    const deOutro = lerArmazenamento({ identidade: "outra-sessao" });
    expect(deOutro).toEqual({ conversas: [], ativos: {}, rascunhos: {} });
    expect(sessionStorage.getItem(CHAVE_CHAT_IA)).not.toBeNull();

    const daMesma = lerArmazenamento({ identidade: IDENTIDADE });
    expect(daMesma.conversas).toHaveLength(1);
  });

  it("sem identidade não grava e não lê memória alheia", () => {
    gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: [conversa("c1", ESCOPO, 2)],
      ativos: { [ESCOPO]: "c1" },
      rascunhos: {},
    });

    expect(gravarArmazenamento({ identidade: null, conversas: [], ativos: {}, rascunhos: {} })).toBe(false);
    expect(lerArmazenamento({ identidade: null })).toEqual({ conversas: [], ativos: {}, rascunhos: {} });
  });

  it("persiste o título fixo e o preserva quando o histórico encolhe", () => {
    const original = conversa("cTitulo", ESCOPO, 60, 1);
    original.titulo = "Pergunta que deu origem à conversa";
    original.mensagens[0] = {
      ...original.mensagens[0],
      conteudo: "Pergunta que deu origem à conversa",
    };

    gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: [original],
      ativos: { [ESCOPO]: "cTitulo" },
      rascunhos: {},
    });

    const lida = lerArmazenamento({ identidade: IDENTIDADE }).conversas[0];
    expect(lida.titulo).toBe("Pergunta que deu origem à conversa");
    expect(lida.mensagens).toHaveLength(MAX_MENSAGENS_POR_CONVERSA);
    expect(lida.mensagens[0].id).toBe("cTitulo-m10");
  });

  it("deriva título de envelope antigo sem o campo titulo", () => {
    const antiga = conversa("cVelha", ESCOPO, 2, 1);
    antiga.mensagens[0] = { ...antiga.mensagens[0], conteudo: "Pergunta antiga" };
    sessionStorage.setItem(
      CHAVE_CHAT_IA,
      JSON.stringify({
        versao: 1,
        identidade: IDENTIDADE,
        conversas: [antiga],
        ativos: {},
        rascunhos: {},
      })
    );

    const lida = lerArmazenamento({ identidade: IDENTIDADE }).conversas[0];
    expect(lida.titulo).toBe("Pergunta antiga");
  });

  it("omite ferramentas ainda pendentes ao hidratar turno interrompido", () => {
    const pendente = conversa("cTools", ESCOPO, 2, 1);
    pendente.mensagens[1] = {
      ...pendente.mensagens[1],
      estado: "streaming",
      ferramentas: [
        { id: "ok", nome: "carteira_resumo", estado: "ok" },
        { id: "pendente", nome: "vendas_resumo", estado: "rodando" },
        { id: "erro", nome: "ads_resumo", estado: "erro" },
      ],
    };

    gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: [pendente],
      ativos: { [ESCOPO]: "cTools" },
      rascunhos: {},
    });

    const lida = lerArmazenamento({ identidade: IDENTIDADE }).conversas[0];
    expect(lida.mensagens[1].estado).toBe("interrompida");
    expect(lida.mensagens[1].ferramentas).toEqual([
      { id: "ok", nome: "carteira_resumo", estado: "ok" },
      { id: "erro", nome: "ads_resumo", estado: "erro" },
    ]);
  });

  it("recupera stream pendente como interrompida, sem estado 'streaming' vivo", () => {
    const pendente = conversa("c1", ESCOPO, 2);
    pendente.mensagens[1] = { ...pendente.mensagens[1], estado: "streaming", conteudo: "parcial" };

    gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: [pendente],
      ativos: { [ESCOPO]: "c1" },
      rascunhos: {},
    });

    const lido = lerArmazenamento({ identidade: IDENTIDADE });
    expect(lido.conversas[0].mensagens[1].estado).toBe("interrompida");
    expect(lido.conversas[0].mensagens[1].conteudo).toBe("parcial");
  });

  it("protege a conversa ativa mais antiga, com rascunho, no teto de 10 e no reload", () => {
    const conversas = [];
    for (let i = 0; i < MAX_CONVERSAS + 2; i += 1) {
      conversas.push(conversa(`c${i}`, ESCOPO, 2, 1000 + i));
    }
    conversas.push({ ...conversa("cAtiva", ESCOPO, 4, 1), rascunho: "draft ativo" });

    expect(
      gravarArmazenamento({
        identidade: IDENTIDADE,
        conversas,
        ativos: { [ESCOPO]: "cAtiva" },
        rascunhos: {},
      })
    ).toBe(true);

    const lido = lerArmazenamento({ identidade: IDENTIDADE });
    expect(lido.conversas).toHaveLength(MAX_CONVERSAS);
    const ativa = lido.conversas.find((c) => c.id === "cAtiva");
    expect(ativa).toMatchObject({ id: "cAtiva", rascunho: "draft ativo" });
    expect(ativa.mensagens).toHaveLength(4);
    expect(lido.ativos).toEqual({ [ESCOPO]: "cAtiva" });
  });

  it("reduz mensagens em pares e preserva a última pergunta da conversa ativa", () => {
    const mensagens = [];
    for (let i = 0; i < MAX_MENSAGENS_POR_CONVERSA - 2; i += 1) {
      mensagens.push(
        mensagem(`m${i}`, i % 2 === 0 ? "user" : "assistant", "x".repeat(8000))
      );
    }
    mensagens.push(mensagem("mFinal", "user", "ULTIMA PERGUNTA A PRESERVAR"));
    const ativa = {
      ...conversa("cAtiva", ESCOPO, 0, 1),
      rascunho: "draft ativo",
      mensagens,
    };

    expect(
      gravarArmazenamento({
        identidade: IDENTIDADE,
        conversas: [ativa],
        ativos: { [ESCOPO]: "cAtiva" },
        rascunhos: {},
      })
    ).toBe(true);

    const bruto = sessionStorage.getItem(CHAVE_CHAT_IA);
    expect(bruto.length).toBeLessThanOrEqual(MAX_SERIALIZADO);
    const lida = lerArmazenamento({ identidade: IDENTIDADE }).conversas[0];
    expect(lida.id).toBe("cAtiva");
    expect(lida.mensagens[0].papel).toBe("user");
    expect(lida.mensagens.at(-1)).toMatchObject({
      id: "mFinal",
      papel: "user",
      conteudo: "ULTIMA PERGUNTA A PRESERVAR",
    });
    for (let i = 1; i < lida.mensagens.length; i += 1) {
      expect(lida.mensagens[i].papel).not.toBe(lida.mensagens[i - 1].papel);
    }
  });

  it("aplica tetos de conversas e de mensagens por conversa", () => {
    const muitas = [];
    for (let i = 0; i < MAX_CONVERSAS + 5; i += 1) {
      muitas.push(conversa(`c${i}`, ESCOPO, 2, 1000 + i));
    }
    muitas[0] = conversa("c0", ESCOPO, MAX_MENSAGENS_POR_CONVERSA + 10, 9999);

    gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: muitas,
      ativos: { [ESCOPO]: "c14" },
      rascunhos: {},
    });

    const lido = lerArmazenamento({ identidade: IDENTIDADE });
    expect(lido.conversas).toHaveLength(MAX_CONVERSAS);
    const c0 = lido.conversas.find((c) => c.id === "c0");
    expect(c0).toBeTruthy();
    expect(c0.mensagens).toHaveLength(MAX_MENSAGENS_POR_CONVERSA);
    expect(c0.mensagens[0].id).toBe("c0-m10");
    expect(lido.ativos).toEqual({ [ESCOPO]: "c14" });
  });

  it("mantém o envelope abaixo do teto serializado", () => {
    const gigante = conversa("c1", ESCOPO, MAX_MENSAGENS_POR_CONVERSA, 9000);
    gigante.mensagens = gigante.mensagens.map((m) => ({ ...m, conteudo: "x".repeat(8000) }));

    expect(
      gravarArmazenamento({
        identidade: IDENTIDADE,
        conversas: [gigante],
        ativos: { [ESCOPO]: "c1" },
        rascunhos: {},
      })
    ).toBe(true);

    const bruto = sessionStorage.getItem(CHAVE_CHAT_IA);
    expect(bruto.length).toBeLessThanOrEqual(MAX_SERIALIZADO);
    const lido = lerArmazenamento({ identidade: IDENTIDADE });
    expect(lido.conversas[0].mensagens.length).toBeGreaterThan(0);
    expect(lido.conversas[0].mensagens.at(-1).conteudo).toContain("x");
  });

  it("trata envelope corrompido, storage bloqueado e quota sem crash", () => {
    sessionStorage.setItem(CHAVE_CHAT_IA, "{nao-e-json");
    expect(lerArmazenamento({ identidade: IDENTIDADE })).toEqual({ conversas: [], ativos: {}, rascunhos: {} });

    const bloqueado = {
      getItem() {
        throw new Error("bloqueado");
      },
      setItem() {
        throw new Error("bloqueado");
      },
      removeItem() {
        throw new Error("bloqueado");
      },
    };
    expect(lerArmazenamento({ identidade: IDENTIDADE, storage: bloqueado })).toEqual({
      conversas: [],
      ativos: {},
      rascunhos: {},
    });
    expect(
      gravarArmazenamento({
        identidade: IDENTIDADE,
        conversas: [conversa("c1", ESCOPO, 2)],
        ativos: {},
        rascunhos: {},
        storage: bloqueado,
      })
    ).toBe(false);
    expect(() => limparArmazenamento(bloqueado)).not.toThrow();

    const semQuota = {
      getItem: () => null,
      setItem() {
        throw new DOMException("cheio", "QuotaExceededError");
      },
      removeItem() {},
    };
    expect(
      gravarArmazenamento({
        identidade: IDENTIDADE,
        conversas: [conversa("c1", ESCOPO, 2)],
        ativos: {},
        rascunhos: {},
        storage: semQuota,
      })
    ).toBe(false);
  });

  it("ignora escopo inválido e ativo que não pertence ao escopo", () => {
    gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: [{ ...conversa("c1", ESCOPO, 2), escopo: "escopo-invalido" }, conversa("c2", ESCOPO, 2)],
      ativos: { [ESCOPO]: "c1", invalido: "c2" },
      rascunhos: { [ESCOPO]: "ok", invalido: "nao" },
    });

    const lido = lerArmazenamento({ identidade: IDENTIDADE });
    expect(lido.conversas.map((c) => c.id)).toEqual(["c2"]);
    expect(lido.ativos).toEqual({});
    expect(lido.rascunhos).toEqual({ [ESCOPO]: "ok" });
  });

  it("limpa a chave única do chat", () => {
    gravarArmazenamento({
      identidade: IDENTIDADE,
      conversas: [conversa("c1", ESCOPO, 2)],
      ativos: {},
      rascunhos: {},
    });
    limparArmazenamento();
    expect(sessionStorage.getItem(CHAVE_CHAT_IA)).toBeNull();
  });
});
