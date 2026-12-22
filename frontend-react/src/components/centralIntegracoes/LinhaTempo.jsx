import { VFEmpty, VFError, VFSkeleton } from "../ui/index.js";
import { useHistorico } from "../../hooks/useCentralIntegracoes.js";
import { cx } from "../../utils/cx.js";
import { TIPOS_EVENTO } from "../../utils/integracoes/modelo.js";
import { hora, rotuloDia } from "../../utils/integracoes/formato.js";

// `eventos` do mais novo para o mais antigo; `extra(e)` acrescenta a conta no histórico geral.
export function LinhaTempo({ eventos, agora, extra }) {
  const dias = [];
  for (const e of eventos) {
    const d = rotuloDia(e.em, agora);
    if (dias[dias.length - 1]?.d !== d) dias.push({ d, itens: [] });
    dias[dias.length - 1].itens.push(e);
  }
  return dias.map(({ d, itens }) => (
    <section key={d} className="ci-tempo" aria-label={d}>
      <h4 className="ci-tempo__dia">{d}</h4>
      <ol>
        {itens.map((e, i) => {
          const t = TIPOS_EVENTO[e.tipo] || TIPOS_EVENTO.administrativa;
          return (
            <li key={`${e.em}${i}`} className="ci-tempo__item">
              <time dateTime={e.em}>{hora(e.em)}</time>
              <span className={cx("vf-status ci-tempo__marca", t.tom !== "neutral" && `is-${t.tom}`)} aria-hidden="true" />
              <div className="ci-min0">
                <span className="ci-linha1">{t.rotulo}</span>
                <span className="ci-linha2">{e.texto}</span>
                {extra?.(e)}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  ));
}

export function HistoricoConta({ contaId, agora }) {
  const { estado, eventos, falha, tentar } = useHistorico(contaId);
  if (estado === "carregando") return <div role="status" aria-label="Carregando histórico"><VFSkeleton count={5} /></div>;
  if (estado === "erro") return <VFError title="Não foi possível carregar o histórico" onRetry={tentar}>{falha.message}</VFError>;
  if (!eventos.length) return <VFEmpty compact title="Nenhum evento registrado" />;
  return (
    <>
      <LinhaTempo eventos={eventos} agora={agora} />
      <p className="ci-nota">Só o que o Portal registrou. Das renovações automáticas fica gravada apenas a última de cada acesso.</p>
    </>
  );
}
