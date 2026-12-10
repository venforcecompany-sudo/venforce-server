// Recorrência diária de ofertas relâmpago Shopee — service.
//
// Responsabilidades:
//   - configuração por tenant (cliente_id) + conta (cliente_conta_id) + loja;
//   - snapshot VERSIONADO da oferta-base (cópia por referência, nunca altera);
//   - pausa/retomada sem cancelar ofertas já agendadas;
//   - prévia SOMENTE LEITURA (nenhum INSERT/UPDATE, só GETs na Shopee);
//   - histórico/status sem dados sensíveis;
//   - execução diária do worker: valida conta/grant, escolhe dia futuro com
//     janela integral 00:00–23:59 (America/Sao_Paulo) e sem oferta sobreposta,
//     revalida estoque/desconto, cria UMA oferta por loja/dia e reconcilia
//     falhas ambíguas por GET antes de qualquer nova gravação.
//
// O worker NUNCA chama delete/update de oferta: pausar/desligar não cancela
// nada. A API Shopee não tem idempotency key; falha ambígua vira estado
// 'incerta'/'itens_pendentes' e é reconciliada por listagem, nunca retentada
// às cegas.
const {
  TZ_PADRAO,
  MAX_ANUNCIOS,
  diaLocal,
  parseHora,
  partesNoFuso,
  proximoDisparoMs,
  inicioDoDiaLocalMs,
  adicionarDiasLocaisMs,
  janelaDoDia,
  normalizarBase,
  fingerprintDaBase,
  validarRegra,
  validarExcecoes,
  descontosDosCriterios,
  simular,
  itensParaExecucao,
  planejarDias,
  chaveDia,
} = require("./shopeeFlashSaleRecorrenciaDominio");

const HORIZONTE_DIAS = 8;
const LIMITE_HISTORICO = 100;
const LEASE_RECONCILIACAO_MS = 60000;
const MAX_TENTATIVAS_ITENS = 2;
const HORA_PADRAO = "09:00";

const ERROS_RECORRENCIA = Object.freeze({
  PARAMETRO_INVALIDO: [400, "Parâmetro inválido."],
  SEM_CONFIGURACAO: [409, "A recorrência desta Conta ainda não foi configurada."],
  CONTA_DIVERGENTE: [409, "A configuração da recorrência pertence a outra Conta/loja."],
  BASE_INVALIDA: [409, "A oferta-base não pode ser usada (excluída, rejeitada ou sem anúncios)."],
  BASE_ACIMA_DE_20: [400, "A oferta-base tem mais de 20 anúncios distintos."],
  GRANT_NAO_ENCONTRADO: [404, "Esta Conta não tem grant Shopee LIVE ativo."],
  WORKER_DESLIGADO: [409, "A execução agendada está desligada no servidor."],
  SHOPEE_INDISPONIVEL: [502, "A Shopee ou o gateway não respondeu como esperado."],
});

class ShopeeFlashSaleRecorrenciaError extends Error {
  constructor(code, message, status, detalhe = null) {
    super(message);
    this.name = "ShopeeFlashSaleRecorrenciaError";
    this.code = code;
    this.status = status;
    this.detalhe = detalhe;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, status: this.status, detalhe: this.detalhe };
  }
}

function erroRecorrencia(code, mensagem, detalhe = null) {
  const base = ERROS_RECORRENCIA[code] || ERROS_RECORRENCIA.PARAMETRO_INVALIDO;
  return new ShopeeFlashSaleRecorrenciaError(code, mensagem || base[1], base[0], detalhe);
}

function invalido(mensagem) {
  return erroRecorrencia("PARAMETRO_INVALIDO", mensagem);
}

function idValido(valor) {
  let n = null;
  if (typeof valor === "number") n = valor;
  else if (typeof valor === "string" && /^\d+$/.test(valor)) n = Number(valor);
  return n !== null && Number.isSafeInteger(n) && n > 0 ? n : null;
}

