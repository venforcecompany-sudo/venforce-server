// frontend-react/src/components/financeiro/entrega/EntregaPainel.jsx
//
// ENTREGA PARA O CLIENTE — o passo depois de Salvar, para a entrega DESTA
// conta na competência em tela:
//
//   Salvar entrega → Editar apresentação → Salvar alterações → Publicar →
//   Copiar/Abrir link
//
// Identidade (cliente, marketplace, conta, competência) é só LEITURA: vem do
// Shell e a entrega pertence a esse contexto. Não há "Gerar link" paralelo ao
// "Salvar" (os dois caminhos concorrentes do legado): publicar é sempre sobre
// a entrega salva, por `id`.
//
// Entrega que já teve link é histórica (ENTREGA_PUBLICADA_IMUTAVEL no
// backend): a apresentação fica em leitura. Publicar com edição não salva é
// bloqueado — o link nasceria sem o que está na tela.

import { useEffect } from "react";
import { formatarDataHora } from "../../../utils/dates.js";
import { useEntregaApresentacao } from "../../../hooks/useEntregaApresentacao.js";
import { EntregaAcoes } from "../EntregaAcoes.jsx";
import { MK_LABEL } from "../../../utils/financeiro/marketplace.js";
import { EntregaEditor } from "./EntregaEditor.jsx";
import { VFButton } from "../../ui/index.js";
import { TabelaComparativo } from "../comparativo/TabelaComparativo.jsx";
import { AnaliseComparativo } from "../comparativo/AnaliseComparativo.jsx";
import { dadosDoRetrato, rotuloPeriodo } from "../../../utils/financeiro/comparativoMeses.js";

function BlocoComparativo({ comparativo, somenteLeitura, onChange, onRemover }) {
  const dados = dadosDoRetrato(comparativo);
  const periodoTexto = rotuloPeriodo(comparativo.de, comparativo.ate);
  const notas = Array.isArray(comparativo.notas) ? comparativo.notas : [];
  return (
    <section className="vf-section vf-section--inset vf-stack vf-fin-comp-meses__na-entrega" aria-label="Comparativo de meses">
      <div className="vf-cluster vf-cluster--between">
        <h3 className="vf-fin-novo__passo-titulo">Comparativo de meses</h3>
        {periodoTexto ? <span className="vf-field__hint">{periodoTexto}</span> : null}
      </div>
      <TabelaComparativo
        indicadores={dados.indicadores}
        meses={dados.meses}
        periodoCompleto={dados.periodoCompleto}
        legenda="Comparativo de meses para o cliente"
      />
      <AnaliseComparativo
        analise={comparativo.textos}
        somenteLeitura={somenteLeitura}
        onChange={(novosTextos) => onChange({ ...comparativo, textos: novosTextos })}
      />
      <div className="vf-stack vf-stack--sm">
        <h4 className="vf-fin-comp-meses__subtitulo">O cliente verá estas observações</h4>
        {notas.length ? (
          <ul className="vf-fin-leitura">
            {notas.map((nota, i) => (
              <li key={i} className="vf-fin-leitura__item is-neutral">
                {nota}
              </li>
            ))}
          </ul>
        ) : (
          <p className="vf-field__hint">Nenhuma observação para o cliente.</p>
        )}
      </div>
      {!somenteLeitura ? (
        <div className="vf-cluster">
          <VFButton type="button" variant="ghost" size="sm" onClick={onRemover}>
            Remover seção
          </VFButton>
        </div>
      ) : null}
    </section>
  );
}

