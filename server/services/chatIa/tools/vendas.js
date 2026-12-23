// server/services/chatIa/tools/vendas.js
//
// Tools de VENDAS por cliente do Chat de IA. Uma carga por pergunta: cada tool
// faz UMA chamada ao leitor (`carregarVendasHibrido`) e deriva tudo em memória
// (nunca uma query/carga por dia ou por produto). O período aceita até 366
// dias, inclusive hoje: a Central combinada (oficial + LIVE) é a fonte
// primária; pedidos LIVE são provisórios (lucro/margem só quando completos);
// dias sem oficial nem LIVE usam o Mercado Livre ao vivo como fallback, sem
// custo/pós-venda; dia sem nenhuma das fontes vira `sem_dado` (nunca 0).
//
//   vendas_resumo        → totais do período + comparação opcional + série
//   vendas_top_produtos  → top N produtos por faturamento, lucro ou unidades
//
// As derivações reaproveitam as funções PURAS da Central/Início
// (`totaisDoPeriodo`, `serieDiaria`, `produtosDoPeriodo`, `buildAbcProdutos`)
// e os helpers de data de `../periodo` (validação, granularidade, agrupamento),
// sem fórmula financeira nova. Datas são strings AAAA-MM-DD no fuso de
// America/Sao_Paulo; `null` nunca vira 0.

const { buildAbcProdutos } = require("../../centralVendas/centralVendasService");
const {
  totaisDoPeriodo,
  serieDiaria,
  produtosDoPeriodo,
} = require("../../inicioService");
const {
  hojeSaoPaulo,
  validarPeriodoVendas,
  somarDias,
  diasInclusivos,
  listarDias,
  granularidadePara,
  agruparSerie,
} = require("../periodo");
const { numeroOuNull, textoCurto } = require("../saida");
const { contaParaModelo } = require("../autorizacaoChat");

const METRICAS = new Set(["faturamento", "lucro", "unidades"]);
const MAX_DIAS_COMPARACAO = 92;
const MOTIVO_SEM_VENDAS = "Sem vendas disponíveis no período: nem a Central de Vendas nem o Mercado Livre retornaram dados.";

function round2(valor) {
  if (valor === null || valor === undefined) return null;
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : null;
}

function hojeDasDeps(deps) {
  const agora = deps && typeof deps.agora === "function" ? deps.agora() : new Date();
  return hojeSaoPaulo(new Date(agora));
}

function carregarHibrido(deps) {
  return (deps && deps.carregarVendasHibrido) || require("../readers/vendasHibrido").carregarVendasHibrido;
}

function recortar(pedidos, de, ate) {
  return (Array.isArray(pedidos) ? pedidos : []).filter(
    (p) => p && p.data && String(p.data).slice(0, 10) >= de && String(p.data).slice(0, 10) <= ate
  );
}

function fonteDoPedido(pedido) {
  if (!pedido) return null;
  if (pedido.fonte === "central" || pedido.fonte === "central_live" || pedido.fonte === "ao_vivo") {
    return pedido.fonte;
  }
  if (Number(pedido.rowId) < 0) return "central_live";
  return null;
}

function ehOficial(pedido) {
  return fonteDoPedido(pedido) === "central";
}

function ehLiveCentral(pedido) {
  return fonteDoPedido(pedido) === "central_live";
}

function ehAoVivo(pedido) {
  return fonteDoPedido(pedido) === "ao_vivo";
}

function qualidadeLiveDoPedido(pedido) {
  if (!pedido) return "incompleto";
  if (pedido.liveQualidade === "incompleto" || pedido.liveQualidade === "provisorio") {
    return pedido.liveQualidade;
  }
  if (pedido.resultado === null || pedido.resultado === undefined) return "incompleto";
  if (pedido.confianca !== null && pedido.confianca !== undefined && pedido.confianca !== "confiavel") {
    return "incompleto";
  }
  return "provisorio";
}

function livePedidoIncompleto(pedido) {
  return qualidadeLiveDoPedido(pedido) === "incompleto";
}

function livePedidoEntraNoResultado(pedido) {
  return Boolean(pedido) && pedido.entraNoResultado !== false
    && pedido.status !== "cancelado" && pedido.status !== "com_problema";
}

// AAAA-MM-DD → DD/MM/AAAA (formato dos avisos).
function dataBr(dia) {
  const partes = String(dia || "").slice(0, 10).split("-");
  if (partes.length !== 3) return String(dia || "");
  return `${partes[2]}/${partes[1]}/${partes[0]}`;
}

// HH:MM no fuso de São Paulo (ISO não parseável → null).
function horaSaoPaulo(iso) {
  if (!iso) return null;
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return null;
  const partes = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(data);
  const parte = (tipo) => {
    const encontrada = partes.find((p) => p.type === tipo);
    return encontrada ? encontrada.value : null;
  };
  const hora = parte("hour");
  const minuto = parte("minute");
  return hora && minuto ? `${hora}:${minuto}` : null;
}

// ISO UTC → "AAAA-MM-DDTHH:MM:SS-03:00" no fuso de São Paulo. O modelo lê o
// relógio literal do ISO; em UTC ele anunciava 21:52 para uma consulta às 18:52.
function isoSaoPaulo(iso) {
  if (!iso) return iso === undefined ? undefined : null;
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(data);
  const v = (t) => (partes.find((p) => p.type === t) || {}).value;
  const offset = String(v("timeZoneName") || "").replace("GMT", "") || "-03:00";
  return `${v("year")}-${v("month")}-${v("day")}T${v("hour")}:${v("minute")}:${v("second")}${offset}`;
}

