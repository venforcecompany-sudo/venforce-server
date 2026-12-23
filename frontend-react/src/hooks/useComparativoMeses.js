// frontend-react/src/hooks/useComparativoMeses.js
//
// Estado do drawer "Comparar meses" (dados + análise da IA). Mesmo padrão de
// chave/sequência/abort de useFinanceiro.js: o que é devolvido pertence ao
// contexto em tela já no render da troca. O hook vive em FinanceiroPage para
// fechar/reabrir o drawer sem perder a análise editada.

import { useCallback, useEffect, useRef, useState } from "react";
import { obterComparativoMeses, gerarAnaliseComparativo } from "../services/comparativoMesesApi.js";
import { ApiError } from "../services/apiClient.js";
import {
  MESES_PADRAO,
  MESES_VALIDOS,
  analiseTemConteudo,
  analiseVazia,
  clonarAnalise,
  mesmasAnalises,
  mensagemDoErroApi,
  normalizarAnalise,
} from "../utils/financeiro/comparativoMeses.js";

function normalizarErro(err, padrao) {
  if (err instanceof ApiError) {
    return {
      codigo: err.codigo,
      mensagem: mensagemDoErroApi(err, padrao),
      status: err.status,
    };
  }
  return { codigo: "desconhecido", mensagem: err?.message || padrao, status: 0 };
}

export function chaveDoComparativo({ clienteSlug, clienteContaId, periodo, meses }) {
  if (!clienteSlug || !clienteContaId || !periodo) return null;
  const m = MESES_VALIDOS.includes(Number(meses)) ? Number(meses) : MESES_PADRAO;
  return `${clienteSlug}|${clienteContaId}|${periodo}|${m}`;
}

function chaveDoFoco({ clienteSlug, clienteContaId, periodo }) {
  if (!clienteSlug || !clienteContaId || !periodo) return null;
  return `${clienteSlug}|${clienteContaId}|${periodo}`;
}

// A resposta tem de ser do contexto pedido (defesa contra cache/proxy trocado).
function respostaDoContexto(payload, { clienteContaId, periodo, meses }) {
  const ctx = payload?.contexto;
  if (!ctx) return true;
  if (ctx.clienteContaId != null && Number(ctx.clienteContaId) !== Number(clienteContaId)) return false;
  if (ctx.periodo && ctx.periodo !== periodo) return false;
  if (ctx.meses != null && Number(ctx.meses) !== Number(meses)) return false;
  return true;
}

const LEITURA_VAZIA = { chave: null, dados: null, erro: null, carregando: false };

const ANALISE_VAZIA_ESTADO = {
  chave: null,
  dados: null,
  editada: null,
  erro: null,
  gerando: false,
  trechosRetirados: 0,
  geradoEm: null,
  desatualizada: false,
};

const ERRO_CONTEXTO = {
  codigo: "contexto_divergente",
  mensagem: "A resposta não corresponde à conta e competência em tela. Recarregue a página.",
  status: 0,
};

