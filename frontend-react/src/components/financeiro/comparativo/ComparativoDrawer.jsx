// frontend-react/src/components/financeiro/comparativo/ComparativoDrawer.jsx
//
// Drawer "Comparar meses": período 3/6/12, foco opcional, tabela mês a mês,
// avisos, produtos, copiar para análise, gerar análise editável e "Usar na
// entrega" (nunca salva nem publica por aqui).

import { useEffect, useState } from "react";
import { VFBanner, VFButton, VFDrawer, VFError, VFField, VFLoading, VFTextarea } from "../../ui/index.js";
import { AUSENTE } from "../../../utils/numbers.js";
import { rotularCompetencia } from "../../../utils/dates.js";
import { MK_LABEL } from "../../../utils/financeiro/marketplace.js";
import {
  MESES_VALIDOS,
  mapearAnaliseParaEntrega,
  montarComparativoEntrega,
  textoDaAnalise,
  textoParaAnalise,
} from "../../../utils/financeiro/comparativoMeses.js";
import { TabelaComparativo } from "./TabelaComparativo.jsx";
import { AnaliseComparativo } from "./AnaliseComparativo.jsx";
import { ProdutosComparativo } from "./ProdutosComparativo.jsx";

const MENSAGEM_FALHA_COPIA = "Não foi possível copiar automaticamente. Selecione o texto abaixo e copie.";

async function copiarTexto(texto) {
  if (typeof navigator === "undefined" || !navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
    throw new Error("clipboard indisponível");
  }
  await navigator.clipboard.writeText(texto);
}

function mensagemTrechos(n) {
  return n === 1
    ? "1 trecho foi retirado por citar número que não está nos dados."
    : `${n} trechos foram retirados por citarem números que não estão nos dados.`;
}

