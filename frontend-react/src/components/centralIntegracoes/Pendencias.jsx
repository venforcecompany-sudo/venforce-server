// Pendências priorizadas pelo impacto na operação, não por uma nota de saúde.
import { Fragment, useState } from "react";
import { VFEmpty, VFTag } from "../ui/index.js";
import { cx } from "../../utils/cx.js";
import { SEVERIDADES } from "../../utils/integracoes/modelo.js";
import { relativo } from "../../utils/integracoes/formato.js";
import { rotuloAcao, rotuloResponsavel } from "./acoes.js";
import { Icone } from "./icones.jsx";
import { LogoMarketplace } from "./partes.jsx";

export function Pendencias({ pendencias, agora, perfil, abrirTudo, onAbrir, onAcao }) {
  // O que não é fila de trabalho começa recolhido, com a contagem à vista.
  const [abertos, setAbertos] = useState(() => new Set(["interrompe", "risco", "cobertura"]));
  const alternar = (sev) => setAbertos((s) => { const n = new Set(s); if (!n.delete(sev)) n.add(sev); return n; });
  if (!pendencias.length) return <VFEmpty title="Nenhuma pendência" className="ci-vazio">As contas deste recorte não precisam de ação.</VFEmpty>;
  return (
    <div className="ci-tabela-moldura">
      <table className="vf-table ci-tabela ci-pend">
        <caption className="vf-visually-hidden">Pendências por impacto operacional</caption>
        <thead>
          <tr>
            <th scope="col" className="ci-pend__problema">Problema</th><th scope="col">Evidência</th><th scope="col">Impacto</th>
            <th scope="col" className="ci-pend__resp">Quem age</th><th scope="col" className="ci-pend__acao">Próxima ação</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(SEVERIDADES).map(([sev, d]) => {
            const grupo = pendencias.filter((p) => p.severidade === sev);
            if (!grupo.length) return null;
            const aberto = abrirTudo || abertos.has(sev);
            return (
              <Fragment key={sev}>
                <tr className="ci-grupo">
                  <th scope="rowgroup" colSpan={5}>
                    <div className="ci-grupo__conteudo">
                      <button type="button" className="ci-grupo__botao" aria-expanded={aberto} aria-label={`${d.rotulo}: ${grupo.length}`} disabled={abrirTudo} onClick={() => alternar(sev)}><Icone nome="chevron" tam={14} className={cx("ci-chevron", aberto && "is-open")} /><VFTag tone={d.tom}>{d.rotulo}</VFTag></button>
                      <span className="ci-grupo__n">{grupo.length}</span><span className="ci-linha2">{d.descricao}</span>
                    </div>
                  </th>
                </tr>
                {aberto && grupo.map((p) => {
                  const { conta } = p.item;
                  return (
                    <tr key={p.id} className="ci-linha" onClick={() => onAbrir(conta.id)}>
                      <td>
                        <div className="ci-conta">
                          <LogoMarketplace marketplace={conta.marketplace} />
                          <div className="ci-min0">
                            <button type="button" className="ci-nome ci-nome--quebra" onClick={(e) => { e.stopPropagation(); onAbrir(conta.id); }}>{p.titulo}</button>
                            <span className="ci-linha2">{conta.cliente.nome} · {conta.nome}</span>
                          </div>
                        </div>
                      </td>
                      <td data-rotulo="Evidência"><span className="ci-texto">{p.evidencia}</span></td>
                      <td data-rotulo="Impacto"><span className="ci-texto">{p.impacto}</span></td>
                      <td data-rotulo="Quem age"><span className="ci-linha1 ci-linha1--leve">{rotuloResponsavel(p, conta, perfil)}</span>{p.desde && <span className="ci-linha2">desde {relativo(p.desde, agora)}</span>}</td>
                      <td>{p.responsavel === "sistema"
                        ? <span className="ci-linha2">Nenhuma</span>
                        : <button type="button" className="ci-link" onClick={(e) => { e.stopPropagation(); onAcao(p, p.item); }}>{rotuloAcao(p, conta, perfil)}</button>}</td>
                    </tr>
                  );
                })}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
