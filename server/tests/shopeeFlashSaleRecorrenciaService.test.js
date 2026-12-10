// Recorrência Shopee — service com repositório em memória e client Shopee
// FALSO. Nenhuma rede, nenhum banco, nenhum segredo. Cobre: snapshot
// versionado, tenant/conta, pausa, prévia somente leitura, dia ocupado,
// estoque (%, fixo, múltiplas variações), desconto, 20 anúncios, execução com
// guarda de unicidade, falha ambígua sem retry cego e reconciliação.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createShopeeFlashSaleRecorrenciaService,
  ShopeeFlashSaleRecorrenciaError,
} = require("../services/shopee/shopeeFlashSaleRecorrenciaService");
const {
  createShopeeFlashSaleRecorrenciaWorker,
} = require("../services/shopee/shopeeFlashSaleRecorrenciaWorker");
const {
  fingerprintDaBase,
  normalizarBase,
  diaLocal,
  adicionarDiasLocaisMs,
  janelaDoDia,
} = require("../services/shopee/shopeeFlashSaleRecorrenciaDominio");

const TZ = "America/Sao_Paulo";
const CONTA_ID = 48;
const OUTRA_CONTA_ID = 49;
const CLIENTE_ID = 7;
const SHOP_ID = 555;
const AGORA = Date.parse("2026-12-08T11:00:00Z"); // 08:00 em America/Sao_Paulo
const AMANHA = "2026-12-09";
const DEPOIS_DE_AMANHA = "2026-12-10";
const AGORA_TARDE = Date.parse("2026-12-10T16:44:00Z"); // 13:44 em America/Sao_Paulo
const HOJE_10 = "2026-12-10";
const AMANHA_11 = "2026-12-11";
const DEPOIS_12 = "2026-12-12";
const ABERTURA_HOJE_ISO = "2026-12-10T12:00:00.000Z"; // 09:00 em America/Sao_Paulo
const ABERTURA_AMANHA_ISO = "2026-12-11T12:00:00.000Z"; // 09:00 de 11/12 em America/Sao_Paulo

function seg(iso) {
  return Math.floor(new Date(iso).getTime() / 1000);
}

function slotCheio(dia) {
  const j = janelaDoDia(dia, TZ);
  return { timeslot_id: Number(String(dia).replace(/-/g, "")), start_time: j.inicio, end_time: j.fim };
}

function erroFlash(code, detalhe = null) {
  const e = new Error("erro falso");
  e.name = "ShopeeFlashSaleError";
  e.code = code;
  e.status = code === "SHOPEE_RECUSOU" ? 422 : 502;
  e.detalhe = detalhe;
  return e;
}

function baseShopee(over = {}) {
  return {
    item_info: [
      { item_id: 101, item_name: "Anúncio A", status: 1, purchase_limit: 0 },
      { item_id: 202, item_name: "Anúncio B", status: 1, purchase_limit: 2, item_status: 1, original_price: 100, input_promotion_price: 50, stock: 8 },
    ],
    models: [
      { item_id: 101, model_id: 1001, model_name: "Azul", status: 1, original_price: 100, input_promotion_price: 50, stock: 9, campaign_stock: 20, purchase_limit: 0 },
      { item_id: 101, model_id: 1002, model_name: "Verde", status: 1, original_price: 80, input_promotion_price: 40, stock: 5, campaign_stock: 5, purchase_limit: 0 },
    ],
    total_count: 2,
    ...over,
  };
}

function snapshotDoBase(over = {}) {
  return fingerprintDaBase(normalizarBase(baseShopee(over)));
}

function criarShopeeFalso(over = {}) {
  const chamadas = [];
  const respostas = {
    obterOferta: over.obterOferta || (async () => ({
      dados: { flash_sale_id: 802063533822541, status: 1, timeslot_id: 555, start_time: seg("2026-12-01T03:00:00Z"), end_time: seg("2026-12-02T02:59:59Z") },
    })),
    listarItensOferta: over.listarItensOferta || (async () => ({ dados: baseShopee() })),
    obterCriteriosItens: over.obterCriteriosItens || (async () => ({
      dados: { criteria: [{ criteria_id: 1, min_discount: 10, max_discount: 90 }] },
    })),
    listarOfertas: over.listarOfertas || (async () => ({ dados: { total_count: 0, flash_sale_list: [] } })),
    listarHorarios: over.listarHorarios || (async () => ({ dados: [] })),
    criarOferta: over.criarOferta || (async () => ({ dados: { flash_sale_id: 802078102721101, status: 1, timeslot_id: 1 }, shopeeRequestId: "rq-criar" })),
    adicionarItens: over.adicionarItens || (async () => ({ dados: { failed_items: [] }, shopeeRequestId: "rq-itens" })),
    atualizarStatusOferta: async () => { throw new Error("NÃO DEVE CHAMAR atualizarStatusOferta"); },
    atualizarItens: async () => { throw new Error("NÃO DEVE CHAMAR atualizarItens"); },
    excluirOferta: async () => { throw new Error("NÃO DEVE CHAMAR excluirOferta"); },
    excluirItens: async () => { throw new Error("NÃO DEVE CHAMAR excluirItens"); },
  };
  const service = {};
  for (const metodo of Object.keys(respostas)) {
    service[metodo] = async (...args) => {
      chamadas.push({ metodo, args });
      return respostas[metodo](...args);
    };
  }
  return { service, chamadas, respostas };
}

