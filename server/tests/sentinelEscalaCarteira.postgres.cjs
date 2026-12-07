// server/tests/sentinelEscalaCarteira.postgres.cjs
//
// S2 — carteira inteira (77 contas ML com a distribuição REAL de volume de 07/12/2026) contra PostgreSQL LOCAL descartável:
//   SENTINEL_TEST_DATABASE_URL=postgres://vf@127.0.0.1:<porta>/postgres node tests/sentinelEscalaCarteira.postgres.cjs
// ML é fixture no nível do mlFetch (contador de chamadas, 429/401 injetáveis). Nunca lê server/.env; nunca chama o ML real.
//
// Cobre: admissão progressiva, justiça (nenhuma conta esquecida), orçamento global/por conta esgotando, reinício no meio
// com checkpoint preservado, 401 isolado, 429 ⇒ pausa global sem quarentena, pausa da Central LIVE respeitada, nenhuma
// duplicação, fast path (0 chamadas para inalterados), mudança de custo reprocessada, Billing `*` junto com o polling.

const assert = require("assert");
const { Pool, Client } = require("pg");

const baseUrl = process.env.SENTINEL_TEST_DATABASE_URL;
if (!baseUrl) throw new Error("Defina SENTINEL_TEST_DATABASE_URL (PostgreSQL local).");
const parsed = new URL(baseUrl);
if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) throw new Error("LOCAL_DATABASE_REQUIRED");
const dbName = `vf_sentinel_escala_${Date.now()}`;
const testUrl = new URL(baseUrl);
testUrl.pathname = `/${dbName}`;
process.env.DATABASE_URL = testUrl.toString();
process.env.SENTINEL_INCIDENTES_ENABLED = "0"; // incidentes têm teste próprio; aqui o foco é agendamento/volume
const criarClient = () => new Client({ connectionString: testUrl.toString(), ssl: false });

const { ensureSentinelSchema, ensureSentinelConciliacaoSchema } = require("../services/sentinel/sentinelSchema");
const W = require("../services/sentinel/sentinelPollingWorker");
const { executarTick } = require("../workers/sentinelWorker");
const { executarColeta } = require("../services/sentinel/sentinelConciliacaoColetor");
const repoConc = require("../services/sentinel/sentinelConciliacaoRepositorio");

