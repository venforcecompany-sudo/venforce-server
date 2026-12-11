// frontend-react/src/components/financeiro/mesa/ResultadoShopeeApi.jsx
//
// Resultado do fechamento Shopee pela API (metodologia shopee-api-calculo/2.0)
// dentro da mesa do Financeiro V3. Hierarquia:
//   1. destaque: resultado final + bruto comercial, pago, receita concluída, LC, MC, cobertura;
//   2. "Da receita ao resultado": a formação do LC das vendas concluídas, com as
//      deduções e créditos que a Shopee já aplicou DENTRO do repasse (nada é
//      descontado duas vezes) e o resíduo de conciliação à vista;
//   3. desempenho comercial: todos os pedidos por classe, perdas, em andamento;
//   4. detalhamento recolhido: pedidos (filtro/busca), regras de cobrança,
//      evidências do repasse, cobertura da extração, pendências.
// Tudo vem da resposta do servidor (o mesmo resultado do Excel); nada é
// recalculado aqui — a cascata só ORGANIZA componentes que o motor somou.
//
// Também exporta StatusShopeeApi (conta autorizada / base) e
// OrigemExtracaoShopee (extração gravada × nova extração) do drawer Preparar.

import { useMemo, useState } from "react";
import { formatarValor, tomDoValor } from "../shared/ValorFinanceiro.jsx";
import { VFButton } from "../../ui/VFButton/index.js";
import { formatarDataHora } from "../../../utils/dates.js";
import { GRUPOS_PENDENCIA_SHOPEE, classificarPendenciasShopee } from "../../../utils/financeiro/pendenciasShopeeApi.js";

const FAIXA = {
  utilizavel: { rotulo: "Utilizável", tom: "is-success" },
  parcial: { rotulo: "Parcial", tom: "is-warning" },
  nao_representativa: { rotulo: "NÃO representativa", tom: "is-danger" },
  sem_receita: { rotulo: "Sem receita concluída", tom: "is-warning" },
};

const ORDEM_CLASSES = ["concluida", "emAndamento", "canceladaPaga", "canceladaNaoPaga", "naoPaga", "devolucaoIntegral", "devolucaoEmAndamento"];
const ROTULO_TIPO_REGRA = { comissao: "Comissão", servico: "Taxa de serviço", transacao: "Taxa de transação" };
const POR_PAGINA = 20;

const vazio = (v) => v === null || v === undefined || !Number.isFinite(Number(v));
const num = (v) => (vazio(v) ? 0 : Number(v));
const r2 = (v) => Math.round(v * 100) / 100;
// MC/MC final: fração do motor → "13,64%" (duas casas, sem arredondar a 13,6%).
const mc2 = (v) => (vazio(v) ? "—" : `${(Number(v) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`);
const pct = (v) => (vazio(v) ? "—" : `${Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`);