// Repositório em memória com a MESMA interface do real.
function criarRepositorio(estado = {}) {
  const chamadas = [];
  const r = {
    configs: estado.configs || [],
    snapshots: estado.snapshots || [],
    execucoes: estado.execucoes || [],
    eventos: estado.eventos || [],
    proximoId: estado.proximoId || 1,
    agora: estado.agora == null ? AGORA : estado.agora,
  };
  function copia(row) { return row ? { ...row } : null; }
  function agoraIso() { return new Date(r.agora).toISOString(); }
  const STATUS_CLAIM = ["pendente", "criando", "criada", "parcial", "sem_itens", "itens_pendentes", "incerta", "reconciliada"];
  const STATUS_VOO = ["pendente", "criando", "incerta", "itens_pendentes"];
  function inserirExecucao(dados) {
    const statusNovo = dados.status || "pendente";
    const existeDia = dados.dia && STATUS_CLAIM.includes(statusNovo)
      && r.execucoes.find((e) => e.shop_id === String(dados.shopId) && e.dia === dados.dia && STATUS_CLAIM.includes(e.status));
    if (existeDia) return { criado: false, motivo: "DIA_JA_TENTADO" };
    const row = {
      id: r.proximoId++,
      recorrencia_id: dados.recorrenciaId,
      cliente_id: dados.clienteId,
      cliente_conta_id: dados.clienteContaId,
      shop_id: String(dados.shopId),
      snapshot_id: dados.snapshotId,
      dia: dados.dia || null,
      dia_execucao: dados.diaExecucao,
      status: dados.status || "pendente",
      timeslot_id: dados.timeslotId != null ? String(dados.timeslotId) : null,
      janela_inicio: dados.janelaInicio || null,
      janela_fim: dados.janelaFim || null,
      flash_sale_id: null,
      shopee_request_id: null,
      itens_json: dados.itens || null,
      itens_anuncios: dados.itensAnuncios || 0,
      itens_variacoes: dados.itensVariacoes || 0,
      itens_unidades: dados.itensUnidades || 0,
      itens_ignorados: dados.itensIgnorados || 0,
      ofertas_antes: dados.ofertasAntes || [],
      erro_codigo: dados.erroCodigo || null,
      erro_detalhe_json: dados.erroDetalhe || null,
      tentativas: 1,
      tentativas_itens: 0,
      criado_em: agoraIso(),
      atualizado_em: agoraIso(),
      finalizado_em: null,
    };
    r.execucoes.push(row);
    return { criado: true, execucao: copia(row) };
  }
  return {
    chamadas,
    estado: r,
    async obterShopIdDaLoja(clienteContaId) {
      chamadas.push({ metodo: "obterShopIdDaLoja", args: [clienteContaId] });
      return String(SHOP_ID);
    },
    async obterRecorrenciaPorConta(clienteContaId) {
      chamadas.push({ metodo: "obterRecorrenciaPorConta", args: [clienteContaId] });
      return copia(r.configs.find((c) => Number(c.cliente_conta_id) === Number(clienteContaId)) || null);
    },
    async salvarConfig(dados) {
      chamadas.push({ metodo: "salvarConfig", args: [dados] });
      const existente = r.configs.find((c) => Number(c.cliente_conta_id) === Number(dados.clienteContaId)) || null;
      let snapshot = r.snapshots.find((s) => s.recorrencia_id === (existente && existente.id) && s.fingerprint === dados.snapshot.fingerprint);
      if (!snapshot) {
        const versao = (r.snapshots.filter((s) => existente && s.recorrencia_id === existente.id).reduce((m, s) => Math.max(m, s.versao), 0)) + 1;
        snapshot = {
          id: r.proximoId++, recorrencia_id: existente ? existente.id : r.proximoId,
          versao, fingerprint: dados.snapshot.fingerprint,
          itens_json: dados.snapshot.itens, criterios_json: dados.snapshot.criterios,
          criado_em: new Date(AGORA).toISOString(),
        };
        r.snapshots.push(snapshot);
      }
      const ativaFinal = dados.ativa === undefined
        ? (existente ? existente.ativa === true : false)
        : dados.ativa === true;
      const ativacaoTransicionada = ativaFinal === true && !(existente && existente.ativa === true);
      const row = {
        id: existente ? existente.id : r.proximoId++,
        cliente_id: dados.clienteId,
        cliente_conta_id: dados.clienteContaId,
        shop_id: String(dados.shopId),
        base_flash_sale_id: String(dados.baseFlashSaleId),
        base_timeslot_id: dados.baseTimeslotId,
        base_start_time: dados.baseStartTime,
        base_end_time: dados.baseEndTime,
        regra_modo: dados.regra.modo,
        regra_valor: dados.regra.valor,
        excecoes_json: dados.excecoes,
        snapshot_id: snapshot.id,
        ativa: ativaFinal,
        criado_por: dados.userId || null,
        atualizado_por: dados.userId || null,
        criado_em: existente ? existente.criado_em : new Date(AGORA).toISOString(),
        atualizado_em: new Date(AGORA).toISOString(),
        snapshot_versao: snapshot.versao,
        snapshot_fingerprint: snapshot.fingerprint,
        snapshot_criado_em: snapshot.criado_em,
        ativacao_transicionada: ativacaoTransicionada,
      };
      r.configs = r.configs.filter((c) => Number(c.cliente_conta_id) !== Number(dados.clienteContaId));
      r.configs.push(row);
      return copia(row);
    },
    async atualizarAtiva({ clienteContaId, ativa, userId }) {
      chamadas.push({ metodo: "atualizarAtiva", args: [{ clienteContaId, ativa, userId }] });
      const row = r.configs.find((c) => Number(c.cliente_conta_id) === Number(clienteContaId));
      if (!row) return null;
      const ativacaoTransicionada = ativa === true && row.ativa !== true;
      row.ativa = ativa;
      row.atualizado_por = userId || null;
      row.atualizado_em = agoraIso();
      return { ...copia(row), ativacao_transicionada: ativacaoTransicionada };
    },
    async listarAtivas(limite = 20, { aposId = 0 } = {}) {
      chamadas.push({ metodo: "listarAtivas", args: [limite, { aposId }] });
      return r.configs
        .filter((c) => c.ativa === true && Number(c.id) > Number(aposId))
        .sort((a, b) => Number(a.id) - Number(b.id))
        .slice(0, limite)
        .map(copia);
    },
    async obterExecucaoCobertura({ recorrenciaId, dia }) {
      chamadas.push({ metodo: "obterExecucaoCobertura", args: [{ recorrenciaId, dia }] });
      return copia(r.execucoes
        .filter((e) => Number(e.recorrencia_id) === Number(recorrenciaId) && e.dia === dia && STATUS_CLAIM.includes(e.status))
        .slice(-1)[0] || null);
    },
    async registrarEvento(evento) {
      chamadas.push({ metodo: "registrarEvento", args: [evento] });
      r.eventos.push({ ...evento, id: r.proximoId++ });
      return true;
    },
    async criarExecucao(dados) {
      chamadas.push({ metodo: "criarExecucao", args: [dados] });
      return inserirExecucao(dados);
    },
    async criarExecucaoClaim(dados) {
      chamadas.push({ metodo: "criarExecucaoClaim", args: [dados] });
      const cfg = r.configs.find((c) => Number(c.cliente_conta_id) === Number(dados.clienteContaId));
      if (!cfg) return { criado: false, motivo: "SEM_CONFIGURACAO" };
      if (Number(cfg.id) !== Number(dados.recorrenciaId)
        || Number(cfg.cliente_id) !== Number(dados.clienteId)
        || String(cfg.shop_id) !== String(dados.shopId)) return { criado: false, motivo: "CONFIG_ALTERADA" };
      if (cfg.ativa !== true) return { criado: false, motivo: "PAUSADA" };
      if (dados.snapshotId != null && Number(cfg.snapshot_id) !== Number(dados.snapshotId)) {
        return { criado: false, motivo: "CONFIG_ALTERADA" };
      }
      const emVoo = r.execucoes.find((e) => e.shop_id === String(dados.shopId)
        && STATUS_VOO.includes(e.status)
        && (e.dia == null || e.dia >= dados.hoje));
      if (emVoo) return { criado: false, motivo: "EM_VOO" };
      const coberto = r.execucoes.find((e) => e.shop_id === String(dados.shopId)
        && e.dia && e.dia > dados.hoje && e.dia <= dados.dia && STATUS_CLAIM.includes(e.status));
      if (coberto) return { criado: false, motivo: "HISTORICO_NAO_CONFIRMADO" };
      const criado = inserirExecucao(dados);
      if (criado.criado && r.pausarDepoisDoClaim) {
        const cfgPausada = r.configs.find((c) => Number(c.cliente_conta_id) === Number(dados.clienteContaId));
        if (cfgPausada) cfgPausada.ativa = false;
      }
      return criado;
    },
    async promoverExecucaoParaCriando(id, dados = {}) {
      chamadas.push({ metodo: "promoverExecucaoParaCriando", args: [id, dados] });
      const cfg = r.configs.find((c) => Number(c.cliente_conta_id) === Number(dados.clienteContaId));
      const row = r.execucoes.find((e) => e.id === id);
      let motivo = null;
      if (!cfg) motivo = "SEM_CONFIGURACAO";
      else if (Number(cfg.id) !== Number(dados.recorrenciaId)
        || Number(cfg.cliente_id) !== Number(dados.clienteId)
        || String(cfg.shop_id) !== String(dados.shopId)) motivo = "CONFIG_ALTERADA";
      else if (cfg.ativa !== true) motivo = "PAUSADA";
      else if (dados.snapshotId != null && Number(cfg.snapshot_id) !== Number(dados.snapshotId)) motivo = "CONFIG_ALTERADA";
      if (motivo) {
        if (row && row.status === "pendente") {
          row.status = "falhou";
          row.erro_codigo = motivo === "PAUSADA" ? "PAUSADO_ANTES_DO_POST" : "CONFIG_ALTERADA_ANTES_DO_POST";
          row.finalizado_em = agoraIso();
        }
        return { promovida: false, motivo, finalizada: copia(row) };
      }
      if (!row || row.status !== "pendente") return { promovida: false, motivo: "DIA_JA_TENTADO" };
      row.status = "criando";
      row.atualizado_em = agoraIso();
      return { promovida: true, motivo: null, execucao: copia(row) };
    },
    async atualizarExecucao(id, campos, opts = {}) {
      chamadas.push({ metodo: "atualizarExecucao", args: [id, campos, opts] });
      const row = r.execucoes.find((e) => e.id === id);
      if (!row) return null;
      if (opts.statusEsperado && row.status !== opts.statusEsperado) return null;
      Object.assign(row, campos);
      row.atualizado_em = agoraIso();
      if (["criada", "parcial", "sem_itens", "reconciliada", "falhou", "pulada"].includes(row.status)) {
        row.finalizado_em = agoraIso();
      }
      return copia(row);
    },
    async marcarExcluida({ execucaoId, statusAtual, flashSaleId, clienteContaId, detalhe }) {
      chamadas.push({ metodo: "marcarExcluida", args: [{ execucaoId, statusAtual, flashSaleId, clienteContaId, detalhe }] });
      const row = r.execucoes.find((e) => e.id === execucaoId
        && e.status === statusAtual
        && String(e.flash_sale_id) === String(flashSaleId)
        && Number(e.cliente_conta_id) === Number(clienteContaId));
      if (!row) return false;
      row.status = "excluida";
      row.erro_codigo = "OFERTA_EXCLUIDA";
      row.erro_detalhe_json = detalhe;
      row.atualizado_em = agoraIso();
      return true;
    },
    async obterExecucao(id) {
      chamadas.push({ metodo: "obterExecucao", args: [id] });
      return copia(r.execucoes.find((e) => e.id === id) || null);
    },
    async obterExecucaoDoDiaExecucao(recorrenciaId, diaExecucao) {
      chamadas.push({ metodo: "obterExecucaoDoDiaExecucao", args: [recorrenciaId, diaExecucao] });
      return copia(r.execucoes.find((e) => e.recorrencia_id === recorrenciaId && e.dia_execucao === diaExecucao) || null);
    },
    async reclamarReconciliacao(id) {
      chamadas.push({ metodo: "reclamarReconciliacao", args: [id] });
      const row = r.execucoes.find((e) => e.id === id);
      if (!row || !["pendente", "incerta", "itens_pendentes", "criando"].includes(row.status)) return null;
      row.reconciliando_desde = agoraIso();
      return copia(row);
    },
    async listarExecucoesPorDia({ clienteContaId, de, ate }) {
      chamadas.push({ metodo: "listarExecucoesPorDia", args: [{ clienteContaId, de, ate }] });
      return r.execucoes
        .filter((e) => Number(e.cliente_conta_id) === Number(clienteContaId))
        .filter((e) => e.dia && e.dia >= de && e.dia <= ate)
        .map(copia);
    },
    async obterUltimaExecucao(clienteContaId) {
      chamadas.push({ metodo: "obterUltimaExecucao", args: [clienteContaId] });
      return copia(r.execucoes.filter((e) => Number(e.cliente_conta_id) === Number(clienteContaId)).slice(-1)[0] || null);
    },
    async listarHistorico({ clienteContaId, offset, limit }) {
      chamadas.push({ metodo: "listarHistorico", args: [{ clienteContaId, offset, limit }] });
      const todas = r.execucoes.filter((e) => Number(e.cliente_conta_id) === Number(clienteContaId));
      return { total: todas.length, linhas: todas.slice(offset, offset + limit).map(copia) };
    },
    async listarPendentesReconciliacao({ limite, hoje }) {
      chamadas.push({ metodo: "listarPendentesReconciliacao", args: [{ limite, hoje }] });
      return r.execucoes
        .filter((e) => ["pendente", "incerta", "itens_pendentes", "criando"].includes(e.status))
        .filter((e) => !hoje || e.dia == null || e.dia >= hoje)
        .slice(0, limite)
        .map(copia);
    },
  };
}

function contaValida(clienteContaId) {
  return {
    id: Number(clienteContaId),
    cliente_id: Number(clienteContaId) === OUTRA_CONTA_ID ? 99 : CLIENTE_ID,
    marketplace: "shopee",
    ativo: true,
    cliente_ativo: true,
    external_account_id: String(SHOP_ID),
  };
}

function criarServico(over = {}) {
  const repo = over.repo || criarRepositorio();
  const shopee = over.shopee || criarShopeeFalso();
  const validacoes = [];
  const validarConta = over.validarConta || (async (id) => {
    validacoes.push(id);
    return contaValida(id);
  });
  const service = createShopeeFlashSaleRecorrenciaService({
    repository: repo,
    flashSaleService: shopee.service,
    validarConta,
    ensureSchema: over.ensureSchema || (async () => {}),
    now: typeof over.now === "function" ? over.now : () => (over.agora == null ? AGORA : over.agora),
    timeZone: TZ,
    env: over.env || {},
    workerHabilitado: over.workerHabilitado || (() => true),
    logger: over.logger || { log() {}, error() {}, warn() {} },
  });
  return { service, repo, shopee, validacoes };
}

function configPadrao(over = {}) {
  return {
    id: 1,
    cliente_id: CLIENTE_ID,
    cliente_conta_id: CONTA_ID,
    shop_id: String(SHOP_ID),
    base_flash_sale_id: "802063533822541",
    base_timeslot_id: "555",
    base_start_time: seg("2026-12-01T03:00:00Z"),
    base_end_time: seg("2026-12-02T02:59:59Z"),
    regra_modo: "pct",
    regra_valor: 50,
    excecoes_json: {},
    snapshot_id: 1,
    ativa: true,
    snapshot_versao: 1,
    snapshot_fingerprint: snapshotDoBase(),
    snapshot_criado_em: new Date(AGORA).toISOString(),
    criado_em: new Date(AGORA).toISOString(),
    atualizado_em: new Date(AGORA).toISOString(),
    ...over,
  };
}

