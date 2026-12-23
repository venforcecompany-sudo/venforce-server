// relatorio-publico.js — VenForce Fechamento Financeiro
// Versão completa: visual Venforce + dados automáticos + campos manuais (destaques/prioridades)

const API_BASE = "https://venforce-server.onrender.com";
const TOKEN    = localStorage.getItem("vf-token") || "";

// ── UTILITÁRIOS ──────────────────────────────────────────────────────────────

function qs(k) { return new URLSearchParams(location.search).get(k); }

function esc(s) {
  const d = document.createElement("div");
  d.textContent = s == null ? "" : String(s);
  return d.innerHTML;
}

function brl(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(n);
}

function pct(v, dec = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  const real = Math.abs(n) > 1 ? n / 100 : n;
  return (real * 100).toFixed(dec) + "%";
}

function num(v) { return new Intl.NumberFormat("pt-BR").format(Number(v) || 0); }

function toN(v, fb = 0) { const n = Number(v); return Number.isFinite(n) ? n : fb; }

function truncate(s, n = 42) {
  const str = String(s || "");
  return str.length > n ? str.slice(0, n - 1) + "…" : str;
}

function fmtDate(d) {
  try { return new Date(d).toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" }); }
  catch { return ""; }
}

function fmtPeriod(periodo) {
  const raw = String(periodo || "").trim();
  const match = raw.match(/^(\d{4})[-/]([01]?\d)$/) || raw.match(/^([01]?\d)[-/](\d{4})$/);
  if (!match) return raw;
  const yearFirst = match[1].length === 4;
  const year = Number(yearFirst ? match[1] : match[2]);
  const month = Number(yearFirst ? match[2] : match[1]);
  if (month < 1 || month > 12) return raw;
  const label = new Intl.DateTimeFormat("pt-BR", { month: "long" }).format(new Date(year, month - 1, 1));
  return `${label.charAt(0).toUpperCase()}${label.slice(1)} / ${year}`;
}

function marketplaceName(mp) {
  const value = String(mp || "").toLowerCase();
  if (value.includes("mercado") || value === "ml" || value === "meli") return "Mercado Livre";
  if (value.includes("shopee")) return "Shopee";
  if (value.includes("amazon")) return "Amazon";
  if (value.includes("tiktok")) return "TikTok Shop";
  return value ? value.replace(/\b\w/g, c => c.toUpperCase()) : "—";
}

// Encontra valor num objeto por candidatos de chave (case-insensitive, normalizado)
function pickVal(obj, candidates) {
  if (!obj || typeof obj !== "object") return undefined;
  const norm = k => String(k).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  const entries = Object.entries(obj);
  for (const c of candidates) {
    const nc = norm(c);
    const hit = entries.find(([k]) => norm(k) === nc);
    if (hit !== undefined) return hit[1];
  }
  for (const c of candidates) {
    const nc = norm(c);
    const hit = entries.find(([k]) => norm(k).includes(nc));
    if (hit !== undefined) return hit[1];
  }
}

// ── COMPARATIVO DE MESES (payload.entrega.comparativo) ───────────────────────

const CMP_INDICADORES = [
  { id: "receitaBruta", rotulo: "Receita bruta", tipo: "moeda" },
  { id: "receitaLiquida", rotulo: "Receita líquida", tipo: "moeda" },
  { id: "lc", rotulo: "Lucro de contribuição", tipo: "moeda" },
  { id: "mc", rotulo: "Margem de contribuição", tipo: "percentual" },
  { id: "ads", rotulo: "Investimento em anúncios", tipo: "moeda" },
  { id: "tacos", rotulo: "Anúncios sobre a receita (TACoS)", tipo: "percentual" },
  { id: "tacox", rotulo: "Custos de venda e mídia sobre a receita (TACoX)", tipo: "percentual" },
  { id: "resultadoFinal", rotulo: "Resultado final", tipo: "moeda" },
];

const CMP_PRIORIDADES = {
  alta: { rotulo: "Alta prioridade", classe: "rp-cmp-acao--alta" },
  media: { rotulo: "Média prioridade", classe: "rp-cmp-acao--media" },
  baixa: { rotulo: "Baixa prioridade", classe: "rp-cmp-acao--baixa" },
};

const CMP_SITUACAO_PRODUTO = {
  novo: "Novo no período",
  saiu: "Saiu do período",
  ambos: "Presente nos dois meses",
};

function cmpNumero(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function cmpMoeda(v) {
  const n = cmpNumero(v);
  if (n === null) return "—";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(n);
}

function cmpNumeroFmt(v, casas = 2) {
  const n = cmpNumero(v);
  if (n === null) return "—";
  return n.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
}

function cmpPct(v) {
  const n = cmpNumero(v);
  if (n === null) return "—";
  return cmpNumeroFmt(n) + "%";
}

function cmpDeltaMoeda(v) {
  const n = cmpNumero(v);
  if (n === null) return "—";
  if (n > 0) return "+" + cmpMoeda(n);
  if (n < 0) return "-" + cmpMoeda(Math.abs(n));
  return cmpMoeda(0);
}

function cmpTexto(v) {
  return typeof v === "string" ? v.trim() : "";
}

function cmpListaTexto(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const item of v) {
    const t = cmpTexto(item);
    if (t) out.push(t);
  }
  return out;
}

function lerComparativo(payload) {
  if (!payload || typeof payload !== "object") return null;
  const entrega = payload.entrega;
  if (!entrega || typeof entrega !== "object" || Array.isArray(entrega)) return null;
  const bruto = entrega.comparativo;
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  if (!Array.isArray(bruto.meses) || !bruto.meses.length) return null;

  const meses = [];
  for (const m of bruto.meses) {
    if (!m || typeof m !== "object" || Array.isArray(m)) continue;
    const periodo = cmpTexto(m.periodo);
    if (!periodo) continue;
    const fechado = m.fechado === true;
    const rotulo = cmpTexto(m.rotulo) || periodo;
    const fonte = m.valores && typeof m.valores === "object" && !Array.isArray(m.valores) ? m.valores : {};
    const valores = {};
    for (const ind of CMP_INDICADORES) {
      valores[ind.id] = fechado ? cmpNumero(fonte[ind.id]) : null;
    }
    meses.push({ periodo, rotulo, fechado, valores });
  }
  if (!meses.length) return null;

  let variacaoPeriodo = null;
  const vp = bruto.variacaoPeriodo;
  if (vp && typeof vp === "object" && !Array.isArray(vp)) {
    const fonte = vp.valores && typeof vp.valores === "object" && !Array.isArray(vp.valores) ? vp.valores : {};
    const valores = {};
    for (const ind of CMP_INDICADORES) {
      const item = fonte[ind.id];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const absoluta = cmpNumero(item.absoluta);
      const percentual = cmpNumero(item.percentual);
      if (absoluta === null && percentual === null) continue;
      valores[ind.id] = { absoluta, percentual };
    }
    if (Object.keys(valores).length) {
      variacaoPeriodo = { de: cmpTexto(vp.de), ate: cmpTexto(vp.ate), valores };
    }
  }

  const t = bruto.textos && typeof bruto.textos === "object" && !Array.isArray(bruto.textos) ? bruto.textos : {};
  const acoes = [];
  if (Array.isArray(t.acoes)) {
    for (const a of t.acoes) {
      if (!a || typeof a !== "object" || Array.isArray(a)) continue;
      const titulo = cmpTexto(a.titulo);
      const desc = cmpTexto(a.desc);
      if (!titulo && !desc) continue;
      acoes.push({ titulo, desc, prioridade: cmpTexto(a.prioridade).toLowerCase() });
    }
  }
  const textos = {
    resumo: cmpTexto(t.resumo),
    melhorou: cmpListaTexto(t.melhorou),
    piorou: cmpListaTexto(t.piorou),
    causas: cmpListaTexto(t.causas),
    acoes,
  };

  let produtos = null;
  const p = bruto.produtos;
  if (p && typeof p === "object" && !Array.isArray(p)) {
    const lerLista = (lista) => {
      if (!Array.isArray(lista)) return [];
      const out = [];
      for (const item of lista) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const titulo = cmpTexto(item.titulo);
        const delta = cmpNumero(item.delta);
        if (!titulo && delta === null) continue;
        out.push({ titulo, delta, situacao: cmpTexto(item.situacao).toLowerCase() });
      }
      return out;
    };
    const subiram = lerLista(p.subiram);
    const cairam = lerLista(p.cairam);
    if (subiram.length || cairam.length) {
      produtos = { de: cmpTexto(p.de), ate: cmpTexto(p.ate), subiram, cairam };
    }
  }

  return {
    de: cmpTexto(bruto.de),
    ate: cmpTexto(bruto.ate),
    meses,
    variacaoPeriodo,
    produtos,
    textos,
    notas: cmpListaTexto(bruto.notas),
  };
}

