// frontend-react/src/components/financeiro/mesa/ResultadoShopeeApi.jsx
//
// Resultado do fechamento Shopee pela API (metodologia shopee-api-calculo/2.0)
// dentro da mesa do Financeiro V3. Mesmo cartão de destaque e mesma grade de
// números da mesa; o detalhamento (classes, repasses, em andamento,
// composição, pendências, cobertura da extração) fica recolhido.
// Tudo vem de `summary.shopee`; nada é recalculado aqui.
//
// Também exporta StatusShopeeApi: o cartão "conta autorizada / base / pronto"
// do drawer Preparar fechamento.

import { formatarValor, tomDoValor } from "../shared/ValorFinanceiro.jsx";
import { VFButton } from "../../ui/VFButton/index.js";
import { formatarDataHora } from "../../../utils/dates.js";

const FAIXA = {
  utilizavel: { rotulo: "Utilizável", tom: "is-success" },
  parcial: { rotulo: "Parcial", tom: "is-warning" },
  nao_representativa: { rotulo: "NÃO representativa", tom: "is-danger" },
  sem_receita: { rotulo: "Sem receita concluída", tom: "is-warning" },
};

const ORDEM_CLASSES = ["concluida", "emAndamento", "canceladaPaga", "canceladaNaoPaga", "naoPaga", "devolucaoIntegral", "devolucaoEmAndamento"];

function Kpi({ rotulo, valor, tipo = "moeda", apoio = null, chave }) {
  return (
    <div className="vf-fin-mesa-kpi" data-kpi={chave}>
      <span className="vf-fin-mesa-kpi__rotulo">{rotulo}</span>
      <span className="vf-fin-mesa-kpi__valor">{formatarValor(valor, tipo)}</span>
      {apoio && <span className="vf-fin-mesa-kpi__apoio">{apoio}</span>}
    </div>
  );
}

function Linha({ rotulo, valor, tipo = "moeda", nota = null, forte = false }) {
  return (
    <tr>
      <th scope="row" style={forte ? { fontWeight: 600 } : undefined}>{rotulo}</th>
      <td className="vf-num" style={forte ? { fontWeight: 600 } : undefined}>{formatarValor(valor, tipo)}</td>
      <td className="vf-field__hint">{nota}</td>
    </tr>
  );
}

