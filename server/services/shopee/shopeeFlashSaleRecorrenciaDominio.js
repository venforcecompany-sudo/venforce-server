// Regras puras da recorrência diária de ofertas relâmpago Shopee.
//
// Sem banco, sem rede, sem estado: recebe as respostas reais da Shopee
// (snake_case) e a configuração já validada, devolve simulação, payload de
// itens e plano de dias. É a MESMA semântica do núcleo do Portal
// (Portal/shopee-flash-sale-recorrencia.js, VFRecorrenciaFS), agora com:
//   - fuso explícito America/Sao_Paulo (container Render é UTC);
//   - cópia/snapshot versionado da oferta-base (fingerprint estável);
//   - desconto mínimo E máximo dos critérios reais (nunca aumenta o desconto);
//   - limite de 20 anúncios distintos;
//   - plano de dias com execuções da própria recorrência (agendado/pulada).
const crypto = require("crypto");

const TZ_PADRAO = "America/Sao_Paulo";
const MAX_ANUNCIOS = 20;
const LIMITES = Object.freeze({ pct: [1, 100], fixo: [1, 9999] });

// ---------------------------------------------------------------------------
// Fuso (Intl nativo; mesmo padrão de centralVendasNoturnoScheduler)
// ---------------------------------------------------------------------------

const formatadores = new Map();
function formatadorDoFuso(timeZone) {
  if (!formatadores.has(timeZone)) {
    formatadores.set(timeZone, new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }));
  }
  return formatadores.get(timeZone);
}

function partesNoFuso(instanteMs, timeZone = TZ_PADRAO) {
  const p = {};
  for (const { type, value } of formatadorDoFuso(timeZone).formatToParts(new Date(instanteMs))) {
    if (type !== "literal") p[type] = Number(value);
  }
  return { ano: p.year, mes: p.month, dia: p.day, hora: p.hour, minuto: p.minute, segundo: p.second };
}

function offsetDoFuso(instanteMs, timeZone = TZ_PADRAO) {
  const p = partesNoFuso(instanteMs, timeZone);
  const paredeComoUtc = Date.UTC(p.ano, p.mes - 1, p.dia, p.hora, p.minuto, p.segundo);
  return paredeComoUtc - Math.floor(instanteMs / 1000) * 1000;
}

function instanteDaHoraLocal({ ano, mes, dia, hora, minuto, segundo = 0 }, timeZone = TZ_PADRAO) {
  const palpite = Date.UTC(ano, mes - 1, dia, hora, minuto, segundo);
  const primeiro = palpite - offsetDoFuso(palpite, timeZone);
  const segundoOffset = offsetDoFuso(primeiro, timeZone);
  return palpite - segundoOffset;
}

function doisDigitos(n) {
  return String(n).padStart(2, "0");
}

function diaLocal(instanteMs, timeZone = TZ_PADRAO) {
  const p = partesNoFuso(instanteMs, timeZone);
  return `${p.ano}-${doisDigitos(p.mes)}-${doisDigitos(p.dia)}`;
}

function parseHora(valor) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(valor == null ? "" : valor).trim());
  if (!m) return null;
  const hora = Number(m[1]);
  const minuto = Number(m[2]);
  if (hora > 23 || minuto > 59) return null;
  return { hora, minuto };
}

// Próximo instante ESTRITAMENTE posterior a agora em que o fuso marca
// hora:minuto (nunca dispara no mesmo segundo do boot).
function proximoDisparoMs(agoraMs, hora = "09:00", timeZone = TZ_PADRAO) {
  const h = parseHora(hora) || parseHora("09:00");
  const hoje = partesNoFuso(agoraMs, timeZone);
  for (let adiante = 0; adiante <= 2; adiante++) {
    const d = new Date(Date.UTC(hoje.ano, hoje.mes - 1, hoje.dia + adiante));
    const alvo = instanteDaHoraLocal({
      ano: d.getUTCFullYear(), mes: d.getUTCMonth() + 1, dia: d.getUTCDate(),
      hora: h.hora, minuto: h.minuto, segundo: 0,
    }, timeZone);
    if (alvo > agoraMs) return alvo;
  }
  return null;
}

