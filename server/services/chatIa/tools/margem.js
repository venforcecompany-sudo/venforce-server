// server/services/chatIa/tools/margem.js
//
// Tool `margem_prejuizo` — margem PROJETADA e REALIZADA/EFETIVA por anúncio,
// lida do Margin Snapshot (Postgres, `margin_projection_snapshots`) via APIs
// públicas de `marginSnapshotReadService`. NÃO usa o Motor de Margem ao vivo
// (2 chamadas ML por anúncio) e NÃO dispara refresh/POST.
//
// Contrato desta evolução (Fase 4):
//  - PROJETADA = snapshot ATUAL do anúncio (mesmo cálculo da tela de Anúncios);
//    não tem período e não herda o período da realizada;
//  - REALIZADA/EFETIVA = vendas da Central de Vendas no período informado;
//    padrão = mês corrente em São Paulo (o serviço devolve o período real, a
//    cobertura e a sincronização); ausente = null, nunca 0;
//  - busca por MLB usa IGUALDADE (o ILIKE do serviço é filtrado pelo itemId
//    exato, então MLB100 nunca responde por MLB1000); título/SKU delega ao
//    serviço, sem adivinhar MLB quando não há resultado;
//  - chamada antiga (sem busca/status) mantém LOSS/active/limite 10;
//  - status "todos" omite o filtro; busca específica sem status lista todos;
//  - statusAnuncio explícito é respeitado; busca específica sem filtro inclui
//    pausados, mas a chamada antiga continua active;
//  - leitura desabilitada → disponivel:false; snapshot `missing` nunca vira
//    "0 prejuízos"; MLB exato sem linha projetada devolve projetadaAusente;
//  - somente leitura, saída enxuta (teto de 8 KB no executor) e escopo
//    cliente/conta vindo SEMPRE do executor autorizado.

const { numeroOuNull, inteiroOuNull, textoCurto, dataIsoOuNull } = require("../saida");
const { contaParaModelo } = require("../autorizacaoChat");
const { hojeSaoPaulo, validarPeriodoVendas } = require("../periodo");
const {
  STATUS_VALIDOS,
  STATUS_ANUNCIO_VALIDOS,
  resolverOrdenacao,
} = require("../../motorMargem/marginSnapshotRepository");

const AVISO_PROJETADA =
  "A margem PROJETADA é a do snapshot ATUAL do anúncio (mesmo cálculo da tela de Anúncios) e não tem período; NÃO é a margem realizada.";
const AVISO_REALIZADA =
  "A margem REALIZADA/EFETIVA usa as vendas da Central no período de periodoRealizado; null = ausente, nunca 0.";

const LIMITE_PADRAO = 10;
const LIMITE_MAX = 20;
const BUSCA_MAX = 100;
const PERIODO_MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const MLB_EXATO = /^MLB\d+$/i;
const PAGINA_BUSCA_MLB = 200;
const MAX_PAGINAS_BUSCA_MLB = 5;

const STATUS_ENUM = [
  "LOSS",
  "LOW_MARGIN",
  "LOSS_E_LOW_MARGIN",
  ...STATUS_VALIDOS.filter((s) => s !== "LOSS" && s !== "LOW_MARGIN"),
  "todos",
];
const STATUS_ANUNCIO_ENUM = [...STATUS_ANUNCIO_VALIDOS, "todos"];
// Whitelist espelhada de resolverOrdenacao (o service revalida).
const ORDENACOES_ENUM = [
  "margin_percent",
  "profit",
  "status",
  "updated_at",
  "calculated_at",
  "titulo",
  "worklist",
  "margem_asc",
  "margem_desc",
  "titulo_asc",
];

function lerMarginSnapshotRead(deps) {
  return deps.marginSnapshotRead || require("../../motorMargem/marginSnapshotReadService");
}

function normalizarLimiteInferior(li) {
  if (!li || typeof li !== "object") return null;
  return {
    total: numeroOuNull(li.total),
    LOSS: numeroOuNull(li.LOSS),
    LOW_MARGIN: numeroOuNull(li.LOW_MARGIN),
  };
}

function primeiroNumero(...valores) {
  for (const valor of valores) {
    const n = numeroOuNull(valor);
    if (n !== null) return n;
  }
  return null;
}