// Frescor exposto ao modelo: horários no fuso de São Paulo, com offset explícito.
function frescorPublico(frescor) {
  // importIds são ids internos de central_vendas_imports: existem só para
  // depuração do leitor, nunca vão ao modelo.
  const { importIds: _omitido, ...recebido } = { ...frescorPadrao(), ...(frescor || {}) };
  const f = { ...recebido };
  for (const campo of [
    "consultadoEm",
    "centralPublicadoEm",
    "aoVivoConsultadoEm",
    "liveAtualizadoEm",
    "liveUltimoCiclo",
    "liveUltimoPedidoEm",
  ]) {
    if (campo in f) f[campo] = isoSaoPaulo(f[campo]);
  }
  f.fuso = "America/Sao_Paulo";
  return f;
}

function frescorPadrao() {
  return {
    consultadoEm: new Date().toISOString(),
    centralPublicadoEm: null,
    aoVivoConsultadoEm: null,
    liveAtualizadoEm: null,
    liveUltimoCiclo: null,
    liveUltimoPedidoEm: null,
    importIds: [],
  };
}

function livePublico(live) {
  if (!live) return null;
  return {
    ...live,
    ultimaAtualizacao: isoSaoPaulo(live.ultimaAtualizacao),
    ultimoPedidoEm: isoSaoPaulo(live.ultimoPedidoEm),
  };
}

function livePublicoDoPeriodo(live, pedidos, { fallbackBloqueado = null, de = null, ate = null } = {}) {
  if (!live) return null;
  const doPeriodo = Array.isArray(pedidos) ? pedidos : [];
  const bloqueados = fallbackBloqueado && Array.isArray(fallbackBloqueado.porDia)
    ? fallbackBloqueado.porDia.filter((item) => item && de !== null && ate !== null && item.dia >= de && item.dia <= ate)
    : [];
  const incorporadosDesconhecidos = bloqueados.some((item) => item.pedidos === null || item.pedidos === undefined);
  const classificacaoPorOcupacao = fallbackBloqueado && fallbackBloqueado.tipo === "ocupacao";
  return {
    ...live,
    pedidosLive: doPeriodo.filter(ehLiveCentral).length,
    alteracoesRecentes: doPeriodo.filter((p) => ehOficial(p) && p.alteracaoRecente).length,
    incorporadosForaDoRecorte: incorporadosDesconhecidos || classificacaoPorOcupacao
      ? null
      : bloqueados.reduce((soma, item) => soma + Number(item.pedidos || 0), 0),
  };
}

function maiorLiveAtualizadoEm(pedidos) {
  let maximo = null;
  for (const pedido of Array.isArray(pedidos) ? pedidos : []) {
    if (!pedido || !pedido.liveAtualizadoEm) continue;
    const iso = new Date(pedido.liveAtualizadoEm);
    if (Number.isNaN(iso.getTime())) continue;
    const valor = iso.toISOString();
    if (maximo === null || valor > maximo) maximo = valor;
  }
  return maximo;
}

function frescorDoPeriodo(frescor, pedidos, fontes = null) {
  const base = { ...(frescor || frescorPadrao()) };
  if (fontes && !fontes.ao_vivo) base.aoVivoConsultadoEm = null;
  if (fontes && !fontes.central) base.centralPublicadoEm = null;
  const atuais = (Array.isArray(pedidos) ? pedidos : []).filter(ehLiveCentral);
  if (!atuais.length) return { ...base, liveAtualizadoEm: null };
  const maximo = maiorLiveAtualizadoEm(atuais);
  return maximo ? { ...base, liveAtualizadoEm: maximo } : base;
}

function totaisPublicos(t) {
  const x = t || {};
  return {
    faturamento: numeroOuNull(x.faturamento, 2),
    vendas: numeroOuNull(x.vendas),
    unidades: numeroOuNull(x.unidades),
    canceladas: numeroOuNull(x.canceladas),
    lucro: numeroOuNull(x.lucro, 2),
    margemPct: numeroOuNull(x.margemPct, 2),
    ticket: numeroOuNull(x.ticket, 2),
    semCusto: numeroOuNull(x.semCusto),
    confiancaFechamento: x.confiancaFechamento || null,
  };
}

// Faturamento/vendas/unidades/canceladas/ticket de TODOS os pedidos; lucro,
// margem, semCusto e confiança SÓ dos pedidos da Central (sem dia Central → null).
function montarTotais(pedidos, temCentral) {
  const todos = totaisDoPeriodo(pedidos);
  const central = temCentral ? totaisDoPeriodo(pedidos.filter((p) => fonteDoPedido(p) === "central")) : null;
  return totaisPublicos({
    faturamento: todos.faturamento,
    vendas: todos.vendas,
    unidades: todos.unidades,
    canceladas: todos.canceladas,
    ticket: todos.ticket,
    lucro: central ? central.lucro : null,
    margemPct: central ? central.margemPct : null,
    semCusto: central ? central.semCusto : null,
    confiancaFechamento: central ? central.confiancaFechamento : null,
  });
}

// Recorte dos pedidos LIVE da Central: contagens sempre do período pedido;
// lucro/margem só quando a leitura está completa (nunca 0 no lugar de null).
function montarProvisorio(pedidosLive, carga) {
  if (!Array.isArray(pedidosLive) || !pedidosLive.length) return null;
  const t = totaisDoPeriodo(pedidosLive);
  const qualidade = { provisorio: 0, incompleto: 0 };
  for (const pedido of pedidosLive) qualidade[qualidadeLiveDoPedido(pedido)] += 1;
  const validos = pedidosLive.filter(livePedidoEntraNoResultado);
  const incompleto = t.incompletas > 0 || validos.some(livePedidoIncompleto);
  const coberturaIncompleta = Boolean(carga && carga.live && carga.live.coberturaIncompleta === true);
  return {
    pedidos: pedidosLive.length,
    faturamento: numeroOuNull(t.faturamento, 2),
    vendas: numeroOuNull(t.vendas),
    unidades: numeroOuNull(t.unidades),
    cancelados: pedidosLive.filter((p) => p.status === "cancelado").length,
    qualidade,
    lucro: incompleto ? null : numeroOuNull(t.lucro, 2),
    margemPct: incompleto ? null : numeroOuNull(t.margemPct, 2),
    incompleto,
    coberturaIncompleta,
    atualizadoEm: isoSaoPaulo(
      maiorLiveAtualizadoEm(pedidosLive)
      || (carga && carga.frescor && carga.frescor.liveAtualizadoEm)
      || null
    ),
  };
}