function inicioDoDiaLocalMs(instanteMs, timeZone = TZ_PADRAO) {
  const p = partesNoFuso(instanteMs, timeZone);
  return instanteDaHoraLocal({ ano: p.ano, mes: p.mes, dia: p.dia, hora: 0, minuto: 0, segundo: 0 }, timeZone);
}

// Soma dias de CALENDÁRIO no fuso (não 24h fixas).
function adicionarDiasLocaisMs(instanteMs, dias, timeZone = TZ_PADRAO) {
  const p = partesNoFuso(instanteMs, timeZone);
  const base = new Date(Date.UTC(p.ano, p.mes - 1, p.dia + dias));
  return instanteDaHoraLocal({
    ano: base.getUTCFullYear(), mes: base.getUTCMonth() + 1, dia: base.getUTCDate(),
    hora: 0, minuto: 0, segundo: 0,
  }, timeZone);
}

function partesDoDia(dia, timeZone = TZ_PADRAO) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dia || ""));
  if (!m) return null;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const d = Number(m[3]);
  const inicioMs = instanteDaHoraLocal({ ano, mes, dia: d, hora: 0, minuto: 0, segundo: 0 }, timeZone);
  const fimMs = instanteDaHoraLocal({ ano, mes, dia: d, hora: 23, minuto: 59, segundo: 59 }, timeZone);
  const fimExclusivoMs = instanteDaHoraLocal({ ano, mes, dia: d + 1, hora: 0, minuto: 0, segundo: 0 }, timeZone);
  return { inicioMs, fimMs, fimExclusivoMs };
}

function janelaDoDia(dia, timeZone = TZ_PADRAO) {
  const p = partesDoDia(dia, timeZone);
  if (!p) return null;
  return {
    inicio: Math.floor(p.inicioMs / 1000),
    fim: Math.floor(p.fimMs / 1000),
    inicioMs: p.inicioMs,
    fimMs: p.fimMs,
    fimExclusivo: Math.floor(p.fimExclusivoMs / 1000),
    fimExclusivoMs: p.fimExclusivoMs,
  };
}

// Janela integral = começa 00:00:00 local e termina em 23:59:59 (ou depois)
// no mesmo dia local.
function janelaIntegral(h, timeZone = TZ_PADRAO) {
  const inicioSeg = Number(h && h.start_time);
  const fimSeg = Number(h && h.end_time);
  if (!Number.isSafeInteger(inicioSeg) || !Number.isSafeInteger(fimSeg) || inicioSeg <= 0 || fimSeg <= inicioSeg) {
    return false;
  }
  const p = partesNoFuso(inicioSeg * 1000, timeZone);
  if (p.hora !== 0 || p.minuto !== 0 || p.segundo !== 0) return false;
  const dia = `${p.ano}-${doisDigitos(p.mes)}-${doisDigitos(p.dia)}`;
  const janela = janelaDoDia(dia, timeZone);
  return Boolean(janela) && fimSeg >= janela.fim;
}