function percentualProjetado(item) {
  const pct = item && item.margin && item.margin.projected
    ? item.margin.projected.marginPercent
    : null;
  if (pct !== null && pct !== undefined) return numeroOuNull(pct, 2);
  const ratio = item && item.projected ? item.projected.margin : null;
  return ratio === null || ratio === undefined ? null : numeroOuNull(Number(ratio) * 100, 2);
}

function percentualRealizado(item) {
  const realizado = item && item.margin ? item.margin.realized : null;
  if (realizado && realizado.marginPercent !== null && realizado.marginPercent !== undefined) {
    return numeroOuNull(realizado.marginPercent, 2);
  }
  if (realizado && realizado.margin !== null && realizado.margin !== undefined) {
    return numeroOuNull(Number(realizado.margin) * 100, 2);
  }
  const flat = item && item.realized ? item.realized.margin : null;
  return flat === null || flat === undefined ? null : numeroOuNull(Number(flat) * 100, 2);
}

function precoVigenteDe(item) {
  const pv = item && item.precoVigente ? item.precoVigente : null;
  return primeiroNumero(
    pv && pv.precoComprador,
    pv && pv.precoCalculo,
    item && item.fields && item.fields.price && item.fields.price.projected
      ? item.fields.price.projected.value
      : null,
    item && item.price
  );
}

function reduzirItem(fonte) {
  const item = fonte && typeof fonte === "object" ? fonte : {};
  const projetada = item.margin && item.margin.projected ? item.margin.projected : null;
  const projetadaPlana = item.projected || null;
  const realizado = item.margin && item.margin.realized ? item.margin.realized : null;
  const vendas = item.sales && typeof item.sales === "object" ? item.sales : null;
  const hasOrders = Boolean(vendas && vendas.hasOrders === true);

  const margemRealizada = percentualRealizado(item);
  const lucroRealizado = primeiroNumero(
    realizado && realizado.profit,
    item.realized && item.realized.profit
  );
  const realizada = hasOrders && (margemRealizada !== null || lucroRealizado !== null)
    ? {
      margemPercent: margemRealizada,
      lucroUnidade: numeroOuNull(lucroRealizado, 2),
      lucroTotal: numeroOuNull(vendas.resultadoRecalculado, 2),
      pedidos: inteiroOuNull(vendas.pedidos),
      unidades: numeroOuNull(vendas.unidades),
    }
    : null;

  return {
    itemId: item.itemId == null ? null : String(item.itemId),
    titulo: textoCurto(item.titulo || item.title, 80),
    sku: item.sku == null ? null : textoCurto(item.sku, 80),
    status: item.status || null,
    statusAnuncio: (item.diagnostico && item.diagnostico.statusAnuncio) || item.statusAnuncio || null,
    precoVigente: precoVigenteDe(item),
    projetada: {
      margemPercent: percentualProjetado(item),
      lucroUnidade: numeroOuNull(
        primeiroNumero(projetadaPlana && projetadaPlana.profit, projetada && projetada.profit),
        2
      ),
      confianca: (projetadaPlana && projetadaPlana.confianca)
        || (projetada && projetada.confianca)
        || item.confidence
        || null,
      limiteInferior: Boolean(projetadaPlana && projetadaPlana.limiteInferior === true),
    },
    realizada,
    snapshot: {
      calculatedAt: dataIsoOuNull(item.snapshot && item.snapshot.calculatedAt),
      refreshStatus: (item.snapshot && item.snapshot.refreshStatus) || null,
    },
    problema: textoCurto(item.problema, 160),
  };
}

function periodoPublico(periodo) {
  if (!periodo || typeof periodo !== "object") return null;
  return {
    de: periodo.dateFrom || null,
    ate: periodo.dateTo || null,
    modo: periodo.modo || null,
    periodo: periodo.periodo || null,
    rotulo: periodo.rotulo || null,
    referencia: periodo.referencia || null,
  };
}

function coberturaPublica(cobertura) {
  if (!cobertura || typeof cobertura !== "object") return null;
  const { competencias, ...resto } = cobertura;
  return resto;
}

function agoraDasDeps(deps) {
  const bruto = deps && typeof deps.agora === "function"
    ? deps.agora()
    : (deps && deps.now ? deps.now : null);
  const data = bruto ? new Date(bruto) : new Date();
  return Number.isNaN(data.getTime()) ? new Date() : data;
}

