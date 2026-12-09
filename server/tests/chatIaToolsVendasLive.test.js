// server/tests/chatIaToolsVendasLive.test.js
//
// Tools de vendas do chat com a Central COMBINADA (oficial + LIVE) e fallback
// ao vivo. Exercita as funções de execução direto (a autorização já é coberta
// por chatIaToolsVendas.test.js) com uma carga fake no contrato do leitor.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const tools = require("../services/chatIa/tools/vendas");
const saida = require("../services/chatIa/saida");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

const CLIENTE = { id: 1, slug: "cli-live", nome: "Cliente Live" };
const CONTA = { id: 41, nome: "Loja Live", externalAccountId: "999" };
const HOJE = "2026-12-03";
const AGORA = Date.parse("2026-12-03T18:00:00.000Z");
const LIVE_ISO = "2026-12-03T11:55:00.000Z";

const TOOL_RESUMO = tools.find((t) => t.nome === "vendas_resumo");
const TOOL_TOP = tools.find((t) => t.nome === "vendas_top_produtos");

function item(mlb, quantidade, receitaProduto, resultado) {
  return { mlb, titulo: `Produto ${mlb}`, quantidade, receitaProduto, resultado, confianca: "confiavel" };
}

function pedido({ data, valor, resultado, fonte, itens = [], rowId = null, alteracaoRecente = null, status = "pago", confianca = "confiavel", liveQualidade = null, liveAtualizadoEm = null }) {
  return {
    data,
    valor,
    resultado,
    unidades: itens.reduce((s, i) => s + Number(i.quantidade || 0), 0) || 1,
    status,
    confianca,
    entraNoResultado: status !== "cancelado" && status !== "com_problema",
    itens,
    componentes: [],
    rowId,
    fonte,
    ...(liveQualidade ? { liveQualidade } : {}),
    ...(liveAtualizadoEm ? { liveAtualizadoEm } : {}),
    ...(alteracaoRecente ? { alteracaoRecente } : {}),
  };
}

function listarDias(de, ate) {
  const dias = [];
  for (let t = Date.parse(`${de}T00:00:00Z`); t <= Date.parse(`${ate}T00:00:00Z`); t += 86400000) {
    dias.push(new Date(t).toISOString().slice(0, 10));
  }
  return dias;
}

function faixa(diasPorFonte, fonte) {
  const daFonte = Object.keys(diasPorFonte || {}).filter((dia) => diasPorFonte[dia] === fonte).sort();
  if (!daFonte.length) return null;
  return { de: daFonte[0], ate: daFonte[daFonte.length - 1], dias: daFonte.length };
}

function faixaLista(lista) {
  const dias = [...new Set(lista)].sort();
  if (!dias.length) return null;
  return { de: dias[0], ate: dias[dias.length - 1], dias: dias.length };
}

function montarCarga({ de, ate, diasPorFonte, pedidos = [], live = null, incompleto = false, incompletoLive = false, motivoIncompleto = null, semDado = [], fallbackBloqueado = null }) {
  const diasComLive = [...new Set(pedidos.filter((p) => p.fonte === "central_live" && p.data).map((p) => p.data))].sort();
  const fontes = {
    central: faixa(diasPorFonte, "central"),
    central_live: faixaLista(diasComLive) || faixa(diasPorFonte, "central_live"),
    ao_vivo: faixa(diasPorFonte, "ao_vivo"),
    sem_dado: semDado,
  };
  return {
    de,
    ate,
    pedidos,
    produtosCatalogo: {},
    diasPorFonte,
    fontes,
    lucroDisponivel: fontes.central,
    parcial_hoje: ate === HOJE,
    incompleto,
    motivoIncompleto,
    incompletoLive,
    motivoIncompletoLive: incompletoLive ? "pedidos LIVE sem resultado fechado" : null,
    diasComLive,
    live: live || { disponivel: true, pedidosLive: 0, alteracoesRecentes: 0, incorporadosForaDoRecorte: 0, ultimaAtualizacao: null, ultimoPedidoEm: null, coberturaIncompleta: false },
    fallbackBloqueado,
    frescor: {
      consultadoEm: new Date(AGORA).toISOString(),
      centralPublicadoEm: fontes.central ? "2026-12-03T11:00:00.000Z" : null,
      aoVivoConsultadoEm: fontes.ao_vivo ? new Date(AGORA).toISOString() : null,
      liveAtualizadoEm: fontes.central_live || live ? LIVE_ISO : null,
      liveUltimoCiclo: "2026-12-03T11:58:00.000Z",
      liveUltimoPedidoEm: "2026-12-03T11:57:00.000Z",
      importIds: fontes.central ? [77] : [],
    },
  };
}