// Chave YYYY-MM-DD de uma execução: aceita string de DATE (preferida), Date,
// ISO ou epoch (s/ms).
function chaveDia(valor, timeZone = TZ_PADRAO) {
  if (typeof valor === "string" && /^\d{4}-\d{2}-\d{2}$/.test(valor)) return valor;
  if (valor instanceof Date) return diaLocal(valor.getTime(), timeZone);
  if (typeof valor === "number" && Number.isFinite(valor)) {
    return diaLocal(valor > 1e12 ? valor : valor * 1000, timeZone);
  }
  if (typeof valor === "string" && valor) {
    const ms = Date.parse(valor);
    if (Number.isFinite(ms)) return diaLocal(ms, timeZone);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Base / snapshot
// ---------------------------------------------------------------------------

function numero(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function inteiroNaoNegativo(v) {
  const n = numero(v);
  return n != null && n >= 0 ? Math.floor(n) : 0;
}

function variacaoDe(obj, modelId, nome, campoStatus) {
  const promo = numero(obj.input_promotion_price);
  const status = numero(obj[campoStatus]);
  return {
    modelId,
    nome: nome == null ? null : String(nome),
    saldo: inteiroNaoNegativo(obj.stock),
    estoqueCampanha: numero(obj.campaign_stock),
    precoPromo: promo,
    precoOriginal: numero(obj.original_price),
    status,
    ativa: status === 1 && promo != null && promo > 0,
  };
}

// Normaliza a resposta de get_shop_flash_sale_items. Models são agrupados por
// item; item sem models vira uma variação sintética (modelId 0). Nunca inventa
// item que não veio na resposta.
function normalizarBase(dados) {
  const info = Array.isArray(dados && dados.item_info) ? dados.item_info : [];
  const models = Array.isArray(dados && dados.models) ? dados.models : [];
  const anuncios = info.map((it) => {
    const itemId = Number(it.item_id);
    const dele = models.filter((m) => Number(m.item_id) === itemId);
    const variacoes = dele.length
      ? dele.map((m) => variacaoDe(m, Number(m.model_id), m.model_name, "status"))
      : [variacaoDe(it, 0, null, "item_status")];
    return {
      itemId,
      nome: it.item_name == null ? null : String(it.item_name),
      limite: inteiroNaoNegativo(it.purchase_limit),
      comVariacao: dele.length > 0,
      variacoes,
    };
  });
  return { anuncios };
}

// Fingerprint estável do que NÃO pode mudar sem o operador salvar de novo:
// identidade (item/model), limite de compra e preços promocionais/originais.
// Saldo, status e nome podem mudar a qualquer momento (revalidados na hora).
function fingerprintDaBase(base) {
  const anuncios = (base && Array.isArray(base.anuncios) ? base.anuncios : [])
    .slice()
    .sort((a, b) => Number(a.itemId) - Number(b.itemId))
    .map((a) => ({
      i: Number(a.itemId),
      l: inteiroNaoNegativo(a.limite),
      v: (Array.isArray(a.variacoes) ? a.variacoes : [])
        .slice()
        .sort((x, y) => Number(x.modelId) - Number(y.modelId))
        .map((v) => ({
          m: Number(v.modelId),
          p: v.precoPromo == null ? null : Number(v.precoPromo),
          o: v.precoOriginal == null ? null : Number(v.precoOriginal),
        })),
    }));
  return `sha256:${crypto.createHash("sha256").update(JSON.stringify(anuncios), "utf8").digest("hex")}`;
}

// ---------------------------------------------------------------------------
// Regras / exceções
// ---------------------------------------------------------------------------

function validarRegra(r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return { ok: false, erro: "Regra ausente." };
  const limites = LIMITES[r.modo];
  if (!limites) return { ok: false, erro: "Escolha % do saldo ou quantidade fixa." };
  const valor = r.valor;
  if (typeof valor !== "number" || !Number.isSafeInteger(valor) || valor < limites[0] || valor > limites[1]) {
    return { ok: false, erro: `Informe um inteiro de ${limites[0]} a ${limites[1]}.` };
  }
  return { ok: true, valor };
}

function validarExcecoes(excecoes, itemIds) {
  if (excecoes == null) return { ok: true, excecoes: {} };
  if (typeof excecoes !== "object" || Array.isArray(excecoes)) {
    return { ok: false, erro: "Exceções devem ser um objeto por item_id." };
  }
  const ids = itemIds instanceof Set ? itemIds : new Set(itemIds || []);
  const limpas = {};
  for (const chave of Object.keys(excecoes)) {
    if (!/^\d+$/.test(chave) || !ids.has(Number(chave))) {
      return { ok: false, erro: `Exceção para item ${chave} que não existe na oferta-base.` };
    }
    const e = excecoes[chave];
    if (!e || typeof e !== "object" || Array.isArray(e)) {
      return { ok: false, erro: `Exceção do item ${chave} inválida.` };
    }
    if (e.modo === "excluir") {
      limpas[chave] = { modo: "excluir" };
      continue;
    }
    if (e.modo !== "pct" && e.modo !== "fixo") {
      return { ok: false, erro: `Modo da exceção do item ${chave} inválido.` };
    }
    const v = validarRegra(e);
    if (!v.ok) return { ok: false, erro: `Exceção do item ${chave}: ${v.erro}` };
    limpas[chave] = { modo: e.modo, valor: v.valor };
  }
  return { ok: true, excecoes: limpas };
}

function regraDoAnuncio(config, itemId) {
  const excecoes = config && config.excecoes ? config.excecoes : {};
  const e = excecoes[itemId];
  if (e && e.modo === "excluir") return { modo: "excluir", valor: null, herdada: false };
  if (e && (e.modo === "pct" || e.modo === "fixo")) {
    const v = validarRegra(e);
    if (v.ok) return { modo: e.modo, valor: v.valor, herdada: false };
  }
  const g = validarRegra(config && config.regra);
  return {
    modo: config && config.regra ? config.regra.modo : null,
    valor: g.ok ? g.valor : null,
    herdada: true,
  };
}

// Critérios reais: menor mínimo positivo e menor máximo positivo (mais
// restritivos entre as categorias, porque o item da oferta não traz categoria).
function descontosDosCriterios(dados) {
  const criteria = Array.isArray(dados && dados.criteria) ? dados.criteria : [];
  const minimos = [];
  const maximos = [];
  for (const c of criteria) {
    const min = numero(c && c.min_discount);
    if (min != null && min > 0) minimos.push(min / 100);
    const max = numero(c && c.max_discount);
    if (max != null && max > 0) maximos.push(max / 100);
  }
  return {
    minimo: minimos.length ? Math.min(...minimos) : null,
    maximo: maximos.length ? Math.min(...maximos) : null,
  };
}

// ---------------------------------------------------------------------------
// Simulação (mesma semântica do Portal, mais desconto máximo)
// ---------------------------------------------------------------------------

function avaliar(v, regra, descontoMinimo, descontoMaximo) {
  const r = {
    modelId: v.modelId,
    nome: v.nome,
    saldo: v.saldo,
    precoPromo: v.precoPromo,
    precoOriginal: v.precoOriginal,
    desconto: v.precoOriginal && v.precoPromo != null ? 1 - v.precoPromo / v.precoOriginal : null,
    qtd: 0,
    codigo: "",
    calculo: "—",
    elegivelFixo: false,
  };
  if (regra.modo === "excluir") { r.codigo = "excluido"; return r; }
  if (!v.ativa) { r.codigo = "inativa"; return r; }
  if (v.saldo <= 0) { r.codigo = "saldo0"; r.calculo = "saldo 0"; return r; }
  if (descontoMinimo != null && (r.desconto == null || r.desconto < descontoMinimo - 1e-9)) {
    r.codigo = "revalidar";
    return r;
  }
  if (descontoMaximo != null && r.desconto != null && r.desconto > descontoMaximo + 1e-9) {
    r.codigo = "desconto_acima";
    return r;
  }
  if (regra.valor == null) { r.codigo = "regra_invalida"; return r; }
  if (regra.modo === "pct") {
    const bruto = v.saldo * regra.valor / 100;
    const q = Math.floor(bruto + 1e-9);
    r.calculo = `${regra.valor}% × ${v.saldo} → ${q}`;
    if (q < 1) { r.codigo = "arred0"; return r; }
    r.qtd = q;
    r.codigo = "ok";
    return r;
  }
  r.elegivelFixo = true;
  return r;
}

// Fixo vale POR VARIAÇÃO: cada variação elegível entra com o valor inteiro;
// se o saldo dela for menor, entra com todo o saldo (nunca divide entre variações).
function alocarFixo(variacoes, fixo) {
  for (const x of variacoes) {
    if (!x.elegivelFixo) continue;
    const q = Math.min(fixo, x.saldo);
    x.qtd = q;
    x.codigo = "ok";
    x.calculo = q < fixo ? `fixo ${fixo} > saldo ${x.saldo} → todo o saldo` : `${fixo} de ${x.saldo}`;
  }
}

function simular(base, config, opts = {}) {
  const descontoMinimo = opts.descontoMinimo == null ? null : opts.descontoMinimo;
  const descontoMaximo = opts.descontoMaximo == null ? null : opts.descontoMaximo;
  const anunciosBase = (base && Array.isArray(base.anuncios) ? base.anuncios : []);
  const anuncios = anunciosBase.map((a) => {
    const regra = regraDoAnuncio(config, a.itemId);
    const variacoes = a.variacoes.map((v) => avaliar(v, regra, descontoMinimo, descontoMaximo));
    if (regra.modo === "fixo" && regra.valor != null) alocarFixo(variacoes, regra.valor);
    const ok = variacoes.filter((x) => x.codigo === "ok");
    return {
      itemId: a.itemId,
      nome: a.nome,
      limite: a.limite,
      comVariacao: Boolean(a.comVariacao),
      regra,
      variacoes,
      ok: ok.length > 0,
      variacoesOk: ok.length,
      qtd: ok.reduce((soma, x) => soma + x.qtd, 0),
    };
  });
  const todas = [];
  for (const a of anuncios) todas.push(...a.variacoes);
  const porMotivo = {};
  for (const x of todas) {
    if (x.codigo !== "ok") porMotivo[x.codigo] = (porMotivo[x.codigo] || 0) + 1;
  }
  return {
    bloqueio: anuncios.length > MAX_ANUNCIOS ? "acima_de_20" : null,
    anuncios,
    anunciosOk: anuncios.filter((a) => a.ok).length,
    anunciosTotal: anuncios.length,
    variacoesOk: todas.filter((x) => x.codigo === "ok").length,
    variacoesTotal: todas.length,
    unidades: anuncios.reduce((soma, a) => soma + a.qtd, 0),
    porMotivo,
  };
}

// Payload exato de add_shop_flash_sale_items (preço promocional da base, nunca
// alterado; estoque = qtd calculada na hora e nunca acima do saldo).
function itensParaExecucao(sim) {
  if (!sim || sim.bloqueio) return null;
  const items = [];
  for (const a of sim.anuncios) {
    const ok = a.variacoes.filter((v) => v.codigo === "ok" && v.qtd >= 1);
    if (!ok.length) continue;
    if (a.comVariacao) {
      items.push({
        item_id: a.itemId,
        purchase_limit: a.limite,
        models: ok.map((v) => ({
          model_id: v.modelId,
          input_promo_price: v.precoPromo,
          stock: v.qtd,
        })),
      });
    } else {
      items.push({
        item_id: a.itemId,
        purchase_limit: a.limite,
        item_input_promo_price: ok[0].precoPromo,
        item_stock: ok[0].qtd,
      });
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Plano de dias
// ---------------------------------------------------------------------------

const STATUS_COM_OFERTA = new Set([
  "pendente", "criando", "criada", "parcial", "sem_itens", "itens_pendentes", "incerta", "reconciliada",
]);

const STATUS_EM_VOO = new Set(["pendente", "criando", "incerta", "itens_pendentes"]);

function normalizarExecucao(exec, timeZone) {
  if (!exec) return null;
  const dia = chaveDia(exec.dia != null ? exec.dia : exec.diaExecucao, timeZone);
  if (!dia) return null;
  const flashSaleId = exec.flashSaleId != null ? exec.flashSaleId : exec.flash_sale_id;
  const id = Number(exec.id);
  const criadoEm = exec.criadoEm != null ? exec.criadoEm : exec.criado_em;
  const criadoMs = Date.parse(criadoEm);
  return {
    dia,
    status: exec.status,
    flashSaleId: flashSaleId == null ? null : String(flashSaleId),
    erroCodigo: exec.erroCodigo != null ? exec.erroCodigo : (exec.erro_codigo != null ? exec.erro_codigo : null),
    janelaInicio: exec.janelaInicio != null ? exec.janelaInicio : exec.janela_inicio,
    janelaFim: exec.janelaFim != null ? exec.janelaFim : exec.janela_fim,
    ordem: Number.isSafeInteger(id) && id > 0 ? id : (Number.isFinite(criadoMs) ? criadoMs : 0),
  };
}

function numeroSeguro(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Oferta cobre o dia local INTEIRO (00:00–23:59), mesmo que tenha começado no
// dia anterior. É a definição de cobertura da diária; oferta parcial só
// bloqueia o próprio dia.
function ofertaCobreDia(oferta, dia, timeZone = TZ_PADRAO) {
  const janela = janelaDoDia(dia, timeZone);
  if (!janela) return false;
  const ini = numeroSeguro(oferta && oferta.start_time);
  const fim = numeroSeguro(oferta && oferta.end_time);
  if (ini == null || fim == null) return false;
  return ini <= janela.inicio && fim >= janela.fim;
}

function ofertaOcupaDia(oferta, dia, timeZone = TZ_PADRAO) {
  const janela = janelaDoDia(dia, timeZone);
  if (!janela) return false;
  const ini = numeroSeguro(oferta && oferta.start_time);
  const fim = numeroSeguro(oferta && oferta.end_time);
  return ini != null && fim != null && ini < janela.fimExclusivo && fim > janela.inicio;
}

// Só status Shopee ATIVO (1) + ID válido + janela integral confirmam cobertura.
// Oferta desabilitada pode reservar o dia, mas nunca publica confirmadaAoVivo.
function ofertaTemIdValido(oferta) {
  const id = Number(oferta && oferta.flash_sale_id);
  return Number.isSafeInteger(id) && id > 0;
}

function ofertaAtivaIntegral(oferta, dia, timeZone = TZ_PADRAO) {
  return Number(oferta && oferta.status) === 1
    && ofertaTemIdValido(oferta)
    && ofertaCobreDia(oferta, dia, timeZone);
}

function horarioIntegralDoDia(horarios, dia, timeZone = TZ_PADRAO) {
  const janela = janelaDoDia(dia, timeZone);
  if (!janela) return null;
  return (Array.isArray(horarios) ? horarios : []).find((h) => {
    const ini = numeroSeguro(h && h.start_time);
    return ini != null && ini >= janela.inicio && ini < janela.fimExclusivo && janelaIntegral(h, timeZone);
  }) || null;
}

function horariosDoDia(horarios, dia, timeZone = TZ_PADRAO) {
  const janela = janelaDoDia(dia, timeZone);
  if (!janela) return [];
  return (Array.isArray(horarios) ? horarios : []).filter((h) => {
    const ini = numeroSeguro(h && h.start_time);
    return ini != null && ini >= janela.inicio && ini < janela.fimExclusivo;
  });
}

function execucaoComOfertaPotencial(exec) {
  return Boolean(exec && STATUS_COM_OFERTA.has(exec.status) && exec.flashSaleId);
}

function mapaExecucoes(execucoes, timeZone) {
  const porDia = new Map();
  for (const bruta of Array.isArray(execucoes) ? execucoes : []) {
    const e = normalizarExecucao(bruta, timeZone);
    if (!e) continue;
    const anterior = porDia.get(e.dia);
    // 'excluida' é terminal e não cobre o dia, mas uma nova execução posterior
    // (novo id/created) volta a vencer. 'pulada' nunca vence uma oferta real.
    if (!anterior
      || (anterior.status === "pulada" && e.status !== "pulada")
      || (e.status !== "pulada" && e.ordem >= anterior.ordem)) {
      porDia.set(e.dia, e);
    }
  }
  return porDia;
}

// Seleção da vigência (engine do worker): amanhã em diante, no fuso. Cobertura
// integral futura confirmada é TETO: nunca cria depois dela, mas revisita os
// dias anteriores ainda futuros. Ocupação/sem slot provados no retorno válido
// pulam o dia com motivo; histórico serve de proteção, nunca de confirmação.
function selecionarDiaVigencia(p = {}) {
  const timeZone = p.timeZone || TZ_PADRAO;
  const agoraMs = p.agoraMs == null ? Date.now() : p.agoraMs;
  const dias = Number.isSafeInteger(p.dias) && p.dias > 1 ? p.dias : 8;
  const ofertas = (Array.isArray(p.ofertas) ? p.ofertas : [])
    .filter((o) => Number(o && o.status) !== 0 && ofertaTemIdValido(o));
  const horarios = Array.isArray(p.horarios) ? p.horarios : [];
  const execucoesPorDia = mapaExecucoes(p.execucoes, timeZone);

  let teto = null;
  let tetoConfirmado = false;
  for (let off = 1; off < dias; off++) {
    const inicioMs = adicionarDiasLocaisMs(agoraMs, off, timeZone);
    const dia = diaLocal(inicioMs, timeZone);
    const integralAtiva = ofertas.some((o) => ofertaAtivaIntegral(o, dia, timeZone));
    const exec = execucoesPorDia.get(dia) || null;
    if (integralAtiva || execucaoComOfertaPotencial(exec)) {
      teto = dia;
      tetoConfirmado = integralAtiva;
      break;
    }
  }

  const pulados = [];
  for (let off = 1; off < dias; off++) {
    const inicioMs = adicionarDiasLocaisMs(agoraMs, off, timeZone);
    const dia = diaLocal(inicioMs, timeZone);
    if (teto != null && dia >= teto) break;
    const ocupada = ofertas.find((o) => {
      const ini = numeroSeguro(o.start_time);
      const fim = numeroSeguro(o.end_time);
      const janela = janelaDoDia(dia, timeZone);
      return janela && ini != null && fim != null && ini < janela.fimExclusivo && fim > janela.inicio;
    });
    if (ocupada) {
      pulados.push({ dia, motivo: "DIA_OCUPADO" });
      continue;
    }
    const slot = horarioIntegralDoDia(horarios, dia, timeZone);
    if (!slot) {
      // Dia ausente da listagem (array não vazio) NÃO é prova de bloqueio:
      // suspende a seleção em vez de pular para um dia mais distante.
      if (horariosDoDia(horarios, dia, timeZone).length === 0) {
        return {
          alvo: null,
          pulados,
          teto,
          tetoConfirmado,
          suspenso: true,
          diaSuspenso: dia,
          motivo: "LEITURA_INCOMPLETA",
        };
      }
      pulados.push({ dia, motivo: "SEM_JANELA_INTEGRAL" });
      continue;
    }
    return {
      alvo: {
        data: dia,
        timeslotId: String(slot.timeslot_id),
        janelaInicio: numeroSeguro(slot.start_time),
        janelaFim: numeroSeguro(slot.end_time),
        slot,
      },
      pulados,
      teto,
      tetoConfirmado,
      suspenso: false,
      motivo: null,
    };
  }
  return {
    alvo: null,
    pulados,
    teto,
    tetoConfirmado,
    suspenso: false,
    motivo: teto != null ? "COBERTO" : "SEM_JANELA_INTEGRAL",
  };
}

function planejarDias(p = {}) {
  const timeZone = p.timeZone || TZ_PADRAO;
  const agoraMs = p.agoraMs == null ? Date.now() : p.agoraMs;
  const dias = Number.isSafeInteger(p.dias) && p.dias > 0 ? p.dias : 7;
  const ofertas = (Array.isArray(p.ofertas) ? p.ofertas : [])
    .filter((o) => Number(o.status) !== 0 && ofertaTemIdValido(o));
  const horarios = Array.isArray(p.horarios) ? p.horarios : [];
  const execucoesPorDia = mapaExecucoes(p.execucoes, timeZone);

  const out = [];
  let achouProxima = false;
  let achouCobertura = false;
  let leituraIncompleta = false;
  for (let off = 0; off < dias; off++) {
    const inicioMs = adicionarDiasLocaisMs(agoraMs, off, timeZone);
    const dia = diaLocal(inicioMs, timeZone);
    const janela = janelaDoDia(dia, timeZone);
    const inicioSeg = janela.inicio;
    const fimExclusivoSeg = janela.fimExclusivo;
    const fimSeg = janela.fim;

    const ocupada = ofertas.find((o) => {
      const ini = numeroSeguro(o.start_time);
      const fim = numeroSeguro(o.end_time);
      return ini != null && fim != null && ini < fimExclusivoSeg && fim > inicioSeg;
    }) || null;
    // A integral ATIVA pode estar depois de uma parcial na lista: procura
    // independentemente da ordem antes de decidir que o dia só está ocupado.
    const integralAtiva = ofertas.find((o) => ofertaAtivaIntegral(o, dia, timeZone)) || null;
    const slot = horarioIntegralDoDia(horarios, dia, timeZone);

    const exec = execucoesPorDia.get(dia) || null;
    const execComOferta = execucaoComOfertaPotencial(exec);
    const execEmVoo = Boolean(exec && STATUS_EM_VOO.has(exec.status) && !exec.flashSaleId);
    let status;
    let ofertaExistente = null;
    let motivoCodigo = null;
    let confirmadaAoVivo = false;

    if (integralAtiva) {
      const ini = numeroSeguro(integralAtiva.start_time);
      const fim = numeroSeguro(integralAtiva.end_time);
      const emAndamento = ini != null && fim != null && ini * 1000 <= agoraMs && fim * 1000 >= agoraMs;
      status = emAndamento ? "em_andamento" : "agendado";
      const daRecorrencia = execComOferta && String(exec.flashSaleId) === String(integralAtiva.flash_sale_id);
      ofertaExistente = {
        flashSaleId: String(integralAtiva.flash_sale_id),
        status: 1,
        origem: daRecorrencia ? "recorrencia" : "manual",
        startTime: ini,
        endTime: fim,
      };
      confirmadaAoVivo = off > 0 && !emAndamento;
      if (off > 0) achouCobertura = true;
    } else if (ocupada) {
      status = "ocupado";
      motivoCodigo = ofertaCobreDia(ocupada, dia, timeZone) ? "OFERTA_NAO_ATIVA" : "OFERTA_PARCIAL";
      ofertaExistente = {
        flashSaleId: String(ocupada.flash_sale_id),
        status: Number(ocupada.status),
        origem: "manual",
        startTime: numeroSeguro(ocupada.start_time),
        endTime: numeroSeguro(ocupada.end_time),
      };
    } else if (execComOferta) {
      const ini = numeroSeguro(exec.janelaInicio);
      const fim = numeroSeguro(exec.janelaFim);
      const emAndamento = ini != null && fim != null && ini * 1000 <= agoraMs && fim * 1000 >= agoraMs;
      status = emAndamento ? "em_andamento" : "agendado";
      ofertaExistente = {
        flashSaleId: exec.flashSaleId,
        status: 1,
        origem: "recorrencia",
        startTime: ini,
        endTime: fim,
      };
      motivoCodigo = "NAO_CONFIRMADA_AO_VIVO";
      if (off > 0) achouCobertura = true;
    } else if (execEmVoo) {
      status = exec.status;
      motivoCodigo = exec.erroCodigo || exec.status;
      if (off > 0) achouCobertura = true;
    } else if (exec && exec.status === "pulada") {
      status = "pulada";
      motivoCodigo = exec.erroCodigo || "PULADA";
    } else if (off === 0) {
      status = "hoje_livre";
    } else if (!slot && horariosDoDia(horarios, dia, timeZone).length === 0) {
      // Mesma distinção do seletor: dia AUSENTE da listagem não prova que a
      // Shopee fechou o dia. Fica pendente (leitura incompleta), nunca
      // "sem_periodo"/pulado silencioso.
      status = "pendente";
      motivoCodigo = "LEITURA_INCOMPLETA";
      leituraIncompleta = true;
    } else if (!slot) {
      status = "sem_periodo";
    } else if (p.temBase === false) {
      status = "sem_base";
    } else if (p.ativa === false) {
      status = "pausado";
    } else if (p.temItens === false) {
      status = "sem_itens";
    } else if (!achouProxima && !achouCobertura && !leituraIncompleta) {
      status = "proxima";
      achouProxima = true;
    } else {
      status = "planejado";
    }

    out.push({
      data: dia,
      indice: off,
      status,
      timeslotId: slot ? String(slot.timeslot_id) : null,
      janelaInicio: slot ? numeroSeguro(slot.start_time) : (janela ? inicioSeg : null),
      janelaFim: slot ? numeroSeguro(slot.end_time) : fimSeg,
      ofertaExistente,
      motivoCodigo,
      confirmadaAoVivo,
      slot: slot || null,
      ocupada,
    });
  }
  return out;
}

module.exports = {
  TZ_PADRAO,
  MAX_ANUNCIOS,
  LIMITES,
  partesNoFuso,
  instanteDaHoraLocal,
  diaLocal,
  parseHora,
  proximoDisparoMs,
  inicioDoDiaLocalMs,
  adicionarDiasLocaisMs,
  janelaDoDia,
  janelaIntegral,
  chaveDia,
  normalizarBase,
  fingerprintDaBase,
  validarRegra,
  validarExcecoes,
  regraDoAnuncio,
  descontosDosCriterios,
  simular,
  itensParaExecucao,
  ofertaCobreDia,
  ofertaOcupaDia,
  horarioIntegralDoDia,
  selecionarDiaVigencia,
  planejarDias,
};