function cmpRotuloPeriodo(c, periodo) {
  if (!periodo) return "";
  for (const m of c.meses) if (m.periodo === periodo) return m.rotulo;
  return periodo;
}

function cmpPeriodoTexto(de, ate, c) {
  const a = de || (c.meses[0] && c.meses[0].periodo) || "";
  const b = ate || (c.meses[c.meses.length - 1] && c.meses[c.meses.length - 1].periodo) || "";
  const ra = cmpRotuloPeriodo(c, a);
  const rb = cmpRotuloPeriodo(c, b);
  if (ra && rb) return ra === rb ? ra : `${ra} a ${rb}`;
  return ra || rb;
}

function cmpVariacaoTexto(tipo, v) {
  if (!v || typeof v !== "object") return null;
  const absoluta = cmpNumero(v.absoluta);
  const percentual = cmpNumero(v.percentual);
  if (absoluta === null && percentual === null) return null;
  const base = absoluta !== null ? absoluta : percentual;
  if (base === 0) return "Sem variação";
  const palavra = base > 0 ? "Alta" : "Queda";
  if (tipo === "percentual") {
    if (absoluta !== null) {
      return `${palavra}: ${absoluta > 0 ? "+" : "-"}${cmpNumeroFmt(Math.abs(absoluta))} p.p.`;
    }
    return `${palavra}: ${percentual > 0 ? "+" : "-"}${cmpPct(Math.abs(percentual))}`;
  }
  const partes = [];
  if (absoluta !== null) partes.push(`${absoluta > 0 ? "+" : "-"}${cmpMoeda(Math.abs(absoluta))}`);
  if (percentual !== null) partes.push(`${percentual > 0 ? "+" : percentual < 0 ? "-" : ""}${cmpPct(Math.abs(percentual))}`);
  return `${palavra}: ${partes.join(" · ")}`;
}

