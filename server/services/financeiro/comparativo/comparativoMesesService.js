// server/services/financeiro/comparativo/comparativoMesesService.js
//
// Serviço do comparativo de meses (contrato 2): resolve cliente/conta/período,
// lê os fechamentos salvos (sem DDL, sem escrita), calcula indicadores,
// variações, período completo, produtos e avisos — o CÓDIGO calcula; a IA só
// redige. Devolve também o texto determinístico e o retrato do cliente.

const pool = require("../../../config/database");
const {
  resolverClientePorIdOuSlug,
  obterConta,
  sanitizarConta,
} = require("../../clienteContas/clienteContaService");
const { resolverContaObrigatoria, selecionarFechamentoDoPeriodo } = require("../../financeiroVisaoService");
const { exigirCompetencia, normalizarCompetencia } = require("../../../utils/competenciaCanonica");
const { normalizarMarketplace, marketplaceDoPayload } = require("../../../utils/vinculoFechamento");
const { round2 } = require("../../../utils/numberUtils");
const comparativoRepository = require("./comparativoRepository");
const {
  INDICADORES,
  extrairIndicadores,
  valoresVazios,
  variacoesVazias,
  todasVariacoes,
} = require("./comparativoIndicadores");
const { compararProdutos } = require("./comparativoProdutos");
const { blocoDeDados, montarTextoComparativo, rotuloDaCompetencia } = require("./comparativoTexto");
const { montarRetrato } = require("./comparativoRetrato");

const MARKETPLACES_SUPORTADOS = new Set(["meli", "shopee"]);
const CODIGO_MOTIVO_INDISPONIVEL = "Não disponível nos fechamentos salvos desta conta.";
const MESES_PERMITIDOS = new Set(["3", "6", "12"]);
const TIMEZONE = "America/Sao_Paulo";

function criarErroHttp(statusCode, mensagem, code) {
  const err = new Error(mensagem);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

function resolverMeses(raw) {
  if (raw === undefined || raw === null) return 6;
  if (typeof raw === "string" && raw.trim() === "") return 6;
  let texto;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw criarErroHttp(400, "meses deve ser 3, 6 ou 12.", "MESES_INVALIDO");
    texto = String(raw);
  } else if (typeof raw === "string") {
    texto = raw.trim();
  } else {
    throw criarErroHttp(400, "meses deve ser 3, 6 ou 12.", "MESES_INVALIDO");
  }
  if (!MESES_PERMITIDOS.has(texto)) {
    throw criarErroHttp(400, "meses deve ser 3, 6 ou 12.", "MESES_INVALIDO");
  }
  return Number(texto);
}

function somarMeses(competencia, delta) {
  const [ano, mes] = competencia.split("-").map(Number);
  const indice = ano * 12 + (mes - 1) + delta;
  const anoFinal = Math.floor(indice / 12);
  const mesFinal = ((indice % 12) + 12) % 12 + 1;
  return `${anoFinal}-${String(mesFinal).padStart(2, "0")}`;
}

function montarJanela(competencia, meses) {
  const de = somarMeses(competencia, -(meses - 1));
  const competencias = [];
  for (let i = 0; i < meses; i += 1) competencias.push(somarMeses(de, i));
  return { de, ate: competencia, competencias };
}

function obterAgora(deps) {
  const bruto = typeof deps.agora === "function" ? deps.agora() : deps.agora;
  const data = bruto instanceof Date ? bruto : new Date(bruto);
  return Number.isNaN(data.getTime()) ? new Date() : data;
}

function competenciaAtualSaoPaulo(agora) {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(agora);
  const ano = partes.find((p) => p.type === "year")?.value;
  const mes = partes.find((p) => p.type === "month")?.value;
  return ano && mes ? `${ano}-${mes}` : null;
}

function isoDeCreatedAt(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  return String(v);
}

function idNumerico(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
}

function marketplaceDaLinha(row) {
  if (!row || typeof row !== "object") return null;
  if (row.marketplace_payload !== undefined) return normalizarMarketplace(row.marketplace_payload);
  if (row.payload_json) return marketplaceDoPayload(row.payload_json);
  return null;
}