function montarRecorteAoVivo(pedidosAoVivo) {
  if (!Array.isArray(pedidosAoVivo) || !pedidosAoVivo.length) return null;
  const t = totaisDoPeriodo(pedidosAoVivo);
  return {
    pedidos: pedidosAoVivo.length,
    faturamento: numeroOuNull(t.faturamento, 2),
    vendas: numeroOuNull(t.vendas),
    unidades: numeroOuNull(t.unidades),
  };
}

function variacaoPct(anterior, atual) {
  if (anterior === null || anterior === undefined || atual === null || atual === undefined) return null;
  if (Number(anterior) === 0) return null;
  return round2(((Number(atual) - Number(anterior)) / Math.abs(Number(anterior))) * 100);
}

function variacaoPp(anterior, atual) {
  if (anterior === null || anterior === undefined || atual === null || atual === undefined) return null;
  return round2(Number(atual) - Number(anterior));
}

// Variações de lucro/margem só existem quando AMBOS os períodos têm lucro
// (períodos sem Central → lucro null → variação null).
function montarVariacao(anterior, atual) {
  return {
    faturamentoPct: variacaoPct(anterior.faturamento, atual.faturamento),
    vendasPct: variacaoPct(anterior.vendas, atual.vendas),
    lucroPct: variacaoPct(anterior.lucro, atual.lucro),
    margemPp: variacaoPp(anterior.margemPct, atual.margemPct),
  };
}

function intersecao(faixa, de, ate) {
  if (!faixa) return null;
  const inicio = String(faixa.de) > de ? String(faixa.de) : de;
  const fim = String(faixa.ate) < ate ? String(faixa.ate) : ate;
  if (inicio > fim) return null;
  const dias = diasInclusivos(inicio, fim);
  return { de: inicio, ate: fim, dias };
}

// Recorta os grupos de sem_dado do leitor (contíguos, com motivo) no período.
function recortarSemDado(grupos, de, ate) {
  const saida = [];
  for (const grupo of Array.isArray(grupos) ? grupos : []) {
    if (!grupo) continue;
    const inicio = String(grupo.de) > de ? String(grupo.de) : de;
    const fim = String(grupo.ate) < ate ? String(grupo.ate) : ate;
    if (inicio > fim) continue;
    saida.push({ de: inicio, ate: fim, motivo: grupo.motivo || "sem dados para este dia" });
  }
  return saida;
}

function faixaDeLista(dias) {
  const ordenados = [...new Set(Array.isArray(dias) ? dias : [])].sort();
  if (!ordenados.length) return null;
  return { de: ordenados[0], ate: ordenados[ordenados.length - 1], dias: ordenados.length };
}

// `fontes` do períodoPEDIDO (o leitor devolve o intervalo da união com a
// comparação; a saída fala só do período atual). `central_live` inclui dias
// mistos (oficial + LIVE): é a evidência da LIVE, mesmo quando a fonte
// primária do dia é o oficial.
function fontesDoPeriodo(carga, de, ate) {
  const diasPorFonte = (carga && carga.diasPorFonte) || {};
  const fontes = (carga && carga.fontes) || {};
  const diasComLive = Array.isArray(carga && carga.diasComLive)
    ? carga.diasComLive.filter((dia) => dia >= de && dia <= ate)
    : null;
  if (!Object.keys(diasPorFonte).length) {
    return {
      central: intersecao(fontes.central, de, ate),
      central_live: diasComLive ? faixaDeLista(diasComLive) : intersecao(fontes.central_live, de, ate),
      ao_vivo: intersecao(fontes.ao_vivo, de, ate),
      sem_dado: recortarSemDado(fontes.sem_dado, de, ate),
    };
  }
  const dias = listarDias(de, ate);
  const faixa = (fonte) => {
    const daFonte = dias.filter((dia) => diasPorFonte[dia] === fonte);
    if (!daFonte.length) return null;
    return { de: daFonte[0], ate: daFonte[daFonte.length - 1], dias: daFonte.length };
  };
  return {
    central: faixa("central"),
    central_live: diasComLive ? faixaDeLista(diasComLive) : faixa("central_live"),
    ao_vivo: faixa("ao_vivo"),
    sem_dado: recortarSemDado(fontes.sem_dado, de, ate),
  };
}

function periodoComSemDado(diasPorFonte, periodo) {
  if (!periodo) return false;
  return listarDias(periodo.de, periodo.ate).some((dia) => (diasPorFonte || {})[dia] === "sem_dado");
}

// Faixas CONTÍGUAS de uma fonte dentro de [de, ate] (uma fonte pode aparecer
// em mais de um trecho do período, ex.: Central em jan e mar com ao vivo em fev).
function faixasContiguas(diasPorFonte, de, ate, fonte) {
  const faixas = [];
  let atual = null;
  for (const dia of listarDias(de, ate)) {
    if ((diasPorFonte || {})[dia] !== fonte) {
      atual = null;
      continue;
    }
    if (atual && somarDias(atual.ate, 1) === dia) {
      atual.ate = dia;
    } else {
      atual = { de: dia, ate: dia };
      faixas.push(atual);
    }
  }
  return faixas;
}

// Faixas da fonte a partir de diasPorFonte; se a carga não trouxer o mapa, cai
// para a faixa única de `fontes` (compatibilidade com cargas antigas).
function faixasDaFonte(carga, fonte, de, ate) {
  if (fonte === "central_live" && Array.isArray(carga && carga.diasComLive) && carga.diasComLive.length) {
    const mapa = {};
    for (const dia of carga.diasComLive) mapa[dia] = "central_live";
    const faixasLive = faixasContiguas(mapa, de, ate, "central_live");
    if (faixasLive.length) return faixasLive;
  }
  const faixas = faixasContiguas((carga && carga.diasPorFonte) || {}, de, ate, fonte);
  if (faixas.length) return faixas;
  const faixaCarga = carga && carga.fontes ? carga.fontes[fonte] : null;
  return faixaCarga ? [{ de: String(faixaCarga.de), ate: String(faixaCarga.ate) }] : [];
}