const JANELA_AMANHA = janelaDoDia(AMANHA, TZ);

function simularCenarioFeliz(over = {}) {
  const repo = criarRepositorio({
    configs: [configPadrao(over.config)],
    ...over.repo,
  });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA), slotCheio(DEPOIS_DE_AMANHA)] }),
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
    ...over.shopee,
  });
  const criado = criarServico({ repo, shopee, ...over.opcoes });
  return { repo, shopee, ...criado };
}

function execucoesDo(repo) {
  return repo.estado.execucoes;
}

test("obterConfig sem configuração valida a conta e não chama a Shopee", async () => {
  const repo = criarRepositorio();
  const shopee = criarShopeeFalso();
  const { service, validacoes } = criarServico({ repo, shopee });
  const r = await service.obterConfig(CONTA_ID);
  assert.equal(r.ok, true);
  assert.equal(r.clienteContaId, CONTA_ID);
  assert.equal(r.recorrencia, null);
  assert.deepEqual(validacoes, [CONTA_ID]);
  assert.equal(shopee.chamadas.length, 0);
});

test("obterConfig devolve config, worker desligado por padrão e última execução resumida", async () => {
  const repo = criarRepositorio({
    configs: [configPadrao()],
    execucoes: [{ id: 9, cliente_conta_id: CONTA_ID, dia: AMANHA, status: "criada", flash_sale_id: "777", criado_em: new Date(AGORA).toISOString() }],
  });
  const { service } = criarServico({ repo, workerHabilitado: () => false });
  const r = await service.obterConfig(CONTA_ID);
  assert.equal(r.recorrencia.ativa, true);
  assert.equal(r.recorrencia.worker.habilitado, false);
  assert.equal(r.recorrencia.worker.timezone, TZ);
  assert.equal(r.recorrencia.base.snapshotVersao, 1);
  assert.equal(r.recorrencia.ultimaExecucao.status, "criada");
  assert.equal(r.recorrencia.ultimaExecucao.flashSaleId, "777");
});

test("status após a hora, ligado e sem tentativa hoje: aguarda tentativa e não promete horário de tick", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()] });
  const { service } = criarServico({ repo, agora: AGORA_TARDE });
  const r = await service.obterConfig(CONTA_ID);
  assert.equal(r.recorrencia.worker.habilitado, true);
  assert.equal(r.recorrencia.worker.aguardandoTentativaHoje, true);
  assert.equal(r.recorrencia.worker.proximaExecucaoEm, null);
  const consulta = repo.chamadas.find((c) => c.metodo === "obterExecucaoDoDiaExecucao");
  assert.ok(consulta, "deve consultar a tentativa pela chave do worker");
  assert.deepEqual(consulta.args, [1, HOJE_10], "a chave é a recorrência + dia local");
});

test("status após a hora com tentativa do dia: informa a próxima abertura, não um tick", async () => {
  const repo = criarRepositorio({
    configs: [configPadrao()],
    execucoes: [{
      id: 9,
      recorrencia_id: 1,
      cliente_conta_id: CONTA_ID,
      dia: AMANHA_11,
      dia_execucao: HOJE_10,
      status: "criada",
      flash_sale_id: "777",
      criado_em: new Date(AGORA_TARDE).toISOString(),
    }],
  });
  const { service } = criarServico({ repo, agora: AGORA_TARDE });
  const r = await service.obterConfig(CONTA_ID);
  assert.equal(r.recorrencia.worker.aguardandoTentativaHoje, false);
  assert.equal(r.recorrencia.worker.proximaExecucaoEm, ABERTURA_AMANHA_ISO);
});

test("status antes da hora: não consulta tentativa e aponta a abertura de hoje no fuso", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()] });
  const { service } = criarServico({ repo, agora: Date.parse("2026-12-10T11:00:00Z") }); // 08:00 local
  const r = await service.obterConfig(CONTA_ID);
  assert.equal(r.recorrencia.worker.aguardandoTentativaHoje, false);
  assert.equal(r.recorrencia.worker.proximaExecucaoEm, ABERTURA_HOJE_ISO);
  assert.equal(repo.chamadas.filter((c) => c.metodo === "obterExecucaoDoDiaExecucao").length, 0);
});

test("status exatamente na hora já está aberto, como o worker", async () => {
  const agoraNaHora = Date.parse("2026-12-10T12:00:00Z"); // 09:00:00 local
  const semTentativa = criarRepositorio({ configs: [configPadrao()] });
  const r1 = await criarServico({ repo: semTentativa, agora: agoraNaHora }).service.obterConfig(CONTA_ID);
  assert.equal(r1.recorrencia.worker.aguardandoTentativaHoje, true);
  assert.equal(r1.recorrencia.worker.proximaExecucaoEm, null);
  assert.deepEqual(
    semTentativa.chamadas.find((c) => c.metodo === "obterExecucaoDoDiaExecucao").args,
    [1, HOJE_10],
  );

  const comTentativa = criarRepositorio({
    configs: [configPadrao()],
    execucoes: [{
      id: 9, recorrencia_id: 1, cliente_conta_id: CONTA_ID,
      dia: AMANHA_11, dia_execucao: HOJE_10, status: "criada",
    }],
  });
  const r2 = await criarServico({ repo: comTentativa, agora: agoraNaHora }).service.obterConfig(CONTA_ID);
  assert.equal(r2.recorrencia.worker.aguardandoTentativaHoje, false);
  assert.equal(r2.recorrencia.worker.proximaExecucaoEm, ABERTURA_AMANHA_ISO);
});

test("status desativado ou worker desligado: sem sinal de janela e sem consulta de tentativa", async () => {
  const pausada = criarRepositorio({ configs: [configPadrao({ ativa: false })] });
  const r1 = await criarServico({ repo: pausada, agora: AGORA_TARDE }).service.obterConfig(CONTA_ID);
  assert.equal(r1.recorrencia.worker.aguardandoTentativaHoje, false);
  assert.equal(r1.recorrencia.worker.proximaExecucaoEm, null);
  assert.equal(pausada.chamadas.filter((c) => c.metodo === "obterExecucaoDoDiaExecucao").length, 0);

  const desligado = criarRepositorio({ configs: [configPadrao()] });
  const r2 = await criarServico({
    repo: desligado,
    agora: AGORA_TARDE,
    workerHabilitado: () => false,
  }).service.obterConfig(CONTA_ID);
  assert.equal(r2.recorrencia.worker.habilitado, false);
  assert.equal(r2.recorrencia.worker.aguardandoTentativaHoje, false);
  assert.equal(r2.recorrencia.worker.proximaExecucaoEm, null);
  assert.equal(desligado.chamadas.filter((c) => c.metodo === "obterExecucaoDoDiaExecucao").length, 0);
});

test("status usa o dia local do fuso, mesmo quando o UTC já virou o dia", async () => {
  const agoraLocal22h = Date.parse("2026-12-11T01:00:00Z"); // 10/12 22:00 em America/Sao_Paulo
  const semTentativa = criarRepositorio({ configs: [configPadrao()] });
  const r1 = await criarServico({ repo: semTentativa, agora: agoraLocal22h }).service.obterConfig(CONTA_ID);
  assert.equal(r1.recorrencia.worker.aguardandoTentativaHoje, true);
  assert.equal(r1.recorrencia.worker.proximaExecucaoEm, null);
  assert.deepEqual(
    semTentativa.chamadas.find((c) => c.metodo === "obterExecucaoDoDiaExecucao").args,
    [1, HOJE_10],
    "não pode usar o dia UTC (2026-12-11)",
  );

  const comTentativa = criarRepositorio({
    configs: [configPadrao()],
    execucoes: [{
      id: 9, recorrencia_id: 1, cliente_conta_id: CONTA_ID,
      dia: AMANHA_11, dia_execucao: HOJE_10, status: "criada",
    }],
  });
  const r2 = await criarServico({ repo: comTentativa, agora: agoraLocal22h }).service.obterConfig(CONTA_ID);
  assert.equal(r2.recorrencia.worker.aguardandoTentativaHoje, false);
  assert.equal(r2.recorrencia.worker.proximaExecucaoEm, ABERTURA_AMANHA_ISO);
});

test("worker por vigência não tem barreira: 08:59:59 e 09:00:00 executam", async () => {
  let executou = false;
  async function workerNoInstante(ms) {
    const worker = createShopeeFlashSaleRecorrenciaWorker({
      env: { SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "true", SHOPEE_FLASH_SALE_RECORRENCIA_HORA: "09:00" },
      agora: () => ms,
      timeZone: TZ,
      getService: () => ({
        executarRecorrencias: async () => { executou = true; return { executado: true }; },
      }),
      logger: { log() {}, error() {}, warn() {} },
    });
    return worker.dispararTick();
  }

  executou = false;
  const antes = await workerNoInstante(Date.parse("2026-12-10T11:59:59Z")); // 08:59:59 BRT
  assert.equal(antes.executado, true);
  assert.equal(executou, true);
  const repoAntes = criarRepositorio({ configs: [configPadrao()] });
  const rAntes = await criarServico({ repo: repoAntes, agora: Date.parse("2026-12-10T11:59:59Z") }).service.obterConfig(CONTA_ID);
  assert.equal(rAntes.recorrencia.worker.modo, "por_vigencia");
  assert.equal(rAntes.recorrencia.worker.aguardandoTentativaHoje, false);

  executou = false;
  const naHora = await workerNoInstante(Date.parse("2026-12-10T12:00:00Z"));
  assert.equal(naHora.executado, true);
  assert.equal(executou, true);
});

test("salvarConfig lê a base na Shopee, cria snapshot versionado e grava por tenant/conta", async () => {
  const repo = criarRepositorio();
  const shopee = criarShopeeFalso();
  const { service } = criarServico({ repo, shopee });
  const r = await service.salvarConfig(CONTA_ID, {
    baseFlashSaleId: "802063533822541",
    regra: { modo: "pct", valor: 50 },
    excecoes: { 101: { modo: "excluir" } },
    ativa: false,
  });
  assert.equal(r.ok, true);
  assert.equal(r.recorrencia.ativa, false);
  assert.equal(r.recorrencia.regra.modo, "pct");
  assert.equal(r.recorrencia.excecoes["101"].modo, "excluir");
  assert.equal(r.recorrencia.base.snapshotVersao, 1);
  const salvo = repo.chamadas.find((c) => c.metodo === "salvarConfig").args[0];
  assert.equal(salvo.clienteId, CLIENTE_ID);
  assert.equal(salvo.clienteContaId, CONTA_ID);
  assert.equal(salvo.shopId, SHOP_ID);
  assert.equal(salvo.snapshot.fingerprint, snapshotDoBase());
  assert.equal(salvo.snapshot.itens.anuncios.length, 2);
  // Só chamadas de LEITURA na Shopee.
  assert.deepEqual(shopee.chamadas.map((c) => c.metodo).sort(), ["listarItensOferta", "obterCriteriosItens", "obterOferta"]);
});