export function ResultadoShopeeApi({ processamento, periodoLabel, onBaixarExcel = null, onPendencias = null }) {
  const s = processamento?.summary || {};
  const x = s.shopee || {};
  const c = x.concluidas || {};
  const a = x.emAndamento || {};
  const bc = x.faturamentoBrutoComercial || {};
  const bp = x.faturamentoPago || {};
  const rot = x.rotulosClasse || {};
  const faixa = FAIXA[s.coberturaCustos] || FAIXA.sem_receita;
  const provisorio = s.statusResultado === "provisorio";
  const naoRepresentativa = s.coberturaCustos === "nao_representativa" || s.coberturaCustos === "sem_receita";
  const bloqueantes = (processamento?.pendencias || []).filter((p) => p.severidade === "bloqueante");
  const pendentes = x.despesasPendentes || [];
  const ev = x.evidenciasNoRepasse || {};
  const cob = s.cobertura || {};
  const tom = tomDoValor(s.finalResult);
  const origem = [
    "vendas: API Shopee",
    processamento?.costsBase ? `custos: base ${processamento.costsBase.nome || processamento.costsBase.slug}` : "custos: sem base vinculada",
    s.extraidoEm ? `extraído em ${formatarDataHora(s.extraidoEm)}` : null,
    s.versaoCalculo,
  ].filter(Boolean).join(" · ");

  return (
    <div className="vf-stack" data-testid="resultado-shopee-api">
      {(provisorio || naoRepresentativa) && (
        <div className={`vf-banner ${naoRepresentativa || bloqueantes.length ? "is-danger" : "is-warning"}`} role="alert">
          <div className="vf-banner__content">
            <p className="vf-banner__title">
              {naoRepresentativa
                ? `Margem NÃO representativa: só ${formatarValor(s.calculatedCoveragePercent, "numero")}% da receita concluída tem custo`
                : "Resultado provisório"}
            </p>
            <p className="vf-banner__description">
              {naoRepresentativa
                ? "O LC e a MC abaixo cobrem apenas as vendas com custo cadastrado e não representam a operação do mês. "
                : ""}
              {bloqueantes.length > 0 ? `${bloqueantes.length} pendência(s) bloqueante(s): ${bloqueantes[0].mensagem}` : ""}
            </p>
          </div>
        </div>
      )}

      <section className="vf-card vf-fin-mesa-destaque" aria-label="Resultado do fechamento Shopee pela API" data-testid="kpis-shopee-api">
        <div className={`vf-fin-mesa-destaque__resultado is-${tom}`} data-kpi="finalResult">
          <span className="vf-fin-mesa-destaque__rotulo">Resultado final · {periodoLabel}</span>
          <span className="vf-fin-mesa-destaque__valor">{s.finalResult === null || s.finalResult === undefined ? "Pendente" : formatarValor(s.finalResult, "moeda")}</span>
          <span className="vf-fin-mesa-destaque__apoio">
            {s.finalResult === null || s.finalResult === undefined
              ? `Informe ${pendentes.join(", ") || "as despesas"} (vazio não é zero)`
              : <>MC final <strong>{formatarValor(s.finalMarginCalculated, "fracao")}</strong> · LC − Ads − Venforce − FULL</>}
          </span>
          <span className="vf-fin-mesa-destaque__origem">{origem}</span>
        </div>
        <div className="vf-fin-mesa-destaque__grade">
          <Kpi chave="brutoComercial" rotulo="Faturamento bruto comercial" valor={bc.aposCupons} apoio={`${bc.pedidos ?? 0} pedidos · após cupons`} />
          <Kpi chave="faturamentoPago" rotulo="Faturamento pago" valor={bp.aposCupons} apoio={`${bp.pedidos ?? 0} pedidos pagos · após cupons`} />
          <Kpi chave="receitaConcluida" rotulo="Receita concluída" valor={c.receitaAposCupons} apoio={`${c.pedidos ?? 0} vendas concluídas`} />
          <Kpi chave="lc" rotulo="Lucro de contribuição" valor={c.lc} apoio={naoRepresentativa ? "parcial — não representativo" : "só vendas concluídas"} />
          <Kpi chave="mc" rotulo="Margem de contribuição" valor={c.mc} tipo="fracao" apoio="sobre a receita com custo" />
          <div className="vf-fin-mesa-kpi" data-kpi="cobertura">
            <span className="vf-fin-mesa-kpi__rotulo">Cobertura de custos</span>
            <span className="vf-fin-mesa-kpi__valor">{c.coberturaCustosPercent === null || c.coberturaCustosPercent === undefined ? "—" : `${formatarValor(c.coberturaCustosPercent, "numero")}%`}</span>
            <span className={`vf-status ${faixa.tom}`}>{faixa.rotulo}</span>
          </div>
        </div>
      </section>

      <section className="vf-card vf-stack vf-stack--sm" aria-labelledby="vf-shopee-api-pedidos">
        <header className="vf-fin-mesa-cascata__cabecalho">
          <div>
            <h3 className="vf-fin-mesa__titulo" id="vf-shopee-api-pedidos">Pedidos e repasses</h3>
            <p className="vf-fin-mesa__descricao">Classe pelo status real do pedido; o LC usa só as concluídas.</p>
          </div>
          <div className="vf-cluster">
            {onPendencias && (processamento?.pendencias || []).length > 0 && (
              <VFButton size="sm" variant="ghost" onClick={onPendencias}>
                Pendências ({processamento.pendencias.length})
              </VFButton>
            )}
            {onBaixarExcel && (
              <VFButton size="sm" onClick={onBaixarExcel}>
                Baixar Excel
              </VFButton>
            )}
          </div>
        </header>
        <table className="vf-table vf-table--compact">
          <thead>
            <tr><th scope="col">Pedidos</th><th scope="col" className="vf-num">Qtd</th><th scope="col" className="vf-num">Após cupons</th></tr>
          </thead>
          <tbody>
            {ORDEM_CLASSES.filter((k) => x.porClasse?.[k]?.pedidos > 0 || k === "concluida").map((k) => (
              <tr key={k} data-classe={k}>
                <th scope="row">{rot[k] || k}</th>
                <td className="vf-num">{x.porClasse?.[k]?.pedidos ?? 0}</td>
                <td className="vf-num">{formatarValor(x.porClasse?.[k]?.aposCupons, "moeda")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="vf-table vf-table--compact">
          <tbody>
            <Linha rotulo="Repasse liquidado (concluídas)" valor={c.repasseLiquidado} nota={`${c.pedidosLiquidados ?? 0} pedidos · payout liberado`} />
            <Linha rotulo="Repasse previsto (concluídas)" valor={c.repassePrevisto} nota={`${c.pedidosPrevistos ?? 0} pedidos · escrow ainda não liberado`} />
            <Linha rotulo="(−) CMV" valor={c.cmv} nota="base de custos vinculada" />
            <Linha rotulo="(−) Impostos" valor={c.imposto} nota="alíquota da base × preço antes do cupom" />
            <Linha rotulo="Lucro de contribuição" valor={c.lc} forte nota={`receita com custo ${formatarValor(c.receitaComCusto, "moeda")} · sem custo ${formatarValor(c.receitaSemCusto, "moeda")}`} />
            <Linha rotulo="Em andamento — LC previsto (fora do LC)" valor={a.lc} nota={`${a.pedidos ?? 0} pedidos · receita ${formatarValor(a.receitaAposCupons, "moeda")} · MC ${formatarValor(a.mc, "fracao")}`} />
            <Linha rotulo="Ads" valor={s.adsTotal} nota={s.adsTotal === null || s.adsTotal === undefined ? "pendente" : null} />
            <Linha rotulo="Taxa Venforce" valor={s.venforceTotal} nota={s.venforceTotal === null || s.venforceTotal === undefined ? "pendente" : null} />
            <Linha rotulo="FULL" valor={s.fullCostTotal} nota={s.fullCostTotal === null || s.fullCostTotal === undefined ? "pendente" : null} />
          </tbody>
        </table>

        <details className="vf-fin-disclosure">
          <summary>Composição financeira (já descontada no repasse)</summary>
          <table className="vf-table vf-table--compact">
            <tbody>
              <Linha rotulo="Comissão (líquida)" valor={ev.comissao} />
              <Linha rotulo="Taxa de serviço (líquida)" valor={ev.servico} />
              <Linha rotulo="Taxa de transação" valor={ev.transacao} />
              <Linha rotulo="Frete real" valor={ev.frete} />
              <Linha rotulo="Afiliados (AMS)" valor={ev.afiliados} nota="não lançar de novo em Afiliados" />
              <Linha rotulo="Recarga de Ads" valor={ev.recargaAds} nota="não lançar de novo em Ads" />
            </tbody>
          </table>
          <p className="vf-field__hint">Esses valores já estão dentro do repasse da Shopee e não são deduzidos de novo. O Excel traz cada pedido, componente e regra de cobrança.</p>
        </details>

        <details className="vf-fin-disclosure">
          <summary>Cobertura da extração</summary>
          <p className="vf-field__hint">
            {cob.pedidosListados ?? "—"} pedidos listados · {cob.comDetalhe ?? "—"} com detalhe · {cob.comEscrow ?? "—"} com financeiro ·{" "}
            {(cob.pedidosComErro || []).length} com erro · liberações {cob.liberacoesDisponiveis ? "disponíveis" : "INDISPONÍVEIS (todo repasse é previsto)"}
          </p>
        </details>

        {(processamento?.pendencias || []).length > 0 && (
          <details className="vf-fin-disclosure" id="pendencias-shopee-api">
            <summary>Pendências ({processamento.pendencias.length})</summary>
            <ul className="vf-stack vf-stack--sm">
              {processamento.pendencias.slice(0, 50).map((p, i) => (
                <li key={`${p.codigo}-${p.pedido || i}`} className="vf-field__hint">
                  <span className={`vf-status ${p.severidade === "bloqueante" ? "is-danger" : p.severidade === "atencao" ? "is-warning" : "is-info"}`}>{p.severidade}</span>{" "}
                  {p.mensagem}
                </li>
              ))}
            </ul>
            {processamento.pendencias.length > 50 && <p className="vf-field__hint">E mais {processamento.pendencias.length - 50} — veja a aba 12 do Excel.</p>}
          </details>
        )}
      </section>
    </div>
  );
}

export function StatusShopeeApi({ status, aviso = null }) {
  if (status.status === "carregando" || status.status === "inativo") {
    return (
      <div className="vf-fin-base is-carregando">
        <span className="vf-spinner vf-spinner--sm" aria-hidden="true" />
        <span className="vf-fin-base__texto">Verificando a conta na API Shopee…</span>
      </div>
    );
  }
  if (status.status === "erro") {
    const codigo = status.erro?.codigo;
    return (
      <div className="vf-fin-base is-ausente" role="alert">
        <div className="vf-fin-base__principal">
          <span className="vf-fin-base__marca" aria-hidden="true">!</span>
          <div className="vf-fin-base__corpo">
            <p className="vf-fin-base__titulo">
              {codigo === "FECHAMENTO_API_FORA_DO_PILOTO" ? "Conta fora do piloto da API Shopee" : "Não foi possível verificar a conta"}
            </p>
            <p className="vf-fin-base__detalhe">{status.erro?.message || "Tente de novo."}</p>
          </div>
        </div>
      </div>
    );
  }
  const g = status.grant;
  const base = status.base;
  // Apta = app + grant. Sem base dá para processar (o LC fica pendente).
  const apta = status.appConfigurado && status.autorizada;
  const itens = [
    { ok: status.appConfigurado, texto: status.appConfigurado ? "App ERP da Shopee configurado" : "App ERP da Shopee NÃO configurado no servidor" },
    {
      ok: status.autorizada,
      texto: g
        ? status.autorizada
          ? `Conta autorizada (loja ${g.shopId})${g.vencido ? " · token será renovado na extração" : ""}`
          : `Autorização ${g.status}: reautorize a loja`
        : "Conta sem autorização do app ERP",
    },
    {
      ok: !!base?.vinculada,
      aviso: !base?.vinculada,
      texto: base?.vinculada ? `Base de custos: ${base.nome || base.slug || "vinculada"}` : "Sem base de custos: o LC não será calculado (custo ausente não vira zero)",
    },
  ];
  return (
    <div className={`vf-fin-base ${apta ? "is-encontrada" : "is-ausente"}`}>
      <div className="vf-fin-base__principal">
        <span className="vf-fin-base__marca" aria-hidden="true">{apta ? "✓" : "!"}</span>
        <div className="vf-fin-base__corpo">
          <p className="vf-fin-base__titulo">{apta ? "Conta autorizada e apta ao processamento" : "Conta ainda não está apta"}</p>
          {itens.map((i) => (
            <p key={i.texto} className="vf-fin-base__detalhe">
              {i.ok ? "✓" : i.aviso ? "!" : "✕"} {i.texto}
            </p>
          ))}
          <p className="vf-fin-base__nota">
            Processar extrai os pedidos do mês direto da Shopee (somente leitura). Pode levar alguns minutos; abrir a página não extrai nada.
          </p>
          {aviso && <p className="vf-field__hint" role="status">{aviso}</p>}
        </div>
      </div>
    </div>
  );
}
