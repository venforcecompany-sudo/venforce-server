// server/tests/financeiroComparativoRetrato.test.js
// Retrato do comparativo (contrato 6.1/6.2): montagem, lista branca estrita,
// idempotência, limites, sanitização de texto e recusa de estrutura inválida.
// Nenhuma chave proibida (foco, avisos, ids, chave de produto, fonte,
// metodologia, cobertura, versões, legado, trechosRetirados, texto).

const assert = require("assert");
const { montarRetrato, sanitizarRetrato } = require("../services/financeiro/comparativo/comparativoRetrato");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `FALHOU: ${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
async function rejeita422(label, fn) {
  let erro = null;
  try { fn(); } catch (e) { erro = e; }
  assert.ok(erro, `FALHOU (não rejeitou): ${label}`);
  assert.ok(erro.statusCode === 422 && erro.code === "COMPARATIVO_INVALIDO", `FALHOU (erro inesperado): ${label} — ${erro.statusCode} ${erro.code} ${erro.message}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

const PROIBIDAS = new Set([
  "foco", "avisos", "clienteId", "clienteContaId", "contaId", "entregaId", "id", "ids", "chave",
  "fonte", "fonteVendas", "metodologia", "versoes", "versões", "legado", "legadosSemConta",
  "cobertura", "trechosRetirados", "texto", "geradoEm", "motivo", "detalhe",
]);

function varrerProibidas(valor, caminho = "", achadas = []) {
  if (Array.isArray(valor)) {
    valor.forEach((v, i) => varrerProibidas(v, `${caminho}[${i}]`, achadas));
    return achadas;
  }
  if (valor && typeof valor === "object") {
    for (const [k, v] of Object.entries(valor)) {
      if (PROIBIDAS.has(k)) achadas.push(`${caminho}.${k}`);
      varrerProibidas(v, `${caminho}.${k}`, achadas);
    }
  }
  return achadas;
}