function resolverPeriodo(args, agora) {
  const temDe = args.de !== undefined && args.de !== null;
  const temAte = args.ate !== undefined && args.ate !== null;
  const temPeriodo = args.periodo !== undefined && args.periodo !== null;

  if (temPeriodo && (temDe || temAte)) {
    return { erro: "PERIODO_INVALIDO", mensagem: "Use periodo=AAAA-MM ou de/ate, não os dois." };
  }
  if (temDe !== temAte) {
    return { erro: "PERIODO_INVALIDO", mensagem: "Informe de e ate juntos (AAAA-MM-DD)." };
  }
  const hoje = hojeSaoPaulo(agora);
  if (temPeriodo) {
    if (!PERIODO_MES.test(String(args.periodo))) {
      return { erro: "PERIODO_INVALIDO", mensagem: "Período inválido (use AAAA-MM)." };
    }
    const ano = Number(String(args.periodo).slice(0, 4));
    if (ano < 2000 || ano > 2100) {
      return { erro: "PERIODO_INVALIDO", mensagem: "O período deve estar entre 2000 e 2100." };
    }
    if (String(args.periodo) > hoje.slice(0, 7)) {
      return { erro: "PERIODO_INVALIDO", mensagem: "O período não pode ser futuro." };
    }
    return { echo: String(args.periodo), params: { periodo: String(args.periodo) } };
  }
  if (temDe && temAte) {
    const invalido = validarPeriodoVendas(String(args.de), String(args.ate), hoje);
    if (invalido) return invalido;
    return { echo: null, params: { dateFrom: String(args.de), dateTo: String(args.ate) } };
  }
  const periodo = hoje.slice(0, 7);
  return { echo: periodo, params: { periodo } };
}

function resolverStatus(args, busca) {
  const status = args.status === undefined || args.status === null ? undefined : args.status;
  if (status === "todos") return { echo: "todos", filtro: null };
  if (status === "LOSS_E_LOW_MARGIN") {
    return { echo: "LOSS_E_LOW_MARGIN", filtro: "LOSS,LOW_MARGIN" };
  }
  if (status === undefined) {
    return busca
      ? { echo: "todos", filtro: null }
      : { echo: "LOSS", filtro: "LOSS" };
  }
  return { echo: status, filtro: status };
}

function resolverStatusAnuncio(args, busca) {
  const statusAnuncio = args.statusAnuncio === undefined || args.statusAnuncio === null
    ? undefined
    : args.statusAnuncio;
  if (statusAnuncio === "todos") return { echo: "todos", filtro: null };
  if (statusAnuncio !== undefined) {
    return { echo: statusAnuncio, filtro: statusAnuncio };
  }
  if (busca) return { echo: "todos", filtro: null };
  return { echo: "active", filtro: "active" };
}

function resolverOrdenacaoArgs(args) {
  const ordem = resolverOrdenacao({
    ordenacao: args.ordenacao || "worklist",
    direcao: args.direcao || null,
  });
  if (!ordem) {
    return {
      erro: "ORDENACAO_INVALIDA",
      mensagem: "Ordenação inválida. Use margin_percent, profit, status, updated_at, calculated_at, titulo, worklist ou os aliases margem_asc/margem_desc/titulo_asc.",
    };
  }
  return { chave: ordem.chave, direcao: ordem.direcao };
}

function reduzirVendasRealizadas(agregado) {
  if (!agregado || typeof agregado !== "object") return null;
  const resultado = agregado.resultadoPersistido;
  let resultadoTotal = null;
  if (resultado && typeof resultado === "object") {
    if (Number(resultado.itensComValor) > 0) resultadoTotal = numeroOuNull(resultado.soma, 2);
  } else if (resultado !== null && resultado !== undefined) {
    resultadoTotal = numeroOuNull(resultado, 2);
  }
  const pedidos = agregado.pedidos && typeof agregado.pedidos.size === "number"
    ? agregado.pedidos.size
    : (Array.isArray(agregado.pedidos) ? agregado.pedidos.length : null);
  return {
    unidades: numeroOuNull(agregado.unidades),
    pedidos: inteiroOuNull(pedidos),
    receita: numeroOuNull(agregado.receita, 2),
    resultadoPersistido: resultadoTotal,
    ultimaVendaEm: dataIsoOuNull(agregado.ultimaVendaEm),
  };
}