test("salvarConfig sem ativa preserva o estado atual (não desliga sozinho)", async () => {
  const repo = criarRepositorio();
  const { service } = criarServico({ repo });
  await service.salvarConfig(CONTA_ID, { baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: {}, ativa: true });
  const r = await service.salvarConfig(CONTA_ID, { baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 60 }, excecoes: {} });
  assert.equal(r.recorrencia.ativa, true);
  const r2 = await service.salvarConfig(CONTA_ID, { baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 60 }, excecoes: {}, ativa: false });
  assert.equal(r2.recorrencia.ativa, false);
});

test("salvarConfig exige excecoes explícito: ausente/null/tipo inválido → PARAMETRO_INVALIDO sem gravar; {} é aceito", async () => {
  const casos = [undefined, null, "x", [], 1];
  for (const excecoes of casos) {
    const repo = criarRepositorio();
    const shopee = criarShopeeFalso();
    const { service } = criarServico({ repo, shopee });
    const body = { baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, ativa: false };
    if (excecoes !== undefined) body.excecoes = excecoes;
    const e = await capturar(() => service.salvarConfig(CONTA_ID, body));
    assert.ok(e, `deveria falhar para ${String(excecoes)}`);
    assert.equal(e.name, "ShopeeFlashSaleRecorrenciaError");
    assert.equal(e.code, "PARAMETRO_INVALIDO");
    assert.equal(repo.chamadas.filter((c) => c.metodo === "salvarConfig").length, 0);
    assert.equal(shopee.chamadas.length, 0, "validação antes de qualquer leitura na Shopee");
  }
  const repo = criarRepositorio();
  const { service } = criarServico({ repo });
  const r = await service.salvarConfig(CONTA_ID, {
    baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: {},
  });
  assert.equal(r.recorrencia.ativa, false);
  assert.deepEqual(r.recorrencia.excecoes, {});
});

test("salvarConfig omite ativa na escrita: pausa concorrente não é sobrescrita", async () => {
  const repo = criarRepositorio({ configs: [configPadrao({ ativa: true })] });
  let pausou = false;
  const shopee = criarShopeeFalso({
    listarItensOferta: async () => {
      if (!pausou) {
        pausou = true;
        // Simula outra requisição pausando a recorrência entre a leitura e a
        // escrita. O save NÃO pode sobrescrever com o valor lido antes.
        repo.estado.configs[0].ativa = false;
      }
      return { dados: baseShopee() };
    },
  });
  const { service } = criarServico({ repo, shopee });
  const r = await service.salvarConfig(CONTA_ID, {
    baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: {},
  });
  assert.equal(r.recorrencia.ativa, false);
  const salvo = repo.chamadas.find((c) => c.metodo === "salvarConfig").args[0];
  assert.equal(salvo.ativa, undefined, "service deve deixar a decisão de ativa para a escrita sob lock");
});

test("salvarConfig não reseta a tentativa diária: execução pulada continua bloqueando o dia", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()] });
  const fake = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [] }), // nenhuma janela integral → dia pulado
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee: fake });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(repo.estado.execucoes.length, 1);
  assert.equal(repo.estado.execucoes[0].status, "pulada");

  await service.salvarConfig(CONTA_ID, {
    baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: {},
  });
  assert.equal(repo.estado.execucoes.length, 1, "salvar config não pode apagar o histórico pulado");

  fake.respostas.listarHorarios = async () => ({ dados: [slotCheio(AMANHA)] });
  await service.executarRecorrencias({ agoraMs: AGORA + 60000 });
  assert.equal(fake.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(repo.estado.execucoes.length, 1, "uma tentativa por dia de execução");
});

test("salvarConfig com o mesmo conteúdo reusa o snapshot e com preço novo cria a versão seguinte", async () => {
  const repo = criarRepositorio();
  const { service } = criarServico({ repo });
  await service.salvarConfig(CONTA_ID, { baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: {} });
  await service.salvarConfig(CONTA_ID, { baseFlashSaleId: "802063533822541", regra: { modo: "fixo", valor: 4 }, excecoes: {} });
  assert.equal(repo.estado.snapshots.length, 1);
  assert.equal(repo.estado.configs[0].snapshot_versao, 1);

  const baseNova = baseShopee();
  baseNova.models[0].input_promotion_price = 45; // mudou o preço promocional
  const shopee2 = criarShopeeFalso({ listarItensOferta: async () => ({ dados: baseNova }) });
  const s2 = criarServico({ repo, shopee: shopee2 }).service;
  await s2.salvarConfig(CONTA_ID, { baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: {} });
  assert.equal(repo.estado.snapshots.length, 2);
  assert.equal(repo.estado.configs[0].snapshot_versao, 2);
});

test("salvarConfig recusa base acima de 20 anúncios, base excluída e exceção fora da base sem gravar", async () => {
  const itens = [];
  const models = [];
  for (let i = 1; i <= 21; i++) {
    itens.push({ item_id: i, item_name: `item ${i}`, status: 1, purchase_limit: 0 });
    models.push({ item_id: i, model_id: i * 10, status: 1, original_price: 10, input_promotion_price: 5, stock: 10 });
  }
  const repo = criarRepositorio();
  const shopee = criarShopeeFalso({ listarItensOferta: async () => ({ dados: { item_info: itens, models, total_count: 21 } }) });
  const { service } = criarServico({ repo, shopee });
  const e1 = await capturar(() => service.salvarConfig(CONTA_ID, { baseFlashSaleId: 1, regra: { modo: "pct", valor: 50 }, excecoes: {} }));
  assert.equal(e1.name, "ShopeeFlashSaleRecorrenciaError");
  assert.equal(e1.code, "BASE_ACIMA_DE_20");
  assert.equal(repo.chamadas.filter((c) => c.metodo === "salvarConfig").length, 0);

  const shopee2 = criarShopeeFalso({
    obterOferta: async () => ({ dados: { flash_sale_id: 1, status: 0 } }),
  });
  const s2 = criarServico({ repo, shopee: shopee2 }).service;
  const e2 = await capturar(() => s2.salvarConfig(CONTA_ID, { baseFlashSaleId: 1, regra: { modo: "pct", valor: 50 }, excecoes: {} }));
  assert.equal(e2.code, "BASE_INVALIDA");

  const shopee3 = criarShopeeFalso();
  const s3 = criarServico({ repo, shopee: shopee3 }).service;
  const e3 = await capturar(() => s3.salvarConfig(CONTA_ID, {
    baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: { 999: { modo: "excluir" } },
  }));
  assert.equal(e3.code, "PARAMETRO_INVALIDO");
  assert.equal(repo.chamadas.filter((c) => c.metodo === "salvarConfig").length, 0);
});

test("pausar não toca a Shopee; retomar tenta a própria conta imediatamente", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()] });
  const shopee = criarShopeeFalso();
  const { service } = criarServico({ repo, shopee });
  const p = await service.pausar(CONTA_ID, { pausada: true });
  assert.equal(p.recorrencia.ativa, false);
  assert.equal(shopee.chamadas.length, 0, "pausa não faz leitura/escrita Shopee");
  const r = await service.pausar(CONTA_ID, { pausada: false });
  assert.equal(r.recorrencia.ativa, true);
  assert.ok(shopee.chamadas.length > 0, "retomada tenta a conta imediatamente");
  assert.equal(repo.chamadas.filter((c) => c.metodo === "atualizarAtiva").length, 2);
  assert.equal(repo.chamadas.filter((c) => c.metodo === "salvarConfig").length, 0);

  const semConfig = criarServico({ repo: criarRepositorio() }).service;
  const e = await capturar(() => semConfig.pausar(CONTA_ID, { pausada: true }));
  assert.equal(e.code, "SEM_CONFIGURACAO");
});

test("previa é somente leitura, usa só GETs e mostra dia ocupado/pausado/sem período", async () => {
  const repo = criarRepositorio({ configs: [configPadrao({ ativa: false })] });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee });
  const r = await service.previa(CONTA_ID, {});
  assert.equal(r.ok, true);
  assert.equal(r.somenteLeitura, true);
  assert.equal(r.simulacao.anunciosTotal, 2);
  assert.ok(r.dias.length >= 7);
  assert.equal(r.dias[1].status, "pausado"); // dia livre e integral, recorrência desligada
  const escritas = repo.chamadas.filter((c) => ["salvarConfig", "atualizarAtiva", "criarExecucao", "atualizarExecucao", "registrarEvento"].includes(c.metodo));
  assert.deepEqual(escritas, []);
  const metodos = shopee.chamadas.map((c) => c.metodo).sort();
  assert.deepEqual(metodos, ["listarHorarios", "listarItensOferta", "listarOfertas", "obterCriteriosItens"]);
});

test("previa mostra ocupado quando oferta manual parcial sobrepõe o dia e sem_periodo sem janela integral", async () => {
  const parcial = { timeslot_id: 9, start_time: seg(`${DEPOIS_DE_AMANHA}T15:00:00Z`), end_time: seg(`${DEPOIS_DE_AMANHA}T18:00:00Z`) };
  const parcial3 = { timeslot_id: 10, start_time: seg("2026-12-11T15:00:00Z"), end_time: seg("2026-12-11T18:00:00Z") };
  const manualParcial = { flash_sale_id: 900, status: 1, start_time: seg(`${AMANHA}T15:00:00Z`), end_time: seg(`${AMANHA}T18:00:00Z`) };
  const repo = criarRepositorio({ configs: [configPadrao()] });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA), slotCheio(DEPOIS_DE_AMANHA), parcial, parcial3] }),
    listarOfertas: async () => ({ dados: { total_count: 1, flash_sale_list: [manualParcial] } }),
  });
  const { service } = criarServico({ repo, shopee });
  const r = await service.previa(CONTA_ID, { dias: 4 });
  assert.equal(r.dias[1].status, "ocupado");
  assert.equal(r.dias[1].ofertaExistente.origem, "manual");
  assert.equal(r.dias[1].confirmadaAoVivo, false);
  assert.equal(r.dias[2].status, "proxima");
  assert.equal(r.dias[3].status, "sem_periodo");
});

