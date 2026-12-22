// Datas nos textos de evidência, sempre no horário de Brasília.
const f = (o) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", ...o });
const DIA_HORA = f({ day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const HORA = f({ hour: "2-digit", minute: "2-digit" });
const data = (v) => (v == null || Number.isNaN(new Date(v).getTime()) ? null : new Date(v));

const dataHora = (v) => (data(v) ? DIA_HORA.format(data(v)).replace(",", "") : "data não registrada");
const janela = (j) => (j ? `${dataHora(j.inicio)}–${HORA.format(new Date(j.fim))}` : null);

module.exports = { dataHora, janela };