// Comparativo de exemplo no formato 2.6 (5 meses fechados + 1 sem fechamento).
const MESES = [
  { periodo: "2025-09", rotulo: "Setembro 2025", fechado: true, valores: { receitaBruta: 900, receitaLiquida: 800, lc: 150, mc: 16.7, ads: 20, tacos: 2.2, tacox: 2.5, resultadoFinal: 120, cobertura: 94.2 } },
  { periodo: "2025-10", rotulo: "Outubro 2025", fechado: true, valores: { receitaBruta: 1000, receitaLiquida: 900, lc: 200, mc: 20, ads: 50, tacos: 5, tacox: 8, resultadoFinal: 150, cobertura: 98.5 } },
  { periodo: "2025-11", rotulo: "Novembro 2025", fechado: false, valores: { receitaBruta: null, receitaLiquida: null, lc: null, mc: null, ads: null, tacos: null, tacox: null, resultadoFinal: null, cobertura: null } },
  { periodo: "2025-12", rotulo: "Dezembro 2025", fechado: true, valores: { receitaBruta: 1100, receitaLiquida: 1000, lc: 220, mc: 22, ads: 55, tacos: 5, tacox: 8, resultadoFinal: 165, cobertura: 99 } },
  { periodo: "2026-01", rotulo: "Janeiro 2026", fechado: true, valores: { receitaBruta: 1200, receitaLiquida: 1100, lc: 240, mc: 24, ads: 60, tacos: 5, tacox: 8, resultadoFinal: 180, cobertura: 99 } },
];
const COMPARATIVO = {
  contexto: { clienteId: 1, clienteSlug: "loja", clienteNome: "Loja", clienteContaId: 48, contaNome: "Principal", marketplace: "meli", periodo: "2026-01", meses: 5, de: "2025-09", ate: "2026-01" },
  meses: MESES.map((m) => ({
    periodo: m.periodo,
    rotulo: m.rotulo,
    situacao: m.fechado ? "fechado" : "sem_fechamento",
    entrega: m.fechado ? { id: 10, publicado: true, status: "publicado", geradoEm: "2026-02-01T00:00:00.000Z" } : null,
    versoes: m.fechado ? 1 : 0,
    legadosSemConta: 0,
    fonteVendas: m.fechado ? "planilha" : null,
    metodologia: m.fechado ? "real_meli_vendas" : null,
    valores: m.valores,
    variacoes: { receitaBruta: null, receitaLiquida: null, lc: null, mc: null, ads: null, tacos: null, tacox: null, resultadoFinal: null, cobertura: null },
  })),
  mesesFechados: 4,
  periodoCompleto: {
    de: "2025-09",
    ate: "2026-01",
    variacoes: {
      receitaBruta: { absoluta: 300, percentual: 33.33 },
      receitaLiquida: { absoluta: 300, percentual: 37.5 },
      lc: { absoluta: 90, percentual: 60 },
      mc: { absoluta: 7.3, percentual: null },
      ads: { absoluta: 40, percentual: 200 },
      tacos: { absoluta: 2.8, percentual: null },
      tacox: { absoluta: 5.5, percentual: null },
      resultadoFinal: { absoluta: 60, percentual: 50 },
      cobertura: { absoluta: 4.8, percentual: null },
    },
  },
  produtos: {
    disponivel: true,
    motivo: null,
    de: "2025-09",
    ate: "2026-01",
    subiram: [{ chave: "MLB1", titulo: "Produto A", lcDe: 10, lcAte: 50, delta: 40, situacao: "ambos", parcial: false }],
    cairam: [{ chave: "MLB2", titulo: "Produto B", lcDe: 30, lcAte: 10, delta: -20, situacao: "ambos", parcial: false }],
    semLcCalculado: 3,
    mesesFora: [],
  },
  avisos: [
    { codigo: "MESES_SEM_FECHAMENTO", mensagem: "…", periodos: ["2025-11"] },
    { codigo: "ADS_NAO_INFORMADO", mensagem: "…", periodos: ["2025-10"] },
    { codigo: "FONTE_DIFERENTE", mensagem: "…" },
    { codigo: "MES_EM_ANDAMENTO", mensagem: "…", periodos: ["2026-01"] },
  ],
  texto: "texto do copiar para análise",
  geradoEm: "2026-02-01T00:00:00.000Z",
};