function avisosBase(kpis, porStatus) {
  const avisos = [AVISO_PROJETADA, AVISO_REALIZADA];
  if (kpis.limiteInferior && Number(kpis.limiteInferior.total) > 0) {
    avisos.push(
      "Parte dos itens é limite inferior (preço promocional não comprovado): a margem PROJETADA é 'pelo menos', não prejuízo comprovado."
    );
  }
  if ((Number(porStatus.SUSPECT_DATA) || 0) + (Number(porStatus.UNVALIDATED) || 0) > 0) {
    avisos.push("Itens SUSPECT_DATA/UNVALIDATED são dado suspeito ou não validado, NÃO prejuízo.");
  }
  return avisos;
}

function respostaProjetadaAusente({
  cliente, conta, resumo, mlb, motivo = "SEM_LINHA_PROJETADA", mensagem,
  realizadaFallback, listaBase, statusSol, statusAnuncio, busca, ordem, paginacao,
  kpis, porStatus, avisos,
}) {
  const base = listaBase || realizadaFallback || {};
  const periodo = periodoPublico(base.periodo);
  const vendas = base.vendas || {};
  const placar = kpis || {};
  const statusContagem = porStatus || placar.porStatus || {};
  const indisponivel = realizadaFallback && realizadaFallback.indisponivel
    ? realizadaFallback.indisponivel
    : (vendas.realizado_motivo
      ? { motivo: vendas.realizado_motivo, mensagem: vendas.realizado_mensagem || null }
      : null);
  const porMlb = realizadaFallback && realizadaFallback.porMlb;
  const agregado = porMlb && typeof porMlb.get === "function"
    ? porMlb.get(mlb) || null
    : null;
  const vendasRealizadas = indisponivel ? null : reduzirVendasRealizadas(agregado);
  return {
    escopo: "conta",
    conta: contaParaModelo(conta),
    estado: resumo.estado,
    status: statusSol,
    statusAnuncio,
    busca,
    ordenacao: ordem,
    totalLoss: numeroOuNull(statusContagem.LOSS),
    lcPrejuizo: numeroOuNull(placar.lcPrejuizo, 2),
    limiteInferior: normalizarLimiteInferior(placar.limiteInferior),
    suspeitos: {
      SUSPECT_DATA: numeroOuNull(statusContagem.SUSPECT_DATA),
      UNVALIDATED: numeroOuNull(statusContagem.UNVALIDATED),
    },
    totalItens: 0,
    paginacao,
    periodoRealizado: periodo,
    coberturaRealizado: coberturaPublica(
      base.cobertura
      || (base.vendas && base.vendas.cobertura)
      || (realizadaFallback && realizadaFallback.cobertura)
    ),
    realizadoIndisponivel: indisponivel,
    projetadaAusente: {
      itemId: mlb,
      motivo,
      mensagem: mensagem
        || "Não há linha de margem PROJETADA para este anúncio nesta conta; e a margem REALIZADA por anúncio não é composta sem o snapshot.",
      limitacao:
        "Sem linha projetada, a margem REALIZADA por anúncio não é composta; quando houver venda, os números acima são apenas vendas realizadas do período.",
      vendasRealizadas,
    },
    itens: [],
    frescor: {
      ultimoCalculoEm: dataIsoOuNull(resumo.snapshot && resumo.snapshot.ultimoCalculoEm),
      fonte: "snapshot",
    },
    avisos: avisos || [AVISO_PROJETADA, AVISO_REALIZADA],
  };
}

