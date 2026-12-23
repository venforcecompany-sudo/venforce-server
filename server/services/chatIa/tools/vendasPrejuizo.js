// server/services/chatIa/tools/vendasPrejuizo.js
//
// Tool `vendas_prejuizo`: varre TODOS os pedidos válidos do período (até 366
// dias, inclusive hoje) para achar vendas com prejuízo (resultado < 0) — nunca
// só totais ou o top de produtos mais lucrativos. Uma única carga ao leitor
// híbrido; os totais valem para o período inteiro (iguais em qualquer página)
// e a lista de vendas com prejuízo é paginada do pior para o melhor.
//
// Pedido VÁLIDO passa por `livePedidoEntraNoResultado` (cancelado/com_problema
// e entraNoResultado:false ficam fora). Só é ANALISADO o oficial com resultado
// numérico e o LIVE da Central completo; ao vivo, LIVE incompleto e oficial
// sem resultado viram `semResultado` com motivo e tornam a análise incompleta.
// `null` nunca vira 0. Reusa os helpers de `vendas.js` (sem copiar código).

const { validarPeriodoVendas, hojeSaoPaulo, somarDias } = require("../periodo");
const { numeroOuNull, textoCurto, bytesJson } = require("../saida");
const { contaParaModelo } = require("../autorizacaoChat");
const { internos } = require("./vendas");

const {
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
  livePedidoIncompleto,
  livePedidoEntraNoResultado,
  fontesDoPeriodo,
  agregarAvisos,
  frescorPublico,
  frescorDoPeriodo,
  montarProvisorio,
  propsPeriodo,
} = internos;

const POR_PAGINA = 10;
const MAX_AVISOS = 8;
const MAX_GRUPOS_SEM_DADO = 6;
const MAX_ITENS_NEGATIVOS = 5;
const LIMITE_BYTES = 7500;

