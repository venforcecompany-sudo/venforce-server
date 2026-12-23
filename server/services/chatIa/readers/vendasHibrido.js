// server/services/chatIa/readers/vendasHibrido.js
//
// Leitor de vendas do Chat de IA: a Central de Vendas COMBINADA (oficial +
// LIVE) é a fonte primária. Composição somente-leitura das APIs públicas:
//   - `createCentralVendasReadService(repository, db).resolveRangeContext`
//     resolve o snapshot OFICIAL pela seleção canônica (M4);
//   - `escolherOficialParaLive` aplica a regra #462 para períodos que chegam
//     até hoje (oficial até ontem, com até 3 dias de backoff);
//   - `sobreporSnapshot`/`anotarPayload` aplicam a LIVE sem dupla contagem;
//   - `buildPayloadFromRange` monta o contrato canônico de pedido/produtos.
// A cobertura da Fase 2 é mantida apenas para identificar dias cobertos por
// import (inclusive lacunas históricas de meses parcialmente sincronizados):
// ela NÃO decide import nem copia payload; cada trecho reivindicado passa de
// novo pela seleção canônica acima. Hoje nunca vira oficial só porque um
// import "cobre o mês": a fonte do dia é o snapshot realmente carregado.
//
// O ao vivo do Mercado Livre (`/orders/search`) é só fallback dos dias sem
// oficial e sem pedido LIVE da Central. Dias oficiais/LIVE jamais vão para o
// fallback; pedidos devolvidos fora dos dias solicitados são descartados e o
// merge deduplica por pedidoId na mesma conta. A tabela LIVE não expõe um
// sinal confiável de "dia varrido e vazio": por isso, um dia sem oficial e sem
// pedido LIVE continua indo ao fallback (a lacuna é explícita), em vez de ser
// tratado como zero.

const {
  createCentralVendasReadService,
  escolherOficialParaLive,
} = require("../../centralVendas/centralVendasReadService");
const { buildPayloadFromRange } = require("../../centralVendas/centralVendasService");
const liveConfig = require("../../centralVendas/live/centralVendasLiveConfig");
const liveLeitura = require("../../centralVendas/live/centralVendasLiveLeitura");
const liveRepo = require("../../centralVendas/live/centralVendasLiveRepository");
const pool = require("../../../config/database");

const DIA_MS = 24 * 60 * 60 * 1000;
const MOTIVO_SEM_DADO = "Sem dados para este dia.";
const MOTIVO_FALLBACK_INDISPONIVEL = "Não foi possível consultar os pedidos do Mercado Livre agora.";
const MOTIVO_FALLBACK_INCORPORADO = "Pedido LIVE já incorporado em outro recorte oficial; fallback desativado para evitar duplicidade.";
const MOTIVO_FALLBACK_LEITURA_FALHOU = "Falha na leitura combinada da Central; fallback bloqueado enquanto o recorte LIVE não for comprovado.";

function parseDia(valor) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(valor || ""));
  if (!m) return null;
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
  return d.getTime();
}

function listarDias(de, ate) {
  const a = parseDia(de);
  const b = parseDia(ate);
  if (a === null || b === null || a > b) return [];
  const dias = [];
  for (let t = a; t <= b; t += DIA_MS) {
    dias.push(new Date(t).toISOString().slice(0, 10));
  }
  return dias;
}

function proximoDia(dia) {
  const t = parseDia(dia);
  return t === null ? null : new Date(t + DIA_MS).toISOString().slice(0, 10);
}

function dataDoPedido(valor) {
  if (!valor) return null;
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) return null;
    const ano = valor.getFullYear();
    const mes = String(valor.getMonth() + 1).padStart(2, "0");
    const dia = String(valor.getDate()).padStart(2, "0");
    return `${ano}-${mes}-${dia}`;
  }
  const texto = String(valor).slice(0, 10);
  return parseDia(texto) === null ? null : texto;
}

function diaDoRow(valor) {
  return dataDoPedido(valor);
}

function recortarEmDias(pedidos, diasValidos) {
  return (Array.isArray(pedidos) ? pedidos : []).filter((p) => {
    const dia = dataDoPedido(p && p.data);
    return dia !== null && diasValidos.has(dia);
  });
}

