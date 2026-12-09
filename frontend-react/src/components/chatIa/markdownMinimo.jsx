// frontend-react/src/components/chatIa/markdownMinimo.jsx
//
// Renderer de Markdown mínimo, próprio e SEGURO: produz elementos React,
// nunca HTML. `dangerouslySetInnerHTML` é proibido aqui — o texto do modelo
// pode conter `<script>` e isso aparece como TEXTO, nunca como marcação.
//
// Suporta:
//   - parágrafos (linhas consecutivas viram um parágrafo);
//   - **negrito**;
//   - listas `-`/`*` e `1.`;
//   - `código inline`;
//   - tabelas simples `| a | b |` (com linha separadora `| --- | --- |`).
//
// Números com separador de milhar/moeda usam `.num`; identificadores
// técnicos (MLB…, SKU…) usam `.vf-mono` — conforme DESIGN.md.

import { Fragment } from "react";
import { cx } from "../../utils/cx.js";

const PADRAO_INLINE =
  /(\*\*[^*]+\*\*|`[^`]+`|\bMLB\d+\b|\bSKU[\s:-]?[A-Za-z0-9][A-Za-z0-9._-]*\b|R\$\s?-?\d[\d.,]*|-?\d{1,3}(?:\.\d{3})+(?:,\d+)?)/g;

const LISTA_TRACO = /^\s*[-*]\s+(.*)$/;
const LISTA_NUMERO = /^\s*\d+\.\s+(.*)$/;
const LINHA_TABELA = /^\s*\|.*\|\s*$/;
const SEPARADOR_TABELA = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;

function ehTabelaEm(linhas, indice) {
  return (
    LINHA_TABELA.test(linhas[indice]) &&
    indice + 1 < linhas.length &&
    SEPARADOR_TABELA.test(linhas[indice + 1])
  );
}

function ehInicioDeBloco(linhas, indice) {
  const linha = linhas[indice];
  return LISTA_TRACO.test(linha) || LISTA_NUMERO.test(linha) || ehTabelaEm(linhas, indice) || !linha.trim();
}

function renderizarInline(texto, chaveBase) {
  const partes = String(texto ?? "").split(PADRAO_INLINE);
  return partes.map((parte, indice) => {
    if (!parte) return null;
    const chave = `${chaveBase}-${indice}`;

    if (parte.startsWith("**") && parte.endsWith("**") && parte.length > 4) {
      return <strong key={chave}>{parte.slice(2, -2)}</strong>;
    }
    if (parte.startsWith("`") && parte.endsWith("`") && parte.length > 2) {
      return (
        <code key={chave} className="vf-mono chat-ia__codigo-inline">
          {parte.slice(1, -1)}
        </code>
      );
    }
    if (/^MLB\d+$/.test(parte) || /^SKU[\s:-]?/i.test(parte)) {
      return (
        <span key={chave} className="vf-mono">
          {parte}
        </span>
      );
    }
    if (/^R\$/.test(parte) || /^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(parte)) {
      return (
        <span key={chave} className="num">
          {parte}
        </span>
      );
    }
    return <Fragment key={chave}>{parte}</Fragment>;
  });
}

function celulasDaLinha(linha) {
  const semBordas = linha.trim().replace(/^\|/, "").replace(/\|$/, "");
  return semBordas.split("|").map((c) => c.trim());
}

function renderizarTabela(linhas, chave) {
  const cabecalho = celulasDaLinha(linhas[0]);
  const corpo = linhas.slice(2).map((l) => celulasDaLinha(l));

  return (
    <div key={chave} className="chat-ia__tabela-wrap">
      <table className="vf-table chat-ia__tabela">
        <thead>
          <tr>
            {cabecalho.map((celula, i) => (
              <th key={i}>{renderizarInline(celula, `${chave}-th-${i}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {corpo.map((linha, li) => (
            <tr key={li}>
              {linha.map((celula, ci) => (
                <td key={ci}>{renderizarInline(celula, `${chave}-td-${li}-${ci}`)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderizarLista(itens, ordenada, chave) {
  const Tag = ordenada ? "ol" : "ul";
  return (
    <Tag key={chave} className={cx("chat-ia__lista", ordenada ? "chat-ia__lista--numerada" : null)}>
      {itens.map((item, i) => (
        <li key={i}>{renderizarInline(item, `${chave}-li-${i}`)}</li>
      ))}
    </Tag>
  );
}

/**
 * Converte o texto em uma lista de nós React. Exportado para testes; o
 * componente `MarkdownMinimo` é o uso normal.
 * @param {string} texto
 * @returns {import("react").ReactNode[]}
 */
export function renderizarMarkdown(texto) {
  const linhas = String(texto ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const blocos = [];
  let i = 0;

  while (i < linhas.length) {
    const linha = linhas[i];

    if (!linha.trim()) {
      i += 1;
      continue;
    }

    // Tabela: cabeçalho + separador + linhas
    if (ehTabelaEm(linhas, i)) {
      const inicio = i;
      const tabelaLinhas = [linha, linhas[i + 1]];
      i += 2;
      while (i < linhas.length && LINHA_TABELA.test(linhas[i])) {
        tabelaLinhas.push(linhas[i]);
        i += 1;
      }
      blocos.push(renderizarTabela(tabelaLinhas, `tabela-${inicio}`));
      continue;
    }

    // Lista com marcador
    if (LISTA_TRACO.test(linha)) {
      const inicio = i;
      const itens = [];
      while (i < linhas.length && LISTA_TRACO.test(linhas[i])) {
        itens.push(linhas[i].match(LISTA_TRACO)[1]);
        i += 1;
      }
      blocos.push(renderizarLista(itens, false, `ul-${inicio}`));
      continue;
    }

    // Lista numerada
    if (LISTA_NUMERO.test(linha)) {
      const inicio = i;
      const itens = [];
      while (i < linhas.length && LISTA_NUMERO.test(linhas[i])) {
        itens.push(linhas[i].match(LISTA_NUMERO)[1]);
        i += 1;
      }
      blocos.push(renderizarLista(itens, true, `ol-${inicio}`));
      continue;
    }

    // Parágrafo: linhas comuns consecutivas
    const inicio = i;
    const paragrafo = [];
    while (i < linhas.length && !ehInicioDeBloco(linhas, i)) {
      paragrafo.push(linhas[i].trim());
      i += 1;
    }
    if (paragrafo.length) {
      blocos.push(<p key={`p-${inicio}`}>{renderizarInline(paragrafo.join(" "), `p-${inicio}`)}</p>);
    }
  }

  return blocos;
}

/**
 * @param {{ texto?: string, className?: string }} props
 */
export function MarkdownMinimo({ texto, className }) {
  return <div className={cx("chat-ia__markdown", className)}>{renderizarMarkdown(texto)}</div>;
}