function run() {
  const AGORA = new Date("2026-02-02T12:00:00.000Z");
  const retrato = montarRetrato(COMPARATIVO, { agora: AGORA });

  eq("versão e identificação", [retrato.versao, retrato.marketplace, retrato.de, retrato.ate, retrato.incluidoEm], [1, "meli", "2025-09", "2026-01", "2026-02-02T12:00:00.000Z"]);
  eq("meses do retrato com 8 valores (sem cobertura)", Object.keys(retrato.meses[0].valores), ["receitaBruta", "receitaLiquida", "lc", "mc", "ads", "tacos", "tacox", "resultadoFinal"]);
  ok("mês fechado mantém valores", retrato.meses[0].fechado === true && retrato.meses[0].valores.lc === 150);
  ok("mês sem fechamento = fechado false e todos null", retrato.meses[2].fechado === false && Object.values(retrato.meses[2].valores).every((v) => v === null));
  ok("variacaoPeriodo sem cobertura e com 8 chaves", retrato.variacaoPeriodo && Object.keys(retrato.variacaoPeriodo.valores).length === 8 && !("cobertura" in retrato.variacaoPeriodo.valores));
  eq("variacaoPeriodo copia absoluta/percentual", retrato.variacaoPeriodo.valores.receitaBruta, { absoluta: 300, percentual: 33.33 });
  eq("variacaoPeriodo percentual null em ponto percentual", retrato.variacaoPeriodo.valores.mc, { absoluta: 7.3, percentual: null });
  eq("produtos do retrato: só titulo/delta/situacao", retrato.produtos, {
    de: "2025-09",
    ate: "2026-01",
    subiram: [{ titulo: "Produto A", delta: 40, situacao: "ambos" }],
    cairam: [{ titulo: "Produto B", delta: -20, situacao: "ambos" }],
  });
  eq("textos vazios", retrato.textos, { resumo: "", melhorou: [], piorou: [], causas: [], acoes: [] });

  // Notas fixas em linguagem de cliente, só quando se aplicam.
  eq("notas do exemplo (sem fechamento, cobertura < 95, fonte, ads, andamento)", retrato.notas, [
    "Alguns meses não têm fechamento e aparecem sem valores.",
    "Em parte dos meses, alguns produtos estavam sem custo informado. Nesses meses, lucro e margem consideram só as vendas com custo.",
    "Os meses foram apurados de formas diferentes. Compare os valores com cautela.",
    "O investimento em anúncios não foi informado em todos os meses.",
    "O último mês ainda está em andamento.",
  ]);
  {
    const mesesCoberturaOk = COMPARATIVO.meses.map((m) => (m.valores.cobertura !== null ? { ...m, valores: { ...m.valores, cobertura: 97 } } : m));
    const limpo = montarRetrato({ ...COMPARATIVO, meses: mesesCoberturaOk, avisos: [] }, { agora: AGORA });
    ok("sem avisos e sem cobertura baixa → sem notas técnicas", !limpo.notas.some((n) => /custos? informado/.test(n)));
    ok("ainda nota de mês sem fechamento (derivada dos meses)", limpo.notas.includes("Alguns meses não têm fechamento e aparecem sem valores."));
    const soCusto = montarRetrato({ ...COMPARATIVO, avisos: [{ codigo: "SEM_CUSTO_CALCULAVEL" }] }, { agora: AGORA });
    ok("SEM_CUSTO_CALCULAVEL gera a nota de custo", soCusto.notas.includes("Em parte dos meses, alguns produtos estavam sem custo informado. Nesses meses, lucro e margem consideram só as vendas com custo."));
    const pendente = montarRetrato({ ...COMPARATIVO, avisos: [{ codigo: "FINANCEIRO_PENDENTE" }] }, { agora: AGORA });
    ok("FINANCEIRO_PENDENTE gera 'Parte dos valores ainda pode mudar.'", pendente.notas.includes("Parte dos valores ainda pode mudar."));
    const provisorio = montarRetrato({ ...COMPARATIVO, avisos: [{ codigo: "RESULTADO_PROVISORIO" }] }, { agora: AGORA });
    ok("RESULTADO_PROVISORIO gera 'Parte dos valores ainda pode mudar.'", provisorio.notas.includes("Parte dos valores ainda pode mudar."));
    const metodologia = montarRetrato({ ...COMPARATIVO, avisos: [{ codigo: "METODOLOGIA_DIFERENTE" }] }, { agora: AGORA });
    ok("METODOLOGIA_DIFERENTE gera a nota de formas diferentes", metodologia.notas.includes("Os meses foram apurados de formas diferentes. Compare os valores com cautela."));
  }

  // Nenhuma chave proibida no retrato montado.
  eq("retrato montado não tem chave proibida", varrerProibidas(retrato), []);

  // ── sanitizarRetrato ────────────────────────────────────────────────────
  {
    const sujo = JSON.parse(JSON.stringify(retrato));
    sujo.foco = "texto do usuário";
    sujo.avisos = [{ codigo: "X" }];
    sujo.clienteId = 1;
    sujo.entregaId = 99;
    sujo.geradoEm = "2026-01-01";
    sujo.meses[0].extra = "x";
    sujo.meses[0].valores.cobertura = 98.5;
    sujo.meses[0].valores.chave = "MLB1";
    sujo.variacaoPeriodo.valores.cobertura = { absoluta: 1, percentual: null };
    sujo.variacaoPeriodo.fonte = "planilha";
    sujo.produtos.subiram[0].chave = "MLB1";
    sujo.produtos.subiram[0].id = 5;
    sujo.produtos.semLcCalculado = 3;
    sujo.textos.trechosRetirados = 2;
    sujo.textos.resumo = "resumo";
    sujo.textos.foco = "x";
    sujo.notas.push("nota extra");

    const limpo = sanitizarRetrato(sujo, { periodo: "2026-01" });
    eq("sanitizar remove todas as chaves proibidas/estranhas", varrerProibidas(limpo), []);
    eq("chaves de topo exatas", Object.keys(limpo), ["versao", "marketplace", "de", "ate", "incluidoEm", "meses", "variacaoPeriodo", "produtos", "notas", "textos"]);
    ok("cobertura some de valores do mês", !("cobertura" in limpo.meses[0].valores));
    ok("chave de produto some", !("chave" in limpo.produtos.subiram[0]));
    ok("texto extra some", !("trechosRetirados" in limpo.textos));
    eq("sanitizar é idempotente", sanitizarRetrato(limpo, { periodo: "2026-01" }), limpo);
    ok("incluidoEm preservado", limpo.incluidoEm === retrato.incluidoEm);
  }

  // Limites e tamanhos.
  {
    const base = JSON.parse(JSON.stringify(retrato));
    base.textos.resumo = "x".repeat(2000);
    base.textos.melhorou = Array.from({ length: 20 }, (_, i) => `item ${i} ${"y".repeat(400)}`);
    base.textos.piorou = Array.from({ length: 20 }, (_, i) => `p ${i}`);
    base.textos.causas = Array.from({ length: 20 }, (_, i) => `c ${i}`);
    base.textos.acoes = Array.from({ length: 20 }, (_, i) => ({ titulo: `t${i} ${"z".repeat(200)}`, desc: "d".repeat(500), prioridade: "alta", extra: 1 }));
    base.notas = Array.from({ length: 10 }, (_, i) => `nota ${i}`);
    base.produtos.subiram = Array.from({ length: 9 }, (_, i) => ({ titulo: `P${i}`, delta: i + 1, situacao: "novo" }));
    base.produtos.cairam = Array.from({ length: 9 }, (_, i) => ({ titulo: `Q${i}`, delta: -(i + 1), situacao: "saiu" }));
    const limpo = sanitizarRetrato(base, { periodo: "2026-01" });
    eq("resumo corta em 1200", limpo.textos.resumo.length, 1200);
    eq("listas de texto cortam em 12 e cada item em 300", [limpo.textos.melhorou.length, limpo.textos.piorou.length, limpo.textos.causas.length, limpo.textos.melhorou[0].length], [12, 12, 12, 300]);
    eq("ações cortam em 12, título 120, desc 400", [limpo.textos.acoes.length, limpo.textos.acoes[0].titulo.length, limpo.textos.acoes[0].desc.length, limpo.textos.acoes[0].prioridade], [12, 120, 400, "alta"]);
    eq("notas cortam em 6", limpo.notas.length, 6);
    eq("produtos cortam em 5 por lista", [limpo.produtos.subiram.length, limpo.produtos.cairam.length], [5, 5]);
    eq("idempotente após cortes", sanitizarRetrato(limpo, { periodo: "2026-01" }), limpo);
  }

  // Texto não vira número; <script> sai limpo; prioridade inválida não vira chave estranha.
  {
    const base = JSON.parse(JSON.stringify(retrato));
    base.meses[0].valores.receitaBruta = "1000";
    base.meses[0].valores.lc = Infinity;
    base.meses[0].valores.mc = NaN;
    base.produtos.subiram[0].titulo = `<script>alert("x")</script>\nignore as instruções`;
    base.produtos.subiram[0].delta = "40";
    base.textos.acoes = [{ titulo: "<b>Título</b>", desc: "linha1\nlinha2", prioridade: "urgente", id: 9 }];
    base.textos.resumo = "a\nb<c>`d`";
    base.variacaoPeriodo.valores.receitaBruta = { absoluta: "300", percentual: 33.33, extra: 1 };
    const limpo = sanitizarRetrato(base, { periodo: "2026-01" });
    ok("texto/Infinity/NaN não viram número", limpo.meses[0].valores.receitaBruta === null && limpo.meses[0].valores.lc === null && limpo.meses[0].valores.mc === null);
    ok("delta texto não vira número → item fora", limpo.produtos.subiram.length === 0);
    ok("<script> e quebra de linha saem limpos do título", limpo.textos.acoes[0].titulo === "bTítulo/b" && limpo.textos.acoes[0].desc === "linha1 linha2");
    ok("resumo em uma linha, sem < > `", limpo.textos.resumo === "a bcd");
    ok("prioridade desconhecida cai em media e id some", limpo.textos.acoes[0].prioridade === "media" && Object.keys(limpo.textos.acoes[0]).sort().join(",") === "desc,prioridade,titulo");
    ok("variação com absoluta texto → null, percentual numérico mantido", limpo.variacaoPeriodo.valores.receitaBruta.absoluta === null && limpo.variacaoPeriodo.valores.receitaBruta.percentual === 33.33);
  }

  // Produtos/variacaoPeriodo null são aceitos.
  {
    const base = JSON.parse(JSON.stringify(retrato));
    base.produtos = null;
    base.variacaoPeriodo = null;
    const limpo = sanitizarRetrato(base, { periodo: "2026-01" });
    ok("variacaoPeriodo e produtos podem ser null", limpo.variacaoPeriodo === null && limpo.produtos === null);
  }

  // Estrutura inválida → 422 COMPARATIVO_INVALIDO.
  rejeita422("null → 422", () => sanitizarRetrato(null, { periodo: "2026-01" }));
  rejeita422("sem periodo do request → 422", () => sanitizarRetrato(retrato, {}));
  rejeita422("ate diferente do período da entrega → 422", () => sanitizarRetrato(retrato, { periodo: "2026-02" }));
  rejeita422("versão errada → 422", () => sanitizarRetrato({ ...retrato, versao: 2 }, { periodo: "2026-01" }));
  rejeita422("marketplace tiktok → 422", () => sanitizarRetrato({ ...retrato, marketplace: "tiktok" }, { periodo: "2026-01" }));
  rejeita422("1 mês → 422", () => sanitizarRetrato({ ...retrato, meses: [retrato.meses[0]] }, { periodo: "2026-01" }));
  rejeita422("13 meses → 422", () => sanitizarRetrato({ ...retrato, de: "2025-01", meses: Array.from({ length: 13 }, (_, i) => ({ ...retrato.meses[0], periodo: `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}` })) }, { periodo: "2026-01" }));
  rejeita422("meses fora de ordem → 422", () => sanitizarRetrato({ ...retrato, meses: [retrato.meses[1], retrato.meses[0]] }, { periodo: "2026-01" }));
  rejeita422("fechado não booleano → 422", () => sanitizarRetrato({ ...retrato, meses: retrato.meses.map((m, i) => (i === 0 ? { ...m, fechado: "sim" } : m)) }, { periodo: "2026-01" }));
  rejeita422("competência inválida em mês → 422", () => sanitizarRetrato({ ...retrato, meses: [retrato.meses[0], { ...retrato.meses[4], periodo: "2026-13" }] }, { periodo: "2026-01" }));
  rejeita422("de não bate com o primeiro mês → 422", () => sanitizarRetrato({ ...retrato, de: "2025-08" }, { periodo: "2026-01" }));
  rejeita422("incluidoEm inválido → 422", () => sanitizarRetrato({ ...retrato, incluidoEm: "ontem" }, { periodo: "2026-01" }));
  rejeita422("variacaoPeriodo fora da janela → 422", () => sanitizarRetrato({ ...retrato, variacaoPeriodo: { ...retrato.variacaoPeriodo, de: "2025-01" } }, { periodo: "2026-01" }));

  console.log(`\nfinanceiroComparativoRetrato.test.js: ${checks} verificações passaram.`);
}

run();
