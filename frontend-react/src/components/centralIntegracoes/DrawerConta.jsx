// Painel da conta. Os quatro eixos ficam sempre à vista, acima das abas: é a
// resposta curta; cada aba traz a evidência de um deles.
import { VFButton, VFDrawer, VFStatus, VFTabs } from "../ui/index.js";
import { cx } from "../../utils/cx.js";
import {
  APPS, EIXO_IDENTIDADE, EIXO_OPERACAO, EIXO_TECNICA, ESTADO_CAPACIDADE, MARKETPLACES, MOTIVO_APP, SEVERIDADES,
} from "../../utils/integracoes/modelo.js";
import { dataHora, janela, relativo } from "../../utils/integracoes/formato.js";
import { geraLink, linkResolve, pedeSuporte, perguntaAoSeller, rotuloAcao, rotuloAutorizacao, rotuloResponsavel } from "./acoes.js";
import { Icone } from "./icones.jsx";
import { BotaoCopiar, EstadoApp, LogoMarketplace, Situacao } from "./partes.jsx";
import { HistoricoConta } from "./LinhaTempo.jsx";

const ABAS = [
  { value: "geral", label: "Visão geral" }, { value: "apps", label: "Aplicativos" },
  { value: "capacidades", label: "Capacidades" }, { value: "historico", label: "Histórico" },
];
const METODO = { loja_esperada: "Shop ID informado antes da autorização", confirmacao_manual: "confirmada com o seller", correcao_vinculo: "definida na correção de vínculo" };

function Eixos({ analise, marketplace }) {
  const { tecnica, identidade, cobertura, operacao } = analise.eixos;
  const celulas = [
    ["Saúde técnica", EIXO_TECNICA[tecnica.estado]],
    ["Identidade", EIXO_IDENTIDADE[identidade.estado]],
    ["Permissões", { rotulo: marketplace === "meli" ? (cobertura.conectados ? "Concedida" : "Não concedida") : `${cobertura.conectados} de ${cobertura.total}`, tom: { completa: "success", parcial: "warning", nenhuma: "empty" }[cobertura.estado] }],
    ["Operação", EIXO_OPERACAO[operacao.estado]],
  ];
  return (
    <dl className="ci-eixos">
      {celulas.map(([rotulo, e]) => <div key={rotulo}><dt>{rotulo}</dt><dd><VFStatus tone={e.tom}>{e.rotulo}</VFStatus></dd></div>)}
    </dl>
  );
}

function Problema({ p, conta, perfil, onAcao, item }) {
  const acionavel = p.responsavel !== "sistema";
  return (
    <article className={cx("ci-problema", `is-${SEVERIDADES[p.severidade].tom}`)}>
      <header><h4>{p.titulo}</h4><span className="ci-problema__sev">{SEVERIDADES[p.severidade].rotulo}</span></header>
      <dl className="ci-pares">
        <dt>Evidência</dt><dd>{p.evidencia}</dd>
        <dt>Impacto</dt><dd>{p.impacto}</dd>
        <dt>Quem age</dt><dd>{rotuloResponsavel(p, conta, perfil)}</dd>
      </dl>
      {/* Gerar e acompanhar link ficam no rodapé, sempre à vista. */}
      {acionavel && p.acao === "confirmar_identidade" && <VFButton size="sm" onClick={() => onAcao(p, item)}>{rotuloAcao(p, conta, perfil)}</VFButton>}
      {p.acao === "ver_falha" && <VFButton size="sm" onClick={() => onAcao(p, item)}>Ver aplicativos</VFButton>}
      {p.acao === "revisar_vinculo" && <RevisarVinculo p={p} conta={conta} perfil={perfil} />}
    </article>
  );
}

