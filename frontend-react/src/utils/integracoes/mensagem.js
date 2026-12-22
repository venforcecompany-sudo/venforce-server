// Mensagem pronta para o seller. Sem jargão: ele não sabe o que é grant.
import { APPS } from "./modelo.js";
import { dataHora, juntar } from "./formato.js";

export function mensagemSeller({ conta, link, apps, jornada }) {
  const loja = jornada?.shopIdEsperado || conta.lojaVinculada;
  if (conta.marketplace === "meli") {
    return [
      `Olá! Para conectar a conta do Mercado Livre ${conta.nome}, de ${conta.cliente.nome}, à Venforce, precisamos da sua autorização.`,
      "", "1. Entre no Mercado Livre com o usuário desta conta.", "2. Abra o link abaixo e confirme a autorização.",
      "", link, "", "Se aparecer outra conta, saia dela antes de continuar.",
    ].join("\n");
  }
  const n = apps.length;
  return [
    `Olá! Para conectar a loja Shopee ${conta.nome}, de ${conta.cliente.nome}, à Venforce, precisamos da sua autorização.`,
    "", `1. Abra o link abaixo e entre com o login da loja${loja ? ` (Shop ID ${loja})` : ""}.`,
    n > 1 ? `2. Autorize os ${n} acessos em sequência: ${juntar(apps.map((a) => APPS[a].rotulo))}.` : `2. Autorize o acesso ${APPS[apps[0]]?.rotulo || ""}.`,
    "3. No final, a página avisa que a integração foi concluída.",
    "", link, "", `O link vale até ${dataHora(jornada?.expiraEm)}. Se aparecer outra loja, pare e fale com a gente.`,
  ].join("\n");
}