// Lista até `max` faixas (DD/MM/AAAA–DD/MM/AAAA; dia único = uma data) e
// sinaliza o corte com "…".
function textoFaixas(faixas, max = 4) {
  const partes = (Array.isArray(faixas) ? faixas : [])
    .slice(0, max)
    .map((faixa) => (faixa.de === faixa.ate ? dataBr(faixa.de) : `${dataBr(faixa.de)}–${dataBr(faixa.ate)}`));
  if (Array.isArray(faixas) && faixas.length > max) partes.push("…");
  return partes.join(", ");
}

// Avisos obrigatórios da seção 5 do contrato, montados pelas FAIXAS reais de
// cada fonte (nunca supondo uma única transição Central→ao vivo).
function agregarAvisos(carga, { periodoAnterior = null, anteriorComSemDado = false, comparacaoOmitida = false } = {}) {
  const fontes = (carga && carga.fontes) || {};
  const semDado = Array.isArray(fontes.sem_dado) ? fontes.sem_dado : [];
  const avisos = [];
  const de = carga && carga.de ? String(carga.de) : null;
  const ate = carga && carga.ate ? String(carga.ate) : null;
  const noPeriodo = (pedido) => {
    const dia = String((pedido && pedido.data) || "").slice(0, 10);
    return de !== null && ate !== null && dia >= de && dia <= ate;
  };
  const temCentral = Boolean(fontes.central);
  const temAoVivo = Boolean(fontes.ao_vivo);
  const temLive = Boolean(fontes.central_live)
    || (Array.isArray(carga && carga.pedidos) && carga.pedidos.some((p) => ehLiveCentral(p) && noPeriodo(p)));

  if (!temLive && temCentral && temAoVivo) {
    const centrais = faixasDaFonte(carga, "central", carga.de, carga.ate);
    const aoVivos = faixasDaFonte(carga, "ao_vivo", carga.de, carga.ate);
    avisos.push(
      `Lucro e margem só nos dias da Central de Vendas (${textoFaixas(centrais)}); dias ao vivo do Mercado Livre (${textoFaixas(aoVivos)}) vêm sem custo e sem pós-venda.`
    );
  } else if (!temLive && !temCentral && temAoVivo) {
    avisos.push("Período todo ao vivo do Mercado Livre: sem lucro, margem nem pós-venda.");
  } else if (temLive) {
    const centrais = faixasDaFonte(carga, "central", carga.de, carga.ate);
    const lives = faixasDaFonte(carga, "central_live", carga.de, carga.ate);
    const aoVivos = faixasDaFonte(carga, "ao_vivo", carga.de, carga.ate);
    if (temCentral && temAoVivo) {
      avisos.push(
        `Lucro e margem definitivos só nos dias oficiais da Central (${textoFaixas(centrais)}); a leitura LIVE da Central (${textoFaixas(lives)}) é provisória; dias ao vivo do Mercado Livre (${textoFaixas(aoVivos)}) vêm sem custo e sem pós-venda.`
      );
    } else if (temCentral) {
      avisos.push(
        `Lucro e margem definitivos só nos dias oficiais da Central (${textoFaixas(centrais)}); os pedidos da leitura LIVE da Central (${textoFaixas(lives)}) são provisórios.`
      );
    } else if (temAoVivo) {
      avisos.push(
        `Período com leitura LIVE da Central (${textoFaixas(lives)}, provisória) e dias ao vivo do Mercado Livre (${textoFaixas(aoVivos)}, sem custo e sem pós-venda).`
      );
    } else {
      avisos.push(`Período coberto pela leitura LIVE da Central (${textoFaixas(lives)}): números provisórios.`);
    }
  }

  if (temLive) {
    const hora = horaSaoPaulo(carga.frescor && (carga.frescor.liveAtualizadoEm || carga.frescor.liveUltimoCiclo));
    const livePeriodo = Array.isArray(carga && carga.pedidos)
      ? carga.pedidos.filter((p) => ehLiveCentral(p) && noPeriodo(p))
      : [];
    const qualidade = { provisorio: 0, incompleto: 0 };
    for (const pedido of livePeriodo) qualidade[qualidadeLiveDoPedido(pedido)] += 1;
    const total = qualidade.provisorio + qualidade.incompleto;
    const contagem = total > 0
      ? ` (${qualidade.provisorio} provisório(s), ${qualidade.incompleto} incompleto(s) no período)`
      : "";
    avisos.push(hora
      ? `Leitura LIVE da Central: pedidos são provisórios${contagem}, atualizados até ${hora}.`
      : `Leitura LIVE da Central: pedidos são provisórios${contagem}.`);
    if (carga.incompletoLive) {
      avisos.push("Leitura LIVE da Central incompleta: lucro e margem provisórios ficam indisponíveis (null, nunca 0).");
    }
  }

  if (carga && carga.live && carga.live.coberturaIncompleta === true) {
    avisos.push("Cobertura LIVE da conta marcada como incompleta (aviso da conta, sem data): não altera a qualidade dos pedidos calculáveis deste período.");
  }

  if (!temLive && carga && carga.live && carga.live.disponivel === false && temAoVivo && carga.live.motivo) {
    avisos.push("Leitura LIVE da Central indisponível para esta conta: os dias sem oficial usam o ao vivo do Mercado Livre.");
  }

  if (carga && carga.fallbackBloqueado && Array.isArray(carga.fallbackBloqueado.porDia)) {
    const porDia = carga.fallbackBloqueado.porDia.filter((item) => item && item.dia >= de && item.dia <= ate);
    if (porDia.length) {
      const mapa = {};
      for (const item of porDia) mapa[item.dia] = "central_live";
      const faixas = faixasContiguas(mapa, de, ate, "central_live");
      const total = porDia.reduce((soma, item) => soma + Number(item.pedidos || 0), 0);
      const quantidade = porDia.some((item) => item.pedidos === null || item.pedidos === undefined)
        ? "pedidos LIVE"
        : `${total} pedido(s) LIVE`;
      const motivo = carga.fallbackBloqueado.motivo || "recorte LIVE não comprovado";
      avisos.push(
        `Fallback não consultado em ${textoFaixas(faixas)}: ${quantidade} no recorte LIVE (${motivo}); dia marcado sem dado para evitar duplicidade.`
      );
    }
  }

  const alteradosPedidos = Array.isArray(carga && carga.pedidos)
    ? carga.pedidos.filter((p) => ehOficial(p) && p.alteracaoRecente && noPeriodo(p))
    : [];
  const alterados = alteradosPedidos.length;
  if (alterados > 0) {
    const status = [...new Set(
      alteradosPedidos.map((p) => p.alteracaoRecente && p.alteracaoRecente.status).filter(Boolean)
    )].slice(0, 3);
    const detalhe = status.length ? ` (status: ${status.join(", ")})` : "";
    avisos.push(
      `${alterados} pedido(s) oficial(is) com alteração recente na leitura LIVE${detalhe}; os valores oficiais foram mantidos.`
    );
  }

  if (Array.isArray(carga && carga.falhasOficiais)) {
    const falhas = carga.falhasOficiais.filter((f) => f && f.ate >= de && f.de <= ate);
    if (falhas.length) {
      const faixas = falhas.map((f) => ({ de: f.de, ate: f.ate }));
      avisos.push(
        `Leitura oficial da Central não confirmada em ${textoFaixas(faixas)}; esses dias foram para fallback/sem dado e não foram tratados como zero comprovado.`
      );
    }
  }

  if (carga && carga.parcial_hoje) {
    const hora = horaSaoPaulo(
      (carga.frescor && (carga.frescor.liveAtualizadoEm || carga.frescor.liveUltimoCiclo))
      || (carga.frescor && carga.frescor.aoVivoConsultadoEm)
    );
    avisos.push(hora
      ? `Hoje ainda está em andamento: números parciais até ${hora}.`
      : "Hoje ainda está em andamento: números parciais.");
  }

  if (carga && carga.incompleto) {
    if (semDado.length) {
      const motivo = carga.motivoIncompleto || semDado[0].motivo || "consulta ao vivo incompleta";
      avisos.push(`Consulta ao vivo incompleta: os totais NÃO incluem ${textoFaixas(semDado)} (${motivo}).`);
    } else {
      avisos.push(`Consulta ao vivo incompleta: os totais NÃO incluem alguns dias (${carga.motivoIncompleto || "consulta ao vivo incompleta"}).`);
    }
  }

  for (const item of semDado) {
    if (!item) continue;
    avisos.push(`Sem dados de ${dataBr(item.de)} a ${dataBr(item.ate)}: ${item.motivo || "sem dados para este dia"}.`);
  }

  if (comparacaoOmitida) {
    avisos.push("Comparação com o período anterior omitida em períodos acima de 92 dias.");
  }
  if (periodoAnterior && anteriorComSemDado) {
    avisos.push("Comparação parcial: o período anterior tem dias sem dado.");
  }

  return avisos;
}