// Conflito não se resolve com outro link: primeiro se descobre qual loja é a certa.
function RevisarVinculo({ p, conta, perfil }) {
  const divergente = p.codigo === "VINCULO_DIVERGENTE";
  const passos = perfil !== "admin"
    ? ["Pergunte ao seller qual loja pertence a esta operação.", "Avise a administração: ela confere os dois cadastros."]
    : divergente
      ? ["Pergunte ao seller qual loja pertence a esta operação.", "Peça a correção de vínculo à equipe técnica. Um link novo não troca a loja de um acesso já concedido."]
      : conta.lojaVinculada
        ? ["Pergunte ao seller qual loja pertence a esta operação.", "Se for a vinculada, basta ele entrar com a loja certa. Se for a outra, peça a correção de vínculo à equipe técnica."]
        : ["Pergunte ao seller qual loja pertence a esta operação.", "Se a loja já estiver em outra conta, peça a correção de vínculo à equipe técnica.", "Só então gere o link, com o Shop ID confirmado."];
  return (
    <div className="ci-orientacao">
      <ol>{passos.map((t) => <li key={t}>{t}</li>)}</ol>
      <BotaoCopiar texto={perguntaAoSeller(conta)}>Copiar pergunta ao seller</BotaoCopiar>
    </div>
  );
}

function quadroIdentidade(conta, analise) {
  const divergente = analise.apps.find((a) => a.lojaDivergente);
  const recusada = !conta.lojaVinculada && analise.conflito;
  const esperada = conta.lojaVinculada && (conta.verificacao || divergente) ? conta.lojaVinculada : conta.jornada?.shopIdEsperado || conta.lojaSugerida || null;
  if (divergente) return { alerta: true, esperada: conta.lojaVinculada, notaEsperada: "Loja desta conta", rotulo: "Autorizada", recebida: divergente.grant.lojaId || "outra loja", nota: "Acesso concedido por outra loja" };
  if (recusada) return { alerta: true, esperada, notaEsperada: esperada ? "Informada para a autorização" : "Não foi definida antes da autorização", rotulo: "Recebida", recebida: recusada.shopIdRecebido || (/OUTRA_CONTA/.test(recusada.tipo) ? "loja de outra conta" : "não registrada"), nota: "Autorização recusada" };
  return { alerta: false, esperada, notaEsperada: esperada ? (conta.lojaVinculada ? "Loja desta conta" : "Informada para o link") : "Não foi definida antes da autorização", rotulo: "Vinculada", recebida: conta.lojaVinculada || "nenhuma", nota: conta.lojaVinculada ? conta.lojaNome || "Loja em uso nesta conta" : "Nenhuma loja autorizada ainda" };
}

function VisaoGeral({ item, perfil, onAcao, agora }) {
  const { conta, analise, pendencias } = item;
  const mk = MARKETPLACES[conta.marketplace];
  const q = quadroIdentidade(conta, analise);
  const j = conta.jornada;
  const v = conta.verificacao;
  return (
    <>
      {pendencias.length > 0 && (
        <section className="ci-secao">
          <h3>{pendencias.every((p) => p.responsavel === "sistema") ? "Em acompanhamento" : "O que resolver"}</h3>
          {pendencias.map((p) => <Problema key={p.id} p={p} conta={conta} perfil={perfil} onAcao={onAcao} item={item} />)}
        </section>
      )}
      <section className="ci-secao">
        <h3>Identidade da loja</h3>
        <div className="ci-identidade">
          <div>
            <span className="ci-rotulo">Esperada</span>
            <span className="vf-mono ci-identidade__id">{q.esperada || "não informada"}</span>
            <span className="ci-linha2">{q.notaEsperada}</span>
          </div>
          <div className={cx(q.alerta && "is-divergente")}>
            <span className="ci-rotulo">{q.rotulo}</span>
            <span className="vf-mono ci-identidade__id">{q.recebida}</span>
            <span className="ci-linha2">{q.nota}</span>
          </div>
        </div>
        <p className="ci-nota">{v
          ? `Verificada em ${dataHora(v.em)}: ${METODO[v.metodo]}${v.por ? `, por ${v.por}` : ""}.`
          : conta.lojaVinculada ? "Conexão ativa não prova que a loja é a certa: ninguém registrou esta confirmação." : "A identidade é fixada na primeira autorização."}</p>
      </section>
      <section className="ci-secao">
        <h3>Conta</h3>
        <dl className="ci-pares">
          <dt>Cliente</dt><dd>{conta.cliente.nome}</dd>
          <dt>Marketplace</dt><dd>{mk.rotulo}</dd>
          <dt>Conta interna</dt><dd>{conta.nome} <span className="vf-mono">#{conta.id}</span></dd>
          {conta.lojaNome && <><dt>Nome da loja</dt><dd>{conta.lojaNome}</dd></>}
          <dt>Squad</dt><dd>{conta.squad?.nome || "Sem squad"}</dd>
          <dt>Gestor</dt><dd>{conta.gestor?.nome || "Não definido"}</dd>
          {j && <><dt>Link unificado</dt><dd>{{
            ativa: `Ativo; expira ${relativo(j.expiraEm, agora)}`, expirada: `Expirou em ${dataHora(j.expiraEm)}`,
            revogada: "Cancelado ou substituído", concluida: `Concluído em ${dataHora(j.concluidoEm)}`,
          }[analise.jornadaSituacao]}</dd></>}
          {conta.solicitacao && <><dt>Solicitação</dt><dd>{conta.solicitacao.por}, {relativo(conta.solicitacao.em, agora)}{conta.solicitacao.shopIdEsperado && <>, loja <span className="vf-mono">{conta.solicitacao.shopIdEsperado}</span></>}</dd></>}
        </dl>
      </section>
    </>
  );
}