test("previa aceita base+regra no body sem config salva e recusa sem nada", async () => {
  const repo = criarRepositorio();
  const shopee = criarShopeeFalso({ listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }) });
  const { service } = criarServico({ repo, shopee });
  const e = await capturar(() => service.previa(CONTA_ID, {}));
  assert.equal(e.code, "PARAMETRO_INVALIDO");
  const r = await service.previa(CONTA_ID, { baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: {} });
  assert.equal(r.ok, true);
  assert.equal(r.simulacao.unidades, 10); // floor(9*0.5)=4 + floor(5*0.5)=2 + floor(8*0.5)=4
});

test("historico pagina, rotula status e nunca devolve detalhe sensível", async () => {
  const repo = criarRepositorio({
    execucoes: [
      { id: 1, cliente_conta_id: CONTA_ID, dia: AMANHA, status: "criada", flash_sale_id: "777", erro_detalhe_json: null },
      { id: 2, cliente_conta_id: CONTA_ID, dia: DEPOIS_DE_AMANHA, status: "pulada", erro_codigo: "DIA_OCUPADO", erro_detalhe_json: { causa: "SHOPEE_API_RECUSOU", shopeeError: "error_param" } },
    ],
  });
  const { service } = criarServico({ repo });
  const r = await service.historico(CONTA_ID, { offset: 0, limit: 1 });
  assert.equal(r.total, 2);
  assert.equal(r.execucoes.length, 1);
  assert.equal(r.execucoes[0].statusLabel, "Oferta e itens criados");
  assert.ok(!JSON.stringify(r).includes("token"));
  const r2 = await service.historico(CONTA_ID, { offset: 1, limit: 99 });
  assert.equal(r2.execucoes[0].erroCodigo, "DIA_OCUPADO");
  assert.deepEqual(r2.execucoes[0].erroDetalhe, { causa: "SHOPEE_API_RECUSOU", shopeeError: "error_param" });
});

test("execução com worker desligado não chama a Shopee nem grava execução", async () => {
  const { repo, shopee, service } = simularCenarioFeliz({ opcoes: { workerHabilitado: () => false } });
  const r = await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(r.executado, false);
  assert.equal(r.motivo, "WORKER_DESLIGADO");
  assert.equal(shopee.chamadas.length, 0);
  assert.equal(execucoesDo(repo).length, 0);
});

test("execução cria no próximo dia livre, monta itens (% floor) e não cancela nada", async () => {
  const { repo, shopee, service } = simularCenarioFeliz();
  const r = await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(r.executado, true);
  assert.equal(r.resumo.criadas, 1);
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1);
  assert.equal(criar[0].args[0], CONTA_ID);
  assert.equal(criar[0].args[1].timeslotId, Number(String(AMANHA).replace(/-/g, "")));
  const add = shopee.chamadas.filter((c) => c.metodo === "adicionarItens");
  assert.equal(add.length, 1);
  assert.equal(add[0].args[0], CONTA_ID);
  assert.equal(add[0].args[1], 802078102721101);
  assert.deepEqual(add[0].args[2], [
    { item_id: 101, purchase_limit: 0, models: [{ model_id: 1001, input_promo_price: 50, stock: 4 }, { model_id: 1002, input_promo_price: 40, stock: 2 }] },
    { item_id: 202, purchase_limit: 2, item_input_promo_price: 50, item_stock: 4 },
  ]);
  const exec = execucoesDo(repo)[0];
  assert.equal(exec.dia, AMANHA);
  assert.equal(exec.status, "criada");
  assert.equal(String(exec.flash_sale_id), "802078102721101");
  assert.equal(shopee.chamadas.filter((c) => ["excluirOferta", "excluirItens", "atualizarStatusOferta", "atualizarItens"].includes(c.metodo)).length, 0);
});

test("execução às 13:44 escolhe D+1 integral mesmo com janela integral hoje (nunca D0)", async () => {
  const { repo, shopee, service } = simularCenarioFeliz({
    opcoes: { agora: AGORA_TARDE },
    shopee: {
      listarHorarios: async () => ({ dados: [slotCheio(HOJE_10), slotCheio(AMANHA_11), slotCheio(DEPOIS_12)] }),
      listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
    },
  });
  await service.executarRecorrencias({ agoraMs: AGORA_TARDE });
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1);
  assert.equal(criar[0].args[1].timeslotId, Number(AMANHA_11.replace(/-/g, "")), "D+1, nunca o dia corrente");
  assert.equal(execucoesDo(repo)[0].dia, AMANHA_11);
  assert.equal(execucoesDo(repo)[0].dia_execucao, HOJE_10);
});

test("execução às 13:44 preserva D+2 quando D+1 tem oferta parcial", async () => {
  const j = janelaDoDia(AMANHA_11, TZ);
  const manual = {
    flash_sale_id: 900,
    status: 1,
    start_time: j.inicio + 6 * 3600,
    end_time: j.inicio + 9 * 3600,
  };
  const { repo, shopee, service } = simularCenarioFeliz({
    opcoes: { agora: AGORA_TARDE },
    shopee: {
      listarHorarios: async () => ({ dados: [slotCheio(HOJE_10), slotCheio(AMANHA_11), slotCheio(DEPOIS_12)] }),
      listarOfertas: async () => ({ dados: { total_count: 1, flash_sale_list: [manual] } }),
    },
  });
  await service.executarRecorrencias({ agoraMs: AGORA_TARDE });
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1);
  assert.equal(criar[0].args[1].timeslotId, Number(DEPOIS_12.replace(/-/g, "")));
  assert.equal(execucoesDo(repo).find((e) => e.status === "criada").dia, DEPOIS_12);
});

test("execução respeita dia ocupado por parcial e escolhe o próximo dia livre; sem dia livre vira pulada", async () => {
  const j1 = janelaDoDia(AMANHA, TZ);
  const manual = { flash_sale_id: 900, status: 1, start_time: j1.inicio + 6 * 3600, end_time: j1.inicio + 9 * 3600 };
  const { repo, shopee, service } = simularCenarioFeliz({
    shopee: {
      listarHorarios: async () => ({ dados: [slotCheio(AMANHA), slotCheio(DEPOIS_DE_AMANHA)] }),
      listarOfertas: async () => ({ dados: { total_count: 1, flash_sale_list: [manual] } }),
    },
  });
  await service.executarRecorrencias({ agoraMs: AGORA });
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1);
  assert.equal(criar[0].args[1].timeslotId, Number(String(DEPOIS_DE_AMANHA).replace(/-/g, "")));
  assert.equal(execucoesDo(repo).find((e) => e.status === "criada").dia, DEPOIS_DE_AMANHA);

  const j2 = janelaDoDia(DEPOIS_DE_AMANHA, TZ);
  const ocupados = {
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA), slotCheio(DEPOIS_DE_AMANHA)] }),
    listarOfertas: async () => ({
      dados: {
        total_count: 2,
        flash_sale_list: [
          manual,
          { flash_sale_id: 901, status: 1, start_time: j2.inicio + 6 * 3600, end_time: j2.inicio + 9 * 3600 },
        ],
      },
    }),
  };
  const c2 = simularCenarioFeliz({ shopee: ocupados });
  await c2.service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(c2.shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(c2.repo)[0].status, "pulada");
  assert.equal(execucoesDo(c2.repo)[0].erro_codigo, "DIA_OCUPADO");
});

test("execução pausada não cria; base alterada e sem itens elegíveis pulam sem escrita", async () => {
  const pausado = simularCenarioFeliz({ config: { ativa: false } });
  await pausado.service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(pausado.shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);

  const baseNova = baseShopee();
  baseNova.models[0].input_promotion_price = 45;
  const alterado = simularCenarioFeliz({ shopee: { listarItensOferta: async () => ({ dados: baseNova }) } });
  await alterado.service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(alterado.shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(alterado.repo)[0].status, "pulada");
  assert.equal(execucoesDo(alterado.repo)[0].erro_codigo, "BASE_ALTERADA");

  const semItens = simularCenarioFeliz({ config: { regra_modo: "pct", regra_valor: 1 } }); // 1% de saldos pequenos arredonda para 0
  await semItens.service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(semItens.shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(semItens.repo)[0].status, "pulada");
  assert.equal(execucoesDo(semItens.repo)[0].erro_codigo, "SEM_ITENS_ELEGIVEIS");
});

test("tenant divergente na configuração é pulado sem chamar a Shopee", async () => {
  const { repo, shopee, service } = simularCenarioFeliz({ config: { cliente_id: 99 } });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.length, 0);
  assert.equal(execucoesDo(repo)[0].status, "pulada");
  assert.equal(execucoesDo(repo)[0].erro_codigo, "CONTA_DIVERGENTE");
});

test("anúncio com mais de 50 variações é pulado antes de criar oferta", async () => {
  const models = [];
  for (let i = 0; i < 51; i++) {
    models.push({ item_id: 101, model_id: 1000 + i, status: 1, original_price: 100, input_promotion_price: 50, stock: 10, campaign_stock: 10, purchase_limit: 0 });
  }
  const baseGrande = { item_info: [{ item_id: 101, item_name: "Muitas variações", status: 1, purchase_limit: 0 }], models, total_count: 1 };
  const { repo, shopee, service } = simularCenarioFeliz({
    config: { snapshot_fingerprint: fingerprintDaBase(normalizarBase(baseGrande)) },
    shopee: { listarItensOferta: async () => ({ dados: baseGrande }) },
  });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "adicionarItens").length, 0);
  assert.equal(execucoesDo(repo)[0].status, "pulada");
  assert.equal(execucoesDo(repo)[0].erro_codigo, "BASE_INVALIDA");
});

test("execução fixo/múltiplas variações/exceções vai no payload exato", async () => {
  const { repo, shopee, service } = simularCenarioFeliz({
    config: { regra_modo: "fixo", regra_valor: 6, excecoes_json: { 202: { modo: "excluir" } } },
  });
  await service.executarRecorrencias({ agoraMs: AGORA });
  const add = shopee.chamadas.find((c) => c.metodo === "adicionarItens");
  assert.deepEqual(add.args[2], [
    { item_id: 101, purchase_limit: 0, models: [
      { model_id: 1001, input_promo_price: 50, stock: 6 },
      { model_id: 1002, input_promo_price: 40, stock: 5 }, // saldo 5 < fixo 6 → todo o saldo
    ] },
  ]);
  assert.equal(execucoesDo(repo)[0].status, "criada");
});

test("execução grava no máximo uma tentativa por loja/dia mesmo com replay", async () => {
  const { repo, shopee, service } = simularCenarioFeliz();
  await service.executarRecorrencias({ agoraMs: AGORA });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1);
  assert.equal(execucoesDo(repo).length, 1);
});