function depsCom(carga, agora = AGORA) {
  return {
    agora: () => agora,
    carregarVendasHibrido: async () => carga,
  };
}

async function exec(tool, args, carga, agora = AGORA) {
  const saida = await tool.executar({ args, cliente: CLIENTE, conta: CONTA }, depsCom(carga, agora));
  return { ok: !(saida && saida.erro), saida };
}

async function run() {
  // ── descrições roteáveis de margem ──────────────────────────────────────
  {
    const resumo = tools.find((t) => t.nome === "vendas_resumo");
    const top = tools.find((t) => t.nome === "vendas_top_produtos");
    ok("desc: vendas_resumo roteia margem efetiva", resumo.descricao.includes("margem efetiva (vendas realizadas, Central)")
      && resumo.descricao.includes("provisória"));
    ok("desc: top produtos roteia margem efetiva", top.descricao.includes("margem efetiva (vendas realizadas, Central)"));
  }

  // ── 1. Oficial + LIVE + fallback: metadados e contagens separadas ────────
  {
    const de = "2026-12-01";
    const pedidos = [
      pedido({ data: "2026-12-01", valor: 100, resultado: 20, fonte: "central" }),
      pedido({ data: "2026-12-02", valor: 50, resultado: 10, fonte: "central_live", rowId: -801 }),
      pedido({ data: HOJE, valor: 30, resultado: null, fonte: "ao_vivo" }),
    ];
    const carga = montarCarga({
      de,
      ate: HOJE,
      diasPorFonte: { "2026-12-01": "central", "2026-12-02": "central_live", "2026-12-03": "ao_vivo" },
      pedidos,
      live: { disponivel: true, pedidosLive: 1, alteracoesRecentes: 0, incorporadosForaDoRecorte: 1, ultimaAtualizacao: "2026-12-03T11:58:00.000Z", ultimoPedidoEm: "2026-12-03T11:57:00.000Z", coberturaIncompleta: false },
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: HOJE, comparar: false, serieDiaria: true }, carga);
    ok("1: ok", r.ok === true);
    {
      const txt = JSON.stringify(r.saida);
      ok("1: saída não vaza id de conta/external/cliente", !/"id"/.test(JSON.stringify(r.saida.conta))
        && !txt.includes("externalAccountId") && !txt.includes("external_account_id") && !txt.includes("999"));
    }
    ok("1: totais somam as três fontes", r.saida.totais.faturamento === 180 && r.saida.totais.vendas === 3);
    ok("1: lucro/margem só do oficial", r.saida.totais.lucro === 20 && r.saida.totais.margemPct === 20);
    ok("1: provisório separado", r.saida.provisorio && r.saida.provisorio.pedidos === 1
      && r.saida.provisorio.faturamento === 50 && r.saida.provisorio.lucro === 10
      && r.saida.provisorio.incompleto === false);
    ok("1: provisório atualizado em São Paulo", r.saida.provisorio.atualizadoEm === "2026-12-03T08:55:00-03:00");
    ok("1: fallback separado", r.saida.aoVivo && r.saida.aoVivo.pedidos === 1 && r.saida.aoVivo.faturamento === 30);
    ok("1: fontes distintas", r.saida.fontes.central.dias === 1 && r.saida.fontes.central_live.dias === 1 && r.saida.fontes.ao_vivo.dias === 1);
    ok("1: incompleto false", r.saida.incompleto === false && r.saida.incompletoLive === false && r.saida.incompletoAoVivo === false);
    const diaLive = r.saida.serie.pontos.find((p) => p.dia === "2026-12-02");
    const diaAoVivo = r.saida.serie.pontos.find((p) => p.dia === HOJE);
    ok("1: série marca central_live provisório", diaLive.fonte === "central_live" && diaLive.lucro === null && diaLive.lucroProvisorio === 10 && diaLive.provisorio === true);
    ok("1: série fallback sem lucro", diaAoVivo.fonte === "ao_vivo" && diaAoVivo.lucro === null);
    ok("1: avisos citam provisório e horário", r.saida.avisos.some((a) => a.includes("provisórios") && a.includes("08:55")));
    ok("1: frescor LIVE em São Paulo", r.saida.frescor.liveAtualizadoEm === "2026-12-03T08:55:00-03:00"
      && r.saida.frescor.liveUltimoCiclo === "2026-12-03T08:58:00-03:00");
  }

  // ── 2. LIVE incompleto: lucro provisório null (nunca 0) ──────────────────
  {
    const de = "2026-12-02";
    const carga = montarCarga({
      de,
      ate: HOJE,
      diasPorFonte: { "2026-12-02": "central_live", "2026-12-03": "central_live" },
      pedidos: [
        pedido({ data: "2026-12-02", valor: 50, resultado: 10, fonte: "central_live", rowId: -802 }),
        pedido({ data: HOJE, valor: 70, resultado: null, fonte: "central_live", rowId: -803 }),
      ],
      incompletoLive: true,
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: HOJE, comparar: false, serieDiaria: true }, carga);
    ok("2: provisório lucro/margem null", r.saida.provisorio.lucro === null && r.saida.provisorio.margemPct === null);
    ok("2: provisório incompleto", r.saida.provisorio.incompleto === true && r.saida.incompletoLive === true && r.saida.incompleto === true);
    ok("2: totais gerais continuam contando faturamento", r.saida.totais.faturamento === 120 && r.saida.totais.vendas === 2);
    ok("2: lucro principal null (sem oficial)", r.saida.totais.lucro === null);
    ok("2: série do dia incompleto tem lucro null", r.saida.serie.pontos.find((p) => p.dia === HOJE).lucro === null);
    ok("2: aviso de LIVE incompleta", r.saida.avisos.some((a) => a.includes("Leitura LIVE da Central incompleta") && a.includes("null, nunca 0")));
  }

  // ── 2b. Misto oficial + LIVE incompleto: oficial segue definitivo ────────
  {
    const de = "2026-12-01";
    const carga = montarCarga({
      de,
      ate: "2026-12-02",
      diasPorFonte: { "2026-12-01": "central", "2026-12-02": "central_live" },
      pedidos: [
        pedido({ data: "2026-12-01", valor: 100, resultado: 20, fonte: "central" }),
        pedido({ data: "2026-12-02", valor: 50, resultado: null, fonte: "central_live", rowId: -809 }),
      ],
      incompletoLive: true,
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: "2026-12-02", comparar: false }, carga);
    ok("2b: lucro oficial permanece", r.saida.totais.lucro === 20 && r.saida.totais.faturamento === 150);
    ok("2b: provisório incompleto não vira 0", r.saida.provisorio.lucro === null && r.saida.provisorio.incompleto === true);
    ok("2b: incompleto geral sinalizado", r.saida.incompleto === true && r.saida.incompletoLive === true);
  }

  // ── 3. Alteração recente de oficial vira aviso, valores mantidos ─────────
  {
    const de = "2026-12-01";
    const carga = montarCarga({
      de,
      ate: de,
      diasPorFonte: { "2026-12-01": "central" },
      pedidos: [
        pedido({
          data: "2026-12-01", valor: 100, resultado: 20, fonte: "central",
          alteracaoRecente: { status: "cancelled", qualidade: "provisorio", atualizadoEm: LIVE_ISO },
        }),
      ],
      live: { disponivel: true, pedidosLive: 0, alteracoesRecentes: 1, incorporadosForaDoRecorte: 0, ultimaAtualizacao: null, ultimoPedidoEm: null, coberturaIncompleta: false },
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: de, comparar: false }, carga);
    ok("3: valores oficiais mantidos", r.saida.totais.faturamento === 100 && r.saida.totais.lucro === 20 && r.saida.totais.vendas === 1);
    ok("3: aviso de alteração recente", r.saida.avisos.some((a) => a.includes("alteração recente") && a.includes("valores oficiais foram mantidos")));
  }

  // ── 4. Top produtos: só LIVE completa → ranking provisório explícito ─────
  {
    const de = "2026-12-02";
    const carga = montarCarga({
      de,
      ate: HOJE,
      diasPorFonte: { "2026-12-02": "central_live", "2026-12-03": "central_live" },
      pedidos: [
        pedido({ data: "2026-12-02", valor: 100, resultado: 20, fonte: "central_live", rowId: -804, itens: [item("MLB-L1", 1, 100, 20)] }),
        pedido({ data: HOJE, valor: 80, resultado: 10, fonte: "central_live", rowId: -805, itens: [item("MLB-L2", 1, 80, 10)] }),
      ],
    });
    const r = await exec(TOOL_TOP, { cliente: "cli-live", de, ate: HOJE, metrica: "lucro", limite: 10 }, carga);
    ok("4: ranking provisório sinalizado", r.saida.metricaProvisoria === true
      && r.saida.produtos.map((p) => p.mlb).join(",") === "MLB-L1,MLB-L2");
    ok("4: lucro provisório por produto", r.saida.produtos[0].lucro === null && r.saida.produtos[0].lucroProvisorio === 20
      && r.saida.produtos[0].margemProvisorioPct === 20 && r.saida.produtos[0].provisorio === true);
    ok("4: aviso de ranking provisório", r.saida.avisos.some((a) => a.includes("Ranking por lucro usa a leitura LIVE")));
  }

  // ── 5. Top produtos misto: lucro definitivo manda, LIVE não entra no top ─
  {
    const de = "2026-12-01";
    const carga = montarCarga({
      de,
      ate: HOJE,
      diasPorFonte: { "2026-12-01": "central", "2026-12-02": "central_live", "2026-12-03": "ao_vivo" },
      pedidos: [
        pedido({ data: "2026-12-01", valor: 100, resultado: 40, fonte: "central", itens: [item("MLB-OF", 1, 100, 40)] }),
        pedido({ data: "2026-12-02", valor: 900, resultado: 100, fonte: "central_live", rowId: -806, itens: [item("MLB-LIVE", 1, 900, 100)] }),
        pedido({ data: HOJE, valor: 500, resultado: null, fonte: "ao_vivo", itens: [item("MLB-AV", 1, 500, null)] }),
      ],
    });
    const r = await exec(TOOL_TOP, { cliente: "cli-live", de, ate: HOJE, metrica: "lucro", limite: 10 }, carga);
    ok("5: ranking por lucro usa só oficial", r.saida.metricaProvisoria === false
      && r.saida.produtos.map((p) => p.mlb).join(",") === "MLB-OF");
    ok("5: top por lucro devolve só o oficial", r.saida.totalProdutos === 1);
    const porFat = await exec(TOOL_TOP, { cliente: "cli-live", de, ate: HOJE, metrica: "faturamento", limite: 10 }, carga);
    ok("5: faturamento inclui todas as fontes", porFat.saida.produtos[0].mlb === "MLB-LIVE" && porFat.saida.totalProdutos === 3);
    ok("5: LIVE marcada provisória e fallback sem lucro", porFat.saida.produtos.find((p) => p.mlb === "MLB-LIVE").provisorio === true
      && porFat.saida.produtos.find((p) => p.mlb === "MLB-AV").lucro === null);
  }

  // ── 6. Comparação: contagens do período atual, não da união ──────────────
  {
    const carga = montarCarga({
      de: "2026-11-30",
      ate: HOJE,
      diasPorFonte: {
        "2026-11-30": "central",
        "2026-12-01": "central",
        "2026-12-02": "central_live",
        "2026-12-03": "central_live",
      },
      pedidos: [
        pedido({ data: "2026-11-30", valor: 200, resultado: 40, fonte: "central" }),
        pedido({ data: "2026-12-01", valor: 100, resultado: 20, fonte: "central" }),
        pedido({ data: "2026-12-02", valor: 50, resultado: 10, fonte: "central_live", rowId: -807 }),
        pedido({ data: HOJE, valor: 70, resultado: 14, fonte: "central_live", rowId: -808 }),
      ],
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de: "2026-12-01", ate: HOJE, comparar: true }, carga);
    ok("6: provisório conta só 02..03", r.saida.provisorio.pedidos === 2 && r.saida.provisorio.faturamento === 120);
    ok("6: anterior separado", r.saida.periodoAnterior.de === "2026-11-28" && r.saida.anterior.faturamento === 200 && r.saida.anterior.lucro === 40);
    ok("6: fontes do período atual", r.saida.fontes.central.dias === 1 && r.saida.fontes.central_live.dias === 2);
  }

  // ── 7. LIVE indisponível: fallback explícito + incompleto ao vivo ────────
  {
    const de = "2026-12-01";
    const carga = montarCarga({
      de,
      ate: HOJE,
      diasPorFonte: { "2026-12-01": "ao_vivo", "2026-12-02": "ao_vivo", "2026-12-03": "sem_dado" },
      pedidos: [pedido({ data: "2026-12-01", valor: 100, resultado: null, fonte: "ao_vivo" })],
      incompleto: true,
      motivoIncompleto: "O Mercado Livre não respondeu a tempo.",
      semDado: [{ de: HOJE, ate: HOJE, motivo: "O Mercado Livre não respondeu a tempo." }],
      live: { disponivel: false, motivo: "leitura_live_desabilitada", pedidosLive: 0, alteracoesRecentes: 0, incorporadosForaDoRecorte: 0, ultimaAtualizacao: null, ultimoPedidoEm: null, coberturaIncompleta: false },
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: HOJE, comparar: false }, carga);
    ok("7: fallback sinalizado", r.saida.avisos.some((a) => a.includes("Leitura LIVE da Central indisponível")));
    ok("7: incompleto ao vivo", r.saida.incompletoAoVivo === true && r.saida.incompleto === true && r.saida.provisorio === null);
    ok("7: lucro null (não 0)", r.saida.totais.lucro === null);
  }

  // ── 9. Semana/mês: lucro oficial e provisório em colunas separadas ───────
  {
    const de = "2026-10-01";
    const ate = "2026-12-04";
    const dias = {};
    for (const dia of listarDias(de, ate)) dias[dia] = "central";
    dias["2026-12-03"] = "central_live";
    const carga = montarCarga({
      de,
      ate,
      diasPorFonte: dias,
      pedidos: [
        pedido({ data: "2026-12-02", valor: 100, resultado: 20, fonte: "central" }),
        pedido({ data: "2026-12-03", valor: 150, resultado: 30, fonte: "central_live", rowId: -810, liveQualidade: "provisorio" }),
      ],
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate, comparar: false, serieDiaria: true }, carga, Date.parse("2026-12-04T18:00:00.000Z"));
    ok("9: granularidade semanal", r.saida.serie.granularidade === "semana");
    const bucket = r.saida.serie.pontos.find((p) => p.de <= "2026-12-03" && p.ate >= "2026-12-03");
    ok("9: bucket semanal NÃO soma LIVE no lucro definitivo", bucket.lucro === 20);
    ok("9: bucket semanal traz lucroProvisorio separado", bucket.lucroProvisorio === 30 && bucket.provisorio === true);
    ok("9: nenhum bucket devolve 50 como lucro definitivo", !r.saida.serie.pontos.some((p) => p.lucro === 50));
  }

  // ── 10. Mesmo dia oficial + LIVE no bucket ───────────────────────────────
  {
    const de = "2026-10-01";
    const ate = "2026-12-03";
    const dias = {};
    for (const dia of listarDias(de, ate)) dias[dia] = "central";
    const carga = montarCarga({
      de,
      ate,
      diasPorFonte: dias,
      pedidos: [
        pedido({ data: "2026-12-02", valor: 100, resultado: 20, fonte: "central" }),
        pedido({ data: "2026-12-02", valor: 150, resultado: 30, fonte: "central_live", rowId: -811, liveQualidade: "provisorio" }),
      ],
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate, comparar: false, serieDiaria: true }, carga);
    const bucket = r.saida.serie.pontos.find((p) => p.de <= "2026-12-02" && p.ate >= "2026-12-02");
    ok("10: mesmo dia separa oficial e provisório", bucket.lucro === 20 && bucket.lucroProvisorio === 30 && bucket.provisorio === true);
    ok("10: fontes reconhecem LIVE no dia misto", r.saida.fontes.central_live && r.saida.fontes.central_live.dias === 1);
    ok("10: dia misto não vai ao fallback", r.saida.aoVivo === null && r.saida.fontes.ao_vivo === null);
  }

  // ── 11. LIVE incompleto no período anterior não contamina o atual ────────
  {
    const carga = montarCarga({
      de: "2026-12-01",
      ate: "2026-12-04",
      diasPorFonte: {
        "2026-12-01": "central_live",
        "2026-12-02": "central_live",
        "2026-12-03": "central_live",
        "2026-12-04": "central",
      },
      pedidos: [
        pedido({ data: "2026-12-01", valor: 40, resultado: null, fonte: "central_live", rowId: -812, liveQualidade: "incompleto", liveAtualizadoEm: "2026-12-01T09:00:00.000Z" }),
        pedido({ data: "2026-12-03", valor: 50, resultado: 10, fonte: "central_live", rowId: -813, liveQualidade: "provisorio", liveAtualizadoEm: "2026-12-03T11:00:00.000Z" }),
      ],
      incompletoLive: true,
    });
    carga.live.coberturaIncompleta = true;
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de: "2026-12-03", ate: "2026-12-04", comparar: true, serieDiaria: true }, carga, Date.parse("2026-12-04T18:00:00.000Z"));
    ok("11: provisório atual usa só o período atual", r.saida.provisorio.lucro === 10 && r.saida.provisorio.incompleto === false);
    ok("11: incompleto do anterior não marca o atual", r.saida.incompletoLive === false && r.saida.incompleto === false);
    ok("11: cobertura da conta avisa sem contaminar o recorte", r.saida.avisos.some((a) => a.includes("Cobertura LIVE da conta")));
    const ponto = r.saida.serie.pontos.find((p) => p.dia === "2026-12-03");
    ok("11: série atual mantém lucroProvisorio", ponto.lucroProvisorio === 10 && ponto.lucro === null);
    ok("11: frescor LIVE usa a data do pedido atual", r.saida.frescor.liveAtualizadoEm === "2026-12-03T08:00:00-03:00");
  }

  // ── 12. Alteração recente só avisa dentro da janela pedida ───────────────
  {
    const cargaAnterior = montarCarga({
      de: "2026-12-03",
      ate: "2026-12-04",
      diasPorFonte: { "2026-12-03": "central", "2026-12-04": "central" },
      pedidos: [
        pedido({ data: "2026-12-03", valor: 100, resultado: 20, fonte: "central", alteracaoRecente: { status: "cancelled" } }),
        pedido({ data: "2026-12-04", valor: 50, resultado: 10, fonte: "central" }),
      ],
    });
    const anterior = await exec(TOOL_RESUMO, { cliente: "cli-live", de: "2026-12-04", ate: "2026-12-04", comparar: false }, cargaAnterior, Date.parse("2026-12-04T18:00:00.000Z"));
    ok("12: alteração fora da janela não vira aviso", !anterior.saida.avisos.some((a) => a.includes("alteração recente")));

    const cargaAtual = montarCarga({
      de: "2026-12-04",
      ate: "2026-12-04",
      diasPorFonte: { "2026-12-04": "central" },
      pedidos: [
        pedido({ data: "2026-12-04", valor: 50, resultado: 10, fonte: "central", alteracaoRecente: { status: "cancelled" } }),
      ],
    });
    const atual = await exec(TOOL_RESUMO, { cliente: "cli-live", de: "2026-12-04", ate: "2026-12-04", comparar: false }, cargaAtual, Date.parse("2026-12-04T18:00:00.000Z"));
    ok("12: aviso da janela diz qual status mudou", atual.saida.avisos.some((a) => a.includes("alteração recente") && a.includes("cancelled") && a.includes("valores oficiais foram mantidos")));
  }

  // ── 13. Qualidade LIVE conta cancelados, mas venda/lucro excluem ─────────
  {
    const de = "2026-12-03";
    const carga = montarCarga({
      de,
      ate: "2026-12-04",
      diasPorFonte: { "2026-12-03": "central_live", "2026-12-04": "central_live" },
      pedidos: [
        pedido({ data: "2026-12-03", valor: 50, resultado: 10, fonte: "central_live", rowId: -814, liveQualidade: "provisorio" }),
        pedido({ data: "2026-12-04", valor: 40, resultado: null, fonte: "central_live", rowId: -815, status: "cancelado", liveQualidade: "incompleto" }),
      ],
      incompletoLive: true,
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: "2026-12-04", comparar: false }, carga, Date.parse("2026-12-04T18:00:00.000Z"));
    ok("13: conta todos os LIVE por qualidade", r.saida.provisorio.pedidos === 2
      && r.saida.provisorio.qualidade.provisorio === 1 && r.saida.provisorio.qualidade.incompleto === 1);
    ok("13: venda/lucro excluem o cancelado", r.saida.provisorio.vendas === 1 && r.saida.provisorio.lucro === 10 && r.saida.provisorio.cancelados === 1);
    ok("13: aviso mostra contagem por qualidade", r.saida.avisos.some((a) => a.includes("1 provisório") && a.includes("1 incompleto")));
  }

  // ── 14. Confiança parcial com número não é lucro provisório completo ──────
  {
    const de = "2026-12-03";
    const carga = montarCarga({
      de,
      ate: de,
      diasPorFonte: { "2026-12-03": "central" },
      pedidos: [
        pedido({ data: de, valor: 100, resultado: 20, fonte: "central" }),
        pedido({ data: de, valor: 150, resultado: 30, fonte: "central_live", rowId: -816, liveQualidade: "incompleto", confianca: "parcial" }),
      ],
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: de, comparar: false, serieDiaria: true }, carga);
    ok("14: lucro oficial preservado", r.saida.totais.lucro === 20);
    ok("14: LIVE parcial com número não vira lucro completo", r.saida.provisorio.lucro === null && r.saida.provisorio.incompleto === true);
    ok("14: incompleto sinalizado no resumo e na série", r.saida.incompletoLive === true
      && r.saida.serie.pontos.find((p) => p.dia === de).lucroProvisorio === null);
  }

  // ── 15. Cobertura incompleta da conta torna o recorte provisório ─────────
  {
    const de = "2026-12-03";
    const carga = montarCarga({
      de,
      ate: de,
      diasPorFonte: { "2026-12-03": "central_live" },
      pedidos: [
        pedido({ data: de, valor: 90, resultado: 20, fonte: "central_live", rowId: -820, liveQualidade: "provisorio" }),
      ],
      live: { disponivel: true, pedidosLive: 1, alteracoesRecentes: 0, incorporadosForaDoRecorte: 0, ultimaAtualizacao: "2026-12-03T11:58:00.000Z", ultimoPedidoEm: "2026-12-03T11:57:00.000Z", coberturaIncompleta: true },
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: de, comparar: false, serieDiaria: true }, carga);
    ok("15: pedido calculável continua provisório", r.saida.provisorio && r.saida.provisorio.pedidos === 1);
    ok("15: cobertura da conta não anula lucro calculável", r.saida.provisorio.lucro === 20
      && r.saida.provisorio.incompleto === false && r.saida.incompletoLive === false);
    ok("15: flag da conta vira aviso separado", r.saida.avisos.some((a) => a.includes("Cobertura LIVE da conta") && a.includes("sem data")));
    const ponto15 = r.saida.serie.pontos.find((p) => p.dia === de);
    ok("15: série mantém lucro provisório calculável", ponto15.lucroProvisorio === 20 && !ponto15.provisorioIncompleto);
  }

  // ── 16. Comparação de lucro usa só oficial dos dois lados ────────────────
  {
    const carga = montarCarga({
      de: "2026-12-01",
      ate: "2026-12-04",
      diasPorFonte: {
        "2026-12-01": "central",
        "2026-12-02": "central",
        "2026-12-03": "central",
        "2026-12-04": "central_live",
      },
      pedidos: [
        pedido({ data: "2026-12-01", valor: 50, resultado: 10, fonte: "central" }),
        pedido({ data: "2026-12-03", valor: 100, resultado: 20, fonte: "central" }),
        pedido({ data: "2026-12-04", valor: 150, resultado: 30, fonte: "central_live", rowId: -821, liveQualidade: "provisorio" }),
      ],
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de: "2026-12-03", ate: "2026-12-04", comparar: true }, carga, Date.parse("2026-12-04T18:00:00.000Z"));
    ok("16: variação de lucro ignora o LIVE", r.saida.variacao.lucroPct === 100 && r.saida.anterior.lucro === 10);
    ok("16: margem compara só oficial", r.saida.variacao.margemPp !== null);
  }

  // ── 17. Série de 62 dias oficiais sobrevive ao teto de 8 KB ──────────────
  {
    const de = "2026-10-04";
    const ate = "2026-12-04";
    const dados = Object.fromEntries(listarDias(de, ate).map((dia) => [dia, "central"]));
    const carga = montarCarga({
      de,
      ate,
      diasPorFonte: dados,
      pedidos: [
        pedido({ data: "2026-10-04", valor: 100, resultado: 20, fonte: "central" }),
        pedido({ data: "2026-12-04", valor: 150, resultado: 30, fonte: "central" }),
      ],
    });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate, comparar: false, serieDiaria: true }, carga, Date.parse("2026-12-04T18:00:00.000Z"));
    const limitada = saida.limitar(r.saida);
    ok("17: 62 dias cabem no teto de 8 KB", saida.bytesJson(limitada) <= 8000 && limitada.truncado !== true);
    ok("17: todos os 62 dias permanecem", limitada.serie && limitada.serie.pontos.length === 62);
    ok("17: dia mais recente não é cortado", limitada.serie.pontos.some((p) => p.dia === "2026-12-04"));
    const semLive = limitada.serie.pontos.find((p) => p.dia === "2026-12-04");
    ok("17: ponto sem LIVE é compacto", !Object.prototype.hasOwnProperty.call(semLive, "lucroProvisorio")
      && !Object.prototype.hasOwnProperty.call(semLive, "provisorio"));
  }

  // ── 8. Saída continua limitada a 8 KB ────────────────────────────────────
  {
    const de = "2026-01-01";
    const pedidos = [];
    for (let i = 1; i <= 31; i += 1) {
      const dia = `2026-01-${String(i).padStart(2, "0")}`;
      pedidos.push(pedido({ data: dia, valor: 10, resultado: 2, fonte: "central", itens: [item(`MLB-${i}`, 1, 10, 2)] }));
    }
    const carga = montarCarga({ de, ate: "2026-01-31", diasPorFonte: Object.fromEntries(listarDias(de, "2026-01-31").map((d) => [d, "central"])), pedidos });
    const r = await exec(TOOL_RESUMO, { cliente: "cli-live", de, ate: "2026-01-31", comparar: false, serieDiaria: true }, carga);
    ok("8: saída ≤ 8000 bytes", Buffer.byteLength(JSON.stringify(r.saida), "utf8") <= 8000);
  }

  console.log(`\nchatIaToolsVendasLive: ${checks} checks ok`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