function Aplicativos({ item, perfil, agora, onRenovar }) {
  const { conta, analise } = item;
  const meli = conta.marketplace === "meli";
  return (
    <>
      {meli && <p className="ci-nota ci-nota--topo">O Mercado Livre usa uma autorização por conta. Não há aplicativos separados como na Shopee.</p>}
      {analise.apps.map((a) => {
        const g = a.grant;
        const caps = analise.capacidades.filter((c) => c.app === a.app);
        return (
          <section key={a.app} className="ci-aplicativo">
            <header>
              <div><h3>{APPS[a.app].rotulo}</h3><span className="ci-linha2">{APPS[a.app].descricao}</span></div>
              <EstadoApp analise={a} />
            </header>
            {g ? (
              <dl className="ci-pares ci-pares--duplo">
                <div><dt>Autorizado</dt><dd>{dataHora(g.autorizadoEm)}</dd></div>
                <div><dt>Última renovação</dt><dd>{g.ultimoRefreshEm ? `${dataHora(g.ultimoRefreshEm)} (${relativo(g.ultimoRefreshEm, agora)})${meli ? ", estimada" : ""}` : "ainda não houve"}</dd></div>
                <div><dt>Acesso atual</dt><dd>{new Date(g.expiraEm) > agora && g.status !== "revoked" ? `até ${dataHora(g.expiraEm)}` : `vencido em ${dataHora(g.expiraEm)}`}</dd></div>
                <div><dt>Próxima renovação</dt><dd>{a.exigeSeller ? "depende do seller" : a.proxima ? `${janela(a.proxima, agora)}, estimada` : "automática desligada no servidor"}</dd></div>
              </dl>
            ) : <p className="ci-nota">O seller ainda não autorizou este acesso.</p>}
            {g && MOTIVO_APP[a.motivo] && !["SEM_REFRESH_AINDA", "NA_JANELA"].includes(a.motivo) && <p className={cx("ci-nota", a.exigeSeller && "is-danger")}>{MOTIVO_APP[a.motivo]}.</p>}
            {!a.linkUnificado && <p className="ci-nota">O link unificado não pede este acesso de novo. {perfil === "admin" ? <>Use o link individual do {APPS[a.app].rotulo} em <a className="ci-link" href="shopee-admin.html">Shopee, na Administração</a>.</> : "A administração usa um link individual."}</p>}
            <div className="ci-aplicativo__uso">
              <span className="ci-rotulo">Sustenta</span>
              <span>{caps.length ? caps.map((c) => c.rotulo).join(", ") : "Nenhuma função do Portal hoje"}</span>
            </div>
            {perfil === "admin" && g && (
              <details className="ci-diagnostico">
                <summary>Diagnóstico técnico</summary>
                <dl className="ci-pares">
                  <dt>Leitura</dt><dd>{MOTIVO_APP[a.motivo] || "Sem ocorrências"}</dd>
                  {g && <><dt>Grant</dt><dd className="vf-mono">{g.id} · {g.status}</dd></>}
                  {g && <><dt>Loja do grant</dt><dd className="vf-mono">{g.lojaId}</dd></>}
                  {g.ultimaTentativaEm && <><dt>Última tentativa</dt><dd>{dataHora(g.ultimaTentativaEm)}</dd></>}
                  {g?.ultimoErroRefresh && <><dt>Último erro</dt><dd className="vf-mono">{g.ultimoErroRefresh}{g.falhasRefresh > 1 ? ` · ${g.falhasRefresh} falhas` : ""}</dd></>}
                </dl>
                {!meli && !a.exigeSeller && !a.lojaDivergente && <VFButton size="sm" onClick={() => onRenovar(conta, a.app)}>Forçar renovação</VFButton>}
              </details>
            )}
          </section>
        );
      })}
    </>
  );
}