// Série diária ajustada pela fonte de cada dia; depois agrupada pela
// granularidade (dia/semana/mês). Dia oficial → lucro do oficial; dia LIVE da
// Central → lucro provisório quando completo; ao vivo/sem_dado → lucro null.
function montarSerie(pedidos, de, ate, diasPorFonte) {
  const dias = diasInclusivos(de, ate);
  if (dias === null) return { granularidade: null, pontos: [], provisorio: false };
  const oficiais = (Array.isArray(pedidos) ? pedidos : []).filter(ehOficial);
  const live = (Array.isArray(pedidos) ? pedidos : []).filter(ehLiveCentral);
  const serieOficial = new Map(serieDiaria(oficiais, { de, ate }).map((ponto) => [ponto.dia, ponto]));
  const livePorDia = new Map();
  for (const pedido of live) {
    const dia = String((pedido && pedido.data) || "").slice(0, 10);
    if (!dia) continue;
    if (!livePorDia.has(dia)) livePorDia.set(dia, []);
    livePorDia.get(dia).push(pedido);
  }
  const lucroOficialDisponivel = new Set();
  for (const pedido of oficiais) {
    if (pedido && pedido.data && pedido.resultado !== null && pedido.resultado !== undefined) {
      lucroOficialDisponivel.add(String(pedido.data).slice(0, 10));
    }
  }
  const pontos = serieDiaria(pedidos, { de, ate }).map((ponto) => {
    const fonte = (diasPorFonte && diasPorFonte[ponto.dia]) || "sem_dado";
    if (fonte === "sem_dado") {
      return { dia: ponto.dia, fonte, vendas: null, faturamento: null, lucro: null };
    }
    if (fonte === "ao_vivo") {
      return { dia: ponto.dia, fonte, vendas: ponto.vendas, faturamento: ponto.faturamento, lucro: null };
    }
    const doDiaLive = livePorDia.get(ponto.dia) || [];
    const validosDoDia = doDiaLive.filter(livePedidoEntraNoResultado);
    const diaLiveIncompleto = validosDoDia.some(livePedidoIncompleto);
    const totaisLive = doDiaLive.length ? totaisDoPeriodo(doDiaLive) : null;
    if (fonte === "central_live") {
      const bucketLive = {
        dia: ponto.dia,
        fonte,
        vendas: ponto.vendas,
        faturamento: ponto.faturamento,
        lucro: null,
        lucroProvisorio: diaLiveIncompleto || !totaisLive ? null : totaisLive.lucro,
        provisorio: true,
      };
      if (diaLiveIncompleto) bucketLive.provisorioIncompleto = true;
      return bucketLive;
    }
    const oficial = serieOficial.get(ponto.dia);
    const bucketOficial = {
      dia: ponto.dia,
      fonte,
      vendas: ponto.vendas,
      faturamento: ponto.faturamento,
      lucro: lucroOficialDisponivel.has(ponto.dia) && oficial ? oficial.lucro : null,
    };
    if (doDiaLive.length) {
      bucketOficial.provisorio = true;
      bucketOficial.lucroProvisorio = diaLiveIncompleto || !totaisLive ? null : totaisLive.lucro;
      if (diaLiveIncompleto) bucketOficial.provisorioIncompleto = true;
    }
    return bucketOficial;
  });
  const granularidade = granularidadePara(dias);
  return {
    granularidade,
    pontos: agruparSerie(pontos, granularidade),
    provisorio: live.length > 0,
  };
}

