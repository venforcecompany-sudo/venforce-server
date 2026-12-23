// frontend-react/src/hooks/useEntregaApresentacao.js
//
// A APRESENTAÇÃO de uma entrega salva (destaques, pontos de atenção, plano
// de prioridades e, opcionalmente, o comparativo de meses) — lida do
// payload_json gravado e regravada por PATCH.
//
// Regras:
//  · entrega que já teve link público (token_publico) é HISTÓRICA: o editor
//    fica em leitura e nenhum PATCH de conteúdo é tentado. Se mesmo assim o
//    backend responder 409 ENTREGA_PUBLICADA_IMUTAVEL, a tela diz isso.
//  · rascunho vindo do "Comparar meses": aplicado UMA vez, só depois do
//    carregamento terminar com sucesso, só na mesma entrega e não histórica,
//    sobre o conteúdo local atual (com edições não salvas). Em conflito de
//    comparativo nunca troca sozinho: devolve a pergunta à tela.
//  · troca de entrega (outra competência/conta) descarta o rascunho local.

import { useCallback, useEffect, useRef, useState } from "react";
import { buscarEntrega } from "../services/entregasApi.js";
import { atualizarEntregaFechamento, FechamentoApiError } from "../services/financeiroFechamentoApi.js";
import {
  acrescentarRascunho,
  conteudoDoPayload,
  conteudoParaPayload,
  conteudoVazio,
  mesmoConteudo,
} from "../utils/financeiro/entregaConteudo.js";

