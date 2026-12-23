// frontend-react/src/pages/FinanceiroPage.jsx
//
// Financeiro V3 — a mesa do fechamento (MELI e Shopee), no modelo B aprovado
// em 20/10/2026, na linguagem de Anúncios ML.
//
// Paridade operacional com Portal/financeiro.html: o MESMO motor
// (POST /fechamentos/financeiro) processa; esta tela só apresenta o que o
// backend devolveu. Uma tela só, sem abas:
//
//   Cabeçalho   competência (seletor + status desta conta), e os botões
//               Histórico e Relatórios — cada um abre um drawer.
//   Mesa        resultado + cascata à esquerda, as seis etapas do fechamento
//               à direita, produtos em largura total embaixo
//               (components/financeiro/MesaFechamento.jsx).
//
// Cliente, conta e marketplace vêm do Shell (vf-context, na sidebar).
// Nenhum seletor próprio. A competência é o único controle de contexto desta
// tela, e trocá-la com trabalho em andamento pede confirmação.
//
// TikTok Shop continua no Financeiro legado (fallback em MesaFechamento).

import { useEffect, useRef, useState } from "react";
import { useOperacaoAtual } from "../hooks/useVfContext.js";
import { useFinanceiro } from "../hooks/useFinanceiro.js";
import { useComparativoMeses } from "../hooks/useComparativoMeses.js";
import { useEntregasFechamento, entregaDoPeriodo, entregaLegadaDoPeriodo } from "../hooks/useEntregasFechamento.js";
import { rotularCompetencia } from "../utils/dates.js";
import { MK_LABEL } from "../utils/financeiro/marketplace.js";
import { statusDaCompetencia } from "../utils/financeiro/statusCompetencia.js";
import { VFButton } from "../components/ui/VFButton/index.js";
import { VFDrawer } from "../components/ui/VFDrawer/index.js";
import { MesaFechamento } from "../components/financeiro/MesaFechamento.jsx";
import { RelatoriosTab } from "../components/financeiro/RelatoriosTab.jsx";
import { HistoricoTab } from "../components/financeiro/HistoricoTab.jsx";
import { BibliotecaFinanceira } from "../components/financeiro/biblioteca/BibliotecaFinanceira.jsx";
import { CompetenciaFechamento, AvisosCompetencia } from "../components/financeiro/fechamento/CompetenciaFechamento.jsx";
import { ComparativoDrawer } from "../components/financeiro/comparativo/ComparativoDrawer.jsx";

const SEM_TRABALHO = { temTrabalho: false, processadoNaoSalvo: false };

