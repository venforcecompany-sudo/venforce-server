// frontend-react/src/components/financeiro/comparativo/TabelaComparativo.jsx
//
// Tabela mês a mês do comparativo (drawer e seção da entrega). Uma linha por
// mês (crescente), uma coluna por indicador. Valor null = "—" com título
// "Indisponível"; mês sem fechamento = linha própria, nunca zeros.

import { useEffect, useId, useRef, useState } from "react";
import { AUSENTE } from "../../../utils/numbers.js";
import { rotularCompetencia } from "../../../utils/dates.js";
import { formatarValorIndicador, formatarVariacao } from "../../../utils/financeiro/comparativoMeses.js";

function Variacao({ variacao }) {
  if (!variacao) return null;
  return (
    <span className={`vf-fin-comp-meses__variacao is-${variacao.tom}`}>
      <span aria-hidden="true">{variacao.seta}</span> <span>{variacao.texto}</span>
    </span>
  );
}

export function TabelaComparativo({
  indicadores = [],
  meses = [],
  periodoCompleto = null,
  legenda = "Comparação mês a mês",
  className,
}) {
  const cols = indicadores.length;
  const mesesOrdenados = [...meses].sort((a, b) => String(a.periodo).localeCompare(String(b.periodo)));
  const rolagemRef = useRef(null);
  const idDica = useId();
  const [temSobra, setTemSobra] = useState(false);

  // Avisa que há colunas fora da área visível. Sem layout (jsdom/SSR os dois
  // valores são 0), a dica fica escondida.
  useEffect(() => {
    const el = rolagemRef.current;
    if (!el) return undefined;
    const medir = () => {
      const sw = el.scrollWidth;
      const cw = el.clientWidth;
      if (!Number.isFinite(sw) || !Number.isFinite(cw) || (sw === 0 && cw === 0)) {
        setTemSobra(false);
        return;
      }
      setTemSobra(sw > cw + 1);
    };
    medir();
    if (typeof ResizeObserver === "function") {
      const observador = new ResizeObserver(medir);
      observador.observe(el);
      return () => observador.disconnect();
    }
    if (typeof window !== "undefined") {
      window.addEventListener("resize", medir);
      return () => window.removeEventListener("resize", medir);
    }
    return undefined;
  }, [indicadores, meses, periodoCompleto]);

  return (
    <>
      <div
        ref={rolagemRef}
        className={className ? `vf-fin-comp-meses__rolagem ${className}` : "vf-fin-comp-meses__rolagem"}
        role="region"
        tabIndex={0}
        aria-label={legenda || "Comparação mês a mês"}
        aria-describedby={temSobra ? idDica : undefined}
      >
        <table className="vf-table vf-fin-comp-meses__tabela">
        <caption className="vf-visually-hidden">{legenda}</caption>
        <thead>
          <tr>
            <th scope="col" className="vf-fin-comp-meses__mes">
              Mês
            </th>
            {indicadores.map((ind) => (
              <th
                key={ind.id}
                scope="col"
                className="vf-fin-comp-meses__num"
                title={ind.disponivel === false ? ind.motivo || "Indisponível" : undefined}
              >
                {ind.rotulo}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {mesesOrdenados.map((mes) => (
            <tr key={mes.periodo} className={mes.situacao === "sem_fechamento" ? "is-sem-fechamento" : undefined}>
              <th scope="row" className="vf-fin-comp-meses__mes">
                {mes.rotulo || rotularCompetencia(mes.periodo)}
              </th>
              {mes.situacao === "sem_fechamento" ? (
                <td colSpan={cols || undefined} className="vf-fin-comp-meses__sem-fechamento">
                  Sem fechamento salvo
                </td>
              ) : (
                indicadores.map((ind) => {
                  const valor = mes.valores?.[ind.id];
                  const texto = formatarValorIndicador(ind, valor);
                  const ausente = texto === AUSENTE;
                  const variacao = formatarVariacao(ind, mes.variacoes?.[ind.id]);
                  return (
                    <td key={ind.id} className="vf-fin-comp-meses__num">
                      <span
                        className={ausente ? "vf-fin-comp-meses__valor is-ausente" : "vf-fin-comp-meses__valor"}
                        title={ausente ? "Indisponível" : undefined}
                      >
                        {texto}
                      </span>
                      <Variacao variacao={variacao} />
                    </td>
                  );
                })
              )}
            </tr>
          ))}
        </tbody>
        {periodoCompleto ? (
          <tfoot>
            <tr>
              <th scope="row" className="vf-fin-comp-meses__mes">
                No período
              </th>
              {indicadores.map((ind) => {
                const variacao = formatarVariacao(ind, periodoCompleto.variacoes?.[ind.id]);
                return (
                  <td key={ind.id} className="vf-fin-comp-meses__num">
                    {variacao ? (
                      <Variacao variacao={variacao} />
                    ) : (
                      <span className="vf-fin-comp-meses__valor is-ausente" title="Indisponível">
                        —
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        ) : null}
        </table>
      </div>
      {temSobra ? (
        <p id={idDica} className="vf-fin-comp-meses__dica-rolagem">
          Role para o lado para ver todos os indicadores.
        </p>
      ) : null}
    </>
  );
}