function resumoDaLinha(row) {
  const summary = row.summary !== undefined ? row.summary : row.payload_json?.summary ?? null;
  const metadados = row.metadados !== undefined ? row.metadados : row.payload_json?.metadados ?? null;
  const linhasCompletas =
    row.linhas_completas !== undefined
      ? row.linhas_completas === true || row.linhas_completas === "true"
      : row.payload_json?.detailedRowsCompletas === true;
  return { summary, metadados, linhasCompletas };
}

function periodosUnicos(meses, filtro) {
  const out = [];
  for (const m of meses) {
    if (filtro(m) && !out.includes(m.periodo)) out.push(m.periodo);
  }
  return out;
}

function montarAvisos(estado) {
  const {
    meses,
    fechados,
    semFechamento,
    versoesMultiplas,
    legados,
    incompativeis,
    semCusto,
    adsNaoInformado,
    coberturaDiferente,
    fonteDiferente,
    metodologiaDiferente,
    resultadoProvisorio,
    financeiroPendente,
    mesEmAndamento,
    produtosIncompleto,
  } = estado;
  const avisos = [];
  if (semFechamento.length) {
    avisos.push({
      codigo: "MESES_SEM_FECHAMENTO",
      mensagem: `Meses sem fechamento salvo: ${semFechamento.join(", ")}.`,
      periodos: semFechamento,
    });
  }
  if (versoesMultiplas.length) {
    avisos.push({
      codigo: "VERSOES_MULTIPLAS",
      mensagem: "Há mais de uma versão de fechamento no mesmo mês; foi usada a publicada mais recente (ou a mais recente).",
      periodos: versoesMultiplas,
    });
  }
  if (legados.length) {
    avisos.push({
      codigo: "LEGADO_SEM_CONTA",
      mensagem: "Há fechamento antigo sem conta registrada no período; ele não foi usado nos números.",
      periodos: legados,
    });
  }
  if (incompativeis.length) {
    avisos.push({
      codigo: "DOCUMENTO_INCOMPATIVEL",
      mensagem: "Há documento de outro marketplace gravado nesta conta; ele foi ignorado.",
      periodos: incompativeis,
    });
  }
  if (semCusto.length) {
    avisos.push({
      codigo: "SEM_CUSTO_CALCULAVEL",
      mensagem: `Sem base de custo calculável em ${semCusto.join(", ")}; LC, MC e resultado final ficaram indisponíveis.`,
      periodos: semCusto,
    });
  }
  if (adsNaoInformado.length) {
    avisos.push({
      codigo: "ADS_NAO_INFORMADO",
      mensagem: `O investimento em ADS não foi informado em ${adsNaoInformado.join(", ")}; ADS, TACoS e TACoX ficaram indisponíveis.`,
      periodos: adsNaoInformado,
    });
  }
  if (coberturaDiferente) {
    avisos.push({
      codigo: "COBERTURA_DIFERENTE",
      mensagem: `A cobertura de custo varia mais de 5 p.p. entre os meses (mínimo ${coberturaDiferente.min} em ${coberturaDiferente.periodoMin}, máximo ${coberturaDiferente.max} em ${coberturaDiferente.periodoMax}).`,
      periodos: coberturaDiferente.periodos,
    });
  }
  if (fonteDiferente) {
    avisos.push({
      codigo: "FONTE_DIFERENTE",
      mensagem:
        "Os meses foram apurados por fontes de vendas diferentes (API e planilha)." +
        (fonteDiferente.semFonte.length
          ? ` Fonte de vendas não informada em: ${fonteDiferente.semFonte.join(", ")}.`
          : ""),
      periodos: fonteDiferente.periodos,
    });
  }
  if (metodologiaDiferente) {
    avisos.push({
      codigo: "METODOLOGIA_DIFERENTE",
      mensagem: "Os meses usam metodologias de cálculo diferentes.",
      periodos: metodologiaDiferente,
    });
  }
  if (resultadoProvisorio.length) {
    avisos.push({
      codigo: "RESULTADO_PROVISORIO",
      mensagem: `Resultado provisório em ${resultadoProvisorio.join(", ")}.`,
      periodos: resultadoProvisorio,
    });
  }
  if (financeiroPendente.length) {
    avisos.push({
      codigo: "FINANCEIRO_PENDENTE",
      mensagem: `Há financeiro pendente em ${financeiroPendente.join(", ")}; os valores podem mudar.`,
      periodos: financeiroPendente,
    });
  }
  if (mesEmAndamento) {
    avisos.push({
      codigo: "MES_EM_ANDAMENTO",
      mensagem: `O mês atual (${mesEmAndamento}) ainda está em andamento.`,
      periodos: [mesEmAndamento],
    });
  }
  if (produtosIncompleto.length) {
    avisos.push({
      codigo: "PRODUTOS_DETALHE_INCOMPLETO",
      mensagem: "Alguns meses ficaram fora do comparativo de produtos porque o detalhe salvo não está completo.",
      periodos: produtosIncompleto,
    });
  }
  return avisos;
}

