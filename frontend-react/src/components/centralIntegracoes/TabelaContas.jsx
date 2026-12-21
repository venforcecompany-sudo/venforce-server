// Tabela operacional. Cada coluna responde a um dos quatro eixos: Loja =
// identidade, Aplicativos = cobertura, Situação e impacto = técnica + operação.
// Cliente com várias contas ganha uma linha de grupo; com uma só, a própria
// linha já traz o cliente, sem cabeçalho repetido.
import { useState } from "react";
import { useMidia } from "../../hooks/useMidia.js";
import { VFStatus, VFTooltip } from "../ui/index.js";
import { cx } from "../../utils/cx.js";
import { EIXO_IDENTIDADE, MARKETPLACES, SITUACOES } from "../../utils/integracoes/modelo.js";
import { agruparPorCliente } from "../../utils/integracoes/filtros.js";
import { dataHora, hora, juntar, relativo } from "../../utils/integracoes/formato.js";
import { rotuloAcao, rotuloResponsavel } from "./acoes.js";
import { Icone } from "./icones.jsx";
import { AppsResumo, LogoMarketplace, Situacao } from "./partes.jsx";
import { MenuAcoes } from "./MenuAcoes.jsx";

const COLUNAS = [
  ["cliente", "Cliente e conta"], ["loja", "Loja"], ["apps", "Aplicativos"], ["situacao", "Situação e impacto"],
  ["renovacao", "Renovação"],
];

function Cabecalho({ ordem, onOrdem, larga }) {
  return (
    <thead>
      <tr>
        {COLUNAS.map(([campo, rotulo]) => {
          const ativa = ordem.campo === campo;
          return (
            <th key={campo} scope="col" className={`ci-col-${campo}`} aria-sort={ativa ? (ordem.direcao === "asc" ? "ascending" : "descending") : "none"}>
              <button type="button" className={cx("vf-table__sort", ativa && "is-active")} onClick={() => onOrdem({ campo, direcao: ativa && ordem.direcao === "asc" ? "desc" : "asc" })}>
                {rotulo}
                <Icone nome={ativa && ordem.direcao === "desc" ? "ordemDesc" : "ordemAsc"} tam={12} className={ativa ? undefined : "ci-ordem-inativa"} />
              </button>
            </th>
          );
        })}
        {larga && <th scope="col" className="ci-col-equipe">Squad e gestor</th>}
        <th scope="col" className="ci-col-acao">Próxima ação</th>
        <th scope="col" className="ci-col-menu"><span className="vf-visually-hidden">Mais ações</span></th>
      </tr>
    </thead>
  );
}

// Uma linha: o que parou, com nomes curtos; sem parada, o motivo da restrição.
export function textoImpacto({ analise, pendencias }) {
  const { operacao } = analise.eixos;
  if (operacao.estado === "indisponivel") return "Nenhuma função disponível";
  if (operacao.estado === "parcial") return `Sem ${juntar(analise.capacidades.filter((c) => c.estado === "indisponivel").map((c) => c.curto))}`;
  if (operacao.estado === "nao_verificada") return "Funções não verificadas";
  const p = pendencias.find((x) => x.responsavel !== "sistema" && x.severidade !== "conferir");
  return p ? p.titulo : "Tudo disponível";
}

function Renovacao({ item, agora }) {
  const { analise, renovadaEm } = item;
  const proximas = analise.apps.filter((a) => a.proxima).map((a) => a.proxima.inicio);
  const prox = proximas.length ? Math.min(...proximas) : null;
  const detalhe = prox ? `próxima ~${hora(Math.max(prox, agora))}` : null;
  return (
    <>
      {renovadaEm
        ? <VFTooltip content={`Última: ${dataHora(renovadaEm)}`}><span className="ci-linha1 ci-linha1--leve">{relativo(renovadaEm, agora)}</span></VFTooltip>
        : <span className="ci-linha1 ci-linha1--leve">{analise.eixos.cobertura.conectados ? "ainda não" : "—"}</span>}
      {detalhe && <span className="ci-linha2">{detalhe}</span>}
    </>
  );
}

function ProximaAcao({ item, perfil, onAcao }) {
  const p = item.pendencias[0];
  if (!p || p.responsavel === "sistema") return <span className="ci-linha2">Nenhuma</span>;
  return (
    <>
      <button type="button" className={cx("ci-link", p.severidade === "conferir" && "ci-link--calmo")} onClick={(e) => { e.stopPropagation(); onAcao(p, item); }}>{rotuloAcao(p, item.conta, perfil)}</button>
      <span className="ci-linha2">{rotuloResponsavel(p, item.conta, perfil)}</span>
    </>
  );
}

