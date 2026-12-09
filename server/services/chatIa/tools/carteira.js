// server/services/chatIa/tools/carteira.js
//
// Tool de CARTEIRA do Chat de IA: resumo por cliente de uma competência, com
// variação vs. a competência imediatamente anterior. Escopo "carteira": o
// executor já entrega a lista de clientes autorizada (interseção Painel ∩
// carteira global ou, com CHAT_IA_CLIENTES_GLOBAIS ligada, todos os clientes
// ativos) — esta tool usa SÓ esses ids e NUNCA resolve escopo de
// novo (nada de painelContasService.listar/resolverEscopoPainel aqui).
//
// Fonte: leitura em LOTE (número fixo de queries, independente do tamanho da
// carteira) de `cliente_360_resumos_mensais` (snapshot mensal do Cliente 360)
// e `central_vendas_imports` (número oficial da Central por conta). O snapshot
// é a fonte primária; quando ele falta para um cliente, o import da Central da
// competência é usado como fallback. `fonte`/`avisos` dizem de onde veio cada
// número — nunca misturar as duas fontes em silêncio (relatório §4 item 14).

const repoPadrao = require("../../painelContas/painelContasRepository");
const { deriveResumo } = require("../../painelContas/painelContasMetricas");
const { variacaoResumo } = require("../../painelContas/painelContasVariacao");
const { selecionarMelhorImportPorCompetencia } = require("../../centralVendas/centralVendasRepository");
const { numeroOuNull, textoCurto } = require("../saida");
const { clientesGlobaisAtivo } = require("../autorizacaoChat");

const ORDENACOES = new Set(["faturamento", "queda_faturamento", "queda_lucro", "atencao"]);
const LIMITE_PADRAO = 15;
const LIMITE_MAX = 50;

function round2(valor) {
  if (valor === null || valor === undefined) return null;
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : null;
}

