// server/services/meliAnuncios/meliCriacaoExtrasService.js
// -----------------------------------------------------------------------------
// Tela de upagem de anúncios ML: margem, custos padrão, promoção depois de
// publicar e custo na Base dos anúncios novos.
//
//   custosPadrao ......... imposto e taxa fixa mais comuns da Base vinculada à
//                          conta (o mesmo padrão que a Base usa ao criar linha)
//   cotarMargem .......... comissão REAL do ML (listing_prices) e frete REAL
//                          (shipping_options/free pelas medidas da embalagem)
//                          em cada preço pedido; a conta é o
//                          core.calcularComposicao do Motor de Margem. Cotação
//                          que falha vira motivo, nunca um número inventado.
//   promocoesDaConta ..... promoções em que o vendedor define o preço (DEAL /
//                          SELLER_CAMPAIGN), rodando ou agendadas
//   aplicarPromocao ...... depois de publicar, coloca cada anúncio novo na
//                          promoção escolhida (meliPromocoesEscritaService,
//                          que relê a promoção ao vivo). Anúncio recém-criado
//                          pode demorar para virar candidato: volta "aguardando"
//                          e a tela oferece tentar de novo.
//   salvarCustoNaBase .... grava custo/imposto/taxa de cada MLB novo na Base
//                          vinculada, para a margem aparecer na lista.
// Leitura no ML em tudo, menos aplicarPromocao (escrita real, só depois da
// publicação que o operador confirmou).
// -----------------------------------------------------------------------------

const core = require("../motorMargem/core");
const { TIPOS_ESCRITA_PRECO } = require("./promocaoTiposSuportados");

const SITE_ID = "MLB";
// Na tela só existem Clássico e Premium; os outros tipos do site (grátis,
// bronze, prata…) não servem para a operação.
const TIPOS_ANUNCIO = Object.freeze([
  { id: "gold_special", name: "Clássico" },
  { id: "gold_pro", name: "Premium" },
]);
const TIPOS_ANUNCIO_IDS = new Set(TIPOS_ANUNCIO.map((t) => t.id));
// A partir deste preço o ML obriga o frete grátis (Mercado Envios).
const LIMITE_FRETE_GRATIS = 79;
const MAX_PRECOS = 12;
const STATUS_PROMOCAO = new Set(["started", "pending"]);
const LOGISTICAS_FORA = new Set(["fulfillment", "not_specified", "custom", ""]);
const LOGISTICA_PADRAO = "drop_off";
const UNIDADES = Object.freeze({ cm: 1, mm: 0.1, m: 100, g: 1, kg: 1000 });

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round2(v) {
  return Math.round((Number(v) + Number.EPSILON) * 100) / 100;
}

function defaults(deps = {}) {
  return {
    mlFetch: deps.mlFetch || ((...a) => require("../../utils/mlClient").mlFetch(...a)),
    db: deps.db || require("../../config/database"),
    baseCustos: deps.baseCustos || require("../bases/baseCustosService"),
    aplicarPromocao: deps.aplicarPromocao || ((...a) => require("./meliPromocoesEscritaService").aplicarPromocao(...a)),
    paginarSellerPromotions:
      deps.paginarSellerPromotions || ((...a) => require("./meliPromocoesRebateService").paginarSellerPromotions(...a)),
    sleep: deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
  };
}

function tipoAnuncioPermitido(id) {
  return TIPOS_ANUNCIO_IDS.has(String(id || "").trim());
}

// ─── Custos padrão da Base ──────────────────────────────────────────────────