function inteiro(valor, min, max, padrao) {
  if (valor === undefined || valor === null || valor === "") return padrao;
  const n = Number(valor);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

function segundosOuNull(valor) {
  const n = Number(valor);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function workerHabilitadoDoEnv(env = process.env) {
  return String(env.SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED ?? "").trim().toLowerCase() === "true";
}

function horaDoEnv(env = process.env) {
  const bruto = env.SHOPEE_FLASH_SALE_RECORRENCIA_HORA;
  return parseHora(bruto) ? String(bruto).trim() : HORA_PADRAO;
}

// Mesma fronteira do worker (ShopeeFlashSaleRecorrenciaWorker.dentroDaHora):
// a janela abre no minuto configurado, inclusive, e segue aberta até 23:59.
function horaAtingida(agoraMs, hora, timeZone = TZ_PADRAO) {
  const alvo = parseHora(hora) || parseHora(HORA_PADRAO);
  const p = partesNoFuso(agoraMs, timeZone);
  return p.hora > alvo.hora || (p.hora === alvo.hora && p.minuto >= alvo.minuto);
}

function iso(valor) {
  if (valor == null) return null;
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function segundos(valor) {
  if (valor == null) return null;
  if (typeof valor === "number" && Number.isFinite(valor)) {
    return Math.floor(valor > 1e12 ? valor / 1000 : valor);
  }
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? null : Math.floor(d.getTime() / 1000);
}

function detalheSeguro(err) {
  const d = err && err.detalhe && typeof err.detalhe === "object" ? err.detalhe : {};
  const out = {};
  for (const chave of ["causa", "shopeeError", "shopeeRequestId", "gatewayCode", "diagnostico"]) {
    if (d[chave] !== undefined && d[chave] !== null) out[chave] = d[chave];
  }
  if (!out.causa && err && typeof err.code === "string") out.causa = err.code;
  return Object.keys(out).length ? out : null;
}

function sanitizarDetalheSalvo(detalhe) {
  if (!detalhe || typeof detalhe !== "object") return null;
  const out = {};
  for (const chave of ["causa", "shopeeError", "shopeeRequestId", "gatewayCode", "diagnostico"]) {
    if (detalhe[chave] !== undefined && detalhe[chave] !== null) out[chave] = detalhe[chave];
  }
  return Object.keys(out).length ? out : null;
}

const STATUS_LABELS = Object.freeze({
  pendente: "Aguardando execução",
  criando: "Criando oferta na Shopee",
  criada: "Oferta e itens criados",
  parcial: "Oferta criada com itens recusados",
  sem_itens: "Oferta criada sem itens",
  itens_pendentes: "Itens em reconciliação",
  incerta: "Criação incerta (reconciliar)",
  reconciliada: "Oferta encontrada na reconciliação",
  falhou: "Falha confirmada (sem oferta)",
  pulada: "Dia pulado",
});

const STATUS_COM_OFERTA = new Set(["criada", "parcial", "sem_itens", "reconciliada"]);

function resumoExecucao(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    dia: chaveDia(row.dia),
    diaExecucao: chaveDia(row.dia_execucao),
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] || row.status,
    timeslotId: row.timeslot_id == null ? null : String(row.timeslot_id),
    janelaInicio: segundos(row.janela_inicio),
    janelaFim: segundos(row.janela_fim),
    flashSaleId: row.flash_sale_id == null ? null : String(row.flash_sale_id),
    shopeeRequestId: row.shopee_request_id || null,
    itens: {
      anuncios: Number(row.itens_anuncios) || 0,
      variacoes: Number(row.itens_variacoes) || 0,
      unidades: Number(row.itens_unidades) || 0,
      ignorados: Number(row.itens_ignorados) || 0,
    },
    erroCodigo: row.erro_codigo || null,
    erroDetalhe: sanitizarDetalheSalvo(row.erro_detalhe_json),
    criadoEm: iso(row.criado_em),
    atualizadoEm: iso(row.atualizado_em),
    finalizadoEm: iso(row.finalizado_em),
  };
}

function codigoDeConta(err) {
  if (!err) return "ERRO_INTERNO";
  if (err.name === "ShopeeGrantError") {
    if (err.code === "GRANT_INATIVO" || err.code === "TOKEN_EXPIRADO" || err.code === "TOKEN_ILEGIVEL"
      || err.code === "GRANT_NAO_ENCONTRADO") return "SEM_GRANT";
    if (err.code === "CONTA_INATIVA" || err.code === "CLIENTE_INATIVO") return "CONTA_INATIVA";
  }
  return "ERRO_INTERNO";
}

// Erro de LEITURA na Shopee: grant/token ausente não é "indisponível", é
// SEM_GRANT (histórico precisa dizer isso ao operador).
function codigoDeErroLeitura(err) {
  if (!err) return "LEITURA_FALHOU";
  if (err.name === "ShopeeGrantError") return codigoDeConta(err);
  if (err.name === "ShopeeFlashSaleError") {
    if (["GRANT_NAO_ENCONTRADO", "GRANT_INATIVO", "TOKEN_EXPIRADO", "TOKEN_ILEGIVEL"].includes(err.code)) return "SEM_GRANT";
    if (["CONTA_INATIVA"].includes(err.code)) return "CONTA_INATIVA";
  }
  return "LEITURA_FALHOU";
}

function ehAmbiguo(err) {
  if (!err) return false;
  if (err.name === "ShopeeGrantError") return false;
  if (err.name === "ShopeeFlashSaleError") {
    if (err.code === "SHOPEE_RECUSOU" || err.code === "PARAMETRO_INVALIDO" || err.code === "NAO_CONFIGURADO") return false;
    return true;
  }
  return true; // desconhecido depois de tentar gravar: nunca retentar às cegas
}

function contarItens(itens) {
  let variacoes = 0;
  let unidades = 0;
  let anuncios = 0;
  for (const item of Array.isArray(itens) ? itens : []) {
    anuncios += 1;
    if (Array.isArray(item.models)) {
      for (const m of item.models) {
        variacoes += 1;
        unidades += Number(m.stock) || 0;
      }
    } else {
      variacoes += 1;
      unidades += Number(item.item_stock) || 0;
    }
  }
  return { anuncios, variacoes, unidades };
}

function chavesEsperadas(itens) {
  const chaves = [];
  for (const item of Array.isArray(itens) ? itens : []) {
    if (Array.isArray(item.models)) {
      for (const m of item.models) chaves.push(`${item.item_id}:${m.model_id}`);
    } else {
      chaves.push(`${item.item_id}:0`);
    }
  }
  return chaves;
}

// failed_items da Shopee vem por item (sem model_id) ou por model. Um item
// sem model_id significa TODOS os models dele recusados.
function resultadoDosItens(failed, itens) {
  if (!Array.isArray(failed) || failed.length === 0) return { status: "criada", nenhum: false };
  const itensFalhos = new Set();
  const modelosFalhos = new Set();
  for (const f of failed) {
    const itemId = Number(f && f.item_id);
    const modelId = f && f.model_id != null ? Number(f.model_id) : 0;
    if (!modelId) itensFalhos.add(itemId);
    else modelosFalhos.add(`${itemId}:${modelId}`);
  }
  let aceitos = 0;
  for (const item of Array.isArray(itens) ? itens : []) {
    const itemId = Number(item.item_id);
    if (Array.isArray(item.models)) {
      for (const m of item.models) {
        if (!itensFalhos.has(itemId) && !modelosFalhos.has(`${itemId}:${m.model_id}`)) aceitos += 1;
      }
    } else if (!itensFalhos.has(itemId)) {
      aceitos += 1;
    }
  }
  return aceitos === 0 ? { status: "sem_itens", nenhum: true } : { status: "parcial", nenhum: false };
}

function chavesReais(dados) {
  const chaves = new Set();
  const info = Array.isArray(dados && dados.item_info) ? dados.item_info : [];
  const models = Array.isArray(dados && dados.models) ? dados.models : [];
  for (const m of models) chaves.add(`${Number(m.item_id)}:${Number(m.model_id)}`);
  for (const it of info) {
    if (!models.some((m) => Number(m.item_id) === Number(it.item_id))) {
      chaves.add(`${Number(it.item_id)}:0`);
    }
  }
  return chaves;
}

function createShopeeFlashSaleRecorrenciaService({
  db,
  repository,
  flashSaleService,
  validarConta,
  ensureSchema,
  now = Date.now,
  timeZone = TZ_PADRAO,
  env = process.env,
  workerHabilitado,
  logger = console,
} = {}) {
  let _db = db;
  const obterDb = () => {
    if (_db === undefined) _db = require("../../config/database");
    return _db;
  };
  let _repo = repository;
  const repo = () => {
    if (!_repo) _repo = require("./shopeeFlashSaleRecorrenciaRepository").repository();
    return _repo;
  };
  let _flash = flashSaleService;
  const flash = () => {
    if (!_flash) _flash = require("./shopeeFlashSaleService").createShopeeFlashSaleService();
    return _flash;
  };
  let _validar = validarConta;
  const validar = () => {
    if (!_validar) _validar = require("./shopeeGrantService").validarContaShopee;
    return _validar;
  };
  let _ensure = ensureSchema;
  const ensure = () => {
    if (!_ensure) _ensure = require("../schema/schemaEnsure").ensureShopeeFlashSaleRecorrenciaSchema;
    return _ensure;
  };
  const habilitado = typeof workerHabilitado === "function" ? workerHabilitado : () => workerHabilitadoDoEnv(env);
  const horaLocal = () => horaDoEnv(env);

  // ---- leitura paginada ---------------------------------------------------

  async function lerItens(contaId, flashSaleId) {
    const itens = [];
    const models = [];
    let offset = 0;
    let total = null;
    for (let pagina = 0; pagina < 11; pagina++) {
      const r = await flash().listarItensOferta(contaId, flashSaleId, { offset, limit: 100 });
      const d = (r && r.dados) || {};
      const lote = Array.isArray(d.item_info) ? d.item_info : [];
      itens.push(...lote);
      if (Array.isArray(d.models)) models.push(...d.models);
      total = Number(d.total_count) || itens.length;
      offset += 100;
      if (!lote.length || offset >= total || offset > 1000) break;
    }
    return { item_info: itens, models, total_count: total == null ? itens.length : total };
  }

  async function lerOfertas(contaId, inicio, fim) {
    const ofertas = [];
    let offset = 0;
    let total = null;
    for (let pagina = 0; pagina < 11; pagina++) {
      const r = await flash().listarOfertas(contaId, { type: 0, offset, limit: 100, startTime: inicio, endTime: fim });
      const d = (r && r.dados) || {};
      const lote = Array.isArray(d.flash_sale_list) ? d.flash_sale_list : [];
      ofertas.push(...lote);
      total = Number(d.total_count) || ofertas.length;
      offset += 100;
      if (!lote.length || offset >= total || offset > 1000) break;
    }
    return ofertas;
  }

  async function lerJanela(contaId, agoraMs, dias) {
    const inicio = Math.floor(inicioDoDiaLocalMs(agoraMs, timeZone) / 1000);
    const fim = Math.floor(adicionarDiasLocaisMs(agoraMs, dias, timeZone) / 1000) - 1;
    const agora = Math.floor(agoraMs / 1000);
    const [ofertas, horarios, execucoes] = await Promise.all([
      lerOfertas(contaId, inicio, fim),
      flash().listarHorarios(contaId, { startTime: agora, endTime: fim }),
      repo().listarExecucoesPorDia({
        clienteContaId: contaId,
        de: diaLocal(agoraMs, timeZone),
        ate: diaLocal(adicionarDiasLocaisMs(agoraMs, dias, timeZone), timeZone),
      }),
    ]);
    return { ofertas, horarios: Array.isArray(horarios && horarios.dados) ? horarios.dados : [], execucoes };
  }

  // ---- configuração -------------------------------------------------------

  async function montarRecorrencia(row, conta) {
    if (Number(row.cliente_id) !== Number(conta.cliente_id)) {
      throw erroRecorrencia("CONTA_DIVERGENTE");
    }
    const agoraMs = now();
    const habilitadoAgora = habilitado();
    const hora = horaLocal();
    const ultima = await repo().obterUltimaExecucao(Number(row.cliente_conta_id));
    let proxima = null;
    let aguardandoTentativaHoje = false;
    if (row.ativa === true && habilitadoAgora) {
      if (horaAtingida(agoraMs, hora, timeZone)) {
        // O worker ainda está elegível hoje; o status só pode prometer a
        // próxima abertura depois de existir a tentativa do dia local.
        const tentativaHoje = await repo().obterExecucaoDoDiaExecucao(Number(row.id), diaLocal(agoraMs, timeZone));
        if (tentativaHoje) {
          const ms = proximoDisparoMs(agoraMs, hora, timeZone);
          proxima = ms == null ? null : new Date(ms).toISOString();
        } else {
          aguardandoTentativaHoje = true;
        }
      } else {
        const ms = proximoDisparoMs(agoraMs, hora, timeZone);
        proxima = ms == null ? null : new Date(ms).toISOString();
      }
    }
    return {
      id: Number(row.id),
      ativa: row.ativa === true,
      regra: { modo: row.regra_modo, valor: Number(row.regra_valor) },
      excecoes: row.excecoes_json && typeof row.excecoes_json === "object" ? row.excecoes_json : {},
      base: {
        flashSaleId: row.base_flash_sale_id == null ? null : String(row.base_flash_sale_id),
        timeslotId: row.base_timeslot_id == null ? null : String(row.base_timeslot_id),
        startTime: row.base_start_time == null ? null : Number(row.base_start_time),
        endTime: row.base_end_time == null ? null : Number(row.base_end_time),
        snapshotVersao: row.snapshot_versao == null ? null : Number(row.snapshot_versao),
        snapshotFingerprint: row.snapshot_fingerprint || null,
        snapshotCriadoEm: iso(row.snapshot_criado_em),
      },
      worker: {
        habilitado: habilitadoAgora,
        timezone: timeZone,
        horaLocal: hora,
        aguardandoTentativaHoje,
        proximaExecucaoEm: proxima,
      },
      ultimaExecucao: resumoExecucao(ultima),
      criadoEm: iso(row.criado_em),
      atualizadoEm: iso(row.atualizado_em),
    };
  }

  async function obterConfig(clienteContaId) {
    const id = idValido(clienteContaId);
    if (!id) throw invalido("clienteContaId inválido.");
    const conta = await validar()(id);
    await ensure()();
    const row = await repo().obterRecorrenciaPorConta(id);
    const shopId = row ? String(row.shop_id) : await repo().obterShopIdDaLoja(id);
    return {
      ok: true,
      clienteContaId: id,
      shopId,
      recorrencia: row ? await montarRecorrencia(row, conta) : null,
    };
  }

  async function salvarConfig(clienteContaId, body, opcoes = {}) {
    const id = idValido(clienteContaId);
    if (!id) throw invalido("clienteContaId inválido.");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw invalido("Corpo inválido.");
    const baseId = idValido(body.baseFlashSaleId);
    if (!baseId) throw invalido("baseFlashSaleId inválido.");
    const regra = validarRegra(body.regra);
    if (!regra.ok) throw invalido(regra.erro);
    if (body.ativa !== undefined && typeof body.ativa !== "boolean") throw invalido("ativa deve ser booleana.");
    if (body.excecoes === undefined || body.excecoes === null
      || typeof body.excecoes !== "object" || Array.isArray(body.excecoes)) {
      throw invalido("excecoes é obrigatório e deve ser um objeto (use {} para nenhuma exceção).");
    }
    const userId = idValido(opcoes.userId);

    const conta = await validar()(id);
    await ensure()();

    const oferta = await flash().obterOferta(id, baseId);
    const dadosOferta = (oferta && oferta.dados) || {};
    const statusOferta = Number(dadosOferta.status);
    if (statusOferta !== 1 && statusOferta !== 2) throw erroRecorrencia("BASE_INVALIDA");

    const itensResp = await lerItens(id, baseId);
    if (itensResp.item_info.length === 0) throw erroRecorrencia("BASE_INVALIDA");
    if (itensResp.total_count > MAX_ANUNCIOS || itensResp.item_info.length > MAX_ANUNCIOS) {
      throw erroRecorrencia("BASE_ACIMA_DE_20");
    }

    const criteriosResp = await flash().obterCriteriosItens(id);
    const base = normalizarBase(itensResp);
    const itemIds = new Set(base.anuncios.map((a) => Number(a.itemId)));
    const excecoes = validarExcecoes(body.excecoes, itemIds);
    if (!excecoes.ok) throw invalido(excecoes.erro);
    const descontos = descontosDosCriterios(criteriosResp && criteriosResp.dados);

    // A loja vem do GRANT (fonte de verdade), nunca de um id de conta externa
    // arbitrário. O grant já foi validado pelas leituras acima.
    const shopId = Number(await repo().obterShopIdDaLoja(id));
    if (!shopId) throw erroRecorrencia("GRANT_NAO_ENCONTRADO");

    let row;
    try {
      row = await repo().salvarConfig({
        clienteId: Number(conta.cliente_id),
        clienteContaId: id,
        shopId,
        baseFlashSaleId: baseId,
        baseTimeslotId: idValido(dadosOferta.timeslot_id),
        baseStartTime: segundosOuNull(dadosOferta.start_time),
        baseEndTime: segundosOuNull(dadosOferta.end_time),
        regra: { modo: body.regra.modo, valor: regra.valor },
        excecoes: excecoes.excecoes,
        // undefined = preservar o valor atual NA ESCRITA (sob FOR UPDATE),
        // nunca um valor lido antes das chamadas à Shopee.
        ativa: body.ativa,
        snapshot: { fingerprint: fingerprintDaBase(base), itens: base, criterios: descontos },
        userId,
      });
    } catch (err) {
      if (err && (err.code === "CONTA_DIVERGENTE" || err.code === "23505")) {
        throw erroRecorrencia("CONTA_DIVERGENTE");
      }
      throw err;
    }

    await repo().registrarEvento({
      recorrenciaId: Number(row.id),
      clienteContaId: id,
      tipo: "config_salva",
      detalhe: { base: baseId, snapshotVersao: row.snapshot_versao == null ? null : Number(row.snapshot_versao) },
      userId,
    });

    return {
      ok: true,
      clienteContaId: id,
      shopId: String(row.shop_id),
      recorrencia: await montarRecorrencia(row, conta),
    };
  }

  async function pausar(clienteContaId, body, opcoes = {}) {
    const id = idValido(clienteContaId);
    if (!id) throw invalido("clienteContaId inválido.");
    if (!body || typeof body.pausada !== "boolean") throw invalido("pausada deve ser booleana.");
    const conta = await validar()(id);
    await ensure()();
    const atual = await repo().obterRecorrenciaPorConta(id);
    if (!atual) throw erroRecorrencia("SEM_CONFIGURACAO");
    if (Number(atual.cliente_id) !== Number(conta.cliente_id)) throw erroRecorrencia("CONTA_DIVERGENTE");
    const userId = idValido(opcoes.userId);
    const row = await repo().atualizarAtiva({ clienteContaId: id, ativa: body.pausada !== true, userId });
    if (!row) throw erroRecorrencia("SEM_CONFIGURACAO");
    await repo().registrarEvento({
      recorrenciaId: Number(row.id),
      clienteContaId: id,
      tipo: body.pausada ? "recorrencia_pausada" : "recorrencia_retomada",
      detalhe: null,
      userId,
    });
    return {
      ok: true,
      clienteContaId: id,
      shopId: String(row.shop_id),
      recorrencia: await montarRecorrencia(row, conta),
    };
  }

  // ---- prévia (somente leitura) ------------------------------------------

  async function previa(clienteContaId, body = {}) {
    const id = idValido(clienteContaId);
    if (!id) throw invalido("clienteContaId inválido.");
    if (body == null || typeof body !== "object" || Array.isArray(body)) throw invalido("Corpo inválido.");
    const dias = inteiro(body.dias, 1, 14, 7);
    if (dias == null) throw invalido("dias deve ser inteiro entre 1 e 14.");
    const conta = await validar()(id);
    await ensure()();
    const salva = await repo().obterRecorrenciaPorConta(id);
    if (salva && Number(salva.cliente_id) !== Number(conta.cliente_id)) throw erroRecorrencia("CONTA_DIVERGENTE");

    const baseId = body.baseFlashSaleId !== undefined
      ? idValido(body.baseFlashSaleId)
      : (salva ? idValido(salva.base_flash_sale_id) : null);
    if (!baseId) throw invalido("Informe a oferta-base (não há configuração salva).");

    let regra;
    if (body.regra !== undefined) {
      const v = validarRegra(body.regra);
      if (!v.ok) throw invalido(v.erro);
      regra = { modo: body.regra.modo, valor: v.valor };
    } else if (salva) {
      regra = { modo: salva.regra_modo, valor: Number(salva.regra_valor) };
    } else {
      throw invalido("Informe a regra de estoque (não há configuração salva).");
    }

    const ativa = salva ? salva.ativa === true : false;
    const agoraMs = now();
    const [baseResp, criteriosResp, janela] = await Promise.all([
      lerItens(id, baseId),
      flash().obterCriteriosItens(id),
      lerJanela(id, agoraMs, dias),
    ]);
    const base = normalizarBase(baseResp);
    const itemIds = new Set(base.anuncios.map((a) => Number(a.itemId)));
    const avisos = [];

    let excecoesBrutas;
    if (body.excecoes !== undefined) {
      excecoesBrutas = body.excecoes;
    } else {
      excecoesBrutas = salva && salva.excecoes_json && typeof salva.excecoes_json === "object" ? salva.excecoes_json : {};
      const desconhecidas = Object.keys(excecoesBrutas).filter((k) => !itemIds.has(Number(k)));
      if (desconhecidas.length) {
        excecoesBrutas = { ...excecoesBrutas };
        for (const k of desconhecidas) delete excecoesBrutas[k];
        avisos.push(`Exceção(ões) de item(ns) fora da base ignorada(s): ${desconhecidas.join(", ")}.`);
      }
    }
    const excecoes = validarExcecoes(excecoesBrutas, itemIds);
    if (!excecoes.ok) throw invalido(excecoes.erro);

    const descontos = descontosDosCriterios(criteriosResp && criteriosResp.dados);
    const sim = simular(base, { regra, excecoes: excecoes.excecoes }, {
      descontoMinimo: descontos.minimo,
      descontoMaximo: descontos.maximo,
    });
    if (sim.bloqueio) avisos.push(`A oferta-base tem ${base.anuncios.length} anúncios: o limite é ${MAX_ANUNCIOS}.`);
    if (!sim.bloqueio && sim.variacoesOk === 0) avisos.push("Nenhuma variação passa na regra/estoque/desconto atuais.");
    if (descontos.minimo != null || descontos.maximo != null) {
      avisos.push("Critérios de desconto por categoria: a API não devolve category_id no item da oferta; foi usado o valor global mais restritivo e a Shopee revalida na criação.");
    }

    const plano = planejarDias({
      agoraMs,
      dias,
      timeZone,
      horarios: janela.horarios,
      ofertas: janela.ofertas,
      execucoes: janela.execucoes,
      ativa,
      temBase: true,
      temItens: !sim.bloqueio && sim.variacoesOk > 0,
    });

    return {
      ok: true,
      somenteLeitura: true,
      clienteContaId: id,
      shopId: salva ? String(salva.shop_id) : await repo().obterShopIdDaLoja(id),
      timezone: timeZone,
      base: {
        flashSaleId: String(baseId),
        fingerprint: fingerprintDaBase(base),
        anuncios: base.anuncios.length,
        variacoes: base.anuncios.reduce((s, a) => s + a.variacoes.length, 0),
      },
      desconto: { minimo: descontos.minimo, maximo: descontos.maximo },
      simulacao: sim,
      dias: plano.map((d) => ({
        data: d.data,
        indice: d.indice,
        status: d.status,
        timeslotId: d.timeslotId,
        janelaInicio: d.janelaInicio,
        janelaFim: d.janelaFim,
        ofertaExistente: d.ofertaExistente,
        motivoCodigo: d.motivoCodigo,
      })),
      avisos,
    };
  }

  // ---- histórico ----------------------------------------------------------

  async function historico(clienteContaId, opcoes = {}) {
    const id = idValido(clienteContaId);
    if (!id) throw invalido("clienteContaId inválido.");
    const offset = inteiro(opcoes.offset, 0, 10000, 0);
    const limit = inteiro(opcoes.limit, 1, LIMITE_HISTORICO, 50);
    if (offset == null) throw invalido("offset deve ser inteiro entre 0 e 10000.");
    if (limit == null) throw invalido(`limit deve ser inteiro entre 1 e ${LIMITE_HISTORICO}.`);
    await validar()(id);
    await ensure()();
    const r = await repo().listarHistorico({ clienteContaId: id, offset, limit });
    return {
      ok: true,
      clienteContaId: id,
      total: r.total,
      offset,
      limit,
      execucoes: r.linhas.map(resumoExecucao),
    };
  }

  // ---- execução -----------------------------------------------------------

  async function registrarPulada(cfg, agoraMs, codigo, detalhe = null, dia = null, timeslotId = null) {
    const diaExecucao = diaLocal(agoraMs, timeZone);
    const alvo = dia || diaLocal(adicionarDiasLocaisMs(agoraMs, 1, timeZone), timeZone);
    const janela = janelaDoDia(alvo, timeZone);
    const r = await repo().criarExecucao({
      recorrenciaId: Number(cfg.id),
      clienteId: Number(cfg.cliente_id),
      clienteContaId: Number(cfg.cliente_conta_id),
      shopId: String(cfg.shop_id),
      snapshotId: cfg.snapshot_id || null,
      dia: alvo,
      diaExecucao,
      status: "pulada",
      timeslotId,
      janelaInicio: janela ? janela.inicio : null,
      janelaFim: janela ? janela.fim : null,
      itens: null,
      erroCodigo: codigo,
      erroDetalhe: detalhe,
    });
    if (r.criado) {
      await repo().registrarEvento({
        recorrenciaId: Number(cfg.id),
        clienteContaId: Number(cfg.cliente_conta_id),
        tipo: "execucao_pulada",
        detalhe: { codigo, dia: alvo },
      });
    }
    return r;
  }

  async function executarUma(cfg, agoraMs) {
    const contaId = Number(cfg.cliente_conta_id);
    let conta;
    try {
      conta = await validar()(contaId);
    } catch (err) {
      const codigo = codigoDeConta(err);
      await registrarPulada(cfg, agoraMs, codigo, detalheSeguro(err));
      return { status: "pulada", motivo: codigo };
    }
    if (Number(conta.cliente_id) !== Number(cfg.cliente_id)) {
      await registrarPulada(cfg, agoraMs, "CONTA_DIVERGENTE", null);
      return { status: "pulada", motivo: "CONTA_DIVERGENTE" };
    }
    if (cfg.ativa !== true) return { status: "ignorada", motivo: "PAUSADA" };
    if (!cfg.snapshot_fingerprint) {
      await registrarPulada(cfg, agoraMs, "BASE_ALTERADA", null);
      return { status: "pulada", motivo: "BASE_ALTERADA" };
    }

    // Um claim por recorrência/dia de execução: os ticks seguintes do MESMO dia
    // não repetem leituras nem criação (o banco também barra no INSERT).
    const diaExecucao = diaLocal(agoraMs, timeZone);
    const jaTentado = await repo().obterExecucaoDoDiaExecucao(Number(cfg.id), diaExecucao);
    if (jaTentado) return { status: "ignorada", motivo: "JA_TENTADO_HOJE" };

    let janela;
    try {
      janela = await lerJanela(contaId, agoraMs, HORIZONTE_DIAS);
    } catch (err) {
      const codigo = codigoDeErroLeitura(err);
      await registrarPulada(cfg, agoraMs, codigo, detalheSeguro(err));
      return { status: "pulada", motivo: codigo };
    }
    const plano = planejarDias({
      agoraMs,
      dias: HORIZONTE_DIAS,
      timeZone,
      horarios: janela.horarios,
      ofertas: janela.ofertas,
      execucoes: janela.execucoes,
      ativa: true,
      temBase: true,
      temItens: true,
    });
    const alvo = plano.find((d) => d.status === "proxima");
    if (!alvo) {
      const motivo = plano.some((d) => d.status === "ocupado") ? "DIA_OCUPADO" : "SEM_JANELA_INTEGRAL";
      await registrarPulada(cfg, agoraMs, motivo, null);
      return { status: "pulada", motivo };
    }

    let baseResp;
    let criteriosResp;
    try {
      [baseResp, criteriosResp] = await Promise.all([
        lerItens(contaId, cfg.base_flash_sale_id),
        flash().obterCriteriosItens(contaId),
      ]);
    } catch (err) {
      const codigo = codigoDeErroLeitura(err);
      await registrarPulada(cfg, agoraMs, codigo, detalheSeguro(err), alvo.data, alvo.timeslotId);
      return { status: "pulada", motivo: codigo };
    }

    const base = normalizarBase(baseResp);
    if (base.anuncios.length === 0) {
      await registrarPulada(cfg, agoraMs, "BASE_INVALIDA", null, alvo.data, alvo.timeslotId);
      return { status: "pulada", motivo: "BASE_INVALIDA" };
    }
    if (base.anuncios.length > MAX_ANUNCIOS || fingerprintDaBase(base) !== cfg.snapshot_fingerprint) {
      const motivo = base.anuncios.length > MAX_ANUNCIOS ? "BASE_ACIMA_DE_20" : "BASE_ALTERADA";
      await registrarPulada(cfg, agoraMs, motivo, null, alvo.data, alvo.timeslotId);
      return { status: "pulada", motivo };
    }

    const descontos = descontosDosCriterios(criteriosResp && criteriosResp.dados);
    const sim = simular(base, {
      regra: { modo: cfg.regra_modo, valor: Number(cfg.regra_valor) },
      excecoes: cfg.excecoes_json && typeof cfg.excecoes_json === "object" ? cfg.excecoes_json : {},
    }, { descontoMinimo: descontos.minimo, descontoMaximo: descontos.maximo });
    const itens = itensParaExecucao(sim);
    if (!itens || !itens.length) {
      await registrarPulada(cfg, agoraMs, "SEM_ITENS_ELEGIVEIS", null, alvo.data, alvo.timeslotId);
      return { status: "pulada", motivo: "SEM_ITENS_ELEGIVEIS" };
    }
    // A API aceita no máximo 50 models por item; criar a oferta antes de
    // descobrir isso deixaria uma oferta vazia. Valida ANTES de qualquer POST.
    if (itens.some((i) => Array.isArray(i.models) && i.models.length > 50)) {
      await registrarPulada(cfg, agoraMs, "BASE_INVALIDA", null, alvo.data, alvo.timeslotId);
      return { status: "pulada", motivo: "BASE_INVALIDA" };
    }

    const contagem = contarItens(itens);
    const claim = await repo().criarExecucao({
      recorrenciaId: Number(cfg.id),
      clienteId: Number(cfg.cliente_id),
      clienteContaId: contaId,
      shopId: String(cfg.shop_id),
      snapshotId: cfg.snapshot_id || null,
      dia: alvo.data,
      diaExecucao: diaLocal(agoraMs, timeZone),
      status: "pendente",
      timeslotId: alvo.timeslotId,
      janelaInicio: alvo.janelaInicio,
      janelaFim: alvo.janelaFim,
      itens,
      itensAnuncios: contagem.anuncios,
      itensVariacoes: contagem.variacoes,
      itensUnidades: contagem.unidades,
      itensIgnorados: Math.max(sim.variacoesTotal - sim.variacoesOk, 0),
      ofertasAntes: janela.ofertas.map((o) => String(o.flash_sale_id)),
    });
    if (!claim.criado) return { status: "ignorada", motivo: "DIA_JA_TENTADO" };
    const execucaoId = Number(claim.execucao.id);

    const preso = await repo().atualizarExecucao(execucaoId, { status: "criando" }, { statusEsperado: "pendente" });
    if (!preso) return { status: "ignorada", motivo: "DIA_JA_TENTADO" };

    let criacao;
    try {
      criacao = await flash().criarOferta(contaId, { timeslotId: Number(alvo.timeslotId) });
    } catch (err) {
      if (ehAmbiguo(err)) {
        await repo().atualizarExecucao(execucaoId, {
          status: "incerta", erro_codigo: "CRIACAO_INCERTA", erro_detalhe_json: detalheSeguro(err),
        });
        return { status: "incerta", motivo: "CRIACAO_INCERTA" };
      }
      await repo().atualizarExecucao(execucaoId, {
        status: "pulada", erro_codigo: "CRIACAO_RECUSADA", erro_detalhe_json: detalheSeguro(err),
      });
      return { status: "pulada", motivo: "CRIACAO_RECUSADA" };
    }

    const flashSaleId = idValido(criacao && criacao.dados && criacao.dados.flash_sale_id);
    if (!flashSaleId) {
      await repo().atualizarExecucao(execucaoId, {
        status: "incerta", erro_codigo: "CRIACAO_INCERTA", erro_detalhe_json: null,
      });
      return { status: "incerta", motivo: "CRIACAO_INCERTA" };
    }
    await repo().atualizarExecucao(execucaoId, {
      status: "itens_pendentes",
      flash_sale_id: flashSaleId,
      shopee_request_id: (criacao && criacao.shopeeRequestId) || null,
    });

    try {
      const adicao = await flash().adicionarItens(contaId, flashSaleId, itens);
      const failed = Array.isArray(adicao && adicao.dados && adicao.dados.failed_items)
        ? adicao.dados.failed_items
        : [];
      const resultado = resultadoDosItens(failed, itens);
      const status = resultado.status;
      const codigo = failed.length ? "ITENS_RECUSADOS" : null;
      await repo().atualizarExecucao(execucaoId, {
        status,
        erro_codigo: codigo,
        shopee_request_id: (adicao && adicao.shopeeRequestId) || undefined,
        erro_detalhe_json: failed.length ? { causa: "ITENS_RECUSADOS", failedCount: failed.length } : null,
      });
      await repo().registrarEvento({
        recorrenciaId: Number(cfg.id),
        clienteContaId: contaId,
        tipo: "execucao_" + status,
        detalhe: { dia: alvo.data, flashSaleId, anuncios: contagem.anuncios, variacoes: contagem.variacoes },
      });
      return { status, flashSaleId };
    } catch (err) {
      if (ehAmbiguo(err)) {
        await repo().atualizarExecucao(execucaoId, {
          status: "itens_pendentes",
          erro_codigo: "ITENS_INCERTOS",
          erro_detalhe_json: detalheSeguro(err),
          tentativas_itens: 1,
        });
        return { status: "itens_pendentes", flashSaleId };
      }
      await repo().atualizarExecucao(execucaoId, {
        status: "sem_itens", erro_codigo: "ITENS_RECUSADOS", erro_detalhe_json: detalheSeguro(err),
      });
      return { status: "sem_itens", flashSaleId };
    }
  }

  async function executarRecorrencias({ agoraMs = now(), limite = 20, reconciliar = true } = {}) {
    if (!habilitado()) return { executado: false, motivo: "WORKER_DESLIGADO" };
    await ensure()();
    const reconciliacao = reconciliar ? await reconciliarPendentes({ agoraMs }) : null;
    const configs = await repo().listarAtivas(limite);
    const resumo = { configs: configs.length, criadas: 0, puladas: 0, falhas: 0, ignoradas: 0, erros: 0 };
    const resultados = [];
    for (const cfg of configs) {
      try {
        const r = await executarUma(cfg, agoraMs);
        resultados.push({ conta: Number(cfg.cliente_conta_id), ...r });
        if (r.status === "criada" || r.status === "parcial" || r.status === "sem_itens") resumo.criadas += 1;
        else if (r.status === "pulada") resumo.puladas += 1;
        else if (r.status === "ignorada") resumo.ignoradas += 1;
        else resumo.falhas += 1;
      } catch (err) {
        resumo.erros += 1;
        resultados.push({ conta: Number(cfg.cliente_conta_id), status: "erro", motivo: (err && err.code) || "ERRO_INTERNO" });
        logger.error(`[Shopee Recorrencia] conta=${Number(cfg.cliente_conta_id)} erro=${(err && err.code) || "ERRO_INTERNO"}`);
      }
    }
    return { executado: true, reconciliacao, resumo, resultados };
  }

  // ---- reconciliação ------------------------------------------------------

  async function reconciliarCriacao(row, contaId, agoraMs, resumo) {
    let ofertas = [];
    try {
      const inicio = row.janela_inicio ? segundos(row.janela_inicio) : (janelaDoDia(row.dia, timeZone) || {}).inicio;
      const fim = row.janela_fim ? segundos(row.janela_fim) : (janelaDoDia(row.dia, timeZone) || {}).fim;
      if (inicio == null || fim == null) return;
      ofertas = await lerOfertas(contaId, inicio, fim);
    } catch (err) {
      logger.error(`[Shopee Recorrencia] reconciliação de criação falhou (execucao=${row.id}, erro=${(err && err.code) || "LEITURA"})`);
      return;
    }
    const antes = new Set(Array.isArray(row.ofertas_antes_json) ? row.ofertas_antes_json.map(String) : []);
    const inicioEsperado = row.janela_inicio ? segundos(row.janela_inicio) : null;
    const achada = ofertas.find((o) => {
      const id = String(o.flash_sale_id);
      return Number(o.status) !== 0
        && !antes.has(id)
        && (inicioEsperado == null || Number(o.start_time) === Number(inicioEsperado));
    });
    if (achada) {
      await repo().atualizarExecucao(Number(row.id), {
        status: "reconciliada",
        flash_sale_id: Number(achada.flash_sale_id),
        erro_codigo: null,
        erro_detalhe_json: null,
      });
      resumo.reconciliadas += 1;
      resumo.resultados.push({ id: Number(row.id), status: "reconciliada", flashSaleId: String(achada.flash_sale_id) });
      return;
    }
    await repo().atualizarExecucao(Number(row.id), {
      status: "falhou", erro_codigo: "CRIACAO_NAO_CONFIRMADA",
    });
    resumo.falhas += 1;
    resumo.resultados.push({ id: Number(row.id), status: "falhou", motivo: "CRIACAO_NAO_CONFIRMADA" });
  }

  async function reconciliarItens(row, contaId, agoraMs, resumo) {
    const execId = Number(row.id);
    const esperadas = chavesEsperadas(row.itens_json);
    if (!esperadas.length || row.flash_sale_id == null) {
      await repo().atualizarExecucao(execId, { status: "falhou", erro_codigo: "ITENS_INCERTOS" });
      resumo.falhas += 1;
      return;
    }
    let resp;
    try {
      resp = await lerItens(contaId, String(row.flash_sale_id));
    } catch (err) {
      logger.error(`[Shopee Recorrencia] reconciliação de itens falhou (execucao=${execId}, erro=${(err && err.code) || "LEITURA"})`);
      return;
    }
    const reais = chavesReais(resp);
    if (esperadas.every((k) => reais.has(k))) {
      await repo().atualizarExecucao(execId, { status: "criada", erro_codigo: null, erro_detalhe_json: null });
      resumo.reconciliadas += 1;
      resumo.resultados.push({ id: execId, status: "criada" });
      return;
    }
    if (reais.size > 0) {
      await repo().atualizarExecucao(execId, { status: "parcial", erro_codigo: "ITENS_RECUSADOS" });
      resumo.parciais += 1;
      resumo.resultados.push({ id: execId, status: "parcial" });
      return;
    }

    const tentativas = Number(row.tentativas_itens) || 0;
    if (tentativas >= MAX_TENTATIVAS_ITENS) {
      await repo().atualizarExecucao(execId, { status: "sem_itens", erro_codigo: "ITENS_RECUSADOS" });
      resumo.semItens += 1;
      resumo.resultados.push({ id: execId, status: "sem_itens" });
      return;
    }
    // Reconciliado como "nada foi adicionado": retry UMA vez é seguro.
    try {
      const adicao = await flash().adicionarItens(contaId, Number(row.flash_sale_id), row.itens_json);
      const failed = Array.isArray(adicao && adicao.dados && adicao.dados.failed_items)
        ? adicao.dados.failed_items
        : [];
      const resultado = resultadoDosItens(failed, row.itens_json);
      const status = resultado.status;
      const codigo = failed.length ? "ITENS_RECUSADOS" : null;
      await repo().atualizarExecucao(execId, {
        status,
        tentativas_itens: tentativas + 1,
        erro_codigo: codigo,
        erro_detalhe_json: failed.length ? { causa: "ITENS_RECUSADOS", failedCount: failed.length } : null,
      });
      resumo.reconciliadas += status === "criada" ? 1 : 0;
      if (status === "parcial") resumo.parciais += 1;
      if (status === "sem_itens") resumo.semItens += 1;
      resumo.resultados.push({ id: execId, status });
    } catch (err) {
      if (ehAmbiguo(err)) {
        await repo().atualizarExecucao(execId, {
          status: "itens_pendentes",
          tentativas_itens: tentativas + 1,
          erro_codigo: "ITENS_INCERTOS",
          erro_detalhe_json: detalheSeguro(err),
        });
      } else {
        await repo().atualizarExecucao(execId, {
          status: "sem_itens", tentativas_itens: tentativas + 1, erro_codigo: "ITENS_RECUSADOS",
          erro_detalhe_json: detalheSeguro(err),
        });
        resumo.semItens += 1;
      }
    }
  }

  async function reconciliarPendentes({ agoraMs = now(), limite = 20 } = {}) {
    await ensure()();
    const rows = await repo().listarPendentesReconciliacao({ limite, maisAntigoQueMs: LEASE_RECONCILIACAO_MS });
    const resumo = { tentadas: 0, reconciliadas: 0, falhas: 0, parciais: 0, semItens: 0, resultados: [] };
    for (const row of rows) {
      if (row.status === "criando") {
        const atualizado = row.atualizado_em ? new Date(row.atualizado_em).getTime() : 0;
        if (agoraMs - atualizado < LEASE_RECONCILIACAO_MS) continue;
      }
      let conta;
      try {
        conta = await validar()(Number(row.cliente_conta_id));
      } catch (_) {
        continue;
      }
      if (Number(conta.cliente_id) !== Number(row.cliente_id)) continue;
      // Só UMA instância reconcilia a mesma execução por vez.
      const reclamada = await repo().reclamarReconciliacao(Number(row.id), { leaseMs: 120000 });
      if (!reclamada) continue;
      resumo.tentadas += 1;
      if (reclamada.status === "incerta" || reclamada.status === "criando") {
        await reconciliarCriacao(reclamada, Number(reclamada.cliente_conta_id), agoraMs, resumo);
      } else if (reclamada.status === "itens_pendentes") {
        await reconciliarItens(reclamada, Number(reclamada.cliente_conta_id), agoraMs, resumo);
      }
    }
    return resumo;
  }

  return {
    obterConfig,
    salvarConfig,
    pausar,
    previa,
    historico,
    executarRecorrencias,
    reconciliarPendentes,
    _internos: {
      lerItens,
      lerOfertas,
      lerJanela,
      workerHabilitado: habilitado,
      horaLocal,
      db: obterDb,
    },
  };
}

module.exports = {
  createShopeeFlashSaleRecorrenciaService,
  ShopeeFlashSaleRecorrenciaError,
  ERROS_RECORRENCIA,
  HORIZONTE_DIAS,
  HORA_PADRAO,
  STATUS_LABELS,
  STATUS_COM_OFERTA,
  workerHabilitadoDoEnv,
  horaDoEnv,
};
