// frontend-react/src/components/financeiro/comparativo/ProdutosComparativo.jsx
//
// "Produtos que mais puxaram o resultado": subiram/cairam, de/até, novo/saiu,
// parcial e o motivo quando indisponível.

import { formatarVariacaoMoeda } from "../../../utils/currency.js";
import { rotularCompetencia } from "../../../utils/dates.js";
import { rotuloPeriodo } from "../../../utils/financeiro/comparativoMeses.js";

function ListaProdutos({ titulo, itens, vazio }) {
  return (
    <div className="vf-fin-comp-meses__produtos-grupo">
      <h4 className="vf-fin-comp-meses__subtitulo">{titulo}</h4>
      {Array.isArray(itens) && itens.length ? (
        <ul className="vf-fin-comp-meses__produtos-lista">
          {itens.map((p, i) => (
            <li key={`${p.chave ?? p.titulo ?? i}-${i}`} className="vf-fin-comp-meses__produto">
              <span className="vf-fin-comp-meses__produto-nome">{p.titulo || p.chave || "Produto sem título"}</span>
              <span className="vf-fin-comp-meses__produto-delta">{formatarVariacaoMoeda(p.delta)}</span>
              {p.situacao === "novo" ? <span className="vf-tag is-success">novo</span> : null}
              {p.situacao === "saiu" ? <span className="vf-tag is-danger">saiu</span> : null}
              {p.parcial ? (
                <span className="vf-tag is-warning" title="Alguns lançamentos do produto estavam sem custo.">
                  parcial
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="vf-field__hint">{vazio}</p>
      )}
    </div>
  );
}

export function ProdutosComparativo({ produtos }) {
  if (!produtos || typeof produtos !== "object") return null;
  const periodoTexto = rotuloPeriodo(produtos.de, produtos.ate);
  return (
    <section className="vf-fin-comp-meses__bloco" aria-label="Produtos que mais puxaram o resultado">
      <h3 className="vf-fin-comp-meses__titulo">Produtos que mais puxaram o resultado</h3>
      {produtos.disponivel === false ? (
        <p className="vf-field__hint">{produtos.motivo || "Não há detalhe por produto suficiente para comparar."}</p>
      ) : (
        <>
          {periodoTexto ? <p className="vf-field__hint">De {periodoTexto}</p> : null}
          <div className="vf-fin-comp-meses__produtos-grade">
            <ListaProdutos titulo="Subiram" itens={produtos.subiram} vazio="Nenhum produto subiu no período." />
            <ListaProdutos titulo="Caíram" itens={produtos.cairam} vazio="Nenhum produto caiu no período." />
          </div>
          {Array.isArray(produtos.mesesFora) && produtos.mesesFora.length > 0 ? (
            <p className="vf-field__hint">
              Meses sem detalhe de produtos:{" "}
              {produtos.mesesFora
                .map((m) => rotularCompetencia(m?.periodo))
                .filter(Boolean)
                .join(", ")}
              .
            </p>
          ) : null}
          {Number(produtos.semLcCalculado) > 0 ? (
            <p className="vf-field__hint">
              {Number(produtos.semLcCalculado)}{" "}
              {Number(produtos.semLcCalculado) === 1
                ? "produto ficou de fora por falta de lucro calculado."
                : "produtos ficaram de fora por falta de lucro calculado."}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
