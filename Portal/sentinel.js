/* Sentinel — Central de Proteção Operacional e Financeira (sobre a API /sentinel V0-b).
   Camada de dados única: criarApi() (HTTP real) ou SENTINEL_MOCK.api (somente com ?demo=1,
   com selo). Com backend não existe mock nenhum no caminho.
   Regra da tela: só mostra o que a API entrega. Não há destinatário, entrega nem leitura de
   aviso no backend — "quem está tratando" é quem RECONHECEU o caso (campo real). */
(function (root) {
  "use strict";

  const TIPOS = { margem_negativa: "Margem negativa", custo_pendente: "Custo pendente", leitura_atrasada: "Leitura atrasada" };
  const STATUS = { aberto: "Aberto", reconhecido: "Reconhecido", resolvido: "Resolvido", reaberto: "Reaberto" };
  const SEV = { critica: "Crítica", alta: "Alta", media: "Média", baixa: "Baixa" };
  const SEV_RANK = { critica: 0, alta: 1, media: 2, baixa: 3 };
  // Regra de produto: "calculado" = claims NÃO verificadas — nunca "confirmada".
  const CONF = {
    calculado: ["Calculado", "contribuição calculada; devoluções e reclamações (claims) não verificadas"],
    pendente: ["Provisório", "cálculo com componente faltando; o valor pode mudar"],
    confirmado: ["Confirmado", "contribuição verificada, inclusive devoluções"],
    inconclusivo: ["Inconclusivo", "dados insuficientes para calcular a margem"],
    operacional: ["Operacional", "falha de leitura, não de margem"],
  };
  const IMPACTO = {
    perda_contribuicao: ["Contribuição negativa", "contribuição negativa calculada dos pedidos; não é prejuízo confirmado e é sujeita a devoluções"],
    receita_sem_custo: ["Receita sem custo", "NÃO é prejuízo: falta custo para calcular a margem"],
  };
  // Estado operacional vindo da API; `situacao` é o reserva para API anterior.
  const ESTADO = { aguardando_admissao: ["is-info", "Aguardando admissão"], carga_inicial: ["is-info", "Carga inicial"], limitado_orcamento: ["is-info", "Processando em partes"], ativo: ["is-success", "Monitorando"], ativo_com_erro: ["is-warning", "Monitorando, com erro"], pausa_api: ["is-warning", "Pausa temporária da API"], falha_autenticacao: ["is-danger", "Falha de autenticação"], falha_persistente: ["is-danger", "Falha persistente"], desativada: ["is-empty", "Desativada"], nao_monitorada: ["is-empty", "Fora do monitoramento"] };
  const emPreparo = (c) => c.estadoOperacional === "carga_inicial" || c.estadoOperacional === "limitado_orcamento";
  const estadoDe = (c) => ESTADO[c.estadoOperacional] || (c.monitorada ? SITUACAO[c.situacao] || ["is-empty", c.situacao] : SITUACAO.nao_monitorada);
  const SITUACAO = { ok: ["is-success", "Em dia"], atrasada: ["is-warning", "Atrasada"], erro: ["is-danger", "Com erro"], nunca_lida: ["is-empty", "Nunca lida"], ok_com_erro: ["is-warning", "Em dia, com erro"], nao_monitorada: ["is-empty", "Fora do monitoramento"], desativada: ["is-empty", "Desativada"] };
  const PERIODOS = { "24h": 24, "7d": 168, "30d": 720, todos: 0 };
  const OFF_TXT = "conta desativada — não monitorada";
  const STALE_MS = 30 * 60 * 1000;
  const TELA_VELHA_MS = 5 * 60 * 1000;
  const LIMITE_LISTA = 200;
  const VISOES = {
    abertos: ["Todos abertos", "Casos ainda não resolvidos, com ou sem responsável. Ordem: severidade, depois impacto."],
    acao: ["Sem responsável", "Casos abertos da sua carteira que ninguém reconheceu ainda. Ordem: severidade, depois impacto."],
    tratamento: ["Em tratamento", "Casos que alguém reconheceu e ainda não resolveu."],
    resolvidos: ["Resolvidos", "Histórico. O Sentinel reabre um caso se aparecer pedido novo com o mesmo problema."],
  };
  // Atalhos de motivo: só preenchem o campo de texto que a API já exige (motivo livre).
  const MOTIVOS = {
    margem_negativa: ["Preço ajustado", "Promoção encerrada", "Custo corrigido na base", "Anúncio pausado", "Decisão consciente (ex.: queima de estoque)", "Dado incorreto / falso positivo"],
    custo_pendente: ["Custo cadastrado na base", "Custo desambiguado (variação/SKU)", "Produto descontinuado", "Dado incorreto / falso positivo"],
    leitura_atrasada: ["Conta reconectada", "Leitura normalizada", "Conta fora de operação"],
  };

  /* ── Lógica pura (testável em node) ─────────────────────────────────── */
  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  const r2 = (n) => Math.round(Number(n) * 100) / 100;
  const brl = (n) => (n == null ? "—" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
  const pct = (n) => (n == null ? "—" : Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%");
  function duracao(ms) {
    const m = Math.max(0, ms) / 60000;
    if (m < 60) return Math.max(1, Math.round(m)) + " min";
    const h = m / 60;
    if (h < 48) return Math.round(h) + " h";
    return Math.round(h / 24) + " d";
  }
  const tempo = (iso) => (iso ? new Date(iso).getTime() : 0);
  const desde = (iso, agora) => (iso ? duracao((agora == null ? Date.now() : agora) - new Date(iso).getTime()) : "—");
  const plural = (n, um, varios) => n + " " + (Number(n) === 1 ? um : varios);
  const nomeAtor = (s) => String(s == null ? "" : s).replace(/\s*\(#[\w-]+\)\s*$/, "");

  // MLB só vai na URL quando o incidente é de UM anúncio (chave no formato de identificador;
  // "conta" e chaves compostas "MLB1+MLB2" ficam de fora). A Central de Margem usa o valor
  // apenas para pré-preencher a busca; cliente/conta continuam validados pelo Shell e pela API.
  const MLB_URL = /^[A-Za-z0-9_-]{3,40}$/;
  const linkCentral = (i) => "central-margem.html?cliente=" + encodeURIComponent(i.clienteSlug) + "&conta=" + encodeURIComponent(i.contaId) + (i.chave && i.chave !== "conta" && MLB_URL.test(i.chave) ? "&mlb=" + encodeURIComponent(i.chave) : "");
  const linkBases = (i) => "bases.html?cliente=" + encodeURIComponent(i.clienteSlug);

  function periodoParaDesde(periodo, agora) {
    const h = PERIODOS[periodo];
    return h ? new Date((agora == null ? Date.now() : agora) - h * 3600000).toISOString() : null;
  }

  // Por que o caso tem esta prioridade (severidade vem do backend; aqui só se explica).
  function prioridadeExplicada(i) {
    const p = ["Severidade " + SEV[i.severidade].toLowerCase()];
    if (i.impacto && i.impacto.valor != null) p.push((IMPACTO[i.impacto.tipo] || ["Impacto"])[0].toLowerCase() + " de " + brl(i.impacto.valor));
    if (i.pedidosAfetados) p.push(i.pedidosAfetados + " pedido(s) afetado(s)");
    if (i.vezesReaberto) p.push("reaberto " + i.vezesReaberto + "×");
    if (i.status === "reconhecido") p.push("já reconhecido por " + (i.reconhecido ? nomeAtor(i.reconhecido.por) : "alguém"));
    return p.join(" · ");
  }

  // Estado da tela (precedência): erro → carregando → sem contas → monitoramento
  // desativado → dados desatualizados / sem incidentes / ok.
  function estadoDaTela(s, agora) {
    if (s.erro) return { tela: "erro" };
    if (s.carregando) return { tela: "carregando" };
    if (!s.contas || s.contas.length === 0) return { tela: "sem_dados" };
    if (s.resumo && s.resumo.monitoramentoAtivo === false) return { tela: "desativado" };
    const t = s.resumo && s.resumo.ultimaAtualizacao ? new Date(s.resumo.ultimaAtualizacao).getTime() : null;
    const desatualizado = t == null || (agora == null ? Date.now() : agora) - t > STALE_MS;
    const prob = s.contas.filter((c) => c.ativo !== false && (c.situacao === "atrasada" || c.situacao === "erro" || c.situacao === "nunca_lida" || c.situacao === "ok_com_erro")).length; // conta desativada não conta como "atrasada"
    return { tela: s.incidentes && s.incidentes.total === 0 ? "sem_incidentes" : "ok", desatualizado, contasComProblema: prob };
  }

  const WORKER = { ativo: ["is-success", "Ativo", "O worker do Sentinel está lendo dentro do intervalo esperado."], atrasado: ["is-warning", "Atrasado", "A última execução passou do intervalo esperado, mas ainda dentro do limite de leitura."], parado: ["is-danger", "Parado", "Nenhuma execução dentro do limite de leitura: as margens podem estar desatualizadas."], sem_dados: ["is-empty", "Sem dados", "Ainda não há execução registrada para as contas do seu recorte."] };
  const NIVEL = { critico: ["is-danger", "Crítico"], aviso: ["is-warning", "Aviso"], info: ["is-info", "Info"] };
  function idadeTxt(seg) { return seg == null ? "—" : duracao(seg * 1000); }
  function agruparAlertas(alertas) {
    const g = { critico: [], aviso: [], info: [] };
    (alertas || []).forEach((a) => (g[a.nivel] || g.info).push(a));
    return g;
  }

  // Estado do motor em UMA frase + fatos. `confiavel` só é true quando há leitura em dia em
  // todas as contas monitoradas: é o que autoriza dizer "nenhum caso" sem ressalva.
  function estadoMotor(s) {
    const ativas = (s.contas || []).filter((c) => c.ativo !== false);
    const monit = ativas.filter((c) => c.monitorada);
    const aguardando = ativas.filter((c) => c.estadoOperacional === "aguardando_admissao").length;
    const fora = ativas.length - monit.length - aguardando;
    const preparo = monit.filter(emPreparo).length;
    const semLeitura = monit.filter((c) => !emPreparo(c) && (c.situacao === "atrasada" || c.situacao === "erro" || c.situacao === "nunca_lida")).length;
    const emDia = monit.length - semLeitura - preparo;
    const fatos = [];
    if (monit.length) fatos.push({ n: emDia + " de " + monit.length, texto: monit.length === 1 ? "conta com leitura em dia" : "contas com leitura em dia", nivel: semLeitura ? "" : "ok" });
    if (semLeitura) fatos.push({ n: semLeitura, texto: semLeitura === 1 ? "conta sem leitura confiável" : "contas sem leitura confiável", nivel: "warn" });
    if (preparo) fatos.push({ n: preparo, texto: preparo === 1 ? "conta em carga" : "contas em carga", nivel: "muted" });
    if (aguardando) fatos.push({ n: aguardando, texto: aguardando === 1 ? "conta aguardando admissão" : "contas aguardando admissão", nivel: "muted" });
    if (fora) fatos.push({ n: fora, texto: fora === 1 ? "conta da carteira fora do monitoramento" : "contas da carteira fora do monitoramento", nivel: "muted" });
    const base = { fatos, monitoradas: monit.length, semLeitura, fora, confiavel: false };
    if (!monit.length || (s.resumo && s.resumo.monitoramentoAtivo === false)) {
      return Object.assign(base, { nivel: "off", titulo: "Nenhuma conta sendo monitorada", detalhe: "O Sentinel não está lendo pedidos das contas da sua carteira. Lista vazia aqui não significa operação saudável." });
    }
    if (s.saudeErro || !s.saude || !s.saude.worker) {
      return Object.assign(base, { nivel: "unknown", titulo: "Estado do monitoramento desconhecido", detalhe: "Não foi possível consultar o motor agora. A ausência de casos não comprova que está tudo bem." });
    }
    const w = s.saude.worker, idade = w.idadeSegundos == null ? null : idadeTxt(w.idadeSegundos);
    if (w.estado === "parado") return Object.assign(base, { nivel: "danger", titulo: "Monitoramento parado", detalhe: "Nenhuma leitura há " + (idade || "muito tempo") + ". Vendas novas não estão sendo conferidas; os casos abaixo são da última avaliação." });
    if (w.estado === "atrasado") return Object.assign(base, { nivel: "warn", titulo: "Monitoramento atrasado", detalhe: "Última leitura há " + idade + ", acima do intervalo esperado. Os números podem não incluir as vendas mais recentes." });
    if (w.estado !== "ativo") return Object.assign(base, { nivel: "unknown", titulo: "Sem leitura registrada", detalhe: "Ainda não há execução do Sentinel para as contas do seu recorte." });
    if (semLeitura) return Object.assign(base, { nivel: "warn", titulo: "Monitoramento ativo, com ressalva", detalhe: "Última leitura há " + idade + ". " + plural(semLeitura, "conta está", "contas estão") + " sem leitura confiável: os números dela(s) podem estar desatualizados." });
    if (preparo || aguardando) return Object.assign(base, { nivel: "ok", titulo: "Monitoramento ativo, em expansão", detalhe: "Última leitura há " + idade + ". Há contas aguardando admissão ou em carga: a lista de casos ainda não cobre a carteira toda." });
    return Object.assign(base, { nivel: "ok", confiavel: true, titulo: "Monitoramento ativo", detalhe: "Última leitura há " + idade + "." });
  }

  // Separa a lista nas três visões. O backend ordena por status (não resolvidos primeiro): se a
  // página cortou e o último item ainda não é "resolvido", até os abertos estão incompletos.
  function particionar(itens, total) {
    const l = itens || [], acao = [], tratamento = [], resolvidos = [];
    l.forEach((i) => (i.status === "resolvido" ? resolvidos : i.status === "reconhecido" ? tratamento : acao).push(i));
    const ativo = (i) => (i.condicaoAtiva === false ? 1 : 0);
    const valor = (i) => (i.impacto && i.impacto.valor) || 0;
    const ord = (a, b) => SEV_RANK[a.severidade] - SEV_RANK[b.severidade] || ativo(a) - ativo(b) || valor(b) - valor(a) || tempo(b.ultimaOcorrencia) - tempo(a.ultimaOcorrencia);
    acao.sort(ord); tratamento.sort(ord);
    const abertos = acao.concat(tratamento).sort(ord);
    resolvidos.sort((a, b) => tempo(b.resolvido && b.resolvido.em) - tempo(a.resolvido && a.resolvido.em));
    const faltam = Math.max(0, (total == null ? l.length : total) - l.length);
    const abertosParciais = faltam > 0 && l.length > 0 && l[l.length - 1].status !== "resolvido";
    return { abertos, acao, tratamento, resolvidos, faltam, abertosParciais, totalResolvidos: abertosParciais ? null : resolvidos.length + faltam };
  }

  // Agrupa casos por conta (visão "por cliente"): pior severidade primeiro; perda e receita
  // sem custo somadas SEPARADAS (nunca num número só).
  function agruparPorConta(itens) {
    const m = new Map();
    (itens || []).forEach((i) => {
      const g = m.get(i.contaId) || { contaId: i.contaId, clienteNome: i.clienteNome, contaNome: i.contaNome, clienteSlug: i.clienteSlug, squad: i.squad, contaAtiva: i.contaAtiva, itens: [], perda: 0, semCusto: 0, pior: 9 };
      g.itens.push(i);
      g.pior = Math.min(g.pior, SEV_RANK[i.severidade]);
      if (i.impacto && i.impacto.valor != null && i.condicaoAtiva !== false) {
        if (i.impacto.tipo === "perda_contribuicao") g.perda = r2(g.perda + i.impacto.valor);
        if (i.impacto.tipo === "receita_sem_custo") g.semCusto = r2(g.semCusto + i.impacto.valor);
      }
      m.set(i.contaId, g);
    });
    return [...m.values()].sort((a, b) => a.pior - b.pior || b.perda - a.perda || b.semCusto - a.semCusto || String(a.clienteNome).localeCompare(String(b.clienteNome)));
  }

  // "O problema continua acontecendo?" — só com o que a API diz (condicaoAtiva + datas).
  function atividade(i, agora, semLeitura) {
    const ag = agora == null ? Date.now() : agora;
    if (i.status === "resolvido") return { nivel: "encerrado", texto: "Resolvido há " + desde(i.resolvido && i.resolvido.em, ag) };
    if (i.condicaoAtiva === false) return { nivel: "encerrado", texto: "Condição encerrada: não aparece mais nos dados" };
    if (i.tipo === "leitura_atrasada") return { nivel: "ativo", texto: "Continua sem leitura" };
    if (!i.ultimaOcorrencia) return { nivel: "parado", texto: "Sem data de ocorrência" };
    const h = (ag - tempo(i.ultimaOcorrencia)) / 3600000;
    const oque = i.tipo === "custo_pendente" ? "pedido sem custo" : "venda negativa";
    // Sem leitura em dia não dá para afirmar que continua (nem que parou): só o último dado conhecido.
    if (semLeitura) return { nivel: "incerto", texto: "Sem leitura recente · último " + oque.replace("venda negativa", "registro de venda negativa") + " há " + desde(i.ultimaOcorrencia, ag) };
    return h <= 48 ? { nivel: "ativo", texto: "Continua ocorrendo · " + oque + " há " + desde(i.ultimaOcorrencia, ag) } : { nivel: "parado", texto: "Sem ocorrência nova há " + desde(i.ultimaOcorrencia, ag) };
  }

  // Valor em destaque do caso. Perda só com cálculo provisório NÃO é mostrada como perda.
  function impactoVisivel(i) {
    const t = i.impacto && i.impacto.tipo, v = i.impacto ? i.impacto.valor : null, d = i.detalhes || {};
    if (t === "perda_contribuicao") {
      if (!v && d.perdaPendente) return { valor: brl(d.perdaPendente), natureza: "contribuição provisória — fora do total", tom: "muted" };
      return { valor: brl(v), natureza: "contribuição negativa calculada", tom: v ? "danger" : "muted" };
    }
    if (t === "receita_sem_custo") return { valor: brl(v), natureza: "receita sem custo · não é prejuízo", tom: "warn" };
    return { valor: null, natureza: "sem valor em R$", tom: "muted" };
  }

  function coberturaInfo(cob) {
    const pc = (cob && cob.porConfiabilidade) || {};
    const calculadas = (pc.calculado || 0) + (pc.confirmado || 0), provisorias = pc.pendente || 0, inconclusivas = pc.inconclusivo || 0;
    const vendas = cob && cob.vendas != null ? cob.vendas : calculadas + provisorias + inconclusivas;
    const excluidos = Object.values((cob && cob.excluidos) || {}).reduce((a, b) => a + b, 0);
    return { vendas, calculadas, provisorias, inconclusivas, confirmadas: pc.confirmado || 0, excluidos, pctCalculadas: vendas ? Math.round((calculadas / vendas) * 100) : null };
  }

  // Composição financeira somada dos pedidos do caso. Componente ausente em algum pedido NÃO é
  // somado como zero: fica sem total e diz em quantos pedidos falta.
  const COMPONENTES = [["faturamento", "Receita dos itens"], ["comissao", "Comissão e tarifas"], ["frete", "Frete do vendedor"], ["custo", "Custo dos produtos"], ["imposto", "Imposto"]];
  function composicao(pedidos) {
    const l = pedidos || [];
    if (!l.length) return null;
    const soma = (k) => { const aus = l.filter((p) => p[k] == null).length; return { valor: aus ? null : r2(l.reduce((s, p) => s + Number(p[k]), 0)), ausentes: aus }; };
    const fat = soma("faturamento");
    const linhas = COMPONENTES.map(([chave, rotulo]) => { const s = soma(chave); return { chave, rotulo, valor: s.valor, ausentes: s.ausentes, pctReceita: s.valor != null && fat.valor ? r2((s.valor / fat.valor) * 100) : null }; });
    const m = soma("margemValor");
    const completos = linhas.every((x) => x.valor != null) && m.valor != null;
    const [f, ...custos] = linhas;
    // Diferença entre (receita − componentes exibidos) e a contribuição do motor: outros
    // componentes do cálculo que esta tela não detalha. Mostrada, nunca escondida.
    const outros = completos ? r2(m.valor - (f.valor - custos.reduce((s, x) => s + x.valor, 0))) : null;
    return { pedidos: l.length, linhas, contribuicao: m.valor, contribuicaoAusentes: m.ausentes, pctContribuicao: m.valor != null && fat.valor ? r2((m.valor / fat.valor) * 100) : null, outros: outros != null && Math.abs(outros) >= 0.01 ? outros : null };
  }

  // Sinais determinísticos nos pedidos do caso. "fato" = leitura direta dos dados;
  // "hipotese" = por onde começar a investigar (nunca causa comprovada).
  function sinais(pedidos) {
    const l = pedidos || [], out = [];
    if (!l.length) return out;
    const comp = composicao(l);
    const pesos = comp.linhas.slice(1).filter((x) => x.pctReceita != null).sort((a, b) => b.pctReceita - a.pctReceita);
    if (pesos.length) out.push({ tipo: "fato", area: pesos[0].chave, texto: "Maior peso sobre a receita: " + pesos[0].rotulo.toLowerCase() + " (" + pct(pesos[0].pctReceita) + ")." });
    const porItem = new Map();
    let custoAcima = 0;
    l.forEach((p) => (p.itens || []).forEach((it) => {
      if (it.preco != null) { const a = porItem.get(it.itemId) || []; a.push(Number(it.preco)); porItem.set(it.itemId, a); }
      if (it.preco != null && it.custoUnitario != null && Number(it.custoUnitario) >= Number(it.preco)) custoAcima += 1;
    }));
    porItem.forEach((precos, id) => {
      const mn = Math.min(...precos), mx = Math.max(...precos);
      if (mx > 0 && (mx - mn) / mx >= 0.05) {
        out.push({ tipo: "fato", area: "preco", texto: "Preço unitário de " + id + " variou de " + brl(mn) + " a " + brl(mx) + " entre os pedidos." });
        out.push({ tipo: "hipotese", area: "preco", texto: "Vendas a preço menor podem indicar desconto ou promoção. O Sentinel não sabe quem bancou o desconto; confira na Central de Margem." });
      }
    });
    if (custoAcima) {
      out.push({ tipo: "fato", area: "custo", texto: "Em " + plural(custoAcima, "item", "itens") + ", o custo unitário cadastrado é igual ou maior que o preço de venda." });
      out.push({ tipo: "hipotese", area: "custo", texto: "Confira se o custo da base está certo (kit, variação, unidade) ou se o preço está abaixo do custo." });
    }
    const fretes = l.map((p) => p.frete).filter((v) => v != null).map(Number);
    const semFrete = l.length - fretes.length;
    if (fretes.length >= 2) {
      const mn = Math.min(...fretes), mx = Math.max(...fretes);
      if (mx - mn >= 5 && mx >= 2 * Math.max(mn, 0.01)) {
        out.push({ tipo: "fato", area: "frete", texto: "Frete por pedido variou de " + brl(mn) + " a " + brl(mx) + "." });
        out.push({ tipo: "hipotese", area: "frete", texto: "O frete pode pesar só em parte dos pedidos (faixa de frete ou envio compartilhado). Compare os pedidos de maior frete." });
      }
    }
    if (semFrete) out.push({ tipo: "fato", area: "frete", texto: plural(semFrete, "pedido sem valor de frete", "pedidos sem valor de frete") + ": a contribuição dele(s) é provisória." });
    return out;
  }

  // Evento do histórico em linguagem de operação.
  function eventoTxt(e) {
    const d = e.dados || {}, quem = nomeAtor(e.ator);
    if (e.evento === "aberto") return { titulo: "Caso aberto pelo Sentinel", nota: "" };
    if (e.evento === "reaberto") { const n = Array.isArray(d.novaOcorrencia && d.novaOcorrencia.pedidosNovos) ? d.novaOcorrencia.pedidosNovos.length : null; return { titulo: "Reaberto pelo Sentinel", nota: n ? plural(n, "pedido novo", "pedidos novos") + " com o mesmo problema depois da resolução." : "Nova ocorrência depois da resolução." }; }
    if (e.evento === "atualizado") { const sev = d.severidadeAntes && d.severidadeDepois && d.severidadeAntes !== d.severidadeDepois ? "Severidade: " + (SEV[d.severidadeAntes] || d.severidadeAntes) + " → " + (SEV[d.severidadeDepois] || d.severidadeDepois) + "." : ""; return { titulo: "Evidência atualizada", nota: sev }; }
    if (e.evento === "reconhecido") return { titulo: "Reconhecido por " + quem, nota: d.observacao || "" };
    if (e.evento === "resolvido") return { titulo: "Resolvido por " + quem, nota: [d.motivo ? "Motivo: " + d.motivo : "", d.observacao || ""].filter(Boolean).join(" · ") };
    if (e.evento === "condicao_encerrada") return { titulo: "Condição deixou de ocorrer", nota: "O problema não aparece mais nos dados. O caso continua no estado em que estava: quem encerra é a operação." };
    return { titulo: e.evento, nota: "" };
  }

  // Caso reconhecido pelo usuário logado? O ator é gravado como "Nome (#id)" pelo backend.
  const ehMeu = (i, me) => !!(me && me.id != null && i.reconhecido && String(i.reconhecido.por || "").endsWith("(#" + me.id + ")"));

  function criarApi({ base, getToken, fetchImpl }) {
    const f = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    async function req(method, path, { params, body } = {}) {
      const qs = new URLSearchParams();
      Object.entries(params || {}).forEach(([k, v]) => { if (v !== "" && v != null) qs.set(k, v); });
      const url = base + "/sentinel" + path + (qs.toString() ? "?" + qs : "");
      const headers = { Authorization: "Bearer " + getToken() };
      if (body) headers["Content-Type"] = "application/json";
      const r = await f(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
      let j = null;
      try { j = await r.json(); } catch (e) { /* corpo vazio */ }
      if (!r.ok) throw Object.assign(new Error((j && j.erro) || "Erro " + r.status), { status: r.status, code: j && j.code });
      return j;
    }
    return {
      resumo: (q) => req("GET", "/resumo", { params: q }).then((j) => j.resumo),
      contas: (q) => req("GET", "/contas", { params: q }).then((j) => j.contas),
      saude: (q) => req("GET", "/saude", { params: q }).then((j) => j.saude),
      incidentes: (q) => req("GET", "/incidentes", { params: q }),
      incidente: (id) => req("GET", "/incidentes/" + encodeURIComponent(id)).then((j) => j.incidente),
      reconhecer: (id, body) => req("POST", "/incidentes/" + encodeURIComponent(id) + "/reconhecer", { body: body || {} }).then((j) => j.incidente),
      resolver: (id, body) => req("POST", "/incidentes/" + encodeURIComponent(id) + "/resolver", { body }).then((j) => j.incidente),
      // Conferência da tarifa com o Billing (somente leitura do banco; nenhuma chamada ao Mercado Livre).
      conciliacaoPedido: (conta, pedidoId) => req("GET", "/conciliacao/pedidos/" + encodeURIComponent(pedidoId), { params: { conta } }).then((j) => j.conciliacao),
    };
  }

  /* ── Opção D: leitura de negócio, só com o que a API entrega (puro) ── */
  // Contribuição negativa calculada, cálculo provisório, custo pendente e falha de leitura são coisas
  // diferentes e nunca somadas no mesmo número.
  const NATUREZA = {
    perda: { tag: "Contribuição negativa", sec: "Vendas com contribuição negativa", desc: "Pedidos com cálculo completo cuja contribuição ficou negativa. Pode mudar com devoluções e reclamações, que o Sentinel ainda não consulta.", ordem: 0 },
    prov: { tag: "Cálculo provisório", sec: "Possível contribuição negativa, cálculo incompleto", desc: "Falta um componente em parte dos pedidos (por exemplo, o frete). O valor fica fora do total.", ordem: 1 },
    custo: { tag: "Custo pendente", sec: "Vendas sem custo confiável", desc: "Sem custo não há margem: o valor é receita, não prejuízo.", ordem: 2 },
    leitura: { tag: "Falha de leitura", sec: "Contas sem leitura", desc: "Não é problema de margem: as vendas dessas contas não estão sendo conferidas.", ordem: 3 },
  };
  function naturezaCaso(i) {
    if (i.tipo === "leitura_atrasada") return "leitura";
    if (i.tipo === "custo_pendente") return "custo";
    return i.impacto && Number(i.impacto.valor) > 0 ? "perda" : "prov";
  }
  // Grupos por natureza na ordem da lista recebida. Total só de casos não resolvidos com condição ativa.
  function agruparPorNatureza(itens) {
    const g = new Map();
    (itens || []).forEach((i) => {
      const k = naturezaCaso(i), e = g.get(k) || { natureza: k, itens: [], total: 0 };
      e.itens.push(i);
      const v = k === "prov" ? Number((i.detalhes || {}).perdaPendente) || 0 : Number(i.impacto && i.impacto.valor) || 0;
      if (i.status !== "resolvido" && i.condicaoAtiva !== false) e.total = r2(e.total + v);
      g.set(k, e);
    });
    return [...g.values()].sort((a, b) => NATUREZA[a.natureza].ordem - NATUREZA[b.natureza].ordem);
  }

  const CERTEZA_PASSOS = ["Sem margem", "Provisório", "Calculado", "Confirmado"];
  const CERTEZA_IDX = { inconclusivo: 0, pendente: 1, calculado: 2, confirmado: 3 };
  const certezaIdx = (conf) => (Object.prototype.hasOwnProperty.call(CERTEZA_IDX, conf) ? CERTEZA_IDX[conf] : -1);

  const STATUS_ML = { paid: "Pago", partially_refunded: "Pago, com reembolso parcial", partially_paid: "Pagamento parcial", cancelled: "Cancelado", invalid: "Inválido", confirmed: "Aguardando pagamento", payment_required: "Aguardando pagamento", payment_in_process: "Pagamento em processamento", pending_cancel: "Cancelamento pendente" };
  const MOTIVO_CONF = {
    claims_nao_verificados: "devoluções e reclamações ainda não verificadas",
    sem_frete: "o valor do frete ainda não chegou", frete_pack_incompleto: "envio compartilhado com pedido que o Sentinel não leu: frete desconhecido",
    frete_coleta_falhou: "falha ao ler o frete do envio", sem_comissao: "a tarifa de venda não veio no pedido", sem_imposto: "alíquota de imposto do cliente não configurada",
    sem_custo: "SKU sem custo na base do cliente", custo_ambiguo: "mais de um custo possível para o anúncio, sem variação que desempate",
    mlb_repetido_com_custos_diferentes: "o mesmo anúncio aparece com custos diferentes no pedido", reembolso_parcial: "pedido com reembolso parcial",
    provisoria: "cálculo provisório", erro: "erro ao calcular a margem", estado_desconhecido: "estado do cálculo desconhecido",
  };
  const motivoConfTxt = (m) => MOTIVO_CONF[m] || String(m).replace(/_/g, " ");

  // Origem de cada componente da conta.
  const FONTES = {
    pedido: ["Pedido ML", "Valor lido do pedido no Mercado Livre"],
    envio: ["Envio ML", "Custo do envio pago pelo vendedor, lido do Mercado Livre"],
    base: ["Base de custos", "Custo cadastrado na base de custos do cliente"],
    aliquota: ["Alíquota do cliente", "Imposto calculado com a alíquota configurada para o cliente"],
    calculo: ["Cálculo do Sentinel", "Calculado pelo Sentinel a partir dos valores acima"],
    billing: ["Billing ML", "Cobrança registrada no extrato de faturamento do Mercado Livre"],
  };
  const FONTE_COMP = { faturamento: "pedido", comissao: "pedido", frete: "envio", custo: "base", imposto: "aliquota" };

  // Conta de UM pedido. Ausente fica null (nunca 0). "outros" = diferença entre a contribuição do motor
  // e a soma exibida: aparece quando existe, nunca é escondida nem inventada.
  function contaPedido(p) {
    const num = (v) => (v == null ? null : Number(v));
    const fat = num(p.faturamento);
    const linhas = COMPONENTES.map(([chave, rotulo]) => { const v = num(p[chave]); return { chave, rotulo, valor: v, fonte: FONTE_COMP[chave], pctReceita: v != null && fat ? r2((Math.abs(v) / fat) * 100) : null }; });
    const lc = num(p.margemValor);
    const completos = linhas.every((x) => x.valor != null) && lc != null;
    const outros = completos ? r2(lc - (fat - linhas.slice(1).reduce((s, x) => s + x.valor, 0))) : null;
    const fechado = (p.confiabilidade === "calculado" || p.confiabilidade === "confirmado") && lc != null;
    return { linhas, lc, mc: num(p.margemPct), completos, fechado, provisorio: p.confiabilidade === "pendente" && lc != null, outros: outros != null && Math.abs(outros) >= 0.01 ? outros : null };
  }
  const anunciosDoPedido = (p) => [...new Set((p.itens || []).map((it) => it.itemId).filter(Boolean))];
  const contribNegativa = (p) => (p.confiabilidade === "calculado" || p.confiabilidade === "confirmado") && p.margemValor != null && Number(p.margemValor) < 0;
  const pedidoAtencao = (p) => !(p.confiabilidade === "calculado" || p.confiabilidade === "confirmado") || anunciosDoPedido(p).length > 1 || p.elegibilidade === "ressalva";
  function filtrarPedidos(pedidos, filtro, ordem) {
    let l = (pedidos || []).slice();
    if (filtro === "negativa") l = l.filter(contribNegativa);
    if (filtro === "atencao") l = l.filter(pedidoAtencao);
    const lc = (p) => (p.margemValor == null ? Infinity : Number(p.margemValor));
    if (ordem === "recente") l.sort((a, b) => tempo(b.dataPedido) - tempo(a.dataPedido));
    else l.sort((a, b) => (lc(a) === lc(b) ? 0 : lc(a) < lc(b) ? -1 : 1) || tempo(b.dataPedido) - tempo(a.dataPedido));
    return l;
  }
  function resumoPedidos(pedidos) {
    const l = pedidos || [], n = (f) => l.filter(f).length;
    return { total: l.length, negativos: n(contribNegativa), provisorios: n((p) => p.confiabilidade === "pendente"), semMargem: n((p) => p.confiabilidade === "inconclusivo"), atencao: n(pedidoAtencao), multiAnuncio: n((p) => anunciosDoPedido(p).length > 1) };
  }
  // O que olhar num pedido, comparado aos outros do caso. Fato = leitura dos dados; hipótese = ponto a conferir.
  function sinaisPedido(pedidos, p) {
    const out = [], l = pedidos || [];
    const preco = (x) => ((x.itens || []).length === 1 && x.itens[0].preco != null ? Number(x.itens[0].preco) : null);
    const precos = l.map(preco).filter((v) => v != null), pp = preco(p);
    if (pp != null && precos.length > 1 && pp < Math.max(...precos) * 0.95) {
      out.push({ tipo: "fato", texto: "Vendido a " + brl(pp) + " por unidade, abaixo dos " + brl(Math.max(...precos)) + " de outros pedidos deste caso." });
      out.push({ tipo: "hipotese", texto: "Pode ter havido promoção ou desconto. O pedido não informa quem bancou o desconto: confira na Central de Margem." });
    }
    const fretes = l.map((x) => x.frete).filter((v) => v != null).map(Number).sort((a, b) => a - b), med = fretes.length ? fretes[Math.floor(fretes.length / 2)] : null;
    if (p.frete != null && fretes.length > 1 && Number(p.frete) - med >= 5) {
      out.push({ tipo: "fato", texto: "Frete de " + brl(p.frete) + ", acima do frete típico deste caso (" + brl(med) + ")." });
      out.push({ tipo: "hipotese", texto: "Pode ser faixa de peso, distância ou envio compartilhado. Compare a forma de envio deste pedido." });
    }
    (p.itens || []).forEach((it) => { if (it.preco != null && it.custoUnitario != null && Number(it.custoUnitario) >= Number(it.preco)) out.push({ tipo: "fato", texto: "No SKU " + (it.sku || it.itemId) + ", o custo unitário cadastrado (" + brl(it.custoUnitario) + ") é igual ou maior que o preço (" + brl(it.preco) + ")." }); });
    if (p.custo == null) out.push({ tipo: "incerteza", texto: "Sem o custo do produto não dá para afirmar lucro nem contribuição negativa nesta venda." });
    if (p.frete == null) out.push({ tipo: "incerteza", texto: "O pedido não trouxe o valor do frete: o resultado é provisório e fica fora do total." });
    if (p.confiabilidade === "calculado") out.push({ tipo: "incerteza", texto: "Devoluções e reclamações deste pedido não foram verificadas." });
    return out;
  }

  // Conferência da tarifa com o Billing (GET /sentinel/conciliacao/pedidos/:id). Camada de EVIDÊNCIA:
  // não altera a conta da venda; DIVERGENTE não é prejuízo comprovado.
  const MOTIVO_BILLING = {
    sem_registro_billing: "o Billing ainda não tem a cobrança deste pedido", billing_parcial: "a cobrança no Billing veio incompleta",
    campo_billing_ausente: "faltou um campo na cobrança do Billing", sem_cobrancas_de_tarifa: "o Billing não trouxe cobrança de tarifa para o pedido",
    multiplos_itens_nao_validado: "pedido com mais de um item: a conferência ainda não foi validada para esse formato",
    quantidade_maior_que_1_nao_validada: "pedido com mais de uma unidade: a conferência ainda não foi validada para esse formato",
    cupom_nao_validado: "pedido com cupom: o Sentinel não validou quem pagou o desconto", cashback_nao_validado: "pedido com cashback não validado",
    desconto_tipo_desconhecido: "desconto de tipo desconhecido", cancelamento_ou_reembolso_nao_validado: "pedido cancelado ou reembolsado",
    pedido_nao_pago_nao_validado: "pedido ainda não pago", descontos_nao_verificados: "os descontos do pedido ainda não foram consultados",
    descontos_indisponiveis_nao_validado: "o Mercado Livre não informou os descontos do pedido", comissao_ausente: "o pedido não trouxe a tarifa de venda",
    calculo_provisorio: "o cálculo do pedido ainda é provisório", ainda_nao_conciliado: "a conferência deste pedido ainda não foi feita",
    migration_20261119_nao_aplicada: "a conferência com o Billing não está ativa neste ambiente",
    sale_fee_pedido_difere_do_net: "a tarifa do pedido difere da tarifa líquida cobrada", rebate_possivelmente_contado_duas_vezes: "o rebate pode estar contado duas vezes",
    cobrancas_nao_somam_net: "as cobranças não somam a tarifa líquida", identidade_gross_net_violada: "bruta, rebate e líquida não fecham entre si",
    rebate_billing_difere_do_calculado: "o rebate do Billing difere do calculado pelos descontos",
    documento_em_processamento: "documento de cobrança ainda em processamento", conta_nao_verificada: "vínculo da conta não verificado",
    cruzamento_com_descontos_indisponivel: "cruzamento com os descontos indisponível", tarifa_do_pedido_e_bruta: "a tarifa registrada no pedido é a bruta",
  };
  const motivoBillingTxt = (m) => MOTIVO_BILLING[m] || "motivo técnico: " + String(m).replace(/_/g, " ");
  const centavosParaReais = (v) => (v == null || !Number.isFinite(Number(v)) ? null : r2(Number(v) / 100));
  function billingVista(c) {
    if (!c) return { cls: "na", ic: "—", curto: "sem dado", titulo: "Conferência com o Billing indisponível", texto: "Não foi possível consultar a conferência deste pedido agora.", valores: null, motivos: [], avisos: [], documento: "", desatualizada: false };
    const lista = (c.motivos || []).map((m) => (typeof m === "string" ? { codigo: m, categoria: "" } : m));
    const ct = c.centavos || null;
    const valores = ct ? { pedido: centavosParaReais(ct.comissao), bruta: centavosParaReais(ct.gross), rebate: centavosParaReais(ct.rebate), liquida: centavosParaReais(ct.net) } : null;
    const d = c.documento || {};
    const documento = d.definitivo ? "Documento de cobrança processado." : d.documento === "PROCESSING" || d.documento === "MISTO" ? "Documento de cobrança ainda em processamento: o valor pode mudar." : "";
    const base = { valores, motivos: lista.filter((m) => m.categoria !== "aviso").map((m) => motivoBillingTxt(m.codigo)), avisos: lista.filter((m) => m.categoria === "aviso").map((m) => motivoBillingTxt(m.codigo)), documento, desatualizada: !!c.desatualizada };
    if (c.disponivel === false) return Object.assign(base, { cls: "na", ic: "—", curto: "indisponível", titulo: "Conferência com o Billing indisponível", texto: "A conferência com o Billing ainda não está ativa neste ambiente.", motivos: [] });
    if (c.estado === "TARIFA_LIQUIDA_COMPROVADA") {
      const reb = valores && valores.rebate > 0 && valores.bruta != null && valores.liquida != null;
      return Object.assign(base, { cls: "ok", ic: "✓", curto: "confere", titulo: reb ? "Tarifa confere com o Billing, com rebate" : "Tarifa confere com o Billing",
        texto: reb ? "Tarifa bruta " + brl(valores.bruta) + " − rebate " + brl(valores.rebate) + " = líquida " + brl(valores.liquida) + ". A tarifa do pedido já é a líquida: o rebate está dentro dela e não é somado de novo." : "A tarifa registrada no pedido é a mesma que o Mercado Livre cobrou." });
    }
    const dif = valores && valores.pedido != null && valores.liquida != null ? r2(Math.abs(valores.pedido - valores.liquida)) : null;
    if (c.estado === "TARIFA_BRUTA_COMPROVADA") return Object.assign(base, { cls: "warn", ic: "≠", curto: "em revisão", titulo: "O pedido registra a tarifa bruta", texto: "O Mercado Livre cobrou menos que a tarifa registrada no pedido. É uma inconsistência a investigar; nenhum crédito é aplicado à conta da venda." });
    if (c.estado === "DIVERGENTE") return Object.assign(base, { cls: "warn", ic: "≠", curto: dif ? "diferença " + brl(dif) : "em revisão", titulo: dif ? "Diferença de " + brl(dif) + " na tarifa" : "Pedido e Billing não fecham", texto: "Os valores do pedido e da cobrança não batem. Vai para revisão e não é prejuízo comprovado. A conta da venda continua usando a tarifa do pedido." });
    return Object.assign(base, { cls: "pend", ic: "…", curto: "não conferido", titulo: "Ainda sem comprovação no Billing", texto: "Nada a afirmar sobre a tarifa deste pedido por enquanto." });
  }

  // Ordem de verificação: próxima ação do backend + fatos dos pedidos. Nunca afirma causa.
  function passosCaso(i, pedidos) {
    const token = /token|conex/i.test(String(i.proximaAcao) + " " + JSON.stringify(i.detalhes || {}));
    const P = [{ t: i.proximaAcao, pq: "Próxima ação registrada pelo Sentinel para este tipo de caso.", dest: i.tipo === "custo_pendente" ? "bases" : i.tipo === "margem_negativa" ? "central" : token ? "clientes" : null }];
    if (i.tipo === "margem_negativa") {
      const s = sinais(pedidos), f = (a, re) => s.find((x) => x.tipo === "fato" && x.area === a && (!re || re.test(x.texto)));
      if (f("preco")) P.push({ t: "Confira o preço e as promoções do anúncio", pq: f("preco").texto + " É um ponto a conferir, não a causa comprovada.", dest: "central" });
      if (f("custo")) P.push({ t: "Confira o custo cadastrado na base", pq: f("custo").texto + " Um custo errado (kit, variação, unidade) muda todo o resultado.", dest: "bases" });
      if (f("frete", /variou/)) P.push({ t: "Compare os pedidos de frete mais alto", pq: f("frete", /variou/).texto, secao: "pedidos" });
      P.push({ t: "Registre o que foi feito ao resolver", pq: "Se aparecer pedido novo com o mesmo problema depois da resolução, o Sentinel reabre o caso." });
    } else if (i.tipo === "custo_pendente") {
      P.push({ t: "Depois do cadastro, resolva o caso", pq: "Se entrar pedido novo sem custo, o caso reabre sozinho." + (i.vezesReaberto ? " Este caso já reabriu " + i.vezesReaberto + "×: confira se o custo foi salvo no SKU certo." : "") });
    } else {
      P.push({ t: "Confirme que a leitura voltou", pq: "Quando a conta voltar a ser lida, o caso mostra que a condição deixou de ocorrer. Então resolva com o motivo." });
    }
    return P;
  }

  // "Como ler" de cada indicador.
  const AJUDA = {
    perda: { o: "Soma da contribuição negativa dos pedidos com cálculo completo nos casos abertos.", e: "Pedidos do período com receita, comissão, frete, custo e imposto conhecidos.", f: "Cálculo provisório, receita sem custo e casos resolvidos.", l: "É contribuição calculada, não prejuízo confirmado: devoluções e reclamações ainda não entram." },
    custo: { o: "Receita de pedidos cujo produto não tem custo confiável na base do cliente.", e: "Casos abertos de custo ausente ou ambíguo.", f: "Não entra na contribuição negativa: o resultado dessas vendas é desconhecido.", l: "Desce quando os custos são cadastrados. Não indica lucro nem prejuízo." },
    casos: { o: "Casos ainda não resolvidos, inclusive os que alguém já reconheceu.", e: "Contribuição negativa, custo pendente e falhas de leitura.", f: "Casos resolvidos.", l: "Críticos primeiro. Um caso resolvido reabre se o problema voltar." },
    cob: { o: "Quantas vendas lidas têm todos os dados para calcular a margem.", e: "Vendas pagas lidas pelo Sentinel no período.", f: "Pedidos cancelados ou não pagos.", l: "Mostra o quanto o Sentinel enxerga. Não diz se as vendas dão lucro." },
  };

  const api0 = { OFF_TXT, agruparAlertas, idadeTxt, WORKER, NIVEL, esc, brl, pct, duracao, desde, linkCentral, linkBases, periodoParaDesde, prioridadeExplicada, estadoDaTela, criarApi, TIPOS, STATUS, SEV, CONF, IMPACTO,
    VISOES, MOTIVOS, estadoMotor, particionar, agruparPorConta, atividade, impactoVisivel, coberturaInfo, composicao, sinais, eventoTxt, ehMeu, nomeAtor,
    NATUREZA, naturezaCaso, agruparPorNatureza, CERTEZA_PASSOS, certezaIdx, STATUS_ML, motivoConfTxt, FONTES, FONTE_COMP, contaPedido, anunciosDoPedido, contribNegativa, pedidoAtencao, filtrarPedidos, resumoPedidos, sinaisPedido, motivoBillingTxt, billingVista, passosCaso, AJUDA };
  if (typeof module !== "undefined" && module.exports) module.exports = api0;
  root.Sentinel = api0;
  if (typeof document === "undefined") return;

  /* ── UI ─────────────────────────────────────────────────────────────── */
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);
  const DEMO = params.get("demo") === "1";
  const TOKEN_KEY = "vf-token", USER_KEY = "vf-user";
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsDel = (k) => { try { localStorage.removeItem(k); } catch (e) { /* sem storage */ } };
  const eu = () => { if (DEMO) return { id: 0 }; try { return JSON.parse(lsGet(USER_KEY) || "{}") || {}; } catch (e) { return {}; } };

  function apiBase() {
    const m = document.querySelector('meta[name="vf-api-base"]');
    if (m && m.content.trim()) return m.content.trim().replace(/\/+$/, "");
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return location.origin;
    return "https://venforce-server.onrender.com";
  }

  let api = null;
  const S = { carregando: true, atualizando: false, erro: null, saude: null, saudeErro: false, resumo: null, contas: [], incidentes: null, carregadoEm: null,
    aba: "fila", visao: "abertos", agrupar: "natureza", soMeus: false, filaErro: null, ocupadoId: null, ajuda: null,
    detalhe: null, form: null, acaoErro: null, pedTodos: false, ped: null, pedFiltro: "todos", pedOrdem: "negativa", conc: {} };
  const F = { squad: "", conta: "", tipo: "", severidade: "", periodo: "todos", busca: "" };
  const F0 = Object.assign({}, F);
  let lastFocus = null, reqSeq = 0;
  const filtrosAtivos = () => Object.keys(F0).some((k) => F[k] !== F0[k]);

  const dt = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
  const dia = (iso) => (iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "—");
  const offBadge = (ativa) => (ativa === false ? '<span class="sn-off" title="O Sentinel não lê pedidos desta conta; o caso fica para consulta e decisão humana.">' + OFF_TXT + "</span>" : "");
  const sevTag = (s, titulo) => '<span class="sn-sev sn-sev--' + esc(s) + '"' + (titulo ? ' title="' + esc(titulo) + '"' : "") + ">" + esc(SEV[s] || s) + "</span>";
  const confTag = (c) => '<span class="sn-conf sn-conf--' + esc(c) + '" title="' + esc((CONF[c] || ["", ""])[1]) + '">' + esc((CONF[c] || [c])[0]) + "</span>";
  const contaDe = (id) => S.contas.find((c) => String(c.contaId) === String(id)) || null;
  const leituraRuim = (c) => !!c && c.ativo !== false && (c.situacao === "atrasada" || c.situacao === "erro" || c.situacao === "nunca_lida");
  // Caso financeiro cuja conta (ou o motor inteiro) está sem leitura em dia.
  const semLeituraDe = (i) => { const n = estadoMotor(S).nivel; return i.tipo !== "leitura_atrasada" && i.contaAtiva !== false && (n === "danger" || n === "off" || leituraRuim(contaDe(i.contaId))); };
  const ehToken = (i) => /token/i.test(String((i.detalhes && (i.detalhes.categoria || i.detalhes.ultimoErro)) || "") + " " + String(i.motivo || ""));
  // Título de leitura atrasada gravado pelo backend congela a duração do momento da abertura:
  // aqui o título é neutro e a duração vem AO VIVO de /contas.
  const tituloCaso = (i) => (i.tipo === "leitura_atrasada" ? (ehToken(i) ? "Conexão com o Mercado Livre indisponível" : "Conta sem leitura do Sentinel") : i.titulo);
  const skusTxt = (i) => { const s = (i.detalhes && i.detalhes.skus) || []; return s.length ? "SKU " + s.slice(0, 2).join(", ") + (s.length > 2 ? " +" + (s.length - 2) : "") : ""; };

  function ctxLinks(i, cls) {
    const b = (href, txt, forte) => '<a class="vf-btn vf-btn--sm ' + (forte ? "vf-btn--secondary" : "vf-btn--ghost") + " " + (cls || "") + '" href="' + esc(href) + '">' + txt + "</a>";
    if (i.tipo === "leitura_atrasada") return ehToken(i) ? b("clientes.html", "Abrir Clientes", true) : "";
    if (i.tipo === "custo_pendente") return b(linkBases(i), "Abrir Bases de custo", true) + b(linkCentral(i), "Central de Margem");
    return b(linkCentral(i), "Abrir na Central de Margem", true) + b(linkBases(i), "Bases de custo");
  }

  function filtroParams() {
    return { squad: F.squad, conta: F.conta, tipo: F.tipo, severidade: F.severidade, busca: F.busca.trim(), desde: periodoParaDesde(F.periodo), limit: LIMITE_LISTA };
  }

  async function carregar(silencioso) {
    const seq = ++reqSeq;
    const temTela = !!S.incidentes && silencioso;
    S.carregando = !temTela; S.atualizando = temTela; S.erro = null; render();
    try {
      const escopo = { squad: F.squad, conta: F.conta };
      // A saúde é complementar: se ela falhar, a fila continua (e a faixa do motor avisa).
      const saudeP = api.saude(escopo).then((x) => ({ x }), (e) => (e.status === 401 ? Promise.reject(e) : { erro: true }));
      const [resumo, contas, incidentes, sd] = await Promise.all([api.resumo(escopo), api.contas({}), api.incidentes(filtroParams()), saudeP]);
      if (seq !== reqSeq) return; // resposta de um filtro antigo
      Object.assign(S, { resumo, contas, incidentes, saude: sd.x || null, saudeErro: !!sd.erro, carregando: false, atualizando: false, carregadoEm: Date.now() });
    } catch (e) {
      if (seq !== reqSeq) return;
      if (e.status === 401) { lsDel(TOKEN_KEY); lsDel(USER_KEY); location.replace("index.html"); return; }
      S.carregando = false; S.atualizando = false;
      S.erro = e.status === 403 ? "Seu perfil não tem acesso ao Sentinel." : e.message || "Falha ao carregar.";
    }
    render();
  }

  /* ── Render: cabeçalho, motor, síntese ──────────────────────────────── */
  function renderFrescor() {
    const el = $("#sn-frescor");
    if (S.carregando && !S.carregadoEm) { el.innerHTML = ""; return; }
    const velho = S.carregadoEm && Date.now() - S.carregadoEm > TELA_VELHA_MS;
    el.innerHTML = '<span class="sn-frescor__txt' + (velho ? " is-velho" : "") + '">' + (S.atualizando ? "Atualizando…" : S.carregadoEm ? (Date.now() - S.carregadoEm < 60000 ? "Tela atualizada agora" : "Tela atualizada há " + duracao(Date.now() - S.carregadoEm)) + (velho ? " — pode estar defasada" : "") : "") + "</span>" +
      '<button type="button" class="vf-btn vf-btn--sm vf-btn--secondary" id="sn-atualizar"' + (S.atualizando ? " disabled" : "") + ">Atualizar</button>";
  }

  function renderMotor() {
    const el = $("#sn-motor");
    if (S.erro) { el.hidden = true; return; }
    el.hidden = false;
    if (S.carregando && !S.resumo) { el.className = "sn-motor is-unknown"; el.innerHTML = '<div class="sn-motor__estado"><span class="sn-motor__dot" aria-hidden="true"></span><div><strong>Consultando o motor…</strong></div></div>'; return; }
    const m = estadoMotor(S), g = agruparAlertas(S.saude && S.saude.alertas);
    // Um alerta crítico por conta (o backend emite token + leitura atrasada para a mesma conta).
    const vistos = new Set();
    g.critico = g.critico.filter((x) => { const k = x.contaId == null ? x.codigo : "c" + x.contaId; if (vistos.has(k)) return false; vistos.add(k); return true; });
    el.className = "sn-motor is-" + m.nivel;
    el.innerHTML = '<div class="sn-motor__estado"><span class="sn-motor__dot" aria-hidden="true"></span><div><strong>' + esc(m.titulo) + "</strong><span>" + esc(m.detalhe) + "</span></div></div>" +
      (m.fatos.length ? '<ul class="sn-motor__fatos">' + m.fatos.map((f) => '<li class="' + (f.nivel ? "is-" + f.nivel : "") + '"><b>' + esc(f.n) + "</b> " + esc(f.texto) + "</li>").join("") + "</ul>" : "") +
      (S.aba === "motor" ? "" : '<button type="button" class="vf-btn vf-btn--sm vf-btn--ghost sn-motor__mais" data-tab="motor">Motor e contas</button>') +
      (g.critico.length ? '<ul class="sn-motor__criticos" id="sn-banners">' + g.critico.slice(0, 3).map((a) => '<li role="alert">' + esc(a.mensagem) + (a.contaId ? ' <button type="button" class="sn-link" data-alerta-conta="' + esc(a.contaId) + '">ver casos da conta</button>' : "") + "</li>").join("") + (g.critico.length > 3 ? "<li>+ " + (g.critico.length - 3) + " alerta(s) crítico(s) em Motor e contas</li>" : "") + "</ul>" : "");
  }

  function barraCobertura(c) {
    if (!c.vendas) return "";
    const seg = (n, cls, rot) => (n ? '<span class="sn-cob__seg ' + cls + '" style="flex:' + n + '" title="' + esc(n + " " + rot) + '"></span>' : "");
    return '<div class="sn-cob__bar" role="img" aria-label="' + esc(c.calculadas + " calculadas, " + c.provisorias + " provisórias, " + c.inconclusivas + " sem margem, de " + c.vendas + " vendas lidas") + '">' + seg(c.calculadas, "is-calc", "calculadas") + seg(c.provisorias, "is-prov", "provisórias") + seg(c.inconclusivas, "is-inc", "sem margem") + "</div>";
  }

  /* ── Opção D: peças comuns ─────────────────────────────────────────── */
  const ICONE = {
    perda: '<path d="M3 6l5 5 3-3 6 6"/><path d="M17 9.5V14h-4.5"/>',
    prov: '<path d="M6 3h8M6 17h8M7 3v2.5L10 10l3-4.5V3M7 17v-2.5L10 10l3 4.5V17"/>',
    custo: '<path d="M3 10.2V4a1 1 0 0 1 1-1h6.2l7 7-7.2 7.2z"/><circle cx="7" cy="7" r="1.2"/>',
    leitura: '<path d="M2.5 7.5a10.5 10.5 0 0 1 15 0M5.5 10.5a6.2 6.2 0 0 1 9 0M8.4 13.4a2.2 2.2 0 0 1 3.2 0"/><path d="M3 3l14 14"/>',
  };
  const icone = (k, s) => '<svg width="' + (s || 18) + '" height="' + (s || 18) + '" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONE[k] + "</svg>";
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  const iniciais = (n) => String(n || "").split(/\s+/).filter((x) => /^\p{L}/u.test(x)).slice(0, 2).map((x) => x[0]).join("").toUpperCase() || "?";
  const statusTag = (i) => '<span class="sn-status sn-status--' + esc(i.status) + '">' + esc(i.status === "reaberto" ? "Reaberto " + (i.vezesReaberto || 1) + "×" : STATUS[i.status]) + "</span>";
  function quemTrata(i) {
    if (i.status === "resolvido") return "Resolvido por " + esc(nomeAtor(i.resolvido && i.resolvido.por)) + (i.resolvido && i.resolvido.motivo ? " — " + esc(i.resolvido.motivo) : "");
    if (i.status === "reconhecido") return "Em tratamento por <strong>" + esc(nomeAtor(i.reconhecido && i.reconhecido.por)) + "</strong> · há " + desde(i.reconhecido && i.reconhecido.em);
    return "Ninguém reconheceu ainda · aberto há " + desde(i.reabertoEm || i.abertoEm);
  }
  function donoCurto(i) {
    if (i.status === "resolvido") { const n = nomeAtor(i.resolvido && i.resolvido.por); return '<span class="sn-av is-ok" aria-hidden="true">' + esc(iniciais(n)) + "</span><span>Resolvido por " + esc(n) + " · há " + desde(i.resolvido && i.resolvido.em) + "</span>"; }
    if (i.status === "reconhecido") { const n = nomeAtor(i.reconhecido && i.reconhecido.por); return '<span class="sn-av" aria-hidden="true">' + esc(iniciais(n)) + "</span><span>" + esc(n) + " está tratando · há " + desde(i.reconhecido && i.reconhecido.em) + "</span>"; }
    return '<span class="sn-av is-vazio" aria-hidden="true">?</span><span>Sem responsável · aberto há ' + desde(i.reabertoEm || i.abertoEm) + "</span>";
  }
  const podeReconhecer = (i) => i.status === "aberto" || i.status === "reaberto";
  const btnReconhecer = (i) => (podeReconhecer(i) ? '<button type="button" class="vf-btn vf-btn--sm vf-btn--secondary" data-reconhecer="' + esc(i.id) + '"' + (S.ocupadoId === i.id ? " disabled" : "") + ' title="Registra que você viu e está tratando este caso">' + (S.ocupadoId === i.id ? "Registrando…" : "Reconhecer") + "</button>" : "");
  // Valor em destaque do caso, com a natureza escrita (nunca só a cor).
  function valorCaso(i) {
    const nat = naturezaCaso(i);
    if (nat === "leitura") { const conta = contaDe(i.contaId); return { valor: conta && conta.atrasoSegundos != null && i.condicaoAtiva !== false ? idadeTxt(conta.atrasoSegundos) : "—", natureza: "sem leitura · vendas não conferidas", tom: "slate" }; }
    const imp = impactoVisivel(i);
    return { valor: imp.valor, natureza: imp.natureza, tom: nat === "custo" ? "warn" : imp.tom };
  }
  function legendaCaso(i) {
    const d = i.detalhes || {}, nat = naturezaCaso(i);
    if (nat === "perda" && d.margemMediaPct != null && d.faturamentoObservado != null) return "MC média " + pct(d.margemMediaPct) + " sobre " + brl(d.faturamentoObservado) + " de receita";
    if (nat === "prov" && d.pedidosPendentes) return plural(d.pedidosPendentes, "pedido com cálculo provisório", "pedidos com cálculo provisório");
    if (nat === "custo" && d.motivos) return [d.motivos.sem_custo ? plural(d.motivos.sem_custo, "item sem custo", "itens sem custo") : "", d.motivos.custo_ambiguo ? plural(d.motivos.custo_ambiguo, "item com custo ambíguo", "itens com custo ambíguo") : ""].filter(Boolean).join(" · ");
    return "";
  }

  /* ── Render: indicadores ───────────────────────────────────────────── */
  function ajudaHtml(k) {
    const a = AJUDA[k];
    return '<div class="sn-ajuda" id="sn-ajuda-' + k + '"' + (S.ajuda === k ? "" : " hidden") + "><p><b>O que é:</b> " + esc(a.o) + "</p><p><b>Entra:</b> " + esc(a.e) + "</p><p><b>Não entra:</b> " + esc(a.f) + "</p><p><b>Como ler:</b> " + esc(a.l) + "</p></div>";
  }
  function renderSintese() {
    const el = $("#sn-sintese"), r = S.resumo;
    if (!r || S.erro) { el.innerHTML = ""; el.hidden = true; return; }
    el.hidden = false;
    const c = coberturaInfo(r.cobertura), dias = r.janelaDias || 30;
    const P = S.incidentes ? particionar(S.incidentes.itens, S.incidentes.total) : null;
    const kpi = (k, rot, nat, valor, tom, pe, extra) => '<div class="sn-kpi"><div class="sn-kpi__top"><span class="sn-kpi__rot">' + rot + '</span><button type="button" class="sn-ajuda-btn" data-ajuda="' + k + '" aria-expanded="' + (S.ajuda === k) + '" aria-controls="sn-ajuda-' + k + '" aria-label="Como ler: ' + esc(rot) + '">?</button></div>' +
      (nat ? '<span class="sn-kpi__nat is-' + nat[0] + '">' + nat[1] + "</span>" : "") + '<span class="sn-kpi__val' + (tom ? " is-" + tom : "") + '">' + valor + '</span><span class="sn-kpi__pe">' + pe + "</span>" + (extra || "") + ajudaHtml(k) + "</div>";
    el.innerHTML =
      kpi("perda", "Contribuição negativa", ["perda", "calculada · não é prejuízo confirmado"], esc(brl(r.perdaContribuicaoObservada)), r.perdaContribuicaoObservada > 0 ? "danger" : "", "casos abertos · últimos " + dias + " dias · sujeita a devoluções") +
      kpi("custo", "Receita sem custo conferido", ["custo", "não é prejuízo"], esc(brl(r.receitaCustoPendente)), "", "falta custo para calcular a margem") +
      kpi("casos", "Casos abertos", null, esc(r.incidentesAbertos), "", plural(r.incidentesCriticos || 0, "crítico", "críticos") + (P ? " · " + P.acao.length + (P.abertosParciais ? "+" : "") + " sem responsável" : "")) +
      kpi("cob", "Margem calculável", null, c.vendas ? esc(c.calculadas) + "<small> de " + esc(c.vendas) + " vendas</small>" : "—", "", c.vendas ? esc(c.provisorias) + " provisórias · " + esc(c.inconclusivas) + " sem margem · " + esc(c.excluidos) + " fora (cancelados/não pagos)" : "nenhuma venda lida no período", barraCobertura(c));
  }

  /* ── Render: fila de casos (cards por natureza) ────────────────────── */
  const COLS = '<div class="sn-cols" aria-hidden="true"><span></span><span>Problema</span><span>Impacto</span><span>Próxima ação</span></div>';
  function cardCaso(i, semOnde) {
    const nat = naturezaCaso(i), v = valorCaso(i), at = atividade(i, null, semLeituraDe(i)), leg = legendaCaso(i), titulo = tituloCaso(i);
    const onde = [semOnde ? "" : "<strong>" + esc(i.clienteNome) + "</strong> · " + esc(i.contaNome), i.chave && i.chave !== "conta" && !String(titulo).includes(i.chave) ? "<code>" + esc(i.chave) + "</code>" : "", skusTxt(i) ? esc(skusTxt(i)) : ""].filter(Boolean).join(" · ");
    const proxima = i.status === "resolvido" ? (i.resolvido && i.resolvido.motivo ? "Resolvido: " + i.resolvido.motivo : "Resolvido") : i.proximaAcao;
    return '<article class="sn-card sn-card--' + nat + (i.status === "resolvido" ? " is-resolvido" : "") + '" tabindex="0" data-inc="' + esc(i.id) + '" aria-label="' + esc(SEV[i.severidade] + ": " + titulo + ", " + (v.valor || "") + " " + v.natureza + ", " + i.clienteNome) + '">' +
      '<span class="sn-card__ic sn-ic--' + nat + '" title="' + esc(NATUREZA[nat].tag) + '">' + icone(nat) + "</span>" +
      '<div class="sn-card__col sn-card__prob"><div class="sn-card__meta">' + sevTag(i.severidade, prioridadeExplicada(i)) + (i.status !== "aberto" ? statusTag(i) : "") + (i.vezesReaberto && i.status !== "reaberto" ? '<span class="sn-tag">reaberto ' + esc(i.vezesReaberto) + "×</span>" : "") + offBadge(i.contaAtiva) + "</div>" +
        '<h3 class="sn-card__titulo">' + esc(titulo) + "</h3>" + (onde ? '<div class="sn-card__onde">' + onde + "</div>" : "") + '<span class="sn-ativ sn-ativ--' + at.nivel + '">' + esc(at.texto) + "</span></div>" +
      '<div class="sn-card__col"><span class="sn-lbl">Impacto</span><div class="sn-card__valor is-' + v.tom + '">' + esc(v.valor || "—") + '</div><div class="sn-card__nat">' + esc(v.natureza) + (i.pedidosAfetados ? " · " + plural(i.pedidosAfetados, "pedido", "pedidos") : "") + "</div>" + (leg ? '<div class="sn-card__leg">' + esc(leg) + "</div>" : "") + "<div>" + confTag(i.confiabilidade) + "</div></div>" +
      '<div class="sn-card__col"><span class="sn-lbl">Próxima ação</span><div class="sn-card__acao">' + esc(proxima) + '</div><div class="sn-card__dono">' + donoCurto(i) + btnReconhecer(i) + "</div></div></article>";
  }
  function comeceHtml(i) {
    const nat = naturezaCaso(i), v = valorCaso(i);
    const por = ["Severidade " + SEV[i.severidade].toLowerCase(), v.valor && v.valor !== "—" ? v.valor + " · " + v.natureza : "", "ninguém reconheceu ainda"].filter(Boolean).join(" · ");
    return '<section class="sn-comece" aria-label="Comece por aqui"><span class="sn-card__ic sn-ic--' + nat + '">' + icone(nat) + '</span><div class="sn-comece__txt"><span class="sn-comece__eb">Comece por aqui</span><strong>' + esc(tituloCaso(i)) + '</strong><span class="sn-sub">' + esc(i.clienteNome + " · " + i.contaNome) + " — " + esc(por) + '</span><p><span aria-hidden="true">→</span> ' + esc(i.proximaAcao) + '</p></div><div class="sn-comece__btns"><button type="button" class="vf-btn vf-btn--sm vf-btn--primary" data-abrir="' + esc(i.id) + '">Investigar</button>' + btnReconhecer(i) + "</div></section>";
  }
  function listaPorNatureza(itens) {
    return agruparPorNatureza(itens).map((g) => {
      const N = NATUREZA[g.natureza];
      const tot = !g.total ? "" : g.natureza === "custo" ? brl(g.total) + " de receita sem custo" : g.natureza === "prov" ? brl(g.total) + " provisório, fora do total" : brl(g.total) + " de contribuição negativa";
      return '<section class="sn-nat sn-nat--' + g.natureza + '"><header class="sn-nat__h"><h2>' + esc(N.sec) + ' <span class="sn-n">' + g.itens.length + "</span></h2>" + (tot ? '<span class="sn-nat__tot">' + esc(tot) + "</span>" : "") + "<p>" + esc(N.desc) + "</p></header>" + COLS + '<div class="sn-cards">' + g.itens.map((i) => cardCaso(i)).join("") + "</div></section>";
    }).join("");
  }
  function listaPorCliente(itens) {
    return agruparPorConta(itens).map((g) => {
      const c = contaDe(g.contaId), sit = c ? (c.ativo === false ? null : estadoDe(c)) : null;
      return '<section class="sn-nat"><header class="sn-nat__h sn-grupo__head"><div><h2>' + esc(g.clienteNome) + ' <span class="sn-sub">· ' + esc(g.contaNome) + (g.squad ? " · " + esc(g.squad.nome) : "") + "</span></h2>" + offBadge(g.contaAtiva) + (sit ? '<span class="vf-status ' + sit[0] + '">' + esc(sit[1]) + "</span>" : "") + "</div>" +
        '<div class="sn-grupo__nums"><span>' + plural(g.itens.length, "caso", "casos") + "</span>" + (g.perda ? '<span class="is-danger">contribuição negativa ' + brl(g.perda) + "</span>" : "") + (g.semCusto ? "<span>receita sem custo " + brl(g.semCusto) + "</span>" : "") + "</div></header>" +
        COLS + '<div class="sn-cards">' + g.itens.map((i) => cardCaso(i, true)).join("") + "</div></section>";
    }).join("");
  }

  function vazioFila(P) {
    const m = estadoMotor(S), filtrado = filtrosAtivos();
    if ((S.visao === "acao" || S.visao === "abertos") && !filtrado) {
      if (m.confiavel) return vazio("Nada pede ação agora", (S.visao === "acao" ? "Nenhum caso aberto sem reconhecimento. " : "Nenhum caso aberto. ") + esc(m.detalhe) + (S.visao === "acao" && P.tratamento.length ? " Há " + plural(P.tratamento.length, "caso", "casos") + " em tratamento." : ""));
      return vazio("Nenhum caso aberto — mas isso não comprova saúde", esc(m.titulo) + ". " + esc(m.detalhe), '<button type="button" class="vf-btn vf-btn--sm vf-btn--secondary" data-tab="motor">Ver motor e contas</button>');
    }
    return vazio(filtrado ? "Nenhum caso com esses filtros" : "Nenhum caso em “" + VISOES[S.visao][0] + "”", filtrado ? "Os filtros valem para todas as visões." : "", filtrado ? '<button type="button" class="vf-btn vf-btn--sm vf-btn--secondary" data-limpar>Limpar filtros</button>' : "");
  }

  function painelFila() {
    const P = particionar(S.incidentes.itens, S.incidentes.total), me = eu();
    let itens = P[S.visao];
    const meus = P.tratamento.filter((i) => ehMeu(i, me)).length;
    if (S.visao === "tratamento" && S.soMeus) itens = itens.filter((i) => ehMeu(i, me));
    const mais = P.abertosParciais ? "+" : "";
    const n = { abertos: P.abertos.length + mais, acao: P.acao.length + mais, tratamento: P.tratamento.length + mais, resolvidos: P.totalResolvidos == null ? P.resolvidos.length + "+" : P.totalResolvidos };
    const seg = Object.keys(VISOES).map((k) => '<button type="button" class="vf-segmented__item' + (S.visao === k ? " is-active" : "") + '" role="tab" aria-selected="' + (S.visao === k) + '" data-visao="' + k + '">' + VISOES[k][0] + ' <span class="sn-n">' + esc(n[k]) + "</span></button>").join("");
    const agr = [["natureza", "Por natureza"], ["cliente", "Por cliente"]].map(([k, r]) => '<button type="button" class="vf-segmented__item' + (S.agrupar === k ? " is-active" : "") + '" aria-pressed="' + (S.agrupar === k) + '" data-agrupar="' + k + '">' + r + "</button>").join("");
    const avisos =
      (S.filaErro ? '<div class="sn-aviso is-danger" role="alert">' + esc(S.filaErro) + "</div>" : "") +
      (P.abertosParciais ? '<div class="sn-aviso is-warn" role="status">Há mais casos abertos do que os ' + S.incidentes.itens.length + " carregados (" + S.incidentes.total + " no total). A lista e as contagens estão incompletas: filtre por conta ou tipo.</div>" : "") +
      (S.visao === "resolvidos" && P.faltam && !P.abertosParciais ? '<div class="sn-aviso" role="status">Mostrando os ' + P.resolvidos.length + " resolvidos mais recentes de " + P.totalResolvidos + ". Use período, conta ou busca para ver os demais.</div>" : "");
    const comece = S.visao !== "resolvidos" && P.acao.length ? comeceHtml(P.acao[0]) : "";
    return '<div class="sn-fila-head"><div class="vf-segmented" role="tablist" aria-label="Visão da fila">' + seg + '</div><div class="vf-segmented sn-agr" aria-label="Organização">' + agr + "</div></div>" +
      '<p class="sn-visao-desc">' + esc(VISOES[S.visao][1]) + (S.visao === "tratamento" && me.id != null && meus ? ' <label class="sn-meus"><input type="checkbox" id="sn-so-meus"' + (S.soMeus ? " checked" : "") + "> só os que eu reconheci (" + meus + ")</label>" : "") + "</p>" +
      avisos + comece + (itens.length ? (S.agrupar === "cliente" ? listaPorCliente(itens) : listaPorNatureza(itens)) : vazioFila(P));
  }

  /* ── Render: motor e contas ─────────────────────────────────────────── */
  function painelMotor() {
    const m = estadoMotor(S), h = S.saude, cob = coberturaInfo((h && h.cobertura) || (S.resumo && S.resumo.cobertura));
    const abertosPorConta = new Map();
    ((S.incidentes && S.incidentes.itens) || []).forEach((i) => { if (i.status !== "resolvido") abertosPorConta.set(i.contaId, (abertosPorConta.get(i.contaId) || 0) + 1); });
    const parcial = S.incidentes && particionar(S.incidentes.itens, S.incidentes.total).abertosParciais;
    const cs = S.contas.filter((c) => (!F.squad || (c.squad && String(c.squad.id) === F.squad)) && (!F.conta || String(c.contaId) === F.conta));
    const item = (rot, val) => "<div><dt>" + rot + "</dt><dd>" + val + "</dd></div>";
    const motor = '<section class="sn-bloco"><h2 class="sn-h2">Motor de leitura</h2>' +
      (h && h.worker ? '<dl class="sn-facts">' + item("Estado", '<span class="vf-status ' + (WORKER[h.worker.estado] || WORKER.sem_dados)[0] + '">Worker ' + (WORKER[h.worker.estado] || WORKER.sem_dados)[1] + "</span>") + item("Última execução", h.worker.ultimaExecucaoEm ? "há " + idadeTxt(h.worker.idadeSegundos) : "—") + item("Última coleta sem erro", h.ultimaColetaOkEm ? "há " + desde(h.ultimaColetaOkEm) : "—") + item("Maior atraso entre contas", idadeTxt(h.checkpointIdadeMaxSegundos)) + (h.limiteLeituraMin ? item("Limite de leitura", esc(h.limiteLeituraMin) + " min") : "") + (h.worker.intervaloEsperadoSegundos ? item("Intervalo esperado", "até " + idadeTxt(2 * h.worker.intervaloEsperadoSegundos)) : "") + "</dl>" +
        '<p class="sn-nota">' + esc((WORKER[h.worker.estado] || WORKER.sem_dados)[2]) + "</p>"
        : '<p class="sn-nota">' + esc(m.detalhe) + ' <button type="button" class="sn-link" id="sn-retry">Tentar de novo</button></p>') + "</section>";
    const g = agruparAlertas(h && h.alertas);
    const alertas = ["critico", "aviso", "info"].map((nv) => g[nv].map((a) => '<li class="sn-alerta"><span class="vf-status ' + NIVEL[nv][0] + '">' + NIVEL[nv][1] + "</span><span>" + esc(a.mensagem) + "</span>" + (a.contaId && contaDe(a.contaId) ? '<button type="button" class="sn-link" data-alerta-conta="' + esc(a.contaId) + '">ver casos da conta</button>' : "") + "</li>").join("")).join("");
    const contas = '<section class="sn-bloco"><h2 class="sn-h2">Contas da carteira <span>' + cs.length + '</span></h2><div class="vf-table-wrap"><div class="vf-table-scroll"><table class="vf-table vf-table--compact sn-contas"><thead><tr><th>Cliente · conta</th><th>Squad</th><th>Leitura</th><th>Última execução</th><th>Último erro</th><th class="sn-num">Casos abertos</th><th></th></tr></thead><tbody>' +
      cs.map((c) => {
        const s = c.ativo === false ? null : estadoDe(c);
        const n = abertosPorConta.get(c.contaId) || 0;
        return "<tr><td><strong>" + esc(c.clienteNome) + '</strong><div class="sn-sub">' + esc(c.contaNome) + "</div></td><td>" + esc(c.squad ? c.squad.nome : "—") + "</td><td>" + (s ? '<span class="vf-status ' + s[0] + '">' + esc(s[1]) + "</span>" + (leituraRuim(c) && !emPreparo(c) && c.atrasoSegundos != null ? '<div class="sn-sub">sem avançar há ' + esc(idadeTxt(c.atrasoSegundos)) + "</div>" : "") : offBadge(false)) + "</td><td>" + (c.ultimaExecucaoEm ? "há " + desde(c.ultimaExecucaoEm) : "—") + '</td><td class="sn-sub sn-erro">' + esc(c.ultimoErro || "—") + '</td><td class="sn-num">' + (n ? '<button type="button" class="sn-link" data-alerta-conta="' + esc(c.contaId) + '">' + n + (parcial ? "+" : "") + "</button>" : parcial ? "?" : "0") + '</td><td class="sn-actions"><a class="vf-btn vf-btn--sm vf-btn--ghost" href="' + esc(linkCentral({ clienteSlug: c.clienteSlug, contaId: c.contaId })) + '">Central de Margem</a></td></tr>';
      }).join("") + "</tbody></table></div></div>" +
      (m.fora ? '<p class="sn-nota">' + plural(m.fora, "conta ativa não está", "contas ativas não estão") + " na lista de contas monitoradas: o Sentinel não lê pedidos dela(s) e nunca abrirá casos para ela(s). A inclusão é uma decisão de operação.</p>" : "") + "</section>";
    const limites = '<section class="sn-bloco"><h2 class="sn-h2">Cobertura e limites do que você vê</h2>' +
      (cob.vendas ? '<div class="sn-cob">' + barraCobertura(cob) + '<ul class="sn-cob__leg"><li><i class="is-calc"></i><b>' + cob.calculadas + "</b> com margem calculada" + (cob.pctCalculadas != null ? " (" + cob.pctCalculadas + "%)" : "") + '</li><li><i class="is-prov"></i><b>' + cob.provisorias + '</b> provisórias (componente faltando)</li><li><i class="is-inc"></i><b>' + cob.inconclusivas + "</b> sem margem (custo ausente ou ambíguo, frete de pack incompleto)</li><li><b>" + cob.excluidos + "</b> pedidos fora da conta (cancelados ou não pagos)</li></ul></div>" : '<p class="sn-nota">Nenhuma venda lida no período para o seu recorte.</p>') +
      '<ul class="sn-limites">' +
        (cob.confirmadas ? "" : "<li>Devoluções e reclamações não são consultadas. Por isso nenhum valor aparece como “confirmado”: perda calculada pode mudar depois da venda.</li>") +
        "<li>A cobertura acima é sobre os pedidos que o Sentinel leu. Não há conferência diária contra o Mercado Livre para provar que nenhum pedido ficou de fora.</li>" +
        "<li>Receita sem custo não entra em perda. São dois números separados e não devem ser somados.</li>" +
        "<li>O Sentinel só observa: não altera preço, anúncio nem promoção.</li>" +
      "</ul></section>";
    return '<div class="sn-motor-painel">' + motor + contas + limites + '<section class="sn-bloco"><h2 class="sn-h2">Avisos do motor</h2>' + (alertas ? '<ul class="sn-alertas">' + alertas + "</ul>" : '<p class="sn-nota">' + (h ? "Nenhum aviso." : "Indisponível agora.") + "</p>") + "</section></div>";
  }

  const vazio = (t, d, acoes) => '<div class="vf-empty"><div class="vf-empty__title">' + t + "</div>" + (d ? '<div class="vf-empty__description">' + d + "</div>" : "") + (acoes ? '<div class="vf-empty__actions">' + acoes + "</div>" : "") + "</div>";
  const esqueleto = () => '<div class="sn-cards" aria-hidden="true">' + [0, 1, 2].map(() => '<div class="sn-card sn-card--skel"><span class="vf-skeleton vf-skeleton--title"></span><span class="vf-skeleton vf-skeleton--row"></span><span class="vf-skeleton vf-skeleton--row"></span></div>').join("") + '</div><span class="sn-sr">Carregando casos…</span>';
  function renderFiltros() {
    const squads = [...new Map(S.contas.filter((c) => c.squad).map((c) => [c.squad.id, c.squad])).values()];
    const contas = S.contas.filter((c) => !F.squad || (c.squad && String(c.squad.id) === F.squad));
    const op = (v, l, sel) => '<option value="' + esc(v) + '"' + (sel ? " selected" : "") + ">" + esc(l) + "</option>";
    $("#sn-f-squad").innerHTML = op("", "Todos os squads", !F.squad) + squads.map((s) => op(s.id, s.nome, String(s.id) === F.squad)).join("");
    $("#sn-f-squad").hidden = squads.length < 2;
    $("#sn-f-conta").innerHTML = op("", "Todas as contas", !F.conta) + contas.map((c) => op(c.contaId, c.clienteNome + " · " + c.contaNome + (c.ativo === false ? " (desativada)" : ""), String(c.contaId) === F.conta)).join("");
    $("#sn-f-tipo").innerHTML = op("", "Todos os tipos", !F.tipo) + Object.keys(TIPOS).map((k) => op(k, TIPOS[k], k === F.tipo)).join("");
    $("#sn-f-sev").innerHTML = op("", "Toda severidade", !F.severidade) + Object.keys(SEV).map((k) => op(k, SEV[k], k === F.severidade)).join("");
    $("#sn-f-periodo").value = F.periodo;
    if (document.activeElement !== $("#sn-f-busca")) $("#sn-f-busca").value = F.busca;
    $("#sn-clear").hidden = !filtrosAtivos();
  }

  function render() {
    const est = estadoDaTela(S);
    $("#sn-demo-seal").hidden = !DEMO;
    renderFrescor(); renderMotor(); renderSintese();
    const temContas = S.contas.length > 0;
    $("#sn-abas").hidden = est.tela === "erro" || (!temContas && est.tela !== "carregando");
    $("#sn-filtros").hidden = !temContas || S.aba !== "fila" || est.tela === "erro";
    if (temContas) renderFiltros();
    document.querySelectorAll("#sn-abas [data-tab]").forEach((b) => { const on = b.dataset.tab === S.aba; b.classList.toggle("is-active", on); b.setAttribute("aria-selected", on); });
    const painel = $("#sn-painel");
    painel.setAttribute("aria-busy", est.tela === "carregando");
    if (est.tela === "carregando") painel.innerHTML = esqueleto();
    else if (est.tela === "erro") painel.innerHTML = vazio("Não foi possível carregar o Sentinel", esc(S.erro), '<button class="vf-btn vf-btn--primary" id="sn-retry">Tentar de novo</button>');
    else if (est.tela === "sem_dados") painel.innerHTML = vazio("Nenhuma conta monitorável na sua carteira", "O Sentinel acompanha contas do Mercado Livre dos clientes do(s) seu(s) Squad(s). Peça a um admin para conferir seu vínculo a um Squad.");
    else if (S.aba === "motor") painel.innerHTML = painelMotor();
    else painel.innerHTML = painelFila();
    if (S.detalhe) renderDrawer();
  }

  /* ── Janela do caso (modal da opção D): investigação ───────────────── */
  const srcTag = (k) => '<span class="sn-src sn-src--' + k + '" title="' + esc(FONTES[k][1]) + '">' + esc(FONTES[k][0]) + "</span>";
  const sec = (id, titulo, corpo, extra) => (corpo ? '<section class="sn-sec" id="sn-s-' + id + '"><h3 class="sn-sec__h">' + titulo + (extra || "") + "</h3>" + corpo + "</section>" : "");
  const DESTINO_ROT = { central: "Abrir na Central de Margem", bases: "Abrir Bases de custo", clientes: "Abrir Clientes" };
  const destinoHref = (i, d) => (d === "central" ? linkCentral(i) : d === "bases" ? linkBases(i) : d === "clientes" ? "clientes.html" : null);
  const COR = { faturamento: "rec", comissao: "com", frete: "fre", custo: "cus", imposto: "imp" };
  // Linha da conta (caso ou pedido). `det` já vem escapado; ausência nunca vira zero.
  function lgRow(r) {
    const v = r.val == null ? '<em class="sn-aus" title="Ausência não é zero">' + esc(r.aus || "—") + "</em>" : r.html != null ? r.html : (r.menos || r.val < 0 ? "− " : "") + brl(Math.abs(r.val));
    const bar = r.pct == null ? (r.val == null && r.aus && !r.semBarra ? '<i class="is-aus" style="width:100%"></i>' : "") : '<i class="sn-c-' + r.cor + '" style="width:' + Math.min(100, Math.max(0, r.pct)) + '%"></i>';
    return '<div class="sn-lg ' + (r.cls || "") + '"><span class="sn-lg__l"><b>' + r.rot + "</b>" + (r.det ? "<small>" + r.det + "</small>" : "") + "</span>" + (r.fonte ? srcTag(r.fonte) : "<span></span>") +
      '<span class="sn-lg__bar">' + bar + '</span><span class="sn-lg__p">' + (r.pct == null ? "" : pct(r.pct)) + '</span><span class="sn-lg__v">' + v + "</span></div>";
  }
  const mcRow = (mc, neg) => '<div class="sn-lg is-sub"><span class="sn-lg__l"><b>Margem de contribuição (MC)</b><small>LC ÷ receita</small></span>' + srcTag("calculo") + '<span></span><span></span><span class="sn-lg__v">' + (mc == null ? '<em class="sn-aus">—</em>' : '<b class="' + (neg ? "is-neg" : "") + '">' + pct(mc) + "</b>") + "</span></div>";

  function secResumo(i) {
    const v = valorCaso(i), at = atividade(i, null, semLeituraDe(i)), conta = contaDe(i.contaId), ce = certezaIdx(i.confiabilidade);
    const avisos = (i.contaAtiva === false ? '<div class="sn-aviso is-warn" role="status"><strong>' + OFF_TXT + ".</strong> Você pode consultar, reconhecer e resolver; o Sentinel não coleta pedidos novos desta conta.</div>" : "") +
      (i.tipo !== "leitura_atrasada" && leituraRuim(conta) ? '<div class="sn-aviso is-warn" role="status"><strong>A leitura desta conta não está em dia</strong> (última há ' + desde(conta.ultimaExecucaoEm) + "). Os números deste caso podem não incluir as vendas mais recentes.</div>" : "");
    const sum = '<div class="sn-sum"><div class="sn-sum__v"><span class="sn-sum__valor is-' + v.tom + '">' + esc(v.valor || "—") + '</span><span class="sn-sum__nat">' + esc(v.natureza) + (i.pedidosAfetados ? " · " + plural(i.pedidosAfetados, "pedido", "pedidos") : "") + "</span></div>" +
      '<p class="sn-lead">' + esc(i.motivo) + '</p><span class="sn-ativ sn-ativ--' + at.nivel + '">' + esc(at.texto) + "</span></div>";
    const certeza = ce < 0 ? "" : '<div class="sn-box"><h4 class="sn-box__h">Quão certo é este número</h4><div class="sn-passos4" role="img" aria-label="Certeza do cálculo: ' + CERTEZA_PASSOS[ce] + '">' +
      CERTEZA_PASSOS.map((p, k) => '<span class="' + (k < ce ? "is-feito" : k === ce ? "is-atual" : "") + '">' + p + "</span>").join("") + '</div><p class="sn-nota">' + esc(cap((CONF[i.confiabilidade] || ["", ""])[1])) + ". “Confirmado” exige conferir devoluções e reclamações, que o Sentinel ainda não consulta.</p></div>";
    const dono = '<div class="sn-box sn-box--dono"><div class="sn-card__dono">' + donoCurto(i) + "</div>" + (podeReconhecer(i) ? '<button type="button" class="vf-btn vf-btn--sm vf-btn--primary" data-rec-detalhe title="Registra que você viu e está tratando este caso">Reconhecer</button>' : "") + "</div>";
    const ps = passosCaso(i, i.pedidos || []);
    const ordem = '<h4 class="sn-h4">O que fazer, nesta ordem</h4><ol class="sn-passos">' + ps.map((s, k) => {
      const h = s.dest ? destinoHref(i, s.dest) : null;
      return '<li><span class="sn-passos__n">' + (k + 1) + "</span><div><b>" + esc(s.t) + "</b><p>" + esc(s.pq) + "</p>" +
        (h ? '<a class="vf-btn vf-btn--sm vf-btn--secondary" href="' + esc(h) + '">' + DESTINO_ROT[s.dest] + "</a>" : s.secao && (i.pedidos || []).length ? '<button type="button" class="sn-link" data-secao="sn-s-' + s.secao + '">Ver pedidos afetados</button>' : "") + "</div></li>";
    }).join("") + "</ol>" + (i.tipo === "custo_pendente" && i.chave !== "conta" ? '<p class="sn-nota">Em Bases, o link abre o cliente; procure o anúncio <code>' + esc(i.chave) + "</code> na lista de custos da base dele.</p>" : "");
    const outros = ((S.incidentes && S.incidentes.itens) || []).filter((x) => x.contaId === i.contaId && x.id !== i.id && x.status !== "resolvido");
    const fatos = '<dl class="sn-facts sn-facts--3"><div><dt>Por que esta prioridade</dt><dd>' + esc(prioridadeExplicada(i)) + '<span class="sn-sub"> · os limites de severidade são configurados no motor</span></dd></div>' +
      (i.primeiraOcorrencia ? "<div><dt>Período</dt><dd>" + dt(i.primeiraOcorrencia) + (i.tipo === "leitura_atrasada" ? " (início do atraso)" : " → " + dt(i.ultimaOcorrencia)) + "</dd></div>" : "") + "</dl>" +
      (outros.length ? '<p class="sn-nota">Mais ' + plural(outros.length, "caso aberto", "casos abertos") + " nesta conta: " + outros.slice(0, 4).map((x) => '<button type="button" class="sn-link" data-abrir="' + esc(x.id) + '">' + esc(TIPOS[x.tipo]) + (x.chave !== "conta" ? " " + esc(x.chave) : "") + "</button>").join(", ") + (outros.length > 4 ? "…" : "") + "</p>" : "");
    return avisos + sum + '<div class="sn-resumo2">' + certeza + dono + "</div>" + ordem + fatos;
  }

  function secConta(i) {
    const ped = i.pedidos || [], comp = composicao(ped), d = i.detalhes || {};
    if (!comp || i.tipo === "leitura_atrasada") return "";
    const fat = comp.linhas[0];
    const linhas = [lgRow({ rot: "Receita dos itens", det: plural(comp.pedidos, "pedido", "pedidos"), val: fat.valor, pct: fat.valor != null ? 100 : null, cor: "rec", aus: "ausente em " + fat.ausentes + " de " + comp.pedidos, fonte: "pedido", cls: "is-receita" })]
      .concat(comp.linhas.slice(1).map((x) => lgRow({ rot: "− " + x.rotulo, val: x.valor, menos: true, pct: x.pctReceita, cor: COR[x.chave], aus: "ausente em " + x.ausentes + " de " + comp.pedidos, fonte: FONTE_COMP[x.chave] })));
    if (comp.outros != null) linhas.push(lgRow({ rot: "± Outros componentes do cálculo", det: "diferença entre a contribuição do motor e os itens acima; esta tela não os detalha", val: comp.outros, fonte: "calculo", cls: "is-outros" }));
    const neg = comp.contribuicao != null && comp.contribuicao < 0;
    linhas.push(lgRow({ rot: "= Lucro de contribuição (LC)", det: comp.contribuicao == null ? "não fecha: falta componente em parte dos pedidos" : "", val: comp.contribuicao, aus: "ausente em " + comp.contribuicaoAusentes + " de " + comp.pedidos, semBarra: true, fonte: "calculo", cls: "is-total" + (neg ? " is-neg" : "") }));
    linhas.push(mcRow(comp.pctContribuicao, neg));
    const completa = comp.linhas.every((x) => x.valor != null) && comp.contribuicao != null;
    const formula = completa ? brl(fat.valor) + " − " + comp.linhas.slice(1).map((x) => brl(x.valor)).join(" − ") + (comp.outros != null ? " ± " + brl(Math.abs(comp.outros)) : "") + " = " + brl(comp.contribuicao) : "";
    return '<div class="sn-box sn-conta">' + linhas.join("") + (formula ? '<p class="sn-formula">' + esc(formula) + "</p>" : "") + "</div>" +
      '<p class="sn-nota">Soma ' + (comp.pedidos === 1 ? "do pedido" : "dos " + comp.pedidos + " pedidos") + " da seção Pedidos afetados; percentuais sobre a receita." +
      (d.pedidosPendentes && i.tipo === "margem_negativa" && d.pedidosObservados ? " Inclui " + plural(d.pedidosPendentes, "pedido com cálculo provisório", "pedidos com cálculo provisório") + "; o número em destaque considera só os de cálculo completo." : "") +
      (i.tipo === "custo_pendente" ? " Sem custo confiável não há margem: o valor é receita, não prejuízo." : " Contribuição pelo mesmo motor da Central de Vendas; não é lucro final.") + "</p>";
  }

  const qtdPreco = (p) => { const it = p.itens || []; return it.length === 1 ? esc(it[0].quantidade) + " × " + brl(it[0].preco) : it.length ? plural(it.length, "item", "itens") : "—"; };
  const lcTxt = (p) => { const c = contaPedido(p); if (c.lc == null) return '<span class="sn-aus">não calculado</span>'; if (!c.fechado) return '<span class="sn-aus">provisório ' + esc(brl(c.lc)) + "</span>"; return esc(brl(c.lc)); };
  function linhaPedido(p) {
    const on = S.ped === p.pedidoId, an = anunciosDoPedido(p).length, c = contaPedido(p);
    return '<button type="button" class="sn-pl__row' + (contribNegativa(p) ? " is-neg" : "") + '" data-ped="' + esc(p.pedidoId) + '" aria-expanded="' + on + '"><span class="sn-pl__chev" aria-hidden="true">▸</span><span class="sn-pl__dt">' + dt(p.dataPedido) + "</span>" +
      '<span class="sn-pl__id"><code>' + esc(p.pedidoId) + "</code>" + (an > 1 ? ' <span class="sn-tag">' + an + " anúncios</span>" : "") + '</span><span class="sn-pl__qp">' + qtdPreco(p) + '</span><span class="sn-num sn-pl__lc">' + lcTxt(p) + '</span><span class="sn-num sn-pl__mc">' + (c.fechado ? pct(c.mc) : "—") + '</span><span class="sn-pl__cf">' + confTag(p.confiabilidade) + "</span></button>";
  }
  function secPedidos(i) {
    const ped = i.pedidos || [];
    if (!ped.length || i.tipo === "leitura_atrasada") return "";
    const R = resumoPedidos(ped);
    const chips = [[R.negativos, "com contribuição negativa"], [R.provisorios, "com cálculo provisório"], [R.semMargem, "sem margem"], [R.multiAnuncio, "com mais de um anúncio"]].filter((x) => x[0]).map(([n, t]) => "<span>" + n + " " + t + "</span>").join("");
    const head = (chips ? '<div class="sn-pchips">' + chips + "</div>" : "") + '<div class="sn-srcleg"><span>De onde vem cada valor:</span>' + ["pedido", "envio", "base", "aliquota", "calculo", "billing"].map(srcTag).join("") + "</div>" +
      (i.pedidosAfetados > ped.length ? '<p class="sn-nota">O caso tem ' + i.pedidosAfetados + " pedidos; o detalhe traz os " + ped.length + " mais recentes.</p>" : "");
    if (ped.length === 1) return head + '<div class="sn-pl sn-pl--unico">' + detalhePedido(i, ped[0], ped) + "</div>";
    const lista = filtrarPedidos(ped, S.pedFiltro, S.pedOrdem);
    const seg = [["todos", "Todos", R.total], ["negativa", "Contribuição negativa", R.negativos], ["atencao", "Pedem atenção", R.atencao]].map(([v, r, c]) => '<button type="button" class="vf-segmented__item' + (S.pedFiltro === v ? " is-active" : "") + '" aria-pressed="' + (S.pedFiltro === v) + '" data-ped-filtro="' + v + '">' + r + ' <span class="sn-n">' + c + "</span></button>").join("");
    const tools = '<div class="sn-pl-tools"><div class="vf-segmented" role="group" aria-label="Filtrar pedidos">' + seg + '</div><select class="vf-select vf-select--sm" id="sn-ped-ordem" aria-label="Ordenar pedidos"><option value="negativa"' + (S.pedOrdem === "negativa" ? " selected" : "") + '>Menor contribuição primeiro</option><option value="recente"' + (S.pedOrdem === "recente" ? " selected" : "") + ">Mais recentes primeiro</option></select></div>";
    const cols = '<div class="sn-pl__cols" aria-hidden="true"><span></span><span>Data</span><span>Pedido</span><span>Qtd × preço</span><span class="sn-num">Resultado (LC)</span><span class="sn-num">MC</span><span>Certeza</span></div>';
    return head + tools + '<div class="sn-pl">' + cols + (lista.length ? lista.map((p) => linhaPedido(p) + (S.ped === p.pedidoId ? detalhePedido(i, p, lista) : "")).join("") : '<p class="sn-nota sn-pl__vazio">Nenhum pedido neste filtro.</p>') + "</div>" +
      '<p class="sn-nota">Abra um pedido para ver a conta completa e a conferência com o Billing.</p>';
  }

  function blocoBilling(p) {
    const cs = S.conc[p.pedidoId], h = '<h4 class="sn-box__h">';
    if (!cs || cs.estado === "carregando") return '<div class="sn-bill is-pend">' + h + "Conferência com o Billing " + srcTag("billing") + '</h4><p class="sn-nota">Consultando…</p></div>';
    if (cs.estado === "erro") return '<div class="sn-bill is-na">' + h + "Conferência com o Billing " + srcTag("billing") + "</h4><p>" + esc(cs.erro) + '</p><button type="button" class="sn-link" data-conc-retry="' + esc(p.pedidoId) + '">Tentar de novo</button></div>';
    const b = billingVista(cs.dado), g = (v) => (v == null ? '<span class="sn-sub">—</span>' : brl(v)), vl = b.valores || {};
    return '<div class="sn-bill is-' + b.cls + '">' + h + '<span><span class="sn-bl sn-bl--' + b.cls + '" aria-hidden="true">' + b.ic + "</span> " + esc(b.titulo) + "</span>" + srcTag("billing") + "</h4>" +
      '<dl class="sn-bill__g"><div class="is-usado"><dt>Tarifa no pedido · usada na conta</dt><dd>' + g(p.comissao) + "</dd></div><div><dt>Billing · tarifa bruta</dt><dd>" + g(vl.bruta) + "</dd></div><div><dt>Billing · rebate</dt><dd>" + g(vl.rebate) + "</dd></div><div><dt>Billing · tarifa líquida</dt><dd>" + g(vl.liquida) + "</dd></div></dl>" +
      "<p>" + esc(b.texto) + "</p>" + (b.motivos.length ? '<ul class="sn-bill__mot">' + b.motivos.map((m) => "<li>" + esc(cap(m)) + "</li>").join("") + "</ul>" : "") +
      (b.documento || b.avisos.length ? '<p class="sn-nota">' + esc([b.documento].concat(b.avisos.map(cap)).filter(Boolean).join(" · ")) + "</p>" : "") +
      (b.desatualizada ? '<p class="sn-nota">O pedido mudou depois da conferência: ela vale para o cálculo anterior.</p>' : "") + '<p class="sn-nota">A conferência com o Billing não altera a conta da venda.</p></div>';
  }
  function detalhePedido(i, p, lista) {
    const idx = lista.indexOf(p), ant = lista[idx - 1], prox = lista[idx + 1], c = contaPedido(p), its = p.itens || [], an = anunciosDoPedido(p), um = its.length === 1 ? its[0] : null;
    const nav = lista.length > 1 ? '<div class="sn-po__nav"><span>Pedido ' + (idx + 1) + " de " + lista.length + ' neste filtro</span><div><button type="button" class="vf-btn vf-btn--sm vf-btn--ghost" data-ped-ir="' + (ant ? esc(ant.pedidoId) : "") + '"' + (ant ? "" : " disabled") + '>‹ Anterior</button><button type="button" class="vf-btn vf-btn--sm vf-btn--ghost" data-ped-ir="' + (prox ? esc(prox.pedidoId) : "") + '"' + (prox ? "" : " disabled") + '>Próximo ›</button><button type="button" class="vf-btn vf-btn--sm vf-btn--ghost" data-ped="' + esc(p.pedidoId) + '">Fechar</button></div></div>' : "";
    const id = [["Pedido no Mercado Livre", "<code>" + esc(p.pedidoId) + "</code>"], ["Data e hora da venda", dt(p.dataPedido)], ["Situação", esc(STATUS_ML[p.statusMl] || p.statusMl || "—")], ["Conta", esc(i.clienteNome + " · " + i.contaNome)],
      ["Anúncio", an.length ? an.map((x) => "<code>" + esc(x) + "</code>").join(", ") : "—"], ["SKU · quantidade", um ? "<code>" + esc(um.sku || "—") + "</code> · " + esc(um.quantidade) + (Number(um.quantidade) === 1 ? " unidade" : " unidades") : plural(its.length, "item", "itens")],
      ["Variação", '<span class="sn-indisp">não informada pela API</span>'], ["Preço unitário", um ? brl(um.preco) : "ver itens abaixo"]];
    const idHtml = '<dl class="sn-po__id">' + id.map(([d, v]) => "<div><dt>" + d + "</dt><dd>" + v + "</dd></div>").join("") + "</dl>";
    const multi = an.length > 1 ? '<div class="sn-po__atr"><b>Pedido com ' + an.length + " anúncios.</b> Os valores abaixo são do pedido inteiro. Este caso reúne os pedidos com essa mesma combinação de anúncios, por isso o resultado não é atribuído a um anúncio só.</div>" : "";
    const itensTab = its.length > 1 ? '<div class="vf-table-scroll"><table class="vf-table vf-table--compact sn-po__itens"><thead><tr><th>Anúncio</th><th>SKU</th><th class="sn-num">Qtd</th><th class="sn-num">Preço</th><th class="sn-num">Custo unit.</th></tr></thead><tbody>' +
      its.map((it) => "<tr><td><code>" + esc(it.itemId) + "</code></td><td><code>" + esc(it.sku || "—") + '</code></td><td class="sn-num">' + esc(it.quantidade) + '</td><td class="sn-num">' + brl(it.preco) + '</td><td class="sn-num">' + (it.custoUnitario == null ? '<span class="sn-aus">sem custo</span>' : brl(it.custoUnitario)) + "</td></tr>").join("") + "</tbody></table></div>" : "";
    const fat = c.linhas[0].valor;
    const det = { comissao: "registrada no pedido", frete: "pago pelo vendedor no envio", custo: p.custo == null ? "SKU sem custo confiável na base" : um && um.custoUnitario != null ? esc(um.quantidade) + " × " + brl(um.custoUnitario) : "soma dos itens", imposto: p.imposto == null ? "calculado depois que o custo existir" : fat ? pct(r2((Number(p.imposto) / fat) * 100)) + " sobre a receita" : "" };
    const aus = { comissao: "ausente", frete: "ausente", custo: "sem custo", imposto: "aguarda custo" };
    const rows = [lgRow({ rot: "Receita do pedido", det: um ? esc(um.quantidade) + " × " + brl(um.preco) : "soma dos itens", val: fat, pct: fat != null ? 100 : null, cor: "rec", aus: "ausente", fonte: "pedido", cls: "is-receita" })]
      .concat(c.linhas.slice(1).map((x) => lgRow({ rot: "− " + x.rotulo, det: det[x.chave], val: x.valor, menos: true, pct: x.pctReceita, cor: COR[x.chave], aus: aus[x.chave], fonte: x.fonte })));
    if (c.outros != null) rows.push(lgRow({ rot: "± Outros componentes do cálculo", det: "diferença entre a contribuição do motor e os valores acima", val: c.outros, fonte: "calculo", cls: "is-outros" }));
    else if (c.completos) rows.push(lgRow({ rot: "Ajustes financeiros comprovados", det: "descontos, subsídios ou estornos", val: 0, html: '<span class="sn-sub">nenhum no cálculo</span>', fonte: "calculo" }));
    const neg = c.lc != null && c.lc < 0;
    rows.push(c.lc == null ? lgRow({ rot: "= Lucro de contribuição (LC)", det: "não calculado: falta componente", val: null, aus: "não calculado", semBarra: true, fonte: "calculo", cls: "is-total" })
      : lgRow({ rot: "= Lucro de contribuição (LC)", det: c.fechado ? "receita menos os componentes acima" : "provisório: o valor pode mudar", val: c.lc, html: c.fechado ? null : '<span class="sn-aus">provisório</span> ' + (neg ? "− " : "") + brl(Math.abs(c.lc)), fonte: "calculo", cls: "is-total" + (neg && c.fechado ? " is-neg" : "") }));
    rows.push(mcRow(c.fechado ? c.mc : null, neg));
    const formula = c.completos ? brl(fat) + " − " + c.linhas.slice(1).map((x) => brl(x.valor)).join(" − ") + (c.outros != null ? " ± " + brl(Math.abs(c.outros)) : "") + " = " + brl(c.lc) + (c.fechado && c.mc != null ? "   ·   MC = " + pct(c.mc) : "") : brl(fat) + " − " + c.linhas.slice(1).map((x) => (x.valor == null ? "?" : brl(x.valor))).join(" − ") + " = ?";
    const conf = '<div class="sn-box"><h4 class="sn-box__h">Grau de confiança ' + confTag(p.confiabilidade) + '</h4><p class="sn-nota">' + esc(cap((CONF[p.confiabilidade] || ["", ""])[1])) + ".</p>" +
      ((p.motivosConfiabilidade || []).length ? '<ul class="sn-po__mot">' + p.motivosConfiabilidade.map((m) => "<li>" + esc(cap(motivoConfTxt(m))) + "</li>").join("") + "</ul>" : "") + "</div>";
    const sg = sinaisPedido(S.detalhe ? S.detalhe.pedidos : lista, p);
    const olhar = sg.length ? '<div class="sn-box"><h4 class="sn-box__h">O que olhar nesta venda</h4><ul class="sn-sinais">' + sg.map((s) => '<li class="is-' + s.tipo + '"><span class="sn-sinais__tag">' + { fato: "Fato", hipotese: "Hipótese", incerteza: "Incerteza" }[s.tipo] + "</span>" + esc(s.texto) + "</li>").join("") + "</ul></div>" : "";
    return '<div class="sn-po" id="sn-po-' + esc(p.pedidoId) + '" role="region" aria-label="Pedido ' + esc(p.pedidoId) + '">' + nav + idHtml + multi + itensTab +
      '<div class="sn-box sn-conta"><h4 class="sn-box__h">Conta da venda ' + confTag(p.confiabilidade) + "</h4>" + rows.join("") + '<p class="sn-formula">' + esc(formula) + "</p></div>" +
      blocoBilling(p) + '<div class="sn-po__2">' + conf + olhar + "</div></div>";
  }

  function secEvidencias(i) {
    const ped = i.pedidos || [], d = i.detalhes || {};
    const calc = secCalculo(i);
    if (i.tipo === "leitura_atrasada") return calc;
    const evol = Array.isArray(d.evolucao) && d.evolucao.length > 1 ? d.evolucao : null;
    const maxPerda = evol ? Math.max(...evol.map((e) => Number(e.perda) || 0), 0.01) : 0;
    const evolHtml = evol ? '<h4 class="sn-h4">Evolução semanal da contribuição negativa</h4><div class="sn-evol">' + evol.map((e) => '<div class="sn-evol__col" title="' + esc(e.semana + ": " + e.pedidos + " pedido(s), " + brl(e.perda)) + '"><span class="sn-evol__val">' + brl(e.perda) + '</span><span class="sn-evol__bar"><i style="height:' + Math.round(((Number(e.perda) || 0) / maxPerda) * 100) + '%"></i></span><span class="sn-evol__rot">' + esc(String(e.semana).replace(/^\d{4}-/, "")) + " · " + esc(e.pedidos) + " ped.</span></div>").join("") + "</div>" : "";
    const sg = sinais(ped);
    const inc = [i.confiabilidade !== "confirmado" ? "Devoluções e reclamações não são consultadas: o resultado pode mudar." : "", "A conferência da tarifa com o Billing aparece por pedido, na seção Pedidos afetados.",
      i.contaAtiva === false ? "Conta desativada: o Sentinel não lê pedidos novos dela." : "", semLeituraDe(i) ? "A leitura desta conta não está em dia: pedidos recentes podem não estar aqui." : ""].filter(Boolean);
    const bloco = (k, rot, arr) => (arr.length ? '<div class="sn-evg sn-evg--' + k + '"><h4 class="sn-h4">' + rot + "</h4><ul>" + arr.map((t) => "<li>" + esc(t) + "</li>").join("") + "</ul></div>" : "");
    const hips = sg.filter((s) => s.tipo === "hipotese").map((s) => s.texto);
    return calc + evolHtml + '<div class="sn-evgs">' + bloco("fato", "Fatos nos dados", sg.filter((s) => s.tipo === "fato").map((s) => s.texto)) + bloco("hip", "Hipóteses para conferir", hips) + bloco("inc", "Incertezas", inc) + "</div>" +
      (hips.length ? '<p class="sn-nota">Hipóteses são pontos de partida para investigar, não causas comprovadas. O Sentinel não identifica promoção, rebate nem subsídio pelos pedidos.</p>' : "");
  }

  async function carregarConciliacao(contaId, pedidoId) {
    if (S.conc[pedidoId]) return;
    S.conc[pedidoId] = { estado: "carregando" };
    const caso = S.detalhe && S.detalhe.id;
    try { S.conc[pedidoId] = { estado: "ok", dado: await api.conciliacaoPedido(contaId, pedidoId) }; }
    catch (e) { S.conc[pedidoId] = { estado: "erro", erro: e.status === 404 ? "Este pedido ainda não tem registro de conferência." : e.status === 403 ? "Seu perfil não acessa a conferência com o Billing." : "Não foi possível consultar o Billing agora." }; }
    if (S.detalhe && S.detalhe.id === caso) renderDrawer();
  }

  function renderDrawer() {
    const i = S.detalhe, body = $("#sn-drawer-body"), st = body.scrollTop, nat = naturezaCaso(i), fin = i.tipo !== "leitura_atrasada", nped = (i.pedidos || []).length;
    $("#sn-drawer-title").textContent = tituloCaso(i);
    $("#sn-drawer-sub").innerHTML = '<span class="sn-nat-tag is-' + nat + '">' + esc(NATUREZA[nat].tag) + "</span>" + sevTag(i.severidade) + statusTag(i) + '<span class="sn-sub">caso #' + esc(i.id) + "</span>";
    $("#sn-drawer-onde").innerHTML = esc(i.clienteNome) + " · " + esc(i.contaNome) + (i.squad ? " · " + esc(i.squad.nome) : "") + (i.chave && i.chave !== "conta" ? " · <code>" + esc(i.chave) + "</code>" : "") + (skusTxt(i) ? " · " + esc(skusTxt(i)) : "") + " " + offBadge(i.contaAtiva);
    const secoes = [["resumo", "Resumo"]].concat(fin && nped ? [["conta", "Conta do caso"], ["pedidos", "Pedidos afetados (" + nped + ")"]] : []).concat([["evidencias", fin ? "Evidências" : "Estado da leitura"], ["historico", "Histórico"]]);
    $("#sn-drawer-nav").innerHTML = secoes.map(([k, r]) => '<button type="button" class="sn-navchip" data-secao="sn-s-' + k + '">' + esc(r) + "</button>").join("");
    body.innerHTML = (S.acaoErro ? '<div class="sn-aviso is-danger" role="alert">' + esc(S.acaoErro) + "</div>" : "") +
      sec("resumo", "Resumo", secResumo(i)) +
      (fin ? sec("conta", "Conta do caso", secConta(i)) + sec("pedidos", "Pedidos afetados", secPedidos(i), ' <span class="sn-n">' + nped + "</span>") : "") +
      sec("evidencias", fin ? "Evidências" : "Estado da leitura", secEvidencias(i)) +
      sec("historico", "Histórico e tratamento", secHistorico(i));
    body.scrollTop = st;
    $("#sn-drawer-foot").innerHTML = i.status === "resolvido"
      ? '<span class="sn-sub">Caso resolvido. Ele reabre sozinho se o problema voltar.</span>'
      : (S.form ? "" : (podeReconhecer(i) ? '<button type="button" class="vf-btn vf-btn--secondary" id="sn-reconhecer" title="Registra que você viu e está tratando este caso">Reconhecer</button>' : "") + '<button type="button" class="vf-btn vf-btn--primary" id="sn-resolver">Resolver…</button>');
    const alvo = nped === 1 ? i.pedidos[0].pedidoId : S.ped;
    if (fin && alvo && !S.conc[alvo]) carregarConciliacao(i.contaId, alvo);
  }

  function secCalculo(i) {
    const d = i.detalhes || {}, c = CONF[i.confiabilidade] || [i.confiabilidade, ""];
    if (i.tipo === "leitura_atrasada") {
      const conta = contaDe(i.contaId);
      return '<dl class="sn-facts sn-facts--3">' + "<div><dt>Última leitura</dt><dd>" + (conta && conta.ultimaExecucaoEm ? "há " + desde(conta.ultimaExecucaoEm) : d.ultimaExecucaoEm ? "há " + desde(d.ultimaExecucaoEm) : "—") + "</dd></div>" +
        (d.limiteMin ? "<div><dt>Limite de leitura</dt><dd>" + esc(d.limiteMin) + " min</dd></div>" : "") + "<div><dt>Último erro registrado</dt><dd>" + esc((conta && conta.ultimoErro) || d.ultimoErro || "nenhum") + "</dd></div></dl>" +
        '<p class="sn-nota">Este caso não tem valor em R$: ele indica que a conta está sem conferência. Enquanto durar, a falta de casos financeiros nesta conta não significa que não há problema.</p>';
    }
    const linhas = [];
    if (i.tipo === "margem_negativa") {
      if (d.pedidosObservados != null) linhas.push(["Pedidos com cálculo completo", esc(d.pedidosObservados) + " — só eles entram na perda"]);
      if (d.pedidosPendentes) linhas.push(["Pedidos com cálculo provisório", esc(d.pedidosPendentes) + " — " + brl(d.perdaPendente) + " ficam fora da perda"]);
      if (d.faturamentoObservado != null) linhas.push(["Receita desses pedidos", brl(d.faturamentoObservado)]);
      if (d.margemMediaPct != null) linhas.push(["Margem de contribuição média", pct(d.margemMediaPct)]);
    } else {
      const mot = d.motivos || {};
      if (mot.sem_custo) linhas.push(["Itens sem custo na base", esc(mot.sem_custo)]);
      if (mot.custo_ambiguo) linhas.push(["Itens com custo ambíguo", esc(mot.custo_ambiguo) + " — mesmo anúncio com custos diferentes, sem variação que desempate"]);
      if (d.itensSemPreco) linhas.push(["Itens sem preço", esc(d.itensSemPreco) + " — fora da soma da receita"]);
      if ((d.skus || []).length) linhas.push(["SKUs envolvidos", esc(d.skus.join(", "))]);
    }
    if (d.janelaDias) linhas.push(["Janela considerada", "últimos " + esc(d.janelaDias) + " dias"]);
    return '<p class="sn-conf-linha">' + confTag(i.confiabilidade) + " <span>" + esc(c[1]) + ".</span></p>" +
      (linhas.length ? '<dl class="sn-facts sn-facts--3">' + linhas.map((r) => "<div><dt>" + r[0] + "</dt><dd>" + r[1] + "</dd></div>").join("") + "</dl>" : "") +
      '<p class="sn-nota">' + (i.tipo === "custo_pendente" ? "Sem custo confiável não há margem: o valor em destaque é receita, não prejuízo. O resultado real só aparece depois que o custo for corrigido." : "Contribuição = receita − comissão − frete − custo − imposto, pelo mesmo motor da Central de Vendas. Não é lucro final: devoluções e reclamações posteriores não entram.") + "</p>";
  }

  function secHistorico(i) {
    const ev = i.eventos || [];
    const form = S.form === "resolver"
      ? '<form id="sn-resolver-form" class="sn-form"><label class="vf-field__label" for="sn-motivo">O que resolveu o caso? <span class="vf-field__required">*</span></label>' +
        '<div class="sn-chips" role="group" aria-label="Motivos frequentes">' + (MOTIVOS[i.tipo] || []).map((m) => '<button type="button" class="sn-chip" data-motivo="' + esc(m) + '">' + esc(m) + "</button>").join("") + "</div>" +
        '<textarea class="vf-textarea" id="sn-motivo" required maxlength="500" rows="2" placeholder="Escolha um motivo acima ou descreva"></textarea>' +
        '<label class="vf-field__label" for="sn-obs">Observação (opcional)</label><textarea class="vf-textarea" id="sn-obs" maxlength="1000" rows="2" placeholder="O que foi feito, por quem, onde"></textarea>' +
        '<p class="sn-nota">Se aparecer pedido novo com o mesmo problema depois da resolução, o Sentinel reabre este caso automaticamente.</p>' +
        '<div class="sn-form__acoes"><button type="submit" class="vf-btn vf-btn--primary">Confirmar resolução</button><button type="button" class="vf-btn vf-btn--ghost" id="sn-resolver-cancel">Cancelar</button></div></form>'
      : "";
    return '<ol class="sn-hist">' + (ev.length ? ev.map((e) => { const t = eventoTxt(e); return '<li class="sn-hist__item sn-hist__item--' + esc(e.evento) + '"><div><strong>' + esc(t.titulo) + '</strong> <span class="sn-sub">' + dt(e.criadoEm) + "</span></div>" + (t.nota ? '<div class="sn-hist__nota">' + esc(t.nota) + "</div>" : "") + "</li>"; }).join("") : '<li class="sn-sub">Sem eventos registrados.</li>') + "</ol>" + form;
  }

  function urlCaso(id) {
    try { const u = new URL(location.href); if (id == null) u.searchParams.delete("caso"); else u.searchParams.set("caso", id); history.replaceState(null, "", u); } catch (e) { /* sem history */ }
  }

  async function abrirDrawer(id) {
    if (!$("#sn-drawer").classList.contains("is-open")) lastFocus = document.activeElement;
    Object.assign(S, { detalhe: null, form: null, acaoErro: null, pedTodos: false, ped: null, pedFiltro: "todos", pedOrdem: "negativa", conc: {} });
    $("#sn-drawer").classList.add("is-open"); $("#sn-backdrop").classList.add("is-open"); $("#sn-drawer").setAttribute("aria-hidden", "false");
    $("#sn-drawer-title").textContent = "Carregando…"; $("#sn-drawer-sub").textContent = ""; $("#sn-drawer-onde").textContent = ""; $("#sn-drawer-nav").innerHTML = ""; $("#sn-drawer-body").innerHTML = '<div class="vf-loading-state"><span class="vf-spinner"></span></div>'; $("#sn-drawer-foot").innerHTML = "";
    $("#sn-drawer-close").focus();
    urlCaso(id);
    try { S.detalhe = await api.incidente(id); renderDrawer(); $("#sn-drawer-body").scrollTop = 0; }
    catch (e) { $("#sn-drawer-title").textContent = "Caso indisponível"; $("#sn-drawer-body").innerHTML = "<p>" + esc(e.status === 404 ? "Caso não encontrado ou fora da sua carteira." : e.message) + "</p>"; }
  }
  function fecharDrawer() {
    if (!$("#sn-drawer").classList.contains("is-open")) return;
    S.detalhe = null;
    $("#sn-drawer").classList.remove("is-open"); $("#sn-backdrop").classList.remove("is-open"); $("#sn-drawer").setAttribute("aria-hidden", "true");
    urlCaso(null);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  async function acao(fn) {
    S.acaoErro = null;
    const id = S.detalhe.id;
    try { await fn(); S.form = null; S.detalhe = await api.incidente(id); }
    catch (e) { S.acaoErro = e.message; }
    if (S.detalhe) renderDrawer();
    carregar(true);
  }
  async function reconhecerNaFila(id) {
    S.filaErro = null; S.ocupadoId = id; render();
    try { await api.reconhecer(id); }
    catch (e) { S.filaErro = "Não foi possível reconhecer o caso: " + e.message; }
    S.ocupadoId = null;
    carregar(true);
  }

  function bind() {
    const map = { "sn-f-squad": "squad", "sn-f-conta": "conta", "sn-f-tipo": "tipo", "sn-f-sev": "severidade", "sn-f-periodo": "periodo" };
    Object.keys(map).forEach((id) => $("#" + id).addEventListener("change", (e) => {
      F[map[id]] = e.target.value;
      if (map[id] === "squad") F.conta = ""; // filtro pai invalida conta incompatível
      carregar(true);
    }));
    let t = null;
    $("#sn-f-busca").addEventListener("input", (e) => { F.busca = e.target.value; clearTimeout(t); t = setTimeout(() => carregar(true), 300); });
    const limpar = () => { Object.assign(F, F0); carregar(true); };
    $("#sn-clear").addEventListener("click", limpar);
    document.addEventListener("change", (e) => {
      if (e.target.id === "sn-so-meus") { S.soMeus = e.target.checked; render(); }
      if (e.target.id === "sn-ped-ordem") { S.pedOrdem = e.target.value; S.ped = null; renderDrawer(); }
    });
    const rolarPedido = () => { if (!S.ped) return; const el = document.getElementById("sn-po-" + S.ped); if (el) el.scrollIntoView({ block: "nearest" }); };
    document.addEventListener("click", (e) => {
      const alvo = (sel) => e.target.closest(sel);
      let x;
      if ((x = alvo("[data-tab]"))) { S.aba = x.dataset.tab; render(); if (x.classList.contains("sn-motor__mais")) $("#sn-abas").scrollIntoView({ block: "start", behavior: "smooth" }); return; }
      if ((x = alvo("[data-visao]"))) { S.visao = x.dataset.visao; render(); return; }
      if ((x = alvo("[data-agrupar]"))) { S.agrupar = x.dataset.agrupar; render(); return; }
      if (alvo("[data-limpar]")) return limpar();
      if (alvo("#sn-retry") || alvo("#sn-atualizar")) return carregar(!!S.incidentes);
      if ((x = alvo("[data-alerta-conta]"))) { F.conta = x.dataset.alertaConta; S.aba = "fila"; if (S.detalhe) fecharDrawer(); return carregar(true); }
      if ((x = alvo("[data-reconhecer]"))) return reconhecerNaFila(Number(x.dataset.reconhecer));
      if (alvo("#sn-reconhecer")) return acao(() => api.reconhecer(S.detalhe.id));
      if (alvo("#sn-resolver")) { S.form = "resolver"; renderDrawer(); const m = $("#sn-motivo"); if (m) { m.focus(); m.scrollIntoView({ block: "center" }); } return; }
      if (alvo("#sn-resolver-cancel")) { S.form = null; renderDrawer(); return; }
      if ((x = alvo("[data-motivo]"))) { const m = $("#sn-motivo"); m.value = x.dataset.motivo; m.focus(); return; }
      if ((x = alvo("[data-ajuda]"))) { const k = x.dataset.ajuda; S.ajuda = S.ajuda === k ? null : k; renderSintese(); const bt = document.querySelector('[data-ajuda="' + k + '"]'); if (bt) bt.focus(); return; }
      if ((x = alvo("[data-secao]"))) { const el = document.getElementById(x.dataset.secao); if (el) el.scrollIntoView({ block: "start", behavior: "smooth" }); return; }
      if ((x = alvo("[data-ped-filtro]"))) { S.pedFiltro = x.dataset.pedFiltro; S.ped = null; renderDrawer(); return; }
      if ((x = alvo("[data-ped-ir]"))) { if (x.dataset.pedIr) { S.ped = x.dataset.pedIr; renderDrawer(); rolarPedido(); } return; }
      if ((x = alvo("[data-ped]"))) { S.ped = S.ped === x.dataset.ped ? null : x.dataset.ped; renderDrawer(); rolarPedido(); return; }
      if ((x = alvo("[data-conc-retry]"))) { delete S.conc[x.dataset.concRetry]; renderDrawer(); return; }
      if (alvo("[data-rec-detalhe]")) return acao(() => api.reconhecer(S.detalhe.id));
      if ((x = alvo("[data-abrir]"))) return abrirDrawer(x.dataset.abrir);
      const row = alvo("[data-inc]");
      if (row && !alvo("a, button, input, label")) abrirDrawer(row.dataset.inc);
    });
    document.addEventListener("submit", (e) => {
      if (e.target.id !== "sn-resolver-form") return;
      e.preventDefault();
      const motivo = $("#sn-motivo").value.trim(), observacao = $("#sn-obs").value.trim();
      if (!motivo) { S.acaoErro = "Informe o motivo da resolução."; renderDrawer(); return; }
      acao(() => api.resolver(S.detalhe.id, observacao ? { motivo, observacao } : { motivo }));
    });
    document.addEventListener("keydown", (e) => {
      const aberto = $("#sn-drawer").classList.contains("is-open");
      if (e.key === "Escape") fecharDrawer();
      else if (e.key === "Enter" && e.target.matches && e.target.matches("article[data-inc]")) { e.preventDefault(); abrirDrawer(e.target.dataset.inc); }
      else if (e.key === "Tab" && aberto) { // foco preso no drawer enquanto aberto
        const f = [...$("#sn-drawer").querySelectorAll('a[href], button:not([disabled]), textarea, input, select, [tabindex="0"]')].filter((n) => n.offsetParent !== null);
        if (!f.length) return;
        const pri = f[0], ult = f[f.length - 1];
        if (e.shiftKey && document.activeElement === pri) { e.preventDefault(); ult.focus(); }
        else if (!e.shiftKey && document.activeElement === ult) { e.preventDefault(); pri.focus(); }
      }
    });
    $("#sn-drawer-close").addEventListener("click", fecharDrawer);
    $("#sn-backdrop").addEventListener("click", fecharDrawer);
    // Sem timer de polling (as rotas de resumo/saúde varrem pedidos): a tela se atualiza quando
    // a aba volta ao foco com dados velhos, e mostra há quanto tempo foi carregada.
    document.addEventListener("visibilitychange", () => { if (!document.hidden && api && S.carregadoEm && Date.now() - S.carregadoEm > TELA_VELHA_MS && !S.detalhe) carregar(true); });
    setInterval(() => { if (!document.hidden && S.carregadoEm) renderFrescor(); }, 60000);
  }

  function iniciar() {
    api = DEMO ? root.SENTINEL_MOCK.api : criarApi({ base: apiBase(), getToken: () => lsGet(TOKEN_KEY) });
    carregar().then(() => { const c = params.get("caso"); if (c && /^\d+$/.test(c) && !S.erro) abrirDrawer(c); });
  }

  function boot() {
    document.body.classList.toggle("sn-demo", DEMO);
    const cen = params.get("cenario") || "";
    document.querySelectorAll(".sn-cenarios a").forEach((a) => { if (a.dataset.cenario === cen) a.setAttribute("aria-current", "true"); });
    bind();
    if (DEMO) return iniciar();
    if (!lsGet(TOKEN_KEY)) return; // sem token o Shell já está redirecionando p/ o login do Portal
    iniciar();
  }

  if (DEMO) {
    const s = document.createElement("script");
    s.src = "sentinel-mock.js"; s.onload = boot; s.onerror = () => { S.carregando = false; S.erro = "Dados de exemplo indisponíveis."; render(); };
    document.head.appendChild(s);
  } else boot();
})(typeof window !== "undefined" ? window : globalThis);