test("falha ambígua na criação fica incerta, reconcilia com GET e não adiciona itens", async () => {
  const criadaNaShopee = { flash_sale_id: 802078102721101, status: 1, start_time: JANELA_AMANHA.inicio, end_time: JANELA_AMANHA.fim };
  let leiturasDeOfertas = 0;
  const { repo, shopee, service } = simularCenarioFeliz({
    shopee: {
      criarOferta: async () => { throw erroFlash("SHOPEE_INDISPONIVEL", { causa: "SHOPEE_API_TIMEOUT", diagnostico: null }); },
      listarOfertas: async () => {
        leiturasDeOfertas += 1;
        return leiturasDeOfertas === 1
          ? { dados: { total_count: 0, flash_sale_list: [] } }
          : { dados: { total_count: 1, flash_sale_list: [criadaNaShopee] } };
      },
    },
  });
  await service.executarRecorrencias({ agoraMs: AGORA });
  let exec = execucoesDo(repo)[0];
  assert.equal(exec.status, "incerta");
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1);
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "adicionarItens").length, 0);

  const r = await service.reconciliarPendentes({ agoraMs: AGORA + 120000 });
  assert.equal(r.reconciliadas, 1);
  exec = execucoesDo(repo)[0];
  assert.equal(exec.status, "reconciliada");
  assert.equal(String(exec.flash_sale_id), "802078102721101");
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "adicionarItens").length, 0);
});

test("falha ambígua sem match exato preserva o claim incerto e não reacquire no mesmo dia", async () => {
  const { repo, shopee, service } = simularCenarioFeliz({
    shopee: {
      criarOferta: async () => { throw erroFlash("SHOPEE_INDISPONIVEL", { causa: "SHOPEE_API_TIMEOUT" }); },
      listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
    },
  });
  await service.executarRecorrencias({ agoraMs: AGORA });
  const r = await service.reconciliarPendentes({ agoraMs: AGORA + 120000 });
  assert.equal(execucoesDo(repo)[0].status, "incerta", "lista vazia não prova falha da criação");
  assert.equal(r.pendentes, 1);
  assert.equal(r.falhas, 0);
  await service.executarRecorrencias({ agoraMs: AGORA + 180000 });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1, "sem reaquisição automática");
  assert.equal(execucoesDo(repo).length, 1);
});

test("falha definitiva da Shopee na criação pula o dia sem retry", async () => {
  const { repo, shopee, service } = simularCenarioFeliz({
    shopee: { criarOferta: async () => { throw erroFlash("SHOPEE_RECUSOU", { causa: "SHOPEE_API_RECUSOU", shopeeError: "error_param" }); } },
  });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(execucoesDo(repo)[0].status, "pulada");
  assert.equal(execucoesDo(repo)[0].erro_codigo, "CRIACAO_RECUSADA");
  await service.executarRecorrencias({ agoraMs: AGORA + 60000 });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1);
});

test("falha ambígua ao adicionar itens reconcilia: ausência confirmada permite UMA nova adição", async () => {
  let tentativasAdd = 0;
  const { repo, shopee, service } = simularCenarioFeliz({
    shopee: {
      adicionarItens: async () => {
        tentativasAdd += 1;
        if (tentativasAdd === 1) throw erroFlash("SHOPEE_INDISPONIVEL", { causa: "SHOPEE_API_TIMEOUT" });
        return { dados: { failed_items: [] }, shopeeRequestId: "rq-retry" };
      },
      listarItensOferta: async (conta, fsId, opts) => {
        // Primeira leitura: base (offset 0); depois, oferta recém-criada vazia.
        if (opts && opts.offset === 0 && !repo.estado.execucoes.length) return { dados: baseShopee() };
        if (String(fsId) === "802078102721101") return { dados: { item_info: [], models: [], total_count: 0 } };
        return { dados: baseShopee() };
      },
    },
  });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(execucoesDo(repo)[0].status, "itens_pendentes");
  await service.reconciliarPendentes({ agoraMs: AGORA + 120000 });
  const exec = execucoesDo(repo)[0];
  assert.equal(exec.status, "criada");
  assert.equal(tentativasAdd, 2);
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "excluirOferta" || c.metodo === "excluirItens").length, 0);
});

test("failed_items na adição vira parcial/sem_itens sem novo retry", async () => {
  const parcial = simularCenarioFeliz({
    shopee: {
      adicionarItens: async () => ({ dados: { failed_items: [{ item_id: 202, err_code: 1, err_msg: "sem estoque" }] }, shopeeRequestId: "rq-p" }),
    },
  });
  await parcial.service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(execucoesDo(parcial.repo)[0].status, "parcial");
  assert.equal(parcial.shopee.chamadas.filter((c) => c.metodo === "adicionarItens").length, 1);

  const nenhum = simularCenarioFeliz({
    shopee: {
      adicionarItens: async () => ({ dados: { failed_items: [{ item_id: 101, err_code: 1 }, { item_id: 202, err_code: 1 }] }, shopeeRequestId: "rq-n" }),
    },
  });
  await nenhum.service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(execucoesDo(nenhum.repo)[0].status, "sem_itens");
});

test("conta cruzada: configuração de outro tenant não é executada com a conta atual", async () => {
  const outra = configPadrao({ id: 2, cliente_id: 99, cliente_conta_id: OUTRA_CONTA_ID, shop_id: "999" });
  const { repo, shopee, service } = simularCenarioFeliz({
    repo: { configs: [configPadrao(), outra] },
    opcoes: {
      validarConta: async (id) => {
        if (Number(id) === OUTRA_CONTA_ID) return { ...contaValida(id), cliente_id: 99 };
        return contaValida(id);
      },
    },
  });
  await service.executarRecorrencias({ agoraMs: AGORA });
  // As duas configs são válidas para as próprias contas; o que não pode é
  // executar a config da outra conta usando shop_id/conta errados.
  for (const chamada of shopee.chamadas.filter((c) => c.metodo === "criarOferta")) {
    const conta = chamada.args[0];
    const cfg = repo.estado.configs.find((c) => Number(c.cliente_conta_id) === Number(conta));
    assert.ok(cfg, "conta da criação precisa ter config própria");
  }
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 2);
});

test("erro de grant/conta antes da criação é registrado como pulada e não chama a Shopee", async () => {
  const { repo, shopee, service } = simularCenarioFeliz({
    opcoes: {
      validarConta: async () => {
        const e = new Error("grant inativo");
        e.name = "ShopeeGrantError";
        e.code = "GRANT_INATIVO";
        e.status = 409;
        throw e;
      },
    },
  });
  const r = await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.length, 0);
  assert.equal(execucoesDo(repo)[0].status, "pulada");
  assert.equal(execucoesDo(repo)[0].erro_codigo, "SEM_GRANT");
  assert.ok(r.resumo);
});

function workerComServico(service, agora, env = {}) {
  return createShopeeFlashSaleRecorrenciaWorker({
    env: { SHOPEE_FLASH_SALE_RECORRENCIA_WORKER_ENABLED: "true", ...env },
    agora: () => agora,
    getService: () => service,
    logger: { log() {}, error() {}, warn() {} },
    timeZone: TZ,
    intervaloMs: 300000,
  });
}

test("RED contrato: worker.modo=por_vigencia no status da recorrência", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()] });
  const { service } = criarServico({ repo });
  const r = await service.obterConfig(CONTA_ID);
  assert.equal(r.recorrencia.worker.modo, "por_vigencia");
});

test("RED ativação false->true às 08h agenda amanhã imediatamente (service real + fakes)", async () => {
  const repo = criarRepositorio({ configs: [configPadrao({ ativa: false })] });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  const r = await service.salvarConfig(CONTA_ID, {
    baseFlashSaleId: "802063533822541",
    regra: { modo: "pct", valor: 50 },
    excecoes: {},
    ativa: true,
  });
  assert.equal(r.recorrencia.ativa, true);
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1, "ativação deve tentar a própria conta após o commit");
  assert.equal(criar[0].args[1].timeslotId, Number(AMANHA.replace(/-/g, "")));
  const exec = execucoesDo(repo).find((e) => e.status === "criada");
  assert.ok(exec, "a execução deve ser concluída no mesmo ciclo do save");
  assert.equal(exec.dia, AMANHA);
  assert.equal(exec.dia_execucao, diaLocal(AGORA, TZ));
});

test("RED worker+service: tick às 08h cria amanhã sem barreira de 09:00", async () => {
  const { repo, shopee, service } = simularCenarioFeliz({ opcoes: { agora: AGORA } });
  const worker = workerComServico(service, AGORA);
  const r = await worker.dispararTick();
  assert.equal(r.executado, true);
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1);
  assert.equal(execucoesDo(repo)[0].dia, AMANHA);
});

test("RED virada 00h: primeiro tick de 11/12 agenda 12/12 com a oferta de 11/12 iniciada", async () => {
  const agoraVirada = Date.parse("2026-12-11T03:00:30Z"); // 00:00:30 BRT de 11/12
  const janela11 = janelaDoDia(AMANHA_11, TZ);
  const ofertaDoDia = {
    flash_sale_id: 991,
    status: 1,
    start_time: janela11.inicio,
    end_time: janela11.fim,
  };
  const repo = criarRepositorio({
    configs: [configPadrao()],
    agora: agoraVirada,
    execucoes: [{
      id: 70, recorrencia_id: 1, cliente_id: CLIENTE_ID, cliente_conta_id: CONTA_ID,
      shop_id: String(SHOP_ID), dia: AMANHA_11, dia_execucao: HOJE_10,
      status: "criada", flash_sale_id: "991",
      janela_inicio: janela11.inicio, janela_fim: janela11.fim,
      criado_em: new Date(Date.parse("2026-12-10T11:00:00Z")).toISOString(),
    }],
  });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA_11), slotCheio(DEPOIS_12)] }),
    listarOfertas: async () => ({ dados: { total_count: 1, flash_sale_list: [ofertaDoDia] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: agoraVirada });
  const r = await workerComServico(service, agoraVirada).dispararTick();
  assert.equal(r.executado, true);
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1);
  assert.equal(criar[0].args[1].timeslotId, Number(DEPOIS_12.replace(/-/g, "")));
  assert.equal(execucoesDo(repo).find((e) => e.status === "criada" && e.dia === DEPOIS_12).dia, DEPOIS_12);
});

test("RED limite da cobertura: execução de HOJE não bloqueia o claim de amanhã", async () => {
  const hoje = diaLocal(AGORA, TZ);
  const janelaHoje = janelaDoDia(hoje, TZ);
  const repo = criarRepositorio({
    configs: [configPadrao()],
    agora: AGORA,
    execucoes: [{
      id: 71, recorrencia_id: 1, cliente_id: CLIENTE_ID, cliente_conta_id: CONTA_ID,
      shop_id: String(SHOP_ID), dia: hoje, dia_execucao: hoje,
      status: "criada", flash_sale_id: "999",
      janela_inicio: janelaHoje.inicio, janela_fim: janelaHoje.fim,
      criado_em: new Date(AGORA).toISOString(),
    }],
  });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  await service.executarRecorrencias({ agoraMs: AGORA });
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1, "a execução de hoje já iniciada não pode cobrir amanhã");
  assert.equal(execucoesDo(repo).find((e) => e.status === "criada" && e.dia === AMANHA).dia, AMANHA);
});