function Capacidades({ item }) {
  const { conta, analise } = item;
  const ordem = ["indisponivel", "disponivel", "desligada", "nao_verificada"];
  return ordem.map((estado) => {
    const lista = analise.capacidades.filter((c) => c.estado === estado);
    if (!lista.length) return null;
    const e = ESTADO_CAPACIDADE[estado];
    return (
      <section key={estado} className="ci-secao">
        <h3><VFStatus tone={e.tom}>{e.rotulo}</VFStatus></h3>
        {estado === "nao_verificada" && <p className="ci-nota ci-nota--topo">Sem relação comprovada com uma autorização: não afirmamos se funciona ou não.</p>}
        {estado === "desligada" && <p className="ci-nota ci-nota--topo">Existe no Portal, mas está desligada no servidor. Não depende desta conexão.</p>}
        <ul className="ci-capacidades">
          {lista.map((c) => (
            <li key={c.id}>
              <span className="ci-linha1">{c.rotulo}</span>
              <span className="ci-linha2">{[c.app && conta.marketplace === "shopee" && `Depende do ${APPS[c.app].rotulo}.`, c.nota].filter(Boolean).join(" ")}</span>
            </li>
          ))}
        </ul>
      </section>
    );
  });
}

export function DrawerConta({ item, aba, onAba, perfil, agora, onFechar, onAcao, onRenovar, onNovoLink }) {
  const { conta, analise } = item;
  const { cobertura, identidade } = analise.eixos;
  const ativo = analise.jornadaSituacao === "ativa";
  // Com conflito, gerar link deixa de ser o passo sugerido; divergência confirmada o bloqueia.
  const gera = geraLink(conta, perfil);
  const podePedir = cobertura.estado !== "completa" && (identidade.estado !== "divergente" || pedeSuporte(conta)) && linkResolve(analise) && !(!gera && (conta.solicitacao || ativo));
  return (
    <VFDrawer
      size="lg" onClose={onFechar} className="ci-drawer" bodyClassName="ci-drawer__corpo"
      title={<span className="ci-drawer__titulo"><LogoMarketplace marketplace={conta.marketplace} />{conta.cliente.nome}</span>}
      subtitle={<span className="ci-drawer__sub">{conta.nome} · {MARKETPLACES[conta.marketplace].rotulo} <Situacao situacao={analise.situacao} /></span>}
      footer={podePedir ? <VFButton variant={analise.situacao === "conflito" ? "secondary" : "primary"} onClick={() => onNovoLink(conta)}><Icone nome="link" tam={14} />{rotuloAutorizacao(conta, analise, perfil)}</VFButton> : null}
    >
      <Eixos analise={analise} marketplace={conta.marketplace} />
      <VFTabs tabs={ABAS.map((a) => ({ ...a, panelId: "ci-painel-aba" }))} value={aba} onValueChange={onAba} ariaLabel="Detalhes da conta" className="ci-drawer__abas" />
      <div id="ci-painel-aba" role="tabpanel" className="ci-drawer__painel" tabIndex={-1}>
        {aba === "geral" && <VisaoGeral item={item} perfil={perfil} onAcao={onAcao} agora={agora} />}
        {aba === "apps" && <Aplicativos item={item} perfil={perfil} agora={agora} onRenovar={onRenovar} />}
        {aba === "capacidades" && <Capacidades item={item} />}
        {aba === "historico" && <HistoricoConta contaId={conta.id} agora={agora} />}
      </div>
    </VFDrawer>
  );
}
