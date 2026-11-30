// server/services/centralVendas/centralVendasFullNoturno.js
//
// Custo Full no mês aberto, na janela das vendas. O sync noturno chama o
// MESMO serviço do Financeiro (financeiroFullService.obterFullDoFechamento,
// atualizar=1) para as contas com Full: mesma leitura do Billing (paginação
// deduplicada por detail_id, completude conferida), mesmo cache
// (financeiro_full_cache, agora com `porDia`), mesma trava contra consultas
// simultâneas da conta. Nada é armazenado de novo e o frete Full (CFFE/CFFI)
// continua fora (o serviço só lê os subtipos de armazenagem/coleta/retirada).
//
// Flag desligada por padrão:
//   CENTRAL_VENDAS_FULL_NOTURNO=true
//   CENTRAL_VENDAS_FULL_NOTURNO_CONTAS="41,248" (ids) ou "*" (= contas com
//     histórico de Full no cache do Financeiro nos últimos 3 meses)
//   CENTRAL_VENDAS_FULL_NOTURNO_MAX_CONTAS (padrão 10) — teto por rodada: cada
//     conta custa ~2–6 chamadas ao Billing, espaçadas de ~14 s pelo serviço.
//     O teto é distribuído em rodízio (selecionarRodizio), não por ordem de chegada.
// Falha (ML lento, 429, sem permissão) só fica no log: nunca afeta a
// publicação dos pedidos, que já aconteceu antes.

const ENV = "CENTRAL_VENDAS_FULL_NOTURNO";
const ENV_CONTAS = "CENTRAL_VENDAS_FULL_NOTURNO_CONTAS";
const ENV_MAX = "CENTRAL_VENDAS_FULL_NOTURNO_MAX_CONTAS";
const LIGADO = new Set(["1", "true", "on", "yes", "sim"]);
const MAX_PADRAO = 10;

function configuracao(env = process.env) {
  const ligado = LIGADO.has(String(env[ENV] ?? "").trim().toLowerCase());
  const lista = String(env[ENV_CONTAS] || "").split(",").map((v) => v.trim()).filter(Boolean);
  const n = Number.parseInt(env[ENV_MAX], 10);
  return {
    ligado: ligado && lista.length > 0,
    todas: lista.includes("*"),
    ids: new Set(lista.filter((v) => /^\d+$/.test(v)).map(Number)),
    maxContas: Number.isFinite(n) && n > 0 ? Math.min(n, 100) : MAX_PADRAO,
  };
}

// Contas com Full de verdade (custo > 0 em algum dos últimos 3 meses).
async function contasComHistoricoFull(db) {
  const { rows } = await db.query(
    `SELECT DISTINCT cliente_conta_id FROM financeiro_full_cache
      WHERE custo_full > 0 AND mes_ref >= to_char((CURRENT_DATE - INTERVAL '3 months'), 'YYYY-MM')`
  ).catch((err) => (err?.code === "42P01" ? { rows: [] } : Promise.reject(err)));
  return new Set(rows.map((r) => Number(r.cliente_conta_id)));
}

// Rodízio justo do teto por rodada: o teto (MAX_CONTAS) vai para as contas com
// o Full MAIS DESATUALIZADO no mês da rodada (nunca consultado primeiro, depois
// consultado_em mais antigo). A conta atualizada hoje vai para o fim da fila e
// a que ficou de fora é a primeira amanhã: nenhuma fica desatualizada para sempre.
async function ultimaConsultaFull(db, { contaIds, competencias }) {
  const ids = [...new Set((contaIds || []).map(Number).filter(Number.isFinite))];
  const comps = [...new Set((competencias || []).filter((c) => /^\d{4}-\d{2}$/.test(String(c))))];
  const out = new Map();
  if (!ids.length || !comps.length) return out;
  const { rows } = await db.query(
    `SELECT cliente_conta_id, min(consultado_em) AS em FROM financeiro_full_cache
      WHERE cliente_conta_id = ANY($1::bigint[]) AND mes_ref = ANY($2::text[]) GROUP BY 1`,
    [ids, comps]
  ).catch((err) => (err?.code === "42P01" ? { rows: [] } : Promise.reject(err)));
  for (const r of rows) out.set(Number(r.cliente_conta_id), r.em ? new Date(r.em).getTime() : null);
  return out;
}

function selecionarRodizio(candidatos, ultima, max) {
  const ids = [...new Set((candidatos || []).map(Number))];
  const chave = (id) => (ultima.has(id) && ultima.get(id) !== null ? ultima.get(id) : -Infinity);
  ids.sort((a, b) => chave(a) - chave(b) || a - b);
  return new Set(ids.slice(0, Math.max(0, max)));
}

// 429 do Billing (o ML devolve "Http status error with code 429" embrulhado em 400): o mesmo limite que o
// Sentinel e a coleta da Central respeitam pela pausa global `billing_429`.
function eh429(resp) {
  return /code 429|status 429|HTTP 429|too many requests/i.test(String(resp?.motivo || resp?.mensagem || ""));
}

// Orçamento da rodada: contador compartilhado entre os grupos.
function criarOrcamento(cfg) {
  let usadas = 0;
  return { tentar() { if (usadas >= cfg.maxContas) return false; usadas += 1; return true; }, get usadas() { return usadas; } };
}

module.exports = { ENV, ENV_CONTAS, ENV_MAX, configuracao, contasComHistoricoFull, criarOrcamento, ultimaConsultaFull, selecionarRodizio, eh429 };