/** Base de custos vinculada à conta + o imposto/taxa fixa mais comuns nela. */
async function custosPadrao({ clienteSlug, clienteContaId = null }, deps = {}) {
  const d = defaults(deps);
  let base = null;
  try {
    base = await d.baseCustos.resolverBaseVinculada({ clienteSlug, marketplace: "meli", clienteContaId });
  } catch (_) {
    base = null; // ambígua/sem vínculo: a tela pede o imposto
  }
  if (!base) return { ok: true, base: null, aliquota: null, taxaFixa: null };
  const padrao = await d.baseCustos.obterPadraoCustoBase(base.id);
  return {
    ok: true,
    base: { id: base.id, slug: base.slug, nome: base.nome || base.slug },
    aliquota: num(padrao.imposto_percentual),
    taxaFixa: num(padrao.taxa_fixa),
  };
}

// ─── Medidas da embalagem (SELLER_PACKAGE_*) ────────────────────────────────

function medida(atributos, id) {
  const a = (Array.isArray(atributos) ? atributos : []).find((x) => x && x.id === id);
  if (!a) return null;
  let n = null;
  let unidade = null;
  const st = a.value_struct || (Array.isArray(a.values) && a.values[0] ? a.values[0].struct : null);
  if (st) {
    n = num(st.number);
    unidade = st.unit;
  } else {
    const m = String(a.value_name || "").trim().match(/^(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)$/);
    if (m) {
      n = num(m[1].replace(",", "."));
      unidade = m[2].toLowerCase();
    }
  }
  if (n === null || n <= 0 || !Object.prototype.hasOwnProperty.call(UNIDADES, unidade)) return null;
  return Math.round(n * UNIDADES[unidade] * 1000) / 1000;
}

/** "AxLxC,peso" (cm e g) das medidas declaradas, ou null se falta alguma. */
function dimensoesDaEmbalagem(atributos) {
  const h = medida(atributos, "SELLER_PACKAGE_HEIGHT");
  const w = medida(atributos, "SELLER_PACKAGE_WIDTH");
  const l = medida(atributos, "SELLER_PACKAGE_LENGTH");
  const p = medida(atributos, "SELLER_PACKAGE_WEIGHT");
  if (h === null || w === null || l === null || p === null) return null;
  return `${h}x${w}x${l},${p}`;
}

/** Logística mais usada pelos anúncios ativos da conta (fora Full); sem dado, coleta (drop_off). */
async function logisticaDaConta(d, { clienteId, mlUserId }) {
  try {
    const { rows } = await d.db.query(
      `SELECT logistic_type, COUNT(*)::int AS total
         FROM meli_anuncios
        WHERE cliente_id = $1 AND ml_user_id = $2 AND status = 'active' AND logistic_type IS NOT NULL
        GROUP BY logistic_type
        ORDER BY total DESC`,
      [clienteId, String(mlUserId)]
    );
    const achada = (rows || []).find((r) => !LOGISTICAS_FORA.has(String(r.logistic_type || "")));
    return achada ? String(achada.logistic_type) : LOGISTICA_PADRAO;
  } catch (_) {
    return LOGISTICA_PADRAO;
  }
}

// ─── Cotação da margem ──────────────────────────────────────────────────────

async function cotarComissao(d, { clienteId, mlUserId, preco, listingTypeId, categoryId }) {
  const url = `/sites/${SITE_ID}/listing_prices?price=${encodeURIComponent(preco)}` +
    `&listing_type_id=${encodeURIComponent(listingTypeId)}&category_id=${encodeURIComponent(categoryId)}`;
  try {
    const r = await d.mlFetch(clienteId, url, { mlUserId });
    if (!r || !r.ok) return { valor: null, motivo: r && r.status === 429 ? "ml_rate_limit" : "ml_indisponivel" };
    const data = r.data;
    const root = Array.isArray(data) ? data[0] : Array.isArray(data && data.results) ? data.results[0] : data;
    const valor = num(root && root.sale_fee_amount);
    if (valor === null) return { valor: null, motivo: "ml_sem_tarifa" };
    const det = (root && root.sale_fee_details) || {};
    return {
      valor,
      percentual: num(det.percentage_fee),
      fixa: num(det.fixed_fee),
      motivo: null,
    };
  } catch (_) {
    return { valor: null, motivo: "ml_indisponivel" };
  }
}

