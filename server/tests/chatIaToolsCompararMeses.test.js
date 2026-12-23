// server/tests/chatIaToolsCompararMeses.test.js
//
// Tool `comparar_meses` do Chat de IA (OC-ia), pela via REAL do registro +
// executor (autorização de cliente/conta mockada no pool; sem Postgres, sem
// rede e com provedor nunca chamado):
//   - schema: meses 3/6/12 e ate AAAA-MM (inválido → ARGUMENTOS_INVALIDOS);
//   - passa cliente.slug/conta.id para obterComparativo e deps.db adiante;
//   - sem `ate` chama ultimaCompetenciaFechada; sem fechamento → disponivel:false;
//   - saída compacta com null preservado, sem ids internos;
//   - 12 meses cheios + títulos longos + todos os avisos < 8000 bytes (sem corte);
//   - prompt do chat orienta o comparar_meses sem mexer nas regras existentes.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const { criarRegistro } = require("../services/chatIa/tools");
const { bytesJson } = require("../services/chatIa/saida");
const { montarPromptSistema } = require("../services/chatIa/promptSistema");
const compararMesesMod = require("../services/chatIa/tools/compararMeses");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

// ── Mundo mockado para autorização do executor ───────────────────────────────
const CLIENTES = {
  1: { id: 1, slug: "loja-teste", nome: "Loja Teste", ativo: true },
  2: { id: 2, slug: "outro-cli", nome: "Outro Cliente", ativo: true },
};
const CONTAS = {
  48: { id: 48, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Principal", external_account_id: "555", is_primary: true },
  99: { id: 99, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Outra", external_account_id: "666", is_primary: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200 };
const MEMBROS = { 10: [100] };
const acessa = (u, c) => (MEMBROS[u] || []).includes(CLIENTE_SQUAD[c]);
const sqlLog = [];

function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  sqlLog.push(q);
  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) {
    const c = Object.values(CLIENTES).find((x) => x.slug === params[0]);
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:RESOLVE_CLIENTE_ID")) {
    const c = CLIENTES[Number(params[0])];
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_ADMIN")) return { rows: CLIENTES[Number(params[0])] ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_SELLER")) return { rows: [] };
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) {
    return { rows: acessa(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  }
  if (q.includes("chatIa:CONTAS_MELI_DO_CLIENTE")) {
    const cid = Number(params[0]);
    return { rows: Object.values(CONTAS).filter((c) => c.cliente_id === cid && c.marketplace === "meli") };
  }
  if (q.includes("chatIa:CONTA_POR_ID")) {
    const c = CONTAS[Number(params[0])];
    return { rows: c ? [c] : [] };
  }
  return { rows: [] };
}

const dbFake = { query: async (sql, params) => mock(sql, params) };
const gestor = { id: 10, role: "membro" };
const registro = criarRegistro([compararMesesMod]);

function listaVazia() {
  return Array(9).fill(null);
}

function variacoesVazias() {
  return Array(9).fill(null);
}

const IDS = ["receitaBruta", "receitaLiquida", "lc", "mc", "ads", "tacos", "tacox", "resultadoFinal", "cobertura"];

function valoresCompletos() {
  return {
    receitaBruta: 1250.5, receitaLiquida: 1100.25, lc: 240.75, mc: 19.25, ads: 60,
    tacos: 4.8, tacox: 5.2, resultadoFinal: 180.25, cobertura: 98.5,
  };
}

function compBase(over = {}) {
  return {
    contexto: {
      clienteId: 777, clienteSlug: "loja-teste", clienteNome: "Loja Teste",
      clienteContaId: 555, contaNome: "Principal", marketplace: "meli",
      periodo: "2026-10", meses: 3, de: "2026-08", ate: "2026-10",
    },
    indicadores: IDS.map((id) => ({ id, tipo: id === "mc" || id === "tacos" || id === "tacox" || id === "cobertura" ? "percentual" : "moeda" })),
    meses: [
      {
        periodo: "2026-08", rotulo: "Agosto 2026", situacao: "sem_fechamento", entrega: null,
        versoes: 0, legadosSemConta: 0, fonteVendas: null, metodologia: null,
        valores: { receitaBruta: null, receitaLiquida: null, lc: null, mc: null, ads: null, tacos: null, tacox: null, resultadoFinal: null, cobertura: null },
        variacoes: { receitaBruta: null, receitaLiquida: null, lc: null, mc: null, ads: null, tacos: null, tacox: null, resultadoFinal: null, cobertura: null },
      },
      {
        periodo: "2026-09", rotulo: "Setembro 2026", situacao: "fechado",
        entrega: { id: 99001, publicado: true, status: "publicado", geradoEm: "2026-10-03T12:00:00.000Z" },
        versoes: 1, legadosSemConta: 0, fonteVendas: "planilha", metodologia: "real_meli",
        valores: {
          receitaBruta: 1000, receitaLiquida: null, lc: 200, mc: 20, ads: 50,
          tacos: 5, tacox: 5.5, resultadoFinal: 150, cobertura: 98.5,
        },
        variacoes: { receitaBruta: null, receitaLiquida: null, lc: null, mc: null, ads: null, tacos: null, tacox: null, resultadoFinal: null, cobertura: null },
      },
      {
        periodo: "2026-10", rotulo: "Outubro 2026", situacao: "fechado",
        entrega: { id: 88001, publicado: false, status: "rascunho", geradoEm: "2026-11-02T12:00:00.000Z" },
        versoes: 2, legadosSemConta: 0, fonteVendas: "planilha", metodologia: "real_meli",
        valores: valoresCompletos(),
        variacoes: {
          receitaBruta: { absoluta: 250.5, percentual: 25.05 },
          receitaLiquida: null, lc: { absoluta: 40.75, percentual: 20.38 },
          mc: { absoluta: 0.75, percentual: null }, ads: { absoluta: 10, percentual: 20 },
          tacos: { absoluta: -0.2, percentual: null }, tacox: { absoluta: -0.3, percentual: null },
          resultadoFinal: { absoluta: 30.25, percentual: 20.17 }, cobertura: { absoluta: 0, percentual: null },
        },
      },
    ],
    mesesFechados: 2,
    periodoCompleto: {
      de: "2026-09", ate: "2026-10",
      variacoes: {
        receitaBruta: { absoluta: 250.5, percentual: 25.05 },
        receitaLiquida: null, lc: { absoluta: 40.75, percentual: 20.38 },
        mc: { absoluta: 0.75, percentual: null }, ads: { absoluta: 10, percentual: 20 },
        tacos: { absoluta: -0.2, percentual: null }, tacox: { absoluta: -0.3, percentual: null },
        resultadoFinal: { absoluta: 30.25, percentual: 20.17 }, cobertura: { absoluta: 0, percentual: null },
      },
    },
    produtos: {
      disponivel: true, motivo: null, de: "2026-09", ate: "2026-10",
      subiram: [{ chave: "MLBSEGREDO123", titulo: "Produto A", lcDe: 10, lcAte: 50, delta: 40, situacao: "ambos", parcial: false }],
      cairam: [{ chave: "SKU-MLG-999", titulo: "Produto B", lcDe: 30, lcAte: 10, delta: -20, situacao: "ambos", parcial: true }],
      semLcCalculado: 0, mesesFora: [],
    },
    avisos: [{ codigo: "COBERTURA_DIFERENTE", mensagem: "A cobertura de custo mudou entre os meses.", periodos: ["2026-09", "2026-10"] }],
    geradoEm: "2026-12-23T12:00:00.000Z",
    ...over,
  };
}

function compCheio() {
  const meses = Array.from({ length: 12 }, (_, i) => {
    const mes = `2026-${String(i + 1).padStart(2, "0")}`;
    const valores = {
      receitaBruta: 10100.5 + i * 100, receitaLiquida: 9000.25 + i * 90, lc: 2010.75 + i * 10,
      mc: 20.5, ads: 500 + i * 5, tacos: 5.1, tacox: 5.2,
      resultadoFinal: 1500.25 + i * 8, cobertura: 98.5,
    };
    const variacoes = {};
    for (const id of IDS) {
      variacoes[id] = (id === "mc" || id === "tacos" || id === "tacox" || id === "cobertura")
        ? { absoluta: 0.75, percentual: null }
        : { absoluta: 250.5, percentual: 2.5 };
    }
    if (i === 0) for (const id of IDS) variacoes[id] = null;
    return {
      periodo: mes, rotulo: `Mês ${mes}`, situacao: "fechado",
      entrega: { id: 50000 + i, publicado: true, status: "publicado", geradoEm: "2026-12-01T12:00:00.000Z" },
      versoes: 1, legadosSemConta: 0, fonteVendas: "planilha", metodologia: "real_meli",
      valores, variacoes,
    };
  });
  const tituloLongo = (n) => `Produto ${n} com um título bem longo para testar o corte de tamanho da saída do chat`;
  const prod = (n) => ({
    chave: `MLB${100000 + n}`, titulo: tituloLongo(n), lcDe: 10.5, lcAte: 50.25,
    delta: 39.75, situacao: "ambos", parcial: false,
  });
  return {
    contexto: {
      clienteId: 777, clienteSlug: "loja-teste", clienteNome: "Loja Teste",
      clienteContaId: 555, contaNome: "Principal", marketplace: "meli",
      periodo: "2026-12", meses: 12, de: "2026-01", ate: "2026-12",
    },
    indicadores: [],
    meses,
    mesesFechados: 12,
    periodoCompleto: { de: "2026-01", ate: "2026-12", variacoes: meses[11].variacoes },
    produtos: {
      disponivel: true, motivo: null, de: "2026-01", ate: "2026-12",
      subiram: [1, 2, 3, 4, 5].map(prod), cairam: [6, 7, 8, 9, 10].map(prod),
      semLcCalculado: 0, mesesFora: [],
    },
    avisos: Array.from({ length: 13 }, (_, i) => ({
      codigo: `AVISO_${i}`,
      mensagem: `Mensagem de aviso bem longa número ${i} para testar o tamanho da saída compacta do chat.`,
      periodos: ["2026-01"],
    })),
    geradoEm: "2026-12-23T12:00:00.000Z",
  };
}

function fakeObter(comparativo) {
  const calls = [];
  const fn = async (input, deps) => {
    calls.push({ input, deps });
    return comparativo;
  };
  fn.calls = calls;
  return fn;
}

function fakeUltima(valor) {
  const calls = [];
  const fn = async (input, deps) => {
    calls.push({ input, deps });
    return valor;
  };
  fn.calls = calls;
  return fn;
}

async function executar(args, deps = {}, user = gestor) {
  return registro.executar("comparar_meses", args, { user }, { db: dbFake, ...deps });
}

async function run() {
  // ── Registro e schema ─────────────────────────────────────────────────────
  {
    ok("registro: comparar_meses registrada com escopo conta_obrigatoria",
      registro.nomes().includes("comparar_meses") && registro.obter("comparar_meses").escopo === "conta_obrigatoria");
    const def = registro.obter("comparar_meses");
    ok("schema: exige cliente e declara contaId/contaNome/meses/ate sem extras",
      JSON.stringify(def.schema.required) === JSON.stringify(["cliente"])
      && def.schema.additionalProperties === false
      && ["cliente", "contaId", "contaNome", "meses", "ate"].every((k) => k in def.schema.properties)
      && JSON.stringify(def.schema.properties.meses.enum) === JSON.stringify([3, 6, 12]));

    const obter = fakeObter(compBase());
    const pInvalido = fakeUltima("2026-10");
    const rAte = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal", meses: 6, ate: "2026-13" }, { obterComparativo: obter, ultimaCompetenciaFechada: pInvalido });
    ok("ate inválido (mês 13) → ARGUMENTOS_INVALIDOS sem executar",
      rAte.ok === false && rAte.saida.erro === "ARGUMENTOS_INVALIDOS" && obter.calls.length === 0);
    const rAte2 = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal", mes: "2026-1" }, { obterComparativo: obter });
    ok("ate com formato inválido → ARGUMENTOS_INVALIDOS",
      rAte2.ok === false && rAte2.saida.erro === "ARGUMENTOS_INVALIDOS" && obter.calls.length === 0);
    const rMeses = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal", meses: 5 }, { obterComparativo: obter });
    ok("meses fora de 3/6/12 → ARGUMENTOS_INVALIDOS",
      rMeses.ok === false && rMeses.saida.erro === "ARGUMENTOS_INVALIDOS" && obter.calls.length === 0);
    const extra = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal", clienteId: 1 }, { obterComparativo: obter });
    ok("arg adversarial clienteId → ARGUMENTOS_INVALIDOS", extra.ok === false && extra.saida.erro === "ARGUMENTOS_INVALIDOS");
  }

  // ── Autorização ANTES da tool ─────────────────────────────────────────────
  {
    const obter = fakeObter(compBase());
    const r = await executar({ cliente: "outro-cli", contaId: 1, contaNome: "Outra", meses: 6 }, { obterComparativo: obter });
    ok("fora da carteira → CLIENTE_FORA_DA_CARTEIRA sem chamar obterComparativo",
      r.ok === false && r.saida.erro === "CLIENTE_FORA_DA_CARTEIRA" && obter.calls.length === 0);
    const r2 = await executar({ cliente: "loja-teste", contaId: 2, contaNome: "Outra", meses: 6 }, { obterComparativo: obter });
    ok("conta de outro cliente/índice inexistente → CONTA_NAO_ENCONTRADA",
      r2.ok === false && r2.saida.erro === "CONTA_NAO_ENCONTRADA" && obter.calls.length === 0);
  }

  // ── Passagem de args e deps ────────────────────────────────────────────────
  {
    const obter = fakeObter(compBase());
    const ultima = fakeUltima("2026-10");
    const r = await executar(
      { cliente: "loja-teste", contaId: 1, contaNome: "Principal", meses: 3, ate: "2026-10" },
      { obterComparativo: obter, ultimaCompetenciaFechada: ultima }
    );
    ok("com ate: não chama ultimaCompetenciaFechada", ultima.calls.length === 0);
    ok("com ate: obterComparativo recebe cliente.slug, conta.id, periodo e meses",
      obter.calls.length === 1
      && obter.calls[0].input.clienteSlugRaw === "loja-teste"
      && obter.calls[0].input.clienteContaIdRaw === 48
      && obter.calls[0].input.periodoRaw === "2026-10"
      && obter.calls[0].input.mesesRaw === 3);
    ok("deps.db é repassado ao obterComparativo", obter.calls[0].deps.db === dbFake);
    ok("saída: ok com as chaves compactas do contrato",
      r.ok === true && JSON.stringify(Object.keys(r.saida)) === JSON.stringify([
        "periodo", "conta", "fonte", "meses", "periodoCompleto", "produtos", "avisos", "observacao",
      ]));

    const obter2 = fakeObter(compBase());
    const ultima2 = fakeUltima("2026-10");
    const r2 = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal" }, { obterComparativo: obter2, ultimaCompetenciaFechada: ultima2 });
    ok("sem ate: chama ultimaCompetenciaFechada com cliente/conta/meli e deps.db",
      ultima2.calls.length === 1
      && JSON.stringify(ultima2.calls[0].input) === JSON.stringify({ clienteId: 1, clienteContaId: 48, marketplace: "meli" })
      && ultima2.calls[0].deps.db === dbFake);
    ok("sem ate: usa a competência devolvida e meses padrão 6",
      obter2.calls[0].input.periodoRaw === "2026-10" && obter2.calls[0].input.mesesRaw === 6);
    ok("sem ate: deps.db repassado ao obterComparativo", obter2.calls[0].deps.db === dbFake);
    ok("execução sem ate → ok", r2.ok === true);
  }

  // ── Sem nenhum fechamento ──────────────────────────────────────────────────
  {
    const sem = compBase({
      meses: [compBase().meses[0]],
      mesesFechados: 0,
      periodoCompleto: null,
    });
    const obter = fakeObter(sem);
    const r = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal", meses: 6, ate: "2026-10" }, { obterComparativo: obter });
    ok("comparativo sem fechamento → { disponivel:false, motivo }",
      r.ok === true && r.saida.disponivel === false && typeof r.saida.motivo === "string" && r.saida.motivo.length > 5);

    const ultima = fakeUltima(null);
    const obter2 = fakeObter(compBase());
    const r2 = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal", meses: 6 }, { obterComparativo: obter2, ultimaCompetenciaFechada: ultima });
    ok("ultimaCompetenciaFechada null → { disponivel:false, motivo } sem chamar obterComparativo",
      r2.ok === true && r2.saida.disponivel === false && typeof r2.saida.motivo === "string" && obter2.calls.length === 0);
  }

  // ── Conteúdo da saída compacta ─────────────────────────────────────────────
  {
    const obter = fakeObter(compBase());
    const r = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal", meses: 3, ate: "2026-10" }, { obterComparativo: obter });
    const s = r.saida;
    ok("saída: periodo de/ate do comparativo", JSON.stringify(s.periodo) === JSON.stringify({ de: "2026-08", ate: "2026-10" }));
    ok("saída: conta é contaParaModelo (indice/nome, sem id)", JSON.stringify(s.conta) === JSON.stringify({ indice: 1, nome: "Principal" }));
    ok("saída: fonte declarada", s.fonte === "fechamentos salvos do Financeiro");
    ok("saída: 3 meses na ordem crescente", s.meses.length === 3
      && s.meses.map((m) => m.mes).join(",") === "2026-08,2026-09,2026-10");
    ok("saída: mês sem fechamento tem fechado:false e 9 nulls (nunca zero)",
      s.meses[0].fechado === false
      && s.meses[0].valores.length === 9 && s.meses[0].valores.every((v) => v === null)
      && s.meses[0].variacoes.length === 9 && s.meses[0].variacoes.every((v) => v === null));
    ok("saída: mês fechado preserva null de indicador (receitaLiquida null, não 0)",
      s.meses[1].fechado === true && s.meses[1].valores.length === 9
      && s.meses[1].valores[0] === 1000 && s.meses[1].valores[1] === null
      && s.meses[1].valores[3] === 20 && s.meses[1].valores[8] === 98.5);
    ok("saída: valores em lista na ordem fixa dos 9 indicadores",
      Array.isArray(s.meses[2].valores)
      && JSON.stringify(s.meses[2].valores) === JSON.stringify([1250.5, 1100.25, 240.75, 19.25, 60, 4.8, 5.2, 180.25, 98.5]));
    ok("saída: variações em pares [absoluta, percentual] com null preservado",
      Array.isArray(s.meses[2].variacoes)
      && JSON.stringify(s.meses[2].variacoes[0]) === JSON.stringify([250.5, 25.05])
      && JSON.stringify(s.meses[2].variacoes[3]) === JSON.stringify([0.75, null])
      && s.meses[2].variacoes[1] === null);
    ok("saída: periodoCompleto com de/ate e variações em lista",
      s.periodoCompleto.de === "2026-09" && s.periodoCompleto.ate === "2026-10"
      && JSON.stringify(s.periodoCompleto.variacoes[0]) === JSON.stringify([250.5, 25.05])
      && JSON.stringify(s.periodoCompleto.variacoes[3]) === JSON.stringify([0.75, null]));
    ok("saída: produtos com de/ate e itens sem chave",
      s.produtos.de === "2026-09" && s.produtos.ate === "2026-10"
      && s.produtos.subiram.length === 1 && s.produtos.cairam.length === 1
      && JSON.stringify(Object.keys(s.produtos.subiram[0])) === JSON.stringify(["titulo", "lcDe", "lcAte", "delta", "situacao", "parcial"])
      && s.produtos.subiram[0].titulo === "Produto A" && s.produtos.subiram[0].delta === 40
      && s.produtos.cairam[0].parcial === true);
    ok("saída: avisos são mensagens curtas (sem códigos)", Array.isArray(s.avisos) && s.avisos.length === 1
      && s.avisos[0] === "A cobertura de custo mudou entre os meses.");
    ok("saída: observação lembra que null é lacuna", /null é lacuna/.test(s.observacao));
    const txt = JSON.stringify(s);
    ok("saída: sem ids internos de cliente/conta/entrega/chave de produto",
      !txt.includes("777") && !txt.includes("555") && !txt.includes("99001") && !txt.includes("88001")
      && !txt.includes("MLBSEGREDO123") && !txt.includes("SKU-MLG-999")
      && !/"(clienteId|clienteContaId|contaId|entrega|chave|external_account_id)"/.test(txt));

    // Produtos indisponíveis aparecem na observação, sem ids.
    const semProd = compBase({ produtos: { disponivel: false, motivo: "O detalhe salvo não está completo.", de: null, ate: null, subiram: [], cairam: [], semLcCalculado: 0, mesesFora: [] } });
    const r2 = await executar({ cliente: "loja-teste", contaId: 1, contaNome: "Principal", meses: 3, ate: "2026-10" }, { obterComparativo: fakeObter(semProd) });
    ok("produtos indisponíveis: listas vazias e motivo na observação",
      r2.saida.produtos.subiram.length === 0 && r2.saida.produtos.cairam.length === 0
      && r2.saida.produtos.de === null && /detalhe salvo não está completo/.test(r2.saida.observacao));
  }

  // ── 12 meses cheios + títulos longos + todos os avisos < 8000 bytes ────────
  {
    const obter = fakeObter(compCheio());
    const r = await executar(
      { cliente: "loja-teste", contaId: 1, contaNome: "Principal", meses: 12, ate: "2026-12" },
      { obterComparativo: obter }
    );
    ok("12 meses: ok e 12 meses devolvidos", r.ok === true && r.saida.meses.length === 12);
    ok("12 meses: todos os avisos presentes", r.saida.avisos.length === 13);
    ok("12 meses: títulos longos cortados (<= 60)", r.saida.produtos.subiram.concat(r.saida.produtos.cairam).every((p) => p.titulo.length <= 60));
    const bytes = bytesJson(r.saida);
    ok(`12 meses: saída < 8000 bytes (${bytes}) sem corte`, bytes < 8000 && r.saida.truncado === undefined);
    ok("12 meses: 5 subiram e 5 cairam", r.saida.produtos.subiram.length === 5 && r.saida.produtos.cairam.length === 5);
  }

  // ── Integração REAL: tool → comparativoMesesService (late require) ─────────
  {
    const resumoDe = (v) => ({
      grossRevenueTotal: v[0], paidRevenueTotal: v[1], contributionProfitTotal: v[2],
      contributionMarginCalculated: v[3] / 100, adsTotal: v[4], tacos: v[5] / 100, tacox: v[6] / 100,
      finalResult: v[7], calculatedCoveragePercent: v[8], revenueCalculable: v[0], calculationMode: "real_meli",
    });
    const iso = "2026-11-01T12:00:00.000Z";
    const ENT = [
      {
        id: 9001, cliente_id: 1, cliente_conta_id: 48, periodo: "2026-09", status: "publicado", publicado: true,
        created_at: iso, published_at: iso, marketplace_payload: "meli", linhas_completas: false,
        summary: resumoDe([1000, 900, 200, 20, 50, 5, 5.5, 150, 98.5]),
        metadados: { fonteVendas: "planilha", ads: 50, marketplace: "meli" },
      },
      {
        id: 9002, cliente_id: 1, cliente_conta_id: 48, periodo: "2026-10", status: "publicado", publicado: true,
        created_at: "2026-12-01T12:00:00.000Z", published_at: "2026-12-01T12:00:00.000Z", marketplace_payload: "meli",
        linhas_completas: false,
        summary: resumoDe([1250.5, 1100.25, 240.75, 19.25, 60, 4.8, 5.2, 180.25, 98.5]),
        metadados: { fonteVendas: "planilha", ads: 60, marketplace: "meli" },
      },
    ];
    const dbReal = {
      query: async (sql, params = []) => {
        const q = String(sql).replace(/\s+/g, " ");
        if (q.includes("FROM entregas_cliente") && q.includes("OR cliente_conta_id IS NULL")) {
          return {
            rows: ENT.filter((e) => e.cliente_id === Number(params[0]) && e.cliente_conta_id === Number(params[1]))
              .map((e) => ({
                id: e.id, cliente_conta_id: e.cliente_conta_id, periodo: e.periodo, status: e.status,
                publicado: e.publicado, teve_link: false, created_at: e.created_at,
                published_at: e.published_at, marketplace_payload: e.marketplace_payload,
              })),
          };
        }
        if (q.includes("payload_json->'summary' AS summary")) {
          const ids = (params[0] || []).map(Number);
          return {
            rows: ENT.filter((e) => ids.includes(e.id)).map((e) => ({
              id: e.id, summary: e.summary, metadados: e.metadados, linhas_completas: e.linhas_completas,
            })),
          };
        }
        if (q.includes("payload_json->'detailedRows' AS linhas")) return { rows: [] };
        if (q.includes("FROM entregas_cliente") && q.includes("cliente_conta_id = $2")) {
          return { rows: ENT.map((e) => ({ periodo: e.periodo, marketplace_payload: e.marketplace_payload })) };
        }
        return { rows: [] };
      },
    };
    const def = registro.obter("comparar_meses");
    const r = await def.executar(
      { args: { meses: 3 }, cliente: { id: 1, slug: "loja-teste", nome: "Loja Teste" }, conta: { id: 48, nome: "Principal", indice: 1 } },
      {
        db: dbReal,
        resolverClientePorIdOuSlug: async ({ clienteSlug }) => ({ id: 1, nome: "Loja Teste", slug: clienteSlug, ativo: true }),
        obterConta: async (id) => (Number(id) === 48 ? { id: 48, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Principal" } : null),
        sanitizarConta: (c) => c,
      }
    );
    ok("integração real: tool usa comparativoMesesService real (late require), sem ate",
      r.disponivel !== false && Array.isArray(r.meses) && r.meses.length === 3
      && r.meses[0].mes === "2026-08" && r.meses[0].fechado === false && r.meses[0].valores.every((v) => v === null));
    ok("integração real: meses reais fechados e variação calculada pelo servidor",
      r.meses[1].fechado === true && r.meses[2].fechado === true
      && JSON.stringify(r.meses[2].valores) === JSON.stringify([1250.5, 1100.25, 240.75, 19.25, 60, 4.8, 5.2, 180.25, 98.5])
      && JSON.stringify(r.meses[2].variacoes[0]) === JSON.stringify([250.5, 25.05])
      && JSON.stringify(r.periodoCompleto.variacoes[0]) === JSON.stringify([250.5, 25.05]));
    ok("integração real: contexto/periodo da última competência fechada",
      r.periodo.de === "2026-08" && r.periodo.ate === "2026-10"
      && r.conta.indice === 1 && r.conta.nome === "Principal"
      && r.fonte === "fechamentos salvos do Financeiro");
    ok("integração real: saída compacta e sem ids internos",
      bytesJson(r) < 8000 && !JSON.stringify(r).includes("9001") && !JSON.stringify(r).includes("9002")
      && !JSON.stringify(r).includes('"clienteContaId"'));
  }

  // ── Prompt do chat ─────────────────────────────────────────────────────────
  {
    const prompt = montarPromptSistema({ hoje: "2026-12-23" });
    ok("prompt: roteia compare os últimos meses para comparar_meses", prompt.includes("comparar_meses")
      && /comparar os últimos meses/i.test(prompt));
    ok("prompt: cita fechamento/resultado/LC/MC", /fechamento/.test(prompt) && /resultado/.test(prompt) && /LC\/MC/.test(prompt));
    ok("prompt: são fechamentos SALVOS e não a Central ao vivo",
      /fechamentos mensais SALVOS do Financeiro/.test(prompt) && /não é a Central de Vendas ao vivo/.test(prompt));
    ok("prompt: não calcule, null é lacuna, repasse avisos e só contas MELI",
      /não calcule/.test(prompt) && /null é lacuna \(nunca zero\)/.test(prompt)
      && /repasse os avisos/.test(prompt) && /só cobre contas do Mercado Livre/.test(prompt));
    ok("prompt: regras existentes intactas", prompt.includes("margem efetiva (vendas realizadas, Central)")
      && prompt.includes("Use SOMENTE números que vieram das ferramentas") && prompt.includes("Contexto da tela:"));
    ok("prompt: contém os blocos das duas tools novas na ordem (vendas_prejuizo → comparar_meses → Regras sobre os dados)",
      prompt.includes("Vendas com prejuízo (vendas realizadas):")
      && prompt.includes("vendas_prejuizo")
      && prompt.indexOf("Vendas com prejuízo (vendas realizadas):") < prompt.indexOf("Comparativo de meses (comparar_meses):")
      && prompt.indexOf("Comparativo de meses (comparar_meses):") < prompt.indexOf("Regras sobre os dados:"));
  }

  console.log(`\nchatIaToolsCompararMeses.test.js: ${checks} verificações passaram.`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
