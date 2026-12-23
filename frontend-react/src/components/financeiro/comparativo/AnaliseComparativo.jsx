// frontend-react/src/components/financeiro/comparativo/AnaliseComparativo.jsx
//
// Editor da análise (rascunho da equipe): resumo, itens de melhorou/piorou/
// causas e ações com título, descrição e prioridade. Reutilizado no drawer
// "Comparar meses" e na seção "Comparativo de meses" da entrega.

import { useId } from "react";
import { VFButton, VFField, VFInput, VFSelect, VFTextarea } from "../../ui/index.js";
import { normalizarAnalise } from "../../../utils/financeiro/comparativoMeses.js";

const OPCOES_PRIORIDADE = [
  { value: "alta", label: "Alta" },
  { value: "media", label: "Média" },
  { value: "baixa", label: "Baixa" },
];

// Mesmos limites que o servidor aplica ao sanitizar o retrato (CONTRATOS §6.2).
export const LIMITES_ANALISE = {
  resumo: 1200,
  item: 300,
  titulo: 120,
  desc: 400,
  itensPorLista: 12,
};

// O servidor remove quebras de linha dos textos da análise; a tela já mostra
// a quebra digitada como espaço para o texto não sumir ao salvar.
const semQuebra = (valor) => String(valor ?? "").replace(/\r\n|\r|\n/g, " ");

