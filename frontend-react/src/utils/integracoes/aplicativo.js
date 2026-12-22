// Leitura de um aplicativo em frases curtas, para o tooltip e o leitor de tela.
// Só repete o que o servidor informou: sem dado, a frase não aparece.
import { APPS, ESTADO_APP, MOTIVO_APP } from "./modelo.js";
import { dataHora, janela, relativo } from "./formato.js";

const EXPLICAR = new Set(["renovacao_atrasada", "falha_renovacao", "expirado", "revogado", "desconhecido"]);

export function descreverApp(a, agora) {
  const g = a.grant;
  const partes = [];
  if (a.lojaDivergente) partes.push("autorizado em outra loja");
  if (EXPLICAR.has(a.estado) && MOTIVO_APP[a.motivo]) partes.push(MOTIVO_APP[a.motivo]);
  if (g) partes.push(g.ultimoRefreshEm ? `Renovado ${relativo(g.ultimoRefreshEm, agora)}` : `Autorizado em ${dataHora(g.autorizadoEm)}`);
  if (a.proxima) partes.push(`${a.motivo === "FALHA_PASSAGEIRA" ? "Nova tentativa" : "Próxima renovação"} ${janela(a.proxima, agora)}`);
  return { nome: APPS[a.app].curto || APPS[a.app].rotulo, estado: a.lojaDivergente ? "Loja divergente" : ESTADO_APP[a.estado].rotulo, detalhes: partes };
}

export const tomDoApp = (a) => (a.lojaDivergente ? "danger" : ESTADO_APP[a.estado].tom);