export function EntregaPainel({
  entrega,
  entregas,
  clienteNome,
  marketplace,
  contaNome,
  clienteContaId,
  periodo,
  periodoLabel,
  onAlterado,
  rascunho = null,
  onRascunhoAplicado = null,
}) {
  const historica = !!entrega?.token_publico;
  const apresentacao = useEntregaApresentacao({
    entregaId: entrega?.id ?? null,
    imutavel: historica,
    identidade: { cliente: clienteNome || null, periodo: periodo || null },
    rascunho,
    onRascunhoAplicado,
  });

  const alterado = !!entrega && apresentacao.alterado;
  useEffect(() => {
    onAlterado?.(alterado);
  }, [onAlterado, alterado]);

  if (!entrega) {
    if (entregas?.carregando && !entregas?.entregas) {
      return <p className="vf-field__hint">Carregando a entrega desta competência…</p>;
    }
    if (entregas?.erro) {
      return <p className="vf-field__hint">Entrega indisponível: {entregas.erro.mensagem}</p>;
    }
    return null;
  }

  const status = entrega.publicado ? "Publicado" : historica ? "Despublicado" : "Rascunho";

  return (
    <section className="vf-section vf-section--inset vf-stack" aria-label="Entrega para o cliente">
      <div className="vf-cluster vf-cluster--between">
        <h3 className="vf-fin-novo__passo-titulo">Entrega para o cliente</h3>
        <span className={`vf-tag is-${entrega.publicado ? "success" : "neutral"}`}>{status}</span>
      </div>
      <dl className="vf-fin-contexto vf-fin-contexto--compacto" data-testid="identidade-entrega">
        <div className="vf-fin-contexto__item"><dt>Cliente</dt><dd>{clienteNome || "—"}</dd></div>
        <div className="vf-fin-contexto__item"><dt>Marketplace</dt><dd>{MK_LABEL[marketplace] || marketplace || "—"}</dd></div>
        <div className="vf-fin-contexto__item"><dt>Conta</dt><dd>{contaNome || (clienteContaId ? `Operação #${clienteContaId}` : "—")}</dd></div>
        <div className="vf-fin-contexto__item"><dt>Competência</dt><dd>{periodoLabel}</dd></div>
      </dl>
      <p className="vf-field__hint">
        Salva em {formatarDataHora(entrega.created_at)}
        {entrega.publicado ? ` · publicada em ${formatarDataHora(entrega.published_at)}` : ""}
      </p>

      {apresentacao.rascunhoAplicado && (
        <p className="vf-status is-success" role="status">
          Rascunho da análise acrescentado. Revise e salve.
        </p>
      )}

      {apresentacao.conflitoComparativo && !historica && (
        <div className="vf-fin-comp-meses__conflito" role="group" aria-label="Confirmar troca do comparativo">
          <p>Esta entrega já tem um comparativo de meses. Deseja trocar pelo novo?</p>
          <div className="vf-cluster">
            <VFButton type="button" size="sm" onClick={apresentacao.trocarComparativo}>
              Trocar pelo novo
            </VFButton>
            <VFButton type="button" variant="ghost" size="sm" onClick={apresentacao.manterComparativo}>
              Manter o atual
            </VFButton>
          </div>
        </div>
      )}

      <details className="vf-fin-disclosure" open={!historica || undefined}>
        <summary>Apresentação para o cliente</summary>
        {apresentacao.carregando ? (
          <p className="vf-field__hint">Carregando a apresentação…</p>
        ) : (
          <div className="vf-stack vf-stack--sm">
            {historica && (
              <p className="vf-field__hint">
                Esta entrega já teve link público: o conteúdo é histórico e não pode ser alterado. Para mudar a apresentação,
                salve um novo fechamento desta competência.
              </p>
            )}
            <EntregaEditor conteudo={apresentacao.conteudo} onChange={apresentacao.setConteudo} somenteLeitura={historica} />
            {apresentacao.conteudo.comparativo ? (
              <BlocoComparativo
                comparativo={apresentacao.conteudo.comparativo}
                somenteLeitura={historica}
                onChange={(novoComparativo) =>
                  apresentacao.setConteudo({ ...apresentacao.conteudo, comparativo: novoComparativo })
                }
                onRemover={() => apresentacao.setConteudo({ ...apresentacao.conteudo, comparativo: null })}
              />
            ) : null}
            {!historica && (
              <div className="vf-cluster">
                <button
                  type="button"
                  className="vf-btn vf-btn--primary vf-btn--sm"
                  disabled={!apresentacao.alterado || apresentacao.salvando}
                  aria-busy={apresentacao.salvando ? "true" : undefined}
                  onClick={apresentacao.salvar}
                >
                  {apresentacao.salvando ? "Salvando…" : apresentacao.alterado ? "Salvar alterações" : "Rascunho salvo"}
                </button>
                {apresentacao.alterado && (
                  <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm" disabled={apresentacao.salvando} onClick={apresentacao.descartar}>
                    Descartar alterações
                  </button>
                )}
                {apresentacao.salvoAgora && !apresentacao.alterado && <span className="vf-status is-success" role="status">Apresentação salva.</span>}
              </div>
            )}
            {apresentacao.erro && <span className="vf-status is-danger" role="alert">{apresentacao.erro.mensagem}</span>}
          </div>
        )}
      </details>

      <div className="vf-stack vf-stack--sm">
        <EntregaAcoes
          entrega={entrega}
          ocupada={entregas.acaoEmCurso === entrega.id}
          bloqueada={alterado || (entregas.acaoEmCurso != null && entregas.acaoEmCurso !== entrega.id)}
          erro={entregas.erroDeAcao?.id === entrega.id ? entregas.erroDeAcao.mensagem : null}
          onPublicar={entregas.publicar}
          onDespublicar={entregas.despublicar}
        />
        <p className="vf-field__hint">
          {alterado
            ? "Salve as alterações da apresentação antes de publicar."
            : "Publicar gera um link público sem senha e sem validade. Despublicar revoga o link atual — e o conteúdo continua histórico."}
        </p>
      </div>
    </section>
  );
}