function Kpi({ rotulo, valor, tipo = "moeda", apoio = null, chave, texto = null, tom = null }) {
  return (
    <div className={`vf-fin-mesa-kpi${tom ? ` is-${tom}` : ""}`} data-kpi={chave}>
      <span className="vf-fin-mesa-kpi__rotulo">{rotulo}</span>
      <span className="vf-fin-mesa-kpi__valor">{texto ?? formatarValor(valor, tipo)}</span>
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

// Degraus da cascata das vendas concluídas. Cada degrau é um total do motor
// (receita, cupons, componentes do escrow, repasse, CMV, imposto, LC, despesas).
// O resíduo (repasse − soma dos componentes mostrados) aparece explícito como
// "Outros componentes do repasse" — nunca é escondido nem redistribuído.
export function degrausShopee(summary) {
  const s = summary || {};
  const x = s.shopee || {};
  const c = x.concluidas || {};
  const k = x.composicaoConcluidas || {};
  const passos = [];
  const total = (chave, rotulo, valor, extra = {}) => passos.push({ chave, rotulo, valor, tipo: "total", ...extra });
  const mov = (chave, rotulo, valor, nota) => {
    if (vazio(valor) || Math.abs(Number(valor)) < 0.005) return;
    passos.push({ chave, rotulo, valor: Number(valor), tipo: Number(valor) < 0 ? "saida" : "entrada", nota });
  };

  total("receitaAntes", "Receita concluída", c.receitaAntesCupons);
  mov("cupons", "(−) Cupons", -num(c.cupons));
  total("receitaApos", "Receita após cupons", c.receitaAposCupons, { soma: true });
  mov("comissao", "(−) Comissão", -num(k.comissaoBruta));
  mov("servico", "(−) Taxa de serviço", -num(k.servicoBruto));
  mov("transacao", "(−) Transação", -Math.abs(num(k.transacao)));
  mov("processamento", "(−) Processamento", -Math.abs(num(k.processamento)));
  mov("freteComprador", "(+) Frete comprador", num(k.freteComprador));
  mov("freteRebate", "(+) Subsídio frete", num(k.freteRebateShopee));
  mov("freteReal", "(−) Frete real", -Math.abs(num(k.freteReal)));
  const mostrados = passos.filter((p) => p.tipo !== "total" && p.chave !== "cupons").reduce((a, p) => a + p.valor, 0);
  const repasse = c.repasse;
  if (!vazio(repasse) && !vazio(c.receitaAposCupons)) {
    const residuo = r2(Number(repasse) - Number(c.receitaAposCupons) - mostrados);
    mov("residuo", "(±) Outros no repasse", residuo, "afiliados, recarga de Ads, reembolsos, ajustes — ver Excel");
  }
  total("repasse", "Repasse Shopee", repasse, {
    soma: true,
    nota: `liquidado ${formatarValor(c.repasseLiquidado, "moeda")} · previsto ${formatarValor(c.repassePrevisto, "moeda")}`,
  });
  mov("cmv", "(−) CMV", -num(c.cmv));
  mov("imposto", "(−) Impostos", -num(c.imposto));
  total("lc", "Lucro de contribuição", c.lc, { soma: true, nota: `MC ${mc2(c.mc)} sobre a receita com custo` });
  const desp = [
    ["ads", "(−) Ads", s.adsTotal],
    ["venforce", "(−) Venforce", s.venforceTotal],
    ["afiliados", "(−) Afiliados", s.affiliatesTotal],
    ["full", "(−) FULL", s.fullCostTotal],
  ];
  for (const [chave, rotulo, v] of desp) {
    if (vazio(v)) passos.push({ chave, rotulo, valor: null, tipo: "pendente", nota: "não informado" });
    else mov(chave, rotulo, -Math.abs(Number(v)));
  }
  total("final", "Resultado final", s.finalResult, { soma: true, final: true, nota: vazio(s.finalResult) ? "pendente até Ads, Venforce e FULL" : null });

  // Barras: escala pela maior receita; saídas/entradas partem do total corrente.
  const escala = Math.max(num(c.receitaAntesCupons), num(c.receitaAposCupons), num(repasse), 1);
  let corrente = 0;
  for (const p of passos) {
    if (p.tipo === "total") {
      corrente = num(p.valor);
      p.barra = vazio(p.valor) ? null : { inicio: 0, largura: (Math.abs(corrente) / escala) * 100 };
    } else if (p.tipo === "saida" || p.tipo === "entrada") {
      const de = corrente;
      const ate = corrente + p.valor;
      p.barra = { inicio: (Math.max(Math.min(de, ate), 0) / escala) * 100, largura: (Math.abs(p.valor) / escala) * 100 };
      corrente = ate;
    } else {
      p.barra = null;
    }
  }
  return passos;
}

function CascataShopee({ summary, onBaixarExcel }) {
  const degraus = useMemo(() => degrausShopee(summary), [summary]);
  return (
    <section className="vf-card vf-fin-mesa-cascata" aria-labelledby="vf-shopee-api-cascata" data-testid="cascata-shopee-api">
      <header className="vf-fin-mesa-cascata__cabecalho">
        <div>
          <h3 className="vf-fin-mesa__titulo" id="vf-shopee-api-cascata">Da receita ao resultado · vendas concluídas</h3>
          <p className="vf-fin-mesa__descricao">
            Comissão, taxas e frete já estão dentro do repasse da Shopee — aparecem aqui para explicar o repasse, não são deduzidos de novo.
          </p>
        </div>
        {onBaixarExcel && (
          <div className="vf-cluster">
            <VFButton size="sm" onClick={onBaixarExcel}>Baixar Excel</VFButton>
          </div>
        )}
      </header>
      <div className="vf-fin-mesa-cascata__degraus" role="list">
        {degraus.map((d) => {
          const negativo = d.valor !== null && d.valor < 0;
          const classe = d.tipo === "saida" ? "is-saida" : d.tipo === "entrada" ? "is-entrada" : d.final ? (negativo ? "is-final is-negativo" : "is-final") : negativo ? "is-negativo" : "is-total";
          return (
            <div key={d.chave} className={`vf-fin-mesa-cascata__degrau${d.soma ? " is-soma" : ""}`} data-degrau={d.chave} role="listitem" title={d.nota || undefined}>
              <span className="vf-fin-mesa-cascata__rotulo" title={d.nota ? `${d.rotulo} · ${d.nota}` : d.rotulo}>
                {d.rotulo}
              </span>
              <span className="vf-fin-mesa-cascata__trilho" aria-hidden="true">
                {d.barra && <span className={`vf-fin-mesa-cascata__barra ${classe}`} style={{ left: `${d.barra.inicio}%`, width: `${Math.max(d.barra.largura, 0.5)}%` }} />}
              </span>
              <span className={`vf-fin-mesa-cascata__valor${d.tipo === "pendente" || (d.final && vazio(d.valor)) ? " is-pendente" : d.tipo === "saida" ? " is-negativo" : d.final ? (negativo ? " is-negativo" : " is-positivo") : ""}`}>
                {d.tipo === "pendente" || (d.final && vazio(d.valor)) ? "Pendente" : formatarValor(d.valor, "moeda")}
              </span>
            </div>
          );
        })}
      </div>
      <p className="vf-field__hint" data-testid="legenda-cascata">
        Comissão e taxa de serviço brutas (antes dos incentivos da Shopee) · repasse liquidado{" "}
        {formatarValor(summary?.shopee?.concluidas?.repasseLiquidado, "moeda")}, previsto {formatarValor(summary?.shopee?.concluidas?.repassePrevisto, "moeda")} ·
        MC {mc2(summary?.shopee?.concluidas?.mc)} sobre a receita com custo. Despesas vazias ficam pendentes (vazio não é zero).
      </p>
    </section>
  );
}

function DesempenhoComercial({ summary }) {
  const x = summary?.shopee || {};
  const bc = x.faturamentoBrutoComercial || {};
  const bp = x.faturamentoPago || {};
  const pc = x.porClasse || {};
  const rot = x.rotulosClasse || {};
  const a = x.emAndamento || {};
  const CLASSES_PERDA = ["canceladaPaga", "canceladaNaoPaga", "naoPaga", "devolucaoIntegral", "devolucaoEmAndamento"];
  const perdasPedidos = CLASSES_PERDA.reduce((t, k) => t + num(pc[k]?.pedidos), 0);
  const perdas = r2(num(pc.canceladaPaga?.aposCupons) + num(pc.canceladaNaoPaga?.aposCupons) + num(pc.naoPaga?.aposCupons) + num(pc.devolucaoIntegral?.aposCupons) + num(pc.devolucaoEmAndamento?.aposCupons));
  return (
    <section className="vf-card vf-stack vf-stack--sm" aria-labelledby="vf-shopee-api-comercial" data-testid="comercial-shopee-api">
      <header>
        <h3 className="vf-fin-mesa__titulo" id="vf-shopee-api-comercial">Desempenho comercial</h3>
        <p className="vf-fin-mesa__descricao">
          Todo o volume gerado no mês (pela data do pedido), mesmo o que depois foi cancelado ou devolvido. Não é receita reconhecida: o LC usa só as vendas concluídas.
        </p>
      </header>
      <table className="vf-table vf-table--compact">
        <thead>
          <tr>
            <th scope="col">Pedidos</th>
            <th scope="col" className="vf-num">Qtd</th>
            <th scope="col" className="vf-num">Antes dos cupons</th>
            <th scope="col" className="vf-num">Cupons do vendedor</th>
            <th scope="col" className="vf-num">Após cupons</th>
          </tr>
        </thead>
        <tbody>
          <tr data-classe="todos" className="is-total">
            <th scope="row">Todos os pedidos (bruto comercial)</th>
            <td className="vf-num">{bc.pedidos ?? 0}</td>
            <td className="vf-num">{formatarValor(bc.antesCupons, "moeda")}</td>
            <td className="vf-num">{formatarValor(bc.cupons, "moeda")}</td>
            <td className="vf-num">{formatarValor(bc.aposCupons, "moeda")}</td>
          </tr>
          <tr data-classe="pagos" className="is-total">
            <th scope="row">Pagos (faturamento pago)</th>
            <td className="vf-num">{bp.pedidos ?? 0}</td>
            <td className="vf-num">{formatarValor(bp.antesCupons, "moeda")}</td>
            <td className="vf-num">{formatarValor(bp.cupons, "moeda")}</td>
            <td className="vf-num">{formatarValor(bp.aposCupons, "moeda")}</td>
          </tr>
          {ORDEM_CLASSES.filter((k) => pc[k]?.pedidos > 0 || k === "concluida").map((k) => (
            <tr key={k} data-classe={k}>
              <th scope="row" className="vf-fin-shopee-classe">{rot[k] || k}</th>
              <td className="vf-num">{pc[k]?.pedidos ?? 0}</td>
              <td className="vf-num">{formatarValor(pc[k]?.antesCupons, "moeda")}</td>
              <td className="vf-num">{formatarValor(pc[k]?.cupons, "moeda")}</td>
              <td className="vf-num">{formatarValor(pc[k]?.aposCupons, "moeda")}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr data-classe="perdas">
            <th scope="row">Perdas comerciais</th>
            <td className="vf-num">{perdasPedidos}</td>
            <td colSpan={2} className="vf-field__hint">canceladas, não pagas e devoluções</td>
            <td className="vf-num">{formatarValor(perdas, "moeda")}</td>
          </tr>
        </tfoot>
      </table>
      <div className="vf-fin-shopee-andamento" data-testid="andamento-shopee-api">
        <span className="vf-fin-mesa__rotulo-grupo">Em andamento · resultado previsto</span>
        <span className="vf-fin-shopee-andamento__valor">{formatarValor(a.lc, "moeda")}</span>
        <span className="vf-field__hint">
          {a.pedidos ?? 0} pedidos · receita {formatarValor(a.receitaAposCupons, "moeda")} · MC {mc2(a.mc)} · entra no LC quando concluir
        </span>
      </div>
    </section>
  );
}

const CLASSES_FILTRO = [
  { id: "todos", rotulo: "Todos" },
  { id: "Concluída", rotulo: "Concluídas" },
  { id: "Em andamento", rotulo: "Em andamento" },
  { id: "cancel", rotulo: "Cancelamentos" },
  { id: "devol", rotulo: "Devoluções" },
  { id: "Não paga", rotulo: "Não pagas" },
];

function casaFiltro(linha, filtro) {
  const c = String(linha["Classificação"] || "");
  if (filtro === "todos") return true;
  if (filtro === "cancel") return /^Cancelada/i.test(c);
  if (filtro === "devol") return /^Devolu/i.test(c);
  return c === filtro;
}

export function PedidosShopee({ pedidos }) {
  const [filtro, setFiltro] = useState("todos");
  const [busca, setBusca] = useState("");
  const [pagina, setPagina] = useState(0);
  const [aberto, setAberto] = useState(null);
  const contagem = useMemo(() => Object.fromEntries(CLASSES_FILTRO.map((f) => [f.id, pedidos.filter((p) => casaFiltro(p, f.id)).length])), [pedidos]);
  const filtrados = useMemo(() => {
    const q = busca.trim().toUpperCase();
    return pedidos.filter((p) => casaFiltro(p, filtro) && (!q || String(p["ID do pedido"] || "").toUpperCase().includes(q)));
  }, [pedidos, filtro, busca]);
  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const atual = Math.min(pagina, paginas - 1);
  const visiveis = filtrados.slice(atual * POR_PAGINA, (atual + 1) * POR_PAGINA);
  const mudar = (fn) => (v) => { fn(v); setPagina(0); setAberto(null); };

  return (
    <div className="vf-stack vf-stack--sm" data-testid="pedidos-shopee-api">
      <div className="vf-fin-mesa-produtos__ferramentas">
        <input
          type="search"
          className="vf-input vf-search vf-fin-mesa-produtos__busca"
          placeholder="Número do pedido"
          aria-label="Buscar pedido"
          value={busca}
          onChange={(e) => mudar(setBusca)(e.target.value)}
        />
        <div className="vf-fin-mesa-filtros" role="group" aria-label="Filtrar pedidos por classe">
          {CLASSES_FILTRO.map((f) => (
            <button key={f.id} type="button" className="vf-fin-mesa-filtros__item" aria-pressed={filtro === f.id} onClick={() => mudar(setFiltro)(f.id)}>
              {f.rotulo}
              <span className="vf-fin-mesa-filtros__contagem">{(contagem[f.id] ?? 0).toLocaleString("pt-BR")}</span>
            </button>
          ))}
        </div>
      </div>
      <table className="vf-table vf-table--compact">
        <thead>
          <tr>
            <th scope="col">Pedido</th>
            <th scope="col">Classe</th>
            <th scope="col">Status Shopee</th>
            <th scope="col" className="vf-num">Após cupons</th>
            <th scope="col" className="vf-num">Repasse</th>
            <th scope="col" className="vf-num">CMV</th>
            <th scope="col" className="vf-num">LC</th>
          </tr>
        </thead>
        <tbody>
          {visiveis.length === 0 && (
            <tr><td colSpan={7} className="vf-field__hint">Nenhum pedido neste filtro.</td></tr>
          )}
          {visiveis.map((p) => {
            const id = p["ID do pedido"];
            const expandido = aberto === id;
            return [
              <tr key={id} data-pedido={id}>
                <td>
                  <button type="button" className="vf-btn vf-btn--ghost vf-btn--sm vf-mono" aria-expanded={expandido} onClick={() => setAberto(expandido ? null : id)}>
                    {id}
                  </button>
                </td>
                <td>{p["Classificação"]}</td>
                <td className="vf-mono">{p["Status Shopee"]}</td>
                <td className="vf-num">{formatarValor(p["Faturamento após cupons"], "moeda")}</td>
                <td className="vf-num" title={p["Situação do repasse"] || undefined}>{formatarValor(p["Repasse usado"], "moeda")}</td>
                <td className="vf-num">{formatarValor(p.CMV, "moeda")}</td>
                <td className="vf-num">{formatarValor(p.LC, "moeda")}</td>
              </tr>,
              expandido && (
                <tr key={`${id}-detalhe`}>
                  <td colSpan={7}>
                    <p className="vf-field__hint">{p["Critério"]}</p>
                    <dl className="vf-fin-mesa-produto__dados">
                      {[
                        ["Criado em", formatarDataHora(p["Criado em"])],
                        ["Pago em", p["Pago em"] ? formatarDataHora(p["Pago em"]) : "—"],
                        ["Repasse", `${p["Situação do repasse"] || "—"}${p["Liberado em"] ? ` em ${formatarDataHora(p["Liberado em"])}` : ""}`],
                        ["Comissão bruta / líquida", `${formatarValor(p["Comissão bruta"], "moeda")} / ${formatarValor(p["Comissão líquida"], "moeda")}`],
                        ["Serviço bruto / líquido", `${formatarValor(p["Serviço bruto"], "moeda")} / ${formatarValor(p["Serviço líquido"], "moeda")}`],
                        ["Frete comprador / subsídio / real", `${formatarValor(p["Frete pago pelo comprador"], "moeda")} / ${formatarValor(p["Subsídio de frete Shopee"], "moeda")} / ${formatarValor(p["Frete real"], "moeda")}`],
                        ["Cupom Shopee / moedas / PIX", `${formatarValor(p["Cupom Shopee"], "moeda")} / ${formatarValor(p.Moedas, "moeda")} / ${formatarValor(p.PIX, "moeda")}`],
                        ["Afiliados / recarga de Ads", `${formatarValor(p["Afiliados (AMS)"], "moeda")} / ${formatarValor(p["Recarga de Ads no repasse"], "moeda")}`],
                        ["Imposto", formatarValor(p.Imposto, "moeda")],
                        ["Cobertura de custo", p["Cobertura de custo"] || "—"],
                        ["Regras de cobrança", p["Regras de cobrança"] || "—"],
                        ...(p["Cancelado por"] ? [["Cancelado por", `${p["Cancelado por"]}${p["Motivo do cancelamento"] ? ` · ${p["Motivo do cancelamento"]}` : ""}`]] : []),
                        ...(p["Devoluções"] ? [["Devoluções", p["Devoluções"]]] : []),
                      ].map(([k, v]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
      <div className="vf-cluster" style={{ justifyContent: "space-between" }}>
        <span className="vf-field__hint">
          {filtrados.length.toLocaleString("pt-BR")} pedido(s){filtrados.length > POR_PAGINA ? ` · página ${atual + 1} de ${paginas}` : ""}
        </span>
        {paginas > 1 && (
          <span className="vf-cluster">
            <VFButton size="sm" variant="ghost" disabled={atual === 0} onClick={() => setPagina(atual - 1)}>Anterior</VFButton>
            <VFButton size="sm" variant="ghost" disabled={atual >= paginas - 1} onClick={() => setPagina(atual + 1)}>Próxima</VFButton>
          </span>
        )}
      </div>
    </div>
  );
}

function RegrasDeCobranca({ regras }) {
  const linhas = useMemo(() => {
    const ag = new Map();
    for (const r of regras || []) {
      const concl = r["Classificação"] === "Concluída";
      const chave = `${r.Tipo}|${r.Regra}`;
      const a = ag.get(chave) || { tipo: r.Tipo, regra: r.Regra, nome: r.Nome || "", pedidos: 0, valor: 0, pedidosOutros: 0, valorOutros: 0 };
      if (concl) { a.pedidos += 1; a.valor = r2(a.valor + num(r.Valor)); }
      else { a.pedidosOutros += 1; a.valorOutros = r2(a.valorOutros + num(r.Valor)); }
      ag.set(chave, a);
    }
    return [...ag.values()].sort((x, y) => String(x.tipo).localeCompare(String(y.tipo)) || String(x.regra).localeCompare(String(y.regra)));
  }, [regras]);
  if (!linhas.length) return <p className="vf-field__hint">A Shopee não detalhou regras de cobrança nesta extração.</p>;
  return (
    <>
      <table className="vf-table vf-table--compact" data-testid="regras-shopee-api">
        <thead>
          <tr>
            <th scope="col">Regra</th>
            <th scope="col">Tipo</th>
            <th scope="col" className="vf-num">Concluídas</th>
            <th scope="col" className="vf-num">Valor (concluídas)</th>
            <th scope="col" className="vf-num">Demais pedidos</th>
            <th scope="col" className="vf-num">Valor (demais)</th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => (
            <tr key={`${l.tipo}-${l.regra}`} data-regra={l.regra}>
              <th scope="row" className="vf-mono">{l.regra}{l.nome ? ` · ${l.nome}` : ""}</th>
              <td>{ROTULO_TIPO_REGRA[l.tipo] || l.tipo}</td>
              <td className="vf-num">{l.pedidos}</td>
              <td className="vf-num">{formatarValor(l.valor, "moeda")}</td>
              <td className="vf-num">{l.pedidosOutros}</td>
              <td className="vf-num">{formatarValor(l.valorOutros, "moeda")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="vf-field__hint">
        Valores como a Shopee cobrou em cada pedido (líquidos de incentivos), já dentro do repasse. O percentual de cada regra não é fixado aqui: vem da própria cobrança. Detalhe por pedido na aba 07 do Excel.
      </p>
    </>
  );
}

export function ResultadoShopeeApi({ processamento, periodoLabel, salvoEm = null, onBaixarExcel = null, onPendencias = null }) {
  const s = processamento?.summary || {};
  const x = s.shopee || {};
  const c = x.concluidas || {};
  const bc = x.faturamentoBrutoComercial || {};
  const bp = x.faturamentoPago || {};
  const faixa = FAIXA[s.coberturaCustos] || FAIXA.sem_receita;
  const provisorio = s.statusResultado === "provisorio";
  const naoRepresentativa = s.coberturaCustos === "nao_representativa";
  const pendencias = processamento?.pendencias || [];
  const bloqueantes = pendencias.filter((p) => p.severidade === "bloqueante");
  const { grupos } = classificarPendenciasShopee(pendencias);
  const pendentes = x.despesasPendentes || [];
  const k = x.composicaoConcluidas || {};
  const cob = s.cobertura || {};
  const ext = processamento?.extracao || null;
  const semVendas = (bc.pedidos ?? 0) === 0 && bloqueantes.length === 0;
  const tom = tomDoValor(s.finalResult);
  const finalPendente = vazio(s.finalResult);
  const origem = [
    salvoEm ? `fechamento salvo em ${formatarDataHora(salvoEm)}` : null,
    "vendas: API Shopee",
    processamento?.costsBase ? `custos: base ${processamento.costsBase.nome || processamento.costsBase.slug}${salvoEm ? " (congelada no salvamento)" : ""}` : "custos: sem base vinculada",
    s.extraidoEm ? `extraído em ${formatarDataHora(s.extraidoEm)}` : null,
    s.versaoCalculo,
  ].filter(Boolean).join(" · ");
  const pedidos = processamento?.orderRows || [];

  return (
    <div className="vf-stack" data-testid="resultado-shopee-api">
      {(provisorio || naoRepresentativa) && (
        <div className={`vf-banner ${naoRepresentativa || bloqueantes.length ? "is-danger" : "is-warning"}`} role="alert">
          <div className="vf-banner__content">
            <p className="vf-banner__title">
              {naoRepresentativa
                ? `Margem NÃO representativa: só ${pct(s.calculatedCoveragePercent)} da receita concluída tem custo`
                : "Resultado provisório"}
            </p>
            <p className="vf-banner__description">
              {naoRepresentativa
                ? "O LC e a MC abaixo cobrem apenas as vendas com custo cadastrado e não representam a operação do mês. Corrija os custos na base e recalcule. "
                : ""}
              {bloqueantes.length > 0 ? `${bloqueantes.length} pendência(s) bloqueante(s): ${bloqueantes[0].mensagem}` : ""}
            </p>
          </div>
        </div>
      )}
      {semVendas && (
        <div className="vf-banner is-info" role="status">
          <div className="vf-banner__content">
            <p className="vf-banner__title">Nenhum pedido no mês</p>
            <p className="vf-banner__description">A extração foi integral e a Shopee não devolveu pedidos criados em {periodoLabel}.</p>
          </div>
        </div>
      )}

      <section className="vf-card vf-fin-mesa-destaque" aria-label="Resultado do fechamento Shopee pela API" data-testid="kpis-shopee-api">
        {finalPendente ? (
          // Despesas não informadas: o destaque é o LC já calculado; o
          // resultado final aparece na grade como pendente (vazio não é zero).
          <div className={`vf-fin-mesa-destaque__resultado is-${tomDoValor(c.lc)}`} data-kpi="destaque-lc">
            <span className="vf-fin-mesa-destaque__rotulo">Lucro de contribuição · {periodoLabel}</span>
            <span className="vf-fin-mesa-destaque__valor">{formatarValor(c.lc, "moeda")}</span>
            <span className="vf-fin-mesa-destaque__apoio">
              MC <strong>{mc2(c.mc)}</strong> · vendas concluídas{naoRepresentativa ? " · parcial, não representativo" : ""}
            </span>
            <span className="vf-fin-mesa-destaque__origem">{origem}</span>
          </div>
        ) : (
          <div className={`vf-fin-mesa-destaque__resultado is-${tom}`} data-kpi="destaque-final">
            <span className="vf-fin-mesa-destaque__rotulo">Resultado final · {periodoLabel}</span>
            <span className="vf-fin-mesa-destaque__valor">{formatarValor(s.finalResult, "moeda")}</span>
            <span className="vf-fin-mesa-destaque__apoio">
              MC final <strong>{mc2(s.finalMarginCalculated)}</strong> · LC {formatarValor(c.lc, "moeda")} − Ads − Venforce − afiliados − FULL
            </span>
            <span className="vf-fin-mesa-destaque__origem">{origem}</span>
          </div>
        )}
        <div className="vf-fin-mesa-destaque__grade">
          <Kpi chave="brutoComercial" rotulo="Faturamento bruto comercial" valor={bc.aposCupons} apoio={`${bc.pedidos ?? 0} pedidos · após cupons`} />
          <Kpi chave="faturamentoPago" rotulo="Faturamento pago" valor={bp.aposCupons} apoio={`${bp.pedidos ?? 0} pedidos pagos · após cupons`} />
          <Kpi chave="receitaConcluida" rotulo="Receita concluída" valor={c.receitaAposCupons} apoio={`${c.pedidos ?? 0} vendas concluídas`} />
          {finalPendente ? (
            <Kpi
              chave="finalResult"
              rotulo="Resultado final"
              texto="Pendente"
              tom="pendente"
              apoio={`falta ${pendentes.join(", ") || "despesas"} (vazio não é zero)`}
            />
          ) : (
            <Kpi chave="lc" rotulo="Lucro de contribuição" valor={c.lc} apoio={naoRepresentativa ? "parcial — não representativo" : "só vendas concluídas"} />
          )}
          <Kpi chave="mc" rotulo="Margem de contribuição" texto={mc2(c.mc)} apoio={`sobre ${formatarValor(c.receitaComCusto, "moeda")} com custo`} />
          <div className="vf-fin-mesa-kpi" data-kpi="cobertura">
            <span className="vf-fin-mesa-kpi__rotulo">Cobertura de custos</span>
            <span className="vf-fin-mesa-kpi__valor">{pct(c.coberturaCustosPercent)}</span>
            <span className={`vf-status ${faixa.tom}`}>{faixa.rotulo}</span>
            {num(c.receitaSemCusto) > 0 && <span className="vf-fin-mesa-kpi__apoio">{formatarValor(c.receitaSemCusto, "moeda")} sem custo</span>}
          </div>
        </div>
      </section>

      <CascataShopee summary={s} onBaixarExcel={onBaixarExcel} />

      <DesempenhoComercial summary={s} />

      <section className="vf-card vf-stack vf-stack--sm" aria-labelledby="vf-shopee-api-detalhe">
        <header className="vf-fin-mesa-cascata__cabecalho">
          <div>
            <h3 className="vf-fin-mesa__titulo" id="vf-shopee-api-detalhe">Detalhamento</h3>
            <p className="vf-fin-mesa__descricao">Pedido a pedido, regras de cobrança e evidências — o Excel traz tudo, com os componentes crus da API.</p>
          </div>
          <div className="vf-cluster">
            {onPendencias && pendencias.length > 0 && (
              <VFButton size="sm" variant="ghost" onClick={onPendencias}>Pendências ({pendencias.length})</VFButton>
            )}
          </div>
        </header>

        <details className="vf-fin-disclosure" data-testid="detalhe-pedidos">
          <summary>Pedidos ({pedidos.length.toLocaleString("pt-BR")}) — classe, repasse, custo e LC de cada um</summary>
          <PedidosShopee pedidos={pedidos} />
        </details>

        <details className="vf-fin-disclosure">
          <summary>Regras de cobrança da Shopee</summary>
          <RegrasDeCobranca regras={processamento?.ruleRows} />
        </details>

        <details className="vf-fin-disclosure">
          <summary>Evidências do repasse (vendas concluídas)</summary>
          <table className="vf-table vf-table--compact">
            <tbody>
              <Linha rotulo="Comissão bruta / líquida" valor={k.comissaoBruta} nota={`líquida ${formatarValor(k.comissao, "moeda")} (após incentivos da Shopee)`} />
              <Linha rotulo="Taxa de serviço bruta / líquida" valor={k.servicoBruto} nota={`líquida ${formatarValor(k.servico, "moeda")}`} />
              <Linha rotulo="Cupom Shopee (pago pela Shopee)" valor={k.cupomShopee} />
              <Linha rotulo="Moedas · PIX · promoção de cartão" valor={r2(num(k.moedas) + num(k.pix) + num(k.promocaoCartao))} nota={`${formatarValor(k.moedas, "moeda")} · ${formatarValor(k.pix, "moeda")} · ${formatarValor(k.promocaoCartao, "moeda")}`} />
              <Linha rotulo="Frete pago pelo comprador" valor={k.freteComprador} nota="entra no repasse" />
              <Linha rotulo="Subsídio de frete Shopee" valor={k.freteRebateShopee} nota="entra no repasse" />
              <Linha rotulo="Frete real (cobrado pela transportadora)" valor={vazio(k.freteReal) ? null : -Math.abs(Number(k.freteReal))} nota="sai do repasse" />
              <Linha
                rotulo="Efeito do frete no repasse"
                valor={vazio(k.freteReal) ? null : r2(num(k.freteComprador) + num(k.freteRebateShopee) - Math.abs(num(k.freteReal)))}
                forte
                nota={`comprador + subsídio − frete real. O campo final_shipping_fee da Shopee (${formatarValor(k.freteFinal, "moeda")}) é subsídio − frete real e não inclui o que o comprador pagou.`}
              />
              <Linha rotulo="Afiliados (AMS)" valor={k.afiliados} nota="já no repasse — não lançar de novo em Afiliados" />
              <Linha rotulo="Recarga de Ads no repasse" valor={k.recargaAds} nota="já no repasse — não lançar de novo em Ads" />
              <Linha rotulo="Reembolsos · compensações · frete reverso" valor={r2(num(k.devolucaoVendedor) + num(k.compensacaoExtravio) + num(k.freteReverso))} />
              <Linha rotulo="Repasse liquidado" valor={c.repasseLiquidado} nota={`${c.pedidosLiquidados ?? 0} pedidos · payout liberado`} />
              <Linha rotulo="Repasse previsto" valor={c.repassePrevisto} nota={`${c.pedidosPrevistos ?? 0} pedidos · escrow ainda não liberado`} />
            </tbody>
          </table>
        </details>

        <details className="vf-fin-disclosure">
          <summary>Cobertura da extração</summary>
          <p className="vf-field__hint">
            {cob.pedidosListados ?? "—"} pedidos listados · {cob.comDetalhe ?? "—"} com detalhe · {cob.comEscrow ?? "—"} com financeiro · {(cob.pedidosComErro || []).length} com erro ·
            liberações {cob.liberacoesDisponiveis ? "disponíveis" : "INDISPONÍVEIS (todo repasse é previsto)"}
            {ext ? ` · extração #${ext.id} de ${formatarDataHora(ext.extraidoEm)}${ext.integral ? " (integral)" : " (INCOMPLETA)"}` : ""}
          </p>
          <p className="vf-field__hint">Cobertura da extração (pedidos com dados) é independente da cobertura de custos (receita com custo).</p>
        </details>

        <details className="vf-fin-disclosure" id="pendencias-shopee-api" data-testid="pendencias-shopee-api">
          <summary>Pendências ({pendencias.length}) e homologação</summary>
          <div className="vf-stack vf-stack--sm">
            {GRUPOS_PENDENCIA_SHOPEE.map((g) => {
              const itens = grupos[g.id];
              return (
                <div key={g.id} className="vf-fin-shopee-pendgrupo" data-grupo={g.id}>
                  <p className="vf-fin-shopee-pendgrupo__titulo">
                    <span className={`vf-status ${itens.some((x) => x.severidade === "bloqueante") ? "is-danger" : itens.length ? "is-warning" : "is-success"}`}>
                      {itens.length}
                    </span>{" "}
                    {g.rotulo}
                    <span className="vf-field__hint"> · {itens.length ? g.acao : "nada pendente"}</span>
                  </p>
                  {itens.length > 0 && (
                    <ul className="vf-fin-shopee-pendgrupo__lista">
                      {itens.slice(0, 20).map((p, i) => (
                        <li key={`${p.codigo}-${p.pedido || i}`} className="vf-field__hint">
                          {p.severidade === "bloqueante" && <strong>Bloqueante: </strong>}
                          {p.mensagem}
                        </li>
                      ))}
                      {itens.length > 20 && <li className="vf-field__hint">E mais {itens.length - 20} — veja a aba 12 do Excel.</li>}
                    </ul>
                  )}
                </div>
              );
            })}
            <div className="vf-fin-shopee-pendgrupo" data-grupo="homologacao">
              <p className="vf-fin-shopee-pendgrupo__titulo">
                <span className="vf-status is-info">!</span> Homologação
                <span className="vf-field__hint"> · o link para o cliente de fechamentos pela API Shopee fica bloqueado até a homologação; salvar como rascunho funciona normalmente</span>
              </p>
            </div>
          </div>
        </details>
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
    const titulo =
      codigo === "FECHAMENTO_API_FORA_DO_PILOTO"
        ? "Conta fora do piloto da API Shopee"
        : codigo === "FECHAMENTO_API_SO_ADMIN" || codigo === "FECHAMENTO_API_CARTEIRA_DESLIGADA"
          ? "Sem acesso ao fechamento Shopee via API"
          : codigo === "CLIENTE_FORA_DA_CARTEIRA"
            ? "Cliente fora da sua carteira"
            : "Não foi possível verificar a conta";
    return (
      <div className="vf-fin-base is-ausente" role="alert">
        <div className="vf-fin-base__principal">
          <span className="vf-fin-base__marca" aria-hidden="true">!</span>
          <div className="vf-fin-base__corpo">
            <p className="vf-fin-base__titulo">{titulo}</p>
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
          <p className="vf-fin-base__titulo">{apta ? "Conta autorizada e apta ao processamento" : "Conta ainda não está apta a extrair"}</p>
          {itens.map((i) => (
            <p key={i.texto} className="vf-fin-base__detalhe">
              {i.ok ? "✓" : i.aviso ? "!" : "✕"} {i.texto}
            </p>
          ))}
          <p className="vf-fin-base__nota">Abrir a página não extrai nada. A extração só acontece quando você pede uma nova extração e processa.</p>
          {aviso && <p className="vf-field__hint" role="status">{aviso}</p>}
        </div>
      </div>
    </div>
  );
}

// Extração gravada × nova extração. A gravada não consulta a Shopee (vale para
// mudar Ads/despesas ou recalcular com a base atualizada); a nova consulta a
// Shopee, demora alguns minutos e passa a ser a gravada.
export function OrigemExtracaoShopee({ origem, ultimaExtracao, podeExtrair, onChange }) {
  return (
    <fieldset className="vf-stack vf-stack--sm" data-testid="origem-extracao-shopee" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend className="vf-fin-mesa__rotulo-grupo">Pedidos do mês</legend>
      <label className="vf-fin-shopee-origem">
        <input type="radio" name="origem-extracao-shopee" checked={origem === "salva"} disabled={!ultimaExtracao} onChange={() => onChange("salva")} />
        <span>
          <strong>Usar a extração gravada</strong>
          <span className="vf-field__hint" style={{ display: "block" }}>
            {ultimaExtracao
              ? `${formatarDataHora(ultimaExtracao.extraidoEm)} · ${ultimaExtracao.pedidosTotal} pedidos · ${ultimaExtracao.integral ? "integral" : "INCOMPLETA"} — não consulta a Shopee`
              : "Nenhuma extração gravada para este mês ainda."}
          </span>
        </span>
      </label>
      <label className="vf-fin-shopee-origem">
        <input type="radio" name="origem-extracao-shopee" checked={origem === "shopee"} disabled={!podeExtrair} onChange={() => onChange("shopee")} />
        <span>
          <strong>Nova extração da Shopee</strong>
          <span className="vf-field__hint" style={{ display: "block" }}>
            {podeExtrair
              ? "Consulta a Shopee (somente leitura, alguns minutos) e grava a extração nova. Use para pegar pedidos que mudaram de status."
              : "Indisponível: a conta não está autorizada no app ERP."}
          </span>
        </span>
      </label>
    </fieldset>
  );
}
