// server/tests/chatIaVendasPrejuizo.test.js
//
// Tool `vendas_prejuizo` do Chat de IA, exercitada pela via REAL
// (criarRegistro + executar), sem Postgres e sem rede:
//   - o pool é mockado por marcador SQL (authz/painelAcesso/chatIa);
//   - vendas recebem `carregarVendasHibrido` FAKE + `agora` fixo
//     (2026-12-03 15:00 de São Paulo).
//
// Cobre: prejuízo escondido entre centenas de pedidos, período cruzando
// meses, paginação estável, resultado null, cancelados, LIVE provisório x
// incompleto, dia sem fonte, fallback ao vivo, parcial, item negativo em
// pedido positivo, resultado 0, teto de 7,5 KB (10 linhas + 366 dias com
// sem_dado), saída sem dado pessoal/id interno, UMA carga por chamada e
// validação do período. Nunca carrega pedido real.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";
process.env.SQUADS_ENFORCEMENT = "on";

const assert = require("assert");
const pool = require("../config/database");
const { criarRegistro } = require("../services/chatIa/tools");
const saida = require("../services/chatIa/saida");
const { internos: invendas } = require("../services/chatIa/tools/vendas");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }

// ── Mundo mockado (mesmo padrão de chatIaToolsVendas.test.js) ───────────────
const CLIENTES = {
  1: { id: 1, slug: "cli-1", nome: "Cliente Um", ativo: true },
  2: { id: 2, slug: "cli-2", nome: "Cliente Dois", ativo: true },
};
const CLIENTE_SQUAD = { 1: 100, 2: 200 };
const MEMBROS = { 10: [100], 20: [200] };
const CONTAS = {
  101: { id: 101, cliente_id: 1, marketplace: "meli", ativo: true, nome: "Loja Um", external_account_id: "555", is_primary: true },
  102: { id: 102, cliente_id: 1, marketplace: "meli", ativo: false, nome: "Loja Um antiga", external_account_id: "556", is_primary: false },
  201: { id: 201, cliente_id: 2, marketplace: "meli", ativo: true, nome: "Loja Dois", external_account_id: "777", is_primary: true },
};

function acessaSquad(userId, clienteId) {
  return (MEMBROS[userId] || []).includes(CLIENTE_SQUAD[clienteId]);
}