// Competência anterior (YYYY-MM). Mesma aritmética do Painel
// (painelContasService.competenciaAnterior) — nunca "o mês mais recente".
function competenciaAnterior(competencia) {
  const [ano, mes] = String(competencia).split("-").map(Number);
  const d = new Date(Date.UTC(ano, mes - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function inicioDaCompetencia(competencia) {
  return `${competencia}-01`;
}

// Agrega os imports da competência por CLIENTE (soma só das contas com import
// escolhido pela mesma regra M4 da Central). Devolve resumo no mesmo formato
// de deriveResumo (mc em fração 0-1).
function agregarImportsPorCliente(importRows, contaParaCliente, competencia) {
  const segmentStart = inicioDaCompetencia(competencia);
  const porConta = new Map();
  for (const row of importRows || []) {
    const contaId = Number(row.cliente_conta_id);
    if (!Number.isInteger(contaId)) continue;
    if (!porConta.has(contaId)) porConta.set(contaId, []);
    porConta.get(contaId).push(row);
  }

  const acumulado = new Map();
  for (const [contaId, rows] of porConta.entries()) {
    const clienteId = contaParaCliente.get(contaId);
    if (!clienteId) continue;
    const imp = selecionarMelhorImportPorCompetencia(rows, { segmentStart, segmentEnd: segmentStart });
    if (!imp) continue;
    const acc = acumulado.get(clienteId) || { fat: null, lc: null, base: null, completo: true };
    const fat = numeroOuNull(imp.faturamento);
    const lc = numeroOuNull(imp.lucro_contribuicao);
    const base = numeroOuNull(imp.faturamento_com_custo);
    if (fat !== null) acc.fat = (acc.fat ?? 0) + fat;
    if (lc !== null) acc.lc = (acc.lc ?? 0) + lc;
    if (base !== null) acc.base = (acc.base ?? 0) + base;
    if (imp.completeness_status && imp.completeness_status !== "complete") acc.completo = false;
    acumulado.set(clienteId, acc);
  }

  const resumos = new Map();
  for (const [clienteId, acc] of acumulado.entries()) {
    const fat = acc.fat === null ? null : round2(acc.fat);
    const lc = acc.lc === null ? null : round2(acc.lc);
    const mc = lc !== null && acc.base !== null && acc.base > 0 ? round2(lc / acc.base) : null;
    resumos.set(clienteId, { resumo: { fat, lc, mc, ads: null, acos: null, tacos: null, com: null, atv: null, nps: null }, completo: acc.completo });
  }
  return resumos;
}

// `null` de verdade não pode virar atenção falsa: só é atenção quando há um
// sinal concreto (sem dado, margem negativa ou queda forte no mês).
function calcularAtencao(resumo, varFatPct, varLucroPct) {
  if (!resumo || resumo.fat === null) return true;
  if (resumo.mc !== null && resumo.mc < 0) return true;
  if (varFatPct !== null && varFatPct <= -20) return true;
  if (varLucroPct !== null && varLucroPct <= -20) return true;
  return false;
}

function ordenarClientes(lista, ordenarPor) {
  const porFaturamento = (a, b) => (b.faturamento ?? -Infinity) - (a.faturamento ?? -Infinity);
  const porVar = (campo) => (a, b) => (a[campo] ?? Infinity) - (b[campo] ?? Infinity) || porFaturamento(a, b);
  if (ordenarPor === "queda_faturamento") return lista.sort(porVar("varFaturamentoPct"));
  if (ordenarPor === "queda_lucro") return lista.sort(porVar("varLucroPct"));
  if (ordenarPor === "atencao") {
    return lista.sort(
      (a, b) => (b.precisaAtencao ? 1 : 0) - (a.precisaAtencao ? 1 : 0)
        || (a.varFaturamentoPct ?? Infinity) - (b.varFaturamentoPct ?? Infinity)
        || porFaturamento(a, b)
    );
  }
  return lista.sort(porFaturamento);
}

async function executarCarteira({ args, carteira }, deps) {
  const competencia = String(args.competencia);
  const compAnterior = competenciaAnterior(competencia);
  const ordenarPor = ORDENACOES.has(args.ordenarPor) ? args.ordenarPor : "faturamento";
  const limite = Number.isInteger(args.limite) ? Math.min(Math.max(args.limite, 1), LIMITE_MAX) : LIMITE_PADRAO;
  const consultadoEm = new Date().toISOString();

  const clientes = Array.isArray(carteira) ? carteira : [];
  if (!clientes.length) {
    return {
      competencia,
      totalClientes: 0,
      clientes: [],
      semDados: 0,
      avisos: [clientesGlobaisAtivo() ? "Nenhum cliente ativo disponível para consulta." : "Sua carteira está vazia."],
      frescor: { consultadoEm, competencia, fonte: "cliente_360_resumos_mensais + central_vendas_imports" },
    };
  }

  const repo = deps.painelRepo || repoPadrao;
  const ids = clientes.map((c) => Number(c.id)).filter((n) => Number.isInteger(n) && n > 0);

  // Número FIXO de queries em lote (2 snapshots + 1 contas + 2 imports).
  const [snapshotsAtual, snapshotsAnterior, contasRows] = await Promise.all([
    repo.listarResumosDaCompetencia(ids, competencia),
    repo.listarResumosDaCompetencia(ids, compAnterior),
    repo.listarContasDeClientes(ids),
  ]);

  const contaParaCliente = new Map();
  const contaIds = [];
  for (const row of contasRows || []) {
    if (row.ativo === false) continue; // conta inativa fora do consolidado (Painel)
    const contaId = Number(row.id);
    if (!Number.isInteger(contaId)) continue;
    contaParaCliente.set(contaId, Number(row.cliente_id));
    contaIds.push(contaId);
  }

  const [importsAtual, importsAnterior] = await Promise.all([
    contaIds.length ? repo.listarImportsDaCompetencia(contaIds, competencia) : [],
    contaIds.length ? repo.listarImportsDaCompetencia(contaIds, compAnterior) : [],
  ]);

  const snapAtualPorCliente = new Map((snapshotsAtual || []).map((r) => [Number(r.clienteId), r]));
  const snapAnteriorPorCliente = new Map((snapshotsAnterior || []).map((r) => [Number(r.clienteId), r]));
  const importAtualPorCliente = agregarImportsPorCliente(importsAtual, contaParaCliente, competencia);
  const importAnteriorPorCliente = agregarImportsPorCliente(importsAnterior, contaParaCliente, compAnterior);

  let usouImport = 0;
  let algumImportIncompleto = false;

  const montados = clientes.map((c) => {
    const id = Number(c.id);
    const snapAtual = snapAtualPorCliente.get(id) || null;
    const snapAnterior = snapAnteriorPorCliente.get(id) || null;

    let atual = null;
    let fonte = null;
    if (snapAtual) {
      atual = deriveResumo(snapAtual);
      fonte = "snapshot_cliente_360";
    } else {
      const doImport = importAtualPorCliente.get(id) || null;
      if (doImport) {
        atual = doImport.resumo;
        fonte = "import_central";
        usouImport += 1;
        if (doImport.completo === false) algumImportIncompleto = true;
      }
    }

    let anterior = null;
    if (snapAnterior) {
      anterior = deriveResumo(snapAnterior);
    } else {
      const doImport = importAnteriorPorCliente.get(id) || null;
      if (doImport) anterior = doImport.resumo;
    }

    const variacao = atual && anterior ? variacaoResumo(anterior, atual) : null;
    const varFatPct = variacao && variacao.fat.pct !== null ? round2(variacao.fat.pct * 100) : null;
    const varLucroPct = variacao && variacao.lc.pct !== null ? round2(variacao.lc.pct * 100) : null;
    const margemPct = atual && atual.mc !== null ? round2(atual.mc * 100) : null;
    const faturamento = atual ? numeroOuNull(atual.fat, 2) : null;

    return {
      cliente: c.slug,
      nome: textoCurto(c.nome, 120),
      faturamento,
      lucroContribuicao: atual ? numeroOuNull(atual.lc, 2) : null,
      margemPct,
      varFaturamentoPct: varFatPct,
      varLucroPct,
      precisaAtencao: calcularAtencao(atual, varFatPct, varLucroPct),
      fonte,
    };
  });

  ordenarClientes(montados, ordenarPor);
  const semDados = montados.filter((c) => c.faturamento === null).length;

  const avisos = [];
  if (semDados > 0) avisos.push(`${semDados} cliente(s) sem dados nesta competência (${competencia}).`);
  if (usouImport > 0) avisos.push(`${usouImport} cliente(s) sem snapshot mensal usaram o import da Central como fonte.`);
  if (algumImportIncompleto) avisos.push("Há import(s) da Central com completude parcial nesta competência.");
  avisos.push("Snapshot mensal do Cliente 360; o import da Central é a fonte oficial por conta quando o snapshot falta.");
  const exibidos = montados.slice(0, limite);
  if (montados.length > exibidos.length) avisos.push(`Exibindo ${exibidos.length} de ${montados.length} clientes (limite ${limite}).`);

  return {
    competencia,
    totalClientes: montados.length,
    clientes: exibidos,
    semDados,
    avisos,
    frescor: {
      consultadoEm,
      competencia,
      competenciaAnterior: compAnterior,
      fonte: "cliente_360_resumos_mensais + central_vendas_imports",
    },
  };
}

module.exports = [
  {
    nome: "carteira_resumo",
    descricao:
      "Resumo dos clientes que você pode consultar em uma competência (YYYY-MM): faturamento, lucro de contribuição, margem, variação vs. mês anterior e quem precisa de atenção. "
      + "Fonte: snapshot mensal do Cliente 360 (cliente_360_resumos_mensais) e, quando faltar, o import oficial da Central de Vendas. "
      + "Leitura em lote; devolve no máximo 50 clientes. null = dado ausente (nunca 0).",
    escopo: "carteira",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        competencia: {
          type: "string",
          pattern: "^\\d{4}-(0[1-9]|1[0-2])$",
          minLength: 7,
          maxLength: 7,
          description: "competência no formato YYYY-MM",
        },
        ordenarPor: {
          type: "string",
          enum: ["faturamento", "queda_faturamento", "queda_lucro", "atencao"],
          description: "critério de ordenação (padrão: faturamento)",
        },
        limite: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "quantos clientes devolver (padrão 15, máximo 50)",
        },
      },
      required: ["competencia"],
    },
    executar: executarCarteira,
  },
];