function mesclarProdutos(destino, produtos) {
  if (!produtos || typeof produtos !== "object" || Array.isArray(produtos)) return destino;
  return { ...destino, ...produtos };
}

function faixaDaFonte(dias, diasPorFonte, fonte) {
  const lista = dias.filter((dia) => diasPorFonte[dia] === fonte);
  if (!lista.length) return null;
  return { de: lista[0], ate: lista[lista.length - 1], dias: lista.length };
}

function faixaDeDias(dias) {
  const lista = [...new Set(Array.isArray(dias) ? dias : [])].sort();
  if (!lista.length) return null;
  return { de: lista[0], ate: lista[lista.length - 1], dias: lista.length };
}

function qualidadeLiveDoPedido(pedido) {
  if (!pedido) return "incompleto";
  if (pedido.resultado === null || pedido.resultado === undefined) return "incompleto";
  return pedido.confianca === "confiavel" ? "provisorio" : "incompleto";
}

function agruparSemDado(dias, diasPorFonte, motivos) {
  const grupos = [];
  let atual = null;
  for (const dia of dias) {
    if (diasPorFonte[dia] !== "sem_dado") {
      atual = null;
      continue;
    }
    const motivo = motivos.get(dia) || MOTIVO_SEM_DADO;
    if (atual && atual.motivo === motivo && proximoDia(atual.ate) === dia) {
      atual.ate = dia;
    } else {
      atual = { de: dia, ate: dia, motivo };
      grupos.push(atual);
    }
  }
  return grupos;
}

function segmentosDeDias(dias) {
  const segmentos = [];
  let atual = null;
  for (const dia of dias) {
    if (atual && proximoDia(atual.ate) === dia) {
      atual.ate = dia;
    } else {
      atual = { de: dia, ate: dia };
      segmentos.push(atual);
    }
  }
  return segmentos;
}

function monthBounds(competencia) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(competencia || "").slice(0, 7));
  if (!m) return null;
  const ultimo = new Date(Number(m[1]), Number(m[2]), 0).getDate();
  return { inicio: `${m[1]}-${m[2]}-01`, fim: `${m[1]}-${m[2]}-${String(ultimo).padStart(2, "0")}` };
}

