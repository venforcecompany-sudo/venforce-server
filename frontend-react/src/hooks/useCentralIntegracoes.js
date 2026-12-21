// Estado de dados da Central. Uma leitura ao abrir, outra quando alguém pede e
// outra ao voltar para a aba depois de um tempo: sem consulta periódica.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { integracoesApi } from "../services/integracoes/index.js";
import { SEVERIDADES } from "../utils/integracoes/modelo.js";

const PASSO_RELOGIO = 30_000;
const VELHO_MS = 5 * 60_000;

// Sem acesso e recurso desligado não são falhas: não adianta tentar de novo.
export function estadoDaFalha(e) {
  if (e.status === 403) return "sem_acesso";
  if (e.status === 404) return "desligada";
  return "erro";
}

export function useCentralIntegracoes(api = integracoesApi) {
  const [dados, setDados] = useState(null);
  const [estado, setEstado] = useState("carregando"); // carregando | atualizando | pronto | erro | sem_acesso | desligada
  const [falha, setFalha] = useState(null);
  const [agora, setAgora] = useState(() => Date.now());
  const pedido = useRef(0);
  const lidoEm = useRef(0);
  const temDados = useRef(false);

  const recarregar = useCallback(async ({ silencioso = false } = {}) => {
    const n = ++pedido.current;
    if (!silencioso) setEstado(temDados.current ? "atualizando" : "carregando");
    try {
      const r = await api.carregar();
      if (n !== pedido.current) return;
      temDados.current = true;
      lidoEm.current = Date.now();
      setDados(r);
      setAgora(Date.now());
      setFalha(null);
      setEstado("pronto");
    } catch (e) {
      if (n !== pedido.current) return;
      const novo = estadoDaFalha(e);
      setFalha(e);
      // Falha passageira com dados na tela: eles ficam, com o aviso de quando são.
      if (novo === "erro" && temDados.current) { setEstado("pronto"); return; }
      temDados.current = false;
      setDados(null);
      setEstado(novo);
    }
  }, [api]);

  const atualizarConta = useCallback(async (contaId) => {
    const n = pedido.current;
    const item = await api.obterConta(contaId);
    if (n !== pedido.current) return;
    setDados((d) => d && { ...d, itens: d.itens.map((i) => (i.conta.id === contaId ? item : i)) });
    setAgora(Date.now());
  }, [api]);

  useEffect(() => { recarregar(); }, [recarregar]);

  useEffect(() => {
    const t = setInterval(() => setAgora(Date.now()), PASSO_RELOGIO);
    const voltou = () => { if (document.visibilityState === "visible" && temDados.current && Date.now() - lidoEm.current > VELHO_MS) recarregar({ silencioso: true }); };
    document.addEventListener("visibilitychange", voltou);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", voltou); };
  }, [recarregar]);

  const itens = useMemo(() => dados?.itens || [], [dados]);
  const pendencias = useMemo(() => itens
    .flatMap((item) => item.pendencias.map((p) => ({ ...p, item })))
    .sort((a, b) => SEVERIDADES[a.severidade].ordem - SEVERIDADES[b.severidade].ordem
      || (a.tipo === "conflito" ? 0 : 1) - (b.tipo === "conflito" ? 0 : 1)
      || b.funcoes - a.funcoes || new Date(a.desde || 8.64e15) - new Date(b.desde || 8.64e15)), [itens]);

  return { api, dados, estado, falha, agora, itens, pendencias, recarregar, atualizarConta };
}

// Histórico só é lido quando alguém abre a linha do tempo.
export function useHistorico(contaId = null, api = integracoesApi) {
  const [r, setR] = useState({ estado: "carregando", eventos: [], falha: null });
  const [tentativa, setTentativa] = useState(0);
  useEffect(() => {
    let vivo = true;
    setR({ estado: "carregando", eventos: [], falha: null });
    api.historico(contaId).then(
      (eventos) => vivo && setR({ estado: "pronto", eventos, falha: null }),
      (falha) => vivo && setR({ estado: "erro", eventos: [], falha }));
    return () => { vivo = false; };
  }, [api, contaId, tentativa]);
  return { ...r, tentar: () => setTentativa((n) => n + 1) };
}
