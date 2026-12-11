// frontend-react/src/hooks/useStatusFechamentoShopeeApi.js
//
// Status do modo API Shopee do Fechamento: app ERP configurado, conta
// autorizada (grant ERP ativo), base de custos vinculada e "pronto". Lê só
// GET .../shopee/fechamento-api/status — não chama a Shopee e não extrai.
// Troca de conta/período zera o que estava na tela.

import { useCallback, useEffect, useState } from "react";
import { obterStatusFechamentoShopeeApi } from "../services/fechamentoShopeeApi.js";

const SEM_LEITURA = { chave: null, status: "inativo", dados: null, erro: null };

export function useStatusFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo, habilitado }) {
  const ativo = !!(habilitado && clienteSlug && clienteContaId && periodo);
  const chave = ativo ? `${clienteSlug}|${clienteContaId}|${periodo}` : null;
  const [leitura, setLeitura] = useState(SEM_LEITURA);
  const [versao, setVersao] = useState(0);

  useEffect(() => {
    if (!ativo) return undefined;
    const controlador = new AbortController();
    setLeitura((atual) => (atual.chave === chave ? { ...atual, status: "carregando" } : { chave, status: "carregando", dados: null, erro: null }));
    obterStatusFechamentoShopeeApi({ clienteSlug, clienteContaId, periodo }, { signal: controlador.signal })
      .then((dados) => {
        if (!controlador.signal.aborted) setLeitura({ chave, status: "ok", dados, erro: null });
      })
      .catch((err) => {
        if (controlador.signal.aborted || err?.name === "AbortError") return;
        setLeitura({ chave, status: "erro", dados: null, erro: err });
      });
    return () => controlador.abort();
  }, [ativo, chave, versao, clienteSlug, clienteContaId, periodo]);

  const recarregar = useCallback(() => setVersao((v) => v + 1), []);
  const atual = !ativo ? { status: "inativo", dados: null, erro: null } : leitura.chave === chave ? leitura : { status: "carregando", dados: null, erro: null };
  const d = atual.dados;
  return {
    status: atual.status,
    dados: d,
    erro: atual.erro,
    pronto: d?.pronto === true,
    appConfigurado: d?.app?.configurado === true,
    grant: d?.grant ?? null,
    autorizada: !!d?.grant && d.grant.status === "active",
    base: d?.base ?? null,
    recarregar,
  };
}
