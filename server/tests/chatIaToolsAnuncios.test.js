// server/tests/chatIaToolsAnuncios.test.js
//
// Tools de anúncios/estoque (anuncios_situacao) e de margem (margem_prejuizo)
// do Chat de IA, exercitadas pela via REAL (criarRegistro + executar), sem
// Postgres e sem rede:
//   - o pool é mockado por marcador SQL (authz/painelAcesso/chatIa);
//   - o Margin Snapshot recebe um service FAKE por injeção (deps.marginSnapshotRead).
//
// Cobre: shape por visão, NULL preservado (estoque/vendidos), contagem de
// estoque desconhecido, limite/top N, filtro de conta nos params, nenhuma
// query de escrita/DDL, isolamento da carteira, args adversariais, flag de
// margem desligada (sem chamar obterResumo), estado missing e conta obrigatória.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");
const { criarRegistro } = require("../services/chatIa/tools");
const saida = require("../services/chatIa/saida");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

// ── Mundo mockado (mesmo padrão de chatIaAutorizacao.test.js) ───────────────
const CLIENTES = {
  1: { id: 1, slug: "cli-1", nome: "Cliente Um", ativo: true },
  2: { id: 2, slug: "cli-2", nome: "Cliente Dois", ativo: true },
  4: { id: 4, slug: "cli-4", nome: "Cliente Quatro", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200, 4: 100 };
const MEMBROS = { 10: [100], 20: [200] };
const GESTOR_RESP = {};
const CONTAS = {
  101: { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja Um", external_account_id: "555", is_primary: true },
  201: { id: 201, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Loja Dois", external_account_id: "777", is_primary: true },
};

function acessaSquad(userId, clienteId) {
  return (MEMBROS[userId] || []).includes(CLIENTE_SQUAD[clienteId]);
}

// Estado dos SELECTs de anúncios (mútuável entre casos).
const estado = {
  total: 12,
  estoqueRows: [],
  desconhecido: 2,
  pausadosRows: [],
  exemplosRows: [],
};
const paramsPorMarcador = {};
const sqlLog = [];

function resetEstado() {
  estado.total = 12;
  estado.estoqueRows = [];
  estado.desconhecido = 2;
  estado.pausadosRows = [];
  estado.exemplosRows = [];
}

function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
  sqlLog.push(q);
  const marcar = (m) => { paramsPorMarcador[m] = Array.isArray(params) ? [...params] : params; };

  if (q.includes("authz:RESOLVE_CLIENTE_SLUG")) {
    const c = Object.values(CLIENTES).find((x) => x.slug === params[0]);
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:RESOLVE_CLIENTE_ID")) {
    const c = CLIENTES[Number(params[0])];
    return { rows: c ? [c] : [] };
  }
  if (q.includes("authz:CAN_ACCESS_ADMIN")) return { rows: CLIENTES[Number(params[0])] ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_INTERNAL")) return { rows: acessaSquad(Number(params[0]), Number(params[1])) ? [{ x: 1 }] : [] };
  if (q.includes("authz:CAN_ACCESS_SELLER")) return { rows: [] };
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) {
    const u = Number(params[0]); const c = Number(params[1]);
    return { rows: acessaSquad(u, c) || (GESTOR_RESP[u] || []).includes(c) ? [{ x: 1 }] : [] };
  }
  if (q.includes("authz:PORTFOLIO_ADMIN_ALL") || q.includes("painelAcesso:ADMIN_TODOS")) {
    return { rows: Object.values(CLIENTES) };
  }
  if (q.includes("authz:PORTFOLIO_INTERNAL_BY_SQUAD") || q.includes("painelAcesso:CLIENTES_DOS_SQUADS")) {
    const u = Number(params[0]);
    return { rows: Object.values(CLIENTES).filter((c) => acessaSquad(u, c.id)) };
  }
  if (q.includes("painelAcesso:CLIENTES_GESTOR")) {
    const u = Number(params[0]);
    return { rows: (GESTOR_RESP[u] || []).map((id) => CLIENTES[id]) };
  }
  if (q.includes("painelAcesso:SQUADS_DO_USUARIO")) {
    const u = Number(params[0]);
    return { rows: (MEMBROS[u] || []).map((id) => ({ id, nome: `S${id}`, slug: `s${id}`, funcao: "gestor" })) };
  }
  if (q.includes("chatIa:CONTAS_MELI_DO_CLIENTE")) {
    const cid = Number(params[0]);
    return { rows: Object.values(CONTAS).filter((c) => c.cliente_id === cid && c.marketplace === "meli") };
  }
  if (q.includes("chatIa:CONTA_POR_ID")) {
    const c = CONTAS[Number(params[0])];
    return { rows: c ? [c] : [] };
  }

  // ── SELECTs do anunciosReader ──
  if (q.includes("chatIa:ANUNCIOS_RESUMO")) {
    marcar("chatIa:ANUNCIOS_RESUMO");
    if (!estado.total) {
      return { rows: [{ total: 0, ativos: 0, pausados: 0, encerrados: 0, full: 0, sem_sku: 0, fotos_insuficientes: 0, score_baixo: 0, ultima_sync: null, sinc_mais_antiga: null }] };
    }
    return { rows: [{
      total: 12, ativos: 8, pausados: 3, encerrados: 1, full: 2, sem_sku: 4,
      fotos_insuficientes: 2, score_baixo: 5,
      ultima_sync: "2026-12-01T10:00:00.000Z", sinc_mais_antiga: "2026-11-01T10:00:00.000Z",
    }] };
  }
  if (q.includes("chatIa:ANUNCIOS_ESTOQUE_BAIXO")) {
    marcar("chatIa:ANUNCIOS_ESTOQUE_BAIXO");
    const limite = Number(params[params.length - 1]) || 15;
    return { rows: estado.estoqueRows.slice(0, limite) };
  }
  if (q.includes("chatIa:ANUNCIOS_ESTOQUE_DESCONHECIDO")) {
    marcar("chatIa:ANUNCIOS_ESTOQUE_DESCONHECIDO");
    return { rows: [{ total: estado.desconhecido }] };
  }
  if (q.includes("chatIa:ANUNCIOS_PAUSADOS_MOTIVO")) {
    marcar("chatIa:ANUNCIOS_PAUSADOS_MOTIVO");
    return { rows: estado.pausadosRows };
  }
  if (q.includes("chatIa:ANUNCIOS_PAUSADOS_EXEMPLOS")) {
    marcar("chatIa:ANUNCIOS_PAUSADOS_EXEMPLOS");
    return { rows: estado.exemplosRows };
  }
  return { rows: [] };
}

const gestorA = { id: 10, role: "membro" };
const gestorB = { id: 20, role: "user" };

function leuAnuncios() {
  return sqlLog.some((q) => q.includes("chatIa:ANUNCIOS_"));
}
function resetLog() {
  sqlLog.length = 0;
  for (const k of Object.keys(paramsPorMarcador)) delete paramsPorMarcador[k];
}

// ── Margin Snapshot fake ────────────────────────────────────────────────────
const MARgem_ITENS = [
  {
    itemId: "MLB9", titulo: "Produto Prejuizo", sku: "SKU9", status: "LOSS",
    confidence: "CONFIAVEL", problema: "Margem negativa",
    margin: { projected: { marginPercent: -12.5, profit: -8.5 } },
    projected: { margin: -0.125, profit: -8.5, confianca: "CONFIAVEL", limiteInferior: false, rebate: null },
    snapshot: { calculatedAt: "2026-12-02T09:00:00.000Z", refreshStatus: "fresh" },
    fields: { segredo: "nao pode sair" },
    projectedVsRealized: { x: 1 },
    diagnostico: { y: 2 },
    realized: { z: 3 },
  },
  {
    itemId: "MLB10", titulo: "Produto Baixa Margem", sku: null, status: "LOW_MARGIN",
    problema: null,
    margin: { projected: { marginPercent: 2.25 } },
    projected: { margin: 0.0225, profit: 1.1, confianca: "ESTIMADA", limiteInferior: true, rebate: 0.5 },
    snapshot: { calculatedAt: "2026-12-02T09:00:00.000Z", refreshStatus: "stale" },
  },
  {
    itemId: "MLB11", titulo: "Produto Três", sku: "SKU11", status: "LOSS",
    problema: "Preço abaixo do custo",
    margin: { projected: { marginPercent: -3 } },
    projected: { margin: -0.03, profit: -1, confianca: "CONFIAVEL", limiteInferior: false, rebate: null },
    snapshot: { calculatedAt: "2026-12-02T09:00:00.000Z", refreshStatus: "fresh" },
  },
];

function criarMarginFake() {
  return {
    habilitado: true,
    estado: "ready",
    resumoChamadas: 0,
    listarChamadas: [],
    async leituraHabilitada() { return this.habilitado; },
    async obterResumo(params) {
      this.resumoChamadas += 1;
      if (this.estado === "missing") {
        return {
          ok: true, habilitado: true, modo: "snapshot", estado: "missing",
          snapshot: { totalItens: null, ultimoCalculoEm: null, foraDoCatalogo: null },
          kpis: null, acao: "refresh",
        };
      }
      return {
        ok: true, habilitado: true, modo: "snapshot", estado: "ready",
        snapshot: { totalItens: 10, ultimoCalculoEm: "2026-12-02T09:00:00.000Z", foraDoCatalogo: 0 },
        kpis: {
          total: 10,
          porStatus: { HEALTHY: 5, LOW_MARGIN: 2, LOSS: 2, UNVALIDATED: 1, SUSPECT_DATA: 1, RECONCILING: 0 },
          anuncios: { ativos: 8, pausados: 2 },
          comMargem: 8, margemIncompleta: 2,
          lcPrejuizo: -15.5,
          limiteInferior: { total: 1, LOSS: 1, LOW_MARGIN: 0 },
        },
      };
    },
    async listarItens(params) {
      this.listarChamadas.push({ ...params });
      return {
        ok: true, estado: this.estado,
        paginacao: { page: 1, limit: params.limit, total: MARgem_ITENS.length, totalPaginas: 1 },
        itens: MARgem_ITENS.slice(0, params.limit),
        ultimoCalculoEm: "2026-12-02T09:00:00.000Z",
      };
    },
  };
}

const reg = criarRegistro([
  require("../services/chatIa/tools/anuncios.js"),
  require("../services/chatIa/tools/margem.js"),
]);

async function run() {
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  try {
    // ── registro ──
    ok("registra anuncios_situacao e margem_prejuizo",
      JSON.stringify(reg.nomes().sort()) === JSON.stringify(["anuncios_situacao", "margem_prejuizo"]));

    // ═══════════════════ anuncios_situacao — resumo ═══════════════════
    resetEstado();
    resetLog();
    {
      const r = await reg.executar("anuncios_situacao", { cliente: "cli-1", visao: "resumo" }, { user: gestorA }, {});
      ok("resumo: ok", r.ok === true);
      ok("resumo: visão", r.saida.visao === "resumo");
      ok("resumo: escopo conta", r.saida.escopo === "conta");
      ok("resumo: conta índice/nome, sem id", r.saida.conta.indice === 1 && r.saida.conta.nome === "Loja Um" && !("id" in r.saida.conta));
      {
        const txt = JSON.stringify(r.saida);
        ok("resumo: saída não vaza id de conta/external/cliente", !txt.includes("101") && !txt.includes("555")
          && !txt.includes("externalAccountId") && !txt.includes("external_account_id") && !/"cliente_id"|"user_id"/.test(txt));
      }
      ok("resumo: total/ativos/pausados/encerrados", r.saida.total === 12 && r.saida.ativos === 8 && r.saida.pausados === 3 && r.saida.encerrados === 1);
      ok("resumo: outros = total - ativos - pausados - encerrados", r.saida.outros === 0);
      ok("resumo: full/semSku/fotos/score", r.saida.full === 2 && r.saida.semSku === 4 && r.saida.fotosInsuficientes === 2 && r.saida.scoreBaixo === 5);
      ok("resumo: frescor MAX/MIN", r.saida.frescor.ultimaSync === "2026-12-01T10:00:00.000Z" && r.saida.frescor.sincMaisAntiga === "2026-11-01T10:00:00.000Z");
      ok("resumo: aviso de frescor", r.saida.avisos.some((a) => /último sync/i.test(a)));
      ok("resumo: saída ≤ 8000 bytes", saida.bytesJson(r.saida) <= 8000);
      // filtro de conta presente nos params: [clienteId, contaId]
      ok("resumo: params com cliente e conta", JSON.stringify(paramsPorMarcador["chatIa:ANUNCIOS_RESUMO"]) === JSON.stringify([1, 101]));
      ok("resumo: query do reader é SELECT e sem DDL/DML",
        !sqlLog.some((q) => q.includes("chatIa:ANUNCIOS_") && /\b(CREATE|ALTER|INSERT|UPDATE|DELETE)\b/i.test(q)));
    }

    // Cliente sem conta meli → escopo cliente_sem_conta, filtra só cliente_id.
    {
      resetLog();
      const r = await reg.executar("anuncios_situacao", { cliente: "cli-4", visao: "resumo" }, { user: gestorA }, {});
      ok("sem conta: escopo cliente_sem_conta e conta null", r.ok === true && r.saida.escopo === "cliente_sem_conta" && r.saida.conta === null);
      ok("sem conta: params só com cliente_id", JSON.stringify(paramsPorMarcador["chatIa:ANUNCIOS_RESUMO"]) === JSON.stringify([4]));
    }

    // ═══════════════════ anuncios_situacao — estoque_baixo ═══════════════════
    resetEstado();
    estado.estoqueRows = [
      { item_id: "MLB1", titulo: "Produto Um", sku: "SKU1", estoque: 0, status: "active", sub_status: "out_of_stock", is_full: true, vendidos: 100, last_synced_at: "2026-12-01T10:00:00.000Z", total_no_criterio: 3, sem_estoque: 1 },
      { item_id: "MLB2", titulo: "Produto Dois", sku: null, estoque: null, status: "paused", sub_status: null, is_full: false, vendidos: null, last_synced_at: null, total_no_criterio: 3, sem_estoque: 1 },
    ];
    {
      resetLog();
      const r = await reg.executar("anuncios_situacao", { cliente: "cli-1", visao: "estoque_baixo", limiar: 5, limite: 1 }, { user: gestorA }, {});
      ok("estoque: ok", r.ok === true && r.saida.visao === "estoque_baixo");
      ok("estoque: limite 1 respeitado", r.saida.anuncios.length === 1);
      ok("estoque: totalNoCriterio/semEstoque", r.saida.totalNoCriterio === 3 && r.saida.semEstoque === 1);
      ok("estoque: desconhecido contado à parte", r.saida.estoqueDesconhecido === 2);
      ok("estoque: filtro de conta nos params", paramsPorMarcador["chatIa:ANUNCIOS_ESTOQUE_BAIXO"][0] === 1 && paramsPorMarcador["chatIa:ANUNCIOS_ESTOQUE_BAIXO"][1] === 101);
      ok("estoque: limiar/limite nos params", paramsPorMarcador["chatIa:ANUNCIOS_ESTOQUE_BAIXO"][2] === 5 && paramsPorMarcador["chatIa:ANUNCIOS_ESTOQUE_BAIXO"][3] === 1);
      ok("estoque: desconhecido também filtra a conta", JSON.stringify(paramsPorMarcador["chatIa:ANUNCIOS_ESTOQUE_DESCONHECIDO"]) === JSON.stringify([1, 101]));
      ok("estoque: shape do item", JSON.stringify(Object.keys(r.saida.anuncios[0]).sort()) === JSON.stringify(
        ["estoque", "full", "itemId", "sku", "status", "subStatus", "titulo", "ultimaSync", "vendidosTotal"]));
    }
    {
      resetLog();
      const r = await reg.executar("anuncios_situacao", { cliente: "cli-1", visao: "estoque_baixo", limiar: 5, limite: 15 }, { user: gestorA }, {});
      const comNull = r.saida.anuncios.find((a) => a.itemId === "MLB2");
      ok("estoque: NULL preservado (não vira 0)", comNull && comNull.estoque === null);
      ok("estoque: vendidos NULL preservado", comNull && comNull.vendidosTotal === null);
      ok("estoque: vendidosTotal vitalício avisado", r.saida.avisos.some((a) => /vitalício/i.test(a)));
    }

    // ═══════════════════ anuncios_situacao — pausados_por_motivo ═══════════════════
    resetEstado();
    estado.pausadosRows = [
      { motivo: "out_of_stock", total: 3 },
      { motivo: "(sem motivo)", total: 1 },
    ];
    estado.exemplosRows = [
      { motivo: "out_of_stock", item_id: "MLB1", titulo: "Produto Um" },
      { motivo: "out_of_stock", item_id: "MLB3", titulo: "Produto Três" },
      { motivo: "out_of_stock", item_id: "MLB5", titulo: "Produto Cinco" },
      { motivo: "(sem motivo)", item_id: "MLB4", titulo: "Produto Quatro" },
    ];
    {
      resetLog();
      const r = await reg.executar("anuncios_situacao", { cliente: "cli-1", visao: "pausados_por_motivo" }, { user: gestorA }, {});
      ok("pausados: ok", r.ok === true && r.saida.visao === "pausados_por_motivo");
      ok("pausados: 2 motivos", Array.isArray(r.saida.motivos) && r.saida.motivos.length === 2);
      ok("pausados: motivo e total", r.saida.motivos[0].subStatus === "out_of_stock" && r.saida.motivos[0].total === 3);
      ok("pausados: até 2 exemplos por motivo", r.saida.motivos[0].exemplos.length === 2);
      ok("pausados: shape do exemplo", Object.keys(r.saida.motivos[0].exemplos[0]).sort().join(",") === "itemId,titulo");
      ok("pausados: texto cru (sem motivo) mantido", r.saida.motivos[1].subStatus === "(sem motivo)");
      ok("pausados: aviso de múltiplos motivos", r.saida.avisos.some((a) => /vírgula/i.test(a)));
      ok("pausados: filtro de conta nos params", JSON.stringify(paramsPorMarcador["chatIa:ANUNCIOS_PAUSADOS_MOTIVO"]) === JSON.stringify([1, 101]));
      ok("pausados: exemplos com conta e limite", paramsPorMarcador["chatIa:ANUNCIOS_PAUSADOS_EXEMPLOS"][0] === 1 && paramsPorMarcador["chatIa:ANUNCIOS_PAUSADOS_EXEMPLOS"][1] === 101 && paramsPorMarcador["chatIa:ANUNCIOS_PAUSADOS_EXEMPLOS"][2] === 2);
    }

    // ═══════════════════ anuncios_situacao — sem catálogo ═══════════════════
    resetEstado();
    estado.total = 0;
    {
      const r = await reg.executar("anuncios_situacao", { cliente: "cli-1", visao: "resumo" }, { user: gestorA }, {});
      ok("sem catálogo: disponivel:false", r.ok === true && r.saida.disponivel === false);
      ok("sem catálogo: motivo", r.saida.motivo === "Catálogo ainda não sincronizado.");
    }
    resetEstado();

    // ═══════════════════ anuncios_situacao — negacões ═══════════════════
    {
      resetLog();
      const r = await reg.executar("anuncios_situacao", { cliente: "cli-2", visao: "resumo" }, { user: gestorA }, {});
      ok("anuncios: cliente de outro gestor → CLIENTE_FORA_DA_CARTEIRA", r.ok === false && r.saida.erro === "CLIENTE_FORA_DA_CARTEIRA");
      ok("anuncios: negação não faz SELECT de anúncios", !leuAnuncios());
    }
    {
      resetLog();
      const r = await reg.executar("anuncios_situacao", { cliente: "cli-1", visao: "resumo", userId: 20 }, { user: gestorA }, {});
      ok("anuncios: arg userId adversarial → ARGUMENTOS_INVALIDOS", r.ok === false && r.saida.erro === "ARGUMENTOS_INVALIDOS");
      ok("anuncios: args inválidos não fazem SELECT de anúncios", !leuAnuncios());
    }

    // ═══════════════════ margem_prejuizo ═══════════════════
    const margin = criarMarginFake();
    const depsMargem = { marginSnapshotRead: margin };
    {
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", limite: 10 }, { user: gestorA }, depsMargem);
      ok("margem: ok", r.ok === true);
      ok("margem: escopo conta e índice, sem id", r.saida.escopo === "conta" && r.saida.conta.indice === 1 && !("id" in r.saida.conta));
      ok("margem: estado ready", r.saida.estado === "ready");
      ok("margem: totalLoss do KPI", r.saida.totalLoss === 2);
      ok("margem: lcPrejuizo", r.saida.lcPrejuizo === -15.5);
      ok("margem: limiteInferior normalizado", r.saida.limiteInferior && r.saida.limiteInferior.total === 1 && r.saida.limiteInferior.LOSS === 1);
      ok("margem: SUSPECT_DATA/UNVALIDATED à parte", r.saida.suspeitos.SUSPECT_DATA === 1 && r.saida.suspeitos.UNVALIDATED === 1);
      ok("margem: aviso PROJETADA obrigatório", r.saida.avisos.some((a) => /PROJETADA/i.test(a)));
      ok("margem: aviso de dado suspeito não é prejuízo", r.saida.avisos.some((a) => /NÃO prejuízo/i.test(a)));
      ok("margem: frescor do snapshot", r.saida.frescor.ultimoCalculoEm === "2026-12-02T09:00:00.000Z" && r.saida.frescor.fonte === "snapshot");
      ok("margem: saída ≤ 8000 bytes", saida.bytesJson(r.saida) <= 8000);

      const chamada = margin.listarChamadas[margin.listarChamadas.length - 1];
      ok("margem: lista com ordenacao worklist, page 1, limit 10", chamada.ordenacao === "worklist" && chamada.page === 1 && chamada.limit === 10);
      ok("margem: status LOSS e statusAnuncio active", chamada.status === "LOSS" && chamada.statusAnuncio === "active");
      ok("margem: conta nos params", chamada.clienteContaId === 101 && chamada.clienteSlug === "cli-1");

      const item = r.saida.itens[0];
      ok("margem: whitelist do item", Object.keys(item).sort().join(",") === "itemId,precoVigente,problema,projetada,realizada,sku,snapshot,status,statusAnuncio,titulo");
      ok("margem: whitelist de projetada", Object.keys(item.projetada).sort().join(",") === "confianca,limiteInferior,lucroUnidade,margemPercent");
      ok("margem: whitelist de snapshot", Object.keys(item.snapshot).sort().join(",") === "calculatedAt,refreshStatus");
      ok("margem: projetada marginPercent e lucroUnidade", item.projetada.margemPercent === -12.5 && item.projetada.lucroUnidade === -8.5);
      ok("margem: realizada ausente no fake antigo vira null", item.realizada === null);
      ok("margem: corta fields/projectedVsRealized/diagnostico/realized",
        !JSON.stringify(r.saida).includes("segredo") && !("fields" in item) && !("projectedVsRealized" in item) && !("diagnostico" in item) && !("realized" in item));
    }
    {
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", status: "LOSS_E_LOW_MARGIN", statusAnuncio: "todos" }, { user: gestorA }, depsMargem);
      const chamada = margin.listarChamadas[margin.listarChamadas.length - 1];
      ok("margem: LOSS_E_LOW_MARGIN vira LOSS,LOW_MARGIN", chamada.status === "LOSS,LOW_MARGIN" && r.saida.status === "LOSS_E_LOW_MARGIN");
      ok("margem: statusAnuncio todos é omitido", chamada.statusAnuncio === undefined);
    }
    {
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", statusAnuncio: "paused", limite: 1 }, { user: gestorA }, depsMargem);
      const chamada = margin.listarChamadas[margin.listarChamadas.length - 1];
      ok("margem: statusAnuncio paused repassado", chamada.statusAnuncio === "paused");
      ok("margem: limite 1 respeitado", r.saida.itens.length === 1);
    }
    {
      margin.habilitado = false;
      margin.resumoChamadas = 0;
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1" }, { user: gestorA }, depsMargem);
      ok("margem: flag desligada → disponivel:false", r.ok === true && r.saida.disponivel === false);
      ok("margem: flag desligada NÃO chama obterResumo", margin.resumoChamadas === 0);
      margin.habilitado = true;
    }
    {
      margin.estado = "missing";
      const antes = margin.listarChamadas.length;
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1" }, { user: gestorA }, depsMargem);
      ok("margem: missing → disponivel:false", r.ok === true && r.saida.disponivel === false);
      ok("margem: missing diz 'não calculada' (não 0 prejuízos)", /não calculada/i.test(r.saida.motivo));
      ok("margem: missing NÃO chama listarItens", margin.listarChamadas.length === antes);
      margin.estado = "ready";
    }
    {
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-4" }, { user: gestorA }, depsMargem);
      ok("margem: cliente sem conta meli → CLIENTE_SEM_CONTA_MELI", r.ok === false && r.saida.erro === "CLIENTE_SEM_CONTA_MELI");
    }
    {
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-2" }, { user: gestorA }, depsMargem);
      ok("margem: cliente de outro gestor → CLIENTE_FORA_DA_CARTEIRA", r.ok === false && r.saida.erro === "CLIENTE_FORA_DA_CARTEIRA");
    }
    {
      const r = await reg.executar("margem_prejuizo", { cliente: "cli-1", userId: 20 }, { user: gestorA }, depsMargem);
      ok("margem: arg userId adversarial → ARGUMENTOS_INVALIDOS", r.ok === false && r.saida.erro === "ARGUMENTOS_INVALIDOS");
    }

    // Nenhuma query de anúncios usou DDL/DML em todo o teste.
    ok("nenhuma query de anúncios contém CREATE/ALTER/INSERT/UPDATE/DELETE",
      !sqlLog.some((q) => q.includes("chatIa:ANUNCIOS_") && /\b(CREATE|ALTER|INSERT|UPDATE|DELETE)\b/i.test(q)));

    console.log(`\nchatIaToolsAnuncios: ${checks} checks ok`);
  } finally {
    pool.query = original;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