// ─── vendas_resumo ───────────────────────────────────────────────────────────

async function executarVendasResumo({ args, cliente, conta }, deps = {}) {
  const de = String(args.de);
  const ate = String(args.ate);
  const hoje = hojeDasDeps(deps);
  const invalido = validarPeriodoVendas(de, ate, hoje);
  if (invalido) return invalido;

  const diasPedido = diasInclusivos(de, ate);
  // Período > 92 dias: a comparação é OMITIDA para a carga não dobrar (o ao
  // vivo percorre os dias em ordem crescente e poderia gastar o teto de
  // páginas no período anterior, deixando o atual sem dado).
  const comparacaoOmitida = args.comparar !== false
    && Number.isInteger(diasPedido) && diasPedido > MAX_DIAS_COMPARACAO;
  const comparar = args.comparar !== false && !comparacaoOmitida;
  const incluirSerie = args.serieDiaria === true;

  // Período anterior de MESMO tamanho (comparação justa) e uma ÚNICA carga do
  // intervalo união — o período anterior também passa pelo híbrido.
  let periodoAnterior = null;
  let cargaDe = de;
  if (comparar) {
    const anteriorAte = somarDias(de, -1);
    const anteriorDe = somarDias(anteriorAte, -(diasPedido - 1));
    periodoAnterior = { de: anteriorDe, ate: anteriorAte };
    cargaDe = anteriorDe < de ? anteriorDe : de;
  }

  const carga = (await carregarHibrido(deps)({ cliente, conta, de: cargaDe, ate, hoje }, deps)) || {};
  const diasPorFonte = carga.diasPorFonte || {};
  const fontes = fontesDoPeriodo(carga, de, ate);
  const semDadoNoPeriodo = fontes.sem_dado;
  const parcialHoje = Boolean(carga.parcial_hoje);
  const anteriorComSemDado = comparar && periodoComSemDado(diasPorFonte, periodoAnterior);

  const pedidos = Array.isArray(carga.pedidos) ? carga.pedidos : [];
  const doPeriodo = recortar(pedidos, de, ate);
  const frescor = frescorPublico(frescorDoPeriodo(carga.frescor, doPeriodo, fontes));
  const officialDoPeriodo = doPeriodo.filter(ehOficial);
  const liveDoPeriodo = doPeriodo.filter(ehLiveCentral);
  const aoVivoDoPeriodo = doPeriodo.filter(ehAoVivo);
  const temCentral = Boolean(fontes.central);

  const provisorio = montarProvisorio(liveDoPeriodo, carga);
  const incompletoAoVivo = Boolean(carga.incompleto) && semDadoNoPeriodo.length > 0;
  const incompletoLive = Boolean(provisorio && provisorio.incompleto);
  const incompleto = incompletoAoVivo || incompletoLive;

  const visao = {
    de,
    ate,
    diasPorFonte,
    fontes,
    pedidos,
    live: livePublico(livePublicoDoPeriodo(carga.live, doPeriodo, { fallbackBloqueado: carga.fallbackBloqueado, de, ate })),
    incompleto: incompletoAoVivo,
    incompletoLive,
    motivoIncompleto: carga.motivoIncompleto || null,
    motivoIncompletoLive: carga.motivoIncompletoLive || null,
    parcial_hoje: parcialHoje,
    frescor,
  };

  if (!fontes.central && !fontes.central_live && !fontes.ao_vivo && !provisorio) {
    return {
      disponivel: false,
      motivo: MOTIVO_SEM_VENDAS,
      periodo: { de, ate },
      fontes,
      live: livePublico(livePublicoDoPeriodo(carga.live, doPeriodo, { fallbackBloqueado: carga.fallbackBloqueado, de, ate })),
      avisos: agregarAvisos(visao, { periodoAnterior, anteriorComSemDado, comparacaoOmitida }),
      frescor,
    };
  }

  const totais = montarTotais(doPeriodo, temCentral);

  let anterior = null;
  let variacao = null;
  if (comparar && periodoAnterior) {
    const doAnterior = recortar(pedidos, periodoAnterior.de, periodoAnterior.ate);
    const fontesAnterior = fontesDoPeriodo(carga, periodoAnterior.de, periodoAnterior.ate);
    anterior = montarTotais(doAnterior, Boolean(fontesAnterior.central));
    variacao = montarVariacao(anterior, totais);
  }

  const serie = incluirSerie
    ? montarSerie(doPeriodo, de, ate, diasPorFonte)
    : null;

  return {
    periodo: { de, ate },
    periodoAnterior,
    conta: conta ? contaParaModelo(conta) : null,
    totais,
    lucroDisponivel: fontes.central,
    anterior,
    variacao,
    serie,
    provisorio,
    aoVivo: montarRecorteAoVivo(aoVivoDoPeriodo),
    live: livePublico(livePublicoDoPeriodo(carga.live, pedidos, { fallbackBloqueado: carga.fallbackBloqueado, de, ate })),
    fontes,
    parcial_hoje: parcialHoje,
    incompleto,
    incompletoAoVivo,
    incompletoLive,
    motivoIncompleto: carga.motivoIncompleto || null,
    motivoIncompletoLive: carga.motivoIncompletoLive || null,
    oficialPedidos: officialDoPeriodo.length,
    frescor,
    avisos: agregarAvisos(visao, { periodoAnterior, anteriorComSemDado, comparacaoOmitida }),
  };
}

