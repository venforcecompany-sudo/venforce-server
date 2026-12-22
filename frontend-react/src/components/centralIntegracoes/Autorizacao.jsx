// Nova autorização: conta → loja → aplicativos → revisão → envio e acompanhamento.
// As regras são as da jornada unificada (shopeeJornadaController.js): loja já
// vinculada não se edita, link novo cancela o anterior, o link só aparece uma vez.
import { useEffect, useMemo, useRef, useState } from "react";
import { VFBanner, VFButton, VFField, VFInput, VFSelect, VFStatus } from "../ui/index.js";
import { cx } from "../../utils/cx.js";
import { APPS, ESTADO_APP, MARKETPLACES } from "../../utils/integracoes/modelo.js";
import { mensagemSeller } from "../../utils/integracoes/mensagem.js";
import { dataHora, relativo } from "../../utils/integracoes/formato.js";
import { Icone } from "./icones.jsx";
import { Modal } from "./Modal.jsx";
import { BotaoCopiar, EstadoApp, LogoMarketplace } from "./partes.jsx";
import { geraLink, pedeSuporte } from "./acoes.js";

const PASSOS = [["conta", "Conta"], ["loja", "Loja"], ["apps", "Aplicativos"], ["revisao", "Revisão"], ["envio", "Envio"]];
const PASSO_PROGRESSO = 20_000;
const VALIDADES = [[24, "24 horas"], [48, "48 horas"], [72, "72 horas"], [168, "7 dias"]];

function Passos({ atual }) {
  const i = PASSOS.findIndex(([id]) => id === atual);
  return (
    <ol className="ci-passos" aria-label="Etapas">
      {PASSOS.map(([id, rotulo], n) => (
        <li key={id} className={cx(n < i && "is-feito", n === i && "is-atual")} aria-current={n === i ? "step" : undefined}>
          <span className="ci-passos__n">{n < i ? <Icone nome="ok" tam={12} /> : n + 1}</span><span className="ci-passos__rotulo">{rotulo}</span>
        </li>
      ))}
    </ol>
  );
}

function Progresso({ item, agora }) {
  const { analise, conta } = item;
  const { conectados, total } = analise.eixos.cobertura;
  const j = conta.jornada;
  return (
    <section className="ci-progresso" aria-live="polite">
      <header>
        <h3>{conectados} de {total} {total > 1 ? "aplicativos autorizados" : "autorização concedida"}</h3>
        <span className="ci-linha2">{analise.jornadaSituacao === "ativa" ? (j.ultimoAcessoEm ? `Seller abriu o link ${relativo(j.ultimoAcessoEm, agora)}` : "Seller ainda não abriu o link") : null}</span>
      </header>
      <ul>
        {analise.apps.map((a) => <li key={a.app}><span>{APPS[a.app].rotulo}</span><EstadoApp analise={a} /></li>)}
      </ul>
    </section>
  );
}

// Cadastro é sempre o de Clientes e Contas: daqui só se chega lá, com volta marcada.
function CaminhosDeCadastro({ cliente, marketplace }) {
  const novaConta = cliente?.slug && MARKETPLACES[marketplace]?.disponivel
    ? `clientes.html?${new URLSearchParams({ cliente: cliente.slug, acao: "nova-conta", mp: marketplace, retorno: "central" })}` : null;
  return (
    <p className="ci-nota ci-caminhos">
      {novaConta && <><a className="ci-link" href={novaConta}>Adicionar conta {MARKETPLACES[marketplace].rotulo} a {cliente.nome}</a> · </>}
      <a className="ci-link" href="clientes.html?acao=novo-cliente&retorno=central">Cadastrar novo cliente</a>
    </p>
  );
}

