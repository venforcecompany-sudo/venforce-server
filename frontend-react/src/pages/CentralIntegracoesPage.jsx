// Central de Integrações — saúde das conexões de marketplace, por conta.
// Aqui fica só o estado da INTERFACE (filtros, ordem, o que está aberto). Dados,
// perfil, saúde e pendências vêm do servidor por useCentralIntegracoes.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VFBanner, VFButton, VFEmpty, VFError, VFSkeleton, VFTabs } from "../components/ui/index.js";
import { useMidia } from "../hooks/useMidia.js";
import { useCentralIntegracoes } from "../hooks/useCentralIntegracoes.js";
import { nomeDoCliente, useVfContext } from "../hooks/useVfContext.js";
import { FILTROS_VAZIOS, contarSituacoes, filtrar, ordenar, precisaDeAcao } from "../utils/integracoes/filtros.js";
import { hora } from "../utils/integracoes/formato.js";
import { cx } from "../utils/cx.js";
import { geraLink, linkResolve, pedeSuporte, perguntaAoSeller, rotuloAutorizacao } from "../components/centralIntegracoes/acoes.js";
import { Autorizacao } from "../components/centralIntegracoes/Autorizacao.jsx";
import { Confirmacao } from "../components/centralIntegracoes/Confirmacao.jsx";
import { DrawerConta } from "../components/centralIntegracoes/DrawerConta.jsx";
import { DrawerHistorico } from "../components/centralIntegracoes/DrawerHistorico.jsx";
import { BarraResultado, Filtros } from "../components/centralIntegracoes/Filtros.jsx";
import { Icone } from "../components/centralIntegracoes/icones.jsx";
import { Indicadores } from "../components/centralIntegracoes/Indicadores.jsx";
import { BotaoCopiar } from "../components/centralIntegracoes/partes.jsx";
import { Pendencias } from "../components/centralIntegracoes/Pendencias.jsx";
import { ListaContas, TabelaContas } from "../components/centralIntegracoes/TabelaContas.jsx";

const ESTREITA = "(max-width: 860px)";
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

const LOGICOS = ["soAcao", "soCliente"];
// `cliente` e `conta` na URL são do Shell (vf-context.js): aqui não se lê nem se
// escreve nenhum dos dois. A conta aberta usa `integracao`.
// `autorizar` (abrir o assistente) vale uma vez; `origem` fica para o link de volta.
const DA_TELA = [...Object.keys(FILTROS_VAZIOS), "vista", "integracao", "aba", "autorizar"];

function lerUrl() {
  const q = new URLSearchParams(window.location.search);
  const filtros = { ...FILTROS_VAZIOS };
  for (const k of Object.keys(filtros)) if (q.has(k)) filtros[k] = LOGICOS.includes(k) ? q.get(k) === "1" : q.get(k);
  return { filtros, vista: q.get("vista") === "pendencias" ? "pendencias" : "contas", conta: Number(q.get("integracao")) || null, aba: q.get("aba") || "geral", autorizar: q.get("autorizar") === "1", origem: q.get("origem") };
}