export function useEntregaApresentacao({
  entregaId,
  imutavel = false,
  identidade = {},
  rascunho = null,
  onRascunhoAplicado = null,
}) {
  const [payload, setPayload] = useState(null);
  const [original, setOriginal] = useState(conteudoVazio());
  const [conteudo, setConteudoEstado] = useState(conteudoVazio());
  const [carregando, setCarregando] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState(null);
  const [salvoAgora, setSalvoAgora] = useState(false);
  const [conflitoComparativo, setConflitoComparativo] = useState(null);
  const [rascunhoAplicado, setRascunhoAplicado] = useState(false);
  const abortRef = useRef(null);
  const conteudoRef = useRef(conteudo);
  conteudoRef.current = conteudo;
  const aplicadoRef = useRef(null);
  const onRascunhoAplicadoRef = useRef(onRascunhoAplicado);
  onRascunhoAplicadoRef.current = onRascunhoAplicado;

  const setConteudo = useCallback((novo) => {
    setConteudoEstado((atual) => {
      const valor = typeof novo === "function" ? novo(atual) : novo;
      return valor;
    });
  }, []);

  useEffect(() => {
    abortRef.current?.abort();
    setPayload(null);
    setOriginal(conteudoVazio());
    conteudoRef.current = conteudoVazio();
    setConteudoEstado(conteudoVazio());
    setErro(null);
    setSalvoAgora(false);
    setConflitoComparativo(null);
    setRascunhoAplicado(false);
    aplicadoRef.current = null;
    if (!entregaId) return undefined;
    const controlador = new AbortController();
    abortRef.current = controlador;
    setCarregando(true);
    buscarEntrega(entregaId, { signal: controlador.signal })
      .then((r) => {
        if (controlador.signal.aborted) return;
        const p = r?.entrega?.payload_json || {};
        setPayload(p);
        const c = conteudoDoPayload(p.entrega);
        setOriginal(c);
        conteudoRef.current = c;
        setConteudoEstado(c);
      })
      .catch((e) => {
        if (e?.name === "AbortError") return;
        setErro({ mensagem: e?.message || "Não foi possível carregar a apresentação.", codigo: "carga" });
      })
      .finally(() => {
        if (!controlador.signal.aborted) setCarregando(false);
      });
    return () => controlador.abort();
  }, [entregaId]);

  // Rascunho da análise (destaques/atenções/prioridades e/ou comparativo):
  // idempotente (StrictMode) e aplicado sobre o conteúdo local atual.
  useEffect(() => {
    if (!rascunho || imutavel || !entregaId) return;
    if (rascunho.entregaId == null || Number(rascunho.entregaId) !== Number(entregaId)) return;
    if (carregando || !payload) return;
    const chaveAplicacao = `${entregaId}|${rascunho.id}`;
    if (aplicadoRef.current === chaveAplicacao) return;

    const atual = conteudoRef.current;
    const comparativoNovo =
      rascunho.comparativo && typeof rascunho.comparativo === "object" ? rascunho.comparativo : null;
    const adicao = rascunho.conteudo && typeof rascunho.conteudo === "object" ? rascunho.conteudo : null;
    const mesmoComparativo =
      !!comparativoNovo &&
      !!atual.comparativo &&
      JSON.stringify(atual.comparativo) === JSON.stringify(comparativoNovo);

    let novo = adicao ? acrescentarRascunho(atual, adicao) : atual;
    let conflito = null;
    if (comparativoNovo && !mesmoComparativo) {
      if (novo.comparativo) conflito = comparativoNovo;
      else novo = { ...novo, comparativo: comparativoNovo };
    }

    aplicadoRef.current = chaveAplicacao;
    if (novo !== atual && !mesmoConteudo(novo, atual)) {
      conteudoRef.current = novo;
      setConteudoEstado(novo);
    }
    if (conflito) setConflitoComparativo(conflito);
    setRascunhoAplicado(true);
    onRascunhoAplicadoRef.current?.(rascunho.id);
  }, [rascunho, entregaId, imutavel, carregando, payload]);

  const alterado = !mesmoConteudo(conteudo, original);

  const trocarComparativo = useCallback(() => {
    if (!conflitoComparativo) return;
    const novo = { ...conteudoRef.current, comparativo: conflitoComparativo };
    conteudoRef.current = novo;
    setConteudoEstado(novo);
    setConflitoComparativo(null);
  }, [conflitoComparativo]);

  const manterComparativo = useCallback(() => setConflitoComparativo(null), []);

  const salvar = useCallback(async () => {
    if (!entregaId || !payload || imutavel) return false;
    setSalvando(true);
    setErro(null);
    setSalvoAgora(false);
    const comparativoRemovido = !!original?.comparativo && conteudo?.comparativo == null;
    const novoPayload = {
      ...payload,
      entrega: conteudoParaPayload(conteudo, { ...identidade, comparativoRemovido }),
    };
    try {
      const entrega = await atualizarEntregaFechamento(entregaId, { payload_json: novoPayload });
      const p = entrega?.payload_json || novoPayload;
      setPayload(p);
      const c = conteudoDoPayload(p.entrega);
      setOriginal(c);
      conteudoRef.current = c;
      setConteudoEstado(c);
      setSalvoAgora(true);
      setConflitoComparativo(null);
      setRascunhoAplicado(false);
      return true;
    } catch (e) {
      if (e instanceof FechamentoApiError && e.codigo === "ENTREGA_PUBLICADA_IMUTAVEL") {
        setErro({
          mensagem:
            "Esta entrega já teve link público e o conteúdo dela é histórico. Para mudar a apresentação, salve um novo fechamento desta competência.",
          codigo: e.codigo,
        });
      } else {
        setErro({ mensagem: e?.message || "Não foi possível salvar.", codigo: e?.codigo || "erro" });
      }
      return false;
    } finally {
      setSalvando(false);
    }
  }, [entregaId, payload, imutavel, identidade, conteudo, original]);

  return {
    conteudo,
    setConteudo,
    alterado,
    carregando,
    salvando,
    salvoAgora,
    erro,
    salvar,
    descartar: () => {
      conteudoRef.current = original;
      setConteudoEstado(original);
      setConflitoComparativo(null);
      setRascunhoAplicado(false);
    },
    conflitoComparativo,
    trocarComparativo,
    manterComparativo,
    rascunhoAplicado,
  };
}