function ListaEditavel({ titulo, itens, onChange, somenteLeitura }) {
  const linhas = Array.isArray(itens) && itens.length ? itens : [""];
  const atualizar = (i, v) => {
    const base = Array.isArray(itens) && itens.length ? itens : [""];
    onChange(base.map((x, j) => (j === i ? semQuebra(v) : x)));
  };
  const remover = (i) => onChange(linhas.filter((_, j) => j !== i));
  const adicionar = () => onChange([...linhas, ""]);
  const noLimite = linhas.length >= LIMITES_ANALISE.itensPorLista;

  if (somenteLeitura) {
    const validos = (Array.isArray(itens) ? itens : []).filter((s) => String(s).trim() !== "");
    return (
      <div className="vf-fin-comp-meses__campo">
        <h4 className="vf-fin-comp-meses__subtitulo">{titulo}</h4>
        {validos.length ? (
          <ul className="vf-fin-comp-meses__leitura-lista">
            {validos.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        ) : (
          <p className="vf-field__hint">Nenhum item.</p>
        )}
      </div>
    );
  }

  return (
    <fieldset className="vf-fin-comp-meses__campo">
      <legend className="vf-fin-comp-meses__subtitulo">{titulo}</legend>
      <div className="vf-stack vf-stack--sm">
        {linhas.map((valor, i) => (
          <div className="vf-fin-comp-meses__linha" key={i}>
            <VFTextarea
              rows={2}
              aria-label={`${titulo} ${i + 1}`}
              maxLength={LIMITES_ANALISE.item}
              value={valor}
              onChange={(e) => atualizar(i, e.target.value)}
            />
            <VFButton
              variant="ghost"
              size="sm"
              aria-label={`Remover ${titulo.toLowerCase()} ${i + 1}`}
              onClick={() => remover(i)}
            >
              Remover
            </VFButton>
          </div>
        ))}
        <div className="vf-cluster">
          <VFButton variant="ghost" size="sm" disabled={noLimite} onClick={adicionar}>
            + Adicionar item
          </VFButton>
          {noLimite ? <span className="vf-field__hint">Máximo de {LIMITES_ANALISE.itensPorLista} itens.</span> : null}
        </div>
      </div>
    </fieldset>
  );
}

function AcoesEditaveis({ acoes, onChange, somenteLeitura }) {
  if (somenteLeitura) {
    const lista = Array.isArray(acoes) ? acoes : [];
    return (
      <div className="vf-fin-comp-meses__campo">
        <h4 className="vf-fin-comp-meses__subtitulo">Próximas ações</h4>
        {lista.length ? (
          <ul className="vf-fin-comp-meses__leitura-lista">
            {lista.map((a, i) => (
              <li key={i}>
                {a.titulo || "—"}
                {a.desc ? ` — ${a.desc}` : ""} ·{" "}
                {a.prioridade === "alta" ? "Alta" : a.prioridade === "baixa" ? "Baixa" : "Média"}
              </li>
            ))}
          </ul>
        ) : (
          <p className="vf-field__hint">Nenhuma ação.</p>
        )}
      </div>
    );
  }

  const lista = Array.isArray(acoes) ? acoes : [];
  const atualizar = (i, campo, valor) =>
    onChange(lista.map((a, j) => (j === i ? { ...a, [campo]: semQuebra(valor) } : a)));
  const remover = (i) => onChange(lista.filter((_, j) => j !== i));
  const adicionar = () => onChange([...lista, { titulo: "", desc: "", prioridade: "media" }]);
  const noLimite = lista.length >= LIMITES_ANALISE.itensPorLista;

  return (
    <fieldset className="vf-fin-comp-meses__campo">
      <legend className="vf-fin-comp-meses__subtitulo">Próximas ações</legend>
      <div className="vf-stack vf-stack--sm">
        {lista.map((acao, i) => (
          <div className="vf-fin-comp-meses__acao" key={i}>
            <div className="vf-fin-comp-meses__acao-topo">
              <VFInput
                size="sm"
                aria-label={`Ação ${i + 1}: título`}
                placeholder="Título"
                maxLength={LIMITES_ANALISE.titulo}
                value={acao.titulo}
                onChange={(e) => atualizar(i, "titulo", e.target.value)}
              />
              <VFSelect
                size="sm"
                aria-label={`Ação ${i + 1}: prioridade`}
                value={acao.prioridade}
                options={OPCOES_PRIORIDADE}
                onChange={(e) => atualizar(i, "prioridade", e.target.value)}
              />
              <VFButton
                variant="ghost"
                size="sm"
                aria-label={`Remover ação ${i + 1}`}
                onClick={() => remover(i)}
              >
                Remover
              </VFButton>
            </div>
            <VFTextarea
              rows={2}
              aria-label={`Ação ${i + 1}: descrição`}
              placeholder="O que será feito"
              maxLength={LIMITES_ANALISE.desc}
              value={acao.desc}
              onChange={(e) => atualizar(i, "desc", e.target.value)}
            />
          </div>
        ))}
        <div className="vf-cluster">
          <VFButton variant="ghost" size="sm" disabled={noLimite} onClick={adicionar}>
            + Adicionar ação
          </VFButton>
          {noLimite ? <span className="vf-field__hint">Máximo de {LIMITES_ANALISE.itensPorLista} ações.</span> : null}
        </div>
      </div>
    </fieldset>
  );
}

export function AnaliseComparativo({ analise, onChange, somenteLeitura = false }) {
  const a = normalizarAnalise(analise);
  const idAuto = useId();
  const atualizar = (campo, valor) => onChange?.({ ...a, [campo]: valor });

  return (
    <div className="vf-stack vf-fin-comp-meses__analise-editor">
      {somenteLeitura ? (
        <div className="vf-fin-comp-meses__campo">
          <h4 className="vf-fin-comp-meses__subtitulo">Resumo</h4>
          {a.resumo.trim() ? (
            <p className="vf-fin-comp-meses__leitura">{a.resumo}</p>
          ) : (
            <p className="vf-field__hint">Sem resumo.</p>
          )}
        </div>
      ) : (
        <VFField label="Resumo" id={`${idAuto}-resumo`}>
          <VFTextarea
            rows={3}
            maxLength={LIMITES_ANALISE.resumo}
            value={a.resumo}
            onChange={(e) => atualizar("resumo", semQuebra(e.target.value))}
          />
        </VFField>
      )}
      <ListaEditavel
        titulo="O que melhorou"
        itens={a.melhorou}
        onChange={(melhorou) => atualizar("melhorou", melhorou)}
        somenteLeitura={somenteLeitura}
      />
      <ListaEditavel
        titulo="O que piorou"
        itens={a.piorou}
        onChange={(piorou) => atualizar("piorou", piorou)}
        somenteLeitura={somenteLeitura}
      />
      <ListaEditavel
        titulo="Causas prováveis"
        itens={a.causas}
        onChange={(causas) => atualizar("causas", causas)}
        somenteLeitura={somenteLeitura}
      />
      <AcoesEditaveis
        acoes={a.acoes}
        onChange={(acoes) => atualizar("acoes", acoes)}
        somenteLeitura={somenteLeitura}
      />
      <p className="vf-fin-comp-meses__nota">Rascunho para a equipe. Confira antes de usar.</p>
    </div>
  );
}