export default function CentralIntegracoesPage() {
  const inicio = useRef(lerUrl()).current;
  const { api, dados, estado, falha, agora, itens, pendencias, recarregar, atualizarConta } = useCentralIntegracoes();
  const contexto = useVfContext();
  const [filtros, setFiltros] = useState(inicio.filtros);
  const [vista, setVista] = useState(inicio.vista);
  const [ordem, setOrdem] = useState({ campo: "situacao", direcao: "asc" });
  const [agrupado, setAgrupado] = useState(true);
  const [contaAberta, setContaAberta] = useState(inicio.conta);
  const [aba, setAba] = useState(inicio.aba);
  const [autorizacao, setAutorizacao] = useState(null);
  const [historico, setHistorico] = useState(false);
  const [confirmacao, setConfirmacao] = useState(null);
  const [aviso, setAviso] = useState(null);
  const estreita = useMidia(ESTREITA);
  const perfil = dados?.perfil || "gestor"; // sem resposta do servidor, nunca presume admin
  const clienteId = contexto.context?.clienteId ?? null;
  const clienteAtivo = clienteId != null ? nomeDoCliente(contexto) : null;
  const slugDeVolta = contexto.context?.clienteSlug || itens.find((i) => i.conta.id === inicio.conta)?.conta.cliente.slug;
  const voltarParaClientes = `clientes.html${slugDeVolta ? `?cliente=${encodeURIComponent(slugDeVolta)}` : ""}`;

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    for (const k of DA_TELA) q.delete(k);
    for (const [k, v] of Object.entries(filtros)) if (v) q.set(k, v === true ? "1" : v);
    if (vista !== "contas") q.set("vista", vista);
    if (contaAberta) { q.set("integracao", contaAberta); if (aba !== "geral") q.set("aba", aba); }
    window.history.replaceState(null, "", `${window.location.pathname}${q.size ? `?${q}` : ""}`);
  }, [filtros, vista, contaAberta, aba]);

  // Vindo de Clientes e Contas com "Conectar conta": abre o assistente uma vez,
  // só se o servidor entregou essa conta.
  const autorizarInicial = useRef(inicio.autorizar);
  useEffect(() => {
    if (!autorizarInicial.current || !dados) return;
    autorizarInicial.current = false;
    if (inicio.conta && dados.itens.some((i) => i.conta.id === inicio.conta)) setAutorizacao({ contaId: inicio.conta });
  }, [dados, inicio.conta]);

  useEffect(() => {
    if (!aviso) return undefined;
    const t = setTimeout(() => setAviso(null), 4500);
    return () => clearTimeout(t);
  }, [aviso]);

  const mudarFiltros = useCallback((m) => setFiltros((f) => ({ ...f, ...m })), []);
  const contagem = useMemo(() => contarSituacoes(itens, filtros, { clienteId }), [itens, filtros, clienteId]);
  const visiveis = useMemo(() => ordenar(filtrar(itens, filtros, { clienteId }), ordem), [itens, filtros, ordem, clienteId]);
  const pendVisiveis = useMemo(() => {
    const ids = new Set(visiveis.map((i) => i.conta.id));
    return pendencias.filter((p) => ids.has(p.contaId) && (!filtros.pendencia || p.tipo === filtros.pendencia) && (!filtros.soAcao || precisaDeAcao(p)));
  }, [pendencias, visiveis, filtros]);
  const pendAcao = pendVisiveis.filter(precisaDeAcao);
  const filtrando = Object.entries(filtros).some(([k, v]) => v && (k !== "soCliente" || clienteAtivo));
  const itemAberto = itens.find((i) => i.conta.id === contaAberta);
  const semDados = estado === "carregando";

  const abrir = useCallback((id, novaAba = "geral") => { setAba(novaAba); setContaAberta(id); }, []);
  const mudou = useCallback(() => recarregar({ silencioso: true }), [recarregar]);
  const novoLink = (conta) => setAutorizacao({ contaId: conta.id });

  function confirmarIdentidade(conta) {
    setConfirmacao({
      titulo: "Confirmar identidade da loja",
      rotulo: perfil === "admin" ? "Marcar como verificada" : null,
      extra: <BotaoCopiar texto={perguntaAoSeller(conta)} size="md">Copiar pergunta ao seller</BotaoCopiar>,
      corpo: (
        <>
          <dl className="ci-pares"><dt>Conta</dt><dd>{conta.cliente.nome}, {conta.nome}</dd><dt>Loja conectada</dt><dd><span className="vf-mono">{conta.lojaVinculada}</span>{conta.lojaNome && ` · ${conta.lojaNome}`}</dd></dl>
          <p className="ci-texto">{perfil === "admin" ? "Marque como verificada só depois que o seller confirmar que esta loja é desta operação. Seu nome fica no registro." : "Peça a confirmação ao seller e avise a administração, que registra a verificação."}</p>
        </>
      ),
      fazer: async () => { await api.confirmarIdentidade(conta.id, conta.lojaVinculada); await mudou(); setAviso("Identidade verificada."); },
    });
  }
  function renovar(conta, app) {
    setConfirmacao({
      titulo: "Forçar renovação do acesso", rotulo: "Renovar agora",
      corpo: <p className="ci-texto">O sistema já renova sozinho. Force só para investigar uma falha: a chave atual é trocada e uma renovação simultânea pode ser recusada.</p>,
      fazer: async () => { await api.renovarApp(conta.id, app); await mudou(); setAviso("Acesso renovado."); },
    });
  }
  function cancelarLink(conta) {
    setConfirmacao({
      titulo: "Cancelar link de autorização", rotulo: "Cancelar link",
      corpo: <p className="ci-texto">O link enviado ao seller deixa de funcionar na hora. O que ele já autorizou continua conectado.</p>,
      fazer: async () => { await api.revogarAutorizacao(conta.id); await mudou(); setAviso("Link cancelado."); },
    });
  }

  function agir(p, item) {
    const { conta } = item;
    if (p.acao === "gerar_link" || p.acao === "acompanhar_link") {
      // Quem não gera link acompanha pelo painel da conta; quem gera, pelo assistente.
      if (!geraLink(conta, perfil) && (conta.solicitacao || p.acao === "acompanhar_link")) abrir(conta.id);
      else novoLink(conta);
    } else if (p.acao === "confirmar_identidade") confirmarIdentidade(conta);
    else abrir(conta.id, p.acao === "revisar_vinculo" ? "geral" : "apps");
  }

  function menu({ conta, analise }) {
    const completa = analise.eixos.cobertura.estado === "completa";
    const ativo = analise.jornadaSituacao === "ativa";
    const divergente = analise.eixos.identidade.estado === "divergente";
    const motivo = completa ? "Todos os acessos já estão conectados" : divergente && !pedeSuporte(conta) ? "Revise o vínculo antes de gerar um link" : !linkResolve(analise) ? "O acesso que falta precisa do link individual" : undefined;
    // Forçar renovação só existe para a Shopee no servidor.
    const renovavel = conta.marketplace === "shopee" ? analise.apps.filter((a) => a.grant && !a.exigeSeller && !a.lojaDivergente) : [];
    return [
      { rotulo: "Ver detalhes", acao: () => abrir(conta.id) },
      { rotulo: "Ver capacidades", acao: () => abrir(conta.id, "capacidades") },
      { rotulo: "Ver histórico", acao: () => abrir(conta.id, "historico") },
      { separador: true },
      { rotulo: rotuloAutorizacao(conta, analise, perfil), acao: () => novoLink(conta), desabilitado: Boolean(motivo), motivo },
      analise.eixos.identidade.estado === "nao_verificada" && { rotulo: "Confirmar identidade", acao: () => confirmarIdentidade(conta) },
      perfil === "admin" && (renovavel.length || ativo) && { separador: true, titulo: "Administração" },
      perfil === "admin" && renovavel.length && { rotulo: "Forçar renovação…", acao: () => (renovavel.length === 1 ? renovar(conta, renovavel[0].app) : abrir(conta.id, "apps")) },
      perfil === "admin" && ativo && { rotulo: "Cancelar link ativo…", acao: () => cancelarLink(conta) },
    ];
  }

  if (estado === "sem_acesso" || estado === "desligada") {
    const [titulo, texto] = estado === "sem_acesso"
      ? ["Você não tem acesso a esta tela", falha?.message]
      : ["Central de Integrações indisponível", "Este recurso não está ligado neste ambiente."];
    return <div className="vf-page-container ci-page"><VFEmpty className="ci-vazio" title={titulo} actions={<a className="vf-btn vf-btn--secondary" href="painel-contas.html">Ir para o Painel de Contas</a>}>{texto}</VFEmpty></div>;
  }

  let conteudo;
  if (semDados) conteudo = <div className="ci-tabela-moldura ci-espera" role="status" aria-label="Carregando contas"><VFSkeleton count={9} /></div>;
  else if (estado === "erro") conteudo = <VFError className="ci-vazio" title="Não foi possível carregar as integrações" onRetry={() => recarregar()}>{falha?.message} Os filtros foram mantidos.</VFError>;
  else if (dados.vinculo === "nenhum") conteudo = <VFEmpty className="ci-vazio" title="Nenhuma carteira atribuída a você">As contas aparecem aqui quando você faz parte de um Squad. Fale com a coordenação do seu Squad.</VFEmpty>;
  else if (!itens.length) conteudo = <VFEmpty className="ci-vazio" title="Nenhuma conta de marketplace ainda" >As contas cadastradas em Clientes e Contas aparecem aqui, conectadas ou não.</VFEmpty>;
  else if (vista === "pendencias") conteudo = <Pendencias pendencias={pendVisiveis} agora={agora} perfil={perfil} abrirTudo={Boolean(filtros.pendencia)} onAbrir={abrir} onAcao={agir} />;
  else if (!visiveis.length) conteudo = <VFEmpty className="ci-vazio" title="Nenhuma conta neste recorte" actions={<VFButton onClick={() => setFiltros(FILTROS_VAZIOS)}>Limpar filtros</VFButton>}>Mude a busca ou retire algum filtro.</VFEmpty>;
  else if (estreita) conteudo = <ListaContas itens={visiveis} agora={agora} perfil={perfil} onAbrir={abrir} onAcao={agir} />;
  else conteudo = <TabelaContas itens={visiveis} agrupado={agrupado} ordem={ordem} onOrdem={setOrdem} agora={agora} perfil={perfil} contaAberta={contaAberta} onAbrir={abrir} onAcao={agir} menu={menu} />;

  const clientesVisiveis = new Set(visiveis.map((i) => i.conta.cliente.id)).size;
  const resumo = semDados || estado === "erro" ? "" : vista === "pendencias"
    ? `${plural(pendAcao.length, "pendência", "pendências")}${pendVisiveis.length > pendAcao.length ? ` e ${pendVisiveis.length - pendAcao.length} sem urgência` : ""} em ${plural(new Set(pendVisiveis.map((p) => p.contaId)).size, "conta", "contas")}`
    : `${plural(visiveis.length, "conta", "contas")} de ${plural(clientesVisiveis, "cliente", "clientes")}`;
  const nPend = itens.reduce((n, i) => n + i.pendencias.filter(precisaDeAcao).length, 0);

  return (
    <div className="vf-page-container vf-page-container--wide ci-page">
      <header className="ci-cabecalho">
        <div>
          <h1 className="vf-page-header__title">Central de Integrações</h1>
          <p className="ci-linha2">{perfil === "gestor" ? "Sua carteira" : "Todas as carteiras"}{dados && <> · atualizado às {hora(dados.atualizadoEm)}</>}
            {inicio.origem === "clientes" && <> · <a className="ci-link" href={voltarParaClientes}>Voltar para Clientes e Contas</a></>}</p>
        </div>
        <div className="ci-cabecalho__acoes">
          <VFButton variant="ghost" onClick={() => setHistorico(true)} disabled={!itens.length}><Icone nome="historico" /><span>Histórico</span></VFButton>
          <VFButton onClick={() => recarregar()} disabled={estado === "atualizando" || semDados}><Icone nome="atualizar" className={cx(estado === "atualizando" && "ci-girando")} /><span>Atualizar</span></VFButton>
          <VFButton variant="primary" onClick={() => setAutorizacao({})} disabled={semDados || estado === "erro"}><Icone nome="mais" /><span>{perfil === "gestor" && !(dados?.itens || []).some((i) => geraLink(i.conta, perfil)) ? "Solicitar integração" : "Nova integração"}</span></VFButton>
        </div>
      </header>

      {falha && estado === "pronto" && <VFBanner tone="warning" title={`Não foi possível atualizar. Os dados abaixo são das ${hora(dados.atualizadoEm)}.`}>{falha.message}</VFBanner>}

      <Indicadores contagem={contagem} valor={filtros.situacao} onMudar={(situacao) => mudarFiltros({ situacao })} carregando={semDados} indisponivel={estado === "erro"} />

      <div className="ci-vistas">
        <VFTabs ariaLabel="Visualização" value={vista} onValueChange={setVista} tabs={[
          { value: "contas", label: "Contas", panelId: "ci-conteudo" },
          { value: "pendencias", label: <>Pendências {nPend > 0 && <span className="vf-badge">{nPend}</span>}</>, panelId: "ci-conteudo" },
        ]} />
      </div>

      <div className="ci-controles">
        <Filtros filtros={filtros} onMudar={mudarFiltros} squads={dados?.opcoes.squads || []} gestores={dados?.opcoes.gestores || []} />
        <BarraResultado resumo={resumo} filtrando={filtrando} onLimpar={() => setFiltros(FILTROS_VAZIOS)} soAcao={filtros.soAcao} onSoAcao={(soAcao) => mudarFiltros({ soAcao })}
          agrupado={agrupado} onAgrupado={setAgrupado} mostrarAgrupar={vista === "contas" && !estreita}
          clienteAtivo={clienteAtivo} soCliente={filtros.soCliente} onSoCliente={(soCliente) => mudarFiltros({ soCliente })} />
      </div>

      <div id="ci-conteudo" role="tabpanel" aria-busy={estado === "atualizando"}>{conteudo}</div>

      {itemAberto && <DrawerConta key={itemAberto.conta.id} item={itemAberto} aba={aba} onAba={setAba} perfil={perfil} agora={agora} onFechar={() => setContaAberta(null)} onAcao={agir} onRenovar={renovar} onNovoLink={novoLink} />}
      {historico && <DrawerHistorico agora={agora} onFechar={() => setHistorico(false)} onAbrirConta={(id) => { setHistorico(false); abrir(id, "historico"); }} />}
      {autorizacao && <Autorizacao inicial={autorizacao} itens={itens} clientes={dados?.clientes || []} perfil={perfil} api={api} jornadaHabilitada={dados?.jornadaHabilitada} agora={agora} onFechar={() => setAutorizacao(null)} onMudou={mudou} onProgresso={atualizarConta} onAvisar={setAviso} onAbrirConta={abrir} />}
      {confirmacao && <Confirmacao titulo={confirmacao.titulo} rotulo={confirmacao.rotulo} extra={confirmacao.extra} onConfirmar={confirmacao.fazer} onFechar={() => setConfirmacao(null)}>{confirmacao.corpo}</Confirmacao>}
      <div className="vf-toast-stack" role="status" aria-live="polite">{aviso && <div className="vf-toast is-success"><div className="vf-toast__content"><p className="vf-toast__title">{aviso}</p></div></div>}</div>
    </div>
  );
}