export function useComparativoMeses({ clienteSlug, clienteContaId, marketplace, periodo, aberto = false } = {}) {
  const [meses, setMesesEstado] = useState(MESES_PADRAO);
  const [nonce, setNonce] = useState(0);
  const [leitura, setLeitura] = useState(LEITURA_VAZIA);
  const [focoEstado, setFocoEstado] = useState({ chave: null, valor: "" });
  const [analiseEstado, setAnaliseEstado] = useState(ANALISE_VAZIA_ESTADO);

  const mesesValido = MESES_VALIDOS.includes(Number(meses)) ? Number(meses) : MESES_PADRAO;
  const chave = chaveDoComparativo({ clienteSlug, clienteContaId, periodo, meses: mesesValido });
  const focoKey = chaveDoFoco({ clienteSlug, clienteContaId, periodo });
  const chaveAtualRef = useRef(chave);
  chaveAtualRef.current = chave;
  const focoKeyRef = useRef(focoKey);
  focoKeyRef.current = focoKey;

  const seqRef = useRef(0);
  const abortRef = useRef(null);
  const pedidoRef = useRef({ chave: null, nonce: -1, concluido: false });

  const analiseSeqRef = useRef(0);
  const analiseAbortRef = useRef(null);
  const gerandoRef = useRef(false);

  const setMeses = useCallback((valor) => {
    const n = Number(valor);
    if (!MESES_VALIDOS.includes(n)) return;
    setMesesEstado((atual) => (atual === n ? atual : n));
  }, []);

  const foco = focoKey !== null && focoEstado.chave === focoKey ? focoEstado.valor : "";
  const setFoco = useCallback((valor) => {
    const k = focoKeyRef.current;
    if (k === null) return;
    setFocoEstado({ chave: k, valor: String(valor ?? "").slice(0, 500) });
  }, []);

  useEffect(() => {
    setFocoEstado((atual) => (atual.chave === focoKey ? atual : { chave: focoKey, valor: "" }));
  }, [focoKey]);

  // Dados: só busca com o drawer aberto; troca de chave/desmontagem aborta.
  useEffect(() => {
    if (!chave || !aberto) return undefined;
    const pedido = pedidoRef.current;
    if (pedido.chave === chave && pedido.nonce === nonce && pedido.concluido) return undefined;

    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controlador = new AbortController();
    abortRef.current = controlador;
    pedidoRef.current = { chave, nonce, concluido: false };

    const clienteSlugPedido = clienteSlug;
    const clienteContaIdPedido = clienteContaId;
    const periodoPedido = periodo;
    const mesesPedido = mesesValido;

    setLeitura({ chave, dados: null, erro: null, carregando: true });

    obterComparativoMeses(clienteSlugPedido, {
      clienteContaId: clienteContaIdPedido,
      periodo: periodoPedido,
      meses: mesesPedido,
      signal: controlador.signal,
    })
      .then((payload) => {
        if (seq !== seqRef.current || chaveAtualRef.current !== chave) return;
        if (!respostaDoContexto(payload, { clienteContaId: clienteContaIdPedido, periodo: periodoPedido, meses: mesesPedido })) {
          pedidoRef.current = { chave, nonce, concluido: true };
          setLeitura({ chave, dados: null, erro: ERRO_CONTEXTO, carregando: false });
          return;
        }
        pedidoRef.current = { chave, nonce, concluido: true };
        setLeitura({ chave, dados: payload, erro: null, carregando: false });
      })
      .catch((err) => {
        if (err?.name === "AbortError" || seq !== seqRef.current || chaveAtualRef.current !== chave) return;
        pedidoRef.current = { chave, nonce, concluido: true };
        setLeitura({
          chave,
          dados: null,
          erro: normalizarErro(err, "Não foi possível carregar o comparativo."),
          carregando: false,
        });
      });

    return () => {
      controlador.abort();
      if (pedidoRef.current.chave === chave && pedidoRef.current.nonce === nonce && !pedidoRef.current.concluido) {
        pedidoRef.current = { chave: null, nonce: -1, concluido: false };
      }
    };
    // `chave` resume slug|conta|período|meses; os valores crus só vão no pedido.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, aberto, nonce]);

  // Contexto/chave mudou: análise, edição e erro do anterior são descartados
  // e o pedido em voo é abortado. Fechar o drawer NÃO passa por aqui.
  useEffect(() => {
    analiseSeqRef.current += 1;
    analiseAbortRef.current?.abort();
    analiseAbortRef.current = null;
    gerandoRef.current = false;
    setAnaliseEstado(ANALISE_VAZIA_ESTADO);
  }, [chave]);

  useEffect(
    () => () => {
      seqRef.current += 1;
      abortRef.current?.abort();
      analiseSeqRef.current += 1;
      analiseAbortRef.current?.abort();
    },
    []
  );

  const recarregar = useCallback(() => {
    setLeitura(LEITURA_VAZIA);
    setNonce((n) => n + 1);
  }, []);

  // Salvar um fechamento invalida os dados (próxima abertura busca de novo),
  // sem tocar na análise já editada — que passa a ficar marcada como escrita
  // com números antigos até gerar de novo.
  const invalidarDados = useCallback(() => {
    setLeitura(LEITURA_VAZIA);
    setNonce((n) => n + 1);
    setAnaliseEstado((atual) => {
      if (atual.chave !== chaveAtualRef.current) return atual;
      if (!atual.dados && !atual.editada) return atual;
      return { ...atual, desatualizada: true };
    });
  }, []);

  const gerarAnalise = useCallback(async () => {
    if (!chave) return false;
    if (gerandoRef.current) return false;
    const chavePedido = chave;
    const dadosPedido = leitura.chave === chave ? leitura.dados : null;
    if (!dadosPedido || !(Number(dadosPedido.mesesFechados) >= 2)) return false;

    const seq = ++analiseSeqRef.current;
    analiseAbortRef.current?.abort();
    const controlador = new AbortController();
    analiseAbortRef.current = controlador;
    gerandoRef.current = true;

    const clienteSlugPedido = clienteSlug;
    const clienteContaIdPedido = clienteContaId;
    const periodoPedido = periodo;
    const mesesPedido = mesesValido;
    const focoPedido = foco;

    setAnaliseEstado((atual) => ({
      ...(atual.chave === chavePedido ? atual : ANALISE_VAZIA_ESTADO),
      chave: chavePedido,
      gerando: true,
      erro: null,
    }));

    try {
      const payload = await gerarAnaliseComparativo(clienteSlugPedido, {
        clienteContaId: clienteContaIdPedido,
        periodo: periodoPedido,
        meses: mesesPedido,
        foco: focoPedido,
        signal: controlador.signal,
      });
      if (seq !== analiseSeqRef.current || chaveAtualRef.current !== chavePedido) return false;
      if (!respostaDoContexto(payload, { clienteContaId: clienteContaIdPedido, periodo: periodoPedido, meses: mesesPedido })) {
        setAnaliseEstado((atual) => ({
          ...(atual.chave === chavePedido ? atual : ANALISE_VAZIA_ESTADO),
          chave: chavePedido,
          gerando: false,
          erro: ERRO_CONTEXTO,
        }));
        return false;
      }
      const analise = normalizarAnalise(payload?.analise);
      if (!analiseTemConteudo(analise)) {
        setAnaliseEstado((atual) => ({
          ...(atual.chave === chavePedido ? atual : ANALISE_VAZIA_ESTADO),
          chave: chavePedido,
          gerando: false,
          erro: { codigo: "resposta_vazia", mensagem: "A análise voltou vazia. Tente de novo." },
        }));
        return false;
      }
      const trechos = Number(payload?.trechosRetirados);
      setAnaliseEstado({
        chave: chavePedido,
        dados: analise,
        editada: clonarAnalise(analise),
        erro: null,
        gerando: false,
        trechosRetirados: Number.isFinite(trechos) && trechos > 0 ? trechos : 0,
        geradoEm: payload?.geradoEm || null,
        desatualizada: false,
      });
      return true;
    } catch (err) {
      if (err?.name === "AbortError" || seq !== analiseSeqRef.current || chaveAtualRef.current !== chavePedido) return false;
      setAnaliseEstado((atual) => ({
        ...(atual.chave === chavePedido ? atual : ANALISE_VAZIA_ESTADO),
        chave: chavePedido,
        gerando: false,
        erro: normalizarErro(err, "Não foi possível gerar a análise."),
      }));
      return false;
    } finally {
      if (analiseAbortRef.current === controlador) analiseAbortRef.current = null;
      if (seq === analiseSeqRef.current) gerandoRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, leitura.chave, leitura.dados, clienteSlug, clienteContaId, periodo, mesesValido, foco]);

  const setAnaliseEditada = useCallback((novaOuFn) => {
    setAnaliseEstado((atual) => {
      if (atual.chave !== chaveAtualRef.current || !atual.editada) return atual;
      const nova = typeof novaOuFn === "function" ? novaOuFn(atual.editada) : novaOuFn;
      return { ...atual, editada: normalizarAnalise(nova) };
    });
  }, []);

  const doContexto = chave !== null && leitura.chave === chave;
  const dados = doContexto ? leitura.dados : null;
  const erro = doContexto ? leitura.erro : null;
  const carregando = chave !== null && aberto && (!doContexto || leitura.carregando);
  const contextoValidado = doContexto && !!leitura.dados && !leitura.carregando;

  const doContextoAnalise = chave !== null && analiseEstado.chave === chave;
  const analiseAtiva = doContextoAnalise ? analiseEstado : ANALISE_VAZIA_ESTADO;
  const analise = analiseAtiva.dados;
  const analiseEditada = analiseAtiva.editada;
  const analiseAlterada = !!analiseEditada && !!analise && !mesmasAnalises(analiseEditada, analise);

  return {
    meses: mesesValido,
    setMeses,
    foco,
    setFoco,
    chave,
    dados,
    carregando,
    erro,
    contextoValidado,
    mesesFechados: Number(dados?.mesesFechados ?? 0),
    retrato: dados?.retrato || null,
    recarregar,
    invalidarDados,
    analise,
    analiseEditada,
    setAnaliseEditada,
    analiseAlterada,
    temAnalise: !!analiseEditada && analiseTemConteudo(analiseEditada),
    gerando: analiseAtiva.gerando,
    erroAnalise: analiseAtiva.erro,
    trechosRetirados: analiseAtiva.trechosRetirados,
    geradoEm: analiseAtiva.geradoEm,
    analiseDesatualizada: !!analiseAtiva.desatualizada,
    gerarAnalise,
  };
}