async function obterComparativo({ clienteSlugRaw, clienteContaIdRaw, periodoRaw, mesesRaw }, deps = {}) {
  const d = {
    resolverClientePorIdOuSlug,
    obterConta,
    sanitizarConta,
    db: pool,
    agora: () => new Date(),
    ...deps,
  };

  const { cliente, conta } = await resolverContaObrigatoria({ clienteSlugRaw, clienteContaIdRaw }, d);
  const competencia = exigirCompetencia(periodoRaw);
  const mesesQtd = resolverMeses(mesesRaw);

  const marketplaceConta = normalizarMarketplace(conta.marketplace);
  if (!MARKETPLACES_SUPORTADOS.has(marketplaceConta)) {
    throw criarErroHttp(422, "Marketplace não suportado para o comparativo. Use meli ou shopee.", "MARKETPLACE_NAO_SUPORTADO");
  }

  const janela = montarJanela(competencia, mesesQtd);
  const agoraData = obterAgora(d);

  // ── 1. Índice: classifica cada linha em própria / legado / incompatível ──
  const indice = await comparativoRepository.listarIndice(
    { clienteId: cliente.id, clienteContaId: conta.id },
    d.db
  );
  const porCompetencia = new Map();
  const slotDe = (comp) => {
    if (!porCompetencia.has(comp)) {
      porCompetencia.set(comp, { proprias: [], legados: 0, incompativeis: 0 });
    }
    return porCompetencia.get(comp);
  };

  for (const row of Array.isArray(indice) ? indice : []) {
    if (!row || typeof row !== "object") continue;
    if (row.cliente_id != null && Number(row.cliente_id) !== Number(cliente.id)) continue;
    const comp = normalizarCompetencia(row.periodo);
    if (!comp || comp < janela.de || comp > janela.ate) continue;
    const mkDoc = marketplaceDaLinha(row);
    const temConta = row.cliente_conta_id !== null && row.cliente_conta_id !== undefined && String(row.cliente_conta_id).trim() !== "";
    if (!temConta) {
      if (mkDoc && mkDoc !== marketplaceConta) continue;
      slotDe(comp).legados += 1;
      continue;
    }
    if (Number(row.cliente_conta_id) !== Number(conta.id)) continue;
    if (mkDoc && mkDoc !== marketplaceConta) {
      slotDe(comp).incompativeis += 1;
      continue;
    }
    slotDe(comp).proprias.push(row);
  }

  // Escolha do fechamento de cada mês pela MESMA ordem da mesa.
  const escolhidos = new Map();
  for (const comp of janela.competencias) {
    const slot = porCompetencia.get(comp);
    if (!slot || !slot.proprias.length) continue;
    const { entrega, candidatos } = selecionarFechamentoDoPeriodo(slot.proprias, comp, conta.id);
    if (!entrega) continue;
    escolhidos.set(comp, {
      row: entrega,
      versoes: candidatos.length,
      legados: slot.legados,
      incompativeis: slot.incompativeis,
    });
  }

  // ── 2. Escolhidos: summary/metadados/linhas completas ──────────────────
  const idsEscolhidos = [...escolhidos.values()].map((x) => Number(x.row.id)).filter((n) => Number.isFinite(n));
  const resumos = idsEscolhidos.length
    ? await comparativoRepository.carregarEscolhidos(
        { ids: idsEscolhidos, clienteId: cliente.id, clienteContaId: conta.id },
        d.db
      )
    : [];
  const resumoPorId = new Map();
  for (const row of Array.isArray(resumos) ? resumos : []) {
    if (!row || typeof row !== "object") continue;
    const id = Number(row.id);
    if (!idsEscolhidos.includes(id)) continue;
    if (row.cliente_id != null && Number(row.cliente_id) !== Number(cliente.id)) continue;
    if (row.cliente_conta_id != null && Number(row.cliente_conta_id) !== Number(conta.id)) continue;
    if (!resumoPorId.has(id)) resumoPorId.set(id, row);
  }

  // ── 3. Monta os meses da janela (crescente) e os indicadores ───────────
  const estadoMeses = [];
  for (const comp of janela.competencias) {
    const escolha = escolhidos.get(comp) || null;
    const resumo = escolha ? resumoPorId.get(Number(escolha.row.id)) || null : null;
    const slot = porCompetencia.get(comp);
    const legadosSemConta = slot ? slot.legados : 0;
    if (!escolha || !resumo) {
      estadoMeses.push({
        periodo: comp,
        fechado: false,
        entrega: null,
        versoes: 0,
        legadosSemConta,
        incompativeis: slot ? slot.incompativeis : 0,
        valores: valoresVazios(),
      });
      continue;
    }
    const dadosResumo = resumoDaLinha(resumo);
    const indicador = extrairIndicadores(dadosResumo.summary, dadosResumo.metadados);
    estadoMeses.push({
      periodo: comp,
      fechado: true,
      entrega: {
        id: idNumerico(escolha.row.id),
        publicado: escolha.row.publicado === true || escolha.row.status === "publicado",
        status: escolha.row.status ?? null,
        geradoEm: isoDeCreatedAt(escolha.row.created_at),
      },
      versoes: escolha.versoes,
      legadosSemConta,
      incompativeis: escolha.incompativeis,
      linhasCompletas: dadosResumo.linhasCompletas,
      summary: dadosResumo.summary && typeof dadosResumo.summary === "object" ? dadosResumo.summary : {},
      valores: indicador.valores,
      fonteVendas: indicador.fonteVendas,
      metodologia: indicador.metodologia,
      marcas: indicador.marcas,
    });
  }

  const meses = estadoMeses.map((m, i) => {
    const anterior = i > 0 ? estadoMeses[i - 1] : null;
    const variacoes = !m.fechado || !anterior || !anterior.fechado
      ? variacoesVazias()
      : todasVariacoes(anterior.valores, m.valores);
    return {
      periodo: m.periodo,
      rotulo: rotuloDaCompetencia(m.periodo),
      situacao: m.fechado ? "fechado" : "sem_fechamento",
      entrega: m.entrega,
      versoes: m.versoes,
      legadosSemConta: m.legadosSemConta,
      fonteVendas: m.fechado ? m.fonteVendas : null,
      metodologia: m.fechado ? m.metodologia : null,
      valores: m.valores,
      variacoes,
    };
  });

  const fechados = estadoMeses.filter((m) => m.fechado);
  const mesesFechados = fechados.length;

  // Período completo: primeira a última competência FECHADA da janela.
  let periodoCompleto = null;
  if (fechados.length >= 2) {
    const primeiro = fechados[0];
    const ultimo = fechados[fechados.length - 1];
    periodoCompleto = {
      de: primeiro.periodo,
      ate: ultimo.periodo,
      variacoes: todasVariacoes(primeiro.valores, ultimo.valores),
    };
  }

  // ── Produtos: só meses fechados com detalhe completo ──────────────────
  const elegiveis = fechados.filter((m) => m.linhasCompletas === true);
  const mesesFora = fechados
    .filter((m) => m.linhasCompletas !== true)
    .map((m) => ({ periodo: m.periodo, motivo: "O detalhe salvo não está completo." }));

  let produtos;
  if (elegiveis.length >= 2) {
    const primeiro = elegiveis[0];
    const ultimo = elegiveis[elegiveis.length - 1];
    const idsLinhas = [...new Set([Number(primeiro.entrega.id), Number(ultimo.entrega.id)])]
      .filter((n) => Number.isFinite(n))
      .slice(0, 2);
    const linhasRows = idsLinhas.length
      ? await comparativoRepository.carregarLinhas(
          { ids: idsLinhas, clienteId: cliente.id, clienteContaId: conta.id },
          d.db
        )
      : [];
    const linhasPorId = new Map();
    for (const row of Array.isArray(linhasRows) ? linhasRows : []) {
      if (!row || typeof row !== "object") continue;
      const id = Number(row.id);
      if (!idsLinhas.includes(id)) continue;
      if (row.cliente_id != null && Number(row.cliente_id) !== Number(cliente.id)) continue;
      if (row.cliente_conta_id != null && Number(row.cliente_conta_id) !== Number(conta.id)) continue;
      if (!linhasPorId.has(id)) {
        const linhas = Array.isArray(row.linhas)
          ? row.linhas
          : Array.isArray(row.payload_json?.detailedRows)
            ? row.payload_json.detailedRows
            : [];
        linhasPorId.set(id, linhas);
      }
    }
    produtos = compararProdutos({
      de: primeiro.periodo,
      ate: ultimo.periodo,
      linhasDe: linhasPorId.get(Number(primeiro.entrega.id)) || [],
      linhasAte: linhasPorId.get(Number(ultimo.entrega.id)) || [],
      visaoFinanceiraDe: Boolean(primeiro.summary?.visaoFinanceira),
      visaoFinanceiraAte: Boolean(ultimo.summary?.visaoFinanceira),
      mesesFora,
    });
  } else {
    produtos = compararProdutos({
      de: elegiveis[0]?.periodo ?? null,
      ate: elegiveis[elegiveis.length - 1]?.periodo ?? null,
      linhasDe: null,
      linhasAte: null,
      mesesFora,
    });
  }

  // ── Avisos ─────────────────────────────────────────────────────────────
  const semFechamento = estadoMeses.filter((m) => !m.fechado).map((m) => m.periodo);
  const versoesMultiplas = fechados.filter((m) => m.versoes > 1).map((m) => m.periodo);
  const legados = estadoMeses.filter((m) => m.legadosSemConta > 0).map((m) => m.periodo);
  const incompativeis = estadoMeses.filter((m) => (m.incompativeis || 0) > 0).map((m) => m.periodo);
  const semCusto = fechados.filter((m) => m.marcas?.semCustoCalculavel).map((m) => m.periodo);
  const adsNaoInformado = fechados.filter((m) => m.marcas?.adsNaoInformado).map((m) => m.periodo);
  const resultadoProvisorio = fechados.filter((m) => m.marcas?.resultadoProvisorio).map((m) => m.periodo);
  const financeiroPendente = fechados.filter((m) => m.marcas?.financeiroPendente).map((m) => m.periodo);
  const produtosIncompleto = mesesFora.map((m) => m.periodo);

  let coberturaDiferente = null;
  {
    const comCobertura = fechados
      .map((m) => ({ periodo: m.periodo, valor: m.valores.cobertura }))
      .filter((x) => typeof x.valor === "number" && Number.isFinite(x.valor));
    if (comCobertura.length >= 2) {
      let min = comCobertura[0];
      let max = comCobertura[0];
      for (const x of comCobertura) {
        if (x.valor < min.valor) min = x;
        if (x.valor > max.valor) max = x;
      }
      if (round2(max.valor - min.valor) > 5) {
        const periodos = [];
        for (const x of comCobertura) {
          if ((x.valor === min.valor || x.valor === max.valor) && !periodos.includes(x.periodo)) {
            periodos.push(x.periodo);
          }
        }
        coberturaDiferente = { min: min.valor, max: max.valor, periodoMin: min.periodo, periodoMax: max.periodo, periodos };
      }
    }
  }

  let fonteDiferente = null;
  {
    const fontes = new Set(fechados.map((m) => m.fonteVendas));
    if (fontes.has("api") && fontes.has("planilha")) {
      const semFonte = fechados.filter((m) => !m.fonteVendas).map((m) => m.periodo);
      fonteDiferente = { semFonte, periodos: fechados.map((m) => m.periodo) };
    }
  }

  let metodologiaDiferente = null;
  {
    const distintas = new Set(fechados.map((m) => m.metodologia).filter((x) => typeof x === "string" && x));
    if (distintas.size >= 2) metodologiaDiferente = fechados.map((m) => m.periodo);
  }

  const mesCorrente = competenciaAtualSaoPaulo(agoraData);
  const mesEmAndamento = mesCorrente && fechados.some((m) => m.periodo === mesCorrente) ? mesCorrente : null;

  const avisos = montarAvisos({
    fechados,
    semFechamento,
    versoesMultiplas,
    legados,
    incompativeis,
    semCusto,
    adsNaoInformado,
    coberturaDiferente,
    fonteDiferente,
    metodologiaDiferente,
    resultadoProvisorio,
    financeiroPendente,
    mesEmAndamento,
    produtosIncompleto,
  });

  // ── Indicadores disponíveis ────────────────────────────────────────────
  const indicadores = INDICADORES.map((ind) => {
    const disponivel = fechados.some((m) => m.valores[ind.id] !== null);
    return {
      id: ind.id,
      rotulo: ind.rotulo,
      tipo: ind.tipo,
      melhor: ind.melhor,
      disponivel,
      motivo: disponivel ? null : CODIGO_MOTIVO_INDISPONIVEL,
    };
  });

  const contexto = {
    clienteId: cliente.id,
    clienteSlug: cliente.slug,
    clienteNome: cliente.nome,
    clienteContaId: conta.id,
    contaNome: conta.nome,
    marketplace: marketplaceConta,
    periodo: competencia,
    meses: mesesQtd,
    de: janela.de,
    ate: janela.ate,
  };

  const comparativo = {
    contexto,
    indicadores,
    meses,
    mesesFechados,
    periodoCompleto,
    produtos,
    avisos,
    geradoEm: agoraData.toISOString(),
  };

  const texto = montarTextoComparativo(comparativo);
  const retrato = montarRetrato(comparativo, { agora: agoraData });

  return {
    ...comparativo,
    texto,
    retrato,
  };
}

// Competência mais recente com fechamento PRÓPRIO da conta (para o chat IA).
// Legado sem conta e documento de outro marketplace não contam.
async function ultimaCompetenciaFechada({ clienteId, clienteContaId, marketplace } = {}, deps = {}) {
  const db = deps.db || pool;
  const idCliente = Number(clienteId);
  const idConta = Number(clienteContaId);
  if (!Number.isInteger(idCliente) || idCliente <= 0 || !Number.isInteger(idConta) || idConta <= 0) return null;
  const mk = normalizarMarketplace(marketplace);
  const rows = await comparativoRepository.listarPeriodosDaConta(
    { clienteId: idCliente, clienteContaId: idConta },
    db
  );
  let maior = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue;
    const comp = normalizarCompetencia(row.periodo);
    if (!comp) continue;
    const mkDoc = marketplaceDaLinha(row);
    if (mk && mkDoc && mkDoc !== mk) continue;
    if (!maior || comp > maior) maior = comp;
  }
  return maior;
}

module.exports = {
  obterComparativo,
  ultimaCompetenciaFechada,
  // expostos para teste/consumo
  montarJanela,
  blocoDeDados,
};
