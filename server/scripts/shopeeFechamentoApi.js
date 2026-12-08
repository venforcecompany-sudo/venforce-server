#!/usr/bin/env node
// Fechamento financeiro Shopee via API — CLI. SOMENTE LEITURA (banco e Shopee).
//
// 1) Extração real + cálculo (Shell do serviço no Render, onde estão as ENV):
//    node scripts/shopeeFechamentoApi.js --cliente <slug> --conta <id> --periodo 2026-11|ultimos30 [--saida ./out]
//      (ou --de YYYY-MM-DD --ate YYYY-MM-DD; --retomar snapshot.json reaproveita pedidos já completos)
//      [--ads 1234,56] [--venforce 0] [--affiliates 0] [--full 0]
//    Grava em --saida: snapshot-<conta>-<periodo>.json (cru), resultado-...json e .xlsx.
//
// 2) Sonda de contrato (amostra pequena; não serve como fechamento):
//    node scripts/shopeeFechamentoApi.js --sonda --cliente <slug> --conta <id> --periodo 2026-11 [--amostra 5]
//    Imprime só NOMES/TIPOS dos campos recebidos (sem valores, sem tokens).
//
// 3) Recalcular offline um snapshot já extraído (sem banco, sem Shopee):
//    node scripts/shopeeFechamentoApi.js --snapshot snap.json --custos base.xlsx [--ads ...] [--saida ./out]
const fs = require("fs");
const path = require("path");

function args(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[(i += 1)] : true;
    out[k] = v;
  }
  return out;
}

function tipos(obj, prefixo = "", out = {}) {
  if (Array.isArray(obj)) {
    out[prefixo || "(raiz)"] = `array(${obj.length})`;
    if (obj.length && typeof obj[0] === "object") tipos(obj[0], `${prefixo}[]`, out);
    return out;
  }
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      const chave = prefixo ? `${prefixo}.${k}` : k;
      if (v && typeof v === "object") tipos(v, chave, out);
      else out[chave] = v === null ? "null" : typeof v;
    }
  }
  return out;
}

function escreverSaida(dir, nome, conteudo) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, nome);
  fs.writeFileSync(p, conteudo);
  return p;
}

function resumo(r) {
  const s = r.summary;
  return {
    competencia: s.competencia,
    app: s.app,
    versaoCalculo: s.versaoCalculo,
    cobertura: s.cobertura,
    repasseLiquidado: s.repasseLiquidadoTotal,
    repassePrevisto: s.repassePrevistoTotal,
    pedidos: s.ordersTotalCount,
    receitaBruta: s.grossRevenueTotal,
    liquido: s.paidRevenueTotal,
    confiancaLiquido: s.netRevenueConfidence,
    evidencia: s.netRevenueEvidence,
    cmv: s.cmvTotal,
    imposto: s.taxValueTotal,
    lc: s.contributionProfitTotal,
    mc: s.contributionMarginCalculated,
    cobertura: s.calculatedCoveragePercent,
    resultadoFinal: s.finalResult,
    pendenciasBloqueantes: s.pendenciasBloqueantes,
    pendenciasPorCodigo: r.pendencias.reduce((acc, p) => ({ ...acc, [p.codigo]: (acc[p.codigo] || 0) + 1 }), {}),
  };
}

async function offline(a) {
  const { calcularFechamentoShopeeApi } = require("../services/shopee/fechamento/calculoFinanceiroShopee");
  const { gerarExcelBuffer } = require("../services/shopee/fechamento/exportarExcelShopee");
  const { buildShopeeCostMap } = require("../services/fechamentoFinanceiro/shopeePerformanceService");
  const { parseShopeeCostSpreadsheet } = require("../utils/excelUtils");
  const snapshot = JSON.parse(fs.readFileSync(a.snapshot, "utf8"));
  const costMap = a.custos ? buildShopeeCostMap(parseShopeeCostSpreadsheet(fs.readFileSync(a.custos))) : null;
  const r = calcularFechamentoShopeeApi({
    snapshot,
    costMap,
    ajustes: { ads: a.ads, venforce: a.venforce, affiliates: a.affiliates, fullCost: a.full },
  });
  console.log(JSON.stringify(resumo(r), null, 2));
  if (a.saida) {
    const base = `offline-${snapshot.conta ? snapshot.conta.id : "x"}-${snapshot.competencia}`;
    console.log(escreverSaida(a.saida, `${base}.xlsx`, gerarExcelBuffer(r)));
    console.log(escreverSaida(a.saida, `${base}.json`, JSON.stringify(r, null, 2)));
  }
}

