import { useMemo, useState } from "react";
import { VFDrawer, VFEmpty, VFError, VFSelect, VFSkeleton } from "../ui/index.js";
import { useHistorico } from "../../hooks/useCentralIntegracoes.js";
import { TIPOS_EVENTO } from "../../utils/integracoes/modelo.js";
import { LinhaTempo } from "./LinhaTempo.jsx";

const LIMITE = 60;

export function DrawerHistorico({ agora, onFechar, onAbrirConta }) {
  const { estado, eventos: todos, falha, tentar } = useHistorico();
  // Renovações são rotina e esconderiam o resto: ficam fora até serem pedidas.
  const [tipo, setTipo] = useState("");
  const eventos = useMemo(() => todos.filter((e) => (tipo ? e.tipo === tipo : e.tipo !== "renovacao")), [todos, tipo]);
  return (
    <VFDrawer title="Histórico de integrações" subtitle="Eventos das contas que você acompanha" onClose={onFechar} className="ci-drawer">
      <VFSelect size="sm" aria-label="Tipo de evento" value={tipo} onChange={(e) => setTipo(e.target.value)} className="ci-historico__tipo">
        <option value="">Tudo, exceto renovações</option>
        {Object.entries(TIPOS_EVENTO).map(([id, t]) => <option key={id} value={id}>{t.rotulo}</option>)}
      </VFSelect>
      {estado === "carregando" ? <div role="status" aria-label="Carregando histórico"><VFSkeleton count={7} /></div>
        : estado === "erro" ? <VFError title="Não foi possível carregar o histórico" onRetry={tentar}>{falha.message}</VFError>
        : eventos.length
          ? <LinhaTempo eventos={eventos.slice(0, LIMITE)} agora={agora} extra={(e) => <button type="button" className="ci-link ci-link--discreto" onClick={() => onAbrirConta(e.conta.id)}>{e.conta.cliente.nome} · {e.conta.nome}</button>} />
          : <VFEmpty compact title="Nenhum evento deste tipo" />}
      {eventos.length > LIMITE && <p className="ci-nota">Mostrando os {LIMITE} mais recentes de {eventos.length}.</p>}
    </VFDrawer>
  );
}
