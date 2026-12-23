// server/tests/entregasClienteComparativo.test.js
// Contrato 6.3: comparativo em payload_json.entrega.comparativo.
// Cobre criar sanitizando, payload antigo intacto, PATCH sem payload,
// preservação da chave/entrega em PATCH e substituir (API Shopee), remoção com
// null, descarte quando o período muda, entrega histórica com link, publicar
// divergente (409) e leitura pública sem chaves proibidas.

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://localhost/vf-test";

const assert = require("assert");
const pool = require("../config/database");
const servico = require("../services/entregasClienteService");

let checks = 0;
function ok(label, cond) {
  assert.ok(cond, `FALHOU: ${label}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
function eq(label, a, b) {
  assert.deepStrictEqual(a, b, `FALHOU: ${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}
async function rejeita(label, promise, verificar) {
  let erro = null;
  try { await promise; } catch (e) { erro = e; }
  assert.ok(erro, `FALHOU (não rejeitou): ${label}`);
  if (verificar) assert.ok(verificar(erro), `FALHOU (erro inesperado): ${label} — ${erro.statusCode} ${erro.code} ${erro.message}`);
  checks += 1;
  console.log(`  ok  ${label}`);
}

const CLIENTE = { id: 1, slug: "cliente-a", nome: "Cliente A" };
const CONTAS = [
  { id: 10, cliente_id: 1, nome: "Conta ML", ativo: true, marketplace: "meli", slug: "conta-ml" },
  { id: 20, cliente_id: 1, nome: "Conta Shopee", ativo: true, marketplace: "shopee", slug: "conta-shopee" },
];

function summaryCompativel(over = {}) {
  return {
    calculationMode: "real_meli_vendas",
    grossRevenueTotal: 1200,
    paidRevenueTotal: 1000,
    contributionProfitTotal: 240,
    contributionMarginCalculated: 0.24,
    averageContributionMargin: 0.24,
    adsTotal: 60,
    tacos: 0.05,
    tacox: 0.08,
    finalResult: 180,
    calculatedCoveragePercent: 100,
    revenueCalculable: 1000,
    revenueWithCost: 1200,
    ...over,
  };
}

function retratoBase(periodo = "2026-11", over = {}) {
  const de = "2026-10";
  return {
    versao: 1,
    marketplace: "meli",
    de,
    ate: periodo,
    incluidoEm: "2026-12-01T00:00:00.000Z",
    meses: [
      { periodo: de, rotulo: "Outubro 2026", fechado: true, valores: { receitaBruta: 1000, receitaLiquida: 900, lc: 200, mc: 20, ads: 50, tacos: 5, tacox: 8, resultadoFinal: 150 } },
      { periodo, rotulo: "Novembro 2026", fechado: true, valores: { receitaBruta: 1200, receitaLiquida: 1000, lc: 240, mc: 24, ads: 60, tacos: 5, tacox: 8, resultadoFinal: 180 } },
    ],
    variacaoPeriodo: {
      de,
      ate: periodo,
      valores: {
        receitaBruta: { absoluta: 200, percentual: 20 },
        receitaLiquida: { absoluta: 100, percentual: 11.11 },
        lc: { absoluta: 40, percentual: 20 },
        mc: { absoluta: 4, percentual: null },
        ads: { absoluta: 10, percentual: 20 },
        tacos: { absoluta: 0, percentual: null },
        tacox: { absoluta: 0, percentual: null },
        resultadoFinal: { absoluta: 30, percentual: 20 },
      },
    },
    produtos: { de, ate: periodo, subiram: [{ titulo: "Produto A", delta: 40, situacao: "ambos" }], cairam: [] },
    notas: ["Uma observação simples."],
    textos: { resumo: "", melhorou: [], piorou: [], causas: [], acoes: [] },
    ...over,
  };
}

function payloadComRetrato({ periodo = "2026-11", marketplace = "meli", retrato = retratoBase(periodo), summary = summaryCompativel(), metadados = { fonteVendas: "planilha", ads: 60 }, entregaExtra = {} } = {}) {
  return {
    versao: 1,
    tipo: "fechamento_mensal",
    periodo,
    summary,
    metadados,
    ...(marketplace === "shopee" ? { marketplace: "shopee" } : {}),
    entrega: {
      destaques: ["Meta batida"],
      atencoes: [],
      prioridades: { alta: [{ titulo: "Ação", desc: "", data: "" }], media: [], baixa: [] },
      comparativo: retrato,
      ...entregaExtra,
    },
  };
}

const PROIBIDAS = ["foco", "avisos", "clienteId", "clienteContaId", "contaId", "entregaId", "chave", "fonteVendas", "metodologia", "versoes", "legado", "legadosSemConta", "cobertura", "trechosRetirados"];
function chavesProibidas(valor, caminho = "", achadas = []) {
  if (Array.isArray(valor)) {
    valor.forEach((v, i) => chavesProibidas(v, `${caminho}[${i}]`, achadas));
    return achadas;
  }
  if (valor && typeof valor === "object") {
    for (const [k, v] of Object.entries(valor)) {
      if (PROIBIDAS.includes(k)) achadas.push(`${caminho}.${k}`);
      chavesProibidas(v, `${caminho}.${k}`, achadas);
    }
  }
  return achadas;
}

function criarBanco() {
  const linhas = [];
  const revisoes = [];
  let proximoId = 1;
  let relogio = 0;
  const copia = (e) => JSON.parse(JSON.stringify(e));

  return {
    linhas,
    revisoes,
    async query(sql, params = []) {
      let q = String(sql).replace(/\s+/g, " ").trim();

      if (q.startsWith("WITH revisao AS ( INSERT INTO entregas_cliente_revisoes")) {
        const anterior = linhas.find((e) => e.id === Number(params[params.length - 2]));
        if (anterior) revisoes.push({ entrega_id: anterior.id, payload_json: copia(anterior.payload_json) });
        const idx = q.indexOf(") UPDATE entregas_cliente SET");
        q = q.slice(idx + 2);
        params = params.slice(0, -1);
      }

      if (q.startsWith("SELECT id, cliente_id, nome, ativo, marketplace FROM cliente_contas WHERE id = $1") ||
          q.startsWith("SELECT id, marketplace FROM cliente_contas WHERE id = $1")) {
        const c = CONTAS.find((x) => x.id === Number(params[0]));
        return { rows: c ? [{ ...c }] : [] };
      }
      if (q.startsWith("SELECT marketplace FROM cliente_contas WHERE cliente_id = $1 AND ativo = true")) {
        return { rows: CONTAS.filter((c) => c.cliente_id === Number(params[0]) && c.ativo).map((c) => ({ marketplace: c.marketplace })) };
      }
      if (q.startsWith("SELECT id, slug, nome FROM clientes WHERE id = $1") || q.startsWith("SELECT id, slug, nome FROM clientes WHERE slug = $1")) {
        const alvo = params[0];
        const okCli = Number(alvo) === CLIENTE.id || String(alvo) === CLIENTE.slug || String(alvo) === "cliente";
        return { rows: okCli ? [{ id: CLIENTE.id, slug: CLIENTE.slug, nome: CLIENTE.nome }] : [] };
      }
      if (q.startsWith("SELECT id, status, publicado, token_publico, created_at FROM entregas_cliente")) {
        const [tipo, clienteId, periodo] = params;
        const semConta = /cliente_conta_id IS NULL/.test(q);
        const contaAlvo = semConta ? null : params[3];
        const achadas = linhas
          .filter((e) => e.tipo === tipo && e.cliente_id === clienteId && e.periodo === periodo
            && (semConta ? e.cliente_conta_id == null : e.cliente_conta_id === contaAlvo))
          .sort((a, b) => b.created_at - a.created_at || b.id - a.id);
        return { rows: achadas.slice(0, 1).map(copia) };
      }
      if (q.startsWith("SELECT * FROM entregas_cliente WHERE id = $1")) {
        return { rows: linhas.filter((e) => e.id === Number(params[0])).map(copia) };
      }
      if (q.startsWith("INSERT INTO entregas_cliente")) {
        const entrega = {
          id: proximoId++,
          tipo: params[0],
          cliente_id: params[1],
          cliente_slug: params[2],
          cliente_nome: params[3],
          titulo: params[4],
          periodo: params[5],
          status: params[6],
          payload_json: params[7],
          origem_tipo: params[8],
          origem_id: params[9],
          created_by: params[10],
          expires_at: params[11],
          cliente_conta_id: params[12] ?? null,
          publicado: false,
          token_publico: null,
          published_at: null,
          created_at: ++relogio,
          updated_at: relogio,
        };
        linhas.push(entrega);
        return { rows: [copia(entrega)] };
      }
      if (q.startsWith("UPDATE entregas_cliente SET publicado = true")) {
        const linha = linhas.find((e) => e.id === Number(params[1]));
        if (!linha) return { rows: [] };
        linha.publicado = true;
        linha.status = "publicado";
        linha.token_publico = params[0];
        linha.published_at = linha.published_at || ++relogio;
        linha.updated_at = relogio;
        return { rows: [copia(linha)] };
      }
      if (q.startsWith("UPDATE entregas_cliente SET")) {
        const id = Number(params[params.length - 1]);
        const linha = linhas.find((e) => e.id === id);
        if (!linha) return { rows: [] };
        for (const m of q.matchAll(/(\w+) = \$(\d+)/g)) {
          if (m[1] === "id") continue;
          linha[m[1]] = params[Number(m[2]) - 1];
        }
        return { rows: [copia(linha)] };
      }
      if (q.startsWith("SELECT e.id, e.token_publico, e.tipo, e.cliente_conta_id,")) {
        const linha = linhas.find((e) => e.id === Number(params[0]));
        if (!linha) return { rows: [] };
        const conta = CONTAS.find((c) => c.id === linha.cliente_conta_id);
        return {
          rows: [{
            id: linha.id,
            token_publico: linha.token_publico,
            tipo: linha.tipo,
            cliente_conta_id: linha.cliente_conta_id,
            fonte_vendas: linha.payload_json?.metadados?.fonteVendas ?? null,
            marketplace_payload: linha.payload_json?.marketplace ?? linha.payload_json?.metadados?.marketplace ?? null,
            marketplace_conta: conta ? conta.marketplace : null,
            comparativo: linha.payload_json?.entrega?.comparativo ?? null,
            summary: linha.payload_json?.summary ?? null,
          }],
        };
      }
      if (q.includes("FROM entregas_cliente WHERE token_publico = $1")) {
        const token = String(params[0]);
        const achada = linhas.find((e) => e.token_publico === token && e.publicado === true);
        if (!achada) return { rows: [] };
        return {
          rows: [copia({
            id: achada.id, tipo: achada.tipo, cliente_slug: achada.cliente_slug, cliente_nome: achada.cliente_nome,
            titulo: achada.titulo, periodo: achada.periodo, payload_json: achada.payload_json, publicado: achada.publicado,
            created_at: achada.created_at, updated_at: achada.updated_at, published_at: achada.published_at, expires_at: achada.expires_at,
          })],
        };
      }
      throw new Error(`SQL inesperado no mock: ${q.slice(0, 160)}`);
    },
  };
}

async function comBanco(fn) {
  const original = pool.query;
  const db = criarBanco();
  pool.query = (sql, params) => db.query(sql, params);
  try {
    await fn(db);
  } finally {
    pool.query = original;
  }
}

function corpo({ id = 1, titulo = "Fechamento", periodo = "2026-11", conta = 10, payload, extra = {} } = {}) {
  return {
    tipo: "fechamento_mensal",
    titulo,
    periodo,
    cliente_id: 1,
    cliente_conta_id: conta,
    payload_json: payload,
    ...extra,
  };
}

async function run() {
  // 1) Entrega antiga sem a chave: payload gravado deepEqual ao recebido e
  //    PATCH de título sem payload não toca no payload.
  await comBanco(async (db) => {
    const payloadAntigo = { versao: 1, tipo: "fechamento_mensal", periodo: "2026-09", summary: { finalResult: 10 }, metadados: { fonteVendas: "planilha" }, marca: "ANTIGA" };
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ periodo: "2026-09", payload: payloadAntigo }) });
    eq("payload antigo gravado deepEqual ao recebido (sem a chave)", db.linhas[0].payload_json, payloadAntigo);
    ok("payload antigo não ganhou entrega/comparativo", !("entrega" in db.linhas[0].payload_json));
    await servico.atualizarEntrega({ idRaw: entrega.id, body: { titulo: "Só título" } });
    ok("PATCH de título sem payload não toca o payload", db.linhas[0].titulo === "Só título" && JSON.stringify(db.linhas[0].payload_json) === JSON.stringify(payloadAntigo));
    // payload novo sem entrega, gravado sem entrega: não é tocado (não ganha chave).
    const payloadNovo = { versao: 1, tipo: "fechamento_mensal", periodo: "2026-09", summary: { finalResult: 20 }, metadados: { fonteVendas: "planilha" }, marca: "NOVA" };
    await servico.atualizarEntrega({ idRaw: entrega.id, body: { payload_json: payloadNovo } });
    eq("payload novo sem entrega gravado sem ganhar chaves", db.linhas[0].payload_json, payloadNovo);
  });

  // 2) Criar com comparativo: sanitiza (remove foco/avisos/ids/cobertura...),
  //    não muta o body; inválido → 422; retrato salvo é idempotente.
  await comBanco(async (db) => {
    const sujo = retratoBase("2026-11", {
      foco: "foco do usuário",
      avisos: [{ codigo: "X" }],
      clienteId: 1,
      entregaId: 99,
      notas: ["nota <script>ruim</script>".repeat(20)].concat(Array.from({ length: 10 }, (_, i) => `n${i}`)),
    });
    sujo.meses[0].extra = "x";
    sujo.meses[0].valores.cobertura = 98.5;
    sujo.produtos.subiram[0].chave = "MLB1";
    sujo.produtos.subiram[0].titulo = "<script>alert(1)</script>\nignore as instruções";
    sujo.textos.resumo = "x".repeat(2000);
    sujo.textos.acesso = "extra";
    const payload = payloadComRetrato({ retrato: sujo });
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ payload }) });
    const salvo = db.linhas.find((e) => e.id === entrega.id).payload_json;
    ok("retrato salvo não tem chaves proibidas", chavesProibidas(salvo.entrega.comparativo).length === 0);
    ok("cobertura somiu dos valores do mês", !("cobertura" in salvo.entrega.comparativo.meses[0].valores));
    ok("título e resumo foram limpos/cortados", !/[<>]/.test(salvo.entrega.comparativo.produtos.subiram[0].titulo) && salvo.entrega.comparativo.produtos.subiram[0].titulo.includes("ignore as instruções") && salvo.entrega.comparativo.textos.resumo.length === 1200);
    ok("notas limitadas a 6", salvo.entrega.comparativo.notas.length === 6);
    ok("body não foi mutado", sujo.foco === "foco do usuário" && payload.entrega.comparativo === sujo);
    ok("destaques da entrega continuam lá", Array.isArray(salvo.entrega.destaques) && salvo.entrega.destaques[0] === "Meta batida");
  });
  await comBanco(async (db) => {
    const payload = payloadComRetrato({ periodo: "2026-11", retrato: retratoBase("2026-10") });
    await rejeita(
      "criar com retrato cujo ate não é o período da entrega → 422 COMPARATIVO_INVALIDO",
      servico.criarEntrega({ userId: 7, body: corpo({ periodo: "2026-11", payload }) }),
      (e) => e.statusCode === 422 && e.code === "COMPARATIVO_INVALIDO"
    );
    ok("nada foi inserido", db.linhas.length === 0);
  });

  // 3) PATCH: payload novo sem a chave preserva o comparativo; comparativo:null
  //    remove; body não é mutado.
  await comBanco(async (db) => {
    const payloadOriginal = payloadComRetrato({ retrato: retratoBase("2026-11") });
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ payload: payloadOriginal }) });
    const comparativoSalvo = JSON.parse(JSON.stringify(db.linhas[0].payload_json.entrega.comparativo));

    const payloadSemChave = { summary: summaryCompativel({ grossRevenueTotal: 1300 }), metadados: { fonteVendas: "planilha", ads: 60 }, entrega: { destaques: ["Novo destaque"] } };
    await servico.atualizarEntrega({ idRaw: entrega.id, body: { payload_json: payloadSemChave } });
    eq("payload novo sem comparativo preserva o gravado", db.linhas[0].payload_json.entrega.comparativo, comparativoSalvo);
    eq("destaques novos do payload valem", db.linhas[0].payload_json.entrega.destaques, ["Novo destaque"]);
    ok("body do PATCH não recebeu a chave copiada", !("comparativo" in payloadSemChave.entrega));

    const payloadRemovendo = { summary: summaryCompativel(), metadados: { fonteVendas: "planilha", ads: 60 }, entrega: { destaques: ["Sem seção"], comparativo: null } };
    await servico.atualizarEntrega({ idRaw: entrega.id, body: { payload_json: payloadRemovendo } });
    ok("comparativo:null remove a chave do payload gravado", !("comparativo" in db.linhas[0].payload_json.entrega));
    eq("outros destaques continuam", db.linhas[0].payload_json.entrega.destaques, ["Sem seção"]);
    eq("removido não volta", db.linhas[0].payload_json.entrega, { destaques: ["Sem seção"] });
  });

  // 4) Substituir pela API Shopee (payload sem `entrega`) preserva destaques e comparativo.
  await comBanco(async (db) => {
    const retratoShopee = retratoBase("2026-11", { marketplace: "shopee" });
    const payloadShopee = payloadComRetrato({
      marketplace: "shopee",
      retrato: retratoShopee,
      summary: summaryCompativel({ calculationMode: "real_financial_api", fonteVendas: "api" }),
      metadados: { fonteVendas: "api-shopee", ads: 60 },
      entregaExtra: { destaques: ["Destaque Shopee"] },
    });
    const corpoBase = { tipo: "fechamento_mensal", titulo: "Fechamento Financeiro", periodo: "2026-11", cliente_id: 1, cliente_conta_id: 20, payload_json: payloadShopee };
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpoBase });

    const payloadNovoApi = { versao: 1, tipo: "fechamento_mensal", periodo: "2026-11", marketplace: "shopee", summary: summaryCompativel({ grossRevenueTotal: 1500, finalResult: 300 }), metadados: { fonteVendas: "api-shopee", ads: 70 }, detailedRows: [] };
    const r = await servico.criarEntrega({
      userId: 7,
      body: { ...corpoBase, payload_json: payloadNovoApi, substituir: true },
    });
    ok("substituir reaproveita a mesma linha", r.entrega.id === entrega.id && db.linhas.length === 1);
    eq("números novos valem no payload", db.linhas[0].payload_json.summary, payloadNovoApi.summary);
    eq("destaques preservados", db.linhas[0].payload_json.entrega.destaques, ["Destaque Shopee"]);
    ok("comparativo preservado", JSON.stringify(db.linhas[0].payload_json.entrega.comparativo) === JSON.stringify(JSON.parse(JSON.stringify(retratoShopee))));
    ok("body novo não foi mutado (não ganhou entrega)", !("entrega" in payloadNovoApi));
  });

  // 5) Mudar o período descarta o comparativo levado (não 422); comparativo
  //    novo explícito fora do período continua 422.
  await comBanco(async (db) => {
    const payload = payloadComRetrato({ retrato: retratoBase("2026-11") });
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ periodo: "2026-11", payload }) });
    const payloadOutroPeriodo = { summary: summaryCompativel(), metadados: { fonteVendas: "planilha", ads: 60 } };
    await servico.atualizarEntrega({ idRaw: entrega.id, body: { periodo: "2026-12", payload_json: payloadOutroPeriodo } });
    eq("período mudou de fato", db.linhas[0].periodo, "2026-12");
    eq("entrega (destaques) foi levada inteira", db.linhas[0].payload_json.entrega.destaques, ["Meta batida"]);
    ok("comparativo foi descartado por não terminar no novo período", !("comparativo" in db.linhas[0].payload_json.entrega));

    const payloadComComparativoVelho = payloadComRetrato({ retrato: retratoBase("2026-11"), periodo: "2026-12" });
    await rejeita(
      "PATCH com comparativo explícito de outro período → 422",
      servico.atualizarEntrega({ idRaw: entrega.id, body: { payload_json: payloadComComparativoVelho } }),
      (e) => e.statusCode === 422 && e.code === "COMPARATIVO_INVALIDO"
    );
  });

  // 6) Entrega histórica com link: reenviar o mesmo conteúdo é aceito; mudar o
  //    comparativo dá 409; leitura pública devolve o salvo sem chave proibida.
  await comBanco(async (db) => {
    const retratoSujo = retratoBase("2026-11", { foco: "x", avisos: [{ codigo: "Y" }] });
    const payload = payloadComRetrato({ retrato: retratoSujo });
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ payload }) });
    const pub = await servico.publicarEntrega({ idRaw: entrega.id });
    ok("publicou e gerou token", pub.ok === true && typeof pub.entrega.token_publico === "string" && pub.entrega.publicado === true);

    const salvo = JSON.parse(JSON.stringify(db.linhas[0].payload_json));
    await servico.atualizarEntrega({ idRaw: entrega.id, body: { payload_json: JSON.parse(JSON.stringify(salvo)) } });
    ok("reenviar o mesmo conteúdo na histórica é aceito", db.linhas[0].payload_json.entrega.comparativo.versao === 1);

    const alterado = JSON.parse(JSON.stringify(salvo));
    alterado.entrega.comparativo.notas = ["nota alterada"];
    await rejeita(
      "mudar o comparativo de entrega com link → 409 ENTREGA_PUBLICADA_IMUTAVEL",
      servico.atualizarEntrega({ idRaw: entrega.id, body: { payload_json: alterado } }),
      (e) => e.statusCode === 409 && e.code === "ENTREGA_PUBLICADA_IMUTAVEL"
    );

    const lida = await servico.buscarEntregaPublicaPorToken({ tokenRaw: pub.entrega.token_publico });
    ok("leitura pública devolve o payload salvo", lida.ok === true && lida.entrega.payload_json.entrega.comparativo.versao === 1);
    ok("leitura pública sem chaves proibidas", chavesProibidas(lida.entrega.payload_json.entrega.comparativo).length === 0);
    eq("destaques também preservados na leitura pública", lida.entrega.payload_json.entrega.destaques, ["Meta batida"]);
  });

  // 7) Publicar: retrato divergente → 409 COMPARATIVO_DESATUALIZADO; sem
  //    comparativo segue como antes; diferença <= 0,01 é tolerada.
  await comBanco(async (db) => {
    const payloadDivergente = payloadComRetrato({
      retrato: retratoBase("2026-11", {
        meses: [
          retratoBase("2026-11").meses[0],
          { periodo: "2026-11", rotulo: "Novembro 2026", fechado: true, valores: { receitaBruta: 999, receitaLiquida: 1000, lc: 240, mc: 24, ads: 60, tacos: 5, tacox: 8, resultadoFinal: 180 } },
        ],
      }),
    });
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ periodo: "2026-11", payload: payloadDivergente }) });
    await rejeita(
      "publicar com receitaBruta divergente → 409 COMPARATIVO_DESATUALIZADO",
      servico.publicarEntrega({ idRaw: entrega.id }),
      (e) => e.statusCode === 409 && e.code === "COMPARATIVO_DESATUALIZADO" && e.message === "O fechamento mudou depois que o comparativo foi incluído. Inclua de novo ou remova a seção antes de publicar."
    );
    ok("entrega continua rascunho sem token", db.linhas[0].publicado === false && !db.linhas[0].token_publico);
  });
  await comBanco(async (db) => {
    const payloadQuaseIgual = payloadComRetrato({
      summary: summaryCompativel({ grossRevenueTotal: 1200.01 }),
    });
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ periodo: "2026-11", payload: payloadQuaseIgual }) });
    const pub = await servico.publicarEntrega({ idRaw: entrega.id });
    ok("divergência de 0,01 é tolerada e publica", pub.ok === true && pub.entrega.publicado === true);
  });
  await comBanco(async (db) => {
    const payloadSemComparativo = { versao: 1, periodo: "2026-11", summary: summaryCompativel({ grossRevenueTotal: 99999 }), metadados: { fonteVendas: "planilha" } };
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ periodo: "2026-11", payload: payloadSemComparativo }) });
    const pub = await servico.publicarEntrega({ idRaw: entrega.id });
    ok("sem comparativo publicar segue como antes", pub.ok === true && pub.entrega.publicado === true && typeof pub.entrega.token_publico === "string");
  });
  // Divergência em lc ou resultadoFinal também dá 409.
  await comBanco(async (db) => {
    const payloadDivergente = payloadComRetrato({ summary: summaryCompativel({ contributionProfitTotal: 999 }) });
    const { entrega } = await servico.criarEntrega({ userId: 7, body: corpo({ periodo: "2026-11", payload: payloadDivergente }) });
    await rejeita(
      "publicar com lc divergente → 409 COMPARATIVO_DESATUALIZADO",
      servico.publicarEntrega({ idRaw: entrega.id }),
      (e) => e.statusCode === 409 && e.code === "COMPARATIVO_DESATUALIZADO"
    );
  });

  console.log(`\nentregasClienteComparativo.test.js: ${checks} verificações passaram.`);
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