function buildComparativo(c) {
  if (!c || typeof c !== "object" || !Array.isArray(c.meses) || !c.meses.length) return "";
  const meses = c.meses;
  const textos = c.textos || {};
  const partes = [];

  if (textos.resumo) {
    partes.push(`<div class="rp-card rp-cmp-block rp-cmp-resumo"><h3 class="rp-card-title">Resumo</h3><p>${esc(textos.resumo)}</p></div>`);
  }

  const indicadores = CMP_INDICADORES.filter(ind => meses.some(m => m.valores[ind.id] !== null));
  if (indicadores.length) {
    const thead = `<tr><th scope="col">Indicador</th>${meses.map(m => `<th scope="col" class="rp-cmp-val">${esc(m.rotulo)}</th>`).join("")}</tr>`;
    const linhas = indicadores.map(ind => {
      const celulas = meses.map(m => {
        if (!m.fechado) return `<td class="rp-cmp-val rp-cmp-vazio">Sem fechamento</td>`;
        const v = m.valores[ind.id];
        if (v === null) return `<td class="rp-cmp-val rp-cmp-vazio">—</td>`;
        const texto = ind.tipo === "percentual" ? cmpPct(v) : cmpMoeda(v);
        return `<td class="rp-cmp-val">${esc(texto)}</td>`;
      }).join("");
      return `<tr><th scope="row" class="rp-cmp-indicador">${esc(ind.rotulo)}</th>${celulas}</tr>`;
    }).join("");
    partes.push(`<div class="rp-table-card rp-cmp-table-card">
        <div class="rp-table-head"><span class="rp-table-title">Meses do período</span></div>
        <p class="rp-cmp-scroll-hint">Deslize a tabela para ver todos os meses.</p>
        <div class="rp-cmp-scroll">
          <table class="rp-cmp-table">
            <thead>${thead}</thead>
            <tbody>${linhas}</tbody>
          </table>
        </div>
      </div>`);
  }

  if (c.variacaoPeriodo && c.variacaoPeriodo.valores) {
    const itens = [];
    for (const ind of CMP_INDICADORES) {
      const txt = cmpVariacaoTexto(ind.tipo, c.variacaoPeriodo.valores[ind.id]);
      if (!txt) continue;
      itens.push(`<li class="rp-cmp-var-item"><span class="rp-cmp-var-nome">${esc(ind.rotulo)}</span><span class="rp-cmp-var-valor">${esc(txt)}</span></li>`);
    }
    if (itens.length) {
      const per = cmpPeriodoTexto(c.variacaoPeriodo.de, c.variacaoPeriodo.ate, c);
      partes.push(`<div class="rp-card rp-cmp-block rp-cmp-variacao"><h3 class="rp-card-title">Variação no período</h3>${per ? `<div class="rp-cmp-periodo">${esc(per)}</div>` : ""}<ul class="rp-cmp-var-list">${itens.join("")}</ul></div>`);
    }
  }

  const blocoLista = (titulo, itens, classeLista) => (itens && itens.length
    ? `<div class="rp-card rp-cmp-block rp-cmp-lista-card"><h3 class="rp-card-title">${esc(titulo)}</h3><ul class="rp-cmp-lista ${classeLista}">${itens.map(t => `<li>${esc(t)}</li>`).join("")}</ul></div>`
    : "");
  const melhorouHtml = blocoLista("O que melhorou", textos.melhorou, "rp-cmp-lista--ok");
  const piorouHtml = blocoLista("O que piorou", textos.piorou, "rp-cmp-lista--warn");
  if (melhorouHtml || piorouHtml) partes.push(`<div class="rp-cmp-listas">${melhorouHtml}${piorouHtml}</div>`);

  if (textos.causas && textos.causas.length) {
    partes.push(`<div class="rp-card rp-cmp-block rp-cmp-causas"><h3 class="rp-card-title">Possíveis causas</h3><p class="rp-cmp-aviso">São hipóteses: podem ter relação com o resultado, mas não são causas comprovadas.</p><ul class="rp-cmp-lista">${textos.causas.map(t => `<li>${esc(t)}</li>`).join("")}</ul></div>`);
  }

  const acoes = (textos.acoes || []).map(a => {
    const prio = CMP_PRIORIDADES[a.prioridade] || { rotulo: "Prioridade não informada", classe: "rp-cmp-acao--outra" };
    return `<div class="rp-cmp-acao ${prio.classe}">
          <div class="rp-cmp-acao-prio"><span class="rp-cmp-acao-dot"></span><span>${esc(prio.rotulo)}</span></div>
          ${a.titulo ? `<div class="rp-cmp-acao-title">${esc(a.titulo)}</div>` : ""}
          ${a.desc ? `<div class="rp-cmp-acao-desc">${esc(a.desc)}</div>` : ""}
        </div>`;
  }).join("");
  if (acoes) {
    partes.push(`<div class="rp-cmp-block rp-cmp-acoes-bloco"><h3 class="rp-card-title">Próximas ações</h3><div class="rp-cmp-acoes">${acoes}</div></div>`);
  }

  if (c.produtos) {
    const blocoProd = (titulo, lista) => (lista && lista.length
      ? `<div class="rp-cmp-prod-col"><div class="rp-cmp-prod-col-title">${esc(titulo)}</div><div class="rp-cmp-prod-list">${lista.map(p => {
          const sit = CMP_SITUACAO_PRODUTO[p.situacao] || "";
          return `<div class="rp-cmp-prod-item"><div class="rp-cmp-prod-nome">${esc(p.titulo || "—")}${sit ? `<span class="rp-cmp-prod-tag">${esc(sit)}</span>` : ""}</div><div class="rp-cmp-prod-delta">${esc(cmpDeltaMoeda(p.delta))}</div></div>`;
        }).join("")}</div></div>`
      : "");
    const colSubiram = blocoProd("Produtos que subiram", c.produtos.subiram);
    const colCairam = blocoProd("Produtos que caíram", c.produtos.cairam);
    if (colSubiram || colCairam) {
      const per = cmpPeriodoTexto(c.produtos.de, c.produtos.ate, c);
      partes.push(`<div class="rp-card rp-cmp-block rp-cmp-produtos"><h3 class="rp-card-title">Produtos que mais influenciaram o resultado</h3>${per ? `<div class="rp-cmp-periodo">${esc(per)}</div>` : ""}<div class="rp-cmp-prod-grid">${colSubiram}${colCairam}</div></div>`);
    }
  }

  if (c.notas && c.notas.length) {
    partes.push(`<div class="rp-cmp-notas"><h3 class="rp-cmp-notas-title">Notas</h3><ul>${c.notas.map(n => `<li>${esc(n)}</li>`).join("")}</ul></div>`);
  }

  if (!partes.length) return "";
  const periodo = cmpPeriodoTexto(c.de, c.ate, c);
  return `

    <div class="rp-section rp-cmp" id="rp-comparativo">
      <div class="rp-section-head">
        <span class="rp-section-badge">Evolução</span>
        <h2 class="rp-section-title">Comparativo de meses</h2>
        ${periodo ? `<div class="rp-section-sub">Período: ${esc(periodo)}</div>` : ""}
      </div>
      ${partes.join("")}
    </div>`;
}

// ── EXTRAÇÃO DO PAYLOAD ───────────────────────────────────────────────────────

function extractData(payload) {
  const snap = payload?.snapshot || {};
  const rawS  = snap?.summaryNormalized || payload?.summaryNormalized || payload?.summary || {};

  const mp = String(
    payload?.marketplace || payload?.metadados?.marketplace ||
    snap?.marketplace || rawS?.marketplace || ""
  ).toLowerCase();

  const s = rawS;
  const gross    = toN(s.grossRevenueTotal);
  const net      = toN(s.paidRevenueTotal);
  const lc       = toN(s.contributionProfitTotal);
  const mc       = toN(s.averageContributionMargin);   // 0..1 decimal
  const result   = toN(s.finalResult);
  const tacos    = toN(s.tacos);                        // 0..1 decimal
  const refunds  = toN(s.refundsTotal);
  const refCnt   = toN(s.refundsCount);
  const lostRev  = toN(s.lostRevenueTotal);
  const cancCnt  = toN(s.cancelledCount);
  const cancLost = toN(s.cancelledLostRevenue);
  const unpaidCnt= toN(s.unpaidCount);
  const unpaidLost=toN(s.unpaidLostRevenue);

  const meta     = payload?.metadados || {};
  const periodo  = String(payload?.periodo || meta?.periodo || "");
  const geradoEm = meta?.geradoEm || snap?.dataGeracao;
  const cliente  = String(payload?.cliente?.nome || payload?.entrega?.cliente || "");
  const ads      = toN(meta?.ads ?? snap?.ads);
  const venforce = toN(meta?.venforce ?? snap?.venforce);
  const affiliates=toN(meta?.affiliates ?? snap?.affiliates);
  const ignoredRev=toN(snap?.ignoredRevenue ?? payload?.ignoredRevenue);

  // Campos manuais (preenchidos no formulário de entrega)
  const entrega  = payload?.entrega || {};
  const destaques= Array.isArray(entrega?.destaques) ? entrega.destaques.filter(Boolean) : [];
  const atencoes = Array.isArray(entrega?.atencoes)  ? entrega.atencoes.filter(Boolean)  : [];
  const prio     = entrega?.prioridades || null;

  const rows = Array.isArray(snap?.detailedRows) && snap.detailedRows.length
    ? snap.detailedRows
    : (Array.isArray(payload?.detailedRows) ? payload.detailedRows : []);

  const unmatched = Array.isArray(snap?.unmatchedIds)
    ? snap.unmatchedIds
    : (Array.isArray(payload?.unmatchedIds) ? payload.unmatchedIds : []);

  const isShopee = mp.includes("shopee") || cancCnt > 0 || unpaidCnt > 0;

  return {
    mp, isShopee, gross, net, lc, mc, result, tacos,
    refunds, refCnt, lostRev, cancCnt, cancLost, unpaidCnt, unpaidLost,
    periodo, geradoEm, cliente, ads, venforce, affiliates, ignoredRev,
    rows, unmatched, destaques, atencoes, prio,
    comparativo: lerComparativo(payload),
  };
}