function toIsoOrNull(valor) {
  if (!valor) return null;
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function maiorIso(atual, candidato) {
  const iso = toIsoOrNull(candidato);
  if (!iso) return atual;
  return atual === null || iso > atual ? iso : atual;
}

// CORRECOES-2 (F-01) — cobertura oficial não comprovada: import sem
// coverage_date_* (legado) faz o mês inteiro valer como oficial, e import
// publicado no meio da própria cobertura declara dias que ainda não tinham
// acabado. Esses dias parecem "oficial sem venda"; sinalizamos à parte.
function importsDoSnapshot(snapshot) {
  const snap = snapshot || {};
  return Array.isArray(snap.imports) && snap.imports.length
    ? snap.imports
    : (snap.importacao ? [snap.importacao] : []);
}

function importCobreDia(imp, dia) {
  if (!imp) return false;
  const covDe = diaDoRow(imp.coverage_date_from !== undefined && imp.coverage_date_from !== null
    ? imp.coverage_date_from
    : imp.coverageDateFrom);
  const covAte = diaDoRow(imp.coverage_date_to !== undefined && imp.coverage_date_to !== null
    ? imp.coverage_date_to
    : imp.coverageDateTo);
  if (!covDe || !covAte || dia < covDe || dia > covAte) return false;
  const limites = monthBounds(imp.competencia);
  if (limites && (dia < limites.inicio || dia > limites.fim)) return false;
  return true;
}

// DIA (em São Paulo) da publicação do import: published_at, senão created_at
// (aceita camelCase). Sem data válida → null.
function diaPublicacaoDoImport(imp, liveConfig) {
  if (!imp) return null;
  const valores = [imp.published_at, imp.publishedAt, imp.created_at, imp.createdAt];
  for (const valor of valores) {
    if (valor === undefined || valor === null || valor === "") continue;
    const iso = toIsoOrNull(valor);
    if (!iso) continue;
    try {
      return liveConfig.hojeLocal(new Date(iso));
    } catch (_) {
      return null;
    }
  }
  return null;
}

function motivoCoberturaNaoComprovadaDoDia(dia, imports, liveConfig) {
  let cobrindo = 0;
  for (const imp of imports) {
    if (!imp) continue;
    if (!importCobreDia(imp, dia)) continue;
    cobrindo += 1;
    const diaPub = diaPublicacaoDoImport(imp, liveConfig);
    if (diaPub !== null && diaPub > dia) return null;
  }
  return cobrindo > 0 ? "publicado_antes_do_fim_do_dia" : "import_sem_cobertura";
}

function agruparCoberturaNaoComprovada(dias, diasPorFonte, hojeDia, trechosOficiais, liveConfig) {
  const grupos = [];
  let atual = null;
  for (const dia of dias) {
    if (diasPorFonte[dia] !== "central" || !(dia < hojeDia)) {
      atual = null;
      continue;
    }
    const imports = [];
    for (const trecho of trechosOficiais) {
      if (!trecho) continue;
      if (dia < trecho.de || dia > trecho.ate) continue;
      for (const imp of importsDoSnapshot(trecho.snapshot)) imports.push(imp);
    }
    const motivo = motivoCoberturaNaoComprovadaDoDia(dia, imports, liveConfig);
    if (!motivo) {
      atual = null;
      continue;
    }
    if (atual && atual.motivo === motivo && proximoDia(atual.ate) === dia) {
      atual.ate = dia;
    } else {
      atual = { de: dia, ate: dia, motivo };
      grupos.push(atual);
    }
  }
  return grupos;
}

// CORRECOES-2 (F-04) — completude do payload oficial quando não é "complete"
// (só nomes de fontes; nenhum id interno).
function normalizarCompletudeOficial(payload) {
  const completude = payload && payload.completude;
  if (!completude || typeof completude !== "object") return null;
  const status = typeof completude.status === "string" && completude.status.trim()
    ? completude.status.trim()
    : null;
  if (!status || status === "complete") return null;
  const fontesIncompletas = Array.isArray(completude.fontesIncompletas)
    ? [...new Set(completude.fontesIncompletas
      .filter((nome) => typeof nome === "string" && nome.trim())
      .map((nome) => nome.trim()))]
    : [];
  return { status, fontesIncompletas };
}

function resolverDeps(deps = {}) {
  const db = deps.db || pool;
  const readService = deps.centralReadService
    || deps.centralVendas
    || createCentralVendasReadService(undefined, db);
  const resolverOficial = deps.resolverOficial
    || ((slug, params) => readService.resolveRangeContext(slug, params));
  return {
    db,
    resolverOficial,
    escolherOficialParaLive: deps.escolherOficialParaLive || escolherOficialParaLive,
    sobreporSnapshot: deps.sobreporSnapshot || liveLeitura.sobreporSnapshot,
    anotarPayload: deps.anotarPayload || liveLeitura.anotarPayload,
    buildPayloadFromRange: deps.buildPayloadFromRange || buildPayloadFromRange,
    carregarCoberturaCentral:
      deps.carregarCoberturaCentral || require("./coberturaCentral").carregarCoberturaCentral,
    carregarPedidosAoVivo:
      deps.carregarPedidosAoVivo || require("./vendasAoVivo").carregarPedidosAoVivo,
    lerParaLeituraLive: deps.lerParaLeituraLive || liveRepo.lerParaLeitura,
    liveConfig: deps.liveConfig || liveConfig,
    agora: deps.agora,
  };
}

function contaIdDaConta(conta) {
  if (!conta || conta.id === null || conta.id === undefined) return null;
  const id = Number(conta.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function contextoCompativelComConta(resolvido, conta) {
  const esperado = contaIdDaConta(conta);
  if (esperado === null) return true;
  const contexto = resolvido && resolvido.context;
  if (!contexto) return true;
  if (!contexto.conta || contexto.conta.id === null || contexto.conta.id === undefined) return false;
  return Number(contexto.conta.id) === esperado;
}

function diasDaCoberturaDoSnapshot(snapshot, de, ate) {
  const imports = Array.isArray(snapshot && snapshot.imports) && snapshot.imports.length
    ? snapshot.imports
    : (snapshot && snapshot.importacao ? [snapshot.importacao] : []);
  if (!imports.length) return new Set(listarDias(de, ate));
  const dias = new Set();
  for (const imp of imports) {
    if (!imp) continue;
    const covDe = diaDoRow(imp.coverage_date_from !== undefined ? imp.coverage_date_from : imp.coverageDateFrom);
    const covAte = diaDoRow(imp.coverage_date_to !== undefined ? imp.coverage_date_to : imp.coverageDateTo);
    if (covDe && covAte) {
      const inicio = covDe > de ? covDe : de;
      const fim = covAte < ate ? covAte : ate;
      for (const dia of listarDias(inicio, fim)) dias.add(dia);
      continue;
    }
    const limites = monthBounds(imp.competencia);
    if (limites) {
      const inicio = limites.inicio > de ? limites.inicio : de;
      const fim = limites.fim < ate ? limites.fim : ate;
      for (const dia of listarDias(inicio, fim)) dias.add(dia);
    }
  }
  return dias;
}

async function resolverOficialDoSegmento(f, cliente, conta, segDe, segAte, ontem, usarRegraAteHoje) {
  const clienteContaId = contaIdDaConta(conta);
  const params = {
    dateFrom: segDe,
    dateTo: segAte,
    marketplace: "meli",
    clienteContaId,
  };
  const resolvido = await f.resolverOficial(cliente && cliente.slug, params);
  if (!resolvido) return null;
  if (!usarRegraAteHoje || segAte <= ontem) {
    return { ...resolvido, oficialAte: resolvido.snapshot ? segAte : null };
  }
  const base = {
    ...resolvido,
    dateFrom: resolvido.dateFrom || segDe,
    dateTo: resolvido.dateTo || segAte,
    snapshot: resolvido.snapshot || null,
  };
  const { snapshot, oficialAte } = await f.escolherOficialParaLive({
    r: base,
    ontem,
    resolver: async (ate) => {
      const tentativa = await f.resolverOficial(cliente && cliente.slug, { ...params, dateTo: ate });
      return tentativa ? tentativa.snapshot : null;
    },
  });
  return { ...base, snapshot, oficialAte };
}

function mesclarSnapshots(trechos) {
  if (!trechos.length) return null;
  if (trechos.length === 1) return trechos[0].snapshot;
  const imports = [];
  const importacoesVistas = new Set();
  const pedidos = [];
  const itens = [];
  const componentes = [];
  const produtos = {};
  let primeiro = null;
  for (const trecho of trechos) {
    const snapshot = trecho.snapshot || {};
    if (!primeiro && snapshot.importacao) primeiro = snapshot.importacao;
    for (const imp of snapshot.imports || (snapshot.importacao ? [snapshot.importacao] : [])) {
      if (!imp) continue;
      const chave = imp.id !== null && imp.id !== undefined ? String(imp.id) : null;
      if (chave !== null) {
        if (importacoesVistas.has(chave)) continue;
        importacoesVistas.add(chave);
      }
      imports.push(imp);
    }
    pedidos.push(...(snapshot.pedidos || []));
    itens.push(...(snapshot.itens || []));
    componentes.push(...(snapshot.componentes || []));
    if (snapshot.produtos) Object.assign(produtos, snapshot.produtos);
  }
  return {
    importacao: primeiro || imports[0] || null,
    imports,
    pedidos,
    itens,
    componentes,
    produtos,
  };
}

function mapaDoSnapshotBruto(snapshot) {
  const porRowId = new Map();
  let liveAtualizadoEm = null;
  for (const pedido of (snapshot && snapshot.pedidos) || []) {
    const rowId = Number(pedido && pedido.id);
    if (!(rowId < 0)) continue;
    const payload = pedido && pedido.payload && typeof pedido.payload === "object" ? pedido.payload : {};
    const atualizadoEm = toIsoOrNull(payload.liveAtualizadoEm);
    porRowId.set(rowId, {
      pedidoId: pedido.pedidoId !== undefined ? pedido.pedidoId : pedido.pedido_id,
      liveAtualizadoEm: atualizadoEm,
    });
    liveAtualizadoEm = maiorIso(liveAtualizadoEm, atualizadoEm);
  }
  return { porRowId, liveAtualizadoEm };
}

function normalizarResumoLive(live) {
  if (!live) {
    return {
      disponivel: false,
      motivo: "leitura_live_desabilitada",
      pedidosLive: 0,
      alteracoesRecentes: 0,
      incorporadosForaDoRecorte: 0,
      ultimaAtualizacao: null,
      ultimoPedidoEm: null,
      coberturaIncompleta: false,
    };
  }
  return {
    disponivel: live.disponivel === true,
    motivo: live.motivo || null,
    detalhe: live.detalhe || null,
    pedidosLive: Number(live.pedidosLive || 0),
    alteracoesRecentes: Number(live.alteracoesRecentes || 0),
    incorporadosForaDoRecorte: Number(live.incorporadosForaDoRecorte || 0),
    ultimaAtualizacao: toIsoOrNull(live.ultimaAtualizacao),
    ultimoPedidoEm: toIsoOrNull(live.ultimoPedidoEm),
    coberturaIncompleta: live.coberturaIncompleta === true,
  };
}

async function carregarVendasHibrido({ cliente, conta, de, ate, hoje } = {}, deps = {}) {
  const f = resolverDeps(deps || {});
  const diaDe = String(de);
  const diaAte = String(ate);
  const dias = listarDias(diaDe, diaAte);
  if (!dias.length) {
    return {
      pedidos: [],
      produtosCatalogo: {},
      diasPorFonte: {},
      fontes: { central: null, central_live: null, ao_vivo: null, sem_dado: [] },
      lucroDisponivel: null,
      parcial_hoje: false,
      incompleto: false,
      motivoIncompleto: null,
      incompletoLive: false,
      motivoIncompletoLive: null,
      live: normalizarResumoLive(null),
      coberturaNaoComprovada: [],
      completudeOficial: null,
      frescor: {
        consultadoEm: new Date().toISOString(),
        centralPublicadoEm: null,
        aoVivoConsultadoEm: null,
        liveAtualizadoEm: null,
        liveUltimoCiclo: null,
        liveUltimoPedidoEm: null,
        importIds: [],
      },
    };
  }

  const agoraBruto = typeof f.agora === "function"
    ? f.agora()
    : (f.agora === undefined ? Date.now() : f.agora);
  const agora = new Date(Number(agoraBruto));
  const hojeDia = hoje ? String(hoje) : f.liveConfig.hojeLocal(agora);
  const ontem = f.liveConfig.ontemLocal(agora);
  const contaId = contaIdDaConta(conta);
  const liveHabilitada = contaId !== null && f.liveConfig.isLeituraLiveHabilitada({ clienteContaId: contaId });

  const cobertura = (await f.carregarCoberturaCentral(
    { cliente, conta, de: diaDe, ate: diaAte },
    { db: f.db }
  )) || {};
  const segmentos = Array.isArray(cobertura.segmentos) ? cobertura.segmentos : [];

  const trechosOficiais = [];
  const diasOficiais = new Set();
  const falhasOficiais = [];

  for (const seg of segmentos) {
    if (!seg || seg.fonte !== "central") continue;
    const segDe = String(seg.de);
    const segAte = String(seg.ate);
    let resolvido = null;
    try {
      resolvido = await resolverOficialDoSegmento(f, cliente, conta, segDe, segAte, ontem, liveHabilitada);
    } catch (err) {
      resolvido = null;
      falhasOficiais.push({ de: segDe, ate: segAte, motivo: "erro_leitura_oficial", detalhe: err && err.code ? err.code : null });
    }
    if (!resolvido || !resolvido.snapshot) {
      const esperaOficial = !liveHabilitada || segAte <= ontem;
      if (esperaOficial && !falhasOficiais.some((f) => f.de === segDe && f.ate === segAte)) {
        falhasOficiais.push({ de: segDe, ate: segAte, motivo: "snapshot_oficial_indisponivel" });
      }
      continue;
    }
    if (!contextoCompativelComConta(resolvido, conta)) {
      falhasOficiais.push({ de: segDe, ate: segAte, motivo: "conta_divergente" });
      continue;
    }
    const oficialAte = resolvido.oficialAte || segAte;
    const ateEfetivo = oficialAte < segAte ? oficialAte : segAte;
    const cobertos = diasDaCoberturaDoSnapshot(resolvido.snapshot, segDe, ateEfetivo);
    if (!cobertos.size) {
      for (const pedido of resolvido.snapshot.pedidos || []) {
        const dia = dataDoPedido(pedido && pedido.data_pedido !== undefined ? pedido.data_pedido : pedido && pedido.dataPedido);
        if (dia !== null && dia >= segDe && dia <= ateEfetivo) cobertos.add(dia);
      }
    }
    for (const dia of cobertos) diasOficiais.add(dia);
    trechosOficiais.push({ de: segDe, ate: ateEfetivo, snapshot: resolvido.snapshot, oficialAte });
  }

  let snapshotFinal = mesclarSnapshots(trechosOficiais);
  let liveResumoBruto = null;
  let alteracoesLive = null;
  let falhaSobreposicao = false;
  if (liveHabilitada) {
    try {
      const sobreposto = await f.sobreporSnapshot(f.db, {
        snapshot: snapshotFinal,
        clienteContaId: contaId,
        dateFrom: diaDe,
        dateTo: diaAte,
      });
      snapshotFinal = sobreposto.snapshot;
      liveResumoBruto = sobreposto.live || null;
      alteracoesLive = sobreposto.alteracoes || null;
    } catch (err) {
      falhaSobreposicao = true;
      liveResumoBruto = { disponivel: false, motivo: "erro_leitura_live", detalhe: err && err.code ? err.code : null };
      alteracoesLive = null;
    }
  } else {
    liveResumoBruto = {
      disponivel: false,
      motivo: contaId === null ? "conta_nao_informada" : "leitura_live_desabilitada",
    };
  }

  const brutoLive = mapaDoSnapshotBruto(snapshotFinal);
  let payload = f.buildPayloadFromRange(cliente, { dateFrom: diaDe, dateTo: diaAte }, snapshotFinal) || {};
  if (liveResumoBruto && typeof f.anotarPayload === "function") {
    payload = f.anotarPayload(payload, { live: liveResumoBruto, alteracoes: alteracoesLive }) || payload;
  }

  const pedidos = [];
  const produtosCatalogo = mesclarProdutos({}, payload.produtos);
  const diasComLive = new Set();
  const idsCentrais = new Set();
  let liveAtualizadoEm = brutoLive.liveAtualizadoEm;

  for (const pedido of payload.pedidos || []) {
    const rowId = Number(pedido && pedido.rowId);
    const ehLive = rowId < 0;
    const fonte = ehLive ? "central_live" : "central";
    const dia = dataDoPedido(pedido && pedido.data);
    if (dia === null || dia < diaDe || dia > diaAte) continue;
    const copia = { ...pedido, fonte };
    if (ehLive) {
      const bruto = brutoLive.porRowId.get(rowId) || {};
      const qualidade = qualidadeLiveDoPedido(copia);
      copia.provisorio = true;
      copia.camada = "live";
      copia.liveAtualizadoEm = bruto.liveAtualizadoEm || null;
      copia.liveQualidade = qualidade;
      copia.resultadoStatusLive = qualidade;
      copia.incompleto = qualidade === "incompleto";
      if (dia !== null && dia >= diaDe && dia <= diaAte) diasComLive.add(dia);
      liveAtualizadoEm = maiorIso(liveAtualizadoEm, copia.liveAtualizadoEm);
    } else {
      copia.camada = "oficial";
    }
    pedidos.push(copia);
    const id = copia.pedidoId !== undefined && copia.pedidoId !== null ? String(copia.pedidoId) : null;
    if (id !== null) idsCentrais.add(id);
    if (!ehLive && dia !== null && dia >= diaDe && dia <= diaAte) diasOficiais.add(dia);
  }

  const diasFallback = dias.filter((dia) => !diasOficiais.has(dia) && !diasComLive.has(dia));
  let fallbackBloqueado = null;
  const bloqueadosFallback = new Set();
  const incorporadosInformados = Number(liveResumoBruto && liveResumoBruto.incorporadosForaDoRecorte) > 0;
  const precisaComprovarFallback = liveHabilitada && diasFallback.length > 0
    && (falhaSobreposicao || incorporadosInformados);
  if (precisaComprovarFallback) {
    let linhas = null;
    let falhouLeituraAuxiliar = false;
    try {
      linhas = await f.lerParaLeituraLive(f.db, { clienteContaId: contaId, dateFrom: diaDe, dateTo: diaAte });
    } catch (_) {
      falhouLeituraAuxiliar = true;
    }
    if (falhouLeituraAuxiliar) {
      for (const dia of diasFallback) bloqueadosFallback.add(dia);
      fallbackBloqueado = {
        motivo: falhaSobreposicao ? MOTIVO_FALLBACK_LEITURA_FALHOU : MOTIVO_FALLBACK_INCORPORADO,
        tipo: falhaSobreposicao ? "ocupacao" : "incorporados",
        failClosed: true,
        porDia: diasFallback.map((dia) => ({ dia, pedidos: null })),
      };
    } else if (linhas !== null) {
      const ocupadosPorDia = new Map();
      for (const row of linhas) {
        if (!row) continue;
        if (!falhaSobreposicao && (row.incorporado_import_id === null || row.incorporado_import_id === undefined)) continue;
        const dia = diaDoRow(row.data_pedido);
        if (dia === null) continue;
        ocupadosPorDia.set(dia, (ocupadosPorDia.get(dia) || 0) + 1);
      }
      const bloqueados = diasFallback.filter((dia) => ocupadosPorDia.has(dia));
      if (bloqueados.length) {
        for (const dia of bloqueados) bloqueadosFallback.add(dia);
        fallbackBloqueado = {
          motivo: falhaSobreposicao ? MOTIVO_FALLBACK_LEITURA_FALHOU : MOTIVO_FALLBACK_INCORPORADO,
          tipo: falhaSobreposicao ? "ocupacao" : "incorporados",
          failClosed: false,
          porDia: bloqueados.map((dia) => ({ dia, pedidos: ocupadosPorDia.get(dia) })),
        };
      }
    }
  }
  const diasFallbackSeguros = diasFallback.filter((dia) => !bloqueadosFallback.has(dia));
  const segmentosFallback = segmentosDeDias(diasFallbackSeguros);
  let aoVivo = null;
  if (segmentosFallback.length) {
    const depsAoVivo = {};
    if (deps && deps.signal) depsAoVivo.signal = deps.signal;
    try {
      aoVivo = await f.carregarPedidosAoVivo(
        { cliente, conta, segmentos: segmentosFallback, hoje: hojeDia },
        depsAoVivo
      );
    } catch (_) {
      aoVivo = {
        pedidos: [],
        diasCobertos: [],
        semDado: segmentosFallback.map((seg) => ({ ...seg, motivo: MOTIVO_FALLBACK_INDISPONIVEL })),
        incompleto: true,
        motivoIncompleto: MOTIVO_FALLBACK_INDISPONIVEL,
        consultadoEm: null,
        paginas: 0,
      };
    }
  }

  const diasFallbackPermitidos = new Set();
  if (aoVivo) {
    const cobertos = new Set();
    for (const dia of aoVivo.diasCobertos || []) {
      const chave = diaDoRow(dia);
      if (chave !== null) cobertos.add(chave);
    }
    for (const dia of diasFallbackSeguros) {
      if (cobertos.has(dia)) diasFallbackPermitidos.add(dia);
    }
  }

  const idsFallback = new Set();
  if (aoVivo) {
    for (const pedido of recortarEmDias(aoVivo.pedidos, diasFallbackPermitidos)) {
      const id = pedido && pedido.pedidoId !== undefined && pedido.pedidoId !== null
        ? String(pedido.pedidoId)
        : (pedido && pedido.id !== undefined && pedido.id !== null ? String(pedido.id) : null);
      if (id !== null && (idsCentrais.has(id) || idsFallback.has(id))) continue;
      if (id !== null) idsFallback.add(id);
      pedidos.push({ ...pedido, fonte: "ao_vivo" });
    }
  }

  const marcados = new Map(dias.map((dia) => [dia, null]));
  for (const dia of diasOficiais) {
    if (marcados.has(dia)) marcados.set(dia, "central");
  }
  for (const dia of diasComLive) {
    if (marcados.has(dia) && marcados.get(dia) === null) marcados.set(dia, "central_live");
  }
  for (const dia of diasFallbackPermitidos) {
    if (marcados.has(dia) && marcados.get(dia) === null) marcados.set(dia, "ao_vivo");
  }

  const motivos = new Map();
  if (aoVivo) {
    for (const item of aoVivo.semDado || []) {
      if (!item) continue;
      const motivo = item.motivo || MOTIVO_SEM_DADO;
      for (const dia of listarDias(item.de, item.ate)) {
        if (marcados.has(dia) && marcados.get(dia) === null && !motivos.has(dia)) motivos.set(dia, motivo);
      }
    }
  }
  const motivoBloqueioFallback = fallbackBloqueado ? fallbackBloqueado.motivo : MOTIVO_FALLBACK_INCORPORADO;
  for (const dia of bloqueadosFallback) {
    if (marcados.has(dia) && marcados.get(dia) === null) motivos.set(dia, motivoBloqueioFallback);
  }

  const diasPorFonte = {};
  for (const dia of dias) {
    diasPorFonte[dia] = marcados.get(dia) || "sem_dado";
  }

  const diasComLiveLista = [...diasComLive].sort();
  const fontes = {
    central: faixaDaFonte(dias, diasPorFonte, "central"),
    central_live: faixaDeDias(diasComLiveLista),
    ao_vivo: faixaDaFonte(dias, diasPorFonte, "ao_vivo"),
    sem_dado: agruparSemDado(dias, diasPorFonte, motivos),
  };

  const pedidosLive = pedidos.filter((p) => p.fonte === "central_live");
  const liveValidos = pedidosLive.filter((p) => p.status !== "cancelado" && p.status !== "com_problema");
  const incompletoLive = Boolean(liveValidos.some((p) => p.liveQualidade === "incompleto"));
  const motivoIncompletoLive = incompletoLive ? "pedidos LIVE sem resultado fechado" : null;

  let centralPublicadoEm = cobertura.publicadoEm || null;
  for (const trecho of trechosOficiais) {
    const snapshot = trecho.snapshot || {};
    for (const imp of snapshot.imports || (snapshot.importacao ? [snapshot.importacao] : [])) {
      centralPublicadoEm = maiorIso(centralPublicadoEm, imp && (imp.published_at !== undefined ? imp.published_at : imp.publishedAt));
    }
  }

  const importIds = [];
  const importIdsVistos = new Set();
  for (const trecho of trechosOficiais) {
    const snapshot = trecho.snapshot || {};
    for (const imp of snapshot.imports || (snapshot.importacao ? [snapshot.importacao] : [])) {
      const id = imp && (imp.id !== undefined ? imp.id : imp.importId);
      if (id !== undefined && id !== null && !importIdsVistos.has(String(id))) {
        importIdsVistos.add(String(id));
        importIds.push(id);
      }
    }
  }
  const importIdDoPayload = payload.motor ? payload.motor.importId : null;
  if (importIdDoPayload !== null && importIdDoPayload !== undefined && !importIdsVistos.has(String(importIdDoPayload))) {
    importIds.push(importIdDoPayload);
  }

  const live = normalizarResumoLive(liveResumoBruto);
  const alteracoesOficiais = pedidos.filter((p) => p.fonte === "central" && p.alteracaoRecente).length;
  if (alteracoesOficiais > live.alteracoesRecentes) live.alteracoesRecentes = alteracoesOficiais;

  const coberturaNaoComprovada = agruparCoberturaNaoComprovada(
    dias,
    diasPorFonte,
    hojeDia,
    trechosOficiais,
    f.liveConfig
  );
  const completudeOficial = normalizarCompletudeOficial(payload);

  return {
    pedidos,
    produtosCatalogo,
    diasPorFonte,
    fontes,
    lucroDisponivel: fontes.central,
    parcial_hoje: Boolean(hojeDia) && diaAte === String(hojeDia),
    incompleto: Boolean(aoVivo && aoVivo.incompleto) || Boolean(fallbackBloqueado),
    motivoIncompleto: (aoVivo && aoVivo.motivoIncompleto)
      || (fallbackBloqueado ? fallbackBloqueado.motivo : null),
    incompletoLive,
    motivoIncompletoLive,
    live,
    diasComLive: diasComLiveLista,
    fallbackBloqueado,
    falhasOficiais,
    coberturaNaoComprovada,
    completudeOficial,
    frescor: {
      consultadoEm: agora.toISOString(),
      centralPublicadoEm,
      aoVivoConsultadoEm: (aoVivo && aoVivo.consultadoEm) || null,
      liveAtualizadoEm,
      liveUltimoCiclo: live.ultimaAtualizacao,
      liveUltimoPedidoEm: live.ultimoPedidoEm,
      importIds,
    },
  };
}

module.exports = { carregarVendasHibrido, _internos: { listarDias, diasDaCoberturaDoSnapshot, segmentosDeDias } };
