// Datas e durações da Central, sempre no horário de Brasília.
const TZ = "America/Sao_Paulo";
const MIN = 60_000;

const f = (opcoes) => new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, ...opcoes });
const HORA = f({ hour: "2-digit", minute: "2-digit" });
const DIA_HORA = f({ day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const DIA = f({ day: "2-digit", month: "2-digit", year: "numeric" });

const valido = (v) => v != null && !Number.isNaN(new Date(v).getTime());

export const hora = (v) => (valido(v) ? HORA.format(new Date(v)) : "—");
export const dataHora = (v) => (valido(v) ? DIA_HORA.format(new Date(v)).replace(",", "") : "—");
export const dia = (v) => (valido(v) ? DIA.format(new Date(v)) : "—");

export function duracao(msTotal) {
  const min = Math.max(0, Math.round(msTotal / MIN));
  if (min < 1) return "menos de 1 min";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 && h < 6 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 dia" : `${d} dias`;
}

export function relativo(v, agora = Date.now()) {
  if (!valido(v)) return "—";
  const delta = new Date(v).getTime() - agora;
  if (Math.abs(delta) < MIN) return "agora";
  return delta > 0 ? `em ${duracao(delta)}` : `há ${duracao(-delta)}`;
}

// "17:09–17:19"; acrescenta o dia quando não é hoje.
export function janela(j, agora = Date.now()) {
  if (!j) return "—";
  const texto = `${hora(j.inicio)}–${hora(j.fim)}`;
  return dia(j.inicio) === dia(agora) ? texto : `${dataHora(j.inicio)}–${hora(j.fim)}`;
}

export function rotuloDia(v, agora = Date.now()) {
  const d = dia(v);
  if (d === dia(agora)) return "Hoje";
  if (d === dia(agora - 24 * 60 * MIN)) return "Ontem";
  return d;
}

export function juntar(lista) {
  if (lista.length < 2) return lista.join("");
  return `${lista.slice(0, -1).join(", ")} e ${lista[lista.length - 1]}`;
}