// ─── vendas_top_produtos ─────────────────────────────────────────────────────

function itensPorMlb(pedidos) {
  const mapa = new Map();
  for (const pedido of Array.isArray(pedidos) ? pedidos : []) {
    if (!pedido || !livePedidoEntraNoResultado(pedido)) continue;
    const pedidoIncompleto = livePedidoIncompleto(pedido);
    for (const item of pedido.itens || []) {
      if (!item || !item.mlb) continue;
      if (!mapa.has(item.mlb)) mapa.set(item.mlb, { total: 0, calculados: 0 });
      const entrada = mapa.get(item.mlb);
      entrada.total += 1;
      if (!pedidoIncompleto && item.resultado !== null && item.resultado !== undefined) entrada.calculados += 1;
    }
  }
  return mapa;
}

function montarProdutos(pedidos, pedidosOficiais, pedidosLive, produtosCatalogo, metrica, { incompletoLive = false, ordem = "desc" } = {}) {
  const abc = buildAbcProdutos(pedidos, produtosCatalogo || {});
  const lucroOficialPorMlb = new Map();
  if (pedidosOficiais.length) {
    for (const produto of produtosDoPeriodo(pedidosOficiais)) {
      lucroOficialPorMlb.set(produto.mlb, produto);
    }
  }
  const lucroLivePorMlb = new Map();
  if (pedidosLive.length) {
    for (const produto of produtosDoPeriodo(pedidosLive)) {
      lucroLivePorMlb.set(produto.mlb, produto);
    }
  }
  const itensLive = itensPorMlb(pedidosLive);
  let lista = (abc.produtos || []).map((p) => {
    const oficial = p.mlb ? lucroOficialPorMlb.get(p.mlb) : null;
    const live = p.mlb ? lucroLivePorMlb.get(p.mlb) : null;
    const itens = p.mlb ? itensLive.get(p.mlb) : null;
    const liveCompleto = Boolean(itens) && itens.total > 0 && itens.calculados === itens.total && !incompletoLive;
    const lucroOficial = oficial && oficial.vendasCalculadas > 0 ? numeroOuNull(oficial.lucro, 2) : null;
    const margemOficial = oficial && oficial.vendasCalculadas > 0 ? numeroOuNull(oficial.margemPct, 2) : null;
    return {
      mlb: p.mlb || null,
      titulo: textoCurto(p.titulo, 80),
      unidades: numeroOuNull(p.unidades),
      faturamento: numeroOuNull(p.faturamento, 2),
      lucro: lucroOficial,
      margemPct: margemOficial,
      provisorio: Boolean(live),
      lucroProvisorio: liveCompleto && live.vendasCalculadas > 0 ? numeroOuNull(live.lucro, 2) : null,
      margemProvisorioPct: liveCompleto && live.vendasCalculadas > 0 ? numeroOuNull(live.margemPct, 2) : null,
      curva: p.curva || null,
    };
  });
  let rankingProvisorio = false;
  let campoMetrica = "faturamento";
  if (metrica === "lucro") {
    const comOficial = lista.filter((p) => p.lucro !== null && p.lucro !== undefined);
    if (comOficial.length) {
      lista = comOficial;
      campoMetrica = "lucro";
    } else {
      const comProvisorio = lista.filter((p) => p.lucroProvisorio !== null && p.lucroProvisorio !== undefined);
      lista = comProvisorio;
      rankingProvisorio = comProvisorio.length > 0;
      campoMetrica = "lucroProvisorio";
    }
  } else if (metrica === "unidades") {
    campoMetrica = "unidades";
  }
  const crescente = ordem === "asc";
  lista.sort((a, b) => {
    const va = a[campoMetrica];
    const vb = b[campoMetrica];
    const aNulo = va === null || va === undefined;
    const bNulo = vb === null || vb === undefined;
    if (aNulo && bNulo) return 0;
    if (aNulo) return 1;
    if (bNulo) return -1;
    return crescente ? va - vb : vb - va;
  });
  return { lista, total: lista.length, rankingProvisorio };
}

async function executarVendasTopProdutos({ args, cliente, conta }, deps = {}) {
  const de = String(args.de);
  const ate = String(args.ate);
  const hoje = hojeDasDeps(deps);
  const invalido = validarPeriodoVendas(de, ate, hoje);
  if (invalido) return invalido;

  const metrica = METRICAS.has(args.metrica) ? args.metrica : "faturamento";
  const ordem = args.ordem === "asc" ? "asc" : "desc";
  const limite = Number.isInteger(args.limite) ? Math.min(Math.max(args.limite, 1), 30) : 10;

  const carga = (await carregarHibrido(deps)({ cliente, conta, de, ate, hoje }, deps)) || {};
  const fontes = fontesDoPeriodo(carga, de, ate);
  const pedidos = recortar(carga.pedidos, de, ate);
  const frescor = frescorPublico(frescorDoPeriodo(carga.frescor, pedidos, fontes));
  const official = pedidos.filter(ehOficial);
  const live = pedidos.filter(ehLiveCentral);
  const aoVivo = pedidos.filter(ehAoVivo);
  const provisorio = montarProvisorio(live, carga);
  const incompletoLive = Boolean(provisorio && provisorio.incompleto);
  const avisos = agregarAvisos({ ...carga, de, ate, fontes, incompletoLive });

  if (!fontes.central && !fontes.central_live && !fontes.ao_vivo && !provisorio) {
    return {
      disponivel: false,
      motivo: MOTIVO_SEM_VENDAS,
      periodo: { de, ate },
      fontes,
      live: livePublico(livePublicoDoPeriodo(carga.live, pedidos, { fallbackBloqueado: carga.fallbackBloqueado, de, ate })),
      avisos,
      frescor,
    };
  }

  const resultado = montarProdutos(pedidos, official, live, carga.produtosCatalogo, metrica, {
    incompletoLive: Boolean(provisorio && provisorio.incompleto),
    ordem,
  });
  if (resultado.rankingProvisorio) {
    avisos.push("Ranking por lucro usa a leitura LIVE da Central: valores provisórios.");
  }
  if (resultado.total > limite) {
    avisos.push(ordem === "asc"
      ? `Exibindo ${limite} de ${resultado.total} produtos (menores primeiro).`
      : `Exibindo ${limite} de ${resultado.total} produtos.`);
  }

  return {
    periodo: { de, ate },
    metrica,
    ordem,
    metricaProvisoria: resultado.rankingProvisorio,
    totalProdutos: resultado.total,
    produtos: resultado.lista.slice(0, limite),
    lucroDisponivel: fontes.central || null,
    provisorio,
    aoVivo: montarRecorteAoVivo(aoVivo),
    live: livePublico(livePublicoDoPeriodo(carga.live, pedidos, { fallbackBloqueado: carga.fallbackBloqueado, de, ate })),
    fontes,
    parcial_hoje: Boolean(carga.parcial_hoje),
    incompleto: Boolean(carga.incompleto || (provisorio && provisorio.incompleto)),
    incompletoAoVivo: Boolean(carga.incompleto),
    incompletoLive,
    avisos,
    frescor,
  };
}