// null/undefined/"" nunca viram 0; só depois checar o número finito.
function numeroFinito(valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

// `round2` + normalização de -0. Arredonda o resultado ANTES de classificar
// (resíduo como -1e-14 ou -0.004 não é prejuízo) e nunca devolve -0.
function round2Limpo(valor) {
  if (valor === null || valor === undefined) return null;
  const r = round2(valor);
  if (r === null || r === undefined) return null;
  return r === 0 ? 0 : r;
}

function numeroPublico(valor, casas = null) {
  const n = numeroOuNull(valor, casas);
  return n === 0 ? 0 : n;
}

function textoDia(valor) {
  return valor === null || valor === undefined ? "" : String(valor).slice(0, 10);
}

function idTexto(valor) {
  return valor === null || valor === undefined ? "" : String(valor);
}

function packTexto(valor) {
  return valor === null || valor === undefined ? null : String(valor);
}

function mlbDoPedido(pedido) {
  if (!pedido) return null;
  if (pedido.mlb) return String(pedido.mlb);
  if (pedido.produto && pedido.produto.mlb) return String(pedido.produto.mlb);
  if (Array.isArray(pedido.itens) && pedido.itens[0] && pedido.itens[0].mlb) return String(pedido.itens[0].mlb);
  return null;
}

function tituloDoPedido(pedido) {
  const doProduto = pedido && pedido.produto ? pedido.produto.titulo : null;
  const doPrimeiro = pedido && Array.isArray(pedido.itens) && pedido.itens[0] ? pedido.itens[0].titulo : null;
  return textoCurto(doProduto || doPrimeiro || null, 60);
}

function skuDoPedido(pedido) {
  if (!pedido) return null;
  if (pedido.sku !== null && pedido.sku !== undefined && pedido.sku !== "") return textoCurto(pedido.sku, 30);
  const doProduto = pedido.produto ? pedido.produto.sku : null;
  if (doProduto !== null && doProduto !== undefined && doProduto !== "") return textoCurto(doProduto, 30);
  const doPrimeiro = Array.isArray(pedido.itens) && pedido.itens[0] ? pedido.itens[0].sku : null;
  return textoCurto(doPrimeiro, 30);
}

// Classifica UM pedido do período conforme o contrato.
//   fora         → cancelado/com_problema/entraNoResultado:false
//   semResultado → válido, porém sem resultado analisável (ao_vivo,
//                  live_incompleto ou oficial_sem_resultado)
//   analisado    → resultado numérico (oficial ou LIVE completo/provisório)
function classificarPedido(pedido) {
  if (!livePedidoEntraNoResultado(pedido)) return { tipo: "fora" };
  const fonte = fonteDoPedido(pedido);
  if (!fonte || ehAoVivo(pedido)) return { tipo: "semResultado", motivo: "ao_vivo" };
  if (ehLiveCentral(pedido)) {
    if (livePedidoIncompleto(pedido)) return { tipo: "semResultado", motivo: "live_incompleto" };
    const bruto = numeroFinito(pedido.resultado);
    // Completos deveriam ter número; sem número nunca vira 0 nem é analisado.
    if (bruto === null) return { tipo: "semResultado", motivo: "live_incompleto" };
    const resultado = round2Limpo(bruto);
    if (resultado === null) return { tipo: "semResultado", motivo: "live_incompleto" };
    return { tipo: "analisado", resultado, provisorio: true, parcial: false };
  }
  if (ehOficial(pedido)) {
    const bruto = numeroFinito(pedido.resultado);
    if (bruto === null) return { tipo: "semResultado", motivo: "oficial_sem_resultado" };
    const resultado = round2Limpo(bruto);
    if (resultado === null) return { tipo: "semResultado", motivo: "oficial_sem_resultado" };
    const parcial = pedido.confianca !== "confiavel"
      || Boolean(pedido.mlb && pedido.custoStatus === "ausente");
    return { tipo: "analisado", resultado, provisorio: false, parcial };
  }
  return { tipo: "semResultado", motivo: "ao_vivo" };
}

function linhaLista(pedido, info) {
  return {
    data: textoDia(pedido.data),
    pedidoId: idTexto(pedido.pedidoId),
    packId: packTexto(pedido.packId),
    mlb: mlbDoPedido(pedido),
    titulo: tituloDoPedido(pedido),
    sku: skuDoPedido(pedido),
    multiItem: Boolean(pedido.multiItem),
    valor: numeroPublico(pedido.valor, 2),
    resultado: numeroPublico(info.resultado, 2),
    provisorio: Boolean(info.provisorio),
    parcial: Boolean(info.parcial),
  };
}

function linhaItemNegativo(pedido, item, info, resultadoItem) {
  const titulo = item.titulo
    || (pedido.produto && pedido.produto.titulo)
    || (Array.isArray(pedido.itens) && pedido.itens[0] && pedido.itens[0].titulo)
    || null;
  const sku = item.sku !== null && item.sku !== undefined && item.sku !== ""
    ? item.sku
    : (pedido.sku !== null && pedido.sku !== undefined && pedido.sku !== ""
      ? pedido.sku
      : (pedido.produto ? pedido.produto.sku : null));
  return {
    data: textoDia(pedido.data),
    pedidoId: idTexto(pedido.pedidoId),
    packId: packTexto(pedido.packId),
    mlb: item.mlb ? String(item.mlb) : mlbDoPedido(pedido),
    titulo: textoCurto(titulo, 60),
    sku: textoCurto(sku, 30),
    resultadoItem: numeroPublico(resultadoItem, 2),
    resultadoPedido: numeroPublico(info.resultado, 2),
    provisorio: Boolean(info.provisorio),
  };
}

function faixasSemDadoTexto(grupos, max = 4) {
  const lista = Array.isArray(grupos) ? grupos : [];
  const partes = lista.slice(0, max).map((g) => {
    const de = textoDia(g && g.de);
    const ate = textoDia(g && g.ate);
    return de === ate ? dataBr(de) : `${dataBr(de)}–${dataBr(ate)}`;
  });
  if (lista.length > max) partes.push("…");
  return partes.join(", ");
}

function falhaTocaPeriodo(falha, de, ate) {
  if (!falha) return false;
  const inicio = falha.de !== null && falha.de !== undefined ? textoDia(falha.de) : "";
  const fim = falha.ate !== null && falha.ate !== undefined ? textoDia(falha.ate) : "";
  if (!inicio || !fim) return false;
  return fim >= de && inicio <= ate;
}

function leituraIncompletaNoPeriodo(carga, de, ate) {
  if (!carga) return false;
  if (carga.incompleto === true) return true;
  if (carga.leituraTruncada === true) return true;
  // Falha da camada LIVE (ex.: erro ao sobrepor o snapshot) não pode passar
  // em silêncio só porque todos os dias têm oficial.
  if (carga.live && carga.live.motivo === "erro_leitura_live") return true;
  if (Array.isArray(carga.falhasOficiais) && carga.falhasOficiais.some((f) => falhaTocaPeriodo(f, de, ate))) return true;
  const porDia = carga.fallbackBloqueado && Array.isArray(carga.fallbackBloqueado.porDia)
    ? carga.fallbackBloqueado.porDia
    : [];
  return porDia.some((item) => {
    if (!item) return false;
    const dia = textoDia(item.dia);
    return dia !== "" && dia >= de && dia <= ate;
  });
}

function diaSaoPauloDoIso(iso) {
  if (iso === null || iso === undefined || iso === "") return null;
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return null;
  return hojeSaoPaulo(data);
}

// Dia PASSADO com leitura LIVE da Central: a LIVE registra pedidos ALTERADOS,
// então um dia antigo com 1 pedido alterado parece coberto. Antes de hoje - 3
// dias (`dia < limite`) conta sempre; de hoje-3 até ontem vale a varredura
// (última atualização null ou que não passou do dia em São Paulo). HOJE não
// entra nesta regra.
function liveParcialNoPeriodo(carga, de, ate, hoje) {
  const diasPorFonte = (carga && carga.diasPorFonte) || {};
  const ultima = carga && carga.live ? carga.live.ultimaAtualizacao : null;
  const diaUltima = diaSaoPauloDoIso(ultima);
  const limite = somarDias(hoje, -3);
  return Object.keys(diasPorFonte).some((dia) => {
    if (diasPorFonte[dia] !== "central_live") return false;
    if (!dia || dia < de || dia > ate) return false;
    if (!(dia < hoje)) return false;
    if (limite !== null && dia < limite) return true;
    return diaUltima === null || diaUltima <= dia;
  });
}

function recortarFaixasCobertura(grupos, de, ate) {
  const saida = [];
  for (const grupo of Array.isArray(grupos) ? grupos : []) {
    if (!grupo) continue;
    const inicio = textoDia(grupo.de);
    const fim = textoDia(grupo.ate);
    if (!inicio || !fim) continue;
    const deCli = inicio > de ? inicio : de;
    const ateCli = fim < ate ? fim : ate;
    if (deCli > ateCli) continue;
    saida.push({ de: deCli, ate: ateCli });
  }
  saida.sort((a, b) => (a.de < b.de ? -1 : (a.de > b.de ? 1 : 0)));
  return saida;
}

function montarCobertura({ carga, fontes, de, ate, hoje, totais, parciaisNaoNegativas, pedidos = [], forcarIncompleta = false }) {
  const motivos = [];
  const semDado = Array.isArray(fontes && fontes.sem_dado) ? fontes.sem_dado : [];
  if (semDado.length) {
    motivos.push({
      codigo: "dias_sem_dado",
      texto: `Sem dados de vendas em ${faixasSemDadoTexto(semDado)}.`,
    });
  }
  if (totais.semResultadoPorMotivo.oficial_sem_resultado > 0) {
    motivos.push({
      codigo: "oficial_sem_resultado",
      texto: `${totais.semResultadoPorMotivo.oficial_sem_resultado} venda(s) oficial(is) sem resultado de lucro no período: não foram analisadas.`,
      quantidade: totais.semResultadoPorMotivo.oficial_sem_resultado,
    });
  }
  if (parciaisNaoNegativas > 0) {
    motivos.push({
      codigo: "resultado_parcial",
      texto: `${parciaisNaoNegativas} venda(s) analisada(s) com resultado parcial (custo incompleto) e não negativa(s): podem esconder prejuízo.`,
      quantidade: parciaisNaoNegativas,
    });
  }
  if (totais.semResultadoPorMotivo.live_incompleto > 0) {
    motivos.push({
      codigo: "live_incompleto",
      texto: `${totais.semResultadoPorMotivo.live_incompleto} venda(s) da leitura LIVE da Central com leitura incompleta: sem resultado, não analisadas.`,
      quantidade: totais.semResultadoPorMotivo.live_incompleto,
    });
  }
  if (totais.semResultadoPorMotivo.ao_vivo > 0) {
    motivos.push({
      codigo: "fallback_ao_vivo",
      texto: `${totais.semResultadoPorMotivo.ao_vivo} venda(s) do Mercado Livre ao vivo: sem lucro, não analisadas.`,
      quantidade: totais.semResultadoPorMotivo.ao_vivo,
    });
  }
  // A flag da conta é geral (sem data): só vale quando o período realmente
  // depende da LIVE — tem pedido central_live ou termina de hoje-3 para cá
  // (mesmo sem pedido LIVE, a falha pode esconder vendas). Período antigo
  // 100% oficial não é contaminado por ela.
  const flagContaLive = Boolean(carga && carga.live && carga.live.coberturaIncompleta === true);
  const limiteRecente = somarDias(hoje, -3);
  const periodoRecente = limiteRecente !== null && ate >= limiteRecente;
  const temPedidoCentralLive = Array.isArray(pedidos) && pedidos.some(ehLiveCentral);
  if ((flagContaLive && (temPedidoCentralLive || periodoRecente))
    || liveParcialNoPeriodo(carga, de, ate, hoje)) {
    motivos.push({
      codigo: "cobertura_live_incompleta",
      texto: "Leitura LIVE sem garantia de ter todas as vendas do período.",
    });
  }
  const foraDoRecorte = Number(carga && carga.live ? carga.live.incorporadosForaDoRecorte : 0);
  if (Number.isFinite(foraDoRecorte) && foraDoRecorte > 0) {
    motivos.push({
      codigo: "pedidos_fora_do_recorte",
      texto: `${foraDoRecorte} pedido(s) do período constam na leitura LIVE mas não no oficial carregado: não foram analisados.`,
      quantidade: foraDoRecorte,
    });
  }
  const faixasNaoComprovadas = recortarFaixasCobertura(carga && carga.coberturaNaoComprovada, de, ate);
  if (faixasNaoComprovadas.length) {
    motivos.push({
      codigo: "cobertura_oficial_nao_comprovada",
      texto: `Cobertura oficial não comprovada em ${faixasSemDadoTexto(faixasNaoComprovadas, 4)} (import sem cobertura ou publicado antes do fim do dia).`,
    });
  }
  if (carga && carga.completudeOficial && typeof carga.completudeOficial === "object") {
    const fontesIncompletas = Array.isArray(carga.completudeOficial.fontesIncompletas)
      ? [...new Set(carga.completudeOficial.fontesIncompletas
        .filter((nome) => typeof nome === "string" && nome.trim())
        .map((nome) => nome.trim()))]
      : [];
    const nomes = fontesIncompletas.length ? ` (${fontesIncompletas.join(", ")})` : "";
    motivos.push({
      codigo: "fontes_oficiais_incompletas",
      texto: `A sincronização oficial terminou com fontes incompletas${nomes}: o resultado de algumas vendas pode mudar.`,
    });
  }
  if (leituraIncompletaNoPeriodo(carga, de, ate)) {
    motivos.push({
      codigo: "leitura_incompleta",
      texto: "Leitura da Central de Vendas incompleta no período: podem faltar pedidos.",
    });
  }
  return {
    analiseCompleta: forcarIncompleta ? false : motivos.length === 0,
    motivos,
  };
}

function montarConclusao({ disponivel, totais, analiseCompleta, parcialHoje = false }) {
  if (!disponivel) return "Sem dados de vendas no período: não é possível dizer se houve prejuízo.";
  const { comPrejuizo, analisados, pedidosValidos } = totais;
  let texto;
  if (comPrejuizo > 0) {
    texto = `${comPrejuizo} venda(s) com prejuízo entre ${analisados} analisada(s) de ${pedidosValidos} venda(s) válida(s) no período.`
      + (analiseCompleta ? "" : " Análise incompleta: pode haver outras.");
  } else if (pedidosValidos === 0) {
    texto = "Nenhuma venda válida no período."
      + (analiseCompleta ? "" : " Análise incompleta: pode haver vendas sem dado.");
  } else if (analiseCompleta) {
    texto = `Nenhuma venda com prejuízo: todas as ${pedidosValidos} venda(s) válida(s) do período foram analisadas.`;
  } else {
    texto = `Nenhuma venda com prejuízo entre as ${analisados} analisada(s) de ${pedidosValidos} válida(s); NÃO é possível afirmar que não houve prejuízo (análise incompleta).`;
  }
  if (parcialHoje === true) texto += " Hoje ainda está em andamento.";
  return texto;
}

function limitarAvisos(avisos, limite) {
  const lista = Array.isArray(avisos) ? avisos : [];
  if (limite <= 0) return [];
  if (lista.length <= limite) return lista.slice();
  const manter = limite - 1;
  return [...lista.slice(0, manter), `… e mais ${lista.length - manter} aviso(s).`];
}

// Garante <= 7500 bytes (nunca chega ao `limitar` de 8000): corta sem_dado em
// 6 grupos + total, avisos em 8 e, se ainda passar, reduz `itensNegativos`
// (nunca a lista nem os totais).
function ajustarSaida(saida) {
  if (saida.fontes && typeof saida.fontes === "object") {
    const grupos = Array.isArray(saida.fontes.sem_dado) ? saida.fontes.sem_dado : [];
    saida.fontes.semDadoGrupos = grupos.length;
    saida.fontes.sem_dado = grupos.slice(0, MAX_GRUPOS_SEM_DADO);
  }
  const avisosOriginais = Array.isArray(saida.avisos) ? saida.avisos : [];
  saida.avisos = limitarAvisos(avisosOriginais, MAX_AVISOS);

  let guarda = 0;
  while (bytesJson(saida) > LIMITE_BYTES && Array.isArray(saida.itensNegativos)
    && saida.itensNegativos.length > 0 && guarda < 1000) {
    saida.itensNegativos = saida.itensNegativos.slice(0, -1);
    guarda += 1;
  }
  for (const limite of [6, 4, 2, 1, 0]) {
    if (bytesJson(saida) <= LIMITE_BYTES) break;
    saida.avisos = limitarAvisos(avisosOriginais, limite);
  }
  return saida;
}

async function executarVendasPrejuizo({ args, cliente, conta }, deps = {}) {
  const de = String(args.de);
  const ate = String(args.ate);
  const hoje = hojeDasDeps(deps);
  const invalido = validarPeriodoVendas(de, ate, hoje);
  if (invalido) return invalido;

  const pageBruta = Number.isInteger(args.page) ? args.page : 1;
  const page = Math.min(Math.max(pageBruta, 1), 1000);

  const carga = (await carregarHibrido(deps)({ cliente, conta, de, ate, hoje }, deps)) || {};
  const pedidos = recortar(carga.pedidos, de, ate);
  const fontes = fontesDoPeriodo(carga, de, ate);
  const frescor = frescorPublico(frescorDoPeriodo(carga.frescor, pedidos, fontes));

  const live = pedidos.filter(ehLiveCentral);
  const provisorio = montarProvisorio(live, carga);
  const incompletoLive = Boolean(provisorio && provisorio.incompleto);
  const avisosBase = agregarAvisos({ ...carga, de, ate, fontes, incompletoLive });

  const contagem = {
    pedidosValidos: 0,
    foraDoResultado: 0,
    analisados: 0,
    analisadosOficiais: 0,
    analisadosProvisorios: 0,
    analisadosParciais: 0,
    semResultado: 0,
    semResultadoPorMotivo: { oficial_sem_resultado: 0, live_incompleto: 0, ao_vivo: 0 },
    comPrejuizo: 0,
    comPrejuizoOficiais: 0,
    comPrejuizoProvisorios: 0,
    pedidosComItemNegativo: 0,
  };
  let parciaisNaoNegativas = 0;
  let prejuizoTotalBruto = 0;
  let prejuizoOficialBruto = 0;
  let prejuizoProvisorioBruto = 0;
  const linhasPrejuizo = [];
  const linhasItensNegativos = [];

  pedidos.forEach((pedido, indice) => {
    const info = classificarPedido(pedido);
    if (info.tipo === "fora") {
      contagem.foraDoResultado += 1;
      return;
    }
    contagem.pedidosValidos += 1;
    if (info.tipo === "semResultado") {
      contagem.semResultado += 1;
      contagem.semResultadoPorMotivo[info.motivo] += 1;
      return;
    }
    contagem.analisados += 1;
    if (info.provisorio) contagem.analisadosProvisorios += 1;
    else contagem.analisadosOficiais += 1;
    if (info.parcial) contagem.analisadosParciais += 1;

    if (info.resultado < 0) {
      contagem.comPrejuizo += 1;
      if (info.provisorio) {
        contagem.comPrejuizoProvisorios += 1;
        prejuizoProvisorioBruto += info.resultado;
      } else {
        contagem.comPrejuizoOficiais += 1;
        prejuizoOficialBruto += info.resultado;
      }
      prejuizoTotalBruto += info.resultado;
      linhasPrejuizo.push({
        indice,
        resultadoBruto: info.resultado,
        data: textoDia(pedido.data),
        pedidoId: idTexto(pedido.pedidoId),
        linha: linhaLista(pedido, info),
      });
      return;
    }

    if (info.parcial) parciaisNaoNegativas += 1;

    let pedidoTemItemNegativo = false;
    const itens = Array.isArray(pedido.itens) ? pedido.itens : [];
    itens.forEach((item, indiceItem) => {
      if (!item) return;
      const brutoItem = numeroFinito(item.resultado);
      if (brutoItem === null) return;
      const resultadoItem = round2Limpo(brutoItem);
      if (resultadoItem === null || resultadoItem >= 0) return;
      pedidoTemItemNegativo = true;
      linhasItensNegativos.push({
        indice,
        indiceItem,
        resultadoItem,
        data: textoDia(pedido.data),
        pedidoId: idTexto(pedido.pedidoId),
        linha: linhaItemNegativo(pedido, item, info, resultadoItem),
      });
    });
    if (pedidoTemItemNegativo) contagem.pedidosComItemNegativo += 1;
  });

  // Ordem total e estável: resultado crescente, data crescente, pedidoId
  // crescente (string); o índice original só desempata duplicatas idênticas.
  linhasPrejuizo.sort((a, b) => {
    if (a.resultadoBruto !== b.resultadoBruto) return a.resultadoBruto - b.resultadoBruto;
    if (a.data !== b.data) return a.data < b.data ? -1 : 1;
    if (a.pedidoId !== b.pedidoId) return a.pedidoId < b.pedidoId ? -1 : 1;
    return a.indice - b.indice;
  });

  linhasItensNegativos.sort((a, b) => {
    if (a.resultadoItem !== b.resultadoItem) return a.resultadoItem - b.resultadoItem;
    if (a.data !== b.data) return a.data < b.data ? -1 : 1;
    if (a.pedidoId !== b.pedidoId) return a.pedidoId < b.pedidoId ? -1 : 1;
    return a.indice - b.indice || a.indiceItem - b.indiceItem;
  });

  const totais = {
    pedidosValidos: contagem.pedidosValidos,
    foraDoResultado: contagem.foraDoResultado,
    analisados: contagem.analisados,
    analisadosOficiais: contagem.analisadosOficiais,
    analisadosProvisorios: contagem.analisadosProvisorios,
    analisadosParciais: contagem.analisadosParciais,
    semResultado: contagem.semResultado,
    semResultadoPorMotivo: { ...contagem.semResultadoPorMotivo },
    comPrejuizo: contagem.comPrejuizo,
    comPrejuizoOficiais: contagem.comPrejuizoOficiais,
    comPrejuizoProvisorios: contagem.comPrejuizoProvisorios,
    prejuizoTotal: round2Limpo(prejuizoTotalBruto),
    prejuizoOficial: round2Limpo(prejuizoOficialBruto),
    prejuizoProvisorio: round2Limpo(prejuizoProvisorioBruto),
    pedidosComItemNegativo: contagem.pedidosComItemNegativo,
  };

  const parcialHoje = carga.parcial_hoje === true;
  const coberturaBase = { carga, fontes, de, ate, hoje, totais, parciaisNaoNegativas, pedidos };

  if (!fontes.central && !fontes.central_live && !fontes.ao_vivo && !provisorio) {
    const cobertura = montarCobertura({ ...coberturaBase, forcarIncompleta: true });
    return ajustarSaida({
      disponivel: false,
      motivo: MOTIVO_SEM_VENDAS,
      periodo: { de, ate },
      conta: conta ? contaParaModelo(conta) : null,
      cobertura,
      conclusao: montarConclusao({ disponivel: false, totais, analiseCompleta: cobertura.analiseCompleta }),
      fontes: { ...fontes },
      avisos: avisosBase,
      frescor,
    });
  }

  const cobertura = montarCobertura(coberturaBase);
  const total = totais.comPrejuizo;
  const totalPaginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const lista = page <= totalPaginas
    ? linhasPrejuizo.slice((page - 1) * POR_PAGINA, page * POR_PAGINA).map((x) => x.linha)
    : [];
  const avisos = Array.isArray(avisosBase) ? avisosBase.slice() : [];
  if (page > totalPaginas) {
    avisos.unshift(`Página ${page} não existe: há ${totalPaginas} página(s).`);
  }

  return ajustarSaida({
    periodo: { de, ate },
    conta: conta ? contaParaModelo(conta) : null,
    totais,
    cobertura,
    conclusao: montarConclusao({ disponivel: true, totais, analiseCompleta: cobertura.analiseCompleta, parcialHoje }),
    lista,
    paginacao: { page, porPagina: POR_PAGINA, total, totalPaginas },
    itensNegativos: linhasItensNegativos.slice(0, MAX_ITENS_NEGATIVOS).map((x) => x.linha),
    fontes: { ...fontes },
    frescor,
    avisos,
  });
}

module.exports = [
  {
    nome: "vendas_prejuizo",
    descricao:
      "Analisa TODOS os pedidos válidos do período informado (até 366 dias, inclusive hoje) para achar vendas com prejuízo (resultado/lucro < 0), "
      + "nunca só totais ou o top de produtos mais lucrativos. "
      + "Os totais (comPrejuizo, prejuizoTotal, analisados etc.) valem para o período inteiro e são iguais em qualquer página; "
      + "a lista de vendas com prejuízo é paginada (page, 10 por página), do pior resultado para o melhor, e itensNegativos mostra à parte itens negativos em pedidos positivos. "
      + "Pedidos LIVE da Central completos são provisórios; LIVE incompletos, Mercado Livre ao vivo e oficiais sem resultado não são analisados e aparecem em cobertura.motivos. "
      + "Sempre respeite cobertura.analiseCompleta: se false, não afirme que não houve prejuízo. "
      + "Não é margem projetada de anúncio (para isso use margem_prejuizo). "
      + "null nunca vira 0.",
    escopo: "cliente",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...propsPeriodo,
        page: { type: "integer", minimum: 1, maximum: 1000, description: "página da lista (padrão 1)" },
      },
      required: ["cliente", "de", "ate"],
    },
    executar: executarVendasPrejuizo,
  },
];