// ── PRODUCT HELPERS ───────────────────────────────────────────────────────────

function getProductLabel(row) {
  const v = pickVal(row, ["titulo do anuncio", "título do anúncio", "titulo", "title", "nome"]);
  if (v && String(v).trim()) return String(v).trim();
  return String(pickVal(row, ["# de anuncio", "# de anúncio", "mlb", "id", "sku"]) || "—").trim();
}

function getProductId(row) {
  return String(pickVal(row, ["# de anuncio", "# de anúncio", "mlb", "id", "sku"]) || "").trim();
}

function getMcDec(row) {
  const raw = pickVal(row, ["mc", "MC", "margem"]);
  if (raw == null || String(raw).trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.abs(n) > 1 ? n / 100 : n;
}

function getLcVal(row) {
  return toN(pickVal(row, ["lc", "LC", "lucro", "contributionProfit"]), null);
}

function getRevVal(row) {
  return toN(pickVal(row, ["venda total", "venda_total", "receita", "grossrevenue", "total (brl)"]), null);
}

function classifyProduct(row, unmatched) {
  const id = getProductId(row);
  if (unmatched.some(u => String(u).trim() === id)) return "sem_custo";
  const mc = getMcDec(row);
  if (mc === null) return "sem_custo";
  if (mc < 0)    return "critico";
  if (mc < 0.15) return "atencao";
  return "saudavel";
}

function pillHtml(cls) {
  const map = {
    saudavel: ["rp-sp-ok", "Saudável"],
    atencao:  ["rp-sp-warn", "Atenção"],
    critico:  ["rp-sp-crit", "Crítico"],
    sem_custo:["rp-sp-muted", "Sem custo"],
  };
  const [c, l] = map[cls] || map.sem_custo;
  return `<span class="rp-status-pill ${c}">${l}</span>`;
}

// ── CHARTS ────────────────────────────────────────────────────────────────────

let _charts = {};

function destroyCharts() {
  Object.values(_charts).forEach(c => { try { c.destroy(); } catch {} });
  _charts = {};
}

function renderBarChart(id, rows) {
  const el = document.getElementById(id);
  if (!el) return;
  const top = [...rows]
    .map(r => ({ label: truncate(getProductLabel(r), 28), lc: getLcVal(r) }))
    .filter(r => r.lc !== null)
    .sort((a, b) => b.lc - a.lc)
    .slice(0, 10);

  if (!top.length) { el.parentElement.innerHTML += `<p class="rp-chart-empty">Sem dados de LC.</p>`; return; }

  _charts[id] = new Chart(el, {
    type: "bar",
    data: {
      labels: top.map(r => r.label),
      datasets: [{
        data: top.map(r => r.lc),
        backgroundColor: top.map(r => r.lc >= 0 ? "rgba(90,42,143,.76)" : "rgba(198,40,40,.7)"),
        borderColor:     top.map(r => r.lc >= 0 ? "#5a2a8f" : "#c62828"),
        borderWidth: 1, borderRadius: 3,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false, indexAxis: "y",
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#1b1d28", titleColor: "#fff", bodyColor: "#fff",
          padding: 10, cornerRadius: 6, displayColors: false,
          callbacks: { label: ctx => `LC: ${brl(ctx.parsed.x)}` }
        }
      },
      scales: {
        x: { border: { color: "#e7e9f0" }, ticks: { color: "#697083", font: { family: "Inter", size: 10 }, callback: v => brl(v), maxRotation: 0 }, grid: { color: "rgba(214,217,228,.65)" } },
        y: { border: { display: false }, ticks: { color: "#5a6072", font: { family: "Inter", size: 10 } }, grid: { display: false } }
      }
    }
  });
}

function renderDonutChart(id, rows, unmatched) {
  const el = document.getElementById(id);
  if (!el) return;
  const dist = { saudavel: 0, atencao: 0, critico: 0, sem_custo: 0 };
  for (const r of rows) dist[classifyProduct(r, unmatched)]++;
  const total = Object.values(dist).reduce((a, b) => a + b, 0);
  if (!total) return;

  _charts[id] = new Chart(el, {
    type: "doughnut",
    data: {
      labels: ["Saudável", "Atenção", "Crítico", "Sem custo"],
      datasets: [{
        data: [dist.saudavel, dist.atencao, dist.critico, dist.sem_custo],
        backgroundColor: ["#0f7a52", "#d17a18", "#c62828", "#969cad"],
        borderColor: "#ffffff",
        borderWidth: 2,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: "65%",
      plugins: {
        legend: { position: "bottom", labels: { color: "#5a6072", usePointStyle: true, pointStyle: "circle", boxWidth: 7, boxHeight: 7, font: { family: "Inter", size: 11 }, padding: 14 } },
        tooltip: {
          backgroundColor: "#1b1d28", titleColor: "#fff", bodyColor: "#fff",
          padding: 10, cornerRadius: 6,
          callbacks: { label: ctx => ` ${ctx.label}: ${ctx.parsed} produto(s)` }
        }
      }
    }
  });
}

// ── TABLE ─────────────────────────────────────────────────────────────────────

let _tableRows = [], _tableUnmatched = [], _tableQ = "";

function renderTable() {
  const tbody = document.getElementById("rp-tbody");
  const foot  = document.getElementById("rp-tfoot");
  if (!tbody) return;

  const q = _tableQ.toLowerCase();
  const filtered = q
    ? _tableRows.filter(r => `${getProductLabel(r)} ${getProductId(r)}`.toLowerCase().includes(q))
    : _tableRows;

  const sorted = [...filtered].sort((a, b) => {
    const la = getLcVal(a), lb = getLcVal(b);
    if (la === null && lb === null) return 0;
    if (la === null) return 1;
    if (lb === null) return -1;
    return lb - la;
  }).slice(0, 60);

  tbody.innerHTML = sorted.map(row => {
    const lbl = getProductLabel(row);
    const id  = getProductId(row);
    const lc  = getLcVal(row);
    const mc  = getMcDec(row);
    const rev = getRevVal(row);
    const cls = classifyProduct(row, _tableUnmatched);
    return `<tr>
      <td>
        <div class="rp-table-name">${esc(lbl)}</div>
        ${id && id !== lbl ? `<div class="rp-table-id">${esc(id)}</div>` : ""}
      </td>
      <td class="r">${rev !== null ? brl(rev) : "—"}</td>
      <td class="r">${lc  !== null ? brl(lc)  : "—"}</td>
      <td class="r">${mc  !== null ? pct(mc)   : "—"}</td>
      <td>${pillHtml(cls)}</td>
    </tr>`;
  }).join("") || `<tr><td colspan="5" class="rp-table-empty">Nenhum produto encontrado.</td></tr>`;

  if (foot) foot.textContent = `${sorted.length} de ${filtered.length} produto(s)${q ? " (filtrado)" : ""}.`;
}

// ── SEÇÃO METODOLOGIA ─────────────────────────────────────────────────────────

function buildMetodologia(d) {
  const expItems = [];
  if (d.ads > 0)        expItems.push(`ADS: ${brl(d.ads)}`);
  if (d.venforce > 0)   expItems.push(`VenForce: ${brl(d.venforce)}`);
  if (d.affiliates > 0) expItems.push(`Afiliados: ${brl(d.affiliates)}`);
  const expStr = expItems.join(" + ");

  return `
  <div class="rp-metod rp-section">
    <button class="rp-metod-toggle" aria-expanded="false" onclick="
      const b=this.nextElementSibling;
      const open=b.classList.toggle('open');
      this.setAttribute('aria-expanded',open);
    ">
      <span>Como foi calculado</span>
      <span class="rp-metod-icon">▼</span>
    </button>
    <div class="rp-metod-body">

      <div class="rp-metod-step">
        <div class="rp-metod-step-label">1 · Planilhas usadas</div>
        <div class="rp-metod-step-text">
          Planilha de vendas exportada do ${esc(d.mp.toUpperCase())} + base de custos com código do anúncio (MLB/SKU), custo unitário e % de imposto.
          O cruzamento é feito pelo código do anúncio.
        </div>
      </div>

      <div class="rp-metod-step">
        <div class="rp-metod-step-label">2 · Linhas excluídas do LC/MC</div>
        <div class="rp-metod-step-text">
          Pedidos com estado contendo
          <code>cancelad</code>, <code>devolu</code>, <code>reembolso</code>, <code>mediacao</code>
          são excluídos do cálculo de LC/MC, mas contabilizados em cancelamentos e faturamento perdido.
        </div>
      </div>

      <div class="rp-metod-step">
        <div class="rp-metod-step-label">3 · Receita Bruta</div>
        <div class="rp-metod-step-text">
          Σ (Preço unitário × Unidades) de todos os pedidos válidos.
          <strong>Neste fechamento: ${brl(d.gross)}</strong>
        </div>
      </div>

      <div class="rp-metod-step">
        <div class="rp-metod-step-label">4 · Receita Líquida</div>
        <div class="rp-metod-step-text">
          Σ coluna "Total (BRL)" dos pedidos válidos — o que o marketplace depositou após tarifas, frete e descontos.
          <strong>Neste fechamento: ${brl(d.net)}</strong>
        </div>
      </div>

      <div class="rp-metod-step">
        <div class="rp-metod-step-label">5 · Fórmula LC por produto</div>
        <div class="rp-metod-step-text">
          <div class="rp-formula">LC = Venda Total
   − (Venda Total × % Imposto)      ← tributos sobre a venda
   − (Venda Total − Total BRL)       ← tarifas + frete marketplace
   − (Custo unitário × Unidades)     ← custo do produto

MC = LC / Venda Total × 100</div>
          <strong>LC Total neste fechamento: ${brl(d.lc)}</strong> · MC Média: <strong>${pct(d.mc)}</strong>
        </div>
      </div>

      <div class="rp-metod-step">
        <div class="rp-metod-step-label">6 · Resultado Final</div>
        <div class="rp-metod-step-text">
          <div class="rp-formula">Resultado = LC Total ${expStr ? `\n   − ${expItems.join("\n   − ")}` : ""}</div>
          <strong>Resultado neste fechamento: ${brl(d.result)}</strong>
        </div>
      </div>

      <div class="rp-metod-step">
        <div class="rp-metod-step-label">7 · TACoS</div>
        <div class="rp-metod-step-text">
          <div class="rp-formula">TACoS = ADS / Receita Bruta × 100</div>
          Mede o peso dos anúncios sobre o faturamento total.
          <strong>TACoS neste fechamento: ${pct(d.tacos)}</strong>
        </div>
      </div>

      ${d.unmatched.length > 0
        ? `<div class="rp-method-status rp-method-status--warning">
            ⚠ <strong>${d.unmatched.length} produto(s) sem custo cadastrado</strong> foram excluídos.
            Receita não considerada: ${brl(d.ignoredRev)}.
          </div>`
        : `<div class="rp-method-status rp-method-status--success">
            ✓ Todos os produtos foram cruzados com a base de custos.
          </div>`
      }
    </div>
  </div>`;
}

// ── RENDER PRINCIPAL ──────────────────────────────────────────────────────────

function renderReport(payload, opts = {}) {
  destroyCharts();
  const d = extractData(payload);
  const comparativoHtml = buildComparativo(d.comparativo);
  const root = document.getElementById("rp-root");
  if (!root) return;

  const internalBanner = opts.internal ? `
    <div class="rp-alert rp-internal-banner ${opts.publicado ? "rp-alert-ok" : "rp-alert-warn"}">
      <span class="rp-alert-icon">${opts.publicado ? "🌐" : "📝"}</span>
      <span>${opts.publicado
        ? "Publicado — este fechamento também está disponível pelo link público."
        : "Rascunho — visualização interna. Este fechamento ainda não foi publicado para o cliente."}</span>
    </div>` : "";

  // Status geral
  let statusCls, statusLabel;
  if (d.result < 0 || d.mc < 0) { statusCls = "rp-status-crit"; statusLabel = "Resultado Crítico"; }
  else if (d.mc < 0.15 || d.unmatched.length > 0 || d.refCnt > 0)
    { statusCls = "rp-status-warn"; statusLabel = "Atenção Necessária"; }
  else { statusCls = "rp-status-pos"; statusLabel = "Resultado Positivo"; }

  // Alertas dinâmicos
  const alertItems = [];
  const cancelCnt = d.isShopee ? (d.cancCnt + d.unpaidCnt) : d.refCnt;
  if (cancelCnt > 0)
    alertItems.push({ cls: "rp-alert-warn", icon: "⚠", text: d.isShopee
      ? `<strong>${num(d.cancCnt)} cancelado(s)</strong> (${brl(d.cancLost)}) + <strong>${num(d.unpaidCnt)} não pago(s)</strong> (${brl(d.unpaidLost)})`
      : `<strong>${num(cancelCnt)} cancelamento(s)/reembolso(s)</strong> com impacto de ${brl(Math.abs(d.refunds))}` });
  if (d.lostRev > 0)
    alertItems.push({ cls: "rp-alert-warn", icon: "📉", text: `<strong>Faturamento perdido:</strong> ${brl(d.lostRev)} em pedidos cancelados.` });
  if (d.unmatched.length > 0)
    alertItems.push({ cls: "rp-alert-crit", icon: "🔍", text: `<strong>${d.unmatched.length} produto(s)</strong> sem custo na base — ${brl(d.ignoredRev)} de receita não considerada.` });

  // KPI pill helper
  const kpiPill = (mcVal) => {
    if (mcVal >= 0.15) return `<span class="rp-kpi-pill rp-pill-ok">Saudável ≥15%</span>`;
    if (mcVal < 0)     return `<span class="rp-kpi-pill rp-pill-crit">Crítico</span>`;
    return `<span class="rp-kpi-pill rp-pill-warn">Atenção &lt;15%</span>`;
  };

  const displayPeriod = fmtPeriod(d.periodo) || "—";
  const displayMarketplace = marketplaceName(d.mp);
  const productStatus = d.rows.reduce((acc, row) => {
    acc[classifyProduct(row, d.unmatched)]++;
    return acc;
  }, { saudavel: 0, atencao: 0, critico: 0, sem_custo: 0 });
  const resultTone = d.result > 0 ? "rp-result-card--positive" : d.result < 0 ? "rp-result-card--negative" : "";
  const resultKpiTone = d.result > 0 ? "rp-kpi-positive" : d.result < 0 ? "rp-kpi-negative" : "";

  // ── HTML ──────────────────────────────────────────────────────────────────

  root.innerHTML = `<div class="rp-page">
    ${internalBanner}

    <!-- CABEÇALHO DO RELATÓRIO -->
    <div class="rp-report-header rp-section">
      <div class="rp-report-header__top">
        <div class="rp-report-header__copy">
          <div class="rp-report-kicker">VenForce · Relatório executivo</div>
          <h1 class="rp-report-title">Relatório de fechamento financeiro</h1>
          <p class="rp-report-description">Consolidado financeiro e desempenho dos produtos no período.</p>
        </div>
      </div>
      <div class="rp-report-meta">
        <div class="rp-meta-item">
          <span class="rp-meta-label">Cliente</span>
          <span class="rp-meta-value rp-meta-value--client">${esc(d.cliente || "—")}</span>
        </div>
        <div class="rp-meta-item">
          <span class="rp-meta-label">Período</span>
          <span class="rp-meta-value">${esc(displayPeriod)}</span>
        </div>
        <div class="rp-meta-item">
          <span class="rp-meta-label">Marketplace</span>
          <span class="rp-meta-value">${esc(displayMarketplace)}</span>
        </div>
        <div class="rp-meta-item">
          <span class="rp-meta-label">Status financeiro</span>
          <span class="rp-hero-status ${statusCls}">${esc(statusLabel)}</span>
        </div>
      </div>
      ${d.geradoEm ? `<div class="rp-meta-note">Relatório gerado em ${esc(fmtDate(d.geradoEm))}</div>` : ""}
    </div>

    <!-- RESUMO EXECUTIVO -->
    <div class="rp-section">
      <div class="rp-section-head">
        <span class="rp-section-badge">Resumo Executivo</span>
        <h2 class="rp-section-title">Visão geral do período</h2>
        <div class="rp-section-sub">Os indicadores essenciais para uma leitura rápida do fechamento.</div>
      </div>
      <div class="rp-kpi-grid">
          <div class="rp-kpi rp-kpi-vp">
            <div class="rp-kpi-label">Faturamento</div>
            <div class="rp-kpi-value">${brl(d.gross)}</div>
            <div class="rp-kpi-sub">Receita bruta no período</div>
          </div>
          <div class="rp-kpi rp-kpi-blue">
            <div class="rp-kpi-label">Receita líquida</div>
            <div class="rp-kpi-value">${brl(d.net)}</div>
            <div class="rp-kpi-sub">Após tarifas e envio</div>
          </div>
          <div class="rp-kpi rp-kpi-ok">
            <div class="rp-kpi-label">Lucro de contribuição</div>
            <div class="rp-kpi-value">${brl(d.lc)}</div>
            <div class="rp-kpi-sub">LC total do fechamento</div>
            <span class="rp-kpi-pill ${d.lc > 0 ? "rp-pill-ok" : "rp-pill-crit"}">${d.lc > 0 ? "Positivo" : "Negativo"}</span>
          </div>
          <div class="rp-kpi rp-kpi-blue rp-kpi-emphasis">
            <div class="rp-kpi-label">Margem de contribuição</div>
            <div class="rp-kpi-value">${pct(d.mc)}</div>
            <div class="rp-kpi-sub">MC média do período</div>
            ${kpiPill(d.mc)}
          </div>
          <div class="rp-kpi rp-kpi-featured ${resultKpiTone}">
            <div class="rp-kpi-label">Resultado final</div>
            <div class="rp-kpi-value">${brl(d.result)}</div>
            <div class="rp-kpi-sub">Após ADS, VenForce e Afiliados</div>
            <span class="rp-kpi-pill ${d.result > 0 ? "rp-pill-ok" : d.result < 0 ? "rp-pill-crit" : "rp-pill-muted"}">${d.result > 0 ? "Positivo" : d.result < 0 ? "Negativo" : "Neutro"}</span>
          </div>
          <div class="rp-kpi rp-kpi-muted">
            <div class="rp-kpi-label">TACoS</div>
            <div class="rp-kpi-value">${pct(d.tacos)}</div>
            <div class="rp-kpi-sub">ADS como % da receita bruta</div>
            <span class="rp-kpi-pill rp-pill-muted">${d.tacos > 0 ? "Informativo" : "Sem ADS"}</span>
          </div>
      </div>
    </div>

    <!-- RESULTADO FINANCEIRO -->
    <div class="rp-section">
      <div class="rp-section-head">
        <span class="rp-section-badge">Resultado financeiro</span>
        <h2 class="rp-section-title">Composição do fechamento</h2>
        <div class="rp-section-sub">Da receita bruta ao resultado final consolidado.</div>
      </div>
      <div class="rp-result-grid">
        <div class="rp-ledger">
          <h3 class="rp-card-title">Demonstrativo resumido</h3>
          <div class="rp-ledger-row">
            <span class="rp-ledger-label">Faturamento <small>Receita bruta</small></span>
            <span class="rp-ledger-value">${brl(d.gross)}</span>
          </div>
          <div class="rp-ledger-row">
            <span class="rp-ledger-label">Receita líquida <small>Após tarifas e envio</small></span>
            <span class="rp-ledger-value">${brl(d.net)}</span>
          </div>
          <div class="rp-ledger-row">
            <span class="rp-ledger-label">Lucro de contribuição <small>Margem média de ${pct(d.mc)}</small></span>
            <span class="rp-ledger-value">${brl(d.lc)}</span>
          </div>
          <div class="rp-ledger-row rp-ledger-row--total">
            <span class="rp-ledger-label">Resultado final</span>
            <span class="rp-ledger-value">${brl(d.result)}</span>
          </div>
        </div>
        <div class="rp-result-card ${resultTone}">
          <div>
            <div class="rp-result-card__label">Resultado do período</div>
            <div class="rp-result-card__value">${brl(d.result)}</div>
          </div>
          <div>
            <span class="rp-hero-status ${statusCls}">${esc(statusLabel)}</span>
            <div class="rp-result-card__note">Resultado após as despesas informadas no fechamento.</div>
          </div>
        </div>
      </div>
    </div>

    <!-- DESTAQUES E PONTOS DE ATENÇÃO -->
    <div class="rp-section">
      <div class="rp-section-head">
        <span class="rp-section-badge">Destaques e atenções</span>
        <h2 class="rp-section-title">Leitura executiva</h2>
        <div class="rp-section-sub">Principais sinais para orientar a análise e as próximas decisões.</div>
      </div>
      <div class="rp-insights-grid">
        <div class="rp-insight-group rp-insight-group--positive">
          <div class="rp-insight-head"><span class="rp-insight-icon">✓</span> Destaques positivos</div>
          <div class="rp-destaques">
            ${d.destaques.length ? d.destaques.map(t => `
              <div class="rp-destaque rp-destaque-ok">
                <span class="rp-destaque-icon">✓</span><span>${esc(t)}</span>
              </div>`).join("") : `<p class="rp-insight-empty">Nenhum destaque positivo registrado para o período.</p>`}
          </div>
        </div>
        <div class="rp-insight-group rp-insight-group--attention">
          <div class="rp-insight-head"><span class="rp-insight-icon">!</span> Pontos de atenção</div>
          <div class="rp-alerts">
            ${d.atencoes.map(t => `
              <div class="rp-destaque rp-destaque-warn">
                <span class="rp-destaque-icon">!</span><span>${esc(t)}</span>
              </div>`).join("")}
            ${alertItems.map(a => `<div class="rp-alert ${a.cls}">
              <span class="rp-alert-icon">${a.cls === "rp-alert-crit" ? "×" : "!"}</span><span>${a.text}</span>
            </div>`).join("")}
            ${!d.atencoes.length && !alertItems.length ? `<p class="rp-insight-empty">Nenhum ponto de atenção identificado para o período.</p>` : ""}
          </div>
        </div>
      </div>
    </div>

    <!-- DESPESAS E AJUSTES -->
    ${(d.ads > 0 || d.venforce > 0 || d.affiliates > 0) ? `
    <div class="rp-section">
      <div class="rp-section-head">
        <span class="rp-section-badge">Despesas e ajustes</span>
        <h2 class="rp-section-title">Investimentos do período</h2>
        <div class="rp-section-sub">ADS, afiliados, VenForce e indicadores de retorno · ${esc(displayPeriod)}</div>
      </div>

        <div class="rp-kpi-grid rp-kpi-grid--compact">
          <div class="rp-kpi rp-kpi-vp">
            <div class="rp-kpi-label">Investimento ADS</div>
            <div class="rp-kpi-value">${brl(d.ads)}</div>
            <div class="rp-kpi-sub">Total no período</div>
          </div>
          <div class="rp-kpi rp-kpi-warn">
            <div class="rp-kpi-label">TACoS</div>
            <div class="rp-kpi-value">${pct(d.tacos)}</div>
            <div class="rp-kpi-sub">Custo s/ receita total</div>
          </div>
          <div class="rp-kpi rp-kpi-muted">
            <div class="rp-kpi-label">Receita via Afiliados</div>
            <div class="rp-kpi-value">${brl(d.affiliates)}</div>
            <div class="rp-kpi-sub">Comissão paga</div>
          </div>
          <div class="rp-kpi rp-kpi-ok">
            <div class="rp-kpi-label">ROAS ADS</div>
            <div class="rp-kpi-value">${d.ads > 0 ? (d.gross / d.ads).toFixed(1) + "x" : "—"}</div>
            <div class="rp-kpi-sub">Retorno sobre verba</div>
          </div>
        </div>

        <div class="rp-card rp-expense-detail">
          <h3 class="rp-card-title">Composição das despesas e canais</h3>
          <table class="rp-canais-table">
            <tr>
              <td><span class="rp-canais-label"><span class="rp-canais-dot rp-canais-dot--primary"></span> Investimento ADS</span></td>
              <td>${brl(d.ads)}</td>
            </tr>
            <tr>
              <td><span class="rp-canais-label"><span class="rp-canais-dot rp-canais-dot--warning"></span> TACoS</span></td>
              <td>${pct(d.tacos)}</td>
            </tr>
            <tr>
              <td><span class="rp-canais-label"><span class="rp-canais-dot rp-canais-dot--success"></span> Comissão paga (Afiliados)</span></td>
              <td>${brl(d.affiliates)}</td>
            </tr>
            <tr>
              <td><span class="rp-canais-label"><span class="rp-canais-dot rp-canais-dot--info"></span> ROAS ADS</span></td>
              <td>${d.ads > 0 ? (d.gross / d.ads).toFixed(1) + "x" : "—"}</td>
            </tr>
            <tr>
              <td><span class="rp-canais-label"><span class="rp-canais-dot rp-canais-dot--neutral"></span> VenForce</span></td>
              <td>${brl(d.venforce)}</td>
            </tr>
          </table>
      </div>
    </div>` : ""}

    <!-- PLANO DE PRIORIDADES (manual) -->
    ${d.prio && (
      (d.prio.alta  || []).some(i => i.titulo) ||
      (d.prio.media || []).some(i => i.titulo) ||
      (d.prio.baixa || []).some(i => i.titulo)
    ) ? `
    <div class="rp-section">
      <div class="rp-section-head">
        <span class="rp-section-badge">Próximo período</span>
        <h2 class="rp-section-title">Prioridades para o próximo período</h2>
        <div class="rp-section-sub">Ações registradas para orientar o próximo ciclo.</div>
      </div>
        <div class="rp-prio-grid">
          ${[
            { key: "alta",  label: "Alta prioridade" },
            { key: "media", label: "Média prioridade" },
            { key: "baixa", label: "Baixa prioridade" },
          ].map(col => {
            const items = (d.prio[col.key] || []).filter(i => i.titulo);
            return `<div class="rp-prio-col rp-prio-col--${col.key}">
              <div class="rp-prio-col-head">
                <span class="rp-prio-dot"></span>
                ${esc(col.label)}
              </div>
              <div class="rp-prio-items">
                ${items.length ? items.map(item => `
                  <div class="rp-prio-item">
                    <div class="rp-prio-item-title">${esc(item.titulo)}</div>
                    ${item.desc ? `<div class="rp-prio-item-desc">${esc(item.desc)}</div>` : ""}
                    ${item.data ? `<div class="rp-prio-item-date">📅 ${esc(item.data)}</div>` : ""}
                  </div>`).join("")
                : `<div class="rp-prio-empty">—</div>`}
              </div>
            </div>`;
          }).join("")}
        </div>
    </div>` : ""}${comparativoHtml}

    <!-- PERFORMANCE DOS PRODUTOS -->
    ${d.rows.length ? `
    <div class="rp-section">
      <div class="rp-section-head">
        <span class="rp-section-badge">Performance dos produtos</span>
        <h2 class="rp-section-title">Saúde do portfólio</h2>
        <div class="rp-section-sub">Distribuição dos ${num(d.rows.length)} produtos conforme a margem de contribuição.</div>
      </div>
      <div class="rp-performance-grid">
        <div class="rp-performance-stat">
          <div class="rp-performance-stat__top"><span class="rp-performance-dot rp-performance-dot--ok"></span> Saudáveis</div>
          <div class="rp-performance-stat__value">${num(productStatus.saudavel)}</div>
        </div>
        <div class="rp-performance-stat">
          <div class="rp-performance-stat__top"><span class="rp-performance-dot rp-performance-dot--warn"></span> Em atenção</div>
          <div class="rp-performance-stat__value">${num(productStatus.atencao)}</div>
        </div>
        <div class="rp-performance-stat">
          <div class="rp-performance-stat__top"><span class="rp-performance-dot rp-performance-dot--crit"></span> Críticos</div>
          <div class="rp-performance-stat__value">${num(productStatus.critico)}</div>
        </div>
        <div class="rp-performance-stat">
          <div class="rp-performance-stat__top"><span class="rp-performance-dot rp-performance-dot--neutral"></span> Sem custo</div>
          <div class="rp-performance-stat__value">${num(productStatus.sem_custo)}</div>
        </div>
      </div>
    </div>

    <!-- GRÁFICOS -->
    <div class="rp-section">
      <div class="rp-section-head">
        <span class="rp-section-badge">Gráficos</span>
        <h2 class="rp-section-title">Análise visual</h2>
        <div class="rp-section-sub">Comparação do lucro de contribuição e distribuição de status.</div>
      </div>
      <div class="rp-charts-row">
        <div class="rp-card rp-chart-card">
          <h3 class="rp-card-title">Top 10 produtos por LC</h3>
          <div class="rp-chart-wrap"><canvas id="rp-chart-bar"></canvas></div>
          <p class="rp-chart-note">Ordenado por lucro de contribuição decrescente.</p>
        </div>
        <div class="rp-card rp-chart-card">
          <h3 class="rp-card-title">Distribuição de status</h3>
          <div class="rp-chart-wrap"><canvas id="rp-chart-donut"></canvas></div>
          <p class="rp-chart-note">Saudável = MC ≥ 15%. Atenção = 0–15%. Crítico = MC negativa.</p>
        </div>
      </div>
    </div>` : ""}

    <!-- DETALHAMENTO POR PRODUTO -->
    ${d.rows.length ? `
    <div class="rp-section">
      <div class="rp-section-head">
        <span class="rp-section-badge">Tabela detalhada</span>
        <h2 class="rp-section-title">Detalhamento por produto</h2>
        <div class="rp-section-sub">${num(d.rows.length)} produto(s) · ordenado por LC decrescente</div>
      </div>
        <div class="rp-table-card">
          <div class="rp-table-head">
            <span class="rp-table-title">Produtos</span>
            <input id="rp-search" class="rp-search no-print" type="search" placeholder="Buscar produto ou ID…" />
          </div>
          <div class="rp-table-scroll">
            <table class="rp-table">
              <thead><tr>
                <th>Produto</th>
                <th class="r rp-col-money">Receita</th>
                <th class="r rp-col-money">LC</th>
                <th class="r rp-col-percent">MC</th>
                <th class="rp-col-status">Status</th>
              </tr></thead>
              <tbody id="rp-tbody"></tbody>
            </table>
          </div>
          <div class="rp-table-foot" id="rp-tfoot"></div>
        </div>
    </div>` : ""}

    <!-- METODOLOGIA -->
    ${buildMetodologia(d)}

  </div>`;

  // Inicializar gráficos e tabela
  _tableRows = d.rows;
  _tableUnmatched = d.unmatched;

  requestAnimationFrame(() => {
    renderBarChart("rp-chart-bar", d.rows);
    renderDonutChart("rp-chart-donut", d.rows, d.unmatched);
    renderTable();

    const searchEl = document.getElementById("rp-search");
    if (searchEl) searchEl.addEventListener("input", e => { _tableQ = e.target.value; renderTable(); });
  });
}

// ── RENDER ERROR ──────────────────────────────────────────────────────────────

function renderError(msg) {
  const root = document.getElementById("rp-root");
  if (!root) return;
  root.innerHTML = `
    <div class="rp-error-wrap">
      <div class="rp-error">
        <div class="rp-error-icon">⚠️</div>
        <div class="rp-error-title">Não foi possível abrir o relatório</div>
        <div class="rp-error-msg">${esc(msg || "Token inválido ou expirado.")}</div>
      </div>
    </div>`;
}

// ── BOOT ──────────────────────────────────────────────────────────────────────

// Visualização interna (Cliente 360 → aba Fechamentos → "Abrir"): usa o
// endpoint autenticado /entregas-cliente/:id, sem exigir token_publico —
// funciona para rascunhos e para fechamentos já publicados.
async function initInterno(entregaId) {
  if (!TOKEN) { renderError("Sessão não encontrada. Abra este link a partir do Portal (Cliente 360)."); return; }
  try {
    const res = await fetch(`${API_BASE}/entregas-cliente/${encodeURIComponent(entregaId)}`, {
      headers: { Authorization: "Bearer " + TOKEN },
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      renderError(j?.erro || j?.error || `Erro ${res.status}.`);
      return;
    }
    const json = await res.json();
    const entrega = json?.entrega || json;
    const payload = entrega?.payload_json;
    if (!payload || typeof payload !== "object") { renderError("Fechamento inválido ou vazio."); return; }
    renderReport(payload, { internal: true, publicado: !!entrega.publicado });
  } catch (err) {
    renderError("Erro de conexão ao carregar o fechamento.");
  }
}

// Visualização pública (link enviado ao cliente): usa o token público,
// somente para fechamentos publicados.
async function initPublico(token) {
  try {
    const res = await fetch(`${API_BASE}/public/entregas/${encodeURIComponent(token)}`);
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      renderError(j?.erro || j?.error || `Erro ${res.status}.`);
      return;
    }
    const json = await res.json();
    const payload = json?.entrega?.payload_json || json?.payload_json || json;
    if (!payload || typeof payload !== "object") { renderError("Relatório inválido ou vazio."); return; }
    renderReport(payload);
  } catch (err) {
    renderError("Erro de conexão ao carregar o relatório.");
  }
}

async function init() {
  const entregaId = qs("entregaId");
  const token = qs("token");
  if (entregaId) { await initInterno(entregaId); return; }
  if (token) { await initPublico(token); return; }
  renderError("Token não encontrado na URL.");
}

document.addEventListener("DOMContentLoaded", () => {
  init();
  document.getElementById("btn-pdf")?.addEventListener("click", () => window.print());
});
