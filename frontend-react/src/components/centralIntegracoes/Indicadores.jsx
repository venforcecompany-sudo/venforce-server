// Indicadores clicáveis. Unidade única: contas. As cinco situações são
// excludentes e somam o total.
import { VFSkeleton } from "../ui/index.js";
import { cx } from "../../utils/cx.js";
import { SITUACOES } from "../../utils/integracoes/modelo.js";

export function Indicadores({ contagem, valor, onMudar, carregando, indisponivel }) {
  const celulas = [["", "Total de contas", contagem.total, null], ...Object.entries(SITUACOES).map(([id, s]) => [id, s.plural, contagem[id], s.tom])];
  return (
    <div className="ci-indicadores" role="group" aria-label="Contas por situação">
      {celulas.map(([id, rotulo, n, tom]) => {
        const ativo = valor === id;
        return (
          <button key={id || "total"} type="button" className={cx("ci-indicador", ativo && "is-active", (!n || indisponivel) && "is-zero")} aria-pressed={ativo} onClick={() => onMudar(ativo ? "" : id)}>
            <span className={cx("vf-status ci-indicador__rotulo", tom ? `is-${tom}` : "ci-indicador__rotulo--total")}>{rotulo}</span>
            {carregando ? <VFSkeleton variant="title" className="ci-indicador__espera" /> : <span className="ci-indicador__valor">{indisponivel ? "—" : n}</span>}
          </button>
        );
      })}
    </div>
  );
}