export function ComparativoDrawer({
  onFechar,
  comparativo,
  contaNome = null,
  clienteContaId = null,
  marketplace = null,
  periodo = null,
  entrega = null,
  contextoValidado = false,
  onUsarNaEntrega = null,
}) {
  const {
    meses,
    setMeses,
    foco,
    setFoco,
    chave,
    dados,
    carregando,
    erro,
    recarregar,
    mesesFechados,
    analiseEditada,
    setAnaliseEditada,
    analiseAlterada,
    temAnalise,
    gerando,
    erroAnalise,
    trechosRetirados,
    analiseDesatualizada,
    gerarAnalise,
  } = comparativo;

  const [confirmandoGerar, setConfirmandoGerar] = useState(false);
  const [copia, setCopia] = useState({ ok: null, falha: null });
  const [usarAberto, setUsarAberto] = useState(false);
  const [incluirTextos, setIncluirTextos] = useState(false);
  const [incluirComparativo, setIncluirComparativo] = useState(false);

  useEffect(() => {
    setConfirmandoGerar(false);
    setCopia({ ok: null, falha: null });
    setUsarAberto(false);
    setIncluirTextos(false);
    setIncluirComparativo(false);
  }, [chave]);

  const ctx = dados?.contexto || {};
  const conta = contaNome || ctx.contaNome || (clienteContaId ?? ctx.clienteContaId ? `Operação #${clienteContaId ?? ctx.clienteContaId}` : null);
  const canalBruto = marketplace || ctx.marketplace || null;
  const canal = canalBruto ? MK_LABEL[String(canalBruto).toLowerCase()] || canalBruto : null;
  const competencia = rotularCompetencia(periodo || ctx.periodo);
  const subtitulo = [conta, canal, competencia !== AUSENTE ? competencia : null].filter(Boolean).join(" · ");

  const podeSecao = !!dados?.retrato && mesesFechados >= 2;
  const motivosUsar = [];
  if (!entrega) motivosUsar.push("Salve o fechamento desta competência para usar na entrega.");
  else if (entrega.token_publico) motivosUsar.push("A entrega já teve link público, o conteúdo é histórico.");
  if (!contextoValidado) motivosUsar.push("Aguarde o carregamento da conta e da competência.");
  if (dados && !temAnalise && !podeSecao) motivosUsar.push("Gere uma análise para usar na entrega.");
  const podeUsar = !!dados && motivosUsar.length === 0;
  const podeGerar = !!dados && mesesFechados >= 2 && !gerando;

  function pedirGerar() {
    if (!podeGerar) return;
    if (analiseAlterada) {
      setConfirmandoGerar(true);
      return;
    }
    gerarAnalise();
  }

  function confirmarSubstituir() {
    setConfirmandoGerar(false);
    gerarAnalise();
  }

  async function copiarParaAnalise() {
    const texto = textoParaAnalise(dados?.texto || "", foco);
    try {
      await copiarTexto(texto);
      setCopia({ ok: "texto", falha: null });
    } catch {
      setCopia({ ok: null, falha: { alvo: "texto", texto, mensagem: MENSAGEM_FALHA_COPIA } });
    }
  }

  async function copiarAnalise() {
    const texto = textoDaAnalise(analiseEditada);
    try {
      await copiarTexto(texto);
      setCopia({ ok: "analise", falha: null });
    } catch {
      setCopia({ ok: null, falha: { alvo: "analise", texto, mensagem: MENSAGEM_FALHA_COPIA } });
    }
  }

  function abrirUsarNaEntrega() {
    if (!podeUsar) return;
    setIncluirTextos(temAnalise);
    setIncluirComparativo(podeSecao);
    setUsarAberto(true);
  }

  function confirmarUsar() {
    const conteudo = incluirTextos && temAnalise ? mapearAnaliseParaEntrega(analiseEditada) : null;
    const comparativoNovo =
      incluirComparativo && podeSecao
        ? montarComparativoEntrega({ retrato: dados.retrato, textos: analiseEditada, agora: new Date() })
        : null;
    if (!conteudo && !comparativoNovo) return;
    onUsarNaEntrega?.({ conteudo, comparativo: comparativoNovo });
  }

  const nenhumaOpcao =
    (!incluirTextos || !temAnalise) && (!incluirComparativo || !podeSecao);

  return (
    <VFDrawer title="Comparar meses" subtitle={subtitulo} size="lg" onClose={onFechar}>
      <div className="vf-stack vf-fin-comp-meses">
        <div className="vf-fin-comp-meses__controles">
          <div className="vf-fin-comp-meses__periodo">
            <span className="vf-fin-comp-meses__rotulo" id="vf-fin-comp-periodo-rotulo">
              Período
            </span>
            <div className="vf-segmented" role="group" aria-labelledby="vf-fin-comp-periodo-rotulo">
              {MESES_VALIDOS.map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`vf-segmented__item${meses === n ? " is-active" : ""}`}
                  aria-pressed={meses === n}
                  onClick={() => setMeses(n)}
                >
                  {n} meses
                </button>
              ))}
            </div>
          </div>
          <VFField label="Foco da análise (opcional)" hint={`${foco.length}/500`}>
            <VFTextarea
              rows={2}
              maxLength={500}
              value={foco}
              placeholder="Ex.: por que o lucro caiu em julho?"
              onChange={(e) => setFoco(e.target.value)}
            />
          </VFField>
        </div>

        {carregando ? <VFLoading label="Carregando comparativo…" /> : null}

        {!carregando && erro ? (
          <VFError
            title="Não foi possível carregar o comparativo"
            onRetry={recarregar}
            retryLabel="Tentar de novo"
          >
            {erro.mensagem}
          </VFError>
        ) : null}

        {!carregando && !erro && dados ? (
          <>
            {mesesFechados === 0 ? (
              <VFBanner tone="info" title="Nenhum mês fechado neste período">
                O comparativo usa os fechamentos salvos de cada mês desta conta. Nenhum mês do período tem
                fechamento salvo.
              </VFBanner>
            ) : null}

            <TabelaComparativo
              indicadores={dados.indicadores || []}
              meses={dados.meses || []}
              periodoCompleto={dados.periodoCompleto || null}
            />

            {Array.isArray(dados.avisos) && dados.avisos.length > 0 ? (
              <VFBanner tone="warning" title="Avisos">
                <ul className="vf-fin-comp-meses__avisos-lista">
                  {dados.avisos.map((a, i) => (
                    <li key={`${a.codigo || "aviso"}-${i}`}>{a.mensagem}</li>
                  ))}
                </ul>
              </VFBanner>
            ) : null}

            <ProdutosComparativo produtos={dados.produtos} />

            <div className="vf-fin-comp-meses__acoes">
              <VFButton type="button" onClick={copiarParaAnalise}>
                Copiar para análise
              </VFButton>
              {!confirmandoGerar ? (
                <VFButton
                  type="button"
                  variant="primary"
                  disabled={!podeGerar}
                  aria-busy={gerando ? "true" : undefined}
                  aria-describedby={mesesFechados < 2 ? "vf-fin-comp-motivo-analise" : undefined}
                  onClick={pedirGerar}
                >
                  {temAnalise ? "Gerar de novo" : "Gerar análise"}
                </VFButton>
              ) : null}
            </div>

            {mesesFechados < 2 ? (
              <p className="vf-field__hint" id="vf-fin-comp-motivo-analise">
                É preciso ter pelo menos 2 meses fechados para gerar a análise.
              </p>
            ) : null}

            {gerando ? (
              <p className="vf-field__hint" role="status">
                Gerando… pode levar até um minuto
              </p>
            ) : null}

            {erroAnalise ? (
              <p className="vf-fin-comp-meses__erro" role="alert">
                {erroAnalise.mensagem}
              </p>
            ) : null}

            {copia.ok ? (
              <p className="vf-field__hint" role="status">
                {copia.ok === "texto" ? "Texto copiado." : "Análise copiada."}
              </p>
            ) : null}

            {copia.falha ? (
              <div className="vf-fin-comp-meses__falha-copia">
                <p className="vf-fin-comp-meses__erro" role="alert">
                  {copia.falha.mensagem}
                </p>
                <label className="vf-field__label" htmlFor={`vf-fin-comp-copia-${copia.falha.alvo}`}>
                  {copia.falha.alvo === "texto" ? "Texto para copiar à mão" : "Análise para copiar à mão"}
                </label>
                <textarea
                  id={`vf-fin-comp-copia-${copia.falha.alvo}`}
                  className="vf-textarea vf-fin-comp-meses__copia-manual"
                  readOnly
                  rows={6}
                  value={copia.falha.texto}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </div>
            ) : null}

            {confirmandoGerar ? (
              <div className="vf-fin-comp-meses__confirmacao" role="group" aria-label="Confirmar nova análise">
                <p>A análise foi editada. Gerar de novo substitui as edições.</p>
                <div className="vf-cluster">
                  <VFButton type="button" size="sm" disabled={gerando} onClick={confirmarSubstituir}>
                    Gerar de novo
                  </VFButton>
                  <VFButton type="button" variant="ghost" size="sm" onClick={() => setConfirmandoGerar(false)}>
                    Cancelar
                  </VFButton>
                </div>
              </div>
            ) : null}

            {analiseEditada ? (
              <section className="vf-fin-comp-meses__bloco" aria-label="Análise da IA">
                <h3 className="vf-fin-comp-meses__titulo">Análise</h3>
                {analiseDesatualizada ? (
                  <p className="vf-fin-comp-meses__aviso-desatualizada" role="status">
                    O fechamento mudou depois desta análise. Confira os números ou gere de novo.
                  </p>
                ) : null}
                {trechosRetirados > 0 ? (
                  <p className="vf-fin-comp-meses__aviso-trechos" role="status">
                    {mensagemTrechos(trechosRetirados)}
                  </p>
                ) : null}
                <AnaliseComparativo analise={analiseEditada} onChange={setAnaliseEditada} />
                <div className="vf-cluster">
                  <VFButton
                    type="button"
                    onClick={copiarAnalise}
                    disabled={!textoDaAnalise(analiseEditada).trim()}
                  >
                    Copiar análise
                  </VFButton>
                </div>
              </section>
            ) : null}

            <section className="vf-fin-comp-meses__bloco" aria-label="Usar na entrega">
              <div className="vf-cluster">
                <VFButton
                  type="button"
                  disabled={!podeUsar || gerando}
                  aria-expanded={usarAberto ? "true" : undefined}
                  onClick={abrirUsarNaEntrega}
                >
                  Usar na entrega
                </VFButton>
              </div>
              {motivosUsar.length > 0 ? (
                <ul className="vf-fin-comp-meses__motivos">
                  {motivosUsar.map((m) => (
                    <li key={m} className="vf-field__hint">
                      {m}
                    </li>
                  ))}
                </ul>
              ) : null}
              {usarAberto && podeUsar ? (
                <div className="vf-fin-comp-meses__usar" role="group" aria-label="O que levar para a entrega">
                  <label className="vf-fin-comp-meses__opcao">
                    <input
                      type="checkbox"
                      checked={incluirTextos && temAnalise}
                      disabled={!temAnalise}
                      onChange={(e) => setIncluirTextos(e.target.checked)}
                    />
                    <span>Acrescentar a destaques, pontos de atenção e prioridades</span>
                  </label>
                  {!temAnalise ? (
                    <p className="vf-field__hint">Gere uma análise para incluir destaques e prioridades.</p>
                  ) : null}
                  <label className="vf-fin-comp-meses__opcao">
                    <input
                      type="checkbox"
                      checked={incluirComparativo && podeSecao}
                      disabled={!podeSecao}
                      onChange={(e) => setIncluirComparativo(e.target.checked)}
                    />
                    <span>Incluir a seção Comparativo de meses no relatório do cliente</span>
                  </label>
                  {!podeSecao ? (
                    <p className="vf-field__hint">
                      É preciso ter pelo menos 2 meses fechados para incluir a seção Comparativo de meses.
                    </p>
                  ) : null}
                  <div className="vf-cluster">
                    <VFButton
                      type="button"
                      variant="primary"
                      disabled={nenhumaOpcao}
                      onClick={confirmarUsar}
                    >
                      Levar para a entrega
                    </VFButton>
                    <VFButton type="button" variant="ghost" onClick={() => setUsarAberto(false)}>
                      Cancelar
                    </VFButton>
                  </div>
                  <p className="vf-field__hint">
                    Nada é salvo nem publicado agora. Você revisa e salva na entrega.
                  </p>
                </div>
              ) : null}
            </section>
          </>
        ) : null}
      </div>
    </VFDrawer>
  );
}