async function cotarFrete(d, { clienteId, mlUserId, preco, listingTypeId, dimensoes, logistica, condicao }) {
  const url = `/users/${encodeURIComponent(mlUserId)}/shipping_options/free?dimensions=${encodeURIComponent(dimensoes)}` +
    `&verbose=true&item_price=${encodeURIComponent(preco)}&listing_type_id=${encodeURIComponent(listingTypeId)}` +
    `&mode=me2&condition=${encodeURIComponent(condicao || "new")}&logistic_type=${encodeURIComponent(logistica)}`;
  try {
    const r = await d.mlFetch(clienteId, url, { mlUserId });
    if (!r || !r.ok) return { valor: null, motivo: r && r.status === 429 ? "ml_rate_limit" : "ml_sem_frete" };
    const todo = r.data && r.data.coverage ? r.data.coverage.all_country : null;
    const valor = num(todo && todo.list_cost);
    return valor === null ? { valor: null, motivo: "ml_sem_frete" } : { valor, motivo: null };
  } catch (_) {
    return { valor: null, motivo: "ml_indisponivel" };
  }
}

/**
 * Margem em cada preço pedido.
 * @param {object} p
 * @param {Array<number>} p.precos         preços (o do anúncio, das variações, da promoção)
 * @param {"gratis"|"comprador"} p.frete   quem paga o frete abaixo de R$ 79
 * @param {number|null} p.custo            custo do produto (R$)
 * @param {number|null} p.aliquota         imposto em fração (0,1 = 10%)
 * @param {number|null} p.taxaFixa         outros custos por venda (R$)
 */
async function cotarMargem({ clienteId, mlUserId, categoryId, listingTypeId, frete, condicao, atributos, custo, aliquota, taxaFixa, precos }, deps = {}) {
  const d = defaults(deps);
  const lista = [...new Set((Array.isArray(precos) ? precos : []).map(num).filter((p) => p !== null && p > 0).map(round2))]
    .slice(0, MAX_PRECOS);
  const faltando = [];
  if (!String(categoryId || "").trim()) faltando.push("categoria");
  if (!tipoAnuncioPermitido(listingTypeId)) faltando.push("tipo_anuncio");
  if (!lista.length) faltando.push("preco");
  const custoN = num(custo);
  const aliquotaN = num(aliquota);
  if (custoN === null || custoN <= 0) faltando.push("custo");
  if (aliquotaN === null || aliquotaN < 0 || aliquotaN >= 1) faltando.push("imposto");
  const dimensoes = dimensoesDaEmbalagem(atributos);
  const modoFrete = frete === "comprador" ? "comprador" : "gratis";
  // Frete entra quando o vendedor oferece ou o preço passa do limite.
  const precisaFrete = lista.some((p) => modoFrete === "gratis" || p >= LIMITE_FRETE_GRATIS);
  if (precisaFrete && !dimensoes) faltando.push("medidas_embalagem");
  if (!mlUserId) faltando.push("conta");

  // Sem custo/imposto ainda dá para cotar comissão e frete: a tela mostra o
  // que o ML cobra e diz o que falta para a margem.
  const podeCotar = !faltando.includes("categoria") && !faltando.includes("tipo_anuncio") && !faltando.includes("preco") && !faltando.includes("conta");
  if (!podeCotar) return { ok: true, faltando, resultados: [], limiteFreteGratis: LIMITE_FRETE_GRATIS };

  const logistica = dimensoes ? await logisticaDaConta(d, { clienteId, mlUserId }) : null;
  const resultados = [];
  for (const preco of lista) {
    const freteGratis = modoFrete === "gratis" || preco >= LIMITE_FRETE_GRATIS;
    const [comissao, freteCot] = await Promise.all([
      cotarComissao(d, { clienteId, mlUserId, preco, listingTypeId, categoryId }),
      freteGratis && dimensoes
        ? cotarFrete(d, { clienteId, mlUserId, preco, listingTypeId, dimensoes, logistica, condicao })
        : Promise.resolve(freteGratis ? { valor: null, motivo: "medidas_embalagem" } : { valor: 0, motivo: null }),
    ]);
    const temInsumos = custoN !== null && custoN > 0 && aliquotaN !== null && aliquotaN >= 0 && aliquotaN < 1;
    let lucro = null;
    let margemPct = null;
    if (temInsumos && comissao.valor !== null && freteCot.valor !== null) {
      const comp = core.calcularComposicao({
        preco, custo: custoN, aliquota: aliquotaN, taxa_fixa: num(taxaFixa) ?? 0,
        comissao: comissao.valor, frete: freteCot.valor,
      });
      if (comp.computavel && comp.margem_ratio !== null) {
        lucro = comp.lc;
        margemPct = round2(comp.margem_ratio * 100);
      }
    }
    resultados.push({
      preco,
      freteGratis,
      freteObrigatorio: preco >= LIMITE_FRETE_GRATIS,
      comissao: comissao.valor,
      comissaoPct: comissao.percentual ?? null,
      comissaoFixa: comissao.fixa ?? null,
      frete: freteCot.valor,
      imposto: aliquotaN !== null ? round2(preco * aliquotaN) : null,
      custo: custoN,
      taxaFixa: num(taxaFixa) ?? 0,
      lucro,
      margemPct,
      motivos: [comissao.motivo, freteCot.motivo].filter(Boolean),
    });
  }
  return { ok: true, faltando, resultados, logistica, limiteFreteGratis: LIMITE_FRETE_GRATIS };
}