export function Autorizacao({ inicial, itens, clientes, perfil, api, jornadaHabilitada, agora, onFechar, onMudou, onProgresso, onAvisar, onAbrirConta }) {
  const itemInicial = itens.find((i) => i.conta.id === inicial?.contaId);
  const [clienteId, setClienteId] = useState(itemInicial ? String(itemInicial.conta.cliente.id) : "");
  const [marketplace, setMarketplace] = useState(itemInicial?.conta.marketplace || "");
  const [contaId, setContaId] = useState(itemInicial?.conta.id || null);
  const linkEmAndamento = itemInicial?.analise.jornadaSituacao === "ativa" && geraLink(itemInicial.conta, perfil);
  const [passo, setPasso] = useState(linkEmAndamento ? "envio" : itemInicial ? "loja" : "conta");
  const [shopId, setShopId] = useState("");
  const [erroLoja, setErroLoja] = useState(null);
  const [apps, setApps] = useState(null);
  const [validade, setValidade] = useState(72);
  const [ciente, setCiente] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState(null);
  const [gerado, setGerado] = useState(null); // { link, jornada, apps } — some ao fechar
  const [solicitado, setSolicitado] = useState(false);
  const corpo = useRef(null);

  const item = itens.find((i) => i.conta.id === contaId) || null;
  const conta = item?.conta;
  const analise = item?.analise;
  const meli = marketplace === "meli";
  const admin = perfil === "admin";
  // Quem gera nesta conta vem do servidor; o resto só pede (ou pede suporte, no conflito).
  const gera = conta ? geraLink(conta, perfil) : admin || itens.some((i) => geraLink(i.conta, perfil));
  const suporte = pedeSuporte(conta);
  const loja = conta?.lojaVinculada || shopId.trim() || null;
  // O link unificado não pede de novo um app desligado da loja na própria Shopee.
  const pedivel = (a) => a.exigeSeller && a.linkUnificado;
  const faltando = analise ? analise.apps.filter(pedivel).map((a) => a.app) : [];
  const pedidos = apps ? apps.filter((a) => faltando.includes(a)) : faltando;
  const completa = analise?.eixos.cobertura.estado === "completa";
  const ativo = analise?.jornadaSituacao === "ativa";
  const bloqueio = !analise || completa || passo === "envio" ? null
    : analise.eixos.identidade.estado === "divergente" && !suporte ? ["Loja divergente nesta conta", "Antes de um link novo, revise o vínculo: há um acesso concedido por outra loja."]
    : !faltando.length ? ["O link unificado não resolve esta conta", "O acesso que falta foi desligado na Shopee e precisa do link individual, em Shopee, na Administração."]
    : !meli && !jornadaHabilitada && gera ? ["Links unificados desligados no servidor", "Peça à equipe técnica para ligar a autorização unificada da Shopee."] : null;
  const contasDoCliente = useMemo(() => itens.filter((i) => String(i.conta.cliente.id) === clienteId && i.conta.marketplace === marketplace), [itens, clienteId, marketplace]);

  useEffect(() => { corpo.current?.closest(".vf-modal__body")?.scrollTo?.({ top: 0 }); }, [passo]);

  // Enquanto o link está com o seller: uma leitura leve desta conta, só com o
  // assistente aberto e a aba à vista.
  const acompanhando = passo === "envio" && !solicitado && !completa && (ativo || (meli && gerado));
  useEffect(() => {
    if (!acompanhando) return undefined;
    const t = setInterval(() => { if (document.visibilityState === "visible") onProgresso(contaId).catch(() => {}); }, PASSO_PROGRESSO);
    return () => clearInterval(t);
  }, [acompanhando, contaId, onProgresso]);

  function escolherConta(id) {
    setContaId(id); setShopId(""); setErroLoja(null); setApps(null); setCiente(false); setGerado(null); setErro(null);
  }
  function escolherMarketplace(m) {
    setMarketplace(m);
    const lista = itens.filter((i) => String(i.conta.cliente.id) === clienteId && i.conta.marketplace === m);
    escolherConta(lista.length === 1 ? lista[0].conta.id : null);
  }

  async function tentar(fn) {
    setOcupado(true); setErro(null);
    try { return await fn(); } catch (e) { setErro(e.message); return null; } finally { setOcupado(false); }
  }

  async function sairDaLoja() {
    if (!conta.lojaVinculada && !meli) {
      if (!shopId.trim()) { setErroLoja("Informe o Shop ID da loja desta conta."); return; }
      setOcupado(true);
      try { await api.validarLoja(contaId, shopId.trim()); } catch (e) { setErroLoja(e.message); return; } finally { setOcupado(false); }
    }
    setErroLoja(null);
    setPasso("apps");
  }

  async function concluir() {
    if (!gera) {
      const r = await tentar(() => api.solicitarAutorizacao(contaId, conta.lojaVinculada || shopId.trim() || null));
      if (r) { setSolicitado(true); setPasso("envio"); onMudou(); }
      return;
    }
    const r = await tentar(() => api.gerarAutorizacao(contaId, meli ? {} : { apps: pedidos, shopIdEsperado: loja, validadeHoras: admin ? validade : undefined, confirmarSubstituicao: ativo && ciente }));
    if (r) { setGerado({ ...r, apps: pedidos }); setPasso("envio"); setCiente(false); await onMudou(); }
  }

  async function revogar() {
    const r = await tentar(() => api.revogarAutorizacao(contaId));
    if (r) { setGerado(null); await onMudou(); onAvisar("Link cancelado. O seller não consegue mais usá-lo."); }
  }

  const avancar = {
    conta: { rotulo: "Continuar", pode: Boolean(conta), fazer: () => setPasso("loja") },
    loja: { rotulo: "Continuar", pode: true, fazer: sairDaLoja },
    apps: { rotulo: "Revisar", pode: pedidos.length > 0, fazer: () => setPasso("revisao") },
    revisao: { rotulo: !gera ? (suporte ? "Enviar pedido de suporte" : "Enviar solicitação") : meli ? "Mostrar link" : ativo ? "Cancelar o atual e gerar novo" : "Gerar link", pode: !(ativo && gera) || ciente, fazer: concluir },
  }[passo];
  const voltar = { loja: "conta", apps: "loja", revisao: "apps" }[passo];

  const rodape = passo === "envio" ? (
    <>
      {analise && !completa && !meli && !ativo && !solicitado && <VFButton variant="primary" onClick={() => { setGerado(null); setErro(null); setPasso("loja"); }}>Gerar novo link</VFButton>}
      {ativo && !solicitado && admin && <VFButton variant="ghost" onClick={revogar} disabled={ocupado}>Cancelar link</VFButton>}
      {ativo && !gerado && !solicitado && gera && <VFButton onClick={() => setPasso("revisao")}>Gerar outro link</VFButton>}
      {(completa || solicitado) && conta && <VFButton onClick={() => { onFechar(); onAbrirConta(conta.id); }}>Ver conta</VFButton>}
      <VFButton variant={ativo || completa || solicitado || meli ? "primary" : "secondary"} onClick={onFechar}>Concluir</VFButton>
    </>
  ) : (
    <>
      {voltar && <VFButton variant="ghost" onClick={() => { setErro(null); setPasso(voltar); }} disabled={ocupado}>Voltar</VFButton>}
      <VFButton variant="primary" onClick={avancar.fazer} disabled={!avancar.pode || completa || (Boolean(bloqueio) && passo !== "conta")} loading={ocupado}>{avancar.rotulo}</VFButton>
    </>
  );

  const tentativa = item?.pendencias.find((p) => p.codigo === "TENTATIVA_OUTRA_LOJA");
  const msg = gerado && mensagemSeller({ conta, link: gerado.link, apps: gerado.apps, jornada: gerado.jornada });
  const jaTemConta = conta ? `${conta.cliente.nome} · ${conta.nome}` : "Escolha a conta que vai receber a autorização";

  return (
    <Modal largo titulo={passo === "envio" && linkEmAndamento && !gerado ? "Acompanhar autorização" : !gera ? (suporte ? "Solicitar suporte" : "Solicitar autorização") : "Nova autorização"} descricao={jaTemConta} onFechar={onFechar} topo={<Passos atual={passo} />} rodape={rodape} className="ci-autorizacao">
      <div ref={corpo} className="ci-passo">
        {erro && <VFBanner tone="danger" title={erro} />}
        {completa && passo !== "envio" && passo !== "conta" && <VFBanner tone="success" title="Integração completa">Todos os acessos desta conta já estão conectados. Não há o que autorizar.</VFBanner>}

        {bloqueio && passo !== "conta" && <VFBanner tone="warning" title={bloqueio[0]}>{bloqueio[1]}</VFBanner>}

        {passo === "conta" && (
          <>
            <VFField label="Cliente" required>
              <VFSelect value={clienteId} onChange={(e) => { setClienteId(e.target.value); setMarketplace(""); escolherConta(null); }} placeholder="Selecione o cliente"
                options={[...clientes].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")).map((c) => ({ value: String(c.id), label: c.nome }))} />
            </VFField>
            <fieldset className="ci-opcoes" disabled={!clienteId}>
              <legend className="vf-field__label">Marketplace</legend>
              {Object.entries(MARKETPLACES).map(([id, m]) => (
                <button key={id} type="button" className={cx("ci-opcao", marketplace === id && "is-active")} aria-pressed={marketplace === id} disabled={!m.disponivel} onClick={() => escolherMarketplace(id)}>
                  <img src={m.icone} alt="" width="20" height="20" /><span>{m.rotulo}{!m.disponivel && <span className="ci-linha2">Em breve</span>}</span>
                </button>
              ))}
            </fieldset>
            {marketplace && (contasDoCliente.length ? (
              <fieldset className="ci-opcoes ci-opcoes--lista">
                <legend className="vf-field__label">Conta</legend>
                {contasDoCliente.map((i) => (
                  <label key={i.conta.id} className={cx("ci-opcao vf-radio", contaId === i.conta.id && "is-active")}>
                    <input type="radio" name="conta" checked={contaId === i.conta.id} onChange={() => escolherConta(i.conta.id)} />
                    <span className="ci-min0"><span className="ci-linha1">{i.conta.nome}</span><span className="ci-linha2">{i.conta.lojaVinculada ? <>Loja <span className="vf-mono">{i.conta.lojaVinculada}</span></> : "Sem loja vinculada"}</span></span>
                    <span className="ci-opcao__fim">{i.analise.eixos.cobertura.conectados} de {i.analise.eixos.cobertura.total}</span>
                  </label>
                ))}
              </fieldset>
            ) : <VFBanner tone="info" title={`Este cliente não tem conta ${MARKETPLACES[marketplace].rotulo} cadastrada`}>{perfil === "admin" ? "Adicione a conta pelo cadastro: ao criar, você volta para cá para autorizar." : "Peça à administração para cadastrar a conta em Clientes e Contas."}</VFBanner>)}
            {perfil === "admin" && <CaminhosDeCadastro cliente={clientes.find((c) => String(c.id) === clienteId)} marketplace={marketplace} />}
          </>
        )}

        {passo === "loja" && conta && (conta.lojaVinculada ? (
          <>
            <VFField label={MARKETPLACES[marketplace].rotuloLoja} hint="A autorização só será aceita se vier desta loja.">
              <div className="ci-travado"><VFInput value={conta.lojaVinculada} readOnly className="vf-mono" /><Icone nome="cadeado" tam={14} /></div>
            </VFField>
            <p className="ci-texto">{conta.lojaNome ? `${conta.lojaNome} já está vinculada` : "Esta loja já está vinculada"} a esta conta. Para trocar de loja é preciso uma correção de vínculo, feita pela equipe técnica: ela separa o histórico das duas lojas.</p>
          </>
        ) : meli ? (
          <p className="ci-texto">O Mercado Livre identifica o vendedor no momento da autorização. Confirme com o seller qual usuário ele vai usar: a primeira conta autorizada fica vinculada aqui.</p>
        ) : (
          <>
            <VFField label="Loja esperada (Shop ID)" required error={erroLoja}
              hint={erroLoja ? undefined : "Confirme com o seller. Se ele entrar com outra loja, a autorização é recusada."}>
              <VFInput inputMode="numeric" autoComplete="off" className="vf-mono" placeholder="Só números" value={shopId} onChange={(e) => { setShopId(e.target.value); setErroLoja(null); }} onKeyDown={(e) => { if (e.key === "Enter" && !bloqueio) sairDaLoja(); }} />
            </VFField>
            {conta.exigeLojaEsperada && <VFBanner tone="warning" title="Conta com vínculo corrigido">A loja que estava aqui pertence a outra conta.{conta.lojaSugerida && <> Loja registrada na correção: <button type="button" className="ci-link vf-mono" onClick={() => { setShopId(conta.lojaSugerida); setErroLoja(null); }}>{conta.lojaSugerida}</button></>}</VFBanner>}
            {conta.solicitacao?.shopIdEsperado && <p className="ci-nota">{conta.solicitacao.por} pediu com o Shop ID <button type="button" className="ci-link vf-mono" onClick={() => { setShopId(conta.solicitacao.shopIdEsperado); setErroLoja(null); }}>{conta.solicitacao.shopIdEsperado}</button>.</p>}
          </>
        ))}

        {passo === "apps" && conta && (meli ? (
          <p className="ci-texto">O Mercado Livre concede um acesso único, que cobre pedidos, anúncios e promoções. Não há aplicativos para escolher.</p>
        ) : (
          <>
            <p className="ci-texto">O link pede só o que falta. O que já está conectado não é afetado.</p>
            <div className="ci-opcoes ci-opcoes--lista">
              {analise.apps.map((a) => {
                const caps = analise.capacidades.filter((c) => c.app === a.app);
                const marcado = !a.exigeSeller || pedidos.includes(a.app);
                return (
                  <label key={a.app} className={cx("ci-opcao vf-check", marcado && pedivel(a) && "is-active")}>
                    <input type="checkbox" checked={marcado} disabled={!pedivel(a)} onChange={(e) => setApps(e.target.checked ? [...pedidos, a.app] : pedidos.filter((x) => x !== a.app))} />
                    <span className="ci-min0"><span className="ci-linha1">{APPS[a.app].rotulo}</span><span className="ci-linha2">{caps.length ? caps.map((c) => c.rotulo).join(", ") : "Nenhuma função do Portal depende dele hoje"}{!a.linkUnificado ? ". Precisa do link individual" : ""}</span></span>
                    <span className="ci-opcao__fim"><VFStatus tone={ESTADO_APP[a.estado].tom}>{ESTADO_APP[a.estado].curto || ESTADO_APP[a.estado].rotulo}</VFStatus></span>
                  </label>
                );
              })}
            </div>
            {!completa && !pedidos.includes("erp") && faltando.includes("erp") && <p className="ci-nota is-warning">Sem o ERP, o fechamento financeiro pela API continua indisponível nesta conta.</p>}
          </>
        ))}

        {passo === "revisao" && conta && (
          <>
            <dl className="ci-pares ci-revisao">
              <dt>Conta</dt><dd className="ci-revisao__conta"><LogoMarketplace marketplace={marketplace} tam={16} />{conta.cliente.nome}, {conta.nome}</dd>
              <dt>{MARKETPLACES[marketplace].rotuloLoja}</dt><dd>{loja ? <span className="vf-mono">{loja}</span> : meli ? "Definido na autorização" : "Não informado"}</dd>
              <dt>{meli ? "Acesso" : "Aplicativos"}</dt><dd>{meli ? "Autorização única da conta" : pedidos.map((a) => APPS[a].rotulo).join(", ")}</dd>
              {meli && <><dt>Validade</dt><dd>O link é fixo desta conta e não expira</dd></>}
            </dl>
            {!meli && admin && <VFField label="Validade do link" className="ci-validade"><VFSelect value={validade} onChange={(e) => setValidade(Number(e.target.value))} options={VALIDADES.map(([value, label]) => ({ value, label }))} /></VFField>}
            {ativo && gera && (
              <VFBanner tone="warning" title="Já existe um link ativo para esta conta">
                Gerado em {dataHora(conta.jornada.criadoEm)}, expira {relativo(conta.jornada.expiraEm, agora)}. Ao gerar outro, o link que o seller já recebeu deixa de funcionar. Os aplicativos que ele já autorizou continuam conectados.
                <label className="vf-check ci-ciente"><input type="checkbox" checked={ciente} onChange={(e) => setCiente(e.target.checked)} />Entendi, vou enviar o novo link ao seller</label>
              </VFBanner>
            )}
            {!meli && gera && !admin && <p className="ci-nota">O link vale pelo prazo padrão da Central. A loja esperada fica a mesma de antes e não pode ser trocada por aqui.</p>}
            {!gera && (suporte
              ? <p className="ci-nota">Esta conta tem um conflito de identidade: só a administração confere os cadastros e gera o link. O pedido fica registrado nesta conta.</p>
              : <p className="ci-nota">Só a administração e quem responde por esta carteira geram o link. O pedido fica registrado nesta conta com estes dados. Avise a administração, que gera o link para você repassar ao seller.</p>)}
          </>
        )}

        {passo === "envio" && conta && (
          solicitado ? <VFBanner tone="success" title="Solicitação registrada">O pedido aparece na conta para a administração até o link ser gerado. O Portal não envia aviso: combine com quem vai gerar.</VFBanner> : (
            <>
              {completa ? <VFBanner tone="success" title="Integração completa">{analise.eixos.identidade.estado === "verificada" ? "Todos os acessos foram autorizados na loja esperada." : "Todos os acessos foram autorizados. Falta confirmar com o seller se a loja é a certa."}</VFBanner>
                : tentativa ? <VFBanner tone="danger" title={tentativa.titulo}>{tentativa.evidencia} Essa tentativa não conectou nada.{ativo ? " O link continua valendo: o seller pode tentar com a loja certa." : ""}</VFBanner>
                : analise.jornadaSituacao === "expirada" ? <VFBanner tone="warning" title="O link expirou">{analise.eixos.cobertura.conectados ? "O que já foi autorizado continua conectado. O novo link pede só o restante." : "O seller não concluiu a tempo. Gere um novo link para continuar."}</VFBanner>
                : analise.jornadaSituacao === "revogada" ? <VFBanner tone="info" title="Link cancelado">Gere um novo link quando quiser retomar.</VFBanner> : null}
              {gerado && !completa && (ativo || meli) && (
                <section className="ci-envio">
                  <VFField label="Link de autorização" hint={meli ? "O link é o mesmo toda vez para esta conta." : "O link não fica salvo: copie antes de fechar."}>
                    <VFInput readOnly value={gerado.link} className="vf-mono" onFocus={(e) => e.target.select()} />
                  </VFField>
                  <VFField label="Mensagem para o seller"><textarea className="vf-textarea ci-mensagem" readOnly value={msg} rows={11} /></VFField>
                  <div className="ci-envio__acoes"><BotaoCopiar texto={msg} variant="primary">Copiar mensagem</BotaoCopiar><BotaoCopiar texto={gerado.link}>Copiar só o link</BotaoCopiar></div>
                </section>
              )}
              {!gerado && ativo && <p className="ci-texto">Link gerado em {dataHora(conta.jornada.criadoEm)}, expira {relativo(conta.jornada.expiraEm, agora)}. Por segurança ele não pode ser exibido de novo; se o seller perdeu o link, gere outro.</p>}
              <Progresso item={item} agora={agora} />
              {acompanhando && <p className="ci-nota">O progresso se atualiza sozinho enquanto esta janela estiver aberta.</p>}
            </>
          )
        )}
      </div>
    </Modal>
  );
}