function Linha({ item, filho, larga, agora, perfil, selecionada, onAbrir, onAcao, menu }) {
  const { conta, analise } = item;
  const ident = EIXO_IDENTIDADE[analise.eixos.identidade.estado];
  const impacto = textoImpacto(item);
  return (
    <tr className={cx("ci-linha", filho && "is-filho", selecionada && "is-selected")} onClick={() => onAbrir(conta.id)}>
      <td>
        <div className="ci-conta">
          <LogoMarketplace marketplace={conta.marketplace} />
          <div className="ci-min0">
            <button type="button" className="ci-nome" onClick={(e) => { e.stopPropagation(); onAbrir(conta.id); }}>{filho ? conta.nome : conta.cliente.nome}</button>
            <span className="ci-linha2 vf-truncate">{filho ? MARKETPLACES[conta.marketplace].rotulo : conta.nome} · #{conta.id}</span>
          </div>
        </div>
      </td>
      <td>
        <span className="ci-linha1 vf-mono">{conta.lojaVinculada || "—"}</span>
        <span className={cx("ci-linha2 vf-truncate", ident.tom === "danger" && "is-danger")} title={conta.lojaNome || undefined}>{ident.rotulo}{conta.lojaNome && ` · ${conta.lojaNome}`}</span>
      </td>
      <td><AppsResumo analise={analise} agora={agora} /></td>
      <td>
        <Situacao situacao={analise.situacao} />
        <span className="ci-linha2 ci-impacto" title={impacto}>{impacto}</span>
      </td>
      <td><Renovacao item={item} agora={agora} /></td>
      {larga && <td><span className="ci-linha1 ci-linha1--leve">{conta.squad?.nome || "Sem squad"}</span><span className="ci-linha2">{conta.gestor?.nome || "Sem gestor definido"}</span></td>}
      <td><ProximaAcao item={item} perfil={perfil} onAcao={onAcao} /></td>
      <td className="ci-col-menu" onClick={(e) => e.stopPropagation()}><MenuAcoes rotulo={`Ações de ${conta.cliente.nome}, ${conta.nome}`} itens={menu(item)} /></td>
    </tr>
  );
}

function ResumoGrupo({ itens }) {
  const n = {};
  for (const i of itens) n[i.analise.situacao] = (n[i.analise.situacao] || 0) + 1;
  return Object.entries(SITUACOES).filter(([s]) => n[s]).map(([s, d]) => (
    <VFStatus key={s} tone={d.tom} className="ci-app">{n[s]} {(n[s] > 1 ? d.plural : d.rotulo).toLowerCase()}</VFStatus>
  ));
}

export function TabelaContas({ itens, agrupado, ordem, onOrdem, agora, perfil, contaAberta, onAbrir, onAcao, menu }) {
  const larga = useMidia("(min-width: 1600px)");
  const [fechados, setFechados] = useState(() => new Set());
  const alternar = (id) => setFechados((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const linha = (i, filho) => <Linha key={i.conta.id} item={i} filho={filho} larga={larga} agora={agora} perfil={perfil} selecionada={contaAberta === i.conta.id} onAbrir={onAbrir} onAcao={onAcao} menu={menu} />;
  return (
    <div className="ci-tabela-moldura">
      <table className="vf-table ci-tabela">
        <caption className="vf-visually-hidden">Contas de marketplace e estado das integrações</caption>
        <Cabecalho ordem={ordem} onOrdem={onOrdem} larga={larga} />
        <tbody>
          {!agrupado ? itens.map((i) => linha(i, false)) : agruparPorCliente(itens).flatMap((g) => {
            if (g.itens.length === 1) return [linha(g.itens[0], false)];
            const aberto = !fechados.has(g.cliente.id);
            return [
              <tr key={`g${g.cliente.id}`} className="ci-grupo">
                <th scope="rowgroup" colSpan={larga ? 8 : 7}>
                  <div className="ci-grupo__conteudo">
                    <button type="button" className="ci-grupo__botao" aria-expanded={aberto} onClick={() => alternar(g.cliente.id)}>
                      <Icone nome="chevron" tam={14} className={cx("ci-chevron", aberto && "is-open")} />
                      {g.cliente.nome}
                    </button>
                    <span className="ci-linha2">{g.itens.length} contas</span>
                    <span className="ci-grupo__resumo"><ResumoGrupo itens={g.itens} /></span>
                  </div>
                </th>
              </tr>,
              ...(aberto ? g.itens.map((i) => linha(i, true)) : []),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

// Tela estreita: mesma informação em lista, sem rolagem horizontal.
export function ListaContas({ itens, agora, perfil, onAbrir, onAcao }) {
  return (
    <ul className="ci-lista">
      {itens.map((item) => {
        const { conta, analise } = item;
        const p = item.pendencias[0];
        return (
          <li key={conta.id} className="ci-cartao">
            <button type="button" className="ci-cartao__abrir" onClick={() => onAbrir(conta.id)}>
              <span className="ci-cartao__topo">
                <LogoMarketplace marketplace={conta.marketplace} />
                <span className="ci-min0">
                  <span className="ci-linha1 vf-truncate">{conta.cliente.nome}</span>
                  <span className="ci-linha2 vf-truncate">{conta.nome} · {conta.lojaVinculada ? <span className="vf-mono">{conta.lojaVinculada}</span> : "sem loja vinculada"}</span>
                </span>
                <Situacao situacao={analise.situacao} />
              </span>
              <span className="ci-linha2 ci-cartao__impacto">{textoImpacto(item)}</span>
              <AppsResumo analise={analise} agora={agora} />
            </button>
            {p && p.responsavel !== "sistema" && (
              <div className="ci-cartao__acao">
                <span className="ci-linha2">{rotuloResponsavel(p, conta, perfil)}</span>
                <button type="button" className="ci-link" onClick={() => onAcao(p, item)}>{rotuloAcao(p, conta, perfil)}</button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