async function buscarMlbExato(marginRead, paramsBase, mlb, serviceDeps) {
  let pagina = 1;
  let ultima = null;
  let limitouPaginas = false;
  let candidatos = null;
  while (pagina <= MAX_PAGINAS_BUSCA_MLB) {
    const lista = await marginRead.listarItens(
      { ...paramsBase, busca: mlb, page: pagina, limit: PAGINA_BUSCA_MLB },
      serviceDeps
    );
    ultima = lista;
    const itens = lista && Array.isArray(lista.itens) ? lista.itens : [];
    if (lista && lista.paginacao && Number.isFinite(Number(lista.paginacao.total))) {
      candidatos = Number(lista.paginacao.total);
    }
    const exato = itens.find((item) => String(item.itemId || "").toUpperCase() === mlb);
    if (exato) return { lista, item: exato, paginas: pagina, limitouPaginas: false, candidatos };
    const totalPaginas = lista && lista.paginacao ? Number(lista.paginacao.totalPaginas) : null;
    if (!Number.isFinite(totalPaginas) || pagina >= totalPaginas) {
      return { lista, item: null, paginas: pagina, limitouPaginas: false, candidatos };
    }
    pagina += 1;
  }
  limitouPaginas = true;
  return { lista: ultima, item: null, paginas: MAX_PAGINAS_BUSCA_MLB, limitouPaginas, candidatos };
}