export default function FinanceiroPage() {
  const { snapshot, pronta, clienteId, clienteSlug, clienteNome, clienteContaId, marketplace } = useOperacaoAtual();
  const contaNome = snapshot?.meta?.nome ?? null;
  const contaRotuloExterno = snapshot?.meta?.externalAccountLabel ?? null;
  const { periodo, setPeriodo, dados, carregando, erro, contextoValidado: leituraValidada, recarregar: recarregarFinanceiro } = useFinanceiro({ clienteSlug, clienteContaId, pronta });
  const entregas = useEntregasFechamento({ clienteSlug, clienteContaId, habilitado: pronta });
  const [painel, setPainel] = useState(null); // historico | relatorios
  const [comparativoAberto, setComparativoAberto] = useState(false);
  const [rascunhoEntrega, setRascunhoEntrega] = useState(null);
  const rascunhoSeqRef = useRef(0);
  const suportaComparativo = ["meli", "shopee"].includes(String(marketplace || "").toLowerCase());
  const comparativo = useComparativoMeses({
    clienteSlug,
    clienteContaId,
    marketplace,
    periodo,
    aberto: comparativoAberto && suportaComparativo,
  });
  // Biblioteca: documentos salvos do cliente (todas as contas). A mesa fica
  // montada por baixo (só escondida) para não perder trabalho em andamento.
  const [vista, setVista] = useState(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("vista") === "biblioteca" ? "biblioteca" : "mesa"));
  // Pedido vindo da Biblioteca pela URL: &ferramenta=versoes | &cenario=<id>.
  const [pedidoMesa] = useState(() => {
    if (typeof window === "undefined") return null;
    const q = new URLSearchParams(window.location.search);
    const cenario = q.get("cenario");
    if (cenario && /^\d{1,12}$/.test(cenario)) return { id: `cenario:${cenario}`, tipo: "cenario", cenarioId: Number(cenario) };
    if (q.get("ferramenta") === "versoes") return { id: "versoes", tipo: "versoes" };
    return null;
  });
  // Documento EXATO aberto pela Biblioteca (&entrega=<id>): vale só se for
  // desta conta e competência — nunca muda a conta nem o mês sozinho.
  const [entregaPedida] = useState(() => {
    if (typeof window === "undefined") return null;
    const id = new URLSearchParams(window.location.search).get("entrega");
    return id && /^\d{1,12}$/.test(id) ? Number(id) : null;
  });
  const [trabalho, setTrabalho] = useState(SEM_TRABALHO);
  const [trocaPendente, setTrocaPendente] = useState(null);

  // Trocou a operação no Shell: qualquer troca de mês pendente era sobre a
  // operação anterior.
  useEffect(() => {
    setTrocaPendente(null);
    setPainel(null);
  }, [clienteSlug, clienteContaId]);

  // Troca de contexto descarta o rascunho preparado para a entrega.
  useEffect(() => {
    setRascunhoEntrega(null);
  }, [clienteSlug, clienteContaId, periodo, marketplace]);

  useEffect(() => {
    if (!suportaComparativo) setComparativoAberto(false);
  }, [suportaComparativo]);

  // Convergência #3 §14 — o backend virou fail-safe (conta não resolvida =
  // legado-NULL, nunca união silenciosa). Se o contexto já está READY mas não
  // tem conta, a tela DIZ isso — não mostra R$0/0% como se fosse dado real.
  if (!pronta) {
    if (snapshot?.state === "READY" && !clienteContaId) {
      return (
        <div className="vf-page-shell">
          <div className="vf-page-container">
            <div className="vf-banner is-warning" role="alert" style={{ marginTop: 24 }}>
              <div className="vf-banner__content">
                <p className="vf-banner__title">Operação não resolvida</p>
                <p className="vf-banner__description">
                  Este cliente não tem uma conta (operação) ativa selecionável. Escolha uma conta na
                  barra de contexto para ver o Financeiro desta operação — os números por conta não
                  aparecem enquanto nenhuma está resolvida.
                </p>
              </div>
            </div>
          </div>
        </div>
      );
    }
    // Ainda em BOOT/LOADING: o Shell (data-vf-scope="account") cuida do gating.
    return null;
  }

  const periodoLabel = rotularCompetencia(periodo);
  // Legado sem conta que o SERVIDOR associou a esta conta (identificação
  // inequívoca — utils/vinculoFechamento) dá o status da competência; o que
  // ele declarou sem vínculo fica só no aviso da mesa (Biblioteca).
  const resultadoServidor = leituraValidada ? dados?.resultado || null : null;
  const idLegadoAssociado = resultadoServidor?.origemClientLevel ? resultadoServidor.entregaId : null;
  const legadoAssociado =
    idLegadoAssociado != null && Array.isArray(entregas.entregas)
      ? entregas.entregas.find((e) => Number(e.id) === Number(idLegadoAssociado) && e.cliente_conta_id == null) || null
      : null;
  // O legado associado NÃO vira a entrega da mesa (publicar, despublicar e
  // "salvar nova versão" gravariam sobre o registro histórico): ele só dá o
  // status da competência; a mesa o mostra como leitura (origemClientLevel).
  const entregaDaConta = entregaDoPeriodo(entregas.entregas, periodo, clienteContaId, { marketplace, preferidaId: entregaPedida });
  const entregaLegada =
    legadoAssociado || resultadoServidor?.legadosSemVinculo?.length ? null : entregaLegadaDoPeriodo(entregas.entregas, periodo, marketplace);
  // Salvar, recalcular e publicar só com a leitura E a lista de entregas do
  // contexto em tela já de volta do servidor (auditoria 17/12/2026).
  const contextoValidado = leituraValidada && Array.isArray(entregas.entregas) && !entregas.carregando;
  const status = statusDaCompetencia({
    entrega: entregaDaConta || legadoAssociado,
    entregaLegada,
    processadoNaoSalvo: trabalho.processadoNaoSalvo,
  });

  const aoSalvarFechamento = () => {
    comparativo.invalidarDados?.();
    entregas.recarregar?.();
    recarregarFinanceiro?.();
  };

  const usarComparativoNaEntrega = ({ conteudo, comparativo: comparativoEntrega }) => {
    if (!entregaDaConta || entregaDaConta.token_publico || !contextoValidado) return;
    const id = ++rascunhoSeqRef.current;
    setRascunhoEntrega({
      id,
      entregaId: entregaDaConta.id,
      chave: comparativo.chave,
      conteudo: conteudo || null,
      comparativo: comparativoEntrega || null,
    });
    setComparativoAberto(false);
    setVista("mesa");
  };

  function pedirTroca(nova) {
    if (!nova || nova === periodo) return;
    if (trabalho.temTrabalho) {
      setTrocaPendente(nova);
      return;
    }
    setPeriodo(nova);
  }

  function confirmarTroca() {
    const nova = trocaPendente;
    setTrocaPendente(null);
    if (nova) setPeriodo(nova);
  }

  const canal = MK_LABEL[String(marketplace || "").toLowerCase()] || null;

  return (
    <div className="vf-page-shell">
      <div className="vf-page-container vf-page-container--wide vf-fin-pagina-b">
        <header className="vf-page-header vf-fin-cabecalho-b">
          <div className="vf-page-header__main">
            <p className="vf-page-header__eyebrow">{canal ? `${canal} · Financeiro` : "Financeiro"}</p>
            <h1 className="vf-page-header__title">Fechamento financeiro</h1>
            <p className="vf-page-header__description">
              Processe, confira, salve e publique o fechamento desta operação.{" "}
              <a href={`financeiro.html?cliente=${encodeURIComponent(clienteSlug)}`}>Financeiro (legado) →</a>
            </p>
          </div>
          <div className="vf-fin-cabecalho-b__acoes">
            <CompetenciaFechamento periodo={periodo} status={status} onPedirTroca={pedirTroca} />
            <div className="vf-cluster">
              <VFButton
                variant={vista === "biblioteca" ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={vista === "biblioteca"}
                onClick={() => setVista((v) => (v === "biblioteca" ? "mesa" : "biblioteca"))}
              >
                Biblioteca
              </VFButton>
              <VFButton variant="ghost" size="sm" onClick={() => setPainel("historico")}>
                Histórico
              </VFButton>
              <VFButton variant="ghost" size="sm" onClick={() => setPainel("relatorios")}>
                Relatórios
              </VFButton>
              {suportaComparativo ? (
                <VFButton variant="ghost" size="sm" onClick={() => setComparativoAberto(true)}>
                  Comparar meses
                </VFButton>
              ) : null}
            </div>
          </div>
        </header>

        <AvisosCompetencia
          periodo={periodo}
          status={status}
          trocaPendente={trocaPendente}
          onConfirmarTroca={confirmarTroca}
          onCancelarTroca={() => setTrocaPendente(null)}
        />

        {erro && !dados && (
          <div className="vf-banner is-danger" role="alert">
            <div className="vf-banner__content">
              <p className="vf-banner__title">Não foi possível carregar o Financeiro</p>
              <p className="vf-banner__description">{erro.mensagem}</p>
            </div>
          </div>
        )}

        {vista === "biblioteca" ? (
          <BibliotecaFinanceira clienteSlug={clienteSlug} clienteNome={clienteNome} onVoltar={() => setVista("mesa")} />
        ) : null}

        <section className={`vf-fin-mesa-secao${carregando ? " is-atualizando" : ""}`} aria-label="Fechamento" hidden={vista === "biblioteca"}>
          <MesaFechamento
            clienteSlug={clienteSlug}
            clienteNome={clienteNome}
            clienteId={clienteId}
            clienteContaId={clienteContaId}
            marketplace={marketplace}
            contaNome={contaNome}
            periodo={periodo}
            periodoLabel={periodoLabel}
            entrega={entregaDaConta}
            entregas={entregas}
            resultadoSalvo={dados?.resultado || null}
            conciliacao={dados?.conciliacao || null}
            carregandoLeitura={!dados && carregando}
            contextoValidado={contextoValidado}
            onSalvo={aoSalvarFechamento}
            onTrabalho={setTrabalho}
            onAbrirBiblioteca={() => setVista("biblioteca")}
            pedidoInicial={pedidoMesa}
            rascunhoEntrega={rascunhoEntrega}
            onRascunhoAplicado={(id) => setRascunhoEntrega((atual) => (atual && atual.id === id ? null : atual))}
          />
        </section>
      </div>

      {painel === "historico" && (
        <VFDrawer title="Histórico" subtitle="Competências desta operação, mês a mês" onClose={() => setPainel(null)}>
          <HistoricoTab
            relatorios={dados?.relatorios || null}
            entregas={entregas}
            periodo={periodo}
            clienteContaId={clienteContaId}
            marketplace={marketplace}
            onEscolherCompetencia={(p) => {
              pedirTroca(p);
              setPainel(null);
            }}
          />
        </VFDrawer>
      )}

      {painel === "relatorios" && (
        <VFDrawer title="Relatórios" subtitle="Entregas geradas para esta operação" size="lg" onClose={() => setPainel(null)}>
          <RelatoriosTab
            relatorios={dados?.relatorios || null}
            entregas={entregas}
            periodo={periodo}
            clienteNome={clienteNome}
            clienteContaId={clienteContaId}
            marketplace={marketplace}
            contaNome={contaNome}
            contaRotuloExterno={contaRotuloExterno}
          />
        </VFDrawer>
      )}

      {comparativoAberto && suportaComparativo && (
        <ComparativoDrawer
          onFechar={() => setComparativoAberto(false)}
          comparativo={comparativo}
          contaNome={contaNome}
          clienteContaId={clienteContaId}
          marketplace={marketplace}
          periodo={periodo}
          entrega={entregaDaConta}
          contextoValidado={contextoValidado}
          onUsarNaEntrega={usarComparativoNaEntrega}
        />
      )}
    </div>
  );
}
