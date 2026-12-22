import { VFButton, VFInput, VFSelect } from "../ui/index.js";
import { cx } from "../../utils/cx.js";
import { APPS, EIXO_TECNICA, MARKETPLACES, TIPOS_PENDENCIA } from "../../utils/integracoes/modelo.js";

function Escolha({ rotulo, valor, onMudar, opcoes, children }) {
  return (
    <VFSelect size="sm" aria-label={rotulo} value={valor} onChange={(e) => onMudar(e.target.value)} className={cx("ci-filtro", valor && "is-active")}>
      <option value="">{rotulo}</option>
      {children || opcoes.map(([v, r, d]) => <option key={v} value={v} disabled={d}>{r}</option>)}
    </VFSelect>
  );
}

export function Filtros({ filtros, onMudar, squads, gestores }) {
  const set = (campo) => (v) => onMudar({ [campo]: v });
  const doSquad = gestores.filter((g) => !filtros.squad || String(g.squadId) === filtros.squad);
  return (
    <div className="ci-filtros" role="search" aria-label="Filtrar contas">
      <VFInput type="search" size="sm" className="vf-search ci-busca" placeholder="Cliente, conta ou Shop ID" aria-label="Buscar por cliente, conta, Shop ID ou identificação da loja"
        value={filtros.busca} onChange={(e) => onMudar({ busca: e.target.value })} />
      <Escolha rotulo="Marketplace" valor={filtros.marketplace} onMudar={set("marketplace")}
        opcoes={Object.entries(MARKETPLACES).map(([id, m]) => [id, m.disponivel ? m.rotulo : `${m.rotulo} (em breve)`, !m.disponivel])} />
      {(squads.length > 1 || filtros.squad) && <Escolha rotulo="Squad" valor={filtros.squad} onMudar={(v) => onMudar({ squad: v, gestor: "" })} opcoes={squads.map((s) => [String(s.id), s.nome])} />}
      {(gestores.length > 1 || filtros.gestor) && <Escolha rotulo="Gestor" valor={filtros.gestor} onMudar={set("gestor")} opcoes={doSquad.map((g) => [String(g.id), g.nome])} />}
      <Escolha rotulo="Saúde técnica" valor={filtros.saude} onMudar={set("saude")} opcoes={Object.entries(EIXO_TECNICA).map(([id, e]) => [id, e.rotulo])} />
      <Escolha rotulo="Aplicativo" valor={filtros.app} onMudar={set("app")}>
        <optgroup label="Conectado">
          {["erp", "marketing", "produto", "conta"].map((a) => <option key={a} value={a}>{a === "conta" ? "Conta Mercado Livre" : `Com ${APPS[a].rotulo}`}</option>)}
        </optgroup>
        <optgroup label="Faltando">
          {["erp", "marketing", "produto", "conta"].map((a) => <option key={a} value={`!${a}`}>{a === "conta" ? "Sem conta Mercado Livre" : `Sem ${APPS[a].rotulo}`}</option>)}
        </optgroup>
      </Escolha>
      <Escolha rotulo="Pendência" valor={filtros.pendencia} onMudar={set("pendencia")} opcoes={Object.entries(TIPOS_PENDENCIA)} />
    </div>
  );
}

export function BarraResultado({ resumo, filtrando, onLimpar, soAcao, onSoAcao, agrupado, onAgrupado, mostrarAgrupar, clienteAtivo, soCliente, onSoCliente }) {
  return (
    <div className="ci-resultado">
      <p className="ci-resultado__texto" aria-live="polite">{resumo}</p>
      {filtrando && <VFButton variant="ghost" size="sm" onClick={onLimpar}>Limpar filtros</VFButton>}
      <div className="ci-resultado__opcoes">
        {clienteAtivo && <label className="vf-switch ci-chave"><input type="checkbox" checked={soCliente} onChange={(e) => onSoCliente(e.target.checked)} />Só {clienteAtivo}</label>}
        <label className="vf-switch ci-chave"><input type="checkbox" checked={soAcao} onChange={(e) => onSoAcao(e.target.checked)} />Só o que precisa de ação</label>
        {mostrarAgrupar && <label className="vf-switch ci-chave"><input type="checkbox" checked={agrupado} onChange={(e) => onAgrupado(e.target.checked)} />Agrupar por cliente</label>}
      </div>
    </div>
  );
}