async function executar({ args, cliente, conta }, deps = {}) {
  const marginRead = lerMarginSnapshotRead(deps);
  const db = deps.db;
  const agora = agoraDasDeps(deps);
  // Mesmo contexto no serviço (db + overrides/now de teste), sem trocar o
  // escopo cliente/conta resolvido pelo executor.
  const serviceDeps = { ...deps, db, now: agora };

  const habilitado = await marginRead.leituraHabilitada({ clienteSlug: cliente.slug });
  if (!habilitado) {
    return {
      disponivel: false,
      motivo: "Leitura de margem por snapshot não habilitada para este cliente.",
    };
  }

  const busca = typeof args.busca === "string" ? args.busca.trim() : "";
  if (args.busca !== undefined && args.busca !== null && !busca) {
    return { erro: "ARGUMENTOS_INVALIDOS", mensagem: "Busca vazia." };
  }
  const buscaExata = busca && MLB_EXATO.test(busca) ? busca.toUpperCase() : null;
  const periodoArgs = resolverPeriodo(args, agora);
  if (periodoArgs.erro) return periodoArgs;
  const statusSol = resolverStatus(args, busca || null);
  const statusAnuncioSol = resolverStatusAnuncio(args, busca || null);
  const ordem = resolverOrdenacaoArgs(args);
  if (ordem.erro) return ordem;

  const page = Number.isInteger(args.page) ? args.page : 1;
  const limite = Number.isInteger(args.limite) ? args.limite : LIMITE_PADRAO;

  const resumo = await marginRead.obterResumo(
    { clienteSlug: cliente.slug, clienteContaId: conta.id },
    serviceDeps
  );
  if (!resumo || resumo.habilitado === false) {
    return {
      disponivel: false,
      motivo: "Leitura de margem por snapshot não habilitada para este cliente.",
    };
  }

  if (resumo.estado === "missing") {
    if (buscaExata) {
      const realizadaFallback = await marginRead.carregarRealizadaDoPeriodo(
        { cliente, conta, ...periodoArgs.params },
        serviceDeps
      );
      return respostaProjetadaAusente({
        cliente, conta, resumo, mlb: buscaExata,
        realizadaFallback,
        statusSol: statusSol.echo,
        statusAnuncio: statusAnuncioSol.echo,
        busca: busca || null,
        ordem,
        paginacao: null,
        avisos: [
          AVISO_PROJETADA,
          AVISO_REALIZADA,
          "A conta ainda não tem leitura de margem calculada; não há linha PROJETADA para o MLB informado.",
        ],
      });
    }
    return {
      disponivel: false,
      estado: resumo.estado || "missing",
      motivo: "Margem ainda não calculada para esta conta (sem leitura de snapshot).",
    };
  }

  const kpis = resumo.kpis || {};
  const porStatus = kpis.porStatus || {};
  const avisos = avisosBase(kpis, porStatus);

  const paramsBase = {
    clienteSlug: cliente.slug,
    clienteContaId: conta.id,
    ordenacao: ordem.chave,
    ...periodoArgs.params,
  };
  if (ordem.direcao) paramsBase.direcao = ordem.direcao;
  if (statusSol.filtro) paramsBase.status = statusSol.filtro;
  if (statusAnuncioSol.filtro) paramsBase.statusAnuncio = statusAnuncioSol.filtro;

  let lista;
  let itens;
  let paginacao;
  let totalItens;
  let listaBase;
  let projetadaAusente = null;

  if (buscaExata) {
    const resultado = await buscarMlbExato(marginRead, paramsBase, buscaExata, serviceDeps);
    lista = resultado.lista || {};
    listaBase = lista;
    if (resultado.item) {
      itens = [reduzirItem(resultado.item)];
      totalItens = 1;
      paginacao = { page: 1, limite, total: 1, totalPaginas: 1 };
    } else {
      itens = [];
      totalItens = 0;
      paginacao = { page: 1, limite, total: 0, totalPaginas: 1 };
      // O serviço já leu o realizado para montar a página; para um MLB sem
      // linha projetada, ele não expõe o mapa por MLB. Uma leitura dedicada
      // (UMA vez, no mesmo escopo/período) só acontece nesse caso — e nem ela
      // quando a própria página já declarou o realizado indisponível.
      const vendasDaLista = listaBase && listaBase.vendas ? listaBase.vendas : null;
      const realizada = vendasDaLista && vendasDaLista.realizado_motivo
        ? null
        : await marginRead.carregarRealizadaDoPeriodo(
          { cliente, conta, ...periodoArgs.params },
          serviceDeps
        );
      return respostaProjetadaAusente({
        cliente, conta, resumo, mlb: buscaExata,
        motivo: resultado.limitouPaginas ? "BUSCA_MLB_LIMITADA" : "SEM_LINHA_PROJETADA",
        mensagem: resultado.limitouPaginas
          ? "A busca pelo MLB exato atingiu o limite de páginas sem encontrar uma linha projetada; não é possível afirmar que o anúncio não existe."
          : "Não há linha de margem PROJETADA para este MLB nesta conta com os filtros informados (status/statusAnuncio); o anúncio pode estar em outro status, fora do catálogo ativo/pausado ou nunca ter sido calculado.",
        realizadaFallback: realizada,
        listaBase,
        statusSol: statusSol.echo,
        statusAnuncio: statusAnuncioSol.echo,
        busca: busca || null,
        ordem,
        paginacao,
        kpis,
        porStatus,
        avisos: [
          ...avisos,
          resultado.limitouPaginas
            ? "Busca por MLB limitada; o anúncio pode existir fora das páginas consultadas."
            : "Não há linha projetada para o MLB informado; a margem realizada por anúncio não foi composta.",
        ],
      });
    }
  } else {
    const paramsLista = { ...paramsBase, page, limit: limite };
    if (busca) paramsLista.busca = busca;
    lista = await marginRead.listarItens(paramsLista, serviceDeps);
    listaBase = lista;
    if (!lista || lista.estado === "missing") {
      return {
        disponivel: false,
        estado: (lista && lista.estado) || "missing",
        motivo: "Margem ainda não calculada para esta conta (sem leitura de snapshot).",
      };
    }
    itens = (Array.isArray(lista.itens) ? lista.itens : []).map(reduzirItem);
    totalItens = numeroOuNull(lista.paginacao && lista.paginacao.total);
    paginacao = {
      page: lista.paginacao ? lista.paginacao.page : page,
      limite: lista.paginacao ? lista.paginacao.limit : limite,
      total: lista.paginacao ? lista.paginacao.total : null,
      totalPaginas: lista.paginacao ? lista.paginacao.totalPaginas : null,
    };
    if (busca && itens.length === 0) {
      avisos.push("Nenhum anúncio corresponde à busca; nenhum MLB foi inferido.");
    }
  }

  const vendas = listaBase && listaBase.vendas ? listaBase.vendas : {};
  const realizadoIndisponivel = vendas.realizado_motivo
    ? { motivo: vendas.realizado_motivo, mensagem: vendas.realizado_mensagem || null }
    : null;
  // Central indisponível/ não sincronizada: nenhum item pode exibir realizado
  // (o serviço já devolve null; esta é a trava contra contrato antigo).
  if (realizadoIndisponivel) itens = itens.map((item) => ({ ...item, realizada: null }));

  return {
    escopo: "conta",
    conta: contaParaModelo(conta),
    estado: resumo.estado,
    status: statusSol.echo,
    statusAnuncio: statusAnuncioSol.echo,
    busca: busca || null,
    ordenacao: ordem,
    totalLoss: numeroOuNull(porStatus.LOSS),
    lcPrejuizo: numeroOuNull(kpis.lcPrejuizo, 2),
    limiteInferior: normalizarLimiteInferior(kpis.limiteInferior),
    suspeitos: {
      SUSPECT_DATA: numeroOuNull(porStatus.SUSPECT_DATA),
      UNVALIDATED: numeroOuNull(porStatus.UNVALIDATED),
    },
    totalItens,
    paginacao,
    periodoRealizado: periodoPublico(listaBase && listaBase.periodo),
    coberturaRealizado: coberturaPublica(vendas.cobertura),
    realizadoIndisponivel,
    ...(projetadaAusente ? { projetadaAusente } : {}),
    itens,
    frescor: {
      ultimoCalculoEm: dataIsoOuNull(resumo.snapshot && resumo.snapshot.ultimoCalculoEm),
      fonte: "snapshot",
    },
    avisos,
  };
}