// ─── Promoções ──────────────────────────────────────────────────────────────

function promocaoPublica(p) {
  return {
    id: String(p.id),
    tipo: String(p.type || "").toUpperCase(),
    nome: p.name || null,
    status: String(p.status || "").toLowerCase() || null,
    inicio: p.start_date || null,
    fim: p.finish_date || null,
  };
}

/** Promoções da conta em que o vendedor define o preço, rodando ou agendadas. */
async function promocoesDaConta({ clienteId, mlUserId }, deps = {}) {
  const d = defaults(deps);
  const lido = await d.paginarSellerPromotions(
    { mlFetch: d.mlFetch, sleep: d.sleep },
    { clienteId, mlUserId, caminho: `/seller-promotions/users/${encodeURIComponent(mlUserId)}?app_version=v2` }
  );
  if (!lido.ok) {
    return { ok: false, codigo: "ML_PROMOCOES", motivo: "Não foi possível ler as promoções da conta no Mercado Livre." };
  }
  const promocoes = lido.resultados
    .map(promocaoPublica)
    .filter((p) => TIPOS_ESCRITA_PRECO.has(p.tipo) && STATUS_PROMOCAO.has(p.status));
  return { ok: true, promocoes };
}

/** Preço da promoção para um anúncio: mesmo desconto % do preço principal. */
function precoPromocaoDoItem(promocao, precoItem, precoBase) {
  const alvo = num(promocao && promocao.preco);
  const item = num(precoItem);
  const base = num(precoBase);
  if (alvo === null || alvo <= 0) return null;
  if (item === null || base === null || base <= 0 || Math.abs(item - base) < 0.005) return round2(alvo);
  return round2(item * (alvo / base));
}

/**
 * Coloca cada anúncio novo na promoção. `itens`: [{ item_id, preco }].
 * Devolve um resultado por anúncio: "ok" | "aguardando" (ainda não é
 * candidato) | "erro".
 */