let checks = 0;
function ok(label, cond) { assert.ok(cond, `FALHOU: ${label}`); checks += 1; console.log(`  ok  ${label}`); }
function eq(label, a, b) { assert.deepStrictEqual(a, b, `FALHOU: ${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); checks += 1; console.log(`  ok  ${label}`); }

// Contas elegíveis de produção (07/12) e pedidos/dia medidos (seção 1.2 do handoff); as demais ~10/dia, ~20 delas < 5/dia.
const ELEGIVEIS = [1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19, 21, 23, 24, 25, 27, 30, 31, 34, 35, 37, 38, 39, 41, 42, 43, 45,
  46, 47, 48, 49, 50, 51, 58, 62, 65, 66, 67, 71, 76, 81, 82, 83, 86, 87, 90, 92, 94, 95, 97, 98, 102, 103, 110, 148, 149, 150, 151, 152,
  204, 206, 229, 243, 244, 246, 248, 253, 255, 257, 259, 260, 262];
const VOLUME = { 66: 465, 253: 211, 260: 204, 25: 158, 9: 110, 255: 94, 35: 93, 86: 93, 83: 89, 23: 78, 98: 76, 11: 74, 81: 64, 71: 61,
  31: 53, 30: 47, 229: 41, 46: 39, 42: 37 };
const SEM_CUSTO = new Set([7, 23, 30, 31, 35, 45, 50, 103, 148, 243, 257, 260, 262]);
const BLOQUEADA = 152;
const volumeDia = (id, i) => VOLUME[id] ?? (i % 4 === 0 ? 3 : 12);
const LOOKBACK_H = 6;
const pedidosNaJanela = (id, i) => Math.max(1, Math.round(volumeDia(id, i) * LOOKBACK_H / 24));
const seller = (conta) => String(900000 + conta);

const H = 3600 * 1000;
const T0 = Date.now();
const iso = (ms) => new Date(ms).toISOString();

// ── ML FALSO (multi-seller) ─────────────────────────────────────────────────────────────────────────
function criarMl(contas) {
  const porSeller = new Map(); // seller → Map(id → order)
  const packs = new Map();     // packId → { shipment, orders }
  const fretes = new Map();    // shipment → cost
  contas.forEach((conta, i) => {
    const s = seller(conta);
    const m = new Map();
    const n = pedidosNaJanela(conta, i);
    for (let k = 0; k < n; k += 1) {
      const id = conta * 100000 + k;
      // ~10% em pack de 2 (k par com o próximo)
      const emPack = k % 10 === 0 && k + 1 < n;
      const doPack = k % 10 === 1 && k >= 1;
      const ship = emPack || doPack ? 7000000 + conta * 1000 + (k - (doPack ? 1 : 0)) : 5000000 + id;
      const pack = emPack || doPack ? 8000000 + conta * 1000 + (k - (doPack ? 1 : 0)) : null;
      if (pack && emPack) packs.set(String(pack), { shipment: ship, orders: [id, id + 1] });
      fretes.set(String(ship), 15 + (k % 7));
      m.set(String(id), {
        id, status: "paid", pack_id: pack, seller: { id: Number(s) },
        date_created: iso(T0 - 8 * H), date_last_updated: iso(T0 - ((k * 997) % (LOOKBACK_H * 3600 - 300)) * 1000 - 60000),
        shipping: { id: ship, logistic_type: "cross_docking" },
        order_items: [{ item: { id: `MLB${(k % 3) + 1}`, title: "P", seller_sku: null, variation_id: null }, quantity: 1, unit_price: 100 + (k % 5), sale_fee: 12 }],
      });
    }
    porSeller.set(s, m);
  });
  const ml = { porSeller, log: [], violacoes: [], respostaForcada: null };
  ml.fn = async (_c, p, opts = {}) => {
    const s = String(opts.mlUserId);
    ml.log.push({ s, p });
    if (opts.noRefresh !== true) ml.violacoes.push(`sem noRefresh ${p}`);
    if (ml.respostaForcada) { const f = ml.respostaForcada(s, p); if (f) return f; }
    const pedidos = porSeller.get(s);
    if (!pedidos) return { ok: false, status: 404, data: null };
    if (p.startsWith("/orders/search")) {
      const qs = new URLSearchParams(p.split("?")[1]);
      const from = Date.parse(qs.get("order.date_last_updated.from").replace("-00:00", "Z"));
      const to = Date.parse(qs.get("order.date_last_updated.to").replace("-00:00", "Z"));
      const offset = Number(qs.get("offset") || 0); const limit = Number(qs.get("limit") || 50);
      const dentro = [...pedidos.values()].filter((o) => { const t = Date.parse(o.date_last_updated); return t >= from && t <= to; })
        .sort((a, b) => Date.parse(a.date_last_updated) - Date.parse(b.date_last_updated));
      return { ok: true, status: 200, data: { paging: { total: dentro.length, offset, limit }, results: dentro.slice(offset, offset + limit) } };
    }
    const mo = /^\/orders\/(\d+)$/.exec(p);
    if (mo) { const o = pedidos.get(mo[1]); return { ok: !!o, status: o ? 200 : 404, data: o || null }; }
    const mp = /^\/packs\/(\d+)$/.exec(p);
    if (mp) { const k = packs.get(mp[1]); return k ? { ok: true, status: 200, data: { id: Number(mp[1]), shipment: { id: k.shipment }, orders: k.orders.map((id) => ({ id })) } } : { ok: false, status: 404, data: null }; }
    const ms_ = /^\/shipments\/(\d+)\/costs$/.exec(p);
    if (ms_) { const f = fretes.get(ms_[1]); return f !== undefined ? { ok: true, status: 200, data: { senders: [{ user_id: opts.mlUserId, cost: f }], receiver: { cost: 0 } } } : { ok: false, status: 404, data: null }; }
    if (p.startsWith("/billing/") || /\/discounts$/.test(p)) return { ok: true, status: 200, data: { results: [], errors: [], paging: { total: 0 }, details: [] } };
    ml.violacoes.push(`rota inesperada ${p}`);
    return { ok: false, status: 404, data: null };
  };
  ml.zerar = () => { ml.log.length = 0; };
  ml.contar = (re) => ml.log.filter((l) => !re || re.test(l.p)).length;
  ml.porConta = () => { const m = new Map(); for (const l of ml.log) { const c = Number(l.s) - 900000; m.set(c, (m.get(c) || 0) + 1); } return m; };
  ml.total = () => [...porSeller.values()].reduce((s, m) => s + m.size, 0);
  return ml;
}

const silenciar = async (fn) => {
  const o = [console.log, console.warn, console.error];
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { [console.log, console.warn, console.error] = o; }
};

async function main() {
  const admin = new Pool({ connectionString: baseUrl, ssl: false, max: 1 });
  await admin.query(`CREATE DATABASE "${dbName}"`);
  const pool = new Pool({ connectionString: testUrl.toString(), ssl: false, max: 6 });
  pool.on("error", () => {});
  const q = async (sql, p) => (await pool.query(sql, p)).rows;
  try {
    // 77 elegíveis + impedidas (cliente inativo, conta inativa, sem seller) + 1 bloqueada por env.
    await pool.query(`
      CREATE TABLE clientes (id integer PRIMARY KEY, nome text, slug text UNIQUE, ativo boolean DEFAULT true);
      CREATE TABLE cliente_contas (id integer PRIMARY KEY, cliente_id integer REFERENCES clientes(id), marketplace text,
        nome text, slug text, external_account_id text, is_primary boolean, ativo boolean);
      CREATE TABLE custos (id serial PRIMARY KEY, base_id integer NOT NULL, produto_id text NOT NULL,
        custo_produto numeric NOT NULL DEFAULT 0, imposto_percentual numeric NOT NULL DEFAULT 0,
        sku text NOT NULL DEFAULT '', sku_id text NOT NULL DEFAULT '', id_model text);
      INSERT INTO custos (base_id, produto_id, custo_produto, imposto_percentual) VALUES (1, 'MLB1', 30, 8), (1, 'MLB2', 40, 8), (1, 'MLB3', 50, 8);`);
    for (const id of ELEGIVEIS) {
      await pool.query("INSERT INTO clientes VALUES ($1, $2, $3, true)", [id, `C${id}`, `c-${id}`]);
      await pool.query("INSERT INTO cliente_contas VALUES ($1, $1, 'meli', $2, $3, $4, true, true)", [id, `Conta ${id}`, `conta-${id}`, seller(id)]);
    }
    await pool.query(`INSERT INTO clientes VALUES (4, 'C4', 'c-4', false), (56, 'C56', 'c-56', true), (107, 'C107', 'c-107', true), (500, 'C500', 'c-500', true);
      INSERT INTO cliente_contas VALUES (4, 4, 'meli', 'x', 'x4', '900004', true, true), (56, 56, 'meli', 'x', 'x56', '900056', true, false),
        (107, 107, 'meli', 'x', 'x107', NULL, true, true), (500, 500, 'shopee', 'x', 'x500', '777', true, true);`);
    await ensureSentinelSchema(pool);
    await ensureSentinelConciliacaoSchema(pool);

    const ml = criarMl(ELEGIVEIS);
    const resolverConta = async (contaId) => ({
      clienteId: contaId, clienteSlug: `c-${contaId}`, clienteContaId: contaId, sellerId: seller(contaId), baseId: SEM_CUSTO.has(contaId) ? null : 1,
    });
    const cfg = {
      lookbackHours: LOOKBACK_H, overlapMs: 2 * H, cicloMaxMs: 120000, contaMaxMs: 30000, maxChamadasPorConta: 500,
      maxChamadasCiclo: 3000, novasContasPorCiclo: 10, pausa429Ms: 15 * 60000, maxTentativas: 3, provisoriaMax: 100,
    };
    const selecao = { todas: true, ids: [], bloqueadas: [BLOQUEADA] };
    const estadoIncidentes = new Map();
    let estadoPacks = new Map();
    const tick = (extra = {}) => silenciar(() => executarTick({
      db: pool, allowlist: selecao, criarClient, resolverConta, mlFetchBase: ml.fn, evidenciaPromo: false,
      agendamento: { admitirNovas: true }, estadoIncidentes, estadoPacks, ...extra, config: { ...cfg, ...(extra.config || {}) },
    }));
    const checkpoints = async () => new Map((await q("SELECT cliente_conta_id, ultima_execucao_em, ultimo_date_last_updated, ultimo_erro FROM sentinel_checkpoints"))
      .map((r) => [Number(r.cliente_conta_id), r]));
    const elegiveisSemBloqueada = ELEGIVEIS.filter((id) => id !== BLOQUEADA);

    console.log(`\n▸ 1. seleção \`*\`: ${elegiveisSemBloqueada.length} contas (impedidas e bloqueada fora), ${ml.total()} pedidos na janela de ${LOOKBACK_H} h`);
    const sel = await W.listarContasMeli(pool, { bloqueadas: [BLOQUEADA] });
    eq("listarContasMeli(*) = elegíveis − bloqueada (sem cliente inativo, conta inativa, sem seller, Shopee)", sel, elegiveisSemBloqueada);

    console.log("\n▸ 2. carga inicial com admissão progressiva (10 novas/ciclo, ciclo saudável)");
    const admitidasPorCiclo = [];
    let ciclos = 0;
    let ultimo = null;
    const t0 = Date.now();
    while ((await checkpoints()).size < elegiveisSemBloqueada.length && ciclos < 20) {
      ultimo = await tick();
      ciclos += 1;
      admitidasPorCiclo.push(ultimo.admitidas.length);
    }
    const tCarga = Date.now() - t0;
    eq(`todas admitidas em ⌈76/10⌉ = 8 ciclos`, ciclos, Math.ceil(elegiveisSemBloqueada.length / 10));
    ok("nenhum ciclo admitiu mais que o limite", admitidasPorCiclo.every((n) => n <= 10));
    const cps = await checkpoints();
    ok("bloqueada e impedidas nunca processadas (sem checkpoint, sem chamada)", ![BLOQUEADA, 4, 56, 107, 500].some((id) => cps.has(id)) && !ml.porConta().has(BLOQUEADA));
    ok("todas as admitidas sem erro", [...cps.values()].every((c) => !c.ultimo_erro));
    const totalPedidos = (await q("SELECT COUNT(*)::int n, COUNT(DISTINCT (cliente_conta_id, pedido_id))::int d FROM sentinel_pedidos"))[0];
    const esperado = ELEGIVEIS.reduce((s, id, i) => s + (id === BLOQUEADA ? 0 : pedidosNaJanela(id, i)), 0);
    eq("todos os pedidos gravados, sem duplicação", [totalPedidos.n, totalPedidos.d], [esperado, esperado]);
    ok("toda chamada com noRefresh", ml.violacoes.length === 0);
    const semCusto = (await q("SELECT DISTINCT estado_margem FROM sentinel_pedidos WHERE cliente_conta_id = ANY($1::int[])", [[...SEM_CUSTO]])).map((r) => r.estado_margem);
    eq("conta sem base de custos é monitorada como sem_custo (sem afirmar prejuízo)", semCusto, ["sem_custo"]);
    console.log(`     carga inicial: ${ciclos} ciclos, ${ml.contar()} chamadas, ${tCarga} ms`);

    console.log("\n▸ 3. regime: nada mudou no ML ⇒ fast path (só /orders/search; 0 escritas)");
    await tick(); // ciclo de verificação dos packs (memória do worker começa vazia neste processo de teste? não: já verificados na carga)
    ml.zerar();
    const antes = JSON.stringify(await q("SELECT cliente_conta_id, pedido_id, updated_at, payload_hash FROM sentinel_pedidos ORDER BY 1, 2"));
    const tR = Date.now();
    const reg = await tick();
    const tRegime = Date.now() - tR;
    eq("todas as 76 contas atendidas, nenhuma adiada", [reg.contas.length, reg.adiadas.length], [76, 0]);
    eq("chamadas no regime = só as buscas (/orders/search), nenhuma /packs, /orders/:id ou frete", ml.contar(), ml.contar(/^\/orders\/search/));
    ok("inalterados > 0 e nenhuma linha regravada", reg.inalterados > 0 && JSON.stringify(await q("SELECT cliente_conta_id, pedido_id, updated_at, payload_hash FROM sentinel_pedidos ORDER BY 1, 2")) === antes);
    console.log(`     regime: ${ml.contar()} chamadas (${(ml.contar() / 76).toFixed(2)}/conta), inalterados=${reg.inalterados}, ${tRegime} ms`);

    console.log("\n▸ 4. mudanças reais continuam sendo processadas");
    const c66 = ml.porSeller.get(seller(66));
    const alvo = c66.get("6600003");
    alvo.status = "cancelled"; alvo.date_last_updated = iso(Date.now() - 1000);
    ml.zerar();
    const mud = await tick();
    eq("pedido com date nova reprocessado (status cancelado gravado)", (await q("SELECT status_ml FROM sentinel_pedidos WHERE pedido_id = '6600003'"))[0].status_ml, "cancelled");
    ok("só a conta 66 fez chamada além da busca", [...ml.porConta()].every(([c, n]) => c === 66 || n === ml.log.filter((l) => l.s === seller(c) && /search/.test(l.p)).length));
    ok("gravado contabilizado", mud.contas.find((c) => c.contaId === 66).porResultado.gravado >= 1);
    // custo muda na base ⇒ pedidos na sobreposição com aquele item são recalculados SEM chamada extra ao ML
    await pool.query("UPDATE custos SET custo_produto = 31 WHERE produto_id = 'MLB1'");
    ml.zerar();
    await tick();
    const custos = await q(`SELECT DISTINCT (itens->0->>'custo_unitario')::numeric c FROM sentinel_pedidos
      WHERE itens->0->>'item_id' = 'MLB1' AND estado_margem = 'confirmada' AND ml_date_last_updated >= $1`, [iso(Date.now() - 2 * H + 60000)]);
    eq("base de custos mudou ⇒ pedidos da sobreposição com o item recalculados (custo 31)", custos.map((r) => Number(r.c)), [31]);
    // provisória nunca usa o atalho
    await pool.query("UPDATE sentinel_pedidos SET estado_margem = 'provisoria' WHERE pedido_id = '2500004'");
    ml.zerar();
    const prov = await tick();
    ok("pedido provisório é reprocessado (frete consultado de novo)", prov.contas.find((c) => c.contaId === 25).chamadasMl > 1);

    console.log("\n▸ 5. orçamento GLOBAL esgota ⇒ adiadas atendidas primeiro no ciclo seguinte (justiça, nenhuma esquecida)");
    for (const [, m] of ml.porSeller) for (const o of m.values()) o.date_last_updated = iso(Date.now() - 5000); // tudo mudou
    const servidas = new Set();
    let cicloOrc = 0;
    const ordensOrc = [];
    while (servidas.size < 76 && cicloOrc < 30) {
      const r = await tick({ config: { maxChamadasCiclo: 400, maxChamadasPorConta: 150 } });
      cicloOrc += 1;
      ordensOrc.push(r);
      r.contas.forEach((c) => { servidas.add(c.contaId); ok(`ciclo ${cicloOrc}: conta ${c.contaId} ≤ teto por conta`, c.chamadasMl <= 150); });
      ok(`ciclo ${cicloOrc}: orçamento global respeitado (${r.chamadas} ≤ 400 + teto de 1 conta)`, r.chamadas <= 400 + 150);
    }
    eq("todas as 76 contas atendidas mesmo com orçamento curto", servidas.size, 76);
    ok("houve adiamento (o orçamento realmente esgotou)", ordensOrc.some((r) => r.adiadas.length > 0));
    for (let i = 1; i < ordensOrc.length; i += 1) {
      const adiadasAntes = ordensOrc[i - 1].adiadas;
      if (!adiadasAntes.length) continue;
      const primeira = ordensOrc[i].contas[0] && ordensOrc[i].contas[0].contaId;
      ok(`ciclo ${i + 1} começa por uma conta adiada no ciclo ${i}`, adiadasAntes.includes(primeira));
    }
    ok("a conta grande (66) não monopolizou: no 1º ciclo outras contas também foram atendidas", ordensOrc[0].contas.length > 1);
    // drena o resto e confere duplicação
    for (let i = 0; i < 10; i += 1) await tick();
    const dup = (await q("SELECT COUNT(*)::int n, COUNT(DISTINCT (cliente_conta_id, pedido_id))::int d FROM sentinel_pedidos"))[0];
    eq("sem duplicação após reprocessar tudo", [dup.n, dup.d], [esperado, esperado]);

    console.log("\n▸ 6. reinício no meio do ciclo: checkpoints preservados e retomada pelas não atendidas");
    for (const [, m] of ml.porSeller) for (const o of m.values()) o.date_last_updated = iso(Date.now() - 4000);
    let n = 0;
    const cpAntes = await checkpoints();
    const parcial = await tick({ deveParar: () => (n += 1) > 20 });
    eq("ciclo interrompido atendeu 20 contas", parcial.contas.length, 20);
    estadoPacks = new Map(); // "novo processo": memória do worker zerada
    const cpDepois = await checkpoints();
    ok("as 20 atendidas avançaram o checkpoint; as demais ficaram intactas", parcial.contas.every((c) => +cpDepois.get(c.contaId).ultimo_date_last_updated >= +cpAntes.get(c.contaId).ultimo_date_last_updated)
      && parcial.adiadas.every((id) => +cpDepois.get(id).ultima_execucao_em === +cpAntes.get(id).ultima_execucao_em));
    const retomada = await tick();
    const prim = retomada.contas.slice(0, parcial.adiadas.length).map((c) => c.contaId).sort((a, b) => a - b);
    eq("após o reinício, as não atendidas vêm primeiro", prim, [...parcial.adiadas].sort((a, b) => a - b));

    console.log("\n▸ 7. 401 numa conta não afeta as outras");
    ml.respostaForcada = (s, p) => (s === seller(9) ? { ok: false, status: 401, data: null } : null);
    for (const [, m] of ml.porSeller) for (const o of m.values()) o.date_last_updated = iso(Date.now() - 3000);
    const r401 = await tick();
    const c9 = r401.contas.find((c) => c.contaId === 9);
    ok("conta 9: SENTINEL_TOKEN_INDISPONIVEL, 1 chamada só", /SENTINEL_TOKEN_INDISPONIVEL/.test(c9.erro || "") && c9.chamadasMl === 1);
    ok("as outras 75 seguiram sem erro", r401.contas.filter((c) => c.contaId !== 9).every((c) => !c.erro) && r401.contas.length === 76);
    ml.respostaForcada = null;

    console.log("\n▸ 8. 429 ⇒ pausa GLOBAL do polling, sem quarentena/tentativa; pausa da Central LIVE também é respeitada");
    const excAntes = (await q("SELECT COUNT(*)::int n FROM sentinel_pedido_excecoes"))[0].n;
    for (const [, m] of ml.porSeller) for (const o of m.values()) o.date_last_updated = iso(Date.now() - 2000);
    const alvo429 = 25;
    ml.respostaForcada = (s, p) => (s === seller(alvo429) && /^\/shipments/.test(p) ? { ok: false, status: 429, data: null, retryAfter: 1200 } : null);
    const r429 = await tick();
    const pausa = (await q("SELECT pausado_ate FROM sentinel_conciliacao_controle WHERE chave = 'polling_429'"))[0];
    ok("pausa polling_429 gravada com Retry-After (20 min) > piso (15 min)", pausa && +pausa.pausado_ate >= Date.now() + 19 * 60000);
    ok("o ciclo parou na conta do 429 e adiou as restantes", r429.contas[r429.contas.length - 1].contaId === alvo429 && r429.adiadas.length > 0 && r429.pausa);
    eq("nenhuma exceção/quarentena criada pelo 429", (await q("SELECT COUNT(*)::int n FROM sentinel_pedido_excecoes"))[0].n, excAntes);
    ml.zerar();
    const emPausa = await tick();
    eq("ciclo seguinte em pausa: 0 contas, 0 chamadas ao ML", [emPausa.contas.length, ml.contar(), !!emPausa.pausa], [0, 0, true]);
    ml.respostaForcada = null;
    await pool.query("UPDATE sentinel_conciliacao_controle SET pausado_ate = NOW() - interval '1 second' WHERE chave = 'polling_429'");
    await pool.query("INSERT INTO sentinel_conciliacao_controle (chave, pausado_ate, ocorrencias, motivo, atualizado_em) VALUES ('live_orders_429', NOW() + interval '5 minutes', 1, 'teste', NOW())");
    ml.zerar();
    const live = await tick();
    eq("pausa live_orders_429 (mesmo /orders da Central LIVE) segura o polling", [live.contas.length, ml.contar(), live.pausa && live.pausa.chave], [0, 0, "live_orders_429"]);
    await pool.query("DELETE FROM sentinel_conciliacao_controle WHERE chave = 'live_orders_429'");
    const volta = await tick();
    ok("fim da pausa: o ciclo volta e começa pelas adiadas do 429", volta.contas.length > 0 && r429.adiadas.includes(volta.contas[0].contaId));
    for (let i = 0; i < 6; i += 1) await tick();
    const pendentes = await q("SELECT cliente_conta_id FROM sentinel_checkpoints WHERE ultimo_erro IS NOT NULL");
    eq("após a pausa, todas as contas voltam sem erro", pendentes.length, 0);

    console.log("\n▸ 9. Billing `*` em paralelo com o polling (locks distintos, sem bloqueio mútuo)");
    const monitoradas = await repoConc.contasMonitoradasMeli(pool, { bloqueadas: [BLOQUEADA] });
    eq("Billing * = elegíveis já monitoradas (com checkpoint), sem bloqueada/impedidas", monitoradas, elegiveisSemBloqueada);
    await pool.query("INSERT INTO cliente_contas VALUES (999, 1, 'meli', 'nova', 'n999', '900999', true, true)");
    eq("conta elegível ainda não monitorada fica fora do Billing", (await repoConc.contasMonitoradasMeli(pool)).includes(999), false);
    await pool.query("DELETE FROM cliente_contas WHERE id = 999");
    for (const [, m] of ml.porSeller) for (const o of m.values()) o.date_last_updated = iso(Date.now() - 1000);
    const [rp, rb] = await Promise.all([
      tick(),
      silenciar(() => executarColeta({
        db: pool, todas: true, bloqueadas: [BLOQUEADA], mlFetchBase: ml.fn, resolverConta, criarClient, dormir: async () => {},
        agoraMs: Date.now() + 7 * H, config: { intervaloEntreChamadasMs: 0, maxChamadasExecucao: 250, maxChamadasConta: 40, maxPedidosConta: 120 },
      })),
    ]);
    ok("polling concluiu em paralelo ao Billing", !rp.pulado && rp.contas.length === 76);
    ok("Billing executou sobre as monitoradas", rb.executado !== false && rb.contas.length > 0 && rb.contas.every((c) => monitoradas.includes(c.contaId)));
    console.log(`     Billing: resultado=${rb.resultado} contas=${rb.contas.length} chamadas=${rb.chamadas}`);

    console.log(`\nsentinelEscalaCarteira.postgres: ${checks} checks OK`);
  } finally {
    await pool.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
