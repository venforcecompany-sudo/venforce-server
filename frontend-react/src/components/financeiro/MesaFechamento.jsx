// frontend-react/src/components/financeiro/MesaFechamento.jsx
//
// A MESA do fechamento (modelo B, aprovado em artefato em 20/10/2026). Uma
// tela só, sem rolar por um formulário comprido:
//
//   ┌──────────────────────────────────────────────┬─────────────────────┐
//   │ avisos (erro, divergência, duplicidade…)     │ Fechamento de <mês> │
//   │ Resultado final + 6 números                  │ 1 Base de custos    │
//   │ aviso de pendências (uma linha)              │ 2 Arquivos          │
//   │ Da receita ao resultado (cascata)            │ … 6 Salvar/publicar │
//   │                                              │ [ação do próximo]   │
//   ├──────────────────────────────────────────────┴─────────────────────┤
//   │ Produtos (largura total): busca + filtros, lista expansível        │
//   └────────────────────────────────────────────────────────────────────┘
//
// Base, arquivos e ajustes moram no drawer "Preparar fechamento"; as
// pendências de custo, o detalhamento completo e a apresentação da entrega,
// cada um no seu drawer. O motor é o mesmo (POST /fechamentos/financeiro,
// via useFechamentoNativo) e nada é recalculado na tela.
//
// Sem processamento em memória, a mesa mostra o fechamento SALVO da
// competência (o `summary` gravado na entrega). Entrega legada sem summary
// cai na composição gravada em `cards`.
//
// O que NÃO está aqui: seletor de Cliente/Conta/Período (vêm do Shell) e de
// marketplace (é o da operação). TikTok segue no legado.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFechamentoNativo } from "../../hooks/useFechamentoNativo.js";
import { useResumoSalvo } from "../../hooks/useResumoSalvo.js";
import { useCalculoShopeeSalvo } from "../../hooks/useCalculoShopeeSalvo.js";
import { useVersoesShopee } from "../../hooks/useVersoesShopee.js";
import { ehAdmin } from "../../services/apiClient.js";
import { formatarDataHora, rotularCompetencia } from "../../utils/dates.js";
import { normalizarLinhas } from "../../utils/financeiro/produtos.js";
import { MK_LABEL } from "../../utils/financeiro/marketplace.js";
import { etapasDoFechamento, resumoDePendencias } from "../../utils/financeiro/mesa.js";
import { rotuloModo } from "../../utils/financeiro/resumoFechamento.js";
import { base64ParaBlob, baixarBlob, nomeDaPlanilhaProcessada, TIPO_XLSX } from "../../utils/financeiro/arquivos.js";
import { formatarMoeda } from "../../utils/currency.js";
import { VFBanner } from "../ui/VFBanner/index.js";
import { VFButton, useFeedbackOk } from "../ui/VFButton/index.js";
import { VFDrawer } from "../ui/VFDrawer/index.js";
import { BaseCustosStatus } from "./fechamento/BaseCustosStatus.jsx";
import { FechamentoFileCard } from "./fechamento/FechamentoFileCard.jsx";
import { FechamentoAjustes } from "./fechamento/FechamentoAjustes.jsx";
import { OrigemVendas, SincronizacaoVendas } from "./fechamento/OrigemVendas.jsx";
import { CustosModoApi } from "./fechamento/CustosModoApi.jsx";
import { PendenciasCusto } from "./pendencias/PendenciasCusto.jsx";
import { EntregaPainel } from "./entrega/EntregaPainel.jsx";
import { linkPublico } from "./EntregaAcoes.jsx";
import { ResultadoTab } from "./ResultadoTab.jsx";
import { ConciliacaoTab } from "./ConciliacaoTab.jsx";
import { ResultadoDestaque } from "./mesa/ResultadoDestaque.jsx";
import { ResultadoLegado } from "./mesa/ResultadoLegado.jsx";
import { ResultadoShopeeApi, StatusShopeeApi, OrigemExtracaoShopee } from "./mesa/ResultadoShopeeApi.jsx";
import { baixarPlanilhaShopeeApi, obterCalculoShopeeApi, processarFechamentoShopeeApi, restaurarVersaoShopeeApi } from "../../services/fechamentoShopeeApi.js";
import { BarraVersaoShopee, PainelVersoesShopee, rotuloEntregaAtual } from "./mesa/VersoesShopee.jsx";
import { PainelCustosShopee } from "./mesa/CustosShopee.jsx";
import { PainelSimuladorShopee } from "./mesa/SimuladorShopee.jsx";
import { PainelPrecosShopee } from "./mesa/PrecosShopee.jsx";
import { useModoSimulacao, BarraSimulacao, ModalProdutosSimulacao } from "./mesa/ModoSimulacao.jsx";
import { modeloDoResumo } from "../../utils/financeiro/resultadoUnificado.js";
import { FaixaEtapas, PainelFerramentas, SeletorVisao } from "./mesa/MesaV3.jsx";
import { ContextoShopee, fatosDoContextoShopee } from "./mesa/ContextoShopee.jsx";
import { classificarPendenciasShopee, resumoPendenciasShopee } from "../../utils/financeiro/pendenciasShopeeApi.js";
import { ReceitaAoResultado } from "./mesa/ReceitaAoResultado.jsx";
import { PainelEtapas, AcaoPrincipal, ICONES } from "./mesa/PainelEtapas.jsx";
import { ProdutosMesa } from "./mesa/ProdutosMesa.jsx";
import { ComposicaoProvider } from "./mesa/composicao/contexto.jsx";
import { DetalhesFechamento } from "./mesa/DetalhesFechamento.jsx";

const TITULO_ETAPA = {
  base: "Base de custos",
  arquivos: "Arquivos",
  ajustes: "Ajustes do período",
  processar: "Processar",
  pendencias: "Revisar pendências",
  publicar: "Salvar e publicar",
};

const ROTULO_AJUSTE = { ads: "ADS", venforce: "Venforce", affiliates: "Afiliados", fullCost: "FULL", additionalCosts: "Custos adicionais" };

const qtd = (n, um, varios) => `${n.toLocaleString("pt-BR")} ${n === 1 ? um : varios}`;

function avisoDoCampo(validacao, campo) {
  if (validacao.ok) return null;
  return validacao.itens.find((i) => i.campo === campo)?.mensagem || null;
}

// Publicar muda o que um TERCEIRO enxerga: confirmação em dois tempos que
// nomeia a competência (mesma regra de EntregaAcoes). Nunca window.confirm.
function Confirmacao({ texto, rotulo, onConfirmar, onCancelar }) {
  return (
    <div className="vf-fin-mesa-confirmar" role="group" aria-label="Confirmar publicação">
      <p className="vf-fin-mesa-confirmar__texto">{texto}</p>
      <div className="vf-cluster">
        <VFButton variant="primary" size="sm" onClick={onConfirmar}>
          {rotulo}
        </VFButton>
        <VFButton variant="ghost" size="sm" onClick={onCancelar}>
          Cancelar
        </VFButton>
      </div>
    </div>
  );
}