test("RED não agenda depois de cobertura integral futura confirmada", async () => {
  const cobertura = {
    flash_sale_id: 992,
    status: 1,
    start_time: janelaDoDia(AMANHA, TZ).inicio,
    end_time: janelaDoDia(AMANHA, TZ).fim,
  };
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA), slotCheio(DEPOIS_DE_AMANHA)] }),
    listarOfertas: async () => ({ dados: { total_count: 1, flash_sale_list: [cobertura] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  const r = await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(repo).length, 0);
  assert.equal(r.resumo.ignoradas, 1);
});

test("RED cobertura em D+2 revisita D+1 ainda futuro e agenda a lacuna mais cedo", async () => {
  const cobertura = {
    flash_sale_id: 993,
    status: 1,
    start_time: janelaDoDia(DEPOIS_DE_AMANHA, TZ).inicio,
    end_time: janelaDoDia(DEPOIS_DE_AMANHA, TZ).fim,
  };
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA), slotCheio(DEPOIS_DE_AMANHA)] }),
    listarOfertas: async () => ({ dados: { total_count: 1, flash_sale_list: [cobertura] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  await service.executarRecorrencias({ agoraMs: AGORA });
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1);
  assert.equal(criar[0].args[1].timeslotId, Number(AMANHA.replace(/-/g, "")));
  assert.equal(execucoesDo(repo).find((e) => e.status === "criada").dia, AMANHA);
});

test("RED falha de pré-leitura vira pulada com cooldown curto e não bloqueia o dia civil", async () => {
  let agora = AGORA;
  let falhar = true;
  const repo = criarRepositorio({ configs: [configPadrao()], agora });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
    listarOfertas: async () => {
      if (falhar) throw erroFlash("SHOPEE_INDISPONIVEL", { causa: "SHOPEE_API_TIMEOUT" });
      return { dados: { total_count: 0, flash_sale_list: [] } };
    },
  });
  const { service } = criarServico({ repo, shopee, now: () => agora });
  await service.executarRecorrencias({ agoraMs: agora });
  const pulada = execucoesDo(repo).find((e) => e.status === "pulada");
  assert.ok(pulada);
  assert.equal(pulada.erro_codigo, "LEITURA_FALHOU");

  falhar = false;
  const chamadasAntes = shopee.chamadas.length;
  agora = AGORA + 60000;
  repo.estado.agora = agora;
  const r2 = await service.executarRecorrencias({ agoraMs: agora });
  assert.equal(shopee.chamadas.length, chamadasAntes, "cooldown não pode consultar a Shopee a cada tick");
  assert.equal(r2.resumo.ignoradas, 1);

  agora = AGORA + 6 * 60000;
  repo.estado.agora = agora;
  await service.executarRecorrencias({ agoraMs: agora });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1, "depois do cooldown retenta cedo");
});

test("RED leitura vazia sem prova suspende a seleção em vez de pular em silêncio", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [] }),
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  const pulada = execucoesDo(repo).find((e) => e.status === "pulada");
  assert.ok(pulada);
  assert.equal(pulada.erro_codigo, "LEITURA_INCOMPLETA");
});

test("RED claim barra alvo novo enquanto há execução em voo de outro dia futuro", async () => {
  const repo = criarRepositorio({
    configs: [configPadrao()],
    agora: AGORA,
    execucoes: [{
      id: 40, recorrencia_id: 1, cliente_id: CLIENTE_ID, cliente_conta_id: CONTA_ID,
      shop_id: String(SHOP_ID), dia: DEPOIS_DE_AMANHA, dia_execucao: HOJE_10,
      status: "pendente", criado_em: new Date(AGORA).toISOString(),
      atualizado_em: new Date(AGORA).toISOString(),
    }],
  });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA), slotCheio(DEPOIS_DE_AMANHA)] }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  const r = await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0, "claim em voo não pode disparar POST");
  assert.equal(r.resumo.criadas, 0);
});

test("RED relê o relógio depois do claim: se o dia começou, finaliza sem POST", async () => {
  const antesDaVirada = Date.parse("2026-12-11T02:59:30Z"); // 23:59:30 BRT de 10/12
  let relogio = Date.parse("2026-12-11T03:00:01Z"); // já 11/12 no recheck
  const repo = criarRepositorio({ configs: [configPadrao()], agora: antesDaVirada });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA_11), slotCheio(DEPOIS_12)] }),
  });
  const { service } = criarServico({ repo, shopee, now: () => relogio });
  await service.executarRecorrencias({ agoraMs: antesDaVirada });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0, "nunca POSTar para dia já iniciado");
  const exec = execucoesDo(repo).find((e) => e.status === "pulada");
  assert.ok(exec);
  assert.equal(exec.erro_codigo, "DIA_JA_INICIADO");
  assert.equal(exec.dia, AMANHA_11);
});

test("RED reconciliação não transforma lista vazia futura em falhou: preserva claim", async () => {
  const janela = janelaDoDia(AMANHA, TZ);
  const repo = criarRepositorio({
    agora: AGORA,
    execucoes: [{
      id: 50, recorrencia_id: 1, cliente_id: CLIENTE_ID, cliente_conta_id: CONTA_ID,
      shop_id: String(SHOP_ID), dia: AMANHA, dia_execucao: HOJE_10,
      status: "incerta", erro_codigo: "CRIACAO_INCERTA",
      janela_inicio: janela.inicio, janela_fim: janela.fim,
      criado_em: new Date(AGORA - 120000).toISOString(),
      atualizado_em: new Date(AGORA - 120000).toISOString(),
    }],
  });
  const shopee = criarShopeeFalso({ listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }) });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  const r = await service.reconciliarPendentes({ agoraMs: AGORA });
  assert.equal(execucoesDo(repo)[0].status, "incerta");
  assert.equal(r.pendentes, 1);
  assert.equal(r.falhas, 0);
});

test("RED vigência passada incerta é preservada na auditoria e não bloqueia o próximo dia", async () => {
  const janela = janelaDoDia(AMANHA, TZ);
  const repo = criarRepositorio({
    configs: [configPadrao()],
    agora: AGORA_TARDE,
    execucoes: [{
      id: 51, recorrencia_id: 1, cliente_id: CLIENTE_ID, cliente_conta_id: CONTA_ID,
      shop_id: String(SHOP_ID), dia: AMANHA, dia_execucao: AMANHA,
      status: "incerta", erro_codigo: "CRIACAO_INCERTA",
      janela_inicio: janela.inicio, janela_fim: janela.fim,
      criado_em: new Date(AGORA_TARDE - 3600000).toISOString(),
      atualizado_em: new Date(AGORA_TARDE - 3600000).toISOString(),
    }],
  });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA_11)] }),
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA_TARDE });
  await service.executarRecorrencias({ agoraMs: AGORA_TARDE });
  assert.equal(execucoesDo(repo).find((e) => e.id === 51).status, "incerta", "claim histórico sem prova não vira falhou");
  const criada = execucoesDo(repo).find((e) => e.status === "criada" && e.dia === AMANHA_11);
  assert.ok(criada, "o alvo futuro deve progredir mesmo com a vigência passada incerta");
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1);
});

test("RED previa expõe confirmadaAoVivo só para cobertura integral futura vista na Shopee", async () => {
  const cobertura = {
    flash_sale_id: 994,
    status: 1,
    start_time: janelaDoDia(AMANHA_11, TZ).inicio,
    end_time: janelaDoDia(AMANHA_11, TZ).fim,
  };
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA_TARDE });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA_11)] }),
    listarOfertas: async () => ({ dados: { total_count: 1, flash_sale_list: [cobertura] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA_TARDE });
  const r = await service.previa(CONTA_ID, { dias: 3 });
  const dia = r.dias.find((d) => d.data === AMANHA_11);
  assert.equal(dia.confirmadaAoVivo, true);
  assert.equal(dia.status, "agendado");
  assert.ok(dia.ofertaExistente);
});

test("RED previa não confirma histórico criado e denuncia a falta de confirmação", async () => {
  const janela = janelaDoDia(AMANHA_11, TZ);
  const repo = criarRepositorio({
    configs: [configPadrao()],
    agora: AGORA_TARDE,
    execucoes: [{
      id: 60, recorrencia_id: 1, cliente_id: CLIENTE_ID, cliente_conta_id: CONTA_ID,
      shop_id: String(SHOP_ID), dia: AMANHA_11, dia_execucao: HOJE_10,
      status: "criada", flash_sale_id: "777",
      janela_inicio: janela.inicio, janela_fim: janela.fim,
      criado_em: new Date(AGORA_TARDE).toISOString(),
    }],
  });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA_11)] }),
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA_TARDE });
  const r = await service.previa(CONTA_ID, { dias: 3 });
  const dia = r.dias.find((d) => d.data === AMANHA_11);
  assert.equal(dia.confirmadaAoVivo, false);
  assert.equal(dia.motivoCodigo, "NAO_CONFIRMADA_AO_VIVO");
  assert.ok(r.avisos.some((a) => a.includes("não confirmada") || a.includes("nao confirmada")));
});

test("RED pausa depois do INSERT e antes da promoção impede POST e finaliza o pendente", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  repo.estado.pausarDepoisDoClaim = true;
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  const r = await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0, "pausa antes do CAS não pode iniciar I/O Shopee");
  assert.equal(repo.estado.configs[0].ativa, false);
  const exec = execucoesDo(repo).find((e) => e.id != null && e.dia === AMANHA);
  assert.equal(exec.status, "falhou");
  assert.equal(exec.erro_codigo, "PAUSADO_ANTES_DO_POST");
  assert.equal(r.resumo.criadas, 0);
});

test("RED promoção CAS revalida snapshot/ativa sob lock e não depende do id apenas", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  await service.executarRecorrencias({ agoraMs: AGORA });
  const promo = repo.chamadas.find((c) => c.metodo === "promoverExecucaoParaCriando");
  assert.ok(promo);
  assert.deepEqual(promo.args[1], {
    clienteContaId: CONTA_ID,
    recorrenciaId: 1,
    clienteId: CLIENTE_ID,
    shopId: String(SHOP_ID),
    snapshotId: 1,
  });
});

