// Períodos do fechamento Shopee via API, sempre em America/Sao_Paulo (UTC−3,
// sem horário de verão desde 2019). Recorte por create_time do pedido.
//   "YYYY-MM"                 mês civil completo
//   "ultimos30" / "ultimosN"  N dias COMPLETOS terminando ontem (hoje fica de
//                             fora: o dia em curso ainda está mudando)
//   { de, ate } YYYY-MM-DD    intervalo personalizado, inclusivo, ate ≤ ontem
// Máximo 93 dias por extração (limite operacional, não da Shopee).
const OFFSET = 3 * 3600;
const DIA = 86400;
const MAX_DIAS = 93;

function erro(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  e.code = "PERIODO_INVALIDO";
  return e;
}

// Meia-noite de São Paulo do dia YYYY-MM-DD, em segundos Unix.
function inicioDoDia(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) throw erro(`Data inválida: ${iso} (use YYYY-MM-DD).`);
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000;
  const d = new Date(t * 1000);
  if (d.getUTCMonth() + 1 !== Number(m[2]) || d.getUTCDate() !== Number(m[3])) throw erro(`Data inválida: ${iso}.`);
  return t + OFFSET;
}

function isoDoDia(seg) {
  return new Date((seg - OFFSET) * 1000).toISOString().slice(0, 10);
}

function hojeSp(nowMs) {
  return isoDoDia(Math.floor(nowMs / 1000) - (Math.floor(nowMs / 1000) - OFFSET) % DIA);
}

function montar(tipo, deIso, ateIso) {
  const inicio = inicioDoDia(deIso);
  const fimExclusivo = inicioDoDia(ateIso) + DIA;
  if (fimExclusivo <= inicio) throw erro("O fim do período é anterior ao início.");
  if ((fimExclusivo - inicio) / DIA > MAX_DIAS) throw erro(`Período acima de ${MAX_DIAS} dias.`);
  const chave = tipo === "mes" ? deIso.slice(0, 7) : `${deIso}_a_${ateIso}`;
  return { tipo, chave, de: deIso, ate: ateIso, inicio, fimExclusivo, fuso: "America/Sao_Paulo (UTC-3)" };
}

function resolverPeriodo({ periodo, de, ate } = {}, nowMs = Date.now()) {
  const hoje = hojeSp(nowMs);
  const ontem = isoDoDia(inicioDoDia(hoje) - DIA);
  if (de || ate) {
    if (!de || !ate) throw erro("Informe de e ate (YYYY-MM-DD).");
    if (ate > ontem) throw erro(`ate deve ser no máximo ontem (${ontem}).`);
    return montar("intervalo", de, ate);
  }
  const p = String(periodo || "").trim().toLowerCase();
  const ult = /^ultimos(\d{1,2})$/.exec(p);
  if (ult) {
    const n = Number(ult[1]);
    if (n < 1) throw erro("ultimosN exige N ≥ 1.");
    return { ...montar("ultimos", isoDoDia(inicioDoDia(hoje) - n * DIA), ontem), chave: `ultimos${n}_${isoDoDia(inicioDoDia(hoje) - n * DIA)}_a_${ontem}` };
  }
  const m = /^(\d{4})-(\d{2})$/.exec(p);
  if (m) {
    const mes = Number(m[2]);
    if (mes < 1 || mes > 12) throw erro("Mês inválido.");
    const ultimoDia = new Date(Date.UTC(Number(m[1]), mes, 0)).getUTCDate();
    const fim = `${m[1]}-${m[2]}-${String(ultimoDia).padStart(2, "0")}`;
    if (`${m[1]}-${m[2]}-01` > ontem) throw erro("Mês ainda não começou.");
    // Mês em curso: vai até ontem (e o snapshot diz isso em `ate`).
    return { ...montar("mes", `${m[1]}-${m[2]}-01`, fim <= ontem ? fim : ontem), parcial: fim > ontem };
  }
  throw erro("Período inválido: use YYYY-MM, ultimos30 ou de/ate (YYYY-MM-DD).");
}

module.exports = { resolverPeriodo, inicioDoDia, isoDoDia, MAX_DIAS };