async function aplicarPromocaoNosItens({ clienteId, mlUserId, promocao, itens, precoBase }, deps = {}) {
  const d = defaults(deps);
  const resultados = [];
  for (const it of Array.isArray(itens) ? itens : []) {
    if (!it || !it.item_id) continue;
    const precoNovo = precoPromocaoDoItem(promocao, it.preco, precoBase);
    if (precoNovo === null) {
      resultados.push({ item_id: it.item_id, status: "erro", motivo: "Preço da promoção não informado." });
      continue;
    }
    if (num(it.preco) !== null && precoNovo >= num(it.preco)) {
      resultados.push({ item_id: it.item_id, preco: precoNovo, status: "erro", motivo: "O preço da promoção precisa ser menor que o preço do anúncio." });
      continue;
    }
    let r;
    try {
      r = await d.aplicarPromocao({ clienteId, itemId: it.item_id, mlUserId, promotionId: promocao.id, precoNovo });
    } catch (err) {
      r = { ok: false, codigo: "ERRO_INTERNO", motivo: (err && err.message) || "Falha ao enviar para a promoção." };
    }
    if (r && r.ok) {
      resultados.push({ item_id: it.item_id, preco: precoNovo, status: "ok" });
    } else if (r && r.codigo === "PROMOCAO_NAO_ENCONTRADA") {
      resultados.push({
        item_id: it.item_id, preco: precoNovo, status: "aguardando",
        motivo: "O Mercado Livre ainda não liberou este anúncio novo para a promoção. Tente de novo em alguns minutos.",
      });
    } else {
      resultados.push({ item_id: it.item_id, preco: precoNovo, status: "erro", codigo: r && r.codigo, motivo: (r && r.motivo) || "O Mercado Livre recusou a promoção." });
    }
  }
  return resultados;
}

// ─── Custo na Base ──────────────────────────────────────────────────────────

/** Grava o custo de cada MLB novo na Base vinculada. Falha não derruba a publicação. */
async function salvarCustoNaBase({ clienteSlug, clienteContaId = null, itens, custo, aliquota, taxaFixa, nome }, deps = {}) {
  const d = defaults(deps);
  const custoN = num(custo);
  if (custoN === null || custoN <= 0) return { ok: true, salvo: false, motivo: "sem_custo" };
  let base = null;
  try {
    base = await d.baseCustos.resolverBaseVinculada({ clienteSlug, marketplace: "meli", clienteContaId });
  } catch (_) {
    base = null;
  }
  if (!base) return { ok: true, salvo: false, motivo: "sem_base" };
  const aliq = num(aliquota);
  const taxa = num(taxaFixa);
  const salvos = [];
  for (const it of Array.isArray(itens) ? itens : []) {
    if (!it || !it.item_id) continue;
    try {
      await d.baseCustos.upsertCustoBase({
        baseId: base.id,
        produtoIdNorm: String(it.item_id).toUpperCase(),
        skuIdNorm: null,
        custoProduto: custoN,
        impostoPercentualOpt: aliq !== null && aliq >= 0 && aliq < 1 ? { tem: true, numero: aliq } : { tem: false },
        taxaFixaOpt: taxa !== null && taxa >= 0 ? { tem: true, numero: taxa } : { tem: false },
        idModel: null,
        produtoNome: nome || null,
        variacaoNome: it.rotulo || null,
        marketplace: "meli",
      });
      salvos.push(it.item_id);
    } catch (err) {
      console.warn("[meli-criacao] custo na base falhou (não bloqueia):", err && err.message);
    }
  }
  return { ok: true, salvo: salvos.length > 0, base: { slug: base.slug, nome: base.nome || base.slug }, itens: salvos };
}

module.exports = {
  TIPOS_ANUNCIO,
  LIMITE_FRETE_GRATIS,
  tipoAnuncioPermitido,
  custosPadrao,
  dimensoesDaEmbalagem,
  cotarMargem,
  promocoesDaConta,
  precoPromocaoDoItem,
  aplicarPromocaoNosItens,
  salvarCustoNaBase,
};