function horaCurta(data) {
  if (!data) return null;
  return data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function MesaFechamento({
  clienteSlug,
  clienteNome,
  clienteId = null,
  clienteContaId,
  marketplace,
  contaNome,
  periodo,
  periodoLabel,
  entrega = null,
  entregas = null,
  resultadoSalvo = null,
  conciliacao = null,
  carregandoLeitura = false,
  contextoValidado = true,
  onSalvo,
  onTrabalho,
  onAbrirBiblioteca = null,
  pedidoInicial = null,
  rascunhoEntrega = null,
  onRascunhoAplicado = null,
}) {
  const f = useFechamentoNativo({ clienteSlug, clienteNome, clienteId, clienteContaId, marketplace, periodo, onSalvo, contextoValidado });
  const [drawer, setDrawer] = useState(null); // preparar | pendencias | detalhes | entrega
  const [confirmando, setConfirmando] = useState(null); // salvar_publicar | publicar
  const [apresentacaoAlterada, setApresentacaoAlterada] = useState(false);
  const [pedidoProdutos, setPedidoProdutos] = useState(null);
  const [processadoEm, setProcessadoEm] = useState(null);
  const [copiado, confirmarCopia] = useFeedbackOk(1600);

  // Trabalho em andamento = formulário/resultado + apresentação não salva: a
  // página não troca de competência em silêncio.
  const { temTrabalho, temResultado, processadoNaoSalvo } = f.trabalho;
  useEffect(() => {
    onTrabalho?.({ temTrabalho: temTrabalho || apresentacaoAlterada, temResultado, processadoNaoSalvo });
  }, [onTrabalho, temTrabalho, temResultado, processadoNaoSalvo, apresentacaoAlterada]);

  useEffect(() => {
    setProcessadoEm(f.processamento ? new Date() : null);
  }, [f.processamento]);

  // Trocou a competência ou a operação: nenhuma confirmação/drawer sobrevive.
  useEffect(() => {
    setConfirmando(null);
    setDrawer(null);
    setPedidoProdutos(null);
  }, [clienteSlug, clienteContaId, periodo]);

  // Rascunho vindo do "Comparar meses" (FinanceiroPage): abre a entrega já
  // na competência certa; a aplicação acontece uma única vez no painel.
  const rascunhoAbertoRef = useRef(null);
  useEffect(() => {
    if (!rascunhoEntrega || !entrega) return;
    if (Number(rascunhoEntrega.entregaId) !== Number(entrega.id)) return;
    if (rascunhoAbertoRef.current === rascunhoEntrega.id) return;
    rascunhoAbertoRef.current = rascunhoEntrega.id;
    setDrawer("entrega");
  }, [rascunhoEntrega, entrega]);

  // Salvar a planilha de custos como base falhou (ex.: 409 nome já usado,
  // 403): o erro mora no card Custos, então o drawer de preparo volta a abrir
  // — com o arquivo ainda escolhido — em vez de a falha sumir com ele fechado.
  // O mesmo vale para falhas do processamento sobre a planilha de custos
  // (413 arquivo grande, 422 planilha sem custos reconhecidos…).
  const erroAoSalvarBase = f.custosApi.salvamentoBase.estado === "erro";
  const erroDeCustos = f.custosApi.erro;
  useEffect(() => {
    if (erroAoSalvarBase || erroDeCustos) setDrawer("preparar");
  }, [erroAoSalvarBase, erroDeCustos]);

  const fecharDrawer = useCallback(() => setDrawer(null), []);
  const fecharEntrega = useCallback(() => {
    setApresentacaoAlterada(false);
    setDrawer(null);
  }, []);

  const p = f.processamento;
  const processando = f.estado === "processando";
  const salvando = f.estado === "salvando";
  const salvoSemProcessar = !p && !!entrega;
  const salvo = useResumoSalvo({
    entregaId: entrega?.id ?? null,
    habilitado: f.marketplaceSuportado && salvoSemProcessar,
    versao: entrega?.updated_at ?? null,
  });

  // Versões do fechamento Shopee via API (cálculos imutáveis no PostgreSQL).
  const versoesShopee = useVersoesShopee({ clienteSlug, clienteContaId, periodo, habilitado: f.modoShopeeApi });
  const recarregarVersoes = versoesShopee.recarregar;
  const entregaAtualShopee = versoesShopee.dados?.entregaAtual ?? null;
  // Versão anterior aberta pelo histórico (null = a vigente).
  const [versaoVista, setVersaoVista] = useState(null);
  useEffect(() => setVersaoVista(null), [clienteSlug, clienteContaId, periodo]);
  useEffect(() => {
    if (f.estado === "salvo") recarregarVersoes();
  }, [f.estado, recarregarVersoes]);

  // Fechamento Shopee via API SALVO: reabre o cálculo gravado (mesmos números,
  // Excel junto, sem Shopee). Falhou → cai no resumo gravado na entrega.
  const calculoSalvoId =
    f.marketplace === "shopee" && salvo.metadados?.fonteVendas === "api-shopee" ? salvo.metadados?.shopeeApi?.calculoId ?? null : null;
  // A vigente segundo o servidor (após restaurar, antes de a entrega ser relida).
  const calculoVigenteId = entregaAtualShopee && !entregaAtualShopee.legado ? entregaAtualShopee.calculoId : calculoSalvoId;
  const calculoAbertoId = versaoVista ?? calculoVigenteId;
  const calculoSalvo = useCalculoShopeeSalvo({ clienteSlug, clienteContaId, periodo, calculoId: calculoAbertoId, habilitado: !p && (salvoSemProcessar || !!versaoVista) });
  const pSalvoShopee = !p && (salvoSemProcessar || !!versaoVista) && calculoSalvo.dados ? calculoSalvo.dados : null;
  // A versão restaurada virou a vigente: o histórico deixa de "ver anterior".
  useEffect(() => {
    if (versaoVista && versaoVista === calculoVigenteId) setVersaoVista(null);
  }, [versaoVista, calculoVigenteId]);
  // O que a tela mostra como resultado Shopee via API: o processado agora ou o salvo.
  const pv = p || pSalvoShopee;
  // Recalcular com a base atual a partir da versão salva aberta: mesmas vendas,
  // ajustes e visão DELA (os campos da mesa estão vazios quando só se abriu a versão).
  const fonteDoRecalculo = () =>
    !p && pSalvoShopee?.calculo
      ? { ajustes: pSalvoShopee.calculo.ajustes || {}, visaoFinanceira: pSalvoShopee.summary?.visaoFinanceira, extracaoId: pSalvoShopee.extracao?.id ?? null }
      : null;
  const recalcularComBaseAtual = () => f.reprocessarComBaseAtual(fonteDoRecalculo());
  // Gestão de custos gravou na base: recalcula SOZINHO com a extração gravada
  // e a base atual (sem Shopee), mantendo os ajustes — os indicadores mudam
  // juntos. Falhou: os custos ficam salvos e a mesa pede o recálculo.
  const [recalculoAposCustos, setRecalculoAposCustos] = useState(null); // null | recalculando | ok | falhou
  async function recalcularAposGravarCustos() {
    f.marcarCustosAlterados();
    setRecalculoAposCustos("recalculando");
    const ok = await f.reprocessarComBaseAtual(fonteDoRecalculo(), { aposGravarCustos: true });
    setRecalculoAposCustos(ok === true ? "ok" : ok === false ? "falhou" : null);
  }
  const visaoShopee = pv?.summary?.visaoFinanceira || "concluidas";
  const [trocandoVisao, setTrocandoVisao] = useState(false);
  const [abaDetalheShopee, setAbaDetalheShopee] = useState("comercial");
  // Resumo da OUTRA visão (concluídas × vendas válidas) para comparar sem trocar.
  // Chave: mesma extração, mesmo cálculo de origem e mesmos ajustes.
  const [outraVisaoShopee, setOutraVisaoShopee] = useState(null);
  const chaveVisaoShopee = pv?.extracao?.id
    ? `${pv.extracao.id}|${pv.calculoOrigemId ?? pv.calculo?.id ?? "novo"}|${JSON.stringify({ ...(pv.ajustesEnviados || {}), visaoFinanceira: undefined })}`
    : null;
  const outraVisao = visaoShopee === "concluidas" ? "vendas_validas" : "concluidas";
  const outraVisaoValida = outraVisaoShopee && outraVisaoShopee.chave === chaveVisaoShopee && outraVisaoShopee.visao === outraVisao ? outraVisaoShopee.summary : null;
  const calculoDaVisaoId = pv?.calculoOrigemId ?? pv?.calculo?.id ?? null;
  useEffect(() => {
    // Fechamento salvo: lê a outra visão do MESMO cálculo gravado (o servidor
    // reabre a extração e a base congeladas — não consulta a Shopee).
    if (!chaveVisaoShopee || !calculoDaVisaoId || outraVisaoValida || f.marketplace !== "shopee") return undefined;
    const controlador = new AbortController();
    Promise.resolve()
      .then(() => obterCalculoShopeeApi({ clienteSlug, clienteContaId, periodo, calculoId: calculoDaVisaoId, visaoFinanceira: outraVisao }, { signal: controlador.signal }))
      .then((r) => {
        if (!controlador.signal.aborted && r?.summary) setOutraVisaoShopee({ chave: chaveVisaoShopee, visao: outraVisao, summary: r.summary });
      })
      .catch(() => {});
    return () => controlador.abort();
  }, [chaveVisaoShopee, calculoDaVisaoId, outraVisao, outraVisaoValida, clienteSlug, clienteContaId, periodo, f.marketplace]);
  const [erroVisao, setErroVisao] = useState(null);
  const trocaVisaoRef = useRef(null);
  useEffect(() => () => trocaVisaoRef.current?.abort(), [clienteSlug, clienteContaId, periodo, pv]);

  async function trocarVisaoShopee(visaoFinanceira) {
    if (trocandoVisao || !pv?.extracao?.id || visaoFinanceira === visaoShopee) return;
    const controlador = new AbortController();
    trocaVisaoRef.current = controlador;
    setTrocandoVisao(true);
    setErroVisao(null);
    const calculoOrigemId = pv.calculoOrigemId ?? pv.calculo?.id;
    const ajustesEnviados = { ...pv.ajustesEnviados, visaoFinanceira };
    const contexto = { clienteSlug, clienteContaId, periodo };
    try {
      const resultado = calculoOrigemId
        ? await obterCalculoShopeeApi({ ...contexto, calculoId: calculoOrigemId, visaoFinanceira }, { signal: controlador.signal })
        : await processarFechamentoShopeeApi({
          ...contexto, ajustes: ajustesEnviados, origem: "salva", extracaoId: pv.extracao.id,
        }, { signal: controlador.signal });
      if (controlador.signal.aborted) return;
      // A visão que sai vira a de comparação (mesma extração/cálculo/ajustes).
      if (pv?.summary) {
        const chave = `${pv.extracao.id}|${calculoOrigemId ?? "novo"}|${JSON.stringify({ ...(ajustesEnviados || {}), visaoFinanceira: undefined })}`;
        setOutraVisaoShopee({ chave, visao: visaoShopee, summary: pv.summary });
      }
      f.adotarVisaoShopee({ ...resultado, ajustesEnviados, calculoOrigemId });
    } catch (err) {
      if (!controlador.signal.aborted) setErroVisao(err?.message || "Não foi possível alternar a visão.");
    } finally {
      if (trocaVisaoRef.current === controlador) {
        trocaVisaoRef.current = null;
        setTrocandoVisao(false);
      }
    }
  }
  const [baixandoExcel, setBaixandoExcel] = useState(false);
  const [erroExcel, setErroExcel] = useState(null);
  // Resultado da API Shopee sem o Excel embutido: baixa sob demanda.
  const excelShopeeSobDemanda =
    !!pv && !pv.excelBase64 && pv.fonteVendas === "api" && pv.marketplace === "shopee" && !!(pv.calculo?.id || (pv.extracao?.id && pv.resultadoSha256));
  const podeBaixarExcel = !!pv?.excelBase64 || excelShopeeSobDemanda;
  useEffect(() => setErroExcel(null), [pv]);
  const definirFonte = f.definirFonte;
  const origemAutoRef = useRef(null);
  useEffect(() => {
    // Fechamento salvo pela API Shopee: a origem da mesa acompanha — uma vez
    // por fechamento (trocar depois para planilha continua livre).
    if (!calculoSalvoId || f.marketplace !== "shopee" || origemAutoRef.current === calculoSalvoId) return;
    origemAutoRef.current = calculoSalvoId;
    definirFonte("api");
  }, [calculoSalvoId, f.marketplace, definirFonte]);

  const [restauro, setRestauro] = useState({ estado: "idle", erro: null, legado: null, confirmou: false });
  useEffect(() => setRestauro({ estado: "idle", erro: null, legado: null, confirmou: false }), [versaoVista]);
  const restaurarVersao = useCallback(
    async ({ confirmarLegado = false } = {}) => {
      if (!versaoVista || !pSalvoShopee?.resultadoSha256) return;
      if (!contextoValidado) {
        setRestauro((r) => ({ ...r, erro: "Aguarde: a conta e a competência ainda estão carregando." }));
        return;
      }
      setRestauro((r) => ({ ...r, estado: "salvando", erro: null }));
      try {
        const r = await restaurarVersaoShopeeApi({
          clienteSlug,
          clienteContaId,
          periodo,
          calculoId: versaoVista,
          resultadoSha256: pSalvoShopee.resultadoSha256,
          confirmarSubstituicaoLegado: confirmarLegado,
        });
        setRestauro({ estado: "idle", erro: null, legado: null, confirmou: false });
        onSalvo?.(r?.entrega || null);
        recarregarVersoes();
      } catch (err) {
        if (err?.codigo === "SUBSTITUICAO_LEGADO_SEM_CONFIRMACAO") {
          setRestauro({ estado: "legado", erro: null, legado: err.entregaAtual || null, confirmou: false });
          return;
        }
        setRestauro((r) => ({ ...r, estado: "idle", erro: err?.message || "Não foi possível restaurar a versão." }));
      }
    },
    [versaoVista, pSalvoShopee, clienteSlug, clienteContaId, periodo, onSalvo, recarregarVersoes, contextoValidado]
  );

  // Documentos desta competência que o servidor NÃO atribuiu a esta conta
  // (auditoria 17/12/2026): legados ambíguos e documento de outro marketplace
  // gravado nela. Nunca viram resultado aqui — ficam consultáveis na Biblioteca.
  const nSemVinculo = (resultadoSalvo?.legadosSemVinculo?.length || 0) + (resultadoSalvo?.incompativeis?.length || 0);
  const avisoSemVinculo = nSemVinculo > 0 ? (
    <p className="vf-field__hint" data-testid="aviso-legados-sem-vinculo">
      {nSemVinculo === 1 ? "Há 1 fechamento antigo desta competência sem vínculo com esta conta" : `Há ${nSemVinculo} fechamentos antigos desta competência sem vínculo com esta conta`}{" "}
      — não é exibido aqui para não misturar contas.{" "}
      {onAbrirBiblioteca ? (
        <VFButton variant="ghost" size="sm" onClick={onAbrirBiblioteca}>
          Consultar na Biblioteca
        </VFButton>
      ) : null}
    </p>
  ) : null;

  const summary = pv?.summary || (salvoSemProcessar ? salvo.summary : null);
  // A leitura (GET /financeiro) tem um fechamento gravado da competência —
  // inclusive o legado, do cliente, sem operação registrada.
  const temLeituraSalva = !p && !!resultadoSalvo?.disponivel && !!resultadoSalvo.dados && resultadoSalvo.dados.status !== "nao_gerado";
  // API Shopee: a lista de produtos mostra só as vendas concluídas, com a
  // receita após cupons (a mesma base da MC).
  const linhasMemoria = useMemo(() => {
    const rows = pv?.fonteVendas === "api" && pv?.marketplace === "shopee"
      ? // Produtos = um por Item ID + Model ID (somado pelo motor, só vendas concluídas);
        // as linhas de pedido ficam em "Pedidos" no detalhamento.
        pv.productRows || []
      : pv?.detailedRows;
    return normalizarLinhas(rows, { ambiguousIds: pv?.summary?.ambiguousCostIds });
  }, [pv]);
  const linhasSalvas = useMemo(
    () => normalizarLinhas(salvo.detailedRows, { ambiguousIds: salvo.summary?.ambiguousCostIds }),
    [salvo.detailedRows, salvo.summary]
  );
  const linhas = pv ? linhasMemoria : summary ? linhasSalvas : [];
  // Pendências do resultado EM TELA (o processado ou a versão aberta): a mesma
  // fonte do alerta, do card Gestão de custos e da lista de custos.
  const unmatchedIds = pv && Array.isArray(pv.unmatchedIds) ? pv.unmatchedIds : p ? p.unmatchedIds : salvo.unmatchedIds;
  const pend = summary ? resumoDePendencias(summary, { unmatchedIds, unmatchedCosts: pv?.unmatchedCosts }) : { produtos: 0, receitaSemCusto: null };

  const legado = `financeiro.html?cliente=${encodeURIComponent(clienteSlug || "")}`;
  const conta = contaNome || (clienteContaId ? `Operação #${clienteContaId}` : null);
  const canal = MK_LABEL[f.marketplace] || f.marketplace || null;
  const modoApi = f.modoApi;
  const shopeeApi = f.modoShopeeApi;
  const sincronizadoApi = f.statusApi.sincronizado;
  const shopeeApta = shopeeApi && f.statusShopee.appConfigurado && f.statusShopee.autorizada;
  // Shopee via API processável: conta apta (nova extração) OU extração gravada (sem Shopee).
  const shopeeProcessavel = shopeeApi && (shopeeApta || !!f.ultimaExtracaoShopee);
  // Entrega desta competência é um fechamento Shopee via API (salvo agora ou antes).
  const entregaShopeeApi = (!!p && shopeeApi) || !!calculoSalvoId;

  // Modo simulação: sobre a versão salva aberta (ou a recém-salva). Usa o
  // simulador do servidor; nada grava a versão, a base ou a Shopee.
  const calculoParaSimular = !p ? calculoAbertoId : f.estado === "salvo" ? (p.calculo?.id ?? calculoVigenteId) : null;
  const [modoSim, setModoSim] = useState(false);
  const [modalSim, setModalSim] = useState(false);
  useEffect(() => {
    setModoSim(false);
    setModalSim(false);
  }, [clienteSlug, clienteContaId, periodo]);
  useEffect(() => {
    if (!calculoParaSimular) setModoSim(false);
  }, [calculoParaSimular]);
  const baseSim = useMemo(() => (shopeeApi && pv?.summary ? modeloDoResumo(pv.summary) : null), [shopeeApi, pv]);
  const sim = useModoSimulacao({ clienteSlug, clienteContaId, periodo, calculoId: calculoParaSimular, ativo: modoSim && !!calculoParaSimular, baseModelo: baseSim });
  // Pedido vindo da Biblioteca (abrir cenário / comparar versões): uma vez.
  const pedidoFeito = useRef(null);
  const abrirCenarioSim = sim.abrirCenario;
  useEffect(() => {
    if (!pedidoInicial || pedidoFeito.current === pedidoInicial.id) return;
    if (pedidoInicial.tipo === "versoes" && shopeeApi) {
      pedidoFeito.current = pedidoInicial.id;
      setDrawer("versoes");
    } else if (pedidoInicial.tipo === "cenario" && calculoParaSimular) {
      pedidoFeito.current = pedidoInicial.id;
      setModoSim(true);
      abrirCenarioSim(pedidoInicial.cenarioId).catch(() => {});
    }
  }, [pedidoInicial, shopeeApi, calculoParaSimular, abrirCenarioSim]);

  if (!f.marketplaceSuportado) {
    return (
      <div className="vf-stack vf-fin-mesa">
        <div className="vf-banner is-info" role="status">
          <div className="vf-banner__content">
            <p className="vf-banner__title">
              {marketplace ? "Este marketplace ainda não fecha aqui" : "Operação sem marketplace resolvido"}
            </p>
            <p className="vf-banner__description">
              {marketplace === "tiktok"
                ? "TikTok Shop precisa da Base TikTok — "
                : "Enquanto a operação não resolve o marketplace, use o "}
              <a href={legado}>Financeiro (legado) →</a>
            </p>
          </div>
        </div>
        {entrega && (
          <EntregaPainel
            entrega={entrega}
            entregas={entregas}
            clienteNome={clienteNome}
            marketplace={f.marketplace}
            contaNome={contaNome}
            clienteContaId={clienteContaId}
            periodo={periodo}
            periodoLabel={periodoLabel}
            onAlterado={setApresentacaoAlterada}
            rascunho={
              rascunhoEntrega && entrega && Number(rascunhoEntrega.entregaId) === Number(entrega.id)
                ? rascunhoEntrega
                : null
            }
            onRascunhoAplicado={onRascunhoAplicado}
          />
        )}
      </div>
    );
  }

  // ── Ações ───────────────────────────────────────────────────────────
  async function baixarPlanilha() {
    const fonte = pv;
    const nome = fonte?.excelFileName || nomeDaPlanilhaProcessada({ marketplace: f.marketplace, periodo });
    if (fonte?.excelBase64) {
      baixarBlob(base64ParaBlob(fonte.excelBase64, TIPO_XLSX), nome);
      return;
    }
    // API Shopee: o Excel é gerado só no clique, da extração GRAVADA (não
    // consulta a Shopee) — o servidor confere que é o resultado em tela.
    if (!excelShopeeSobDemanda || baixandoExcel) return;
    setBaixandoExcel(true);
    setErroExcel(null);
    try {
      const blob = await baixarPlanilhaShopeeApi({
        clienteSlug,
        clienteContaId,
        periodo,
        calculoId: fonte.calculoOrigemId ?? fonte.calculo?.id ?? null,
        visaoFinanceira: fonte.calculoOrigemId ? visaoShopee : undefined,
        extracaoId: fonte.extracao?.id ?? null,
        ajustes: fonte.ajustesEnviados || {},
        resultadoSha256: fonte.resultadoSha256 ?? null,
      });
      baixarBlob(blob, nome);
    } catch (err) {
      setErroExcel(err?.message || "Não foi possível baixar a planilha.");
    } finally {
      setBaixandoExcel(false);
    }
  }

  async function salvarEPublicar() {
    setConfirmando(null);
    if (!contextoValidado) return;
    const gravada = await f.salvar();
    if (gravada?.id != null && entregas?.publicar) await entregas.publicar(gravada.id);
  }

  function publicar() {
    setConfirmando(null);
    if (!contextoValidado) return;
    if (entrega?.id != null) entregas?.publicar?.(entrega.id);
  }

  async function copiarLink() {
    try {
      await navigator.clipboard.writeText(linkPublico(entrega.token_publico));
      confirmarCopia();
    } catch {
      /* clipboard indisponível — sem quebrar a tela */
    }
  }

  function processarAgora() {
    setDrawer(null);
    f.processar();
  }

  // "+ Custo" na lista grava na base vinculada da conta — só quando é ela
  // que o fechamento usa (sem processamento nesta sessão, a base vinculada
  // é a que o próximo processamento vai usar).
  const baseVinculada = f.base.status === "encontrada" ? f.base.base : null;
  // No modo API, "sync" também é a base vinculada (a que o sync aplicou); o
  // reprocessamento depois da correção recalcula com a base atual.
  const baseParaCustoRapido =
    baseVinculada &&
    (!p || ((p.costsSource === "base" || p.costsSource === "sync") && p.costsBase?.slug === baseVinculada.slug))
      ? baseVinculada
      : null;

  function verPendencias() {
    if (p) {
      setDrawer("pendencias");
      return;
    }
    setPedidoProdutos((atual) => ({ filtro: "sem_custo", seq: (atual?.seq ?? 0) + 1 }));
    document.getElementById("produtos")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  // ── Etapas ──────────────────────────────────────────────────────────
  const ajustesPreenchidos = Object.entries(f.ajustes).filter(([, v]) => String(v ?? "").trim() !== "");
  // No modo API as "vendas" são o sync do mês; os custos, a base (do sync ou
  // atual) ou a planilha de custos enviada.
  const custosApi = f.custosApi;
  const baseShopee = f.statusShopee.base;
  const etapas = etapasDoFechamento({
    base: shopeeApi
      ? { status: baseShopee ? (baseShopee.vinculada ? "encontrada" : "ausente") : "carregando", override: false }
      : modoApi
      ? {
          status: custosApi.temBase ? "encontrada" : custosApi.baseConhecida ? "ausente" : "carregando",
          override: f.usarUploadDeCustos,
        }
      : { status: f.base.status, override: f.usarUploadDeCustos },
    arquivos: shopeeApi
      ? { sales: shopeeProcessavel || pSalvoShopee ? { name: "API Shopee" } : null, costs: null }
      : modoApi ? { sales: sincronizadoApi ? { name: "API do Mercado Livre" } : null, costs: f.arquivos.costs } : f.arquivos,
    ajustes: ajustesPreenchidos.length,
    temResultado: !!p,
    salvoSemProcessar,
    pendencias: pend.produtos,
    entrega,
  });

  const nomesDosArquivos = [f.arquivos.sales, f.arquivos.costs, f.arquivos.ordersAll].filter(Boolean).map((a) => a.name);
  const competenciaConfere = p ? (f.divergente ? "competência diverge" : "competência confere") : null;

  function detalheDaFonteApi() {
    if (salvoSemProcessar) return "Usada no fechamento salvo";
    const s = f.statusApi.status;
    if (s === "carregando" || s === "inativo") return "Verificando o sync do mês…";
    if (s === "erro") return "Não foi possível verificar o sync";
    if (!sincronizadoApi) return "Mês não sincronizado · use Sincronizar agora";
    const ate = f.statusApi.sync?.coberturaAte;
    const dia = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ate || ""));
    return `API do Mercado Livre · dados até ${dia ? `${dia[3]}/${dia[2]}` : "—"}${f.statusApi.sync?.completo === false ? " · incompleto" : ""}`;
  }

  function detalheDaBase() {
    if (salvoSemProcessar) return "Usada no fechamento salvo";
    if (p?.costsSource === "sync" && p.costsBase) return `${p.costsBase.nome || p.costsBase.slug} · custos do sync`;
    if (p?.costsSource === "base" && p.costsBase) return `${p.costsBase.nome || p.costsBase.slug} · vinculada`;
    if (p?.costsSource === "upload") return "Planilha de custos enviada";
    if (shopeeApi) {
      if (f.statusShopee.status === "erro") return "Sem acesso à conta na API Shopee";
      if (!baseShopee) return "Verificando a base vinculada…";
      return baseShopee.vinculada ? `${baseShopee.nome || baseShopee.slug || "Base de custos"} · vinculada` : "Sem base vinculada · LC não calculado";
    }
    const s = f.base.status;
    if (modoApi) {
      if (!custosApi.baseConhecida) return "Verificando a base vinculada…";
      if (f.usarUploadDeCustos) return f.arquivos.costs ? `Planilha de custos: ${f.arquivos.costs.name}` : "Envie a planilha de custos";
      const nome = custosApi.base?.nome || "Base de custos";
      if (custosApi.origem === "base") return `${nome} · recalcula com a base atual`;
      if (custosApi.temBase) return `${nome} · aplicada no sync`;
      return "Sem base vinculada · lucro não calculado";
    }
    if (s === "carregando" || s === "inativo") return "Verificando a base vinculada…";
    if (s === "ambigua") return "Mais de uma conta possível";
    if (s === "erro") return "Não foi possível verificar a base";
    if (s === "encontrada" && !f.usarUploadDeCustos) return `${f.base.base?.nome || "Base de custos"} · vinculada`;
    if (f.arquivos.costs) return `Planilha de custos: ${f.arquivos.costs.name}`;
    return s === "ausente" ? "Sem base vinculada · envie a planilha de custos" : "Envie a planilha de custos";
  }

  const detalhes = {
    base: detalheDaBase(),
    arquivos: shopeeApi
      ? pSalvoShopee && !p
        ? `API Shopee · extração de ${formatarDataHora(pSalvoShopee.extracao?.extraidoEm)}`
        : f.statusShopee.status === "carregando" || f.statusShopee.status === "inativo"
        ? "Verificando a conta na API Shopee…"
        : f.origemShopee === "salva" && f.ultimaExtracaoShopee
          ? `API Shopee · extração gravada de ${formatarDataHora(f.ultimaExtracaoShopee.extraidoEm)}`
          : shopeeApta ? "API Shopee · conta autorizada · nova extração" : "API Shopee · conta não está apta"
      : modoApi
      ? detalheDaFonteApi()
      : salvoSemProcessar && !nomesDosArquivos.length
        ? "Usados no fechamento salvo"
        : nomesDosArquivos.length ? nomesDosArquivos.join(" · ") : "Falta a planilha de vendas",
    ajustes: ajustesPreenchidos.length
      ? ajustesPreenchidos.map(([k]) => ROTULO_AJUSTE[k] || k).join(", ")
      : salvoSemProcessar ? "Gravados no fechamento salvo" : "Opcional",
    processar: processando
      ? "Processando…"
      : p
        ? `${horaCurta(processadoEm) ? `Hoje, ${horaCurta(processadoEm)} · ` : ""}${competenciaConfere}`
        : salvoSemProcessar
          ? `Salvo em ${formatarDataHora(entrega.created_at)}`
          : f.validacao.ok
            ? "Pronto para processar"
            : `Falta ${qtd(f.validacao.itens.length, "item obrigatório", "itens obrigatórios")}`,
    pendencias: summary
      ? pend.produtos > 0 ? qtd(pend.produtos, "produto sem custo confiável", "produtos sem custo confiável") : "Nenhuma pendência de custo"
      : "Depois de processar",
    publicar: entregaShopeeApi && !entrega?.publicado
      ? entrega || f.estado === "salvo"
        ? "Rascunho salvo · link ao cliente em homologação"
        : "Link ao cliente em homologação (API Shopee)"
      : entrega?.publicado
      ? `Publicado em ${formatarDataHora(entrega.published_at)} · link ativo`
      : entrega?.token_publico
        ? "Link revogado · publique de novo"
        : entrega
          ? "Rascunho salvo · falta publicar"
          : "Link de apresentação para o cliente",
  };

  const abrirPreparar = () => setDrawer("preparar");
  const acoes = {
    base: { rotulo: "Ver", onClick: abrirPreparar },
    arquivos: modoApi || shopeeApi
      ? { rotulo: "Ver", onClick: abrirPreparar }
      : { rotulo: nomesDosArquivos.length || p ? "Trocar" : "Enviar", onClick: abrirPreparar },
    ajustes: { rotulo: "Editar", onClick: abrirPreparar },
    processar: p
      ? { rotulo: shopeeApi ? "Recalcular com a base atual" : "Refazer", onClick: shopeeApi ? recalcularComBaseAtual : f.reprocessar, disabled: processando || salvando || !contextoValidado }
      : salvoSemProcessar
        ? { rotulo: entregaShopeeApi ? "Recalcular com a base atual" : "Reprocessar", onClick: abrirPreparar }
        : f.validacao.ok
          ? { rotulo: "Processar", onClick: f.processar, disabled: processando || !contextoValidado }
          : null,
    pendencias: summary && pend.produtos > 0 ? { rotulo: "Ver", onClick: verPendencias } : null,
    publicar: entrega && !(entregaShopeeApi && !entrega.publicado) ? { rotulo: "Apresentação", onClick: () => setDrawer("entrega") } : null,
  };

  // API Shopee: "concluída" só quando de fato não falta nada. Despesas vazias
  // deixam o resultado final pendente, e as pendências do motor não são só de
  // custo — a etapa fica em "atenção" e diz o quê (a regra das etapas do
  // Mercado Livre não muda).
  const resultadoShopee = shopeeApi ? pv : null;
  if (resultadoShopee) {
    const despesasFaltando = resultadoShopee.summary?.shopee?.despesasPendentes || [];
    const pendShopee = classificarPendenciasShopee(resultadoShopee.pendencias);
    const semDespesas = pendShopee.total - pendShopee.grupos.despesas.length;
    for (const e of etapas) {
      if (e.id === "ajustes" && despesasFaltando.length) {
        e.estado = "atencao";
        detalhes.ajustes = `Falta ${despesasFaltando.join(", ")} · resultado final pendente`;
      }
      if (e.id === "pendencias") {
        detalhes.pendencias = resumoPendenciasShopee(resultadoShopee.pendencias);
        if (semDespesas > 0) e.estado = "atencao";
        acoes.pendencias = pendShopee.total
          ? { rotulo: "Ver", onClick: verPendenciasShopee }
          : null;
      }
    }
  }

  function verPendenciasShopee() {
    setAbaDetalheShopee("pendencias");
    document.getElementById("vf-shopee-api-detalhamento")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  const etapasDoPainel = etapas.map((e) => ({
    ...e,
    titulo: e.id === "arquivos" && (modoApi || shopeeApi) ? "Vendas" : TITULO_ETAPA[e.id],
    detalhe: detalhes[e.id],
    acao: acoes[e.id],
  }));
  const feitas = etapas.filter((e) => e.estado === "feita").length;

  // ── Rodapé do painel: a ação do próximo passo ───────────────────────
  const ocupadaEntrega = entregas?.acaoEmCurso != null;
  const erroEntrega = entrega && entregas?.erroDeAcao?.id === entrega.id ? entregas.erroDeAcao.mensagem : null;
  // Salvar espera a confirmação de duas coisas que o backend pode apontar: a
  // competência dos dados não bater com o período, ou o sync do mês não cobrir
  // o mês inteiro (modo API). Cada uma tem o seu aviso no topo da mesa.
  const aguardaDivergencia = f.divergente && !f.confirmouDivergencia;
  const aguardaSyncIncompleto = f.syncIncompleto && !f.confirmouSyncIncompleto;
  const bloqueadoPorConfirmacao = aguardaDivergencia || aguardaSyncIncompleto;
  const motivoBloqueio = aguardaDivergencia
    ? "Confirme a divergência de competência para salvar."
    : "Confirme a cobertura incompleta dos dados para salvar.";

  const cancelarConfirmacao = () => setConfirmando(null);

  let rodape;
  if (processando) {
    rodape = (
      <AcaoPrincipal
        titulo="Processando…"
        apoio={
          custosApi.salvamentoBase.estado === "salvando"
            ? "Salvando a base de custos"
            : shopeeApi
              ? f.origemShopee === "salva"
                ? "Calculando com a extração gravada"
                : "Extraindo os pedidos do mês na API Shopee (pode levar alguns minutos)"
              : modoApi ? "Lendo os pedidos sincronizados" : "Lendo as planilhas do período"
        }
        icone={ICONES.processar}
        disabled
        aria-busy="true"
      />
    );
  } else if (p && shopeeApi && f.estado !== "salvo") {
    // API Shopee: salvar grava o rascunho da competência (o servidor recalcula
    // e confere). Publicar ao cliente fica para depois da homologação.
    const salvavel = !!p.extracao?.id && !!p.resultadoSha256;
    const nVersoes = versoesShopee.dados?.versoes?.length ?? 0;
    // Já há uma versão da API salva (sem link ao cliente): salvar de novo cria
    // uma versão nova e a anterior fica no histórico — nada se perde, então
    // não pergunta. Legado (planilha) ou publicado seguem pelo aviso.
    const novaVersaoDireta = !!entregaAtualShopee && !entregaAtualShopee.legado && !entregaAtualShopee.publicado && !entregaAtualShopee.temToken;
    rodape = f.duplicidade ? (
      <p className="vf-fin-mesa-painel__nota">Decida no aviso ao lado se substitui o fechamento salvo.</p>
    ) : (
      <>
        <AcaoPrincipal
          tom="sucesso"
          titulo={salvando ? "Salvando…" : "Salvar nova versão"}
          apoio={nVersoes ? `Grava a v${nVersoes + 1}; as anteriores continuam no histórico` : "Grava a v1 desta competência"}
          icone={ICONES.enviar}
          disabled={salvando || !salvavel || f.custosDesatualizados || !contextoValidado}
          aria-busy={salvando ? "true" : undefined}
          onClick={() => f.salvar(novaVersaoDireta ? { substituir: true } : undefined)}
        />
        <VFButton disabled={!podeBaixarExcel || baixandoExcel} aria-busy={baixandoExcel ? "true" : undefined} onClick={baixarPlanilha}>
          {baixandoExcel ? "Gerando Excel…" : "Baixar Excel"}
        </VFButton>
        {erroExcel ? <p className="vf-field__hint" role="alert">{erroExcel}</p> : null}
        <p className="vf-fin-mesa-painel__nota">
          {f.custosDesatualizados
            ? "Os custos mudaram depois deste cálculo: recalcule com a base atual para salvar."
            : salvavel
              ? "Salvo, abre de novo sem consultar a Shopee. O link para o cliente (API Shopee) ainda está em homologação."
              : p.avisoPersistencia?.mensagem || "Este resultado não tem extração gravada: processe de novo para poder salvar."}
        </p>
      </>
    );
  } else if (entregaShopeeApi && !entrega?.publicado && (entrega || f.estado === "salvo")) {
    rodape = (
      <>
        <AcaoPrincipal
          titulo={baixandoExcel ? "Gerando Excel…" : "Baixar Excel"}
          apoio="O fechamento salvo, pedido a pedido"
          icone={ICONES.arquivo}
          disabled={!podeBaixarExcel || baixandoExcel}
          aria-busy={baixandoExcel ? "true" : undefined}
          onClick={baixarPlanilha}
        />
        {erroExcel ? <p className="vf-field__hint" role="alert">{erroExcel}</p> : null}
        <p className="vf-fin-mesa-painel__nota" role="status">
          {f.estado === "salvo" ? "Fechamento salvo como rascunho. " : ""}
          Link para o cliente: em homologação para a API Shopee. Para atualizar: Recalcular com a base atual (mesmas vendas, sem Shopee) ou Atualizar vendas pela Shopee, em Preparar. As versões anteriores ficam em Versões.
        </p>
      </>
    );
  } else if (p && f.estado !== "salvo") {
    rodape = f.duplicidade ? (
      <p className="vf-fin-mesa-painel__nota">Decida no aviso ao lado se substitui o fechamento salvo.</p>
    ) : confirmando === "salvar_publicar" ? (
      <Confirmacao texto={`Salvar e publicar ${periodoLabel}? Gera um link público sem senha.`} rotulo="Salvar e publicar" onConfirmar={salvarEPublicar} onCancelar={cancelarConfirmacao} />
    ) : (
      <>
        <AcaoPrincipal
          tom="sucesso"
          titulo={salvando ? "Salvando…" : "Salvar e publicar"}
          apoio="Gera o link do cliente"
          icone={ICONES.enviar}
          disabled={salvando || bloqueadoPorConfirmacao || ocupadaEntrega || !contextoValidado}
          aria-busy={salvando ? "true" : undefined}
          onClick={() => setConfirmando("salvar_publicar")}
        />
        <VFButton disabled={salvando || bloqueadoPorConfirmacao || !contextoValidado} onClick={() => f.salvar()}>
          Salvar como rascunho
        </VFButton>
        <p className="vf-fin-mesa-painel__nota">
          {bloqueadoPorConfirmacao
            ? motivoBloqueio
            : "Publicar gera um link público sem senha e sem validade."}
        </p>
      </>
    );
  } else if (entrega && !entrega.publicado) {
    rodape = confirmando === "publicar" ? (
      <Confirmacao texto={`Publicar ${periodoLabel}? Gera um link público sem senha.`} rotulo="Publicar" onConfirmar={publicar} onCancelar={cancelarConfirmacao} />
    ) : (
      <>
        <AcaoPrincipal
          tom="sucesso"
          titulo={ocupadaEntrega ? "Enviando…" : "Publicar"}
          apoio="Gera o link do cliente"
          icone={ICONES.enviar}
          disabled={ocupadaEntrega || apresentacaoAlterada || !contextoValidado}
          onClick={() => setConfirmando("publicar")}
        />
        <VFButton onClick={() => setDrawer("entrega")}>Editar apresentação</VFButton>
        {f.estado === "salvo" && <p className="vf-fin-mesa-painel__nota" role="status">Entrega salva como rascunho.</p>}
      </>
    );
  } else if (entrega?.publicado) {
    rodape = (
      <>
        <AcaoPrincipal
          titulo={copiado ? "Link copiado" : "Copiar link"}
          apoio="Link do cliente ativo"
          icone={ICONES.link}
          onClick={copiarLink}
        />
        <div className="vf-cluster">
          <VFButton variant="ghost" size="sm" href={linkPublico(entrega.token_publico)} target="_blank" rel="noreferrer">
            Abrir link
          </VFButton>
          <VFButton size="sm" onClick={() => setDrawer("entrega")}>
            Apresentação e link
          </VFButton>
        </div>
      </>
    );
  } else if (f.validacao.ok) {
    rodape = (
      <AcaoPrincipal
        titulo="Processar fechamento"
        apoio={
          shopeeApi
            ? f.origemShopee === "salva"
              ? "Usa a extração gravada · sem consultar a Shopee"
              : "Conta autorizada · extrai o mês na API Shopee"
            : modoApi ? "Vendas sincronizadas e pronta para processar" : "Base e planilhas prontas"
        }
        icone={ICONES.processar}
        disabled={!contextoValidado}
        onClick={f.processar}
      />
    );
  } else if (shopeeApi) {
    rodape = (
      <>
        <AcaoPrincipal titulo="Ver a conta na API Shopee" apoio="Autorização e base de custos" icone={ICONES.arquivo} onClick={abrirPreparar} />
        <p className="vf-fin-mesa-painel__nota">{f.validacao.itens[0]?.mensagem}</p>
      </>
    );
  } else if (modoApi) {
    rodape = (
      <>
        <AcaoPrincipal titulo="Preparar vendas" apoio="Sincronize o mês pela API do Mercado Livre" icone={ICONES.arquivo} onClick={abrirPreparar} />
        <p className="vf-fin-mesa-painel__nota">
          Falta {qtd(f.validacao.itens.length, "item obrigatório", "itens obrigatórios")} para processar.
        </p>
      </>
    );
  } else {
    rodape = (
      <>
        <AcaoPrincipal titulo="Enviar planilha de vendas" apoio={`Relatório do ${canal || "marketplace"} do período`} icone={ICONES.arquivo} onClick={abrirPreparar} />
        <p className="vf-fin-mesa-painel__nota">
          Falta {qtd(f.validacao.itens.length, "item obrigatório", "itens obrigatórios")} para processar.
        </p>
      </>
    );
  }

  // ── Coluna da esquerda ──────────────────────────────────────────────
  const comp = f.competencia || {};
  const origemDestaque = p
    ? [
        modoApi ? "vendas: API do Mercado Livre" : null,
        rotuloModo(p.summary),
        (p.costsSource === "base" || p.costsSource === "sync") && p.costsBase
          ? `custos: base ${p.costsBase.nome || p.costsBase.slug}${p.costsSource === "sync" ? " (do sync)" : ""}`
          : p.costsSource === "upload" ? "custos: planilha enviada" : null,
      ].filter(Boolean).join(" · ") || null
    : salvoSemProcessar
      ? `Fechamento salvo em ${formatarDataHora(entrega.created_at)}${entrega.publicado ? ` · publicado em ${formatarDataHora(entrega.published_at)}` : ""}. Processe de novo para atualizar.`
      : null;

  const versaoAberta = versaoVista ? (versoesShopee.dados?.versoes || []).find((v) => v.id === versaoVista) || null : null;
  const versaoVigente = (versoesShopee.dados?.versoes || []).find((v) => v.vigente) || null;
  const bannerVersaoAnterior =
    versaoVista && pSalvoShopee ? (
      <VFBanner
        tone={restauro.estado === "legado" ? "danger" : "info"}
        role="status"
        title={`Você está vendo a v${versaoAberta?.numero ?? "?"}${versaoAberta ? `, salva por ${versaoAberta.criadoPor?.nome || "—"} em ${formatarDataHora(versaoAberta.criadoEm)}` : ""}`}
        actions={
          restauro.estado === "legado" ? (
            <>
              <VFButton variant="danger" size="sm" onClick={() => restaurarVersao({ confirmarLegado: true })}>
                Substituir rascunho legado
              </VFButton>
              <VFButton variant="ghost" size="sm" onClick={() => setRestauro({ estado: "idle", erro: null, legado: null, confirmou: false })}>
                Cancelar
              </VFButton>
            </>
          ) : (
            <>
              <VFButton size="sm" disabled={restauro.estado === "salvando"} aria-busy={restauro.estado === "salvando" ? "true" : undefined} onClick={() => restaurarVersao()}>
                {restauro.estado === "salvando" ? "Restaurando…" : "Tornar esta a versão vigente"}
              </VFButton>
              <VFButton variant="ghost" size="sm" onClick={() => setVersaoVista(null)}>
                Voltar à versão vigente
              </VFButton>
            </>
          )
        }
      >
        {restauro.estado === "legado" ? (
          <>
            O fechamento salvo hoje é um rascunho legado (planilha){restauro.legado ? `, de ${rotuloEntregaAtual(restauro.legado)}` : ""}. Torná-la vigente substitui esse
            rascunho; o conteúdo dele fica guardado no histórico de revisões da entrega.
          </>
        ) : (
          <>
            Números desta versão, com os custos congelados nela — sem consultar a Shopee.
            {versaoVigente ? ` A versão vigente é a v${versaoVigente.numero}.` : " Esta competência não tem versão vigente da API."}
            {restauro.erro ? <span className="vf-status is-danger" role="alert"> {restauro.erro}</span> : null}
          </>
        )}
      </VFBanner>
    ) : null;
  // Simulador (E3): só sobre uma versão salva — a aberta, ou a recém-salva (calculoParaSimular, acima).
  const versaoSimulada = calculoParaSimular ? (versoesShopee.dados?.versoes || []).find((v) => v.id === calculoParaSimular) || null : null;
  const rotuloVersaoSimulada = [
    versaoSimulada ? `v${versaoSimulada.numero}${versaoSimulada.vigente ? " (vigente)" : ""}` : null,
    visaoShopee === "vendas_validas" ? "Vendas válidas (projetado)" : null,
  ].filter(Boolean).join(" · ");
  // Custos na base oficial: a partir do resultado Shopee em tela (produtos vendidos).
  const custosDisponiveis = shopeeApi && !!pv?.detailedRows?.length && !!f.statusShopee.base?.vinculada;
  // (sem hook: este trecho vem depois de retornos antecipados da mesa)
  const semCustoShopee = custosDisponiveis ? pend.produtos : 0;
  const barraVersao =
    shopeeApi && (versoesShopee.dados?.versoes?.length || entregaAtualShopee || pv) ? (
      <BarraVersaoShopee
        versoes={versoesShopee.dados}
        calculoAbertoId={!p ? calculoAbertoId : null}
        processadoNaoSalvo={!!p && f.estado !== "salvo"}
        onAbrirVersoes={() => setDrawer("versoes")}
        compacta
      >
        {pv?.extracao?.id && (
          <SeletorVisao
            valor={visaoShopee}
            valores={{ [visaoShopee]: pv?.summary?.finalResult, ...(outraVisaoValida ? { [outraVisao]: outraVisaoValida.finalResult } : {}) }}
            desabilitado={trocandoVisao || processando || salvando}
            onTrocar={trocarVisaoShopee}
          />
        )}
        {pv && (
          <span className={`vf-status ${visaoShopee === "vendas_validas" ? "is-warning" : !p ? "is-success" : "is-info"}`}>
            {visaoShopee === "vendas_validas" ? "Projeção" : !p ? "Salvo" : "Não salvo"}
          </span>
        )}
      </BarraVersaoShopee>
    ) : null;

  const nVersoesShopee = versoesShopee.dados?.versoes?.length ?? 0;
  const ferramentasShopee = shopeeApi
    ? [
        onAbrirBiblioteca
          ? {
              id: "biblioteca",
              titulo: "Biblioteca financeira",
              apoio: "Fechamentos, versões e cenários salvos",
              onClick: onAbrirBiblioteca,
            }
          : null,
        {
          id: "custos",
          titulo: "Gestão de custos",
          apoio: semCustoShopee ? `${semCustoShopee} produto(s) sem custo neste fechamento` : "Base oficial de custos da operação",
          tom: custosDisponiveis ? (semCustoShopee ? "warning" : "success") : null,
          disabled: !custosDisponiveis,
          motivo: !f.statusShopee.base?.vinculada ? "Sem base de custos vinculada" : "Disponível com o resultado em tela",
          onClick: () => {
            setRecalculoAposCustos(null);
            setDrawer("custos");
          },
        },
        {
          id: "simular",
          titulo: modoSim ? "Sair do modo simulação" : "Modo simulação",
          apoio: modoSim ? "Volta aos números da versão" : "Ads, FULL, alíquota, custos e despesas sobre a versão salva",
          tom: modoSim ? "warning" : null,
          disabled: !calculoParaSimular,
          motivo: "Salve o fechamento para simular sobre a versão",
          onClick: () => setModoSim((v) => !v),
        },
        {
          id: "versoes",
          titulo: `Versões e comparações${nVersoesShopee ? ` (${nVersoesShopee})` : ""}`,
          apoio: nVersoesShopee ? "Abrir e comparar o que mudou entre salvos" : "Nenhuma versão salva ainda",
          onClick: () => setDrawer("versoes"),
        },
        {
          id: "preparar",
          titulo: "Preparar / recalcular",
          apoio: "Conta na API, extração gravada, base atual e ajustes",
          disabled: processando || salvando,
          onClick: abrirPreparar,
        },
        {
          id: "exportar",
          icone: "exportar",
          titulo: baixandoExcel ? "Gerando Excel…" : "Exportação",
          apoio: "Excel do fechamento, pedido a pedido",
          disabled: !podeBaixarExcel || baixandoExcel,
          motivo: "Processe ou abra um fechamento para exportar",
          onClick: baixarPlanilha,
        },
      ].filter(Boolean)
    : [];

  // Entrada Shopee: a próxima ação e o menu de ações da faixa de contexto.
  // Nenhuma ação extrai sozinha: "Sincronizar" abre o preparo com a nova
  // extração escolhida; a extração só acontece ao confirmar.
  // Contexto ainda não validado (troca de conta/cliente/competência): nenhuma
  // ação de processar, recalcular ou sincronizar (auditoria 17/12/2026).
  const proximaShopee = !shopeeApi || processando || salvando || !contextoValidado
    ? null
    : pv && !(p && f.estado !== "salvo")
      ? { rotulo: "Recalcular com a base atual", dica: "Mesmas vendas gravadas, custos de agora — sem consultar a Shopee", onClick: recalcularComBaseAtual }
      : !pv && entrega
        ? { rotulo: "Gerar nova versão pela API", dica: "Abre o preparo; o documento atual e o link continuam até você salvar a nova versão", onClick: abrirPreparar }
      : !pv && f.validacao.ok
        ? { rotulo: f.origemShopee === "salva" ? "Calcular com a extração gravada" : "Extrair e processar", dica: f.origemShopee === "salva" ? "Não consulta a Shopee" : "Extrai o mês na API Shopee (alguns minutos)", onClick: f.processar }
        : !pv
          ? { rotulo: "Configurar", onClick: abrirPreparar }
          : null;
  const acoesContextoShopee = shopeeApi
    ? [
        {
          id: "sincronizar",
          rotulo: "Sincronizar com a Shopee",
          dica: "Abre o preparo com nova extração; nada é extraído até você confirmar",
          disabled: !shopeeApta || processando || salvando || !contextoValidado,
          motivo: !contextoValidado ? "Aguarde: a conta e a competência ainda estão carregando" : "Conta sem autorização para extrair",
          onClick: () => {
            f.definirOrigemShopee("shopee");
            abrirPreparar();
          },
        },
        {
          id: "extracao",
          rotulo: "Usar extração existente",
          dica: f.ultimaExtracaoShopee ? `Gravada em ${formatarDataHora(f.ultimaExtracaoShopee.extraidoEm)} · não consulta a Shopee` : "Sem extração gravada neste mês",
          disabled: !f.ultimaExtracaoShopee || processando || salvando || !contextoValidado,
          motivo: !contextoValidado ? "Aguarde: a conta e a competência ainda estão carregando" : "Sem extração gravada neste mês",
          onClick: () => {
            f.definirOrigemShopee("salva");
            abrirPreparar();
          },
        },
        {
          id: "recalcular",
          rotulo: "Recalcular com a base atual",
          dica: "Mesmas vendas, custos de agora",
          disabled: !pv || processando || salvando || !contextoValidado,
          motivo: "Abra ou processe um fechamento primeiro",
          onClick: recalcularComBaseAtual,
        },
        { id: "configurar", rotulo: "Configurar", dica: "Conta, extração, ajustes e importação legada", disabled: processando || salvando, onClick: abrirPreparar },
        onAbrirBiblioteca ? { id: "biblioteca", rotulo: "Biblioteca financeira", dica: "Fechamentos, versões e cenários", onClick: onAbrirBiblioteca } : null,
      ]
    : [];

  let conteudo;
  if ((p && shopeeApi) || pSalvoShopee) {
    conteudo = (
      <>
        {bannerVersaoAnterior}
        {trocandoVisao && <p className="vf-field__hint" role="status">Carregando visão financeira…</p>}
        {erroVisao && <p className="vf-status is-danger" role="alert">{erroVisao}</p>}
        {modoSim && calculoParaSimular ? (
          <BarraSimulacao
            sim={sim}
            versaoRotulo={rotuloVersaoSimulada || null}
            nProdutos={sim.dados?.referencia?.produtos?.length || 0}
            onAbrirProdutos={() => setModalSim(true)}
            onAbrirPrecos={() => setDrawer("precos")}
            onSair={() => setModoSim(false)}
          />
        ) : null}
        <ResultadoShopeeApi
          key={visaoShopee}
          processamento={pv}
          periodoLabel={periodoLabel}
          salvoEm={!p ? pSalvoShopee?.calculo?.criadoEm || entrega?.created_at || null : null}
          outraVisao={outraVisaoValida}
          abaDetalhe={abaDetalheShopee}
          onAbaDetalhe={setAbaDetalheShopee}
          simulacao={
            modoSim && sim.simulado
              ? sim.verOriginal
                ? { modelo: { ...sim.original, origem: { ...(sim.original?.origem || {}), rotulo: "Original da versão" } }, original: null }
                : { modelo: sim.simulado, original: sim.original }
              : null
          }
        />
      </>
    );
  } else if (!p && (calculoSalvoId || versaoVista) && calculoSalvo.carregando) {
    conteudo = (
      <div className="vf-card vf-fin-mesa-vazio" aria-busy="true">
        <div className="vf-skeleton vf-skeleton--title" />
        <div className="vf-skeleton vf-skeleton--row" />
        <div className="vf-skeleton vf-skeleton--row" />
      </div>
    );
  } else if (!p && (calculoSalvoId || versaoVista) && calculoSalvo.erro) {
    // O cálculo gravado não abriu (motor que não reproduz, conta fora do
    // piloto…): os números que valem são os gravados na entrega.
    conteudo = (
      <div className="vf-card vf-fin-mesa-vazio is-legado">
        <h3 className="vf-fin-mesa__titulo">Fechamento salvo de {periodoLabel} (API Shopee)</h3>
        <p className="vf-field__hint" role="status">
          O detalhamento não abriu: {calculoSalvo.erro.message || "erro ao reabrir o cálculo"}. Os números abaixo são os gravados no fechamento.
        </p>
        {resultadoSalvo ? <ResultadoTab resultado={resultadoSalvo} periodoLabel={periodoLabel} /> : null}
      </div>
    );
    if (f.marketplace === "shopee") {
      conteudo = (
        <ResultadoLegado
          summary={salvo.summary || null}
          composicao={resultadoSalvo?.dados?.composicao || null}
          periodoLabel={periodoLabel}
          origemTexto={origemDestaque}
          onNovaVersaoApi={null /* a faixa de contexto já oferece "Gerar nova versão pela API" */}
          aviso={
            <p className="vf-field__hint" role="status">
              O detalhamento não abriu: {calculoSalvo.erro.message || "erro ao reabrir o cálculo"} Os números abaixo são os gravados no fechamento.
            </p>
          }
        />
      );
    }
  } else if (summary && f.marketplace === "shopee") {
    // Shopee: fechamento por planilha (motor anterior), na apresentação atual.
    conteudo = (
      <ResultadoLegado
        summary={summary}
        periodoLabel={periodoLabel}
        origemTexto={origemDestaque}
        onNovaVersaoApi={null /* a faixa de contexto já oferece "Gerar nova versão pela API" */}
        onBaixarPlanilha={p?.excelBase64 ? baixarPlanilha : null}
        onDetalhes={() => setDrawer("detalhes")}
        aviso={
          pend.produtos > 0 ? (
            <div className="vf-fin-mesa-aviso" role="status" data-testid="aviso-pendencias">
              <span className="vf-fin-mesa-aviso__texto">
                <strong>{qtd(pend.produtos, "produto sem custo confiável", "produtos sem custo confiável")}</strong>
                {pend.receitaSemCusto !== null && pend.receitaSemCusto > 0 ? ` · ${formatarMoeda(pend.receitaSemCusto)} de receita fora da LC` : ""}
              </span>
              <VFButton size="sm" onClick={verPendencias}>
                {p ? "Ver e corrigir" : "Ver produtos"}
              </VFButton>
            </div>
          ) : null
        }
      />
    );
  } else if (summary) {
    conteudo = (
      <>
        <ResultadoDestaque summary={summary} periodoLabel={periodoLabel} origem={origemDestaque} />
        {pend.produtos > 0 && (
          <div className="vf-fin-mesa-aviso" role="status" data-testid="aviso-pendencias">
            <span className="vf-fin-mesa-aviso__texto">
              <strong>{qtd(pend.produtos, "produto sem custo confiável", "produtos sem custo confiável")}</strong>
              {pend.receitaSemCusto !== null && pend.receitaSemCusto > 0 ? ` · ${formatarMoeda(pend.receitaSemCusto)} de receita fora da LC` : ""}
            </span>
            <VFButton size="sm" onClick={verPendencias}>
              {p ? "Ver e corrigir" : "Ver produtos"}
            </VFButton>
          </div>
        )}
        <ReceitaAoResultado
          summary={summary}
          onBaixarPlanilha={p?.excelBase64 ? baixarPlanilha : null}
          onDetalhes={() => setDrawer("detalhes")}
        />
      </>
    );
  } else if ((salvoSemProcessar && salvo.carregando) || (carregandoLeitura && !entrega)) {
    conteudo = (
      <div className="vf-card vf-fin-mesa-vazio" aria-busy="true">
        <div className="vf-skeleton vf-skeleton--title" />
        <div className="vf-skeleton vf-skeleton--row" />
        <div className="vf-skeleton vf-skeleton--row" />
      </div>
    );
  } else if ((salvoSemProcessar || temLeituraSalva) && f.marketplace === "shopee") {
    // Shopee sem summary gravado: a composição da leitura, na apresentação atual.
    conteudo = (
      <ResultadoLegado
        composicao={
          salvo.cards?.length
            ? // Mesma regra do servidor (extrairComposicaoDoFechamento): só o que o documento gravou.
              salvo.cards.map((c) => ({ chave: c.chave || c.label || null, rotulo: c.label || c.titulo || null, valor: c.valor ?? null, disponivel: c.valor != null }))
            : resultadoSalvo?.dados?.composicao || null
        }
        periodoLabel={periodoLabel}
        origemTexto={[origemDestaque, resultadoSalvo?.origemClientLevel ? `operação não registrada — ${resultadoSalvo.origemClientLevel.motivo}` : null].filter(Boolean).join(" · ") || null}
        onNovaVersaoApi={null /* a faixa de contexto já oferece "Gerar nova versão pela API" */}
      />
    );
  } else if (salvoSemProcessar || temLeituraSalva) {
    // Sem summary gravado (entrega legada) ou fechamento só do cliente
    // (operação não registrada): a composição que a leitura devolveu.
    conteudo = (
      <div className="vf-card vf-fin-mesa-vazio is-legado">
        <h3 className="vf-fin-mesa__titulo">Fechamento salvo de {periodoLabel}</h3>
        {origemDestaque && <p className="vf-fin-mesa__descricao">{origemDestaque}</p>}
        {resultadoSalvo?.origemClientLevel && (
          <p className="vf-field__hint">Fechamento legado · operação não registrada — {resultadoSalvo.origemClientLevel.motivo}</p>
        )}
        {resultadoSalvo?.ambiguidade && (
          <p className="vf-field__hint">
            {resultadoSalvo.ambiguidade.total} fechamentos gravados para esta competência; exibindo o #{resultadoSalvo.ambiguidade.escolhidoId}.
          </p>
        )}
        {resultadoSalvo ? <ResultadoTab resultado={resultadoSalvo} periodoLabel={periodoLabel} /> : <p className="vf-field__hint">{salvo.erro || "Composição indisponível."}</p>}
      </div>
    );
  } else {
    const baseCobre = f.base.status === "encontrada" && !f.usarUploadDeCustos;
    let texto;
    if (shopeeApi) {
      texto = f.origemShopee === "salva" && f.ultimaExtracaoShopee
        ? `A extração deste mês já está gravada (${formatarDataHora(f.ultimaExtracaoShopee.extraidoEm)}): processar calcula com a base de custos atual, sem consultar a Shopee.`
        : shopeeApta
          ? "A conta está autorizada na API Shopee: processar extrai os pedidos do mês (somente leitura), grava a extração e calcula o fechamento. Sem upload de planilha."
          : "Verifique a autorização da conta na API Shopee em Preparar fechamento.";
    } else if (modoApi) {
      texto = sincronizadoApi
        ? "As vendas do mês já estão sincronizadas da API do Mercado Livre: falta só processar."
        : "Sincronize as vendas do mês pela API do Mercado Livre e depois processe.";
      if (custosApi.baseConhecida && !custosApi.temBase && !f.usarUploadDeCustos) {
        texto += " Esta conta não tem base de custos: sem custos, o lucro não é calculado — envie a planilha de custos em Preparar fechamento.";
      }
    } else {
      texto = baseCobre
        ? "A base de custos já está vinculada, então só falta a planilha de vendas do mês."
        : "Envie a planilha de vendas e a de custos do mês para processar.";
    }
    conteudo = (
      <div className="vf-card vf-fin-mesa-vazio">
        <h3 className="vf-fin-mesa-vazio__titulo">{periodoLabel} ainda não foi fechado</h3>
        <p className="vf-fin-mesa-vazio__texto">Siga as etapas do painel. {texto}</p>
        {avisoSemVinculo}
      </div>
    );
  }

  // Sem summary (nada processado, entrega legada ou nenhum fechamento), a
  // conciliação Mercado Pago da competência continua à vista — com summary,
  // ela mora em "Detalhes".
  const conciliacaoAvulsa = !summary && f.marketplace === "meli" && conciliacao ? (
    <details className="vf-fin-disclosure">
      <summary>Conciliação Mercado Pago (Central de Vendas)</summary>
      <ConciliacaoTab conciliacao={conciliacao} />
    </details>
  ) : null;

  return (
    <ComposicaoProvider clienteSlug={clienteSlug} clienteContaId={clienteContaId} periodo={periodo} processamento={shopeeApi || pSalvoShopee ? pv : null}>
    <div className={`vf-fin-mesa${shopeeApi ? " vf-fin-mesa--compacta vf-fin-mesa--shopee-v3" : ""}`}>
      <div className="vf-fin-mesa__topo">
        <div className={`vf-fin-mesa__principal${processando && p ? " is-atualizando" : ""}`} aria-busy={processando ? "true" : undefined}>
          {f.erro && (
            <VFBanner tone="danger" role="alert" title="Não foi possível concluir">
              {f.erro.mensagem}
            </VFBanner>
          )}
          {shopeeApi && processando && p ? (
            <VFBanner tone="info" role="status" title="Atualizando o fechamento…" data-testid="aviso-atualizando-shopee">
              {f.origemShopee === "shopee" && !f.custosDesatualizados
                ? "Extraindo os pedidos do mês na API Shopee (pode levar alguns minutos). Os números abaixo são do cálculo anterior até a resposta chegar."
                : "Calculando com a base de custos atual. Os números abaixo são do cálculo anterior até a resposta chegar."}
            </VFBanner>
          ) : null}
          {shopeeApi && !processando && p && f.custosDesatualizados ? (
            <VFBanner
              tone="warning"
              role="status"
              title="Custos alterados depois deste cálculo"
              data-testid="aviso-custos-desatualizados"
              actions={
                <VFButton size="sm" variant="primary" disabled={processando || salvando} onClick={recalcularComBaseAtual}>
                  Recalcular com a base atual
                </VFButton>
              }
            >
              Os números abaixo ainda usam os custos anteriores. Recalcule com a base atual (mesmas vendas, sem consultar a Shopee) antes de salvar.
            </VFBanner>
          ) : null}

          {p && f.divergente && (
            <div className="vf-banner is-warning" role="alert">
              <div className="vf-banner__content">
                <p className="vf-banner__title">A competência dos dados não bate com o período em tela</p>
                <p className="vf-banner__description">
                  Você está processando <strong>{rotularCompetencia(comp.periodoSolicitado) || periodoLabel}</strong>, mas os
                  dados enviados correspondem a <strong>{rotularCompetencia(comp.periodoDetectado) || "—"}</strong>
                  {comp.multiplasCompetencias ? " (a planilha tem mais de um mês)" : ""}.
                  {comp.motivo ? ` ${comp.motivo}` : ""}
                </p>
                <label className="vf-cluster vf-fin-mesa-checagem">
                  <input type="checkbox" checked={f.confirmouDivergencia} onChange={f.confirmarDivergencia} />
                  <span className="vf-field__hint">Entendo a divergência e quero salvar este fechamento em {periodoLabel} mesmo assim.</span>
                </label>
              </div>
            </div>
          )}

          {p && f.syncIncompleto && (
            <div className="vf-banner is-warning" role="alert">
              <div className="vf-banner__content">
                <p className="vf-banner__title">Os dados sincronizados não cobrem o mês inteiro</p>
                <p className="vf-banner__description">
                  {p.sync?.coberturaAte ? `A cobertura vai até ${p.sync.coberturaAte.slice(8, 10)}/${p.sync.coberturaAte.slice(5, 7)}. ` : ""}
                  {p.sync?.motivoIncompleto ? `${p.sync.motivoIncompleto} ` : ""}
                  Os números valem só para o período coberto.
                </p>
                <label className="vf-cluster vf-fin-mesa-checagem">
                  <input type="checkbox" checked={f.confirmouSyncIncompleto} onChange={f.confirmarSyncIncompleto} />
                  <span className="vf-field__hint">Entendo que o fechamento está incompleto e quero salvar mesmo assim.</span>
                </label>
              </div>
            </div>
          )}

          {f.duplicidade?.legado && (
            <VFBanner
              tone="danger"
              role="alert"
              title={`${periodoLabel} tem um rascunho legado (planilha) salvo para esta operação`}
              actions={
                <>
                  <VFButton variant="danger" size="sm" disabled={salvando} onClick={f.substituirLegado}>
                    {salvando ? "Substituindo…" : "Substituir rascunho legado"}
                  </VFButton>
                  <VFButton variant="ghost" size="sm" onClick={f.resetar}>
                    Cancelar
                  </VFButton>
                </>
              }
            >
              {f.duplicidade.entregaAtual ? `Criado por ${rotuloEntregaAtual(f.duplicidade.entregaAtual)}. ` : ""}
              Salvar a nova versão substitui o conteúdo desse rascunho; o conteúdo atual fica guardado no histórico de revisões da entrega. As versões salvas pela API
              continuam no histórico.
            </VFBanner>
          )}
          {f.duplicidade && !f.duplicidade.legado && (
            <VFBanner
              tone={f.duplicidade.publicado ? "danger" : "warning"}
              role="alert"
              title={
                f.duplicidade.publicado
                  ? `${periodoLabel} já tem um fechamento PUBLICADO para esta operação`
                  : `${periodoLabel} já tem um fechamento salvo para esta operação`
              }
              actions={
                <>
                  <VFButton variant="danger" size="sm" disabled={salvando} onClick={f.substituir}>
                    {salvando ? "Substituindo…" : shopeeApi ? "Salvar nova versão" : "Substituir"}
                  </VFButton>
                  <VFButton variant="ghost" size="sm" onClick={f.resetar}>
                    Cancelar
                  </VFButton>
                </>
              }
            >
              {f.duplicidade.publicado
                ? "Substituir grava um novo fechamento desta competência. O link que já está com o cliente continua abrindo o fechamento antigo; o novo ganha um link próprio quando for publicado."
                : shopeeApi
                  ? "Salvar grava uma nova versão desta competência; a versão atual continua no histórico de versões."
                  : "Substituir atualiza a entrega existente com o que acabou de ser processado."}
            </VFBanner>
          )}

          {p?.emptySales && (
            <VFBanner tone="info" role="status">
              Planilha válida sem vendas no período.
            </VFBanner>
          )}

          {/* Caixa-preta do fechamento: captura automática no backend. Só avisa
              que já aconteceu — sem dado sensível na tela. */}
          {p?.incidente?.codigo && (
            <div className="vf-cluster vf-fin-incidente" role="status">
              <span className="vf-field__hint">
                Ocorrência de suporte <strong className="vf-mono">{p.incidente.codigo}</strong> — arquivos preservados
                temporariamente para diagnóstico.
              </span>
              <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm" onClick={() => navigator.clipboard?.writeText(p.incidente.codigo)}>
                Copiar código
              </button>
              {ehAdmin() && (
                <a className="vf-btn vf-btn--ghost vf-btn--sm" href={`financeiro-debug.html?incidente=${encodeURIComponent(p.incidente.codigo)}`}>
                  Abrir diagnóstico
                </a>
              )}
            </div>
          )}

          {shopeeApi ? (
            <ContextoShopee
              conta={[conta, canal].filter(Boolean).join(" · ")}
              fatos={fatosDoContextoShopee({ statusShopee: f.statusShopee, ultimaExtracao: f.ultimaExtracaoShopee, processamento: pv })}
              versao={barraVersao}
              principal={proximaShopee}
              acoes={acoesContextoShopee}
            />
          ) : (
            barraVersao
          )}
          {conteudo}
          {conciliacaoAvulsa}
        </div>

        {shopeeApi ? (
          <PainelFerramentas
            titulo={`Fechamento de ${periodoLabel}`}
            subtitulo={`${feitas} de ${etapas.length} etapas concluídas`}
            etapas={etapasDoPainel}
            ferramentas={ferramentasShopee}
          >
            {rodape}
            {erroEntrega && <span className="vf-status is-danger" role="alert">{erroEntrega}</span>}
          </PainelFerramentas>
        ) : (
          <PainelEtapas titulo={`Fechamento de ${periodoLabel}`} subtitulo={`${feitas} de ${etapas.length} etapas concluídas`} etapas={etapasDoPainel}>
            {rodape}
            {erroEntrega && <span className="vf-status is-danger" role="alert">{erroEntrega}</span>}
          </PainelEtapas>
        )}
      </div>

      {linhas.length > 0 && <ProdutosMesa
          linhas={linhas}
          pedido={pedidoProdutos}
          amostra={!pv && !salvo.detailedRowsCompletas}
          clienteSlug={clienteSlug}
          clienteContaId={clienteContaId}
          marketplace={f.marketplace}
          baseDeCustos={baseParaCustoRapido}
          onAbrirPendencias={p ? () => setDrawer("pendencias") : null}
          onReprocessar={p || pSalvoShopee ? recalcularComBaseAtual : null}
          onCustosAlterados={f.marcarCustosAlterados}
          reprocessando={processando}
        />}

      {/* ── Drawers ────────────────────────────────────────────────── */}
      {drawer === "preparar" && (
        <VFDrawer
          title="Preparar fechamento"
          subtitle={[periodoLabel, conta, canal].filter(Boolean).join(" · ")}
          onClose={fecharDrawer}
          footer={
            <>
              <span className="vf-field__hint vf-fin-mesa-drawer__motivo">
                {f.validacao.ok ? "Tudo pronto para processar." : f.validacao.itens[0]?.mensagem}
              </span>
              <VFButton variant="ghost" onClick={fecharDrawer}>
                Cancelar
              </VFButton>
              <VFButton variant="primary" disabled={!f.validacao.ok || processando} aria-busy={processando ? "true" : undefined} onClick={processarAgora}>
                {processando ? "Processando…" : p || salvoSemProcessar
                  ? shopeeApi
                    ? f.origemShopee === "shopee" ? "Atualizar vendas pela Shopee" : "Recalcular com a base atual"
                    : "Reprocessar"
                  : "Processar fechamento"}
              </VFButton>
            </>
          }
        >
          <div className="vf-stack">
            {f.marketplace === "shopee" && !shopeeApi && (
              <VFBanner
                tone="warning"
                role="status"
                title="Importação por planilha (legado)"
                actions={
                  <VFButton size="sm" onClick={() => f.definirFonte("api")}>
                    Voltar para a API Shopee
                  </VFButton>
                }
              >
                Fluxo antigo, mantido para refazer fechamentos de planilha. O padrão da Shopee é a API.
              </VFBanner>
            )}
            {f.marketplace === "meli" && (
              <OrigemVendas
                marketplace={f.marketplace}
                valor={f.fonteVendas}
                onChange={f.definirFonte}
                pendente={f.fonteTrocaPendente}
                onConfirmar={f.confirmarTrocaFonte}
                onCancelar={f.cancelarTrocaFonte}
              />
            )}
            {shopeeApi ? (
              <section className="vf-stack vf-stack--sm">
                <h4 className="vf-fin-mesa__rotulo-grupo">Conta na API Shopee</h4>
                <StatusShopeeApi status={f.statusShopee} aviso={avisoDoCampo(f.validacao, "shopee")} admin={ehAdmin()} />
                <OrigemExtracaoShopee
                  origem={f.origemShopee}
                  ultimaExtracao={f.ultimaExtracaoShopee}
                  podeExtrair={shopeeApta}
                  onChange={f.definirOrigemShopee}
                />
              </section>
            ) : (
            <section className="vf-stack vf-stack--sm">
              <h4 className="vf-fin-mesa__rotulo-grupo">{modoApi ? "Custos" : "Base de custos"}</h4>
              {modoApi ? (
                <CustosModoApi
                  custos={custosApi}
                  usarUpload={f.usarUploadDeCustos}
                  onAlternarUpload={f.alternarUploadDeCustos}
                  arquivo={f.arquivos.costs}
                  onArquivo={(file) => f.setArquivo("costs", file)}
                  aviso={avisoDoCampo(f.validacao, "costs")}
                  clienteNome={clienteNome || clienteSlug}
                  contaNome={conta}
                />
              ) : (
                <BaseCustosStatus
                  base={f.base}
                  marketplace={f.marketplace}
                  clienteNome={clienteNome}
                  usarUploadDeCustos={f.usarUploadDeCustos}
                  onAlternarUpload={f.alternarUploadDeCustos}
                />
              )}
            </section>
            )}
            {shopeeApi ? null : modoApi ? (
              <section className="vf-stack vf-stack--sm">
                <h4 className="vf-fin-mesa__rotulo-grupo">Vendas do período</h4>
                <SincronizacaoVendas
                  statusApi={f.statusApi}
                  sincronizacao={f.sincronizacao}
                  periodoLabel={periodoLabel}
                  admin={ehAdmin()}
                />
                {avisoDoCampo(f.validacao, "sync") && (
                  <p className="vf-field__hint" role="status">{avisoDoCampo(f.validacao, "sync")}</p>
                )}
              </section>
            ) : (
            <section className="vf-stack vf-stack--sm">
              <h4 className="vf-fin-mesa__rotulo-grupo">Arquivos</h4>
              <FechamentoFileCard
                rotulo={f.marketplace === "shopee" ? "Planilha de vendas / Performance" : "Planilha de vendas"}
                obrigatoriedade="obrigatorio"
                descricao={
                  f.marketplace === "shopee"
                    ? "Performance por produto/variação — a base das vendas pagas do período."
                    : "Relatório de vendas do período."
                }
                file={f.arquivos.sales}
                aviso={avisoDoCampo(f.validacao, "sales")}
                onPick={(file) => f.setArquivo("sales", file)}
              />
              {f.custosObrigatorios && (
                <FechamentoFileCard
                  rotulo="Planilha de custos"
                  obrigatoriedade="obrigatorio"
                  descricao="Custo e imposto por produto/variação."
                  file={f.arquivos.costs}
                  aviso={avisoDoCampo(f.validacao, "costs")}
                  onPick={(file) => f.setArquivo("costs", file)}
                />
              )}
              {f.marketplace === "shopee" && (
                <FechamentoFileCard
                  rotulo="Order.all (Shopee)"
                  obrigatoriedade="recomendado"
                  descricao="Usado para conciliação financeira e identificação dos pedidos — melhora a qualidade do fechamento."
                  file={f.arquivos.ordersAll}
                  onPick={(file) => f.setArquivo("ordersAll", file)}
                />
              )}
            </section>
            )}
            <section className="vf-stack vf-stack--sm">
              <h4 className="vf-fin-mesa__rotulo-grupo">Ajustes do período</h4>
              <FechamentoAjustes
                marketplace={f.marketplace}
                ajustes={f.ajustes}
                onAjuste={f.setAjuste}
                ads={f.ads}
                adsOrigem={f.adsOrigem}
                onUsarAdsDaApi={f.usarAdsDaApi}
                full={f.full}
                fullOrigem={f.fullOrigem}
                onUsarFullDaApi={f.usarFullDaApi}
              />
              {shopeeApi && (
                <p className="vf-field__hint">
                  Despesas opcionais: campo vazio ou zero não é descontado. Afiliados automáticos (AMS) e
                  recarga de Ads já vêm descontados no repasse da Shopee: aqui entram só despesas complementares.
                </p>
              )}
            </section>
            {f.marketplace === "shopee" ? (
              <details className="vf-fin-legado-planilha" open={!shopeeApi || !!f.fonteTrocaPendente} data-testid="legado-planilha">
                <summary>Importação por planilha (legado)</summary>
                <p className="vf-field__hint">
                  Para refazer um fechamento antigo com Performance + Order.all. Os fechamentos novos usam a API Shopee.
                </p>
                <OrigemVendas
                  marketplace={f.marketplace}
                  valor={f.fonteVendas}
                  onChange={f.definirFonte}
                  pendente={f.fonteTrocaPendente}
                  onConfirmar={f.confirmarTrocaFonte}
                  onCancelar={f.cancelarTrocaFonte}
                />
                <p className="vf-field__hint">
                  O motor antigo continua no <a href={legado}>Financeiro (legado) →</a>
                </p>
              </details>
            ) : (
              <p className="vf-field__hint">
                Processar pelo motor antigo continua possível no <a href={legado}>Financeiro (legado) →</a>
              </p>
            )}
          </div>
        </VFDrawer>
      )}

      {drawer === "custos" && pv && (
        <PainelCustosShopee
          processamento={pv}
          clienteSlug={clienteSlug}
          clienteContaId={clienteContaId}
          periodo={periodo}
          reprocessando={processando}
          onCustosGravados={recalcularAposGravarCustos}
          recalculo={recalculoAposCustos}
          onRecalcular={() => {
            setDrawer(null);
            setVersaoVista(null);
            recalcularComBaseAtual();
          }}
          onClose={fecharDrawer}
        />
      )}

      {modalSim && modoSim && sim.dados ? <ModalProdutosSimulacao sim={sim} onClose={() => setModalSim(false)} /> : null}

      {drawer === "simular" && calculoParaSimular && (
        <PainelSimuladorShopee
          clienteSlug={clienteSlug}
          clienteContaId={clienteContaId}
          periodo={periodo}
          calculoId={calculoParaSimular}
          versaoRotulo={rotuloVersaoSimulada || null}
          onClose={fecharDrawer}
        />
      )}

      {drawer === "precos" && calculoParaSimular && (
        <PainelPrecosShopee
          clienteSlug={clienteSlug}
          clienteContaId={clienteContaId}
          periodo={periodo}
          calculoId={calculoParaSimular}
          versaoRotulo={rotuloVersaoSimulada || null}
          onClose={fecharDrawer}
        />
      )}

      {drawer === "versoes" && (
        <PainelVersoesShopee
          versoes={versoesShopee.dados}
          carregando={versoesShopee.carregando}
          erro={versoesShopee.erro}
          periodoLabel={periodoLabel}
          clienteSlug={clienteSlug}
          clienteContaId={clienteContaId}
          periodo={periodo}
          calculoAbertoId={!p ? calculoAbertoId : null}
          avisoDescartar={!!p && f.estado !== "salvo"}
          onAbrir={(v) => {
            if (p) f.resetar();
            setVersaoVista(v.id === calculoVigenteId ? null : v.id);
            setDrawer(null);
          }}
          onClose={fecharDrawer}
        />
      )}

      {drawer === "pendencias" && p && (
        <VFDrawer title="Pendências de custo" subtitle={`${periodoLabel} · corrija na base e reprocesse`} size="lg" onClose={fecharDrawer}>
          <PendenciasCusto
            linhas={linhasMemoria}
            processamento={p}
            marketplace={f.marketplace}
            contexto={{ cliente: clienteNome, clienteSlug, conta, competencia: periodo }}
            base={f.base.status === "encontrada" ? f.base.base : null}
            onReprocessar={() => {
              setDrawer(null);
              recalcularComBaseAtual();
            }}
            onCustosAlterados={f.marcarCustosAlterados}
            reprocessando={processando}
          />
        </VFDrawer>
      )}

      {drawer === "detalhes" && summary && (
        <VFDrawer title="Detalhes do fechamento" subtitle={periodoLabel} size="lg" onClose={fecharDrawer}>
          <DetalhesFechamento
            processamento={p || { summary, unmatchedIds: salvo.unmatchedIds, unmatchedCosts: [], competencia: null }}
            marketplace={f.marketplace}
            conciliacao={conciliacao}
          />
        </VFDrawer>
      )}

      {drawer === "entrega" && entrega && (
        <VFDrawer title="Entrega para o cliente" subtitle={periodoLabel} size="lg" onClose={fecharEntrega}>
          <EntregaPainel
            entrega={entrega}
            entregas={entregas}
            clienteNome={clienteNome}
            marketplace={f.marketplace}
            contaNome={contaNome}
            clienteContaId={clienteContaId}
            periodo={periodo}
            periodoLabel={periodoLabel}
            onAlterado={setApresentacaoAlterada}
            rascunho={
              rascunhoEntrega && entrega && Number(rascunhoEntrega.entregaId) === Number(entrega.id)
                ? rascunhoEntrega
                : null
            }
            onRascunhoAplicado={onRascunhoAplicado}
          />
        </VFDrawer>
      )}
    </div>
    </ComposicaoProvider>
  );
}