// ─── Definições ──────────────────────────────────────────────────────────────

const propsPeriodo = {
  cliente: { type: "string", minLength: 1, maxLength: 80, description: "slug do cliente" },
  contaId: { type: "integer", minimum: 1, description: "índice ESTÁVEL da conta MELI (posição por id; pode ter buracos); enviar junto com contaNome" },
  contaNome: { type: "string", minLength: 1, maxLength: 120, description: "nome exibido da conta; enviar sempre junto do contaId (o servidor confere)" },
  de: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "data inicial AAAA-MM-DD" },
  ate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "data final AAAA-MM-DD" },
};

module.exports = [
  {
    nome: "vendas_resumo",
    descricao:
      "Faturamento, vendas, unidades, ticket, lucro de contribuição e qualidade do fechamento de qualquer período de até 366 dias, inclusive hoje. "
      + "A Central de Vendas combinada (oficial + LIVE) é a fonte primária; pedidos LIVE são provisórios e só têm lucro/margem provisórios quando completos. "
      + "Use esta tool para \"margem efetiva (vendas realizadas, Central)\" de período/vendas/loja; informe o período e rotule LIVE como provisória. "
      + "Dias sem oficial nem LIVE usam o Mercado Livre ao vivo como fallback, sem lucro/margem. "
      + "Traz comparação opcional ao período anterior de mesmo tamanho e série opcional agrupada por dia/semana/mês. "
      + "Use 'vendas' (pedidos válidos), nunca o total bruto. null = dado ausente; nunca trate provisório como definitivo.",
    escopo: "cliente",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...propsPeriodo,
        comparar: { type: "boolean", description: "comparar com o período anterior de mesmo tamanho (padrão true)" },
        serieDiaria: { type: "boolean", description: "incluir série do intervalo, agrupada por dia/semana/mês (padrão false)" },
      },
      required: ["cliente", "de", "ate"],
    },
    executar: executarVendasResumo,
  },
  {
    nome: "vendas_top_produtos",
    descricao:
      "Top produtos de qualquer período de até 366 dias, inclusive hoje, por faturamento, lucro de contribuição ou unidades. "
      + "Para margem efetiva de período/vendas/loja, use esta tool e rotule \"margem efetiva (vendas realizadas, Central)\" (LIVE = provisória). "
      + "Faturamento/unidades vêm da Curva ABC de todos os pedidos (Central combinada + fallback ao vivo). "
      + "Lucro/margem definitivos vêm só dos pedidos oficiais da Central; lucro de pedidos LIVE da Central aparece separado como provisório e, sem oficial no período, o ranking por lucro fica marcado como provisório. "
      + "Dias ao vivo do Mercado Livre não têm lucro/margem. Devolve no máximo 30 produtos. null = dado ausente. "
      + "`ordem: \"asc\"` lista os piores produtos (menor lucro/faturamento/unidades) e `ordem: \"desc\"` (padrão) os maiores. "
      + "Para saber se houve uma VENDA com prejuízo no período, a tool certa é `vendas_prejuizo` (o ranking por produto agrega vendas e pode esconder uma venda negativa).",
    escopo: "cliente",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...propsPeriodo,
        metrica: { type: "string", enum: ["faturamento", "lucro", "unidades"], description: "métrica de ordenação" },
        ordem: { type: "string", enum: ["desc", "asc"], description: "desc = maiores primeiro (padrão); asc = menores primeiro (piores produtos)" },
        limite: { type: "integer", minimum: 1, maximum: 30, description: "quantos produtos devolver (padrão 10, máximo 30)" },
      },
      required: ["cliente", "de", "ate", "metrica"],
    },
    executar: executarVendasTopProdutos,
  },
];

// Helpers compartilhados com tools irmãs (ex.: vendasPrejuizo.js). Propriedade
// nomeada do array: o registro (tools/index.js) itera só as definições.
module.exports.internos = {
  MOTIVO_SEM_VENDAS,
  round2,
  dataBr,
  hojeDasDeps,
  carregarHibrido,
  recortar,
  fonteDoPedido,
  ehOficial,
  ehLiveCentral,
  ehAoVivo,
  qualidadeLiveDoPedido,
  livePedidoIncompleto,
  livePedidoEntraNoResultado,
  fontesDoPeriodo,
  agregarAvisos,
  frescorPublico,
  frescorDoPeriodo,
  montarProvisorio,
  livePublico,
  livePublicoDoPeriodo,
  propsPeriodo,
};