function mock(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ");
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
  if (q.includes("authz:PORTFOLIO_ADMIN_ALL") || q.includes("painelAcesso:ADMIN_TODOS")) {
    return { rows: Object.values(CLIENTES) };
  }
  if (q.includes("authz:PORTFOLIO_INTERNAL_BY_SQUAD") || q.includes("painelAcesso:CLIENTES_DOS_SQUADS")) {
    const u = Number(params[0]);
    return { rows: Object.values(CLIENTES).filter((c) => acessaSquad(u, c.id)) };
  }
  if (q.includes("painelAcesso:PODE_VER_CLIENTE")) {
    const u = Number(params[0]); const c = Number(params[1]);
    return { rows: acessaSquad(u, c) ? [{ x: 1 }] : [] };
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
  if (q.includes("painelAcesso:")) return { rows: [] };
  return { rows: [] };
}

const gestorA = { id: 10, role: "membro" };

// ── Vendas híbridas FAKE ────────────────────────────────────────────────────
const HOJE = "2026-12-03";
const AGORA = "2026-12-03T18:00:00.000Z"; // 15:00 em São Paulo

function pedido({
  data,
  pedidoId,
  packId = null,
  mlb = "MLB-001",
  sku = "SKU-001",
  titulo = "Produto Teste",
  valor = 100,
  resultado = 10,
  fonte = "central",
  confianca = "confiavel",
  custoStatus = "real",
  status = "pago",
  entraNoResultado = true,
  multiItem = false,
  itens = [],
  liveQualidade = null,
  produto = null,
}) {
  return {
    pedidoId,
    packId,
    data,
    status,
    entraNoResultado,
    mlb,
    sku,
    produto: produto || { mlb, sku, titulo },
    valor,
    resultado,
    confianca,
    custoStatus,
    multiItem,
    qtdItens: itens.length || 1,
    itens,
    fonte,
    ...(liveQualidade ? { liveQualidade } : {}),
  };
}

function listarDias(de, ate) {
  const dias = [];
  for (let t = Date.parse(`${de}T00:00:00Z`); t <= Date.parse(`${ate}T00:00:00Z`); t += 86400000) {
    dias.push(new Date(t).toISOString().slice(0, 10));
  }
  return dias;
}

function mapaDias(de, ate, fonte) {
  return Object.fromEntries(listarDias(de, ate).map((dia) => [dia, fonte]));
}

function faixa(diasPorFonte, fonte) {
  const daFonte = Object.keys(diasPorFonte || {}).filter((dia) => diasPorFonte[dia] === fonte).sort();
  if (!daFonte.length) return null;
  return { de: daFonte[0], ate: daFonte[daFonte.length - 1], dias: daFonte.length };
}

function faixaLista(lista) {
  const dias = [...new Set(lista)].sort();
  if (!dias.length) return null;
  return { de: dias[0], ate: dias[dias.length - 1], dias: dias.length };
}

function montarCarga({
  de,
  ate,
  diasPorFonte,
  pedidos = [],
  semDado = [],
  live = null,
  incompleto = false,
  incompletoLive = false,
  motivoIncompleto = null,
  falhasOficiais = null,
  fallbackBloqueado = null,
  leituraTruncada = false,
  coberturaNaoComprovada = undefined,
  completudeOficial = undefined,
}) {
  const diasComLive = [...new Set(pedidos.filter((p) => p.fonte === "central_live" && p.data).map((p) => p.data))].sort();
  const fontes = {
    central: faixa(diasPorFonte, "central"),
    central_live: faixaLista(diasComLive) || faixa(diasPorFonte, "central_live"),
    ao_vivo: faixa(diasPorFonte, "ao_vivo"),
    sem_dado: semDado,
  };
  return {
    de,
    ate,
    pedidos,
    produtosCatalogo: {},
    diasPorFonte,
    fontes,
    lucroDisponivel: fontes.central,
    parcial_hoje: ate === HOJE,
    incompleto,
    motivoIncompleto,
    incompletoLive,
    motivoIncompletoLive: incompletoLive ? "pedidos LIVE sem resultado fechado" : null,
    diasComLive,
    live: live || {
      disponivel: true,
      pedidosLive: 0,
      alteracoesRecentes: 0,
      incorporadosForaDoRecorte: 0,
      // varredura posterior aos dias LIVE padrão dos fixtures (hoje 2026-12-03)
      ultimaAtualizacao: "2026-12-03T11:55:00.000Z",
      ultimoPedidoEm: null,
      coberturaIncompleta: false,
    },
    ...(falhasOficiais ? { falhasOficiais } : {}),
    ...(fallbackBloqueado ? { fallbackBloqueado } : {}),
    leituraTruncada,
    ...(coberturaNaoComprovada !== undefined ? { coberturaNaoComprovada } : {}),
    ...(completudeOficial !== undefined ? { completudeOficial } : {}),
    frescor: {
      consultadoEm: AGORA,
      centralPublicadoEm: fontes.central ? "2026-12-03T11:00:00.000Z" : null,
      aoVivoConsultadoEm: fontes.ao_vivo ? AGORA : null,
      liveAtualizadoEm: fontes.central_live ? "2026-12-03T11:55:00.000Z" : null,
      importIds: fontes.central ? [77] : [],
    },
  };
}

function criarDeps(carga) {
  const calls = [];
  const deps = {
    agora: () => AGORA,
    async carregarVendasHibrido(opts, depsRecebido) {
      calls.push({ ...opts });
      return typeof carga === "function" ? carga(opts) : carga;
    },
  };
  return { calls, deps };
}

const reg = criarRegistro([require("../services/chatIa/tools/vendasPrejuizo")]);

async function executarTool(args, carga) {
  const { calls, deps } = criarDeps(carga);
  const r = await reg.executar("vendas_prejuizo", { cliente: "cli-1", ...args }, { user: gestorA }, deps);
  return { r, calls };
}

function gerarPedidosPositivos(qtd, de, ate) {
  const dias = listarDias(de, ate);
  const lista = [];
  for (let i = 0; i < qtd; i += 1) {
    const produto = i % 40;
    lista.push(pedido({
      data: dias[i % dias.length],
      pedidoId: `P-${String(i).padStart(4, "0")}`,
      mlb: `MLB-${String(produto).padStart(3, "0")}`,
      sku: `SKU-${String(produto).padStart(3, "0")}`,
      titulo: `Produto ${produto}`,
      valor: 100,
      resultado: 5 + (i % 10),
    }));
  }
  return lista;
}

function temZeroNegativo(valor) {
  if (typeof valor === "number") return Object.is(valor, -0);
  if (Array.isArray(valor)) return valor.some(temZeroNegativo);
  if (valor && typeof valor === "object") return Object.values(valor).some(temZeroNegativo);
  return false;
}

async function run() {
  const original = pool.query;
  pool.query = async (sql, params) => mock(sql, params);
  try {
    // ── registro e definição ──
    ok("registra a tool vendas_prejuizo", JSON.stringify(reg.nomes()) === JSON.stringify(["vendas_prejuizo"]));
    {
      const def = reg.obter("vendas_prejuizo");
      ok("escopo cliente e schema com page/required/additionalProperties", def.escopo === "cliente"
        && def.schema.additionalProperties === false
        && def.schema.properties.page.type === "integer"
        && JSON.stringify(def.schema.required) === JSON.stringify(["cliente", "de", "ate"]));
      ok("descrição cita análise completa, paginação e margem_prejuizo",
        /TODOS/.test(def.descricao) && /prejuízo/i.test(def.descricao) && /pagina/i.test(def.descricao)
        && def.descricao.includes("analiseCompleta") && def.descricao.includes("margem_prejuizo"));
    }

    // ── 1) prejuízo ÚNICO escondido entre 400 pedidos de 40 produtos ──
    {
      const de = "2026-11-27";
      const ate = HOJE;
      const pedidos = gerarPedidosPositivos(400, de, ate);
      pedidos.push(pedido({
        data: "2026-11-30",
        pedidoId: "P-PREJ",
        packId: "PACK-9",
        mlb: "MLB-033",
        sku: "SKU-033",
        titulo: "Produto 33",
        valor: 80,
        resultado: -12.34,
        multiItem: true,
      }));
      const carga = montarCarga({ de, ate, diasPorFonte: mapaDias(de, ate, "central"), pedidos });
      const { r } = await executarTool({ de, ate }, carga);
      ok("1: ok", r.ok === true);
      ok("1: comPrejuizo 1 e analisados 401", r.saida.totais.comPrejuizo === 1
        && r.saida.totais.analisados === 401 && r.saida.totais.pedidosValidos === 401);
      ok("1: prejuízo total/oficial -12.34 e provisório 0", r.saida.totais.prejuizoTotal === -12.34
        && r.saida.totais.prejuizoOficial === -12.34 && r.saida.totais.prejuizoProvisorio === 0);
      ok("1: única linha na página 1 com campos whitelisted", r.saida.lista.length === 1
        && r.saida.lista[0].pedidoId === "P-PREJ" && r.saida.lista[0].resultado === -12.34
        && r.saida.lista[0].data === "2026-11-30" && r.saida.lista[0].packId === "PACK-9"
        && r.saida.lista[0].mlb === "MLB-033" && r.saida.lista[0].titulo === "Produto 33"
        && r.saida.lista[0].sku === "SKU-033" && r.saida.lista[0].multiItem === true
        && r.saida.lista[0].valor === 80 && r.saida.lista[0].provisorio === false
        && r.saida.lista[0].parcial === false
        && JSON.stringify(Object.keys(r.saida.lista[0]).sort()) === JSON.stringify([
          "data", "mlb", "multiItem", "packId", "parcial", "pedidoId", "provisorio", "resultado", "sku", "titulo", "valor",
        ]));
      ok("1: análise completa, sem motivos", r.saida.cobertura.analiseCompleta === true && r.saida.cobertura.motivos.length === 0);
      ok("1: conclusão literal (período termina hoje)", r.saida.conclusao === "1 venda(s) com prejuízo entre 401 analisada(s) de 401 venda(s) válida(s) no período. Hoje ainda está em andamento.");
      ok("1: conta pública sem id interno", JSON.stringify(r.saida.conta) === JSON.stringify({ indice: 1, nome: "Loja Um" }));
      ok("1: paginação 1 de 1", JSON.stringify(r.saida.paginacao) === JSON.stringify({ page: 1, porPagina: 10, total: 1, totalPaginas: 1 }));
      ok("1: saída ≤ 7500 bytes", saida.bytesJson(r.saida) <= 7500 && r.saida.truncado !== true);
    }

    // ── 2) período cruzando meses: prejuízos em out, nov e dez ──
    {
      const de = "2026-10-25";
      const ate = HOJE;
      const pedidos = [
        ...gerarPedidosPositivos(20, de, ate),
        pedido({ data: "2026-10-26", pedidoId: "M-OUT", resultado: -10 }),
        pedido({ data: "2026-11-15", pedidoId: "M-NOV", resultado: -20 }),
        pedido({ data: "2026-12-02", pedidoId: "M-DEZ", resultado: -30 }),
      ];
      const carga = montarCarga({ de, ate, diasPorFonte: mapaDias(de, ate, "central"), pedidos });
      const { r } = await executarTool({ de, ate }, carga);
      ok("2: ok e 3 prejuízos contados", r.ok === true && r.saida.totais.comPrejuizo === 3);
      ok("2: prejuízo total -60 entre out/nov/dez", r.saida.totais.prejuizoTotal === -60);
      ok("2: lista ordenada pior→melhor atravessando meses", r.saida.lista.map((l) => l.pedidoId).join(",") === "M-DEZ,M-NOV,M-OUT");
      ok("2: analisados e válidos = 23", r.saida.totais.analisados === 23 && r.saida.totais.pedidosValidos === 23);
    }

    // ── 3) paginação: 23 prejuízos em 3 páginas estáveis ──
    {
      const de = "2026-11-27";
      const ate = HOJE;
      const dias = listarDias(de, ate);
      const pedidos = [];
      for (let i = 0; i < 23; i += 1) {
        pedidos.push(pedido({
          data: dias[i % dias.length],
          pedidoId: `PG-${String(i).padStart(2, "0")}`,
          resultado: -(1 + (i % 5)),
        }));
      }
      const carga = montarCarga({ de, ate, diasPorFonte: mapaDias(de, ate, "central"), pedidos });
      const esperado = pedidos
        .map((p) => ({ id: p.pedidoId, resultado: p.resultado, data: p.data }))
        .sort((a, b) => {
          if (a.resultado !== b.resultado) return a.resultado - b.resultado;
          if (a.data !== b.data) return a.data < b.data ? -1 : 1;
          return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
        })
        .map((x) => x.id);
      const paginas = [];
      for (const page of [1, 2, 3, 4]) {
        const { r } = await executarTool({ de, ate, page }, carga);
        paginas.push(r);
      }
      ok("3: página 1 tem 10", paginas[0].saida.lista.length === 10);
      ok("3: página 2 tem 10", paginas[1].saida.lista.length === 10);
      ok("3: página 3 tem 3", paginas[2].saida.lista.length === 3);
      const ids = [...paginas[0].saida.lista, ...paginas[1].saida.lista, ...paginas[2].saida.lista].map((l) => l.pedidoId);
      ok("3: união das páginas = 23 sem repetição", ids.length === 23 && new Set(ids).size === 23);
      ok("3: ordem total pior→melhor (resultado, data, pedidoId)", JSON.stringify(ids) === JSON.stringify(esperado));
      ok("3: totais idênticos nas 3 páginas", JSON.stringify(paginas[0].saida.totais) === JSON.stringify(paginas[1].saida.totais)
        && JSON.stringify(paginas[1].saida.totais) === JSON.stringify(paginas[2].saida.totais));
      ok("3: paginacao total 23, 3 páginas, porPagina 10", paginas[0].saida.paginacao.total === 23
        && paginas[0].saida.paginacao.totalPaginas === 3 && paginas[0].saida.paginacao.porPagina === 10
        && paginas[0].saida.paginacao.page === 1 && paginas[2].saida.paginacao.page === 3);
      ok("3: page 4 → lista vazia + aviso", paginas[3].ok === true && paginas[3].saida.lista.length === 0
        && paginas[3].saida.avisos.some((a) => a === "Página 4 não existe: há 3 página(s)."));
      ok("3: page 4 mantém os totais", JSON.stringify(paginas[3].saida.totais) === JSON.stringify(paginas[0].saida.totais));
    }

    // ── 4) resultado null em oficial ──
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const pedidos = [
        pedido({ data: "2026-12-01", pedidoId: "N-1", resultado: 10 }),
        pedido({ data: "2026-12-02", pedidoId: "N-2", resultado: null }),
      ];
      const carga = montarCarga({ de, ate, diasPorFonte: mapaDias(de, ate, "central"), pedidos });
      const { r, calls } = await executarTool({ de, ate }, carga);
      ok("4: null não vira analisado nem prejuízo", r.ok === true && calls.length === 1
        && r.saida.totais.analisados === 1 && r.saida.totais.comPrejuizo === 0
        && r.saida.totais.semResultado === 1 && r.saida.totais.semResultadoPorMotivo.oficial_sem_resultado === 1
        && r.saida.totais.prejuizoTotal === 0 && r.saida.lista.length === 0);
      ok("4: análise incompleta com motivo oficial_sem_resultado", r.saida.cobertura.analiseCompleta === false
        && r.saida.cobertura.motivos.length === 1
        && r.saida.cobertura.motivos[0].codigo === "oficial_sem_resultado"
        && r.saida.cobertura.motivos[0].quantidade === 1 && typeof r.saida.cobertura.motivos[0].texto === "string");
      ok("4: conclusão contém NÃO é possível afirmar", r.saida.conclusao === "Nenhuma venda com prejuízo entre as 1 analisada(s) de 2 válida(s); NÃO é possível afirmar que não houve prejuízo (análise incompleta).");
    }

    // ── 5) cancelado/com_problema/entraNoResultado:false com resultado negativo ──
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const pedidos = [
        pedido({ data: "2026-12-01", pedidoId: "C-1", status: "cancelado", resultado: -50 }),
        pedido({ data: "2026-12-01", pedidoId: "C-2", status: "com_problema", resultado: -30 }),
        pedido({ data: "2026-12-02", pedidoId: "C-3", entraNoResultado: false, resultado: -10 }),
        pedido({ data: "2026-12-02", pedidoId: "C-4", resultado: 15 }),
      ];
      const carga = montarCarga({ de, ate, diasPorFonte: mapaDias(de, ate, "central"), pedidos });
      const { r } = await executarTool({ de, ate }, carga);
      ok("5: foraDoResultado 3, válidos 1", r.ok === true && r.saida.totais.foraDoResultado === 3 && r.saida.totais.pedidosValidos === 1);
      ok("5: nenhum prejuízo e lista vazia", r.saida.totais.comPrejuizo === 0 && r.saida.lista.length === 0 && r.saida.totais.prejuizoTotal === 0);
      ok("5: conclusão completa de venda analisada", r.saida.conclusao === "Nenhuma venda com prejuízo: todas as 1 venda(s) válida(s) do período foram analisadas.");
    }

    // ── 6) LIVE: provisório completo x incompleto ──
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const pedidos = [
        pedido({ data: "2026-12-01", pedidoId: "L-1", fonte: "central_live", resultado: -15, liveQualidade: "provisorio" }),
        pedido({ data: "2026-12-02", pedidoId: "L-2", fonte: "central_live", resultado: -99, liveQualidade: "incompleto" }),
        pedido({ data: "2026-12-02", pedidoId: "L-3", fonte: "central_live", resultado: null }),
      ];
      const carga = montarCarga({ de, ate, diasPorFonte: mapaDias(de, ate, "central_live"), pedidos });
      const { r } = await executarTool({ de, ate }, carga);
      ok("6: ok", r.ok === true);
      ok("6: provisório completo analisado e listado", r.saida.totais.analisados === 1
        && r.saida.totais.analisadosProvisorios === 1 && r.saida.totais.analisadosOficiais === 0
        && r.saida.totais.comPrejuizo === 1 && r.saida.totais.comPrejuizoProvisorios === 1
        && r.saida.totais.comPrejuizoOficiais === 0
        && r.saida.totais.prejuizoTotal === -15 && r.saida.totais.prejuizoProvisorio === -15
        && r.saida.totais.prejuizoOficial === 0
        && r.saida.lista.length === 1 && r.saida.lista[0].pedidoId === "L-1"
        && r.saida.lista[0].provisorio === true && r.saida.lista[0].parcial === false);
      ok("6: incompletos (qualidade ou null) nunca analisados", r.saida.totais.semResultado === 2
        && r.saida.totais.semResultadoPorMotivo.live_incompleto === 2
        && r.saida.totais.pedidosValidos === 3);
      ok("6: motivo live_incompleto com quantidade 2", r.saida.cobertura.analiseCompleta === false
        && r.saida.cobertura.motivos.some((m) => m.codigo === "live_incompleto" && m.quantidade === 2));
      ok("6: conclusão com Análise incompleta: pode haver outras.", r.saida.conclusao === "1 venda(s) com prejuízo entre 1 analisada(s) de 3 venda(s) válida(s) no período. Análise incompleta: pode haver outras.");
    }

    // ── 7) dia sem fonte ──
    {
      const de = "2026-12-01";
      const ate = HOJE;
      const diasPorFonte = { "2026-12-01": "central", "2026-12-02": "sem_dado", "2026-12-03": "central" };
      const carga = montarCarga({
        de,
        ate,
        diasPorFonte,
        semDado: [{ de: "2026-12-02", ate: "2026-12-02", motivo: "sem dados na fonte" }],
        pedidos: [pedido({ data: "2026-12-01", pedidoId: "D-1", resultado: 10 })],
      });
      const { r } = await executarTool({ de, ate }, carga);
      ok("7: motivo dias_sem_dado e análise incompleta", r.ok === true && r.saida.cobertura.analiseCompleta === false
        && r.saida.cobertura.motivos[0].codigo === "dias_sem_dado"
        && r.saida.cobertura.motivos[0].texto.includes("02/12/2026"));
      ok("7: fontes.sem_dado presente", r.saida.fontes.sem_dado.length === 1 && r.saida.fontes.sem_dado[0].de === "2026-12-02");
      ok("7: conclusão incompleta (período termina hoje)", r.saida.conclusao === "Nenhuma venda com prejuízo entre as 1 analisada(s) de 1 válida(s); NÃO é possível afirmar que não houve prejuízo (análise incompleta). Hoje ainda está em andamento.");
    }

    // ── 8) fallback ao vivo ──
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const diasPorFonte = { "2026-12-01": "central", "2026-12-02": "ao_vivo" };
      const pedidos = [
        pedido({ data: "2026-12-01", pedidoId: "V-1", resultado: 20 }),
        pedido({ data: "2026-12-02", pedidoId: "V-2", fonte: "ao_vivo", resultado: -50 }),
      ];
      const carga = montarCarga({ de, ate, diasPorFonte, pedidos });
      const { r } = await executarTool({ de, ate }, carga);
      ok("8: ao vivo sem resultado (mesmo com número negativo)", r.ok === true
        && r.saida.totais.semResultado === 1 && r.saida.totais.semResultadoPorMotivo.ao_vivo === 1
        && r.saida.totais.analisados === 1 && r.saida.totais.comPrejuizo === 0 && r.saida.lista.length === 0);
      ok("8: motivo fallback_ao_vivo com quantidade 1", r.saida.cobertura.analiseCompleta === false
        && r.saida.cobertura.motivos.some((m) => m.codigo === "fallback_ao_vivo" && m.quantidade === 1));
    }

    // ── 9) oficial parcial ──
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const pedidos = [
        pedido({ data: "2026-12-01", pedidoId: "PA-1", confianca: "parcial", resultado: 20 }),
        pedido({ data: "2026-12-01", pedidoId: "PA-2", confianca: "parcial", resultado: -5 }),
        pedido({ data: "2026-12-02", pedidoId: "PA-3", custoStatus: "ausente", mlb: "MLB-X", resultado: 30 }),
        pedido({ data: "2026-12-02", pedidoId: "PA-4", custoStatus: "ausente", mlb: null, resultado: 40 }),
      ];
      const carga = montarCarga({ de, ate, diasPorFonte: mapaDias(de, ate, "central"), pedidos });
      const { r } = await executarTool({ de, ate }, carga);
      ok("9: analisados parciais = 3 (PA-4 sem mlb não é parcial)", r.ok === true
        && r.saida.totais.analisados === 4 && r.saida.totais.analisadosParciais === 3);
      ok("9: motivo resultado_parcial só dos não negativos (2)", r.saida.cobertura.analiseCompleta === false
        && r.saida.cobertura.motivos.some((m) => m.codigo === "resultado_parcial" && m.quantidade === 2));
      ok("9: parcial negativo listado com parcial:true", r.saida.totais.comPrejuizo === 1
        && r.saida.lista.length === 1 && r.saida.lista[0].pedidoId === "PA-2"
        && r.saida.lista[0].parcial === true && r.saida.lista[0].resultado === -5);
    }

    // ── 10) item negativo em pedido positivo ──
    {
      const de = "2026-12-01";
      const pedidos = [
        pedido({
          data: de,
          pedidoId: "IT-1",
          packId: "PACK-IT",
          resultado: 30,
          multiItem: true,
          itens: [
            { mlb: "MLB-A", sku: "S-A", titulo: "Item A", quantidade: 1, resultado: -10, confianca: "confiavel" },
            { mlb: "MLB-B", sku: "S-B", titulo: "Item B", quantidade: 1, resultado: 40, confianca: "confiavel" },
          ],
        }),
        pedido({ data: de, pedidoId: "IT-2", resultado: 20 }),
      ];
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("10: pedidosComItemNegativo 1 e fora de comPrejuizo/lista", r.ok === true
        && r.saida.totais.pedidosComItemNegativo === 1 && r.saida.totais.comPrejuizo === 0
        && r.saida.lista.length === 0);
      ok("10: linha de item negativo completa", r.saida.itensNegativos.length === 1
        && JSON.stringify(r.saida.itensNegativos[0]) === JSON.stringify({
          data: de, pedidoId: "IT-1", packId: "PACK-IT", mlb: "MLB-A", titulo: "Item A", sku: "S-A",
          resultadoItem: -10, resultadoPedido: 30, provisorio: false,
        }));
      ok("10: conclusão de análise completa sem prejuízo", r.saida.cobertura.analiseCompleta === true
        && r.saida.conclusao === "Nenhuma venda com prejuízo: todas as 2 venda(s) válida(s) do período foram analisadas.");
    }
    {
      const de = "2026-12-01";
      const pedidos = [];
      for (let p = 0; p < 4; p += 1) {
        const itens = [
          { mlb: `MLB-N${p}A`, sku: "SN", titulo: "Item N A", quantidade: 1, resultado: -(p + 1), confianca: "confiavel" },
        ];
        if (p === 0) {
          itens.push({ mlb: "MLB-N0B", sku: "SN", titulo: "Item N B", quantidade: 1, resultado: -100, confianca: "confiavel" });
          itens.push({ mlb: "MLB-N0C", sku: "SN", titulo: "Item N C", quantidade: 1, resultado: -50, confianca: "confiavel" });
        }
        pedidos.push(pedido({ data: de, pedidoId: `ITP-${p}`, resultado: 10, itens }));
      }
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("10b: conta pedidos (4), não itens (6)", r.ok === true && r.saida.totais.pedidosComItemNegativo === 4);
      ok("10b: lista no máximo 5, pior item primeiro", r.saida.itensNegativos.length === 5
        && r.saida.itensNegativos.map((x) => x.resultadoItem).join(",") === "-100,-50,-4,-3,-2");
    }

    // ── 11) resultado exatamente 0 não é prejuízo ──
    {
      const de = "2026-12-01";
      const cargas = [
        pedido({ data: de, pedidoId: "Z-1", resultado: 0 }),
      ];
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos: cargas });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("11: resultado 0 analisado e não é prejuízo", r.ok === true && r.saida.totais.analisados === 1
        && r.saida.totais.comPrejuizo === 0 && r.saida.totais.prejuizoTotal === 0 && r.saida.lista.length === 0);
    }

    // ── 12) tamanho: 50 prejuízos longos + 366 dias com sem_dado alternado ──
    {
      const de = "2025-12-03";
      const ate = HOJE;
      const dias = listarDias(de, ate);
      ok("12: 366 dias no período", dias.length === 366);
      const diasPorFonte = {};
      const semDado = [];
      const diasCentral = [];
      dias.forEach((dia, i) => {
        if (i % 2 === 0) {
          diasPorFonte[dia] = "central";
          diasCentral.push(dia);
        } else {
          diasPorFonte[dia] = "sem_dado";
          semDado.push({ de: dia, ate: dia, motivo: "sem dados para este dia" });
        }
      });
      const tituloLongo = "Título de produto muito longo com acentuação ".repeat(8).slice(0, 300);
      const skuLongo = "S".repeat(300);
      const pedidos = [];
      for (let i = 0; i < 50; i += 1) {
        pedidos.push(pedido({
          data: diasCentral[i % diasCentral.length],
          pedidoId: `LONGO-${String(i).padStart(2, "0")}`,
          mlb: `MLB-LONGO-${i}`,
          sku: skuLongo,
          titulo: tituloLongo,
          valor: 999.99,
          resultado: -(1 + i),
          multiItem: true,
          produto: { mlb: `MLB-LONGO-${i}`, sku: skuLongo, titulo: tituloLongo },
        }));
      }
      const carga = montarCarga({
        de, ate, diasPorFonte, semDado, pedidos,
        incompleto: true,
        motivoIncompleto: "limite de pedidos da consulta ao vivo",
      });
      const { r } = await executarTool({ de, ate }, carga);
      ok("12: ok e sem truncado", r.ok === true && r.saida.truncado !== true);
      ok("12: saída ≤ 7500 bytes", saida.bytesJson(r.saida) <= 7500);
      ok("12: lista página 1 com 10 linhas", r.saida.lista.length === 10 && r.saida.lista.every((l) => l.titulo.length <= 60 && l.sku.length <= 30));
      ok("12: totais do período inteiro preservados", r.saida.totais.comPrejuizo === 50 && r.saida.paginacao.total === 50 && r.saida.paginacao.totalPaginas === 5);
      ok("12: fontes.sem_dado cortado em 6 + total 183", r.saida.fontes.sem_dado.length === 6 && r.saida.fontes.semDadoGrupos === 183);
      ok("12: avisos no máximo 8 com resumo", r.saida.avisos.length === 8 && r.saida.avisos[7].startsWith("… e mais "));
    }

    // ── 13) saída sem dado pessoal/ids internos ──
    {
      const de = "2026-12-01";
      const pedidos = [{
        ...pedido({ data: de, pedidoId: "S-1", resultado: -5 }),
        rowId: -9001,
        comprador: "Fulano de Tal",
        buyer: { name: "Fulano de Tal", cpf: "123.456.789-00" },
        endereco: "Rua Secreta, 123",
        importIds: [42],
      }];
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos });
      const { r } = await executarTool({ de, ate: de }, carga);
      const txt = JSON.stringify(r.saida);
      ok("13: ok", r.ok === true);
      ok("13: nenhuma chave proibida na saída", !/"rowId"/.test(txt) && !/"comprador"/.test(txt)
        && !/"buyer"/.test(txt) && !/"importIds"/.test(txt) && !/"endereco"/.test(txt));
      ok("13: nenhum valor pessoal vaza", !txt.includes("Fulano") && !txt.includes("123.456.789-00") && !txt.includes("Rua Secreta"));
      ok("13: conta só com indice/nome", JSON.stringify(Object.keys(r.saida.conta).sort()) === JSON.stringify(["indice", "nome"])
        && !txt.includes("externalAccountId") && !txt.includes("555"));
    }

    // ── 14) UMA carga por chamada e faixa exata ──
    {
      const de = "2026-11-28";
      const ate = HOJE;
      const pedidos = [
        pedido({ data: "2026-11-28", pedidoId: "U-1", resultado: -3 }),
        pedido({ data: HOJE, pedidoId: "U-2", resultado: 4 }),
      ];
      const carga = montarCarga({ de, ate, diasPorFonte: mapaDias(de, ate, "central"), pedidos });
      const { r, calls } = await executarTool({ de, ate }, carga);
      ok("14: UMA chamada ao híbrido", r.ok === true && calls.length === 1);
      ok("14: fake recebe exatamente de/ate pedidos e hoje", calls[0].de === de && calls[0].ate === ate && calls[0].hoje === HOJE);
      const p2 = await executarTool({ de, ate, page: 2 }, carga);
      ok("14: página 2 também faz uma carga só, mesmo intervalo", p2.calls.length === 1 && p2.calls[0].de === de && p2.calls[0].ate === ate);
    }

    // ── 15) período inválido igual às irmãs ──
    {
      const casos = [
        { de: "2025-12-02", ate: HOJE, mensagem: "O período máximo é de 366 dias (pedido: 367)." },
        { de: "2026-12-01", ate: "2026-12-04", mensagem: "A data final não pode ser depois de hoje (03/12/2026)." },
      ];
      for (const caso of casos) {
        const carga = montarCarga({ de: caso.de, ate: caso.ate, diasPorFonte: {}, central: [] });
        const { r, calls } = await executarTool({ de: caso.de, ate: caso.ate }, carga);
        ok(`15: ${caso.de}..${caso.ate} → PERIODO_INVALIDO sem carga`, r.ok === false
          && r.saida.erro === "PERIODO_INVALIDO" && r.saida.mensagem === caso.mensagem && calls.length === 0);
      }
      const cargaOk = montarCarga({ de: "2026-12-01", ate: HOJE, diasPorFonte: mapaDias("2026-12-01", HOJE, "central") });
      const inv = await executarTool({ de: "2026-12-01", ate: HOJE, page: 0 }, cargaOk);
      ok("15: page 0 → ARGUMENTOS_INVALIDOS sem carga", inv.r.ok === false && inv.r.saida.erro === "ARGUMENTOS_INVALIDOS" && inv.calls.length === 0);
      const deMaior = await executarTool({ de: "2026-12-03", ate: "2026-12-01" }, cargaOk);
      ok("15: de > ate → PERIODO_INVALIDO", deMaior.r.ok === false && deMaior.r.saida.erro === "PERIODO_INVALIDO"
        && deMaior.r.saida.mensagem === "A data inicial não pode ser depois da data final." && deMaior.calls.length === 0);
    }

    // ── extra: sem nenhuma fonte e sem LIVE → disponivel:false ──
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const carga = montarCarga({
        de,
        ate,
        diasPorFonte: mapaDias(de, ate, "sem_dado"),
        semDado: [{ de, ate, motivo: "Cliente sem conta do Mercado Livre conectada." }],
        incompleto: true,
        motivoIncompleto: "Cliente sem conta do Mercado Livre conectada.",
      });
      const { r } = await executarTool({ de, ate }, carga);
      ok("extra: disponivel false com motivo das irmãs", r.ok === true && r.saida.disponivel === false
        && r.saida.motivo === invendas.MOTIVO_SEM_VENDAS);
      ok("extra: cobertura.analiseCompleta false e conclusão própria", r.saida.cobertura.analiseCompleta === false
        && r.saida.conclusao === "Sem dados de vendas no período: não é possível dizer se houve prejuízo.");
      ok("extra: período, fontes, avisos e frescor presentes", JSON.stringify(r.saida.periodo) === JSON.stringify({ de, ate })
        && Boolean(r.saida.fontes) && Array.isArray(r.saida.avisos) && r.saida.avisos.length > 0 && Boolean(r.saida.frescor));
      ok("extra: saída ≤ 7500 bytes", saida.bytesJson(r.saida) <= 7500);
    }

    // ── extra: leitura_incompleta por incompleto / falhas / bloqueio / truncada ──
    {
      const de = "2026-12-01";
      const base = {
        de,
        ate: de,
        diasPorFonte: mapaDias(de, de, "central"),
        pedidos: [pedido({ data: de, pedidoId: "RI-1", resultado: 5 })],
      };
      const variantes = [
        ["incompleto", { ...base, incompleto: true }],
        ["falhasOficiais tocando o período", { ...base, falhasOficiais: [{ de, ate: de }] }],
        ["falhasOficiais fora do período", { ...base, falhasOficiais: [{ de: "2026-11-01", ate: "2026-11-02" }], foraDoPeriodo: true }],
        ["fallbackBloqueado.porDia no período", { ...base, fallbackBloqueado: { motivo: "recorte", porDia: [{ dia: de, pedidos: null }] } }],
        ["leituraTruncada", { ...base, leituraTruncada: true }],
      ];
      for (const [label, config] of variantes) {
        const { foraDoPeriodo, ...cargaConfig } = config;
        const carga = montarCarga(cargaConfig);
        const { r } = await executarTool({ de, ate: de }, carga);
        const temMotivo = r.saida.cobertura.motivos.some((m) => m.codigo === "leitura_incompleta");
        if (foraDoPeriodo) ok(`extra: ${label} não marca leitura_incompleta`, r.ok === true && !temMotivo);
        else ok(`extra: ${label} → leitura_incompleta`, r.ok === true && temMotivo && r.saida.cobertura.analiseCompleta === false);
      }
    }

    // ── extra: cobertura_live_incompleta e pedidosValidos 0 completo ──
    {
      const de = "2026-12-01";
      const carga = montarCarga({
        de,
        ate: de,
        diasPorFonte: mapaDias(de, de, "central_live"),
        pedidos: [pedido({ data: de, pedidoId: "LV-1", fonte: "central_live", resultado: -2, liveQualidade: "provisorio" })],
        live: {
          disponivel: true, pedidosLive: 1, alteracoesRecentes: 0, incorporadosForaDoRecorte: 0,
          ultimaAtualizacao: null, ultimoPedidoEm: null, coberturaIncompleta: true,
        },
      });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("extra: cobertura_live_incompleta vira motivo", r.ok === true
        && r.saida.cobertura.motivos.some((m) => m.codigo === "cobertura_live_incompleta")
        && r.saida.cobertura.analiseCompleta === false);
    }
    {
      const de = "2026-12-01";
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos: [] });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("extra: nenhuma venda válida (completa) → conclusão literal", r.ok === true
        && r.saida.totais.pedidosValidos === 0 && r.saida.totais.comPrejuizo === 0
        && r.saida.cobertura.analiseCompleta === true
        && r.saida.conclusao === "Nenhuma venda válida no período."
        && r.saida.paginacao.total === 0 && r.saida.paginacao.totalPaginas === 1);
    }
    {
      const de = "2026-12-01";
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "sem_dado"), semDado: [] });
      // fonte none mas diasPorFonte marcados sem_dado sem grupos: simula carga sem dado
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("extra: sem fonte alguma → disponivel false", r.ok === true && r.saida.disponivel === false
        && r.saida.cobertura.analiseCompleta === false);
    }

    // ── CORRECOES-1 / item 1: falha da leitura LIVE não é silenciosa ──
    {
      const de = "2026-12-01";
      const motivosLive = ["erro_leitura_live", "leitura_live_desabilitada", "conta_nao_informada", "tabelas_ausentes"];
      for (const motivo of motivosLive) {
        const carga = montarCarga({
          de,
          ate: de,
          diasPorFonte: mapaDias(de, de, "central"),
          pedidos: [pedido({ data: de, pedidoId: `EL-${motivo}`, resultado: 10 })],
          live: {
            disponivel: false, motivo, pedidosLive: 0, alteracoesRecentes: 0, incorporadosForaDoRecorte: 0,
            ultimaAtualizacao: null, ultimoPedidoEm: null, coberturaIncompleta: false,
          },
        });
        const { r } = await executarTool({ de, ate: de }, carga);
        const tem = r.saida.cobertura.motivos.some((m) => m.codigo === "leitura_incompleta");
        if (motivo === "erro_leitura_live") {
          ok("c1.1: erro_leitura_live → motivo leitura_incompleta", r.ok === true && tem === true
            && r.saida.cobertura.analiseCompleta === false);
          ok("c1.1: erro_leitura_live → conclusão não afirma ausência", r.saida.conclusao.includes("NÃO é possível afirmar"));
        } else {
          ok(`c1.1: ${motivo} com dias oficiais continua completa`, r.ok === true && tem === false
            && r.saida.cobertura.motivos.length === 0 && r.saida.cobertura.analiseCompleta === true
            && r.saida.conclusao === "Nenhuma venda com prejuízo: todas as 1 venda(s) válida(s) do período foram analisadas.");
        }
      }
    }

    // ── CORRECOES-1 / item 2: pedidos fora do recorte ──
    {
      const de = "2026-12-01";
      const baseLive = {
        disponivel: true, pedidosLive: 0, alteracoesRecentes: 0, incorporadosForaDoRecorte: 3,
        ultimaAtualizacao: "2026-12-03T11:55:00.000Z", ultimoPedidoEm: null, coberturaIncompleta: false,
      };
      const carga = montarCarga({
        de, ate: de, diasPorFonte: mapaDias(de, de, "central"),
        pedidos: [pedido({ data: de, pedidoId: "FR-1", resultado: 10 })],
        live: baseLive,
      });
      const { r } = await executarTool({ de, ate: de }, carga);
      const motivo = r.saida.cobertura.motivos.find((m) => m.codigo === "pedidos_fora_do_recorte");
      ok("c1.2: incorporadosForaDoRecorte 3 → motivo com quantidade e texto", r.ok === true
        && Boolean(motivo) && motivo.quantidade === 3
        && motivo.texto === "3 pedido(s) do período constam na leitura LIVE mas não no oficial carregado: não foram analisados."
        && r.saida.cobertura.analiseCompleta === false);
      const cargaAmbos = montarCarga({
        de, ate: de, diasPorFonte: mapaDias(de, de, "central"),
        pedidos: [pedido({ data: de, pedidoId: "FR-2", resultado: 10 })],
        live: { ...baseLive, incorporadosForaDoRecorte: 2, coberturaIncompleta: true },
      });
      const r2 = (await executarTool({ de, ate: de }, cargaAmbos)).r;
      ok("c1.2: motivo fica logo depois de cobertura_live_incompleta",
        JSON.stringify(r2.saida.cobertura.motivos.map((m) => m.codigo)) === JSON.stringify(["cobertura_live_incompleta", "pedidos_fora_do_recorte"]));
      const cargaZero = montarCarga({
        de, ate: de, diasPorFonte: mapaDias(de, de, "central"),
        pedidos: [pedido({ data: de, pedidoId: "FR-3", resultado: 10 })],
        live: { ...baseLive, incorporadosForaDoRecorte: 0 },
      });
      const r3 = (await executarTool({ de, ate: de }, cargaZero)).r;
      ok("c1.2: incorporadosForaDoRecorte 0 não gera motivo", r3.ok === true
        && !r3.saida.cobertura.motivos.some((m) => m.codigo === "pedidos_fora_do_recorte")
        && r3.saida.cobertura.analiseCompleta === true);
    }

    // ── CORRECOES-1 / item 3: dia LIVE lido pela metade ──
    {
      const dia = "2026-12-01";
      const baseLive = {
        disponivel: true, pedidosLive: 1, alteracoesRecentes: 0, incorporadosForaDoRecorte: 0,
        ultimoPedidoEm: null, coberturaIncompleta: false,
      };
      const pedidoLive = pedido({ data: dia, pedidoId: "LV-P", fonte: "central_live", resultado: 10, liveQualidade: "provisorio" });
      async function coberturaCom(ultimaAtualizacao, { flag = false } = {}) {
        const carga = montarCarga({
          de: dia, ate: dia, diasPorFonte: mapaDias(dia, dia, "central_live"), pedidos: [pedidoLive],
          live: { ...baseLive, ultimaAtualizacao, coberturaIncompleta: flag },
        });
        const { r } = await executarTool({ de: dia, ate: dia }, carga);
        return r.saida.cobertura;
      }
      const cNull = await coberturaCom(null);
      ok("c1.3: dia passado central_live com varredura null → cobertura_live_incompleta", cNull.analiseCompleta === false
        && cNull.motivos.length === 1 && cNull.motivos[0].codigo === "cobertura_live_incompleta");
      const cMesmoDiaSp = await coberturaCom("2026-12-02T02:00:00.000Z");
      ok("c1.3: varredura no mesmo dia em SP (02:00Z = 23:00 SP do dia anterior) → motivo", cMesmoDiaSp.analiseCompleta === false
        && cMesmoDiaSp.motivos.some((m) => m.codigo === "cobertura_live_incompleta"));
      const cPosterior = await coberturaCom("2026-12-02T11:55:00.000Z");
      ok("c1.3: varredura em dia posterior → sem motivo", cPosterior.analiseCompleta === true && cPosterior.motivos.length === 0);
      const hojeCarga = montarCarga({
        de: HOJE, ate: HOJE, diasPorFonte: { [HOJE]: "central_live" },
        pedidos: [pedido({ data: HOJE, pedidoId: "LV-H", fonte: "central_live", resultado: 10, liveQualidade: "provisorio" })],
        live: { ...baseLive, ultimaAtualizacao: null },
      });
      const rHoje = (await executarTool({ de: HOJE, ate: HOJE }, hojeCarga)).r;
      ok("c1.3: dia de HOJE não entra na regra", rHoje.ok === true && rHoje.saida.cobertura.analiseCompleta === true
        && rHoje.saida.cobertura.motivos.length === 0);
      const cFlagEHoje = await coberturaCom(null, { flag: true });
      ok("c1.3: flag da conta + dia pela metade não duplica motivo",
        cFlagEHoje.motivos.filter((m) => m.codigo === "cobertura_live_incompleta").length === 1
        && cFlagEHoje.analiseCompleta === false);
    }

    // ── CORRECOES-1 / item 4: hoje em andamento na conclusão ──
    {
      const de = HOJE;
      const cargaPrejuizo = montarCarga({
        de, ate: HOJE, diasPorFonte: { [HOJE]: "central" },
        pedidos: [pedido({ data: HOJE, pedidoId: "HJ-1", resultado: -5 })],
      });
      const sPrejuizo = (await executarTool({ de, ate: HOJE }, cargaPrejuizo)).r.saida;
      ok("c1.4: comPrejuizo>0 + parcial_hoje → sufixo", sPrejuizo.conclusao
        === "1 venda(s) com prejuízo entre 1 analisada(s) de 1 venda(s) válida(s) no período. Hoje ainda está em andamento.");
      const cargaCompleta = montarCarga({
        de, ate: HOJE, diasPorFonte: { [HOJE]: "central" },
        pedidos: [pedido({ data: HOJE, pedidoId: "HJ-2", resultado: 5 })],
      });
      const sCompleta = (await executarTool({ de, ate: HOJE }, cargaCompleta)).r.saida;
      ok("c1.4: completa + parcial_hoje → sufixo e sem motivo", sCompleta.conclusao
        === "Nenhuma venda com prejuízo: todas as 1 venda(s) válida(s) do período foram analisadas. Hoje ainda está em andamento."
        && sCompleta.cobertura.analiseCompleta === true
        && !sCompleta.cobertura.motivos.some((m) => m.codigo === "hoje_em_andamento"));
      const cargaIncompleta = montarCarga({
        de, ate: HOJE, diasPorFonte: { [HOJE]: "central" },
        pedidos: [
          pedido({ data: HOJE, pedidoId: "HJ-3", resultado: 5 }),
          pedido({ data: HOJE, pedidoId: "HJ-4", resultado: null }),
        ],
      });
      const sIncompleta = (await executarTool({ de, ate: HOJE }, cargaIncompleta)).r.saida;
      ok("c1.4: incompleta + parcial_hoje → sufixo", sIncompleta.conclusao
        === "Nenhuma venda com prejuízo entre as 1 analisada(s) de 2 válida(s); NÃO é possível afirmar que não houve prejuízo (análise incompleta). Hoje ainda está em andamento.");
      const cargaVazia = montarCarga({ de, ate: HOJE, diasPorFonte: { [HOJE]: "central" }, pedidos: [] });
      const sVazia = (await executarTool({ de, ate: HOJE }, cargaVazia)).r.saida;
      ok("c1.4: sem vendas válidas + parcial_hoje → sufixo", sVazia.conclusao
        === "Nenhuma venda válida no período. Hoje ainda está em andamento.");
      const cargaSemDados = montarCarga({
        de, ate: HOJE, diasPorFonte: { [HOJE]: "sem_dado" },
        semDado: [{ de, ate: HOJE, motivo: "sem dados" }],
        incompleto: true,
      });
      const sSemDados = (await executarTool({ de, ate: HOJE }, cargaSemDados)).r.saida;
      ok("c1.4: disponivel false não ganha sufixo", sSemDados.disponivel === false
        && sSemDados.conclusao === "Sem dados de vendas no período: não é possível dizer se houve prejuízo.");
    }

    // ── CORRECOES-1 / item 5: resíduo de ponto flutuante e -0 ──
    {
      const de = "2026-12-01";
      const pedidos = [
        pedido({ data: de, pedidoId: "FL-1", resultado: -1e-14 }),
        pedido({ data: de, pedidoId: "FL-2", resultado: -0.004 }),
        pedido({ data: de, pedidoId: "FL-3", resultado: -0.01 }),
        pedido({ data: de, pedidoId: "FL-4", resultado: 0.004 }),
      ];
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("c1.5: -1e-14 e -0.004 não são prejuízo; -0.01 é", r.ok === true
        && r.saida.totais.comPrejuizo === 1
        && r.saida.lista.length === 1 && r.saida.lista[0].pedidoId === "FL-3" && r.saida.lista[0].resultado === -0.01
        && r.saida.totais.prejuizoTotal === -0.01);
      ok("c1.5: nunca devolve -0 (pedido/lista/totais)", !temZeroNegativo(r.saida));
      ok("c1.5: análise completa (4 analisados)", r.saida.totais.analisados === 4 && r.saida.cobertura.analiseCompleta === true);
    }
    {
      const de = "2026-12-01";
      const pedidos = [
        pedido({ data: de, pedidoId: "FL-5", resultado: -1e-14 }),
        pedido({ data: de, pedidoId: "FL-6", resultado: -0.004 }),
      ];
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("c1.5: sem prejuízo real → totais 0 (não -0)", r.ok === true
        && r.saida.totais.comPrejuizo === 0 && r.saida.lista.length === 0
        && r.saida.totais.prejuizoTotal === 0 && r.saida.totais.prejuizoOficial === 0
        && !temZeroNegativo(r.saida));
    }
    {
      const de = "2026-12-01";
      const pedidos = [
        pedido({
          data: de, pedidoId: "FL-IT-1", resultado: 10, multiItem: true,
          itens: [
            { mlb: "MLB-F1", sku: "SF", titulo: "Item F1", quantidade: 1, resultado: -1e-14, confianca: "confiavel" },
            { mlb: "MLB-F2", sku: "SF", titulo: "Item F2", quantidade: 1, resultado: -0.004, confianca: "confiavel" },
          ],
        }),
      ];
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("c1.5: item -1e-14 / -0.004 não é item negativo", r.ok === true
        && r.saida.totais.pedidosComItemNegativo === 0 && r.saida.itensNegativos.length === 0
        && !temZeroNegativo(r.saida));
    }
    {
      const de = "2026-12-01";
      const pedidos = [
        pedido({
          data: de, pedidoId: "FL-IT-2", resultado: 10, multiItem: true,
          itens: [
            { mlb: "MLB-F3", sku: "SF", titulo: "Item F3", quantidade: 1, resultado: -0.01, confianca: "confiavel" },
          ],
        }),
      ];
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("c1.5: item -0.01 continua sendo item negativo", r.ok === true
        && r.saida.totais.pedidosComItemNegativo === 1 && r.saida.itensNegativos.length === 1
        && r.saida.itensNegativos[0].resultadoItem === -0.01
        && r.saida.itensNegativos[0].resultadoPedido === 10
        && !temZeroNegativo(r.saida));
    }
    {
      const de = "2026-12-01";
      const pedidos = [
        pedido({ data: de, pedidoId: "FL-R1", resultado: -12.345 }),
        pedido({ data: de, pedidoId: "FL-R2", resultado: -0.004 }),
      ];
      const carga = montarCarga({ de, ate: de, diasPorFonte: mapaDias(de, de, "central"), pedidos });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("c1.5: arredonda com round2 antes de classificar e somar", r.ok === true
        && r.saida.totais.comPrejuizo === 1
        && r.saida.lista.length === 1 && r.saida.lista[0].pedidoId === "FL-R1"
        && r.saida.lista[0].resultado === -12.34
        && r.saida.totais.prejuizoTotal === -12.34);
    }

    // ── CORRECOES-2 / C: cobertura_oficial_nao_comprovada e fontes_oficiais_incompletas ──
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const carga = montarCarga({
        de, ate, diasPorFonte: mapaDias(de, ate, "central"),
        pedidos: [pedido({ data: de, pedidoId: "CN-1", resultado: 10 })],
        coberturaNaoComprovada: [{ de, ate, motivo: "import_sem_cobertura" }],
      });
      const { r } = await executarTool({ de, ate }, carga);
      const motivo = r.saida.cobertura.motivos.find((m) => m.codigo === "cobertura_oficial_nao_comprovada");
      ok("c2.C: coberturaNaoComprovada no período → motivo", r.ok === true && Boolean(motivo)
        && r.saida.cobertura.analiseCompleta === false
        && r.saida.conclusao.includes("NÃO é possível afirmar"));
      ok("c2.C: texto do motivo cita as faixas em DD/MM/AAAA", motivo.texto.includes("01/12/2026")
        && motivo.texto.includes("02/12/2026"));
    }
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const carga = montarCarga({
        de, ate, diasPorFonte: mapaDias(de, ate, "central"),
        pedidos: [pedido({ data: de, pedidoId: "CN-2", resultado: 10 })],
        coberturaNaoComprovada: [{ de: "2026-11-01", ate: "2026-11-30", motivo: "import_sem_cobertura" }],
      });
      const { r } = await executarTool({ de, ate }, carga);
      ok("c2.C: coberturaNaoComprovada fora do período não gera motivo", r.ok === true
        && !r.saida.cobertura.motivos.some((m) => m.codigo === "cobertura_oficial_nao_comprovada")
        && r.saida.cobertura.analiseCompleta === true);
    }
    {
      const de = "2026-11-28";
      const ate = HOJE;
      const grupos = [
        { de: "2026-11-28", ate: "2026-11-28", motivo: "import_sem_cobertura" },
        { de: "2026-11-29", ate: "2026-11-29", motivo: "publicado_antes_do_fim_do_dia" },
        { de: "2026-11-30", ate: "2026-11-30", motivo: "import_sem_cobertura" },
        { de: "2026-12-01", ate: "2026-12-01", motivo: "publicado_antes_do_fim_do_dia" },
        { de: "2026-12-02", ate: "2026-12-02", motivo: "import_sem_cobertura" },
        { de: "2026-12-03", ate: "2026-12-03", motivo: "import_sem_cobertura" },
      ];
      const carga = montarCarga({
        de, ate, diasPorFonte: mapaDias(de, ate, "central"),
        pedidos: [pedido({ data: de, pedidoId: "CN-3", resultado: 10 })],
        coberturaNaoComprovada: grupos,
      });
      const { r } = await executarTool({ de, ate }, carga);
      const motivo = r.saida.cobertura.motivos.find((m) => m.codigo === "cobertura_oficial_nao_comprovada");
      ok("c2.C: texto lista faixas do período e corta em 4 com …", Boolean(motivo)
        && motivo.texto.includes("28/11/2026") && motivo.texto.includes("01/12/2026")
        && motivo.texto.includes("…"));
    }
    {
      const de = "2026-12-01";
      const ate = "2026-12-02";
      const carga = montarCarga({
        de, ate, diasPorFonte: mapaDias(de, ate, "central"),
        pedidos: [pedido({ data: de, pedidoId: "FI-1", resultado: 10 })],
        completudeOficial: { status: "partial", fontesIncompletas: ["claims", "shipments"] },
      });
      const { r } = await executarTool({ de, ate }, carga);
      const motivo = r.saida.cobertura.motivos.find((m) => m.codigo === "fontes_oficiais_incompletas");
      ok("c2.C: completudeOficial não null → motivo", r.ok === true && Boolean(motivo)
        && r.saida.cobertura.analiseCompleta === false
        && r.saida.conclusao.includes("NÃO é possível afirmar"));
      ok("c2.C: texto cita fontes incompletas e risco", /fontes incompletas/i.test(motivo.texto)
        && motivo.texto.includes("claims") && motivo.texto.includes("shipments")
        && motivo.texto.includes("resultado de algumas vendas pode mudar"));
    }
    {
      const de = "2026-12-01";
      for (const [label, completudeOficial, presente] of [
        ["null", null, true],
        ["ausente", undefined, false],
      ]) {
        const carga = montarCarga({
          de, ate: de, diasPorFonte: mapaDias(de, de, "central"),
          pedidos: [pedido({ data: de, pedidoId: `FI-${label}`, resultado: 10 })],
          ...(presente ? { completudeOficial } : {}),
        });
        const { r } = await executarTool({ de, ate: de }, carga);
        ok(`c2.C: completudeOficial ${label} não gera motivo`, r.ok === true
          && !r.saida.cobertura.motivos.some((m) => m.codigo === "fontes_oficiais_incompletas")
          && r.saida.cobertura.analiseCompleta === true);
      }
    }
    {
      const de = "2026-12-01";
      const carga = montarCarga({
        de, ate: de, diasPorFonte: mapaDias(de, de, "central"),
        pedidos: [pedido({ data: de, pedidoId: "OR-1", resultado: 10 })],
        live: {
          disponivel: true, pedidosLive: 0, alteracoesRecentes: 0, incorporadosForaDoRecorte: 2,
          ultimaAtualizacao: "2026-12-03T11:55:00.000Z", ultimoPedidoEm: null, coberturaIncompleta: true,
        },
        coberturaNaoComprovada: [{ de, ate: de, motivo: "import_sem_cobertura" }],
        completudeOficial: { status: "partial", fontesIncompletas: ["claims"] },
        leituraTruncada: true,
      });
      const { r } = await executarTool({ de, ate: de }, carga);
      ok("c2.C: ordem dos motivos novos (depois de pedidos_fora_do_recorte, antes de leitura_incompleta)",
        JSON.stringify(r.saida.cobertura.motivos.map((m) => m.codigo)) === JSON.stringify([
          "cobertura_live_incompleta", "pedidos_fora_do_recorte", "cobertura_oficial_nao_comprovada",
          "fontes_oficiais_incompletas", "leitura_incompleta",
        ]));
    }

    // ── CORRECOES-2 / D: dia só LIVE antigo (hoje-4 sempre motivo) ──
    {
      const baseLive = {
        disponivel: true, pedidosLive: 1, alteracoesRecentes: 0, incorporadosForaDoRecorte: 0,
        ultimoPedidoEm: null, coberturaIncompleta: false,
      };
      async function coberturaLiveDia(dia, ultimaAtualizacao) {
        const carga = montarCarga({
          de: dia, ate: dia, diasPorFonte: { [dia]: "central_live" },
          pedidos: [pedido({ data: dia, pedidoId: `LV-${dia}`, fonte: "central_live", resultado: 10, liveQualidade: "provisorio" })],
          live: { ...baseLive, ultimaAtualizacao },
        });
        const { r } = await executarTool({ de: dia, ate: dia }, carga);
        return r.saida.cobertura;
      }
      const antigo = await coberturaLiveDia("2026-11-29", "2026-12-03T11:55:00.000Z");
      ok("c2.D: dia central_live hoje-4 → cobertura_live_incompleta mesmo com varredura recente", antigo.analiseCompleta === false
        && antigo.motivos.length === 1 && antigo.motivos[0].codigo === "cobertura_live_incompleta"
        && antigo.motivos[0].texto === "Leitura LIVE sem garantia de ter todas as vendas do período.");
      const limite = await coberturaLiveDia("2026-11-30", "2026-12-03T11:55:00.000Z");
      ok("c2.D: dia central_live hoje-3 com varredura de hoje → sem motivo", limite.analiseCompleta === true && limite.motivos.length === 0);
      const limiteSem = await coberturaLiveDia("2026-11-30", null);
      ok("c2.D: dia central_live hoje-3 sem varredura → motivo", limiteSem.analiseCompleta === false
        && limiteSem.motivos[0].codigo === "cobertura_live_incompleta"
        && limiteSem.motivos[0].texto === "Leitura LIVE sem garantia de ter todas as vendas do período.");
      const ontem = await coberturaLiveDia("2026-12-02", "2026-12-02T02:00:00.000Z");
      ok("c2.D: hoje-1 segue a regra da varredura (23h SP do dia anterior → motivo)", ontem.analiseCompleta === false);
    }

    // ── CORRECOES-2 / tamanho: TODOS os motivos ligados + 366 dias + 10 linhas longas ──
    {
      const de = "2025-12-03";
      const ate = HOJE;
      const dias = listarDias(de, ate);
      const diasPorFonte = {};
      const semDado = [];
      const diasCentral = [];
      dias.forEach((dia, i) => {
        if (i % 2 === 1) {
          diasPorFonte[dia] = "sem_dado";
          semDado.push({ de: dia, ate: dia, motivo: "sem dados para este dia" });
        } else if (i === 2) {
          diasPorFonte[dia] = "ao_vivo";
        } else if (i === 4) {
          diasPorFonte[dia] = "central_live";
        } else {
          diasPorFonte[dia] = "central";
          diasCentral.push(dia);
        }
      });
      const diaAoVivo = dias[2];
      const diaLive = dias[4];
      const tituloLongo = 'Título "especial" de produto com acentuação e aspas '.repeat(10).slice(0, 300);
      const skuLongo = ('SKU "ÇÃõé" ' + "S".repeat(300)).slice(0, 300);
      const pedidos = [];
      for (let i = 0; i < 50; i += 1) {
        const dia = diasCentral[i % diasCentral.length];
        pedidos.push(pedido({
          data: dia,
          pedidoId: `LONGO-${String(i).padStart(2, "0")}`,
          mlb: `MLB-LONGO-${i}`,
          sku: skuLongo,
          titulo: tituloLongo,
          valor: 999.99,
          resultado: -(1 + i),
          multiItem: true,
          produto: { mlb: `MLB-LONGO-${i}`, sku: skuLongo, titulo: tituloLongo },
        }));
      }
      pedidos.push(pedido({ data: diasCentral[0], pedidoId: "M-NULL", resultado: null }));
      pedidos.push(pedido({ data: diasCentral[1], pedidoId: "M-PARC", confianca: "parcial", resultado: 20 }));
      pedidos.push(pedido({
        data: diaLive, pedidoId: "M-LIVE-INCOMPLETO", fonte: "central_live",
        resultado: -5, liveQualidade: "incompleto",
      }));
      pedidos.push(pedido({ data: diaAoVivo, pedidoId: "M-AOVIVO", fonte: "ao_vivo", resultado: -50 }));
      pedidos.push(pedido({
        data: diasCentral[2], pedidoId: "M-ITEM-NEG", resultado: 30, multiItem: true,
        sku: skuLongo, titulo: tituloLongo,
        itens: [
          { mlb: "MLB-IT-A", sku: skuLongo, titulo: tituloLongo, quantidade: 1, resultado: -10, confianca: "confiavel" },
          { mlb: "MLB-IT-B", sku: skuLongo, titulo: tituloLongo, quantidade: 1, resultado: -20, confianca: "confiavel" },
        ],
      }));
      const carga = montarCarga({
        de,
        ate,
        diasPorFonte,
        semDado,
        pedidos,
        incompleto: true,
        motivoIncompleto: "limite de pedidos da consulta ao vivo",
        falhasOficiais: [{ de: diasCentral[10], ate: diasCentral[10] }],
        live: {
          disponivel: true, pedidosLive: 1, alteracoesRecentes: 0, incorporadosForaDoRecorte: 2,
          ultimaAtualizacao: null, ultimoPedidoEm: null, coberturaIncompleta: true,
        },
        coberturaNaoComprovada: [
          { de: diasCentral[5], ate: diasCentral[8], motivo: "import_sem_cobertura" },
          { de: diasCentral[15], ate: diasCentral[17], motivo: "publicado_antes_do_fim_do_dia" },
        ],
        completudeOficial: { status: "partial", fontesIncompletas: ["claims", "shipments", "returns"] },
        leituraTruncada: true,
      });
      const { r } = await executarTool({ de, ate }, carga);
      const codigos = r.saida.cobertura.motivos.map((m) => m.codigo);
      ok("c2.size: ok, ≤ 7500 bytes e sem truncado", r.ok === true
        && saida.bytesJson(r.saida) <= 7500 && r.saida.truncado !== true);
      ok("c2.size: TODOS os motivos ligados na ordem", JSON.stringify(codigos) === JSON.stringify([
        "dias_sem_dado", "oficial_sem_resultado", "resultado_parcial", "live_incompleto",
        "fallback_ao_vivo", "cobertura_live_incompleta", "pedidos_fora_do_recorte",
        "cobertura_oficial_nao_comprovada", "fontes_oficiais_incompletas", "leitura_incompleta",
      ]));
      ok("c2.size: lista página 1 com 10 linhas e títulos/skus curtos", r.saida.lista.length === 10
        && r.saida.lista.every((l) => l.titulo.length <= 60 && l.sku.length <= 30)
        && r.saida.paginacao.total === 50 && r.saida.cobertura.analiseCompleta === false);
      ok("c2.size: fontes.sem_dado cortado em 6 + semDadoGrupos 183",
        r.saida.fontes.sem_dado.length === 6 && r.saida.fontes.semDadoGrupos === 183);
      ok("c2.size: avisos no máximo 8 com resumo", r.saida.avisos.length <= 8
        && (r.saida.avisos.length < 8 || r.saida.avisos[r.saida.avisos.length - 1].startsWith("… e mais ")));
      ok("c2.size: itensNegativos reduzidos se preciso, nunca a lista", r.saida.itensNegativos.length <= 5);
    }

    // ── Achado 1 do revisor: flag coberturaIncompleta só onde a LIVE importa ──
    {
      const baseLive = {
        disponivel: true, pedidosLive: 0, alteracoesRecentes: 0, incorporadosForaDoRecorte: 0,
        ultimaAtualizacao: "2026-12-03T11:55:00.000Z", ultimoPedidoEm: null, coberturaIncompleta: true,
      };
      const deAntigo = "2026-11-20";
      const cargaAntiga = montarCarga({
        de: deAntigo, ate: deAntigo, diasPorFonte: mapaDias(deAntigo, deAntigo, "central"),
        pedidos: [pedido({ data: deAntigo, pedidoId: "F1-OLD", resultado: 10 })],
        live: baseLive,
      });
      const rAntiga = (await executarTool({ de: deAntigo, ate: deAntigo }, cargaAntiga)).r;
      ok("achado1: período 100% oficial antigo com flag true → analiseCompleta true", rAntiga.ok === true
        && rAntiga.saida.cobertura.analiseCompleta === true
        && !rAntiga.saida.cobertura.motivos.some((m) => m.codigo === "cobertura_live_incompleta"));

      const cargaHoje = montarCarga({
        de: HOJE, ate: HOJE, diasPorFonte: { [HOJE]: "central" },
        pedidos: [pedido({ data: HOJE, pedidoId: "F1-HOJE", resultado: 10 })],
        live: baseLive,
      });
      const rHoje = (await executarTool({ de: HOJE, ate: HOJE }, cargaHoje)).r;
      ok("achado1: período com hoje sem pedido LIVE e flag true → segue incompleto", rHoje.ok === true
        && rHoje.saida.cobertura.analiseCompleta === false
        && rHoje.saida.cobertura.motivos.some((m) => m.codigo === "cobertura_live_incompleta"));

      const deLive = "2026-11-20";
      const cargaLive = montarCarga({
        de: deLive, ate: deLive, diasPorFonte: mapaDias(deLive, deLive, "central"),
        pedidos: [
          pedido({ data: deLive, pedidoId: "F1-MIX-OF", resultado: 10 }),
          pedido({ data: deLive, pedidoId: "F1-MIX-LIVE", fonte: "central_live", resultado: -5, liveQualidade: "provisorio" }),
        ],
        live: baseLive,
      });
      const rLive = (await executarTool({ de: deLive, ate: deLive }, cargaLive)).r;
      ok("achado1: período antigo com pedido central_live e flag true → segue incompleto", rLive.ok === true
        && rLive.saida.cobertura.analiseCompleta === false
        && rLive.saida.cobertura.motivos.some((m) => m.codigo === "cobertura_live_incompleta"));
    }

    console.log(`\nchatIaVendasPrejuizo: ${checks} checks ok`);
  } finally {
    pool.query = original;
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
