// server/services/chatIa/periodo.js
//
// Helpers PUROS de data do Chat de IA. Datas são sempre strings "AAAA-MM-DD"
// e a aritmética é feita em UTC puro (nunca no fuso da máquina). O "hoje" do
// chat é o dia no fuso de São Paulo, reusado de inicioService.

const { hojeEmSaoPaulo } = require("../inicioService");

const DIA_MS = 24 * 60 * 60 * 1000;
const FORMATO_DIA = /^\d{4}-\d{2}-\d{2}$/;

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dataUtc(ano, mes, dia) {
  const d = new Date(0);
  d.setUTCFullYear(ano, mes - 1, dia);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function paraDia(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function hojeSaoPaulo(agora = new Date()) {
  return hojeEmSaoPaulo(agora);
}

// ms UTC à meia-noite do dia | null quando a data não existe (ex.: 2026-02-30).
function parseDia(s) {
  if (typeof s !== "string" || !FORMATO_DIA.test(s)) return null;
  const [ano, mes, dia] = s.split("-").map(Number);
  const d = dataUtc(ano, mes, dia);
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
  return d.getTime();
}

function somarDias(dia, n) {
  const ms = parseDia(dia);
  if (ms === null || !Number.isInteger(n)) return null;
  return paraDia(ms + n * DIA_MS);
}

function diasInclusivos(de, ate) {
  const deMs = parseDia(de);
  const ateMs = parseDia(ate);
  if (deMs === null || ateMs === null) return null;
  return Math.round((ateMs - deMs) / DIA_MS) + 1;
}

function listarDias(de, ate) {
  const deMs = parseDia(de);
  const ateMs = parseDia(ate);
  if (deMs === null || ateMs === null) return [];
  const dias = [];
  for (let ms = deMs; ms <= ateMs; ms += DIA_MS) dias.push(paraDia(ms));
  return dias;
}

// Segunda-feira da semana de `dia` (semana começa na segunda).
function inicioSemana(dia) {
  const ms = parseDia(dia);
  if (ms === null) return null;
  const diaDaSemana = new Date(ms).getUTCDay(); // 0 = domingo
  const voltas = (diaDaSemana + 6) % 7; // segunda = 0
  return paraDia(ms - voltas * DIA_MS);
}

function formatarBr(dia) {
  const [ano, mes, d] = dia.split("-");
  return `${d}/${mes}/${ano}`;
}

function validarPeriodoVendas(de, ate, hoje, { maxDias = 366 } = {}) {
  const erro = (mensagem) => ({ erro: "PERIODO_INVALIDO", mensagem });
  const deMs = parseDia(de);
  const ateMs = parseDia(ate);
  const hojeMs = parseDia(hoje);
  if (deMs === null) return erro("Data inicial inválida (use AAAA-MM-DD).");
  if (ateMs === null) return erro("Data final inválida (use AAAA-MM-DD).");
  if (hojeMs === null) return erro("Data de hoje inválida (use AAAA-MM-DD).");
  const anoDe = Number(de.slice(0, 4));
  const anoAte = Number(ate.slice(0, 4));
  if (anoDe < 2000 || anoDe > 2100 || anoAte < 2000 || anoAte > 2100) {
    return erro("As datas devem estar entre 2000 e 2100.");
  }
  if (deMs > ateMs) return erro("A data inicial não pode ser depois da data final.");
  if (ateMs > hojeMs) return erro(`A data final não pode ser depois de hoje (${formatarBr(hoje)}).`);
  const dias = Math.round((ateMs - deMs) / DIA_MS) + 1;
  if (dias > maxDias) return erro(`O período máximo é de ${maxDias} dias (pedido: ${dias}).`);
  return null;
}

function ultimosNDias(n, hoje) {
  if (!Number.isInteger(n) || n <= 0) return null;
  return { de: somarDias(hoje, -(n - 1)), ate: hoje };
}

function ultimasNSemanas(n, hoje) {
  if (!Number.isInteger(n) || n <= 0) return null;
  return { de: somarDias(hoje, -(7 * n - 1)), ate: hoje };
}

function diasNoMes(ano, mes) {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

// Dia N do mês corrente; se ainda não chegou, do mês anterior; se não existe
// naquele mês (31 em novembro), null.
function diaDoMes(n, hoje) {
  const ms = parseDia(hoje);
  if (ms === null || !Number.isInteger(n) || n < 1 || n > 31) return null;
  const d = new Date(ms);
  let ano = d.getUTCFullYear();
  let mes = d.getUTCMonth(); // 0-based
  if (n > d.getUTCDate()) {
    mes -= 1;
    if (mes < 0) {
      mes = 11;
      ano -= 1;
    }
  }
  if (n > diasNoMes(ano, mes + 1)) return null;
  return `${ano}-${pad2(mes + 1)}-${pad2(n)}`;
}

// Mês inteiro. Sem ano: mês futuro → ano anterior; mês corrente → 01..hoje;
// senão 01..último dia. Com ano explícito, vale o ano informado (o mês
// corrente, ainda assim, para em hoje).
function mesInteiro(mes1a12, hoje, ano = null) {
  const ms = parseDia(hoje);
  if (ms === null || !Number.isInteger(mes1a12) || mes1a12 < 1 || mes1a12 > 12) return null;
  const d = new Date(ms);
  const anoHoje = d.getUTCFullYear();
  const mesHoje = d.getUTCMonth() + 1;
  let anoAlvo = ano;
  if (anoAlvo === null || anoAlvo === undefined) {
    anoAlvo = mes1a12 > mesHoje ? anoHoje - 1 : anoHoje;
  }
  const de = `${anoAlvo}-${pad2(mes1a12)}-01`;
  let ate = `${anoAlvo}-${pad2(mes1a12)}-${pad2(diasNoMes(anoAlvo, mes1a12))}`;
  if (anoAlvo === anoHoje && mes1a12 === mesHoje) ate = hoje;
  return { de, ate };
}

function referenciasDePeriodo(hoje) {
  const ms = parseDia(hoje);
  if (ms === null) return null;
  const d = new Date(ms);
  const ano = d.getUTCFullYear();
  const mes = d.getUTCMonth() + 1;
  const segunda = inicioSemana(hoje);
  const primeiroDoMes = `${ano}-${pad2(mes)}-01`;
  const mesPassadoAte = somarDias(primeiroDoMes, -1);
  return {
    hoje,
    ontem: somarDias(hoje, -1),
    anteontem: somarDias(hoje, -2),
    estaSemana: { de: segunda, ate: hoje },
    semanaPassada: { de: somarDias(segunda, -7), ate: somarDias(segunda, -1) },
    esteMes: { de: primeiroDoMes, ate: hoje },
    mesPassado: { de: `${mesPassadoAte.slice(0, 7)}-01`, ate: mesPassadoAte },
    ultimos7: ultimosNDias(7, hoje),
    ultimos30: ultimosNDias(30, hoje),
  };
}

function textoReferencias(hoje) {
  const r = referenciasDePeriodo(hoje);
  if (!r) return "";
  const intervalo = (p) => `${p.de} a ${p.ate}`;
  return [
    `- hoje: ${r.hoje}`,
    `- ontem: ${r.ontem}`,
    `- anteontem: ${r.anteontem}`,
    `- esta semana: ${intervalo(r.estaSemana)}`,
    `- semana passada: ${intervalo(r.semanaPassada)}`,
    `- este mês: ${intervalo(r.esteMes)}`,
    `- mês passado: ${intervalo(r.mesPassado)}`,
    `- últimos 7 dias: ${intervalo(r.ultimos7)}`,
    `- últimos 30 dias: ${intervalo(r.ultimos30)}`,
  ].join("\n");
}

function granularidadePara(dias) {
  if (dias <= 62) return "dia";
  if (dias <= 182) return "semana";
  return "mes";
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function acumular(soma, campo, valor) {
  if (valor === null || valor === undefined) return;
  const n = Number(valor);
  if (!Number.isFinite(n)) return;
  soma[campo] = (soma[campo] === null ? 0 : soma[campo]) + n;
}

// Agrega a série diária { dia, fonte, vendas, faturamento, lucro } por semana
// (segunda-feira) ou mês (AAAA-MM). de/ate = primeiro/último dia presente no
// grupo; soma só os não-null (null nunca vira 0); fontes diferentes = "misto".
function agruparSerie(pontos, granularidade) {
  const lista = Array.isArray(pontos) ? pontos : [];
  if (granularidade === "dia") return lista.slice();
  const chaveDe = granularidade === "mes"
    ? (dia) => String(dia).slice(0, 7)
    : (dia) => inicioSemana(dia);
  const grupos = new Map();
  for (const ponto of lista) {
    const chave = chaveDe(ponto.dia);
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(ponto);
  }
  const saida = [];
  for (const grupo of grupos.values()) {
    let de = null;
    let ate = null;
    const fontes = new Set();
    const soma = { vendas: null, faturamento: null, lucro: null, lucroProvisorio: null };
    let temProvisorio = false;
    let provisorioIncompleto = false;
    for (const ponto of grupo) {
      if (de === null || ponto.dia < de) de = ponto.dia;
      if (ate === null || ponto.dia > ate) ate = ponto.dia;
      if (Array.isArray(ponto.fontes)) {
        for (const fonte of ponto.fontes) if (fonte) fontes.add(fonte);
      } else if (ponto.fonte) {
        fontes.add(ponto.fonte);
      }
      acumular(soma, "vendas", ponto.vendas);
      acumular(soma, "faturamento", ponto.faturamento);
      acumular(soma, "lucro", ponto.lucro);
      if (ponto.provisorio === true) {
        temProvisorio = true;
        if (ponto.provisorioIncompleto === true || ponto.lucroProvisorio === null || ponto.lucroProvisorio === undefined) {
          provisorioIncompleto = true;
        }
        acumular(soma, "lucroProvisorio", ponto.lucroProvisorio);
      }
    }
    const bucket = {
      de,
      ate,
      fonte: fontes.size === 1 ? [...fontes][0] : "misto",
      vendas: soma.vendas,
      faturamento: soma.faturamento === null ? null : round2(soma.faturamento),
      lucro: soma.lucro === null ? null : round2(soma.lucro),
    };
    if (temProvisorio) {
      bucket.provisorio = true;
      bucket.lucroProvisorio = provisorioIncompleto
        ? null
        : (soma.lucroProvisorio === null ? null : round2(soma.lucroProvisorio));
      if (provisorioIncompleto) bucket.provisorioIncompleto = true;
    }
    saida.push(bucket);
  }
  return saida;
}

module.exports = {
  hojeSaoPaulo,
  parseDia,
  somarDias,
  diasInclusivos,
  listarDias,
  inicioSemana,
  validarPeriodoVendas,
  ultimosNDias,
  ultimasNSemanas,
  diaDoMes,
  mesInteiro,
  referenciasDePeriodo,
  textoReferencias,
  granularidadePara,
  agruparSerie,
};