test("RED offset/lote repetido em lerOfertas vira leitura incompleta e impede POST", async () => {
  const agora = AGORA;
  const repo = criarRepositorio({ configs: [configPadrao()], agora });
  const repetida = {
    flash_sale_id: 900,
    status: 1,
    start_time: janelaDoDia(AMANHA, TZ).inicio,
    end_time: janelaDoDia(AMANHA, TZ).fim,
  };
  let pagina = 0;
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
    listarOfertas: async () => {
      pagina += 1;
      return { dados: { total_count: 101, flash_sale_list: [repetida] } };
    },
  });
  const { service } = criarServico({ repo, shopee, agora });
  await service.executarRecorrencias({ agoraMs: agora });
  assert.ok(pagina >= 2, "deve detectar a página repetida");
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(repo).find((e) => e.status === "pulada").erro_codigo, "LEITURA_INCOMPLETA");
});

test("RED total_count=0 sem flash_sale_list (sucesso real da Shopee) cria amanhã na ativação", async () => {
  const repo = criarRepositorio({ configs: [configPadrao({ ativa: false })], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
    listarOfertas: async () => ({ dados: { total_count: 0 } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  await service.salvarConfig(CONTA_ID, {
    baseFlashSaleId: "802063533822541", regra: { modo: "pct", valor: 50 }, excecoes: {}, ativa: true,
  });
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1, "lista ausente com total_count=0 é resposta vazia válida");
  assert.equal(criar[0].args[1].timeslotId, Number(AMANHA.replace(/-/g, "")));
});

test("RED total_count>0 sem flash_sale_list continua leitura incompleta (sem POST)", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
    listarOfertas: async () => ({ dados: { total_count: 1 } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(repo).find((e) => e.status === "pulada").erro_codigo, "LEITURA_INCOMPLETA");
});

for (const bruto of [null, "", false, "0", []]) {
  test(`RED total_count=${JSON.stringify(bruto)} sem flash_sale_list não vira sucesso vazio (sem POST)`, async () => {
    const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
    const shopee = criarShopeeFalso({
      listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
      listarOfertas: async () => ({ dados: { total_count: bruto } }),
    });
    const { service } = criarServico({ repo, shopee, agora: AGORA });
    await service.executarRecorrencias({ agoraMs: AGORA });
    assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
    assert.equal(execucoesDo(repo).find((e) => e.status === "pulada").erro_codigo, "LEITURA_INCOMPLETA");
  });
}

test("RED total_count ausente/inválido em lerOfertas vira leitura incompleta", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
    listarOfertas: async () => ({ dados: { flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  await service.executarRecorrencias({ agoraMs: AGORA });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(repo).find((e) => e.status === "pulada").erro_codigo, "LEITURA_INCOMPLETA");
});

test("RED últimos 30s antes da meia-noite: defere o tick sem presumir bloqueio", async () => {
  const agora = Date.parse("2026-12-11T02:59:45Z"); // 23:59:45 BRT de 10/12
  const repo = criarRepositorio({ configs: [configPadrao()], agora });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA_11)] }),
  });
  const { service } = criarServico({ repo, shopee, agora });
  const r = await service.executarRecorrencias({ agoraMs: agora });
  assert.equal(shopee.chamadas.length, 0, "não pode consultar/presumir amanhã sem margem");
  assert.equal(r.resumo.ignoradas, 1);
  assert.equal(r.resultados[0].motivo, "VIRADA_IMINENTE");
  assert.equal(execucoesDo(repo).length, 0);
});

test("RED lista horários pedindo AMANHÃ 00:00 (margem do client não engole o slot)", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(AMANHA)] }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  await service.executarRecorrencias({ agoraMs: AGORA });
  const chamada = shopee.chamadas.find((c) => c.metodo === "listarHorarios");
  assert.ok(chamada);
  assert.equal(chamada.args[1].startTime, seg("2026-12-09T03:00:00Z"));
});

test("RED previa com horários vazios fica pendente/LEITURA_INCOMPLETA e não escreve", async () => {
  const repo = criarRepositorio({ configs: [configPadrao()], agora: AGORA });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [] }),
    listarOfertas: async () => ({ dados: { total_count: 0, flash_sale_list: [] } }),
  });
  const { service } = criarServico({ repo, shopee, agora: AGORA });
  const r = await service.previa(CONTA_ID, { dias: 3 });
  const dia = r.dias[1];
  assert.equal(dia.status, "pendente");
  assert.equal(dia.motivoCodigo, "LEITURA_INCOMPLETA");
  assert.equal(dia.confirmadaAoVivo, false);
  assert.ok(r.avisos.some((a) => a.includes("leitura de horários incompleta")));
  const escritas = repo.chamadas.filter((c) => ["salvarConfig", "atualizarAtiva", "criarExecucao", "criarExecucaoClaim", "promoverExecucaoParaCriando", "atualizarExecucao", "registrarEvento"].includes(c.metodo));
  assert.deepEqual(escritas, []);
  assert.deepEqual(shopee.chamadas.map((c) => c.metodo).sort(), ["listarHorarios", "listarItensOferta", "listarOfertas", "obterCriteriosItens"]);
});

const ALMA_ID = 535257984221257;

function cenarioAlma({ status = "criada", obterOferta, config = {} } = {}) {
  const agora = Date.parse("2026-12-11T03:00:30Z"); // 11/12 00:00:30 BRT
  const janela12 = janelaDoDia(DEPOIS_12, TZ);
  const historico = {
    id: 80,
    recorrencia_id: 1,
    cliente_id: CLIENTE_ID,
    cliente_conta_id: CONTA_ID,
    shop_id: String(SHOP_ID),
    dia: DEPOIS_12,
    dia_execucao: AMANHA_11,
    status,
    flash_sale_id: String(ALMA_ID),
    janela_inicio: janela12.inicio,
    janela_fim: janela12.fim,
    erro_codigo: null,
    criado_em: new Date(Date.parse("2026-12-10T12:00:00Z")).toISOString(),
    atualizado_em: new Date(Date.parse("2026-12-10T12:00:00Z")).toISOString(),
  };
  const repo = criarRepositorio({ configs: [configPadrao(config)], agora, execucoes: [historico] });
  const shopee = criarShopeeFalso({
    listarHorarios: async () => ({ dados: [slotCheio(DEPOIS_12)] }),
    listarOfertas: async () => ({ dados: { total_count: 0 } }),
    obterOferta: obterOferta || (async () => {
      throw erroFlash("SHOPEE_RECUSOU", { shopeeError: "shop_flash_sale_not_exist" });
    }),
  });
  const { service } = criarServico({ repo, shopee, agora });
  return { agora, repo, shopee, service, historico };
}

test("RED Alma: histórico criado + not_exist + listagem vazia libera 12/12 e agenda no mesmo ciclo", async () => {
  const { agora, repo, shopee, service, historico } = cenarioAlma();
  await workerComServico(service, agora).dispararTick();
  const criar = shopee.chamadas.filter((c) => c.metodo === "criarOferta");
  assert.equal(criar.length, 1);
  assert.equal(criar[0].args[1].timeslotId, Number(DEPOIS_12.replace(/-/g, "")));
  const antiga = execucoesDo(repo).find((e) => e.id === historico.id);
  assert.equal(antiga.status, "excluida");
  assert.equal(antiga.erro_codigo, "OFERTA_EXCLUIDA");
  assert.equal(antiga.erro_detalhe_json.motivo, "shop_flash_sale_not_exist");
  assert.equal(antiga.erro_detalhe_json.statusAnterior, "criada");
  assert.ok(antiga.erro_detalhe_json.liberadoEm);
  const nova = execucoesDo(repo).find((e) => e.id !== historico.id && e.dia === DEPOIS_12);
  assert.ok(nova, "deve existir nova execução do dia 12/12");
  assert.equal(nova.status, "criada");
});

test("RED Alma: rate limit no detalhe mantém linha criada e não faz POST", async () => {
  const { agora, repo, shopee, service, historico } = cenarioAlma({
    obterOferta: async () => { throw erroFlash("SHOPEE_INDISPONIVEL", { shopeeError: "error_rate_limit" }); },
  });
  await service.executarRecorrencias({ agoraMs: agora });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(repo).find((e) => e.id === historico.id).status, "criada");
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "obterOferta").length, 1);
  const chamadasDetalhe = shopee.chamadas.filter((c) => c.metodo === "obterOferta").length;
  await service.executarRecorrencias({ agoraMs: agora + 60000 });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "obterOferta").length, chamadasDetalhe, "cooldown não repete detalhe");
});

test("RED Alma: detalhe OK com status 1 mantém proteção e não faz POST", async () => {
  const { agora, repo, shopee, service, historico } = cenarioAlma({
    obterOferta: async () => ({ dados: { flash_sale_id: ALMA_ID, status: 1 } }),
  });
  await service.executarRecorrencias({ agoraMs: agora });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0);
  assert.equal(execucoesDo(repo).find((e) => e.id === historico.id).status, "criada");
});

test("RED Alma: detalhe OK status 0 (deleted) libera como not_exist", async () => {
  const { agora, repo, shopee, service, historico } = cenarioAlma({
    obterOferta: async () => ({ dados: { flash_sale_id: ALMA_ID, status: 0 } }),
  });
  await service.executarRecorrencias({ agoraMs: agora });
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1);
  const antiga = execucoesDo(repo).find((e) => e.id === historico.id);
  assert.equal(antiga.status, "excluida");
  assert.equal(antiga.erro_detalhe_json.motivo, "status_0");
});

test("RED Alma: incerta/criando nunca chamam detalhe nem liberam", async () => {
  for (const status of ["incerta", "criando"]) {
    const { agora, repo, shopee, service, historico } = cenarioAlma({ status });
    await service.executarRecorrencias({ agoraMs: agora });
    assert.equal(shopee.chamadas.filter((c) => c.metodo === "obterOferta").length, 0, `${status} não pode consultar detalhe`);
    assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 0, `${status} não pode criar`);
    assert.equal(execucoesDo(repo).find((e) => e.id === historico.id).status, status);
  }
});

test("RED Alma: dois executarRecorrencias concorrentes criam exatamente uma oferta", async () => {
  const { agora, repo, shopee, service, historico } = cenarioAlma();
  const [r1, r2] = await Promise.all([
    service.executarRecorrencias({ agoraMs: agora }),
    service.executarRecorrencias({ agoraMs: agora }),
  ]);
  assert.equal(shopee.chamadas.filter((c) => c.metodo === "criarOferta").length, 1);
  assert.equal(execucoesDo(repo).find((e) => e.id === historico.id).status, "excluida");
  const criadas = execucoesDo(repo).filter((e) => e.status === "criada" && e.dia === DEPOIS_12);
  assert.equal(criadas.length, 1);
  assert.ok([r1, r2].every((r) => r && r.executado === true));
});

async function capturar(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
}