async function online(a) {
  const svc = require("../services/shopee/fechamento/fechamentoShopeeApiService");
    const params = { clienteSlugRaw: a.cliente, clienteContaIdRaw: a.conta, periodoRaw: a.periodo, deRaw: a.de, ateRaw: a.ate };

  const status = await svc.obterStatusFechamentoShopeeApi(params);
  console.log("status:", JSON.stringify({ app: status.app, grant: status.grant, base: status.base, pronto: status.pronto }));

  if (a.sonda) {
    const amostra = Number(a.amostra) > 0 ? Number(a.amostra) : 5;
    const r = await svc.gerarFechamentoShopeeApi({ ...params, incluirExcel: false, incluirSnapshot: true, limitePedidos: amostra });
    const snap = r.snapshot;
    const campos = {};
    for (const p of snap.pedidos) {
      for (const [k, t] of Object.entries(tipos({ detalhe: p.detalhe, escrow: p.escrow }))) {
        campos[k] = campos[k] || {};
        campos[k][t] = (campos[k][t] || 0) + 1;
      }
    }
    console.log(JSON.stringify({
      app: snap.app,
      periodo: snap.periodo,
      cobertura: snap.cobertura,
      amostra: snap.amostra,
      pedidosNaAmostra: snap.pedidos.length,
      comEscrow: snap.pedidos.filter((p) => p.escrow).length,
      origemEscrow: snap.pedidos.reduce((acc, p) => ({ ...acc, [p.escrowOrigem || "nenhum"]: (acc[p.escrowOrigem || "nenhum"] || 0) + 1 }), {}),
      liberacoes: { disponivel: snap.liberacoes.disponivel, quantidade: Object.keys(snap.liberacoes.liberacoes || {}).length, erro: snap.liberacoes.erro || null },
      erros: snap.erros,
      avisos: snap.avisos,
      campos,
    }, null, 2));
    return;
  }

  const r = await svc.gerarFechamentoShopeeApi({
    ...params,
    ajustesRaw: { ads: a.ads, venforce: a.venforce, affiliates: a.affiliates, fullCost: a.full },
    incluirExcel: true,
    incluirSnapshot: true,
    snapshotAnterior: a.retomar ? JSON.parse(fs.readFileSync(a.retomar, "utf8")) : null,
  });
  console.log(JSON.stringify(resumo(r), null, 2));
  const dir = a.saida || ".";
  const base = `${r.conta.id}-${r.periodo.chave}`;
  console.log(escreverSaida(dir, `snapshot-${base}.json`, JSON.stringify(r.snapshot)));
  console.log(escreverSaida(dir, `fechamento-shopee-api-${base}.xlsx`, Buffer.from(r.excelBase64, "base64")));
  const { snapshot, excelBase64, ...semPesados } = r;
  console.log(escreverSaida(dir, `resultado-${base}.json`, JSON.stringify(semPesados, null, 2)));
}

async function main() {
  const a = args(process.argv);
  if (a.snapshot) return offline(a);
  if (!a.cliente || !a.conta || !(a.periodo || (a.de && a.ate))) {
    console.error("Uso: --cliente <slug> --conta <id> --periodo YYYY-MM [--sonda] | --snapshot arq.json [--custos base.xlsx]");
    process.exit(2);
  }
  return online(a);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("ERRO:", err && err.code, err && err.message, err && err.detalhe ? JSON.stringify(err.detalhe) : "");
    process.exit(1);
  });