module.exports = [
  {
    nome: "margem_prejuizo",
    descricao:
      "Margem de anúncios de uma conta ML, sempre distinguindo PROJETADA de REALIZADA/EFETIVA. "
      + "PROJETADA = snapshot ATUAL do anúncio (mesmo cálculo da tela de Anúncios), sem período; "
      + "REALIZADA/EFETIVA = vendas da Central no período informado (padrão: mês corrente em São Paulo; aceita periodo=AAAA-MM ou de/ate=AAAA-MM-DD), com cobertura e sincronização. "
      + "Aceita busca por MLB exato (igualdade, não o anúncio parecido) ou por título/SKU. "
      + "status=LOSS|LOW_MARGIN|LOSS_E_LOW_MARGIN|HEALTHY|UNVALIDATED|SUSPECT_DATA|RECONCILING|todos "
      + "(sem busca e sem status: LOSS; busca específica sem status: todos omitindo o filtro). "
      + "statusAnuncio=active|paused|todos (padrão active; busca específica sem filtro inclui pausados). "
      + "Lista paginada (page) e no máximo 20 itens por chamada (limite). Conta obrigatória. "
      + "null = ausente, nunca 0; SUSPECT_DATA/UNVALIDATED contados à parte e NÃO são prejuízo; "
      + "sem snapshot calculado devolve disponivel:false; MLB exato sem linha projetada devolve projetadaAusente com motivo.",
    escopo: "conta_obrigatoria",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        cliente: { type: "string", minLength: 1, maxLength: 80, description: "slug do cliente" },
        contaId: { type: "integer", minimum: 1, description: "índice ESTÁVEL da conta MELI; margem é sempre por conta; enviar junto com contaNome" },
        contaNome: { type: "string", minLength: 1, maxLength: 120, description: "nome exibido da conta; enviar sempre junto do contaId (o servidor confere)" },
        busca: {
          type: "string",
          minLength: 1,
          maxLength: BUSCA_MAX,
          description: "MLB exato, título ou SKU; título/SKU delegam à busca do serviço",
        },
        status: {
          type: "string",
          enum: STATUS_ENUM,
          description: "status de margem (sem busca/status: LOSS; todos = sem filtro)",
        },
        statusAnuncio: {
          type: "string",
          enum: STATUS_ANUNCIO_ENUM,
          description: "estado do anúncio (padrão active; busca específica inclui pausados; todos = sem filtro)",
        },
        ordenacao: {
          type: "string",
          enum: ORDENACOES_ENUM,
          description: "ordenação suportada pelo serviço (padrão worklist)",
        },
        direcao: {
          type: "string",
          enum: ["ASC", "DESC"],
          description: "direção da ordenação (worklist é sempre ASC)",
        },
        page: { type: "integer", minimum: 1, maximum: 10000, description: "página (padrão 1)" },
        limite: { type: "integer", minimum: 1, maximum: LIMITE_MAX, description: "máximo de itens (padrão 10, máximo 20)" },
        periodo: {
          type: "string",
          pattern: "^\\d{4}-(0[1-9]|1[0-2])$",
          description: "período da REALIZADA em AAAA-MM (padrão: mês corrente em São Paulo)",
        },
        de: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "data inicial da REALIZADA (com ate)" },
        ate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "data final da REALIZADA (com de)" },
      },
      required: ["cliente"],
    },
    executar,
  },
];
