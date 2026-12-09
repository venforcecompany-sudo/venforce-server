// frontend-react/src/services/sseParser.js
//
// Parser incremental de Server-Sent Events, sem dependência e sem DOM.
// Fica separado do chatIaApi.js para ser testável sozinho: o transporte
// (fetch + ReadableStream) só entrega pedaços de texto; a montagem dos
// frames (`event: ...` / `data: ...` / linha em branco) acontece aqui.
//
// Contrato:
//   const parser = criarParserSse((evento, dados) => { ... });
//   parser.alimentar(texto);   // quantas vezes o stream entregar
//   parser.finalizar();        // quando o stream fechar
//
// Regras:
//   - `\r\n` (e `\r` isolado) é normalizado para `\n`, inclusive quando o
//     par é partido entre dois chunks;
//   - um frame pode chegar partido entre chunks;
//   - várias linhas `data:` no mesmo frame são concatenadas com `\n`;
//   - linhas de comentário (`: ping` do heartbeat) são ignoradas;
//   - JSON inválido é ignorado sem derrubar o parser — os frames seguintes
//     continuam sendo entregues;
//   - frame sem `data:` (só comentário/`event:`) não gera callback.

function normalizarQuebras(texto) {
  // Só troca pares completos; um `\r` no fim do buffer fica pendente até o
  // próximo chunk completar o `\r\n`.
  return texto.replace(/\r\n/g, "\n").replace(/\r(?!$)/g, "\n");
}

export function criarParserSse(onEvento) {
  let buffer = "";

  function processarFrame(frame) {
    if (!frame) return;
    let evento = "message";
    const dados = [];

    for (const linha of frame.split("\n")) {
      if (!linha || linha.startsWith(":")) continue;
      const doisPontos = linha.indexOf(":");
      const campo = doisPontos === -1 ? linha : linha.slice(0, doisPontos);
      let valor = doisPontos === -1 ? "" : linha.slice(doisPontos + 1);
      if (valor.startsWith(" ")) valor = valor.slice(1);
      if (campo === "event") evento = valor;
      else if (campo === "data") dados.push(valor);
    }

    if (dados.length === 0) return;

    let payload;
    try {
      payload = JSON.parse(dados.join("\n"));
    } catch {
      return; // frame corrompido: ignora e segue
    }

    if (typeof onEvento === "function") onEvento(evento, payload);
  }

  function alimentar(chunk) {
    if (chunk === undefined || chunk === null) return;
    buffer = normalizarQuebras(buffer + String(chunk));

    let indice;
    while ((indice = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, indice);
      buffer = buffer.slice(indice + 2);
      processarFrame(frame);
    }
  }

  function finalizar() {
    if (!buffer.trim()) {
      buffer = "";
      return;
    }
    const restante = buffer.replace(/\r/g, "\n");
    buffer = "";
    processarFrame(restante);
  }

  return { alimentar, finalizar };
}
